use super::full_check::{EVERY, Step};
use super::repair_tests::*;
use super::tests::{Rng, copy_dir, temp_dir};
use super::*;
use crate::faults::{self, Fault, Faults};

const NOW: u64 = 1_800_000_000;
const PROGRESS: &str = "check.progress";

/// Finishes the check that is due at `now`; the bytes it read.
fn run(log: &Log, now: u64) -> u64 {
    let mut total = 0;
    loop {
        match log.check_next(now) {
            Step::Idle(_) => return total,
            Step::Read { bytes, .. } => total += bytes,
        }
    }
}

fn whole(dir: &Path) -> Vec<PathBuf> {
    let names = names(dir).into_iter().filter(|n| n != PROGRESS);
    names.map(|n| dir.join(n)).collect()
}

fn size(dir: &Path) -> u64 {
    let len = |p: &PathBuf| fs::metadata(p).unwrap().len();
    whole(dir).iter().map(len).sum()
}

fn assert_restored(dir: &Path, original: &std::collections::BTreeMap<String, Vec<u8>>, why: &str) {
    let mut now = contents(dir);
    now.remove(PROGRESS);
    for (name, bytes) in original {
        assert!(now.get(name) == Some(bytes), "{why}: {name} differs");
    }
    assert_eq!(now.len(), original.len(), "{why}");
}

/// Nothing reads the damaged data but the check.
#[test]
fn damage_in_any_file_is_repaired_without_a_read() {
    let base = temp_dir("check-base");
    let model = filled(&base, 2 * CFG.file_target + 2 * 6400 + 3000, 0, 8);
    let original = contents(&base);
    let dir = temp_dir("check");
    let mut kinds = std::collections::BTreeSet::new();
    for seed in 0..600 {
        let mut rng = Rng(seed);
        faults::forget_unreadable(&dir);
        copy_dir(&base, &dir);
        let log = Log::open(&dir, CFG).unwrap();
        if seed % 2 == 0 {
            // The checksums are held in memory from here on.
            check(&log, &model);
        }
        let files = whole(&dir);
        // What repairs a file is in another one, so only one is damaged.
        let path = &files[rng.below(files.len() as u64) as usize];
        let len = fs::metadata(path).unwrap().len();
        kinds.insert(path.extension().unwrap().to_owned());
        let at = rng.below(len.div_ceil(64)) * 64;
        match rng.below(4) {
            0 => faults::make_unreadable(path, at..len.min(at + 64)),
            1 => {
                let run = rng.below(5) + 1;
                change(path, |b| b[at as usize..len.min(at + run * 64) as usize].fill(0x77));
            }
            2 if path.extension().unwrap() != "blk" => fs::remove_file(path).unwrap(),
            _ => spoil(path, at, &mut rng),
        }
        run(&log, NOW);
        protect(&log);
        log.close();
        assert_restored(&dir, &original, &format!("seed {seed}, {}", path.display()));
    }
    assert_eq!(kinds.len(), 5, "{kinds:?}");
    fs::remove_dir_all(&dir).unwrap();
    fs::remove_dir_all(&base).unwrap();
}

