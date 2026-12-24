use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicU64;

use super::*;
use crate::faults::{Fault, Faults};
use crate::log::format::{Value, kind_by_name, wtf8_from_utf16};

fn temp_dir(name: &str) -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    let dir = st_test_run_root::run_root().join(format!(
        "st-engine-faults-{}-{name}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&dir);
    dir
}

const SMALL: StoreConfig = StoreConfig {
    log: log::Config {
        block_size: 256,
        file_target: 2048,
    },
    ks: KsConfig {
        log_bytes: 2 << 10,
        fan_in: 2,
        block_size: 256,
        max_frozen: 1,
    },
    live_fraction: 0.5,
    relocate_bytes: 1024,
};

struct Case {
    cfg: StoreConfig,
    /// The longest text.
    text: u64,
}

/// Log files of less than one stretch of blocks, and of up to three.
const CASES: [Case; 2] = [
    Case {
        cfg: SMALL,
        text: 60,
    },
    Case {
        cfg: StoreConfig {
            log: log::Config {
                block_size: 64,
                file_target: 16 << 10,
            },
            ..SMALL
        },
        text: 1200,
    },
];

const ENTITIES: u64 = 11;

fn rec(kind: &str, values: Vec<Value>) -> Record {
    Record::new(kind_by_name(kind).unwrap(), values).unwrap()
}

fn text(s: &str) -> Vec<u8> {
    wtf8_from_utf16(&s.encode_utf16().collect::<Vec<_>>())
}

fn set_text(e: u64, t: &str) -> Record {
    rec(
        "textValue",
        vec![
            Value::Sel(0, e),
            Value::Field(FieldRef::Code(1)),
            Value::Text(text(t)),
            Value::Absent,
            Value::Absent,
        ],
    )
}

type State = Vec<(Option<bool>, Option<Vec<u8>>)>;

fn read_state(s: &Store) -> StoreResult<State> {
    (0..ENTITIES)
        .map(|e| Ok((s.fav(e)?, s.text(e, &FieldRef::Code(1))?)))
        .collect()
}

struct Rng(u64);

impl Rng {
    fn below(&mut self, n: u64) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        (z ^ (z >> 31)) % n
    }
}

struct Run {
    states: Vec<State>,
    acked: usize,
    /// Log files whose cleaning failed.
    uncleaned: usize,
}

fn workload(dir: &Path, case: &Case, seed: u64, commits: usize) -> Run {
    let mut run = Run {
        states: vec![vec![(None, None); ENTITIES as usize]],
        acked: 0,
        uncleaned: 0,
    };
    let mut leaked = None;
    crate::faults::catch_crash(|| drive(dir, case, seed, commits, &mut run, &mut leaked));
    if let Some(inner) = leaked {
        run.uncleaned = inner.clean.lock().unwrap().kept.len();
        inner.lock.lock().unwrap().take();
    }
    run
}

fn drive(
    dir: &Path,
    case: &Case,
    seed: u64,
    commits: usize,
    run: &mut Run,
    leaked: &mut Option<Arc<Inner>>,
) {
    let pool = Pool::simulated(16 << 10, 64 << 10, 2, 2, seed);
    let mut rng = Rng(seed);
    let mut state = run.states[0].clone();
    let Ok(s) = Store::open_in(dir, case.cfg, pool) else {
        return;
    };
    *leaked = Some(s.inner.clone());
    let s = std::mem::ManuallyDrop::new(s);
    for i in 0..commits {
        let mut recs = Vec::new();
        for _ in 0..1 + rng.below(3) {
            let e = rng.below(ENTITIES);
            if rng.below(2) == 0 {
                let on = rng.below(2) == 0;
                state[e as usize].0 = Some(on);
                recs.push(rec("fav", vec![Value::Id(e), Value::Bit(on)]));
            } else {
                let t = format!("v{i}{}", "x".repeat(rng.below(case.text) as usize));
                state[e as usize].1 = Some(text(&t));
                recs.push(set_text(e, &t));
            }
        }
        run.states.push(state.clone());
        match s.commit_wait(recs) {
            Ok(_) => run.acked = i + 1,
            Err(_) => {
                let probe = rec("fav", vec![Value::Id(0), Value::Bit(true)]);
                assert!(
                    s.commit_wait(vec![probe]).is_err(),
                    "a commit after a failed one was acknowledged"
                );
                break;
            }
        }
        if let Ok(now) = read_state(&s) {
            assert!(
                now == run.states[run.acked],
                "commit {i}: reads differ from the acknowledged state"
            );
        }
        match rng.below(10) {
            0 => {
                s.inner.ks.freeze_at(s.durable_end());
                let _ = s.inner.ks.wait_flushed();
            }
            1 => {
                s.wake_cleaner();
                let _ = s.clean();
            }
            2 => s.inner.ks.wait_merged(),
            _ => {}
        }
    }
    s.abandon();
}

