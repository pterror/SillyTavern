//! The full check: every file of a store is read again from the disk in rounds of 30 days, so that damage in data nobody
//! opens is repaired before it grows past what the extra blocks can repair. This decides which piece is read when;
//! `Checked` reads it and repairs what it finds.
//!
//! A piece's place in the round is a hash of the round's seed, its file and its number, and pieces are read by increasing
//! place. So the place reached says which are done, also of files that come and go meanwhile, and no list is kept. It is in
//! a file of its own (`check.progress`), which is derived: without a valid one a new round begins.

use std::fs::{self, OpenOptions};
use std::hash::{BuildHasher, RandomState};
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::disk;

/// How long a round takes, unless the app didn't run for long enough.
pub const EVERY: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/// Bytes of a file in a piece. A multiple of the block sizes of the log and of runs.
pub const PIECE: u64 = if cfg!(test) { 4 << 10 } else { 256 << 10 };

/// The most bytes read in a second.
pub const MOST: u64 = 1 << 20;

/// The place reached is saved after this many pieces, or with the first one after `SAVE_AFTER`.
const SAVE_PIECES: u32 = 8;
const SAVE_AFTER: Duration = Duration::from_secs(60 * 60);

pub const NAME: &str = "check.progress";
const MAGIC: &[u8; 8] = b"STCHECK2";
const SIZE: usize = 36;

/// A file with pieces to read.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum FileId {
    Log(u64),
    Sums(u64),
    /// The extra blocks of a finished log file.
    Extra(u64),
    /// The extra blocks of the growing log file's full stretches.
    GrowingExtra(u64),
    /// The copy of the growing log file's last stretch.
    Copy { file: u64, stretch: u64 },
    Run(u64, u64),
    RunExtra(u64, u64),
}

