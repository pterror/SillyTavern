use std::collections::BTreeMap;

use super::repair::ecc_shape;
use super::tests::{Rng, copy_dir, rec, temp_dir, text};
use super::*;
use crate::ecc::parity::{SECTION, STRETCH};
use crate::faults::{self, Fault, Faults};
use format::Value;

/// Stretches of 6400 bytes, and files of 7 of them.
pub(super) const CFG: Config = Config {
    block_size: 64,
    file_target: 40 << 10,
};
const BLOCK: u64 = CFG.block_size;
const STRETCH_BYTES: u64 = STRETCH * BLOCK;

/// The records by position, as they were committed.
pub(super) type Model = BTreeMap<u64, Record>;

fn record(rng: &mut Rng) -> Record {
    let filler = (b'a' + rng.below(26) as u8) as char;
    let words = format!(
        "{:016x}{}",
        rng.next(),
        filler.to_string().repeat(rng.below(300) as usize)
    );
    rec(
        "textValue",
        vec![
            Value::Sel(0, rng.below(5)),
            Value::Field(format::FieldRef::Code(1)),
            text(&words),
            Value::Absent,
            Value::Absent,
        ],
    )
}

pub(super) fn commit(log: &Log, model: &mut Model, rng: &mut Rng) {
    let recs: Vec<Record> = (0..1 + rng.below(4)).map(|_| record(rng)).collect();
    let positions = log.append_wait(recs.clone()).unwrap();
    model.extend(positions.into_iter().zip(recs));
}

pub(super) fn protect(log: &Log) {
    while log.protect_next() {}
    while log.save_next() {}
    while let Some(file) = log.next_unprotected() {
        let _ = log.check_file(file);
    }
}

/// A closed log of `bytes` or a little more, protected but for the last `lag` commits.
pub(super) fn filled(dir: &Path, bytes: u64, lag: usize, seed: u64) -> Model {
    let (mut model, mut rng) = (Model::new(), Rng(seed));
    let log = Log::open(dir, CFG).unwrap();
    let written = |log: &Log| {
        let (file, offset) = split(log.durable_end());
        file * CFG.file_target + offset
    };
    while written(&log) < bytes {
        commit(&log, &mut model, &mut rng);
        if rng.below(3) == 0 {
            protect(&log);
        }
    }
    protect(&log);
    for _ in 0..lag {
        commit(&log, &mut model, &mut rng);
    }
    log.close();
    model
}

pub(super) fn path(dir: &Path, prefix: &str, file: u64, end: &str) -> PathBuf {
    let name = file_name(&CFG, file);
    dir.join(name.replace("log-", prefix).replace(".blk", end))
}

pub(super) fn log_path(dir: &Path, file: u64) -> PathBuf {
    path(dir, "log-", file, ".blk")
}