fn check_reopened(dir: &Path, case: &Case, seed: u64, run: &Run, at: &str) {
    let s = Store::open_in(dir, case.cfg,Pool::simulated(16 << 10, 64 << 10, 2, 2, seed))
        .unwrap_or_else(|e| panic!("{at}: doesn't reopen: {e}"));
    let now = read_state(&s).unwrap_or_else(|e| panic!("{at}: unreadable after reopen: {e}"));
    assert!(
        run.states[run.acked..].contains(&now),
        "{at}: after reopen the state is no prefix of whole commits with all {} acknowledged ones",
        run.acked
    );
    drop(s);
}

fn commits() -> usize {
    std::env::var("ST_FAULT_COMMITS")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(60)
}

fn points(ops: u64) -> Vec<u64> {
    if let Some(n) = std::env::var("ST_FAULT_AT")
        .ok()
        .and_then(|s| s.parse().ok())
    {
        return vec![n];
    }
    let want: u64 = std::env::var("ST_FAULT_POINTS")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(40);
    if want >= ops {
        return (1..=ops).collect();
    }
    (0..want).map(|i| 1 + i * ops / want).collect()
}

fn count_ops(case: &Case, seed: u64) -> u64 {
    let dir = temp_dir("count");
    let faults = Faults::install(&dir, None, seed);
    let run = workload(&dir, case, seed, commits());
    assert_eq!(run.acked, commits(), "seed {seed}: a fault-free run failed");
    let ops = faults.ops();
    drop(faults);
    check_reopened(&dir, case, seed, &run, &format!("seed {seed}, no fault"));
    let _ = fs::remove_dir_all(&dir);
    ops
}

struct Named<'a>(&'a str);

impl Drop for Named<'_> {
    fn drop(&mut self) {
        if std::thread::panicking() {
            eprintln!("failed at {}", self.0);
        }
    }
}

fn each_point(fault: Fault, cut: bool) {
    each_point_then(fault, cut, check_reopened);
}

fn each_point_then(fault: Fault, cut: bool, then: impl Fn(&Path, &Case, u64, &Run, &str)) {
    for (i, case) in CASES.iter().enumerate() {
        for seed in crate::keyspace::exec::sim_seeds(2) {
            let ops = count_ops(case, seed);
            assert!(ops > 50, "seed {seed}: only {ops} operations");
            for n in points(ops) {
                let at = format!("case {i}, seed {seed}, {fault:?} at operation {n} of {ops}");
                let _named = Named(&at);
                let dir = temp_dir("fault");
                let faults = Faults::install(&dir, Some((n, fault)), seed ^ n);
                let run = workload(&dir, case, seed, commits());
                assert!(faults.fired(), "{at}: the fault never came");
                if cut {
                    faults.crash_cut();
                }
                drop(faults);
                then(&dir, case, seed ^ n, &run, &at);
                let _ = fs::remove_dir_all(&dir);
            }
        }
    }
}

/// After a crash, a bit of the log changes: the store holds the acknowledged commits, or says it's damaged. Only a
/// last commit that wasn't copied yet may be missing.
#[test]
fn damage_after_a_crash_is_repaired_or_reported() {
    let [whole, last_lost, reported] = damage_after_a_crash("", "blk");
    assert!(whole > 9 * (last_lost + reported), "{whole}, {last_lost}, {reported}");
}

#[test]
fn damage_to_runs_after_a_crash_is_repaired_or_reported() {
    let [whole, last_lost, reported] = damage_after_a_crash("runs", "run");
    assert!(last_lost == 0 && whole > 19 * reported, "{whole}, {last_lost}, {reported}");
}

