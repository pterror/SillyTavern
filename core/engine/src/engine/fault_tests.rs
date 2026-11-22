use std::collections::BTreeMap;

use super::tests::{Model, Rng, SMALL, Toy, counter_key, keystore, random_records, small_pool, temp_dir};
use super::*;
use crate::faults::{Fault, Faults};
use crate::keyspace::val::counter_value;

type State = (BTreeMap<Vec<u8>, Vec<u8>>, BTreeMap<Vec<u8>, i64>, BTreeMap<u64, Vec<u8>>);

fn model_state(m: &Model) -> State {
    let counters = m.counters.iter().filter(|(_, n)| **n != 0).map(|(k, n)| (k.clone(), *n)).collect();
    (m.values.clone(), counters, m.live.clone())
}

fn read_state(e: &Engine, keys: &[Vec<u8>]) -> EngineResult<State> {
    let (values, counters) = e.view(|v| -> EngineResult<_> {
        let values = v
            .scan(b"v", Some(b"w"), usize::MAX)?
            .into_iter()
            .map(|(k, val)| (k[1..].to_vec(), val.into_bytes(&k)))
            .collect();
        let mut counters = BTreeMap::new();
        for k in keys {
            if let Some(n) = v.get(&counter_key(k))?.and_then(|b| counter_value(&b))
                && n != 0
            {
                counters.insert(k.clone(), n);
            }
        }
        Ok((values, counters))
    })?;
    let live = e.after(0, usize::MAX)?.into_iter().collect();
    Ok((values, counters, live))
}

const KEYS: u64 = 9;

fn keys() -> Vec<Vec<u8>> {
    (0..KEYS).map(|i| format!("k{i}").into_bytes()).collect()
}

struct Run {
    states: Vec<State>,
    acked: usize,
}

/// Odd seeds run encrypted.
fn unlock(seed: u64) -> Unlock {
    use std::sync::OnceLock;
    static KEYS: OnceLock<Unlock> = OnceLock::new();
    if seed % 2 == 1 {
        KEYS.get_or_init(keystore).clone()
    } else {
        Unlock::Plain
    }
}

fn workload(dir: &Path, seed: u64, commits: usize) -> Run {
    let mut run = Run {
        states: vec![model_state(&Model::new())],
        acked: 0,
    };
    let mut leaked = None;
    crate::faults::catch_crash(|| drive(dir, seed, commits, &mut run, &mut leaked));
    if let Some(inner) = leaked {
        inner.lock.lock().unwrap_or_else(|e| e.into_inner()).take();
    }
    run
}

fn drive(dir: &Path, seed: u64, commits: usize, run: &mut Run, leaked: &mut Option<Arc<Inner>>) {
    let mut rng = Rng(seed);
    let mut m = Model::new();
    let Ok(e) = Engine::open(dir, SMALL, small_pool(Some(seed)), Arc::new(Toy), &unlock(seed)) else {
        return;
    };
    *leaked = Some(e.inner.clone());
    let e = std::mem::ManuallyDrop::new(e);
    let keys = keys();
    for i in 0..commits {
        let n = 1 + rng.below(3);
        let rs = random_records(&mut rng, KEYS, n);
        let mut next = m.clone();
        next.apply(&rs);
        run.states.push(model_state(&next));
        match e.commit_wait(rs) {
            Ok(_) => {
                run.acked = i + 1;
                m = next;
            }
            Err(_) => {
                assert!(
                    e.commit_wait(random_records(&mut rng, KEYS, 1)).is_err(),
                    "a commit after a failed one was acknowledged"
                );
                break;
            }
        }
        if let Ok(now) = read_state(&e, &keys) {
            assert!(now == run.states[run.acked], "commit {i}: reads differ from the acknowledged state");
        }
        match rng.below(10) {
            0 => {
                let loc = e.inner.durable.lock().unwrap().loc;
                e.keyspace().freeze_at(loc);
                let _ = e.keyspace().wait_flushed();
            }
            1 => {
                let _ = e.clean();
            }
            2 => e.keyspace().wait_merged(),
            _ => {}
        }
    }
    e.abandon();
}

fn check_reopened(dir: &Path, seed: u64, run: &Run, at: &str) {
    let e = Engine::open(dir, SMALL, small_pool(Some(seed)), Arc::new(Toy), &unlock(seed))
        .unwrap_or_else(|e| panic!("{at}: doesn't reopen: {e}"));
    let now = read_state(&e, &keys()).unwrap_or_else(|e| panic!("{at}: unreadable after reopen: {e}"));
    assert!(
        run.states[run.acked..].contains(&now),
        "{at}: after reopen the state is no prefix of whole commits with all {} acknowledged ones",
        run.acked
    );
    e.clean().unwrap_or_else(|err| panic!("{at}: cleaning after reopen: {err}"));
    let cleaned = read_state(&e, &keys()).unwrap();
    assert!(cleaned == now, "{at}: cleaning after reopen changed what reads");
    drop(e);
}

fn commits() -> usize {
    std::env::var("ST_FAULT_COMMITS")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(60)
}

fn points(ops: u64) -> Vec<u64> {
    if let Some(n) = std::env::var("ST_FAULT_AT").ok().and_then(|s| s.parse().ok()) {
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

fn count_ops(seed: u64) -> u64 {
    let dir = temp_dir("count");
    let faults = Faults::install(&dir, None, seed);
    let run = workload(&dir, seed, commits());
    assert_eq!(run.acked, commits(), "seed {seed}: a fault-free run failed");
    let ops = faults.ops();
    drop(faults);
    check_reopened(&dir, seed, &run, &format!("seed {seed}, no fault"));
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
    for seed in crate::keyspace::exec::sim_seeds(2) {
        let ops = count_ops(seed);
        assert!(ops > 50, "seed {seed}: only {ops} operations");
        for n in points(ops) {
            let at = format!("seed {seed}, {fault:?} at operation {n} of {ops}");
            let _named = Named(&at);
            let dir = temp_dir("fault");
            let faults = Faults::install(&dir, Some((n, fault)), seed ^ n);
            let run = workload(&dir, seed, commits());
            assert!(faults.fired(), "{at}: the fault never came");
            if cut {
                faults.crash_cut();
            }
            drop(faults);
            check_reopened(&dir, seed, &run, &at);
            let _ = fs::remove_dir_all(&dir);
        }
    }
}

#[test]
fn a_crash_at_any_operation_loses_no_acknowledged_commit_and_invents_nothing() {
    each_point(Fault::Crash, true);
}

#[test]
fn a_failed_write_or_sync_stops_commits_and_keeps_what_was_acknowledged() {
    each_point(Fault::Eio, false);
}

#[test]
fn a_full_disk_stops_commits_and_keeps_what_was_acknowledged() {
    each_point(Fault::Enospc, false);
}

#[test]
fn a_torn_write_then_a_crash_loses_no_acknowledged_commit() {
    each_point(Fault::Torn, true);
}
