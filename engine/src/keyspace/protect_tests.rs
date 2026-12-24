use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use super::protect::{SHAPE, ecc_name, parse_ecc_name};
use super::run::parse_run_name;
use super::tests::{NoHooks, SMALL, key, load, small_pool, temp_dir};
use super::*;
use crate::disk;
use crate::faults::{self, Fault, Faults};
use crate::full_check::{Checked, Checks, Step, whole_round};

const BLOCK: u64 = SHAPE.block;

/// Keys that only a big run has.
const EXTRA: std::ops::Range<u64> = 5000..6000;

/// Never merges by itself.
const APART: KsConfig = KsConfig { fan_in: 1000, ..SMALL };

type Model = BTreeMap<Vec<u8>, Vec<u8>>;

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
}

fn files(dir: &Path, end: &str) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.to_str().unwrap().ends_with(end))
        .collect();
    found.sort();
    found
}

pub fn remove_extra(dir: &Path) {
    for f in files(dir, ".ecc") {
        fs::remove_file(f).unwrap();
    }
}

fn contents(dir: &Path, end: &str) -> BTreeMap<PathBuf, Vec<u8>> {
    let read = |f: PathBuf| (PathBuf::from(f.file_name().unwrap()), fs::read(&f).unwrap());
    files(dir, end).into_iter().map(read).collect()
}

fn copy_dir(from: &Path, to: &Path) {
    faults::forget_unreadable(to);
    fs::create_dir_all(to).unwrap();
    for e in fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        fs::copy(e.path(), to.join(e.file_name())).unwrap();
    }
}

fn change(path: &Path, f: impl FnOnce(&mut Vec<u8>)) {
    let mut bytes = fs::read(path).unwrap();
    f(&mut bytes);
    fs::write(path, bytes).unwrap();
}

/// Changes `n` whole blocks from block `b` on, so that the checksum of each fails.
fn spoil(bytes: &mut [u8], b: u64, n: u64) {
    let end = bytes.len().min(((b + n) * BLOCK) as usize);
    for x in &mut bytes[(b * BLOCK) as usize..end] {
        *x ^= 0x5a;
    }
}

fn try_open(dir: &Path, cfg: KsConfig) -> KsResult<Arc<Keyspace>> {
    let ks = Keyspace::open(dir, cfg, small_pool())?;
    ks.start(Box::new(NoHooks)).unwrap();
    Ok(ks)
}

fn open(dir: &Path) -> Arc<Keyspace> {
    try_open(dir, APART).unwrap()
}

fn close(ks: Arc<Keyspace>) {
    ks.stop();
    drop(ks);
}

fn protect(ks: &Keyspace) {
    while ks.protect_next() {}
}

fn full_check(ks: &Keyspace, seed: u64) {
    whole_round(ks, ks.repairs.dir(), seed);
}

/// Flushes only when told to, so that the runs don't depend on time.
fn open_to_fill(dir: &Path, fan_in: usize) -> Arc<Keyspace> {
    let pool = Pool::new(16 << 20, 64 << 10, 4, 1, 2, 2);
    let ks = Keyspace::open(dir, KsConfig { fan_in, ..SMALL }, pool).unwrap();
    ks.start(Box::new(NoHooks)).unwrap();
    ks
}

fn flush(ks: &Keyspace, end: u64) {
    ks.freeze_at(end);
    ks.wait_flushed().unwrap();
}

/// A store of several runs, or of one big run if `merged`, and some newer ones.
fn built(name: &str, entries: u64, merged: bool) -> (PathBuf, Model) {
    let dir = temp_dir(name);
    let (mut model, mut end) = (BTreeMap::new(), 0);
    let ks = open_to_fill(&dir, if merged { 2 } else { 1000 });
    for _ in 0..6 {
        load(&ks, entries / 6, &mut model, &mut end);
        flush(&ks, end);
    }
    for i in EXTRA.filter(|_| merged) {
        let (k, v) = (key(i), format!("more {i:050}").into_bytes());
        end += 1;
        ks.insert([(k.clone(), Val::Put(v.clone()))], Some((end, 1)));
        model.insert(k, v);
    }
    flush(&ks, end);
    ks.wait_merged();
    close(ks);
    if merged {
        let ks = open_to_fill(&dir, 1000);
        load(&ks, 400, &mut model, &mut end);
        flush(&ks, end);
        close(ks);
    }
    let sizes: Vec<u64> = files(&dir, ".run").iter().map(|f| fs::metadata(f).unwrap().len()).collect();
    if merged {
        assert!(sizes[0] > SHAPE.section(), "{sizes:?}: no run of two records");
    } else {
        assert!(sizes.len() > 2, "{sizes:?}");
    }
    assert_eq!(files(&dir, ".ecc").len(), sizes.len(), "a run has no extra blocks");
    (dir, model)
}