pub(super) fn names(dir: &Path) -> Vec<String> {
    let names = fs::read_dir(dir).unwrap();
    let mut names: Vec<String> = names
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

pub(super) fn copies(dir: &Path) -> Vec<PathBuf> {
    let names = names(dir).into_iter().filter(|n| n.starts_with("copy-"));
    names.map(|n| dir.join(n)).collect()
}

/// Every file's bytes, by name.
pub(super) fn contents(dir: &Path) -> BTreeMap<String, Vec<u8>> {
    let read = |n: String| (n.clone(), fs::read(dir.join(n)).unwrap());
    names(dir).into_iter().map(read).collect()
}

pub(super) fn change(path: &Path, f: impl FnOnce(&mut Vec<u8>)) {
    let mut bytes = fs::read(path).unwrap();
    f(&mut bytes);
    fs::write(path, bytes).unwrap();
}

/// Changes one bit of the block at `at`, or as many bits as the end of the file leaves.
pub(super) fn spoil(path: &Path, at: u64, rng: &mut Rng) {
    change(path, |b| {
        let len = (b.len() as u64 - at).min(BLOCK);
        b[(at + rng.below(len)) as usize] ^= 1 << rng.below(8);
    });
}

pub(super) fn check(log: &Log, model: &Model) {
    for (pos, r) in model {
        match log.read(*pos) {
            Ok(got) => assert_eq!(&got, r, "wrong data at {pos}"),
            Err(e) => panic!("{pos} doesn't read: {e}"),
        }
    }
    // Every block, since reading the records leaves out those that hold only checksums of groups.
    let first = model
        .first_key_value()
        .map_or(0, |(pos, _)| position(split(*pos).0, 0));
    let mut all = Model::new();
    let mut from = first;
    loop {
        let (batch, next) = log.iterate(from, 100).unwrap();
        if batch.is_empty() {
            break;
        }
        all.extend(batch);
        from = next;
    }
    assert!(&all == model, "other records than those committed");
}

pub(super) fn assert_same(dir: &Path, expected: &BTreeMap<String, Vec<u8>>) {
    let now = contents(dir);
    let names = |c: &BTreeMap<String, Vec<u8>>| c.keys().cloned().collect::<Vec<_>>();
    assert_eq!(names(&now), names(expected));
    for (name, bytes) in &now {
        assert!(bytes == &expected[name], "{name} differs");
    }
}

pub(super) fn last_file(model: &Model) -> u64 {
    split(*model.last_key_value().unwrap().0).0
}

/// Damages a file of any kind in a way a disk or a file system could.
fn damage(dir: &Path, rng: &mut Rng) {
    let names = names(dir);
    let name = &names[rng.below(names.len() as u64) as usize];
    let path = dir.join(name);
    let len = fs::metadata(&path).unwrap().len();
    if len == 0 {
        return;
    }
    let blocks = len.div_ceil(BLOCK);
    let first = rng.below(blocks) * BLOCK;
    match rng.below(12) {
        0..=3 => spoil(&path, first, rng),
        4..=6 => {
            let run = [1, 2, 5, 6, 12, 40][rng.below(6) as usize];
            let end = len.min(first + run * BLOCK);
            let zeros = rng.below(2) == 0;
            change(&path, |b| {
                for x in &mut b[first as usize..end as usize] {
                    *x = if zeros { 0 } else { rng.next() as u8 };
                }
            });
        }
        7 | 8 => {
            for _ in 0..rng.below(8) {
                let at = rng.below(blocks) * BLOCK;
                spoil(&path, at, rng);
            }
        }
        9 => {
            for b in 0..1 + rng.below(8) {
                let at = first + b * BLOCK;
                if at < len {
                    faults::make_unreadable(&path, at..len.min(at + BLOCK));
                }
            }
        }
        10 => {
            let len = rng.below(len);
            change(&path, |b| b.truncate(len as usize));
            faults::set_len(&path, len).unwrap();
        }
        _ => {
            fs::remove_file(&path).unwrap();
            faults::forget_unreadable(&path);
        }
    }
}

/// Damages all kinds of files at random, reads, appends, and damages again: what reads is always what was committed.
#[test]
fn random_damage_gives_the_right_data_or_an_error() {
    let secs = std::env::var("ST_FUZZ_SECS")
        .ok()
        .and_then(|s| s.parse().ok());
    let until = std::time::Instant::now() + std::time::Duration::from_secs_f64(secs.unwrap_or(8.0));
    let bases: Vec<(PathBuf, Model)> = (0..6)
        .map(|i| {
            let dir = temp_dir("random-base");
            let model = filled(&dir, 30_000 + i * 17_000, i as usize % 3, i);
            (dir, model)
        })
        .collect();
    let first: u64 = std::env::var("ST_SIM_SEED")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(1);
    let (mut opened, mut refused, mut read, mut failed, mut repaired) = (0, 0, 0u64, 0u64, 0u64);
    let mut seed = first;
    while std::time::Instant::now() < until {
        let mut rng = Rng(seed);
        let (base, model) = &bases[rng.below(bases.len() as u64) as usize];
        let mut model = model.clone();
        let dir = temp_dir("random");
        faults::forget_unreadable(&dir);
        copy_dir(base, &dir);
        for round in 0..3 {
            for _ in 0..1 + rng.below(3) {
                damage(&dir, &mut rng);
            }
            let log = match Log::open(&dir, CFG) {
                Ok(log) => log,
                Err(LogError::Corrupt(_) | LogError::Io(_) | LogError::Damaged { .. }) => {
                    refused += 1;
                    break;
                }
                Err(e) => panic!("seed {seed}, round {round}: {e}"),
            };
            opened += 1;
            let mut check = |model: &mut Model, bad: &mut Vec<u64>| {
                for (pos, r) in model.iter() {
                    match log.read(*pos) {
                        Ok(got) if &got == r => read += 1,
                        Ok(_) if log.is_unverified(split(*pos).0).unwrap() => bad.push(*pos),
                        Ok(got) => {
                            panic!("seed {seed}, round {round}: {got:?} at {pos}, not {r:?}")
                        }
                        Err(LogError::Damaged { .. } | LogError::Removed(_)) => bad.push(*pos),
                        Err(LogError::Position(..)) if *pos >= log.durable_end() => bad.push(*pos),
                        Err(_) if log.is_unverified(split(*pos).0).unwrap_or(true) => {
                            bad.push(*pos)
                        }
                        Err(e) => panic!("seed {seed}, round {round}: {e}"),
                    }
                }
            };
            let mut bad = Vec::new();
            check(&mut model, &mut bad);
            failed += bad.len() as u64;
            for pos in bad {
                model.remove(&pos);
            }
            for _ in 0..rng.below(12) {
                commit(&log, &mut model, &mut rng);
                if rng.below(3) == 0 {
                    protect(&log);
                }
            }
            if rng.below(2) == 0 {
                protect(&log);
            }
            let mut lost = Vec::new();
            let mut check = |model: &Model| {
                for (pos, r) in model {
                    match log.read(*pos) {
                        Ok(got) => assert_eq!(&got, r, "seed {seed}, round {round}: at {pos}"),
                        Err(_) => lost.push(*pos),
                    }
                }
            };
            check(&model);
            assert_eq!(lost, [], "seed {seed}, round {round}: lost after a repair");
            repaired += log.repaired_files().iter().map(|r| r.blocks).sum::<u64>();
            log.close();
        }
        fs::remove_dir_all(&dir).unwrap();
        seed += 1;
    }
    eprintln!(
        "random damage: seeds {first}..{seed}, {opened} opened, {refused} refused, {read} records right, {failed} \
         failed, {repaired} blocks repaired"
    );
    assert!(refused > 0 && failed > 0 && repaired > 0 && read > failed);
    for (dir, _) in bases {
        fs::remove_dir_all(&dir).unwrap();
    }
}

/// The offsets in the log file and in the `.ecc` of the 105 blocks of one stretch of a finished file.
pub(super) fn stretch_blocks(dir: &Path, file: u64, stretch: u64) -> (Vec<u64>, Vec<u64>) {
    let blocks = fs::metadata(log_path(dir, file))
        .unwrap()
        .len()
        .div_ceil(BLOCK);
    let step = blocks.div_ceil(STRETCH);
    assert!(step > 5 && blocks < SECTION, "{blocks} blocks");
    let extra = 5 * step;
    let table = (ecc_shape(&CFG).record_size(blocks) - extra * BLOCK) / 2;
    (
        (stretch..blocks)
            .step_by(step as usize)
            .map(|b| b * BLOCK)
            .collect(),
        (0..5)
            .map(|r| table + (r * step + stretch) * BLOCK)
            .collect(),
    )
}

#[test]
fn five_bad_blocks_of_a_stretch_are_repaired_and_six_reported() {
    let base = temp_dir("five-base");
    let model = filled(&base, 90_000, 0, 1);
    let original = contents(&base);
    let dir = temp_dir("five");
    for seed in 0..400 {
        let mut rng = Rng(seed);
        faults::forget_unreadable(&dir);
        copy_dir(&base, &dir);
        let stretch = rng.below(6);
        let (data, extra) = stretch_blocks(&dir, 0, stretch);
        let bad = 1 + rng.below(6) as usize;
        let mut all: Vec<(bool, u64)> = data.iter().map(|at| (true, *at)).collect();
        all.extend(extra.iter().map(|at| (false, *at)));
        let mut bad_data = Vec::new();
        for i in 0..bad {
            // One of them in the log file at least.
            let n = if i == 0 { data.len() } else { all.len() } as u64;
            let (in_log, at) = all.swap_remove(rng.below(n) as usize);
            let file = if in_log {
                bad_data.push(at);
                log_path(&dir, 0)
            } else {
                path(&dir, "parity-", 0, ".ecc")
            };
            if rng.below(3) == 0 {
                let end = fs::metadata(&file).unwrap().len().min(at + BLOCK);
                faults::make_unreadable(&file, at..end);
            } else {
                spoil(&file, at, &mut rng);
            }
        }
        bad_data.sort();
        let log = Log::open(&dir, CFG).unwrap();
        if bad <= 5 {
            check(&log, &model);
            let [repaired] = &log.repaired_files()[..] else {
                panic!("seed {seed}: {:?}", log.repaired_files());
            };
            let expected = (file_name(&CFG, 0), bad_data.len() as u64, true);
            assert_eq!(
                (repaired.file.clone(), repaired.blocks, repaired.written),
                expected
            );
            assert_eq!(repaired.offsets, bad_data, "seed {seed}");
            assert_eq!(log.damaged_files(), []);
            protect(&log);
            log.close();
            assert_same(&dir, &original);
        } else {
            let mut lost = std::collections::BTreeSet::new();
            for (pos, r) in &model {
                match log.read(*pos) {
                    Ok(got) => assert_eq!(&got, r, "seed {seed}"),
                    Err(LogError::Damaged { offset, .. }) => drop(lost.insert(offset)),
                    Err(e) => panic!("seed {seed}: {e}"),
                }
            }
            assert!(
                !lost.is_empty() && lost.iter().all(|at| bad_data.contains(at)),
                "seed {seed}"
            );
            assert_eq!(log.repaired_files(), []);
            assert_eq!(log.damaged_files().len(), 1);
            log.close();
        }
    }
    fs::remove_dir_all(&dir).unwrap();
    fs::remove_dir_all(&base).unwrap();
}

#[test]
fn a_long_run_of_bad_blocks_is_repaired() {
    let dir = temp_dir("run");
    let model = filled(&dir, 90_000, 0, 2);
    let original = contents(&dir);
    let blocks = fs::metadata(log_path(&dir, 0))
        .unwrap()
        .len()
        .div_ceil(BLOCK);
    let run = 5 * blocks.div_ceil(STRETCH) * BLOCK;
    change(&log_path(&dir, 0), |b| b[640..][..run as usize].fill(0x55));
    let log = Log::open(&dir, CFG).unwrap();
    check(&log, &model);
    log.close();
    assert_same(&dir, &original);
    // The end of the file, cut off.
    change(&log_path(&dir, 0), |b| {
        b.truncate(b.len() - run as usize + 64)
    });
    let log = Log::open(&dir, CFG).unwrap();
    check(&log, &model);
    log.close();
    assert_same(&dir, &original);
    fs::remove_dir_all(&dir).unwrap();
}

/// A log whose one file has two full stretches and part of a third.
fn growing(dir: &Path, lag: usize) -> Model {
    let model = filled(dir, 2 * STRETCH_BYTES + 3000, lag, 3);
    assert_eq!(last_file(&model), 0);
    assert_eq!(copies(dir).len(), 1);
    let part = fs::metadata(path(dir, "parity-", 0, ".part"))
        .unwrap()
        .len();
    assert_eq!(part, 2 * ecc_shape(&CFG).record_size(STRETCH));
    model
}

#[test]
fn full_stretches_of_the_growing_file_are_repaired() {
    let base = temp_dir("stretches-base");
    let model = growing(&base, 0);
    let original = contents(&base);
    let dir = temp_dir("stretches");
    for seed in 0..200 {
        let mut rng = Rng(seed);
        faults::forget_unreadable(&dir);
        copy_dir(&base, &dir);
        let bad = 1 + rng.below(6);
        let while_open = rng.below(2) == 0;
        let log = while_open.then(|| Log::open(&dir, CFG).unwrap());
        let mut left: Vec<u64> = (0..STRETCH).collect();
        for _ in 0..bad {
            let b = left.swap_remove(rng.below(left.len() as u64) as usize);
            let at = (STRETCH + b) * BLOCK;
            // All of the block, so that its commit group can't pass.
            change(&log_path(&dir, 0), |bytes| {
                bytes[at as usize..][..BLOCK as usize]
                    .iter_mut()
                    .for_each(|x| *x ^= 0x40)
            });
        }
        let damaged = contents(&dir);
        match log.map_or_else(|| Log::open(&dir, CFG), Ok) {
            Ok(log) if bad <= 5 => {
                check(&log, &model);
                assert_eq!(log.repaired_files()[0].blocks, bad);
                log.close();
                assert_same(&dir, &original);
            }
            Ok(log) => {
                assert!(while_open, "seed {seed}: opened with {bad} bad blocks");
                let failed = model.iter().filter(|(pos, r)| match log.read(**pos) {
                    Ok(got) => {
                        assert_eq!(&got, *r);
                        false
                    }
                    Err(e) => matches!(e, LogError::Damaged { .. }) || panic!("{e}"),
                });
                assert!(failed.count() > 0);
            }
            Err(LogError::Corrupt(_)) if bad > 5 => assert_same(&dir, &damaged),
            Err(e) => panic!("seed {seed}, {bad} bad blocks: {e}"),
        }
    }
    fs::remove_dir_all(&dir).unwrap();
    fs::remove_dir_all(&base).unwrap();
}

/// Where the groups after the last full stretch start and end.
fn unfinished_groups(dir: &Path) -> Vec<(u64, u64)> {
    let bytes = fs::read(log_path(dir, 0)).unwrap();
    let (mut at, mut groups) = (0, Vec::new());
    while let Some(end) = whole_group_at(BLOCK, 0, &bytes[at as usize..], at, at) {
        if at >= 2 * STRETCH_BYTES {
            groups.push((at, end));
        }
        at = end;
    }
    assert!(groups.len() > 4 && at == bytes.len() as u64);
    groups
}

#[test]
fn the_unfinished_stretch_and_its_copy_repair_each_other() {
    let base = temp_dir("copy-base");
    let model = growing(&base, 0);
    let original = contents(&base);
    let dir = temp_dir("copy");
    let groups = unfinished_groups(&base);
    let copy_name = copies(&base)[0].file_name().unwrap().to_owned();
    let in_copy = |at: u64| (at - 2 * STRETCH_BYTES) as usize;

    for at in 2 * STRETCH_BYTES..groups.last().unwrap().1 {
        faults::forget_unreadable(&dir);
        copy_dir(&base, &dir);
        change(&log_path(&dir, 0), |b| b[at as usize] ^= 0x10);
        let log = Log::open(&dir, CFG).unwrap();
        check(&log, &model);
        log.close();
    }

    for odd in [0, 1] {
        faults::forget_unreadable(&dir);
        copy_dir(&base, &dir);
        for (i, (_, end)) in groups.iter().enumerate() {
            if i % 2 == odd {
                change(&log_path(&dir, 0), |b| b[*end as usize - 1] ^= 0x10);
            } else {
                change(&dir.join(&copy_name), |b| b[in_copy(*end) - 1] ^= 0x10);
            }
        }
        let log = Log::open(&dir, CFG).unwrap();
        check(&log, &model);
        protect(&log);
        log.close();
        assert_same(&dir, &original);
    }

    let both = |i: usize| {
        faults::forget_unreadable(&dir);
        copy_dir(&base, &dir);
        let end = groups[i].1;
        change(&log_path(&dir, 0), |b| b[end as usize - 1] ^= 0x10);
        change(&dir.join(&copy_name), |b| b[in_copy(end) - 1] ^= 0x10);
        Log::open(&dir, CFG)
    };
    assert!(matches!(both(1), Err(LogError::Corrupt(_))));
    let log = both(groups.len() - 1).unwrap();
    assert_eq!(log.durable_end(), groups.last().unwrap().0);
    assert_eq!(log.damaged_files()[0].offsets, [groups.last().unwrap().0]);
    log.close();
    fs::remove_dir_all(&dir).unwrap();
    fs::remove_dir_all(&base).unwrap();
}

#[test]
fn a_last_save_is_restored_only_if_it_was_copied() {
    for lag in [0, 1] {
        let dir = temp_dir("last");
        let model = growing(&dir, lag);
        let (from, end) = *unfinished_groups(&dir).last().unwrap();
        change(&log_path(&dir, 0), |b| b[end as usize - 1] ^= 1);
        let log = Log::open(&dir, CFG).unwrap();
        assert_eq!(log.damaged_files(), []);
        if lag == 0 {
            assert_eq!(log.durable_end(), end);
            check(&log, &model);
        } else {
            assert_eq!(log.durable_end(), from);
            check(
                &log,
                &model.range(..from).map(|(p, r)| (*p, r.clone())).collect(),
            );
        }
        log.close();
        fs::remove_dir_all(&dir).unwrap();
    }
}

#[test]
fn a_cut_or_missing_growing_file_is_restored_from_its_copy() {
    let dir = temp_dir("cut");
    let model = growing(&dir, 0);
    let original = contents(&dir);
    change(&log_path(&dir, 0), |b| {
        b.truncate(2 * STRETCH_BYTES as usize - 5 * 64)
    });
    let log = Log::open(&dir, CFG).unwrap();
    check(&log, &model);
    log.close();
    assert_same(&dir, &original);

    change(&log_path(&dir, 0), |b| b.truncate(STRETCH_BYTES as usize));
    assert!(matches!(Log::open(&dir, CFG), Err(LogError::Corrupt(_))));
    fs::remove_file(&copies(&dir)[0]).unwrap();
    let log = Log::open(&dir, CFG).unwrap();
    assert!(log.durable_end() <= STRETCH_BYTES);
    assert_eq!(log.damaged_files()[0].offsets, [log.durable_end()]);
    log.close();
    fs::remove_dir_all(&dir).unwrap();

    let dir = temp_dir("missing");
    let model = filled(&dir, 3000, 0, 4);
    let original = contents(&dir);
    fs::remove_file(log_path(&dir, 0)).unwrap();
    let log = Log::open(&dir, CFG).unwrap();
    check(&log, &model);
    log.close();
    assert_same(&dir, &original);
    fs::remove_dir_all(&dir).unwrap();
}

/// A save that was dropped because its copy couldn't be read must not come back in the place of a later one.
#[test]
fn an_old_copy_is_never_used() {
    let dir = temp_dir("old-copy");
    let mut model = growing(&dir, 0);
    let (from, end) = *unfinished_groups(&dir).last().unwrap();
    let old = fs::read(&copies(&dir)[0]).unwrap();
    change(&log_path(&dir, 0), |b| b[end as usize - 1] ^= 1);
    let copy = copies(&dir)[0].clone();
    faults::make_unreadable(&copy, 0..old.len() as u64);
    let log = Log::open(&dir, CFG).unwrap();
    assert_eq!(log.durable_end(), from);
    assert!(!copy.exists());
    model.retain(|pos, _| *pos < from);
    log.append_wait(vec![record(&mut Rng(77))]).unwrap();
    log.close();
    change(&log_path(&dir, 0), |b| *b.last_mut().unwrap() ^= 1);
    let log = Log::open(&dir, CFG).unwrap();
    assert_eq!(log.durable_end(), from, "the group up to {end} came back");
    check(&log, &model);
    log.close();
    fs::remove_dir_all(&dir).unwrap();
}

/// The same for extra blocks: those of a stretch that was lost and written again.
#[test]
fn old_extra_blocks_are_never_used() {
    let dir = temp_dir("old-extra");
    let mut model = growing(&dir, 0);
    for c in copies(&dir) {
        fs::remove_file(c).unwrap();
    }
    change(&log_path(&dir, 0), |b| b.truncate(3000));
    let log = Log::open(&dir, CFG).unwrap();
    let kept = log.durable_end();
    assert!(kept <= 3000);
    assert!(!path(&dir, "parity-", 0, ".part").exists());
    model.retain(|pos, _| *pos < kept);
    let mut rng = Rng(5);
    while log.durable_end() < 2 * STRETCH_BYTES {
        commit(&log, &mut model, &mut rng);
    }
    protect(&log);
    let at = STRETCH_BYTES + 640;
    change(&log_path(&dir, 0), |b| b[at as usize..][..64].fill(9));
    check(&log, &model);
    log.close();
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_finished_file_is_repaired_before_it_has_checksums() {
    let dir = temp_dir("young");
    let (mut model, mut rng) = (Model::new(), Rng(6));
    let log = Log::open(&dir, CFG).unwrap();
    while split(log.durable_end()).0 == 0 {
        commit(&log, &mut model, &mut rng);
        while split(log.durable_end()).0 == 0 && log.protect_next() {}
    }
    log.close();
    assert!(!path(&dir, "sums-", 0, ".crc").exists() && !path(&dir, "parity-", 0, ".ecc").exists());
    for at in [640, STRETCH_BYTES + 64, 6 * STRETCH_BYTES + 128] {
        change(&log_path(&dir, 0), |b| {
            b[at as usize..][..64].iter_mut().for_each(|x| *x ^= 0x20)
        });
    }
    let log = Log::open(&dir, CFG).unwrap();
    check(&log, &model);
    assert_eq!(
        (log.repaired_files()[0].blocks, log.damaged_files()),
        (3, vec![])
    );
    protect(&log);
    log.close();
    assert!(!path(&dir, "parity-", 0, ".part").exists());
    assert!(path(&dir, "parity-", 0, ".ecc").exists() && copies(&dir).len() <= 1);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn damaged_protection_is_made_again() {
    let dir = temp_dir("protection");
    let model = filled(&dir, 90_000, 0, 7);
    let original = contents(&dir);
    let (sums, ecc) = (
        path(&dir, "sums-", 0, ".crc"),
        path(&dir, "parity-", 0, ".ecc"),
    );
    let ecc_len = fs::metadata(&ecc).unwrap().len();
    let spoil_log = || change(&log_path(&dir, 0), |b| b[700..800].fill(1));
    let (data, extra) = stretch_blocks(&dir, 0, 700 / BLOCK % 7);
    assert!(data.contains(&640));
    let extra = extra[0] as usize;

    // For each: whether a damaged log block is there too.
    let cases: [(bool, &dyn Fn()); 7] = [
        (true, &|| fs::remove_file(&sums).unwrap()),
        (true, &|| change(&sums, |b| b[60] ^= 1)),
        (true, &|| change(&ecc, |b| b[60] ^= 1)),
        (true, &|| {
            fs::remove_file(&sums).unwrap();
            change(&ecc, |b| b[60] ^= 1);
        }),
        (true, &|| change(&ecc, |b| b[extra] ^= 1)),
        (false, &|| {
            change(&ecc, |b| {
                b[60] ^= 1;
                b[ecc_len as usize - 60] ^= 1;
            });
        }),
        (false, &|| change(&ecc, |b| b.truncate(500))),
    ];
    for (i, (log_too, spoil)) in cases.iter().enumerate() {
        spoil();
        if *log_too {
            spoil_log();
        }
        let log = Log::open(&dir, CFG).unwrap();
        check(&log, &model);
        assert!(!log.is_unverified(0).unwrap(), "case {i}");
        assert_eq!(log.damaged_files(), []);
        assert_eq!(
            log.repaired_files().len(),
            usize::from(*log_too),
            "case {i}"
        );
        log.check_file(0).unwrap();
        protect(&log);
        log.close();
        assert_same(&dir, &original);
    }
    fs::remove_dir_all(&dir).unwrap();
}

/// A log with damage in finished files, full stretches and the unfinished one, all of which can be repaired.
pub(super) fn repairable(dir: &Path) -> Model {
    let model = filled(dir, 2 * CFG.file_target + 2 * STRETCH_BYTES + 3000, 0, 8);
    let last = last_file(&model);
    assert_eq!(last, 2);
    for (file, at) in [
        (0, 640),
        (0, 1280),
        (1, 6400),
        (last, 640),
        (last, 2 * STRETCH_BYTES + 700),
    ] {
        change(&log_path(dir, file), |b| {
            b[at as usize..][..100].iter_mut().for_each(|x| *x ^= 0x11)
        });
    }
    model
}

/// Whatever fails while damage is repaired, reads give the right data or fail, and nothing is lost by it.
#[test]
fn a_fault_during_a_repair_loses_nothing() {
    let base = temp_dir("faults-base");
    let model = repairable(&base);
    let dir = temp_dir("faults");
    let run = |fault: Option<(u64, Fault)>| {
        faults::forget_unreadable(&dir);
        copy_dir(&base, &dir);
        let faults = Faults::install(&dir, fault, 1);
        faults::catch_crash(|| {
            let log = match Log::open(&dir, CFG) {
                Ok(log) => log,
                Err(LogError::Io(_)) if fault.is_some() => return,
                Err(e) => panic!("{fault:?}: {e}"),
            };
            check(&log, &model);
            check(&log, &model);
            protect(&log);
        });
        let ops = faults.ops();
        assert!(fault.is_none_or(|_| faults.fired()));
        if matches!(fault, Some((_, Fault::Crash | Fault::Torn))) {
            faults.crash_cut();
        }
        drop(faults);
        let log = Log::open(&dir, CFG).unwrap_or_else(|e| panic!("{fault:?}: doesn't reopen: {e}"));
        check(&log, &model);
        log.close();
        ops
    };
    let ops = run(None);
    assert!(ops > 10, "{ops} operations");
    for fault in [Fault::Eio, Fault::Enospc, Fault::Crash, Fault::Torn] {
        for n in 1..=ops {
            run(Some((n, fault)));
        }
    }
    fs::remove_dir_all(&dir).unwrap();
    fs::remove_dir_all(&base).unwrap();
}

#[test]
fn a_refused_write_back_is_reported() {
    let dir = temp_dir("refused");
    let model = filled(&dir, 90_000, 0, 9);
    change(&log_path(&dir, 0), |b| b[640..700].fill(3));
    let log = Log::open(&dir, CFG).unwrap();
    let faults = Faults::install(&dir, Some((1, Fault::Eio)), 1);
    let (pos, r) = model.iter().find(|(p, _)| **p >= 600).unwrap();
    assert_eq!(&log.read(*pos).unwrap(), r);
    drop(faults);
    assert!(!log.repaired_files()[0].written);
    check(&log, &model);
    assert!(log.repaired_files()[0].written);
    log.close();
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_read_only_log_is_repaired_in_memory() {
    let dir = temp_dir("read-only");
    let model = repairable(&dir);
    let before = contents(&dir);
    let log = Log::open_parts_read_only(&dir, CFG, Start::List)
        .unwrap()
        .log;
    check(&log, &model);
    let repaired = log.repaired_files();
    assert_eq!(repaired.len(), 3);
    assert!(repaired.iter().all(|r| !r.written));
    assert!(!log.protect_next() && log.next_unprotected().is_none());
    drop(log);
    assert_same(&dir, &before);
    fs::remove_dir_all(&dir).unwrap();
}

/// A disk error while the log is being protected stops no commit, and is made up for by the next.
#[test]
fn a_fault_while_protecting_loses_nothing() {
    let dir = temp_dir("protecting");
    let run = |fault: Option<(u64, Fault)>| {
        let _ = fs::remove_dir_all(&dir);
        let (mut model, mut rng) = (Model::new(), Rng(11));
        let log = Log::open(&dir, CFG).unwrap();
        let mut protecting = 0;
        // Counted only while protecting, so that the fault never hits a commit.
        faults::catch_crash(|| {
            while split(log.durable_end()).0 < 1 || split(log.durable_end()).1 < STRETCH_BYTES + 900
            {
                for _ in 0..12 {
                    commit(&log, &mut model, &mut rng);
                }
                let at = fault.and_then(|(n, f)| Some((n.checked_sub(protecting)?, f)));
                let faults = Faults::install(&dir, at.filter(|(n, _)| *n > 0), 1);
                protect(&log);
                protecting += faults.ops();
            }
        });
        check(&log, &model);
        let crashed = matches!(fault, Some((_, Fault::Crash | Fault::Torn)));
        if !crashed {
            protect(&log);
            let bytes = fs::read(log_path(&dir, last_file(&model))).unwrap();
            let start = bytes.len() / STRETCH_BYTES as usize * STRETCH_BYTES as usize;
            let copy = fs::read(copies(&dir).last().unwrap()).unwrap();
            assert!(copy == bytes[start..], "{fault:?}: the end isn't copied");
        }
        log.close();
        drop(log);
        let last = last_file(&model);
        for file in 0..=last {
            let len = fs::metadata(log_path(&dir, file)).unwrap().len();
            if !crashed || len > 5000 {
                change(&log_path(&dir, file), |b| {
                    b[1000..1064].iter_mut().for_each(|x| *x ^= 0x11)
                });
            }
        }
        match Log::open(&dir, CFG) {
            Ok(log) => {
                for (pos, r) in &model {
                    match log.read(*pos) {
                        Ok(got) => assert_eq!(&got, r, "{fault:?}"),
                        Err(LogError::Damaged { .. }) if crashed => {}
                        Err(_) if crashed && log.is_unverified(split(*pos).0).unwrap_or(true) => {}
                        Err(e) => panic!("{fault:?}: {e}"),
                    }
                }
            }
            Err(LogError::Corrupt(_)) if crashed => {}
            Err(e) => panic!("{fault:?}: {e}"),
        }
        protecting
    };
    let ops = run(None);
    assert!(ops > 30, "{ops} operations");
    for fault in [Fault::Eio, Fault::Enospc, Fault::Crash, Fault::Torn] {
        for n in 1..=ops {
            run(Some((n, fault)));
        }
    }
    fs::remove_dir_all(&dir).unwrap();
}

/// What a finished file's extra blocks are, whether made as it was finished or later from the file alone.
#[test]
fn existing_files_get_the_same_extra_blocks() {
    let dir = temp_dir("existing");
    let model = filled(&dir, 90_000, 0, 10);
    let original = contents(&dir);
    for n in names(&dir) {
        if !n.starts_with("log-") {
            fs::remove_file(dir.join(n)).unwrap();
        }
    }
    let log = Log::open(&dir, CFG).unwrap();
    for file in log.finished_files().unwrap() {
        assert!(log.check_file(file).unwrap());
        assert!(!log.check_file(file).unwrap());
    }
    protect(&log);
    log.close();
    assert_same(&dir, &original);
    for n in ["parity-0000000000001000.ecc", "copy-0000000000001000.tail"] {
        assert!(!original.contains_key(n));
        fs::write(dir.join(n), b"x").unwrap();
    }
    fs::write(path(&dir, "parity-", 0, ".ecc.tmp"), b"x").unwrap();
    let log = Log::open(&dir, CFG).unwrap();
    log.finished_files().unwrap();
    check(&log, &model);
    log.close();
    let left = names(&dir);
    assert!(!left.iter().any(|n| n.ends_with(".tmp")));
    fs::remove_dir_all(&dir).unwrap();
}

/// What a build that doesn't know the copies leaves: one that is older than the log's end.
#[test]
fn a_copied_group_never_replaces_whole_ones() {
    let (dir, other) = (temp_dir("overlap"), temp_dir("overlap-other"));
    growing(&dir, 0);
    copy_dir(&dir, &other);
    let mut rng = Rng(12);
    let log = Log::open(&other, CFG).unwrap();
    let from = log.durable_end();
    let long = (0..8).map(|_| record(&mut rng)).collect();
    log.append_wait(long).unwrap();
    protect(&log);
    let long_end = log.durable_end();
    log.close();

    let log = Log::open(&dir, CFG).unwrap();
    log.append_wait(vec![record(&mut rng)]).unwrap();
    let first_end = log.durable_end();
    log.append_wait(vec![record(&mut rng)]).unwrap();
    assert!(log.durable_end() < long_end);
    log.close();
    let copy = copies(&dir)[0].clone();
    fs::copy(other.join(copy.file_name().unwrap()), &copy).unwrap();
    change(&log_path(&dir, 0), |b| b[first_end as usize - 1] ^= 1);
    let before = contents(&dir);
    match Log::open(&dir, CFG) {
        Err(LogError::Corrupt(_)) => assert_same(&dir, &before),
        Err(e) => panic!("{e}"),
        Ok(log) => panic!("opened up to {}, from {from}", log.durable_end()),
    }
    fs::remove_dir_all(&dir).unwrap();
    fs::remove_dir_all(&other).unwrap();
}

#[test]
fn extra_blocks_of_other_data_are_never_used() {
    let (dir, other) = (temp_dir("foreign"), temp_dir("foreign-other"));
    let model = repairable(&dir);
    filled(&other, 2 * CFG.file_target, 0, 4321);
    let ecc = path(&dir, "parity-", 0, ".ecc");
    fs::copy(path(&other, "parity-", 0, ".ecc"), ecc).unwrap();
    let log = Log::open_parts_read_only(&dir, CFG, Start::List)
        .unwrap()
        .log;
    let (mut damaged, mut right) = (0, 0);
    for (pos, r) in model.iter().filter(|(pos, _)| split(**pos).0 == 0) {
        match log.read(*pos) {
            Ok(got) => {
                assert_eq!(&got, r);
                right += 1;
            }
            Err(LogError::Damaged { .. }) => damaged += 1,
            Err(e) => panic!("{e}"),
        }
    }
    assert!(damaged > 0 && right > 0, "{damaged}, {right}");
    drop(log);
    fs::remove_dir_all(&dir).unwrap();
    fs::remove_dir_all(&other).unwrap();
}
