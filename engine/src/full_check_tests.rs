//! Order, state and pace of the full check, with files that are only named.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use crate::full_check::{Checked, Checks, EVERY, FileId, MOST, NAME, PIECE, Piece, Read, Step};

const NOW: u64 = 1_800_000_000_000;
const DAY: u64 = 24 * 60 * 60 * 1000;
const ROUND: u64 = EVERY.as_millis() as u64;
/// Pieces that a crash may cause to be read again.
const AGAIN: usize = 8;

fn temp_dir(name: &str) -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    let n = N.fetch_add(1, Ordering::Relaxed);
    let dir = st_test_run_root::run_root().join(format!("st-engine-check-{}-{name}-{n}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    dir
}

type Id = (FileId, u64);

fn id(piece: &Piece) -> Id {
    (piece.file, piece.from)
}

fn ids(pieces: &[Piece]) -> Vec<Id> {
    pieces.iter().map(id).collect()
}

#[derive(Default)]
struct Files {
    files: RefCell<BTreeMap<FileId, u64>>,
    /// Bytes read for each piece beside its own.
    more: Cell<u64>,
}

impl Files {
    fn new(files: impl IntoIterator<Item = (FileId, u64)>) -> Files {
        Files {
            files: RefCell::new(files.into_iter().collect()),
            more: Cell::new(0),
        }
    }

    fn pieces(&self) -> BTreeSet<Id> {
        let files = self.files.borrow();
        let of = |(file, len): (&FileId, &u64)| (0..*len).step_by(PIECE as usize).map(|at| (*file, at)).collect::<Vec<_>>();
        files.iter().flat_map(of).collect()
    }
}

impl Checked for Files {
    fn check_files(&self, files: &mut Vec<(FileId, u64)>) -> io::Result<()> {
        files.extend(self.files.borrow().iter().map(|(f, len)| (*f, *len)));
        Ok(())
    }

    fn check_piece(&self, piece: &Piece) -> Read {
        let len = self.files.borrow()[&piece.file];
        assert_eq!((piece.to, piece.last), (len.min(piece.from + PIECE), len <= piece.from + PIECE));
        Read {
            bytes: piece.to - piece.from + self.more.get(),
            protect: false,
        }
    }
}

/// One of each kind, of 1 to 30 pieces, most with a shorter last one.
fn some_files() -> Files {
    Files::new([
        (FileId::Log(0), 30 * PIECE),
        (FileId::Log(1), 7 * PIECE + 9),
        (FileId::Sums(0), 77),
        (FileId::Extra(0), 3 * PIECE + 1),
        (FileId::GrowingExtra(1), PIECE),
        (FileId::Copy { file: 1, stretch: 7 }, 2 * PIECE - 1),
        (FileId::Run(3, 4), 11 * PIECE + 500),
        (FileId::RunExtra(3, 4), 2 * PIECE),
    ])
}

fn round(files: &Files, seed: u64) -> Vec<Id> {
    let dir = temp_dir("round");
    let mut checks = Checks::new(&dir);
    checks.begin(NOW, seed);
    let (pieces, _) = checks.finish(files, NOW);
    fs::remove_dir_all(&dir).unwrap();
    ids(&pieces)
}

#[test]
fn a_round_reads_every_piece_once_in_an_order_of_its_own() {
    let files = some_files();
    let all = files.pieces();
    let mut firsts = BTreeSet::new();
    for seed in 0..200 {
        let read = round(&files, seed);
        assert_eq!(read.len(), all.len());
        assert_eq!(read.iter().copied().collect::<BTreeSet<_>>(), all);
        assert_eq!(read, round(&files, seed));
        // Front to back, each piece would come after the one before it in its file.
        let follows = |w: &&[Id]| w[0].0 == w[1].0 && w[0].1 < w[1].1;
        let following = read.windows(2).filter(follows).count();
        assert!(following < all.len() / 2, "seed {seed}: {following} of {}", all.len());
        firsts.insert(read[0]);
    }
    assert!(firsts.len() > all.len() / 2, "{firsts:?}");
}

#[test]
fn a_closed_store_goes_on_where_it_was() {
    let (dir, files) = (temp_dir("close"), some_files());
    for pieces in [1, 3, 8, 11] {
        let mut read = Vec::new();
        let _ = fs::remove_file(dir.join(NAME));
        'round: loop {
            let mut checks = Checks::new(&dir);
            for _ in 0..pieces {
                match checks.step(&files, true, || NOW).unwrap() {
                    Step::Read(piece, _) => read.push(id(&piece)),
                    Step::Wait(left) => {
                        assert_eq!(left, EVERY);
                        break 'round;
                    }
                }
            }
            checks.save_unsaved(NOW);
        }
        assert_eq!(read.len(), files.pieces().len());
        assert_eq!(read.into_iter().collect::<BTreeSet<_>>(), files.pieces());
    }
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_crash_has_only_a_few_pieces_read_again() {
    let (dir, files) = (temp_dir("crash"), some_files());
    for pieces in 10..20 {
        let _ = fs::remove_file(dir.join(NAME));
        let (mut read, mut crashes) = (Vec::new(), 0);
        'round: loop {
            let mut checks = Checks::new(&dir);
            for _ in 0..pieces {
                match checks.step(&files, true, || NOW).unwrap() {
                    Step::Read(piece, _) => read.push(id(&piece)),
                    Step::Wait(_) => break 'round,
                }
            }
            crashes += 1;
        }
        let all = files.pieces();
        assert!(crashes > 1 && read.len() <= all.len() + crashes * AGAIN, "{} read", read.len());
        assert_eq!(read.into_iter().collect::<BTreeSet<_>>(), all);
    }
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn files_come_and_go_during_a_round() {
    let dir = temp_dir("files");
    let (gone, new) = (FileId::Log(0), FileId::Run(5, 5));
    for seed in 0..50 {
        let files = some_files();
        files.files.borrow_mut().insert(new, 20 * PIECE);
        let with_both = round(&files, seed);
        files.files.borrow_mut().remove(&new);

        let mut checks = Checks::new(&dir);
        checks.begin(NOW, seed);
        let mut read = Vec::new();
        for _ in 0..25 {
            let Step::Read(piece, _) = checks.step(&files, true, || NOW).unwrap() else {
                panic!("nothing left")
            };
            read.push(id(&piece));
        }
        files.files.borrow_mut().remove(&gone);
        files.files.borrow_mut().insert(new, 20 * PIECE);
        let rest = ids(&checks.finish(&files, NOW).0);

        let reached = with_both.iter().position(|p| *p == read[24]).unwrap();
        let expected: Vec<Id> = with_both[reached + 1..].iter().copied().filter(|p| p.0 != gone).collect();
        assert_eq!(rest, expected, "seed {seed}");
        let next = ids(&checks.finish(&files, NOW + ROUND).0);
        assert_eq!(next.len(), files.pieces().len());
        assert_eq!(next.into_iter().collect::<BTreeSet<_>>(), files.pieces());
    }
    fs::remove_dir_all(&dir).unwrap();
}

/// A store that is open: each piece it read and when, from `*now` until `until`. Between two pieces it wakes at most once.
fn open(checks: &mut Checks, files: &Files, now: &mut u64, until: u64) -> Vec<(u64, Piece)> {
    let (mut read, mut waited) = (Vec::new(), false);
    while *now < until {
        match checks.step(files, false, || *now).unwrap() {
            Step::Read(piece, _) => {
                read.push((*now, piece));
                waited = false;
            }
            Step::Wait(left) => {
                assert!(!waited && !left.is_zero(), "woken for nothing");
                *now += left.as_millis() as u64;
                waited = true;
            }
        }
    }
    read
}

#[test]
fn a_round_is_spread_over_its_time() {
    let dir = temp_dir("spread");
    let files = Files::new([(FileId::Log(0), 1000 * PIECE)]);
    let mut checks = Checks::new(&dir);
    checks.begin(NOW, 1);
    let mut now = NOW;
    let read = open(&mut checks, &files, &mut now, NOW + ROUND);
    assert_eq!(read.len(), 1000);
    let gap = ROUND / 1000;
    for (n, (at, _)) in read.iter().enumerate() {
        assert!(at.abs_diff(NOW + n as u64 * gap) <= 1000, "piece {n} at {}", at - NOW);
    }
    assert_eq!(now, NOW + ROUND);
    let next = open(&mut checks, &files, &mut now, NOW + 2 * ROUND);
    assert_eq!(next.len(), 1000);
    assert_ne!(next.iter().map(|r| r.1).collect::<Vec<_>>(), read.iter().map(|r| r.1).collect::<Vec<_>>());
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_round_catches_up_when_the_app_didnt_run() {
    let dir = temp_dir("catch-up");
    let files = Files::new([(FileId::Log(0), 3000 * PIECE)]);
    let mut read = Vec::new();
    // Open for 8 hours of each day, and not at all from the 10th to the 20th.
    for day in (0..10).chain(20..30) {
        let mut checks = Checks::new(&dir);
        let mut now = NOW + day * DAY;
        read.push(open(&mut checks, &files, &mut now, NOW + day * DAY + DAY / 3).len());
        checks.save_unsaved(now);
    }
    assert!(read[..10].iter().all(|n| (30..=45).contains(n)), "{read:?}");
    // What was left on the 20th is spread over the days that are left.
    assert!((80..=100).contains(&read[10]), "{read:?}");
    assert!(read[10..].windows(2).all(|w| w[1] >= w[0]), "{read:?}");
    // The pace counts all hours, so what the app would have read while it was closed is left, and is read at once.
    let left = 3000 - read.iter().sum::<usize>();
    assert!(left > 0 && left < 1500, "{read:?}");
    let mut now = NOW + 30 * DAY;
    assert_eq!(open(&mut Checks::new(&dir), &files, &mut now, NOW + 30 * DAY + 10_000).len(), left);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn an_overdue_round_keeps_to_the_most_and_the_next_begins_after_it() {
    let dir = temp_dir("overdue");
    let files = Files::new([(FileId::Log(0), 2000 * PIECE)]);
    for more in [0, 3 * PIECE] {
        files.more.set(more);
        let mut checks = Checks::new(&dir);
        checks.begin(NOW, 1);
        let start = NOW + 2 * ROUND;
        let took = 2000 * (PIECE + more) * 1000 / MOST;
        let mut now = start;
        let read = open(&mut checks, &files, &mut now, start + took + 3000);
        assert_eq!(read.len(), 2000);
        for w in read.windows(2) {
            let gap = (PIECE + more) * 1000 / MOST;
            assert!((gap..=gap + 1).contains(&(w[1].0 - w[0].0)), "{w:?}");
        }
        let ended = read[1999].0;
        assert!(ended >= start + took - 100);
        // The next round has all of its time.
        assert!((now - ended).abs_diff(ROUND / 2001) <= 1, "the next piece is read {} ms later", now - ended);
        assert_eq!(open(&mut checks, &files, &mut now, ended + ROUND - 1000).len(), 2000);
    }
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_small_store_wakes_only_for_its_pieces() {
    let dir = temp_dir("small");
    let files = Files::new([(FileId::Log(0), 100), (FileId::Copy { file: 0, stretch: 0 }, 100)]);
    let mut checks = Checks::new(&dir);
    let mut now = NOW;
    assert_eq!(open(&mut checks, &files, &mut now, NOW + 10 * ROUND).len(), 20);
    let mut checks = Checks::new(&temp_dir("empty"));
    let wait = |checks: &mut Checks, now| checks.step(&Files::default(), false, || now).unwrap();
    assert_eq!(wait(&mut checks, NOW), Step::Wait(EVERY));
    assert_eq!(wait(&mut checks, NOW + DAY), Step::Wait(EVERY - Duration::from_millis(DAY)));
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_clock_set_back_begins_the_rounds_time_again() {
    let dir = temp_dir("clock");
    let files = Files::new([(FileId::Log(0), 100 * PIECE)]);
    for reopened in [false, true] {
        let mut checks = Checks::new(&dir);
        checks.begin(NOW, 1);
        let mut now = NOW;
        let read = open(&mut checks, &files, &mut now, NOW + ROUND / 2);
        assert!((49..=51).contains(&read.len()));
        if reopened {
            checks.save_unsaved(now);
            checks = Checks::new(&dir);
        }
        let back = NOW - 400 * DAY;
        now = back;
        let rest = open(&mut checks, &files, &mut now, back + ROUND);
        assert_eq!(rest.len() + read.len(), 100);
        assert!(rest[1].0 - rest[0].0 > ROUND / 60, "{:?}", &rest[..2]);
        assert_eq!(now, back + ROUND);
    }
    fs::remove_dir_all(&dir).unwrap();
}

/// Every change to it, since a wrong place would leave out pieces without a word.
#[test]
fn a_damaged_state_begins_a_new_round() {
    let (dir, files) = (temp_dir("state"), some_files());
    let mut checks = Checks::new(&dir);
    checks.finish(&files, NOW);
    checks.save_unsaved(NOW);
    let state = dir.join(NAME);
    let good = fs::read(&state).unwrap();
    assert_eq!(Checks::new(&dir).finish(&files, NOW).0, []);
    for i in 0..good.len() {
        let mut flipped = good.clone();
        flipped[i] ^= 1;
        for bad in [&flipped[..], &good[..i]] {
            fs::write(&state, bad).unwrap();
            assert_eq!(Checks::new(&dir).finish(&files, NOW).0.len(), files.pieces().len(), "byte {i}");
        }
    }
    fs::remove_dir_all(&dir).unwrap();
}