/// How many entries could be read; the others gave an error that names a file.
fn check(ks: &Keyspace, model: &Model, at: &str) -> (u64, u64) {
    let (mut right, mut failed) = (0, 0);
    for i in (0..2000).chain(EXTRA) {
        match ks.get(&key(i)) {
            Ok(v) => {
                assert_eq!(v.as_ref(), model.get(&key(i)), "{at}: key {i}");
                right += 1;
            }
            Err(KsError::Corrupt { file, .. }) => {
                assert!(file.ends_with(".run"), "{at}: {file}");
                failed += 1;
            }
            Err(e) => panic!("{at}: {e}"),
        }
    }
    if let Ok(all) = ks.scan(&key(0), &[8], usize::MAX) {
        assert!(all.iter().map(|(k, v)| (k, v)).eq(model), "{at}: a scan is wrong");
    } else {
        assert!(failed > 0, "{at}: only a scan fails");
    }
    (right, failed)
}

fn check_whole(ks: &Keyspace, model: &Model, at: &str) {
    assert_eq!(check(ks, model, at).1, 0, "{at}: some data is lost");
}

fn stretches(len: u64) -> u64 {
    len.div_ceil(BLOCK).div_ceil(crate::ecc::parity::STRETCH).max(SHAPE.least_stretches)
}

/// Does one kind of damage to one of the files.
fn damage(dir: &Path, rng: &mut Rng) {
    let mut all = files(dir, ".run");
    all.extend(files(dir, ".ecc"));
    let path = &all[rng.below(all.len() as u64) as usize];
    let len = fs::metadata(path).unwrap().len();
    if len == 0 {
        return;
    }
    let at = rng.below(len);
    match rng.below(12) {
        0..=3 => change(path, |b| b[at as usize] ^= 1 << rng.below(8)),
        4 | 5 => change(path, |b| spoil(b, at / BLOCK, 1)),
        6 | 7 => {
            let n = 1 + rng.below(60);
            change(path, |b| spoil(b, at / BLOCK, n));
        }
        8 => {
            let n = 1 + rng.below(20);
            faults::make_unreadable(path, at / BLOCK * BLOCK..len.min((at / BLOCK + n) * BLOCK));
        }
        9 => {
            let to = if rng.below(2) == 0 { at } else { len - len.min(1 + rng.below(40 * BLOCK)) };
            change(path, |b| b.truncate(to as usize));
        }
        10 => change(path, |b| b.extend((0..rng.below(300)).map(|i| i as u8))),
        _ => {
            // Without both files nothing tells of a run, if it is the newest.
            let other = path.with_extension(if path.extension().unwrap() == "run" { "ecc" } else { "run" });
            if other.exists() {
                fs::remove_file(path).unwrap();
            }
        }
    }
}

