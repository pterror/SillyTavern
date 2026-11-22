use super::tests::{Model, Rng, add, bad, keystore, open_with, random_records, set, temp_dir};
use super::*;

fn seeds() -> Vec<u64> {
    let var = |name: &str| std::env::var(name).ok().and_then(|s| s.parse::<u64>().ok());
    if let Some(s) = var("ST_MODEL_SEED") {
        return vec![s];
    }
    let base = var("ST_MODEL_BASE").unwrap_or(1);
    (base..base + var("ST_MODEL_SEEDS").unwrap_or(6)).collect()
}

fn steps() -> u64 {
    std::env::var("ST_MODEL_STEPS")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(400)
}

fn concurrent(e: &Engine, rng: &mut Rng, m: &mut Model, keys: u64) {
    let (tx, rx) = std::sync::mpsc::channel();
    let n = 2 + rng.below(6);
    for i in 0..n {
        let k = 1 + rng.below(5);
        let mut rs = random_records(rng, keys, k);
        let refused = rng.below(5) == 0;
        if refused {
            let at = rng.below(rs.len() as u64 + 1) as usize;
            rs.insert(at, bad());
        } else {
            m.apply(&rs);
        }
        let tx = tx.clone();
        e.commit(rs, move |r| tx.send((i, refused, r)).unwrap());
    }
    drop(tx);
    let mut got = Vec::new();
    while let Some(r) = e.inner.pool.exec.recv(&rx) {
        got.push(r);
    }
    assert_eq!(got.len() as u64, n);
    for (i, refused, r) in got {
        match r {
            Ok(_) => assert!(!refused, "commit {i} with a bad record was taken"),
            Err(EngineError::Refused(_)) => assert!(refused, "commit {i} was refused"),
            Err(e) => panic!("commit {i}: {e}"),
        }
    }
}

fn run_seed(seed: u64, steps: u64, sim: bool) -> u64 {
    let dir = temp_dir(&format!("model-{seed}"));
    let mut rng = Rng(seed);
    let keys = 4 + rng.below(40);
    let pool_seed = sim.then_some(seed ^ 0x5eed);
    let unlock = if seed % 2 == 1 { keystore() } else { Unlock::Plain };
    let open = |dir: &Path, seed| open_with(dir, seed, &unlock);
    let mut e = open(&dir, pool_seed);
    let mut m = Model::new();
    let mut sim_steps = 0;
    for step in 0..steps {
        let at = format!("seed {seed}{} step {step}", if sim { " (simulated)" } else { "" });
        if sim {
            for _ in 0..rng.below(6) {
                e.inner.pool.exec.pump();
            }
        }
        match rng.below(100) {
            0..=44 => {
                let n = match rng.below(12) {
                    0 => 40 + rng.below(300),
                    _ => 1 + rng.below(6),
                };
                let rs = random_records(&mut rng, keys, n);
                let range = e.commit_wait(rs.clone()).unwrap_or_else(|err| panic!("{at}: {err}"));
                assert_eq!(range, m.next..m.next + n, "{at}: positions");
                m.apply(&rs);
            }
            45..=54 => concurrent(&e, &mut rng, &mut m, keys),
            55..=56 => {
                let rs = vec![set(b"never", b"x"), add(b"never", 3), bad()];
                assert!(matches!(e.commit_wait(rs), Err(EngineError::Refused(_))), "{at}");
            }
            57..=74 => m.check_reads(&e, &mut rng, &at),
            75..=79 => m.check(&e, &at),
            80..=84 => {
                let loc = e.inner.durable.lock().unwrap().loc;
                e.keyspace().freeze_at(loc);
                e.keyspace().wait_flushed().unwrap();
            }
            85..=87 => e.keyspace().wait_merged(),
            88..=92 => {
                e.clean().unwrap_or_else(|err| panic!("{at}: cleaning: {err}"));
                m.check(&e, &format!("{at} (cleaned)"));
            }
            93..=95 => {
                sim_steps += e.inner.pool.exec.sim_steps();
                drop(e);
                e = open(&dir, pool_seed);
                m.check(&e, &format!("{at} (reopened)"));
            }
            _ => {
                sim_steps += e.inner.pool.exec.sim_steps();
                e.abandon();
                drop(e);
                e = open(&dir, pool_seed);
                assert_eq!(e.last(), m.next - 1, "{at}: last position after replay");
                m.check(&e, &format!("{at} (replayed)"));
            }
        }
    }
    m.check(&e, &format!("seed {seed}: the end"));
    sim_steps += e.inner.pool.exec.sim_steps();
    drop(e);
    let _ = fs::remove_dir_all(&dir);
    sim_steps
}

#[test]
fn random_commits_cleaning_flushes_merges_and_reopens_read_as_the_model_says() {
    for seed in seeds() {
        run_seed(seed, steps(), false);
    }
}

#[test]
fn random_commits_read_as_the_model_says_in_every_simulated_interleaving() {
    for seed in seeds() {
        run_seed(seed, steps(), true);
    }
}

#[test]
fn a_simulated_engine_seed_replays_exactly() {
    for seed in [2, 9] {
        let a = run_seed(seed, 150, true);
        let b = run_seed(seed, 150, true);
        assert!(a > 0, "seed {seed}: no background step ran");
        assert_eq!(a, b, "seed {seed}: two runs of one seed took different steps");
    }
}