/// How many stores had all acknowledged commits, how many lacked the last, and how many said they are damaged.
fn damage_after_a_crash(sub: &str, extension: &str) -> [u32; 3] {
    let whole = std::cell::Cell::new([0; 3]);
    each_point_then(Fault::Crash, true, |dir, case, seed, run, at| {
        let mut rng = Rng(seed);
        let Ok(entries) = fs::read_dir(dir.join(sub)) else { return };
        let files: Vec<PathBuf> = entries
            .map(|e| e.unwrap().path())
            .filter(|p| p.extension().is_some_and(|e| e == extension))
            .filter(|p| fs::metadata(p).unwrap().len() > 0)
            .collect();
        if files.is_empty() {
            return;
        }
        let path = &files[rng.below(files.len() as u64) as usize];
        let mut bytes = fs::read(path).unwrap();
        let i = rng.below(bytes.len() as u64) as usize;
        bytes[i] ^= 1 << rng.below(8);
        fs::write(path, bytes).unwrap();

        let mut counts = whole.get();
        let pool = Pool::simulated(16 << 10, 64 << 10, 2, 2, seed);
        let state = Store::open_in(dir, case.cfg, pool).and_then(|s| {
            s.wait_ready()?;
            read_state(&s)
        });
        match state {
            Ok(now) if run.states[run.acked..].contains(&now) => counts[0] += 1,
            Ok(now) => {
                assert!(
                    run.acked > 0 && now == run.states[run.acked - 1],
                    "{at}: neither the acknowledged state nor the one before"
                );
                counts[1] += 1;
            }
            Err(e) => {
                assert!(e.to_string().contains("damage"), "{at}: {e}");
                counts[2] += 1;
            }
        }
        whole.set(counts);
    });
    let [whole, last_lost, reported] = whole.get();
    eprintln!("{whole} repaired or not hit, {last_lost} without the last commit, {reported} reported");
    [whole, last_lost, reported]
}

#[test]
fn cleaning_stops_after_failed_write() {
    let seed = 2;
    let ops = count_ops(&CASES[0], seed);
    let mut stopped = 0;
    for n in ops / 4..ops {
        let dir = temp_dir("stopped-clean");
        let faults = Faults::install(&dir, Some((n, Fault::Eio)), seed ^ n);
        let run = workload(&dir, &CASES[0], seed, 60);
        assert!(faults.fired());
        drop(faults);
        assert!(run.uncleaned <= 1, "cleaning went on after the write that failed at {n}");
        stopped += run.uncleaned;
        let _ = fs::remove_dir_all(&dir);
    }
    assert!(stopped > 0, "no failed write was cleaning's");
}

/// Writes every text again and flushes, so that the log files before this are dead.
fn rewrite(s: &Store, round: u64) {
    for i in 0..4 * ENTITIES {
        s.commit_wait(vec![set_text(i % ENTITIES, &format!("{round} {}", "x".repeat(100)))]).unwrap();
    }
    s.inner.ks.freeze_at(s.durable_end());
    s.inner.ks.wait_flushed().unwrap();
    s.clean().unwrap();
}

fn assert_cleans(s: &Store) {
    let before = s.stats().cleaned_files;
    for round in 100..103 {
        rewrite(s, round);
    }
    assert!(s.stats().cleaned_files > before, "no log file is cleaned anymore");
}

#[test]
fn cleaning_goes_on_after_a_crash_that_follows_a_removal() {
    let mut removals = 0;
    for rounds in 1..6 {
        let dir = temp_dir("removed");
        let open = || Store::open_in(&dir, SMALL, Pool::simulated(1 << 20, 64 << 10, 2, 2, rounds)).unwrap();
        let s = open();
        for round in 0..rounds {
            rewrite(&s, round);
        }
        removals += s.stats().removed_bytes;
        s.abandon();
        drop(s);
        let s = std::mem::ManuallyDrop::new(open());
        s.wait_ready().unwrap();
        s.clean().unwrap();
        for e in 0..ENTITIES {
            let now = s.text(e, &FieldRef::Code(1)).unwrap().unwrap();
            assert!(now.starts_with(format!("{} ", rounds - 1).as_bytes()));
        }
        assert_cleans(&s);
        drop(std::mem::ManuallyDrop::into_inner(s));
        fs::remove_dir_all(&dir).unwrap();
    }
    assert!(removals > 0, "no file was removed before a crash");
}