#[test]
fn random_damage_gives_right_data_or_an_error() {
    let var = |name: &str| std::env::var(name).ok().and_then(|s| s.parse::<u64>().ok());
    let first = var("ST_DAMAGE_SEED").unwrap_or(1);
    let until = Instant::now() + Duration::from_secs(var("ST_DAMAGE_SECS").unwrap_or(20));
    let bases = [
        built("random-apart", 1500, false),
        built("random-merged", 6000, true),
    ];
    let mut seed = first;
    let (mut opened, mut refused, mut right, mut failed, mut repaired) = (0, 0, 0, 0, 0);
    while Instant::now() < until {
        let mut rng = Rng(seed);
        let (base, model) = &bases[rng.below(2) as usize];
        let mut model = model.clone();
        let dir = temp_dir("random");
        copy_dir(base, &dir);
        for round in 0..3u64 {
            let at = format!("seed {seed}, round {round}");
            for _ in 0..1 + rng.below(3) {
                damage(&dir, &mut rng);
            }
            let cfg = if rng.below(2) == 0 { APART } else { SMALL };
            let ks = match try_open(&dir, cfg) {
                Ok(ks) => ks,
                Err(KsError::Corrupt { file, .. }) => {
                    assert!(file.ends_with(".run"), "{at}: {file}");
                    refused += 1;
                    break;
                }
                Err(e) => panic!("{at}: {e}"),
            };
            opened += 1;
            let (r, f) = check(&ks, &model, &at);
            (right, failed) = (right + r, failed + f);
            if rng.below(2) == 0 {
                protect(&ks);
            }
            if rng.below(2) == 0 {
                let mut end = ks.covered();
                load(&ks, 1 + rng.below(200), &mut model, &mut end);
                ks.freeze_at(end);
                ks.wait_flushed().unwrap();
                ks.wait_merged();
            }
            if rng.below(2) == 0 {
                full_check(&ks, round);
            }
            protect(&ks);
            let after = check(&ks, &model, &at).1;
            assert!(f > 0 || after == 0, "{at}: {after} lost later");
            repaired += ks.repaired_files().iter().map(|r| r.blocks).sum::<u64>();
            assert_eq!(f + after == 0, ks.damaged_files().is_empty(), "{at}: {:?}", ks.damaged_files());
            close(ks);
            if after > 0 {
                break;
            }
        }
        faults::forget_unreadable(&dir);
        fs::remove_dir_all(&dir).unwrap();
        seed += 1;
    }
    eprintln!(
        "random damage: seeds {first}..{seed}, {opened} opened, {refused} refused, {right} entries right, {failed} \
         failed, {repaired} blocks repaired"
    );
    assert!(refused > 0 && failed > 0 && repaired > 0 && right > failed);
    for (dir, _) in bases {
        fs::remove_dir_all(&dir).unwrap();
    }
}

