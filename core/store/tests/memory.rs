//! Memory stays bounded by constants however large one write is: an apply of any number of changes commits, and
//! replays from the log, within the engine's buffers, cache and writers and the store's caches, which hold a bounded
//! number of entries.
//!
//! Alone in its binary, so the allocation count it reads is the store's and the engine's.

mod common;

use std::path::Path;
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use st_core_engine::engine::{self, Engine};
use st_core_engine::keyspace::KsConfig;
use st_core_engine::keyspace::pool::Pool;
use st_core_engine::log::LogConfig;
use st_core_engine::memory::{Counting, committed};
use st_core_engine::unlock::Unlock;
use st_core_store::durable::DurableStore;
use st_core_store::suite::toys::{Toys, f};
use st_core_store::*;

#[global_allocator]
static ALLOCATOR: Counting<std::alloc::System> = Counting(std::alloc::System);

const BUFFER: usize = 256 << 10;
const CACHE: usize = 256 << 10;

const CFG: engine::Config = engine::Config {
    log: LogConfig {
        block_size: 4096,
        file_target: 1 << 20,
    },
    ks: KsConfig {
        log_bytes: 512 << 10,
        fan_in: 4,
        block_size: 4096,
        max_frozen: 2,
        prefix: Some(engine::user_prefix(st_core_store::durable::prefix)),
    },
    clean_bytes: 256 << 10,
};

/// The engine's bound (its pool's two buffers' worth and cache, and 6 MiB for its writers and readers), a pending
/// record's 1 MiB in memory, and 16 MiB for the store's caches of graph nodes, declarations and value nodes, each
/// held to a number of entries, of the small values written here.
const BOUND: usize = 2 * BUFFER + CACHE + (6 << 20) + (1 << 20) + (16 << 20);

fn open(dir: &Path) -> DurableStore<common::EngineLog> {
    let pool = Pool::new(BUFFER, CACHE, 4, 1, 2, 2);
    let engine = Engine::open(dir, CFG, pool, Arc::new(common::StoreDeriver), &Unlock::Plain).unwrap();
    let log = common::EngineLog {
        engine,
        dir: dir.to_path_buf(),
        temporary: false,
        probe: std::marker::PhantomData,
    };
    DurableStore::open(log, Rc::new(Toys::default()), Config::default()).unwrap()
}

/// The most memory allocated above what was allocated when it started, while `f` runs.
fn peak(f: impl FnOnce()) -> usize {
    let base = committed();
    let top = Arc::new(AtomicUsize::new(base));
    let stop = Arc::new(AtomicBool::new(false));
    let sampler = {
        let (top, stop) = (top.clone(), stop.clone());
        std::thread::spawn(move || {
            while !stop.load(Ordering::Relaxed) {
                top.fetch_max(committed(), Ordering::Relaxed);
                std::thread::sleep(std::time::Duration::from_micros(200));
            }
        })
    };
    f();
    stop.store(true, Ordering::Relaxed);
    sampler.join().unwrap();
    top.load(Ordering::Relaxed).saturating_sub(base)
}

/// The peaks of an apply of `n` changes at its commit and at its replay, with nothing derived from the log left.
fn peaks(dir: &Path, n: u64) -> (usize, usize) {
    let _ = std::fs::remove_dir_all(dir);
    let s = open(dir);
    let k = |p: &str| Key::Path(path(&[p]));
    s.declare(
        "m",
        Decl {
            retention: Retention::Full,
            schema: Some(Schema {
                version: 1,
                reads: None,
                indexes: vec![Index::Ordered(k("x")), Index::Text(k("t"))],
            }),
        },
    )
    .unwrap();
    let root = s.node(&[]).unwrap();
    let changes: Vec<Change> = (0..n)
        .map(|i| Change::Write {
            entity: s.entity().unwrap(),
            component: "m".into(),
            field: path(&[]),
            func: f("set"),
            arg: Value::map([
                ("x", Value::Num((i % 1000) as f64)),
                ("t", Value::str(&format!("word{} and {i}", i % 9))),
            ]),
            expires: None,
        })
        .collect();
    let last = changes.last().cloned();
    let commit = peak(|| {
        s.apply(root, changes).unwrap();
    });
    let Some(Change::Write { entity, arg, .. }) = last else {
        unreachable!()
    };
    assert_eq!(s.get(root, entity, "m").unwrap(), Got::One(arg.clone()));
    s.log().engine.close();
    drop(s);
    std::fs::remove_dir_all(dir.join("runs")).unwrap();
    let mut reopened = None;
    let replay = peak(|| reopened = Some(open(dir)));
    let s = reopened.unwrap();
    assert_eq!(s.get(root, entity, "m").unwrap(), Got::One(arg));
    drop(s);
    let _ = std::fs::remove_dir_all(dir);
    (commit, replay)
}

#[test]
fn an_apply_of_any_size_commits_and_replays_within_the_constants() {
    let dir = std::env::temp_dir().join(format!("st-core-store-memory-{}", std::process::id()));
    let n = std::env::var("ST_MEMORY_CHANGES")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(40_000);
    let mut seen = Vec::new();
    for changes in [n / 4, n] {
        let (commit, replay) = peaks(&dir, changes);
        eprintln!(
            "an apply of {changes} changes: {commit} bytes above the start at its commit's peak, {replay} at its replay's"
        );
        for (what, p) in [("commit", commit), ("replay", replay)] {
            assert!(
                p <= BOUND,
                "an apply of {changes} changes took {p} bytes at its {what}'s peak, past {BOUND}"
            );
        }
        seen.push((commit, replay));
    }
    let (small, large) = (seen[0], seen[1]);
    for (what, s, l) in [("commit", small.0, large.0), ("replay", small.1, large.1)] {
        assert!(
            l <= s + s / 4 + (1 << 20),
            "four times the changes took {l} bytes at the {what}'s peak, against {s}"
        );
    }
}