#[test]
fn a_check_continues_after_a_restart() {
    let cfg = Config {
        block_size: 64,
        file_target: 600 << 10,
    };
    let dir = temp_dir("continue");
    let mut rng = Rng(1);
    let log = Log::open(&dir, cfg).unwrap();
    while split(log.durable_end()).0 < 2 {
        commit(&log, &mut Model::new(), &mut rng);
    }
    protect(&log);
    log.close();
    let logs = |file| fs::metadata(dir.join(file_name(&cfg, file))).unwrap().len();
    let all = (0..3).map(logs).sum::<u64>();
    let mut in_log = 0;
    let mut steps = 0;
    loop {
        let log = Log::open(&dir, cfg).unwrap();
        let step = log.check_next(NOW);
        log.save_check();
        log.close();
        let Step::Read { bytes, .. } = step else {
            break;
        };
        in_log += bytes;
        steps += 1;
        assert!(steps < 100, "it starts over each time");
    }
    let extra: u64 = (0..2)
        .map(|f| fs::metadata(dir.join(repair::ecc_name(&cfg, f))).unwrap().len())
        .sum();
    assert_eq!(in_log, all + extra);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_check_is_due_again_after_its_interval() {
    let dir = temp_dir("due");
    filled(&dir, 90_000, 0, 2);
    let every = EVERY.as_secs();
    let log = Log::open(&dir, CFG).unwrap();
    assert!(run(&log, NOW) > 90_000);
    assert_eq!(log.check_next(NOW + 5), Step::Idle(EVERY - std::time::Duration::from_secs(5)));
    log.close();
    let log = Log::open(&dir, CFG).unwrap();
    assert_eq!(run(&log, NOW + every - 1), 0);
    // Set back by a year: the next is due an interval from now.
    assert_eq!(run(&log, NOW - 365 * 86400), 0);
    assert_eq!(run(&log, NOW - 365 * 86400 + every - 1), 0);
    assert!(run(&log, NOW - 365 * 86400 + every) > 90_000);
    log.close();
    fs::remove_dir_all(&dir).unwrap();
}

/// Every change to it, since a wrong place would leave out files without a word.
#[test]
fn damaged_progress_starts_the_check_over() {
    let dir = temp_dir("progress");
    filled(&dir, 90_000, 0, 2);
    let log = Log::open(&dir, CFG).unwrap();
    run(&log, NOW);
    log.close();
    let path = dir.join(PROGRESS);
    let good = fs::read(&path).unwrap();
    for i in 0..good.len() {
        let mut bad = good.clone();
        bad[i] ^= 1;
        fs::write(&path, &bad).unwrap();
        let log = Log::open(&dir, CFG).unwrap();
        assert!(matches!(log.check_next(NOW), Step::Read { bytes, .. } if bytes > 0), "byte {i}");
        log.close();
        fs::write(&path, &good[..i]).unwrap();
        let log = Log::open(&dir, CFG).unwrap();
        assert!(matches!(log.check_next(NOW), Step::Read { bytes, .. } if bytes > 0), "{i} bytes");
        log.close();
    }
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_file_removed_during_a_check_is_skipped() {
    let dir = temp_dir("skipped");
    let model = filled(&dir, 3 * CFG.file_target, 0, 4);
    for n in 0..8 {
        let copy = temp_dir("skipped-copy");
        copy_dir(&dir, &copy);
        let log = Log::open(&copy, CFG).unwrap();
        for _ in 0..n {
            log.check_next(NOW);
        }
        log.remove_file(0).unwrap();
        log.remove_file(1).unwrap();
        run(&log, NOW);
        protect(&log);
        assert_eq!(log.damaged_files(), []);
        let after = position(2, 0);
        check(&log, &model.range(after..).map(|(p, r)| (*p, r.clone())).collect());
        let removed = |name: &String| !name.contains("0000000000000000.") && !name.contains("0000000000000001.");
        assert!(names(&copy).iter().all(removed), "{:?}", names(&copy));
        log.close();
        fs::remove_dir_all(&copy).unwrap();
    }
    fs::remove_dir_all(&dir).unwrap();
}

/// With damage in the log, and in what protects it where the log is whole.
#[test]
fn a_fault_during_a_check_loses_nothing() {
    let base = temp_dir("check-faults-base");
    let model = repairable(&base);
    for (file, end) in [(1, ".ecc"), (last_file(&model), ".part")] {
        let path = path(&base, "parity-", file, end);
        let at = fs::metadata(&path).unwrap().len() / 2;
        change(&path, |b| b[at as usize] ^= 4);
    }
    let dir = temp_dir("check-faults");
    let attempt = |fault: Option<(u64, Fault)>| {
        faults::forget_unreadable(&dir);
        copy_dir(&base, &dir);
        let mut ops = 0;
        let log = Log::open(&dir, CFG).unwrap();
        let faults = Faults::install(&dir, fault, 1);
        faults::catch_crash(|| {
            run(&log, NOW);
            protect(&log);
        });
        ops += faults.ops();
        assert!(fault.is_none_or(|_| faults.fired()));
        if matches!(fault, Some((_, Fault::Crash | Fault::Torn))) {
            faults.crash_cut();
        }
        drop(faults);
        std::mem::forget(log);
        let log = Log::open(&dir, CFG).unwrap_or_else(|e| panic!("{fault:?}: doesn't reopen: {e}"));
        check(&log, &model);
        run(&log, NOW + EVERY.as_secs());
        protect(&log);
        check(&log, &model);
        assert_eq!(log.damaged_files(), [], "{fault:?}");
        log.close();
        ops
    };
    let ops = attempt(None);
    assert!(ops > 15, "{ops} operations");
    for fault in [Fault::Eio, Fault::Enospc, Fault::Crash, Fault::Torn] {
        for n in 1..=ops {
            attempt(Some((n, fault)));
        }
    }
    fs::remove_dir_all(&dir).unwrap();
    fs::remove_dir_all(&base).unwrap();
}

#[test]
fn damage_past_repair_is_reported_and_the_rest_checked() {
    let dir = temp_dir("past-repair");
    filled(&dir, 90_000, 0, 7);
    let original = size(&dir);
    let (lost, _) = stretch_blocks(&dir, 0, 0);
    let (after, _) = stretch_blocks(&dir, 0, 1);
    let (lost, after) = (&lost[..6], after[50]);
    change(&log_path(&dir, 0), |b| {
        for at in lost.iter().chain([&after]) {
            b[*at as usize..][..64].fill(0x33);
        }
    });
    change(&log_path(&dir, 1), |b| b[640..700].fill(0x33));
    let log = Log::open(&dir, CFG).unwrap();
    run(&log, NOW);
    let [damaged] = &log.damaged_files()[..] else {
        panic!("{:?}", log.damaged_files());
    };
    assert_eq!(damaged.file, file_name(&CFG, 0));
    assert_eq!(damaged.offsets, lost);
    let repaired = log.repaired_files();
    let blocks: Vec<_> = repaired.iter().map(|r| (r.file.clone(), r.offsets.clone())).collect();
    assert_eq!(blocks, [(file_name(&CFG, 0), vec![after]), (file_name(&CFG, 1), vec![640])]);
    log.close();
    assert_eq!(size(&dir), original);
    fs::remove_dir_all(&dir).unwrap();
}