/// Every part of a run: its data, index, top block, filter and footer.
#[test]
fn a_bad_bit_anywhere_is_repaired() {
    let (dir, model) = built("bit", 1500, false);
    let run = &files(&dir, ".run")[0];
    let original = fs::read(run).unwrap();
    for at in (0..original.len()).step_by(97).chain(original.len() - 300..original.len()) {
        change(run, |b| b[at] ^= 4);
        let ks = open(&dir);
        check_whole(&ks, &model, &format!("byte {at}"));
        full_check(&ks, at as u64);
        let repaired = ks.repaired_files();
        let name = run.file_name().unwrap().to_str().unwrap();
        assert_eq!((repaired.len(), &*repaired[0].file, repaired[0].written), (1, name, true));
        assert_eq!(repaired[0].offsets, [at as u64 / BLOCK * BLOCK]);
        close(ks);
        assert!(fs::read(run).unwrap() == original, "byte {at}");
    }
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn neighboring_bad_blocks_are_repaired_everywhere() {
    let (dir, model) = built("neighbors", 6000, true);
    let run = &files(&dir, ".run")[0];
    let original = fs::read(run).unwrap();
    let len = original.len() as u64;
    let blocks = len.div_ceil(BLOCK);
    let run_of = 5 * SHAPE.least_stretches;
    for b in (0..blocks).step_by(run_of as usize - 3).chain([blocks - run_of]) {
        for unreadable in [false, true] {
            if unreadable {
                for i in b..blocks.min(b + run_of) {
                    faults::make_unreadable(run, i * BLOCK..len.min((i + 1) * BLOCK));
                }
            } else {
                change(run, |x| spoil(x, b, run_of));
            }
            let ks = open(&dir);
            let at = format!("block {b} of {blocks}, unreadable: {unreadable}");
            check_whole(&ks, &model, &at);
            full_check(&ks, 1);
            assert_eq!(ks.damaged_files(), [], "{at}");
            close(ks);
            assert!(fs::read(run).unwrap() == original, "{at}");
        }
    }
    faults::forget_unreadable(&dir);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn five_bad_blocks_of_a_stretch_are_repaired_and_six_reported() {
    let (dir, model) = built("five", 6000, true);
    let run = &files(&dir, ".run")[0];
    let ecc = run.with_extension("ecc");
    let (original, extra) = (fs::read(run).unwrap(), fs::read(&ecc).unwrap());
    let n = stretches(SHAPE.section());
    let table = (SHAPE.full_record() - 5 * n * BLOCK) / 2;
    for (in_run, in_ecc) in [(5, 0), (3, 2), (1, 4), (6, 0), (4, 2), (1, 5)] {
        let at = format!("{in_run} blocks of the run, {in_ecc} extra ones");
        change(run, |b| (0..in_run).for_each(|i| spoil(b, 7 + i * n, 1)));
        // The extra blocks of a stretch are as far apart as its other ones.
        change(&ecc, |b| {
            for i in 0..in_ecc {
                b[(table + (7 % n + i * n) * BLOCK) as usize] ^= 1;
            }
        });
        let ks = open(&dir);
        let failed = check(&ks, &model, &at).1;
        if in_run + in_ecc <= 5 {
            assert_eq!(failed, 0, "{at}");
            full_check(&ks, 1);
            protect(&ks);
            assert!(fs::read(run).unwrap() == original && fs::read(&ecc).unwrap() == extra, "{at}");
            assert_eq!(ks.damaged_files(), []);
        } else {
            assert!(failed > 0, "{at}");
            let [damaged] = &ks.damaged_files()[..] else {
                panic!("{at}: {:?}", ks.damaged_files())
            };
            assert_eq!(damaged.file, run.file_name().unwrap().to_str().unwrap());
        }
        close(ks);
        fs::write(run, &original).unwrap();
        fs::write(&ecc, &extra).unwrap();
    }
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_run_of_the_wrong_length_is_repaired_or_named() {
    let (dir, model) = built("length", 6000, true);
    let run = &files(&dir, ".run")[0];
    let original = fs::read(run).unwrap();
    let most = 5 * SHAPE.least_stretches * BLOCK;
    for less in [1, 10, 63, 64, 100, 700, most - BLOCK] {
        change(run, |b| b.truncate(b.len() - less as usize));
        let ks = open(&dir);
        check_whole(&ks, &model, &format!("{less} bytes less"));
        full_check(&ks, less);
        close(ks);
        assert!(fs::read(run).unwrap() == original, "{less} bytes less");
    }
    for more in [1, 64, 5000] {
        change(run, |b| b.extend(vec![7; more]));
        close(open(&dir));
        assert!(fs::read(run).unwrap() == original, "{more} bytes more");
    }
    // The last record has more blocks than its extra ones can make.
    change(run, |b| b.truncate(SHAPE.section() as usize));
    let ks = try_open(&dir, APART);
    let e = ks.err().expect("a run without its end was opened").to_string();
    assert!(e.contains(run.to_str().unwrap()), "{e}");
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_missing_run_is_made_again_or_named() {
    let dir = temp_dir("missing");
    let ks = open_to_fill(&dir, 1000);
    let (mut model, mut end) = (BTreeMap::new(), 0);
    for n in [1200, 20, 20] {
        load(&ks, n, &mut model, &mut end);
        flush(&ks, end);
    }
    close(ks);
    let runs = files(&dir, ".run");
    let original = contents(&dir, ".run");
    let len = |f: &PathBuf| fs::metadata(f).unwrap().len();
    let (small, big): (Vec<_>, Vec<_>) =
        runs.iter().partition(|f| len(f) <= 5 * SHAPE.least_stretches * BLOCK);
    assert!(small.contains(&runs.last().unwrap()) && small.len() >= 2 && !big.is_empty());
    for run in small {
        fs::remove_file(run).unwrap();
        let ks = Keyspace::open_read_only(&dir, APART, small_pool()).unwrap();
        check_whole(&ks, &model, "read-only");
        drop(ks);
        assert!(!run.exists());
        let ks = open(&dir);
        check_whole(&ks, &model, "made again");
        assert_eq!(ks.repaired_files().len(), 1);
        close(ks);
        assert!(contents(&dir, ".run") == original);
    }
    for run in big {
        let bytes = fs::read(run).unwrap();
        fs::remove_file(run).unwrap();
        let e = try_open(&dir, APART).err().expect("opened without a run").to_string();
        assert!(e.contains(run.to_str().unwrap()), "{e}");
        fs::write(run, bytes).unwrap();
    }
    check_whole(&open(&dir), &model, "put back");
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn runs_without_extra_blocks_get_the_same_ones_later() {
    for (entries, merged) in [(1500, false), (6000, true)] {
        let (dir, model) = built("later", entries, merged);
        let original = contents(&dir, ".ecc");
        remove_extra(&dir);
        // One is too short.
        let (name, bytes) = original.iter().next().unwrap();
        fs::write(dir.join(name), &bytes[..100]).unwrap();
        let ks = open(&dir);
        protect(&ks);
        assert!(contents(&dir, ".ecc") == original);
        check_whole(&ks, &model, "later");
        close(ks);
        fs::remove_dir_all(&dir).unwrap();
    }
}

#[test]
fn no_extra_blocks_are_made_from_damaged_data() {
    let (dir, model) = built("damaged-before", 1500, false);
    remove_extra(&dir);
    let run = &files(&dir, ".run")[1];
    change(run, |b| b[100] ^= 1);
    let ks = open(&dir);
    protect(&ks);
    let name = run.file_name().unwrap().to_str().unwrap();
    assert_eq!(ks.damaged_files()[0].file, name);
    assert!(!run.with_extension("ecc").exists());
    assert_eq!(files(&dir, ".ecc").len(), files(&dir, ".run").len() - 1);
    assert_eq!(files(&dir, ".tmp"), [] as [PathBuf; 0]);
    assert!(check(&ks, &model, "one damaged").1 > 0);
    close(ks);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn the_full_check_repairs_what_nobody_reads() {
    let (dir, _) = built("check", 6000, true);
    let (runs, eccs) = (contents(&dir, ".run"), contents(&dir, ".ecc"));
    let mut rng = Rng(5);
    for f in files(&dir, ".run").iter().chain(&files(&dir, ".ecc")) {
        let len = fs::metadata(f).unwrap().len();
        for seed in 0..8 {
            let at = rng.below(len);
            change(f, |b| b[at as usize] ^= 1);
            let ks = open(&dir);
            full_check(&ks, seed);
            protect(&ks);
            close(ks);
            assert!(contents(&dir, ".run") == runs, "byte {at} of {}", f.display());
            assert!(contents(&dir, ".ecc") == eccs, "byte {at} of {}", f.display());
        }
    }
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_round_reads_the_bytes_of_every_run() {
    let (dir, _) = built("bytes", 1500, false);
    let ks = open(&dir);
    let mut listed = Vec::new();
    ks.check_files(&mut listed).unwrap();
    let on_disk = [".run", ".ecc"].map(|end| contents(&dir, end)).into_iter().flatten();
    let on_disk: u64 = on_disk.map(|(_, bytes)| bytes.len() as u64).sum();
    assert_eq!(listed.iter().map(|f| f.1).sum::<u64>(), on_disk);
    assert!(whole_round(&*ks, &dir, 1) >= on_disk);
    close(ks);
    fs::remove_dir_all(&dir).unwrap();
}

/// A run that can't have extra blocks since it is damaged: each try reads all of it.
#[test]
fn a_round_tries_a_failing_run_a_few_times_at_most() {
    let (dir, _) = built("failing", 6000, true);
    let run = &files(&dir, ".run")[0];
    remove_extra(&dir);
    change(run, |b| b[100] ^= 1);
    let ks = open(&dir);
    protect(&ks);
    let mut checks = Checks::new(&dir);
    checks.begin(0, 3);
    let (mut pieces, mut tries) = (0, 0);
    while let Step::Read(..) = checks.step(&*ks, true, || 0).unwrap() {
        pieces += 1;
        if ks.protect_next() {
            tries += 1;
            protect(&ks);
        }
    }
    assert!(pieces > 20, "{pieces} pieces");
    assert_eq!(tries, 1);
    assert_eq!(ks.damaged_files().len(), 1);
    close(ks);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn runs_merge_away_during_a_round() {
    let (dir, model) = built("merged-away", 1500, false);
    for n in 0..20 {
        let copy = temp_dir("merged-away-copy");
        copy_dir(&dir, &copy);
        let ks = open(&copy);
        let mut checks = Checks::new(&copy);
        checks.begin(0, n);
        for _ in 0..n {
            checks.step(&*ks, true, || 0).unwrap();
        }
        checks.save_unsaved(0);
        close(ks);
        let ks = try_open(&copy, KsConfig { fan_in: 2, ..SMALL }).unwrap();
        ks.wait_merged();
        let mut checks = Checks::new(&copy);
        checks.finish(&*ks, 0);
        assert!(!ks.protect_next(), "whole extra blocks were found bad");
        assert_eq!((ks.damaged_files(), ks.repaired_files()), (vec![], vec![]));
        check_whole(&ks, &model, "merged");
        close(ks);
        fs::remove_dir_all(&copy).unwrap();
    }
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_merge_repairs_what_it_reads_and_leaves_out_what_is_lost() {
    let (dir, model) = built("merge", 3000, false);
    let runs = files(&dir, ".run");
    for run in &runs {
        change(run, |b| spoil(b, 3, 4));
    }
    let ks = try_open(&dir, KsConfig { fan_in: 2, ..SMALL }).unwrap();
    ks.wait_merged();
    assert!(ks.stats().merges > 0);
    check_whole(&ks, &model, "merged");
    close(ks);
    fs::remove_dir_all(&dir).unwrap();

    let (dir, model) = built("merge-lost", 3000, false);
    let runs = files(&dir, ".run");
    assert!(runs.len() > 5);
    let lost = &runs[2];
    change(lost, |b| b[100] ^= 1);
    fs::remove_file(lost.with_extension("ecc")).unwrap();
    let ks = try_open(&dir, KsConfig { fan_in: 2, ..SMALL }).unwrap();
    ks.wait_merged();
    assert!(lost.exists());
    assert_eq!(ks.damaged_files().len(), 1);
    assert!(ks.stats().runs < runs.len() as u64);
    assert!(check(&ks, &model, "one lost").1 > 0);
    close(ks);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_repair_that_cant_be_written_still_gives_the_data() {
    let (dir, model) = built("unwritten", 1500, false);
    let run = &files(&dir, ".run")[0];
    let original = fs::read(run).unwrap();
    change(run, |b| b[70] ^= 1);
    let spoiled = fs::read(run).unwrap();

    let ks = Keyspace::open_read_only(&dir, APART, small_pool()).unwrap();
    check_whole(&ks, &model, "read-only");
    assert!(!ks.repaired_files()[0].written && fs::read(run).unwrap() == spoiled);
    drop(ks);

    let ks = open(&dir);
    let refuse = Faults::install(&dir, Some((1, Fault::Eio)), 1);
    assert_eq!(ks.get(&key(0)).unwrap().as_ref(), model.get(&key(0)));
    check_whole(&ks, &model, "refused once");
    assert!(refuse.fired());
    let repaired = ks.repaired_files();
    drop(refuse);
    assert_eq!(repaired.len(), 1);
    ks.pool().cache.remove(|_| true);
    check_whole(&ks, &model, "written later");
    assert!(ks.repaired_files()[0].written && fs::read(run).unwrap() == original);
    close(ks);
    fs::remove_dir_all(&dir).unwrap();
}

/// A crash came before the extra blocks of a merged run were in place.
#[test]
fn a_merged_run_without_extra_blocks_is_merged_again() {
    let (dir, model) = built("again", 1500, false);
    let apart = contents(&dir, "");
    let merge = |dir: &Path| {
        let ks = try_open(dir, KsConfig { fan_in: 2, ..SMALL }).unwrap();
        ks.wait_merged();
        check_whole(&ks, &model, "merged");
        close(ks);
    };
    merge(&dir);
    let merged = contents(&dir, "");
    let restore = |files: &BTreeMap<PathBuf, Vec<u8>>| {
        files.iter().for_each(|(name, bytes)| fs::write(dir.join(name), bytes).unwrap());
    };
    let wide = files(&dir, ".run")
        .into_iter()
        .max_by_key(|f| fs::metadata(f).unwrap().len())
        .unwrap();

    restore(&apart);
    fs::remove_file(wide.with_extension("ecc")).unwrap();
    let ks = Keyspace::open_read_only(&dir, APART, small_pool()).unwrap();
    check_whole(&ks, &model, "read-only");
    assert!(wide.exists());
    drop(ks);
    let ks = open(&dir);
    check_whole(&ks, &model, "without the merged run");
    assert!(!wide.exists());
    close(ks);
    merge(&dir);

    // With its extra blocks, it replaces the others.
    restore(&apart);
    restore(&merged);
    close(open(&dir));
    assert!(contents(&dir, ".run") == contents_of(&merged, ".run") && contents(&dir, ".ecc") == contents_of(&merged, ".ecc"));
    // What it was made from is gone in part: it is all there is.
    fs::remove_file(wide.with_extension("ecc")).unwrap();
    let ks = open(&dir);
    check_whole(&ks, &model, "without extra blocks");
    protect(&ks);
    assert!(wide.with_extension("ecc").exists());
    close(ks);
    fs::remove_dir_all(&dir).unwrap();
}

fn contents_of(files: &BTreeMap<PathBuf, Vec<u8>>, end: &str) -> BTreeMap<PathBuf, Vec<u8>> {
    let of_kind = |f: &PathBuf| f.to_str().unwrap().ends_with(end);
    files.iter().filter(|(f, _)| of_kind(f)).map(|(f, b)| (f.clone(), b.clone())).collect()
}

const SIMULATED: KsConfig = KsConfig { fan_in: 2, ..SMALL };

struct Work {
    /// What the store holds, by how far it covers the log.
    states: BTreeMap<u64, Model>,
    /// Flushed for certain.
    flushed: u64,
    leaked: Option<Arc<Keyspace>>,
}

/// Flushes, merges, repairs, makes extra blocks for runs that lost them, and checks, all in one thread.
fn workload(dir: &Path, seed: u64) -> Work {
    let mut w = Work {
        states: BTreeMap::from([(0, Model::new())]),
        flushed: 0,
        leaked: None,
    };
    faults::catch_crash(|| {
        let mut rng = Rng(seed);
        let (mut model, mut end) = (BTreeMap::new(), 0);
        for opening in 0..3u64 {
            let Ok(ks) = Keyspace::open(dir, SIMULATED, Pool::simulated(1 << 20, 64 << 10, 2, 2, seed)) else {
                return;
            };
            w.leaked = Some(ks.clone());
            let ks = std::mem::ManuallyDrop::new(ks);
            ks.start(Box::new(NoHooks)).unwrap();
            assert!(ks.covered() >= w.flushed);
            if ks.covered() != end {
                return;
            }
            for _ in 0..5 {
                load(&ks, 30 + rng.below(100), &mut model, &mut end);
                w.states.insert(end, model.clone());
                ks.freeze_at(end);
                if ks.wait_flushed().is_err() && ks.wait_flushed().is_err() {
                    return;
                }
                w.flushed = end;
                if rng.below(2) == 0 {
                    ks.wait_merged();
                }
                check_whole(&ks, &model, "working");
            }
            full_check(&ks, opening);
            protect(&ks);
            ks.stop();
            drop(std::mem::ManuallyDrop::into_inner(ks));
            w.leaked = None;
            let runs = files(dir, ".run");
            let run = &runs[rng.below(runs.len() as u64) as usize];
            if opening == 0 {
                change(run, |b| b[10] ^= 1);
            } else {
                let _ = fs::remove_file(run.with_extension("ecc"));
            }
        }
    });
    w
}

fn check_reopened(dir: &Path, w: &Work, at: &str) {
    let ks = try_open(dir, APART).unwrap_or_else(|e| panic!("{at}: doesn't open: {e}"));
    assert!(ks.covered() >= w.flushed, "{at}: a flush is lost");
    let model = &w.states[&ks.covered()];
    check_whole(&ks, model, at);
    protect(&ks);
    full_check(&ks, 1000);
    assert!(!ks.protect_next(), "{at}: bad extra blocks were made");
    let runs: Vec<RunId> = files(dir, ".run").iter().map(|f| id_of(f)).collect();
    let eccs: Vec<RunId> = files(dir, ".ecc").iter().map(|f| ecc_id_of(f)).collect();
    assert_eq!(runs, eccs, "{at}");
    assert_eq!(files(dir, ".ecc.tmp"), [] as [PathBuf; 0], "{at}");
    close(ks);
}

fn id_of(f: &Path) -> RunId {
    parse_run_name(f.file_name().unwrap().to_str().unwrap()).unwrap()
}

fn ecc_id_of(f: &Path) -> RunId {
    let id = parse_ecc_name(f.file_name().unwrap().to_str().unwrap()).unwrap();
    assert_eq!(f.file_name().unwrap().to_str().unwrap(), ecc_name(id));
    id
}

/// At `points` operations of the workload for each seed, or at every one if it has no more. `ST_FAULT_POINTS` sets another
/// number.
fn each_operation(fault: Fault, cut: bool, points: u64, then: impl Fn(&Path, &Work, u64, &str)) {
    let points = std::env::var("ST_FAULT_POINTS").ok().and_then(|s| s.parse().ok()).unwrap_or(points);
    for seed in 1..3 {
        let dir = temp_dir("count");
        fs::create_dir_all(&dir).unwrap();
        let faults = Faults::install(&dir, None, seed);
        let w = workload(&dir, seed);
        assert_eq!(w.states.len(), 16, "a run without a fault failed");
        let ops = faults.ops();
        eprintln!("seed {seed}: {ops} operations");
        drop(faults);
        check_reopened(&dir, &w, "no fault");
        fs::remove_dir_all(&dir).unwrap();
        for n in (1..=ops).step_by((ops / points).max(1) as usize) {
            let at = format!("seed {seed}, {fault:?} at operation {n} of {ops}");
            let dir = temp_dir("fault");
            fs::create_dir_all(&dir).unwrap();
            let faults = Faults::install(&dir, Some((n, fault)), seed ^ n);
            let w = workload(&dir, seed);
            assert!(faults.fired(), "{at}: the fault never came");
            if cut {
                faults.crash_cut();
            }
            drop(faults);
            then(&dir, &w, n, &at);
            fs::remove_dir_all(&dir).unwrap();
        }
    }
}

#[test]
fn a_crash_at_any_operation_loses_nothing() {
    each_operation(Fault::Crash, true, 150, |dir, w, _, at| check_reopened(dir, w, at));
}

#[test]
fn a_disk_error_at_any_operation_loses_nothing() {
    for fault in [Fault::Eio, Fault::Enospc, Fault::Torn] {
        each_operation(fault, false, 50, |dir, w, _, at| check_reopened(dir, w, at));
    }
}

#[test]
fn damage_after_a_crash_is_repaired_or_reported() {
    let counts = std::cell::Cell::new((0, 0));
    each_operation(Fault::Crash, true, 150, |dir, w, n, at| {
        let mut all = files(dir, ".run");
        all.extend(files(dir, ".ecc"));
        if all.is_empty() {
            return;
        }
        let mut rng = Rng(n);
        let f = &all[rng.below(all.len() as u64) as usize];
        change(f, |b| {
            let i = rng.below(b.len() as u64) as usize;
            b[i] ^= 1 << rng.below(8);
        });
        let (whole, reported) = counts.get();
        let failed = match try_open(dir, APART) {
            Err(KsError::Corrupt { .. }) => 1,
            Err(e) => panic!("{at}: {e}"),
            Ok(ks) => {
                assert!(ks.covered() >= w.flushed, "{at}: a flush is lost");
                check(&ks, &w.states[&ks.covered()], at).1
            }
        };
        counts.set(if failed == 0 { (whole + 1, reported) } else { (whole, reported + 1) });
    });
    let (whole, reported) = counts.get();
    eprintln!("{whole} repaired or not hit, {reported} reported");
    assert!(whole > 9 * reported, "{whole}, {reported}");
}

#[test]
fn unfinished_files_are_deleted_at_opening() {
    let (dir, model) = built("unfinished", 1500, false);
    let tmp = dir.join(run_name(3, 9)).with_extension("tmp");
    let ecc_tmp = protect::ecc_tmp(&tmp);
    for f in [&tmp, &ecc_tmp] {
        fs::write(f, b"half").unwrap();
    }
    check_whole(&open(&dir), &model, "unfinished");
    assert!(!tmp.exists() && !ecc_tmp.exists());
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_new_footer_gets_new_extra_blocks() {
    let (dir, _) = built("restamp", 6000, true);
    for run in files(&dir, ".run") {
        let (lo, hi) = id_of(&run);
        let loaded = dir.join("load.run");
        fs::copy(&run, &loaded).unwrap();
        fs::copy(run.with_extension("ecc"), protect::ecc_tmp(&loaded)).unwrap();
        run::restamp(&loaded, 1 << 40, (lo + 5, hi + 5)).unwrap();
        assert_eq!(Run::open(&loaded, lo + 5, hi + 5).unwrap().covered, 1 << 40);

        let other = temp_dir("restamped");
        fs::create_dir_all(&other).unwrap();
        fs::rename(&loaded, other.join(run_name(lo + 5, hi + 5))).unwrap();
        let ecc = other.join(ecc_name((lo + 5, hi + 5)));
        fs::rename(protect::ecc_tmp(&loaded), &ecc).unwrap();
        let repairs = Repairs::new(&other, false);
        let len = fs::metadata(&run).unwrap().len();
        assert!(repairs.seems_protected((lo + 5, hi + 5), len));
        assert!(repairs.check((lo + 5, hi + 5), (0, len)) >= len);
        let extra = SHAPE.records_size(len);
        assert!(repairs.check_extra((lo + 5, hi + 5), len, (0, extra)) >= extra);
        assert_eq!(repairs.repaired_files(), []);
        assert_eq!(repairs.next_unprotected(), None);
        fs::remove_dir_all(&other).unwrap();
    }
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_run_that_reads_back_wrong_gets_no_extra_blocks() {
    let dir = temp_dir("readback");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("a.tmp");
    fs::write(&path, vec![1; 1000]).unwrap();
    let mut maker = protect::Maker::new(&path, &protect::ecc_tmp(&path)).unwrap();
    maker.extend(&[2; 1000]);
    assert!(maker.finish().is_err());
    disk::remove(&path).unwrap();
    fs::remove_dir_all(&dir).unwrap();
}