impl FileId {
    /// Changing this moves the pieces of a round that is under way.
    fn words(self) -> [u64; 3] {
        match self {
            FileId::Log(file) => [0, file, 0],
            FileId::Sums(file) => [1, file, 0],
            FileId::Extra(file) => [2, file, 0],
            FileId::GrowingExtra(file) => [3, file, 0],
            FileId::Copy { file, stretch } => [4, file, stretch],
            FileId::Run(lo, hi) => [5, lo, hi],
            FileId::RunExtra(lo, hi) => [6, lo, hi],
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Piece {
    pub file: FileId,
    pub from: u64,
    pub to: u64,
    /// The file ends with it. It may turn out to have been longer.
    pub last: bool,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Read {
    pub bytes: u64,
    /// Something that protects the growing log file was bad: `Log::protect_next` makes it again.
    pub protect: bool,
}

/// What has files to check.
pub trait Checked {
    /// Appends each file and its length. A file that something else says there should be is given too if it is missing.
    fn check_files(&self, files: &mut Vec<(FileId, u64)>) -> io::Result<()>;

    /// Reads a piece from the disk, and more if comparing or repairing it needs that. Repairs what is bad, or has it made
    /// again.
    fn check_piece(&self, piece: &Piece) -> Read;
}

/// Reads a whole round of the files in `dir`; the bytes that took.
#[cfg(test)]
pub fn whole_round(of: &impl Checked, dir: &Path, seed: u64) -> u64 {
    let mut checks = Checks::new(dir);
    checks.begin(0, seed);
    checks.finish(of, 0).1
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Round {
    seed: u64,
    /// Milliseconds since 1970.
    began: u64,
    /// The pieces up to this place are done. No piece has place 0.
    reached: u64,
}

impl Round {
    fn encode(&self) -> Vec<u8> {
        let mut out = MAGIC.to_vec();
        for n in [self.seed, self.began, self.reached] {
            out.extend_from_slice(&n.to_le_bytes());
        }
        out.extend_from_slice(&crc32c::crc32c(&out).to_le_bytes());
        out
    }

    fn decode(bytes: &[u8]) -> Option<Round> {
        let (body, crc) = bytes.split_last_chunk::<4>()?;
        let whole = bytes.len() == SIZE
            && body.starts_with(MAGIC)
            && u32::from_le_bytes(*crc) == crc32c::crc32c(body);
        let n = |i: usize| u64::from_le_bytes(body[i..i + 8].try_into().unwrap());
        whole.then(|| Round {
            seed: n(8),
            began: n(16),
            reached: n(24),
        })
    }

    fn ends(&self) -> u64 {
        self.began.saturating_add(millis(EVERY))
    }

    /// The next piece with its place, and the bytes of all that are left.
    fn left(&self, files: &[(FileId, u64)]) -> (Option<(u64, Piece)>, u64) {
        let (mut next, mut bytes) = (None::<(u64, Piece)>, 0);
        for &(file, len) in files {
            let of_file = file.words().iter().fold(self.seed, |h, w| mixed(h ^ w));
            for n in 0..len.div_ceil(PIECE) {
                // Two pieces of a round have the same place once in millions of rounds, and one of them then waits for the
                // next round.
                let place = mixed(of_file.wrapping_add(n)).max(1);
                if place <= self.reached {
                    continue;
                }
                let (from, to) = (n * PIECE, len.min((n + 1) * PIECE));
                bytes += to - from;
                if next.is_none_or(|(first, _)| place < first) {
                    next = Some((place, Piece { file, from, to, last: to == len }));
                }
            }
        }
        (next, bytes)
    }
}

/// The output function of SplitMix64, which maps no two numbers to the same one.
fn mixed(n: u64) -> u64 {
    let mut z = n.wrapping_add(0x9e37_79b9_7f4a_7c15);
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^ (z >> 31)
}

fn random() -> u64 {
    RandomState::new().hash_one(0)
}

fn millis(d: Duration) -> u64 {
    d.as_millis() as u64
}

/// The last piece read since the store was opened.
#[derive(Debug, Clone, Copy)]
struct Before {
    /// When it was done.
    at: u64,
    /// The bytes of the piece, and what was read for it.
    piece: u64,
    read: u64,
}

impl Before {
    /// How long after it the next piece is due, while `left` bytes are left until `ends`: a piece's share of the time is
    /// its share of the bytes.
    fn rest(&self, left: u64, ends: u64) -> u64 {
        let time = u128::from(ends.saturating_sub(self.at));
        let share = time * u128::from(self.piece) / u128::from((self.piece + left).max(1));
        (share as u64).max((self.read.max(self.piece) * 1000).div_ceil(MOST))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// Nothing is due for that long.
    Wait(Duration),
    Read(Piece, Read),
}

pub struct Checks {
    path: PathBuf,
    /// None until it is read.
    round: Option<Round>,
    before: Option<Before>,
    /// Pieces read since the round was saved, and when that was.
    unsaved: u32,
    saved: Option<u64>,
    failing: bool,
}

impl Checks {
    pub fn new(dir: &Path) -> Checks {
        Checks {
            path: dir.join(NAME),
            round: None,
            before: None,
            unsaved: 0,
            saved: None,
            failing: false,
        }
    }

    /// Reads the next piece if it is due, which the first one after opening is, or if `at_once`. `clock` gives
    /// milliseconds since 1970.
    pub fn step(&mut self, of: &impl Checked, at_once: bool, clock: impl Fn() -> u64) -> io::Result<Step> {
        let now = clock();
        let mut files = Vec::new();
        of.check_files(&mut files)?;
        let mut round = self.round_at(now);
        let (mut next, mut left) = round.left(&files);
        if next.is_none() && now >= round.ends() {
            round = self.begin(now, random());
            (next, left) = round.left(&files);
        }
        let Some((place, piece)) = next else {
            return Ok(Step::Wait(Duration::from_millis(round.ends() - now)));
        };
        if let Some(before) = self.before.filter(|_| !at_once) {
            let due = before.at + before.rest(left, round.ends());
            if now < due {
                return Ok(Step::Wait(Duration::from_millis(due - now)));
            }
        }
        let read = of.check_piece(&piece);
        let at = clock();
        self.before = Some(Before {
            at,
            piece: piece.to - piece.from,
            read: read.bytes,
        });
        self.round = Some(Round { reached: place, ..round });
        self.unsaved += 1;
        if self.unsaved >= SAVE_PIECES || self.saved.is_none_or(|s| at.abs_diff(s) >= millis(SAVE_AFTER)) {
            self.save(at);
        }
        Ok(Step::Read(piece, read))
    }

    /// The round under way. If the clock was set back, it counts from now on.
    fn round_at(&mut self, now: u64) -> Round {
        if let Some(b) = &mut self.before {
            b.at = b.at.min(now);
        }
        let round = self.round.or_else(|| Round::decode(&fs::read(&self.path).ok()?));
        let Some(mut round) = round else {
            return self.begin(now, random());
        };
        let set_back = round.began > now;
        round.began = round.began.min(now);
        self.round = Some(round);
        if set_back {
            self.save(now);
        }
        round
    }

    pub fn begin(&mut self, now: u64, seed: u64) -> Round {
        let round = Round {
            seed,
            began: now,
            reached: 0,
        };
        self.round = Some(round);
        self.saved = None;
        round
    }

    /// Reads what is left of the round, all at the time `now`; the pieces and the bytes that took.
    #[cfg(test)]
    pub fn finish(&mut self, of: &impl Checked, now: u64) -> (Vec<Piece>, u64) {
        let (mut pieces, mut bytes) = (Vec::new(), 0);
        while let Step::Read(piece, read) = self.step(of, true, || now).unwrap() {
            pieces.push(piece);
            bytes += read.bytes;
        }
        (pieces, bytes)
    }

    /// Saves the place reached, for the next opening.
    pub fn save_unsaved(&mut self, now: u64) {
        if self.unsaved > 0 {
            self.save(now);
        }
    }

    fn save(&mut self, now: u64) {
        let Some(round) = &self.round else { return };
        let tmp = self.path.with_extension("tmp");
        let write = || -> io::Result<()> {
            let handle = OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .open(&tmp)?;
            disk::write_hooked(&tmp, &handle, &round.encode(), 0)?;
            disk::sync(&tmp, &handle)?;
            drop(handle);
            disk::rename(&tmp, &self.path)
        };
        let written = write();
        (self.unsaved, self.saved) = (0, Some(now));
        if let Err(e) = &written
            && !self.failing
        {
            eprintln!("st-engine: can't write {}: {e}", self.path.display());
        }
        self.failing = written.is_err();
    }
}