/// The newest runs are lost with their extra blocks, which only the log could tell (G17). Those left still list a file
/// as to be cleaned that is gone.
#[test]
fn cleaning_skips_files_that_are_gone() {
    let dir = temp_dir("gone");
    let ks = KsConfig {
        fan_in: 1000,
        ..SMALL.ks
    };
    let cfg = StoreConfig { ks, ..SMALL };
    let open = || Store::open_in(&dir, cfg, Pool::simulated(1 << 20, 64 << 10, 2, 2, 1)).unwrap();
    let pause = |s: &Store, stop: bool| s.inner.clean.lock().unwrap().stop = stop;
    let runs = || -> HashSet<PathBuf> {
        let files = fs::read_dir(dir.join("runs")).unwrap();
        files.map(|e| e.unwrap().path()).collect()
    };
    let listed = |s: &Store| -> Vec<u64> {
        let clean = key::of(key::CLEAN);
        let found = s.inner.ks.scan(&clean, &key::prefix_end(&clean), usize::MAX).unwrap();
        found.iter().map(|(k, _)| file_from_key(k).unwrap()).collect()
    };
    let gone = |s: &Store, files: &[u64]| -> Vec<u64> {
        let gone = files.iter().filter(|f| !s.log().file_path(**f).exists());
        gone.copied().collect()
    };

    let s = open();
    pause(&s, true);
    for round in 0..3 {
        rewrite(&s, round);
    }
    let (before, kept) = (listed(&s), runs());
    pause(&s, false);
    s.clean().unwrap();
    s.commit_wait(vec![set_text(0, "last")]).unwrap();
    s.inner.ks.freeze_at(s.durable_end());
    s.inner.ks.wait_flushed().unwrap();
    s.clean().unwrap();
    let removed = gone(&s, &before);
    assert!(!removed.is_empty(), "none of {before:?} was removed");
    s.abandon();
    drop(s);
    for lost in runs().difference(&kept) {
        fs::remove_file(lost).unwrap();
    }

    let s = open();
    pause(&s, true);
    s.wait_ready().unwrap();
    assert_eq!(gone(&s, &listed(&s)), removed);
    pause(&s, false);
    s.clean().unwrap();
    assert_eq!(gone(&s, &listed(&s)), [] as [u64; 0]);
    for file in removed {
        assert_eq!(s.get(&key::id(key::DEAD, file)).unwrap(), None);
    }
    assert_cleans(&s);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
#[ignore]
fn opens_after_crash_with_full_log_tail() {
    let dir = temp_dir("tail");
    let cfg = StoreConfig::default();
    let pool = || Pool::new(1 << 30, CACHE_BYTES, 4, 1, 2, 2);
    let s = Store::open_in(&dir, cfg, pool()).unwrap();
    let mut written = 0u64;
    let mut i = 0u64;
    while written < cfg.ks.log_bytes - (1 << 20) {
        let mut recs = Vec::new();
        for _ in 0..1000 {
            let t = format!("{i} {}", "lorem ipsum ".repeat(19));
            written += t.len() as u64 + 16;
            recs.push(rec(
                "textValue",
                vec![
                    Value::Sel(0, i % 10_000),
                    Value::Field(FieldRef::Code(1)),
                    Value::Text(text(&t)),
                    Value::Absent,
                    Value::Absent,
                ],
            ));
            i += 1;
        }
        s.commit_wait(recs).unwrap();
    }
    let st = s.stats();
    assert_eq!(
        st.ks.flushes, 0,
        "the buffer was flushed: the tail isn't full"
    );
    s.abandon();
    std::mem::forget(s);
    let started = std::time::Instant::now();
    let s = Store::open_in(&dir, cfg, pool()).unwrap();
    let opened = started.elapsed();
    s.wait_ready().unwrap();
    let ready = started.elapsed();
    let st = s.stats();
    eprintln!(
        "G13: {} records, {:.1} MB of log replayed: open {opened:?}, ready {ready:?} (replay {} ms)",
        st.replay_records,
        st.replay_bytes as f64 / 1e6,
        st.replay_micros / 1000
    );
    drop(s);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn crash_at_any_operation_keeps_acknowledged_commits() {
    each_point(Fault::Crash, true);
}

#[test]
fn failed_write_or_sync_stops_commits() {
    each_point(Fault::Eio, false);
}

#[test]
fn full_disk_stops_commits() {
    each_point(Fault::Enospc, false);
}

#[test]
fn torn_write_crash_keeps_acknowledged_commits() {
    each_point(Fault::Torn, true);
}
