//! What commits and reads cost on the store on the engine at a realistic size: `cargo run --release --example
//! measure -- <dir> [entities]`. Entities are messages of chats: each a component with an ordered key, a text and
//! a place in its chat's ordered list.

#[path = "../tests/common/mod.rs"]
mod common;

use std::alloc::{GlobalAlloc, Layout, System};
use std::rc::Rc;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering::Relaxed;
use std::time::{Duration, Instant};

use st_core_engine::engine;
use st_core_engine::keyspace::pool::Pool;
use st_core_engine::unlock::Unlock;
use st_core_store::durable::DurableStore;
use st_core_store::suite::random::Rng;
use st_core_store::suite::toys::{Toys, f};
use st_core_store::*;

const CHATS: u64 = 100;
const WORDS: [&str; 8] = ["alpha", "beta", "gamma", "delta", "kappa", "omega", "sigma", "theta"];

struct Counting;

static ALLOCS: AtomicU64 = AtomicU64::new(0);
static ALLOC_BYTES: AtomicU64 = AtomicU64::new(0);
static LIVE: AtomicU64 = AtomicU64::new(0);

// SAFETY: forwards to the system allocator, only counting.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        ALLOCS.fetch_add(1, Relaxed);
        ALLOC_BYTES.fetch_add(l.size() as u64, Relaxed);
        LIVE.fetch_add(l.size() as u64, Relaxed);
        unsafe { System.alloc(l) }
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        LIVE.fetch_sub(l.size() as u64, Relaxed);
        unsafe { System.dealloc(p, l) }
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, n: usize) -> *mut u8 {
        ALLOCS.fetch_add(1, Relaxed);
        ALLOC_BYTES.fetch_add(n as u64, Relaxed);
        LIVE.fetch_add(n as u64, Relaxed);
        LIVE.fetch_sub(l.size() as u64, Relaxed);
        unsafe { System.realloc(p, l, n) }
    }
}

#[global_allocator]
static COUNTING: Counting = Counting;

fn rss() -> String {
    let s = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    s.lines()
        .filter(|l| l.starts_with("VmRSS") || l.starts_with("VmHWM"))
        .map(|l| l.split_whitespace().skip(1).collect::<Vec<_>>().join(" "))
        .collect::<Vec<_>>()
        .join(" / peak ")
}

fn du(dir: &std::path::Path) -> u64 {
    let mut n = 0;
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let m = e.metadata().unwrap();
        n += if m.is_dir() { du(&e.path()) } else { m.len() };
    }
    n
}

/// Times `n` runs of `f`: the mean, the 99th percentile, and the allocations each made.
fn time(what: &str, n: usize, mut f: impl FnMut(usize)) -> Duration {
    let (a, ab) = (ALLOCS.load(Relaxed), ALLOC_BYTES.load(Relaxed));
    let mut ts: Vec<Duration> = (0..n)
        .map(|i| {
            let t = Instant::now();
            f(i);
            t.elapsed()
        })
        .collect();
    ts.sort();
    let mean = ts.iter().sum::<Duration>() / n as u32;
    let per = |x: &AtomicU64, b| (x.load(Relaxed) - b) as f64 / n as f64;
    println!(
        "{what:<58} mean {:>10.1?}  p99 {:>10.1?}  allocs {:>8.1} ({:>9.0} B)",
        mean,
        ts[n * 99 / 100],
        per(&ALLOCS, a),
        per(&ALLOC_BYTES, ab)
    );
    mean
}

/// The same engine work done through the store's interface and directly, alternately, timed and counted apart.
fn boundary(
    what: &str,
    traces: &[Vec<common::Call>],
    through: impl Fn(&[common::Call]) -> u64,
    direct: impl Fn(&[common::Call]) -> u64,
) {
    let reads: usize = traces
        .iter()
        .map(|t| {
            t.iter()
                .filter(|c| matches!(c, common::Call::Get(_) | common::Call::Visit(..)))
                .count()
        })
        .sum();
    let writes: usize = traces.iter().map(|t| t.len()).sum::<usize>() - reads;
    println!(
        "{what}: {:.1} reads and {:.1} writes of the engine each",
        reads as f64 / traces.len() as f64,
        writes as f64 / traces.len() as f64
    );
    for round in 0..2 {
        let a = time(&format!("  round {round}: through the interface"), traces.len(), |i| {
            std::hint::black_box(through(&traces[i]));
        });
        let b = time(&format!("  round {round}: called directly"), traces.len(), |i| {
            std::hint::black_box(direct(&traces[i]));
        });
        assert_eq!(
            traces.iter().map(|t| through(t)).collect::<Vec<_>>(),
            traces.iter().map(|t| direct(t)).collect::<Vec<_>>()
        );
        let _ = (a, b);
    }
}

/// What the heap holds, and how much of it the engine's buffers, block cache and runs' top index blocks are.
fn held(e: &engine::Engine) {
    let ks = e.stats().ks;
    println!(
        "heap {} kB: engine buffers {} kB, block cache {} kB, top index blocks {} kB; {} runs, prefix filters {} kB",
        LIVE.load(Relaxed) >> 10,
        ks.buffer_bytes >> 10,
        ks.cache_bytes >> 10,
        ks.top_bytes >> 10,
        ks.runs,
        ks.filter_bytes >> 10
    );
}

fn message(i: u64, after: Option<EntityId>) -> Value {
    let mut m = vec![
        ("chat", Value::Num((i % CHATS) as f64)),
        ("x", Value::Num((i % 1000) as f64)),
        ("y", Value::Num((i % 7) as f64)),
        (
            "t",
            Value::str(&format!(
                "{} {} {}",
                WORDS[(i % 8) as usize],
                WORDS[(i / 8 % 8) as usize],
                i
            )),
        ),
    ];
    if let Some(a) = after {
        m.push(("after", a.value()));
    }
    Value::map(m)
}

fn set(e: EntityId, c: &str, field: &[&str], v: Value) -> Change {
    Change::Write {
        entity: e,
        component: c.into(),
        field: path(field),
        func: f("set"),
        arg: v,
        expires: None,
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let dir = std::path::PathBuf::from(args.get(1).expect("a directory to make the store in"));
    let n: u64 = args.get(2).map_or(100_000, |s| s.parse().unwrap());
    let _ = std::fs::remove_dir_all(&dir);
    let pool = Pool::new(64 << 20, 256 << 20, 8, 1, 2, 2);
    let e = engine::Engine::open(
        &dir,
        common::sized(),
        pool,
        std::sync::Arc::new(common::StoreDeriver),
        &Unlock::Plain,
    )
    .unwrap();
    let log = common::EngineLog::<common::Quiet> {
        engine: e,
        dir: dir.clone(),
        temporary: false,
        probe: std::marker::PhantomData,
    };
    let toys = Rc::new(Toys::default());
    let s = DurableStore::open(log, toys, Config::default()).unwrap();
    let k = |p: &str| Key::Path(path(&[p]));
    s.declare(
        "m",
        Decl {
            retention: Retention::Full,
            schema: Some(Schema {
                version: 1,
                reads: None,
                indexes: vec![
                    Index::Ordered(k("chat")),
                    Index::Ordered(k("x")),
                    Index::Text(k("t")),
                    Index::List {
                        list: path(&["chat"]),
                        after: path(&["after"]),
                    },
                ],
            }),
        },
    )
    .unwrap();
    let root = s.node(&[]).unwrap();
    println!("{n} messages in {CHATS} chats; memory {}", rss());

    let ents: Vec<EntityId> = (0..n).map(|_| s.entity().unwrap()).collect();
    let mut last: Vec<Option<EntityId>> = vec![None; CHATS as usize];
    let batch = 256;
    let t = Instant::now();
    for (b, chunk) in ents.chunks(batch).enumerate() {
        let changes: Vec<Change> = chunk
            .iter()
            .enumerate()
            .map(|(j, e)| {
                let i = (b * batch + j) as u64;
                let chat = (i % CHATS) as usize;
                let c = set(*e, "m", &[], message(i, last[chat]));
                last[chat] = Some(*e);
                c
            })
            .collect();
        s.apply(root, changes).unwrap();
        if (b + 1) % (100_000 / batch) == 0 {
            let done = (b + 1) * batch;
            println!(
                "  {done:>8} written, {:>8.0} changes/s so far; memory {}",
                done as f64 / t.elapsed().as_secs_f64(),
                rss()
            );
        }
    }
    let el = t.elapsed();
    println!(
        "{:<58} {:>10.1?} total, {:>6.1}µs a change, {:.0} changes/s",
        format!("write {n} messages, {batch} changes a commit"),
        el,
        el.as_secs_f64() * 1e6 / n as f64,
        n as f64 / el.as_secs_f64()
    );
    let disk = du(&dir);
    println!(
        "store on disk {} MiB, {} B an entity; memory {}",
        disk >> 20,
        disk / n,
        rss()
    );
    held(&s.log().engine);

    let chain = s.entity().unwrap();
    let append = |k: u64| Change::Write {
        entity: chain,
        component: "chain".into(),
        field: path(&[]),
        func: f("append"),
        arg: message(k, None),
        expires: None,
    };
    let before = du(&dir);
    let mut half = 0;
    let t = Instant::now();
    for k in 0..4000 {
        s.apply(root, vec![append(k)]).unwrap();
        if k == 1999 {
            half = du(&dir);
        }
    }
    let end = du(&dir);
    println!(
        "{:<58} {:>10.1?} total; the first 2000 took {} B each on disk, the next 2000 {} B each",
        "append 4000 messages to one list, one commit each",
        t.elapsed(),
        half.saturating_sub(before) / 2000,
        end.saturating_sub(half) / 2000
    );

    let mut rng = Rng(7);
    let pick = |rng: &mut Rng| ents[rng.below(n) as usize];
    time("a commit of one field change", 2000, |_| {
        let e = pick(&mut rng);
        s.apply(root, vec![set(e, "m", &["x"], Value::Num(rng.below(1000) as f64))])
            .unwrap();
    });
    time("a commit of 16 field changes", 200, |_| {
        let ch = (0..16)
            .map(|_| set(pick(&mut rng), "m", &["x"], Value::Num(rng.below(1000) as f64)))
            .collect();
        s.apply(root, ch).unwrap();
    });
    held(&s.log().engine);
    time("get a message", 20_000, |_| {
        s.get(root, pick(&mut rng), "m").unwrap();
    });
    let branch = s.node(&[root]).unwrap();
    let tip = (0..20).fold(branch, |at, _| s.node(&[at]).unwrap());
    for _ in 0..100 {
        let ch = (0..10)
            .map(|_| set(pick(&mut rng), "m", &["x"], Value::Num(rng.below(1000) as f64)))
            .collect();
        s.apply(branch, ch).unwrap();
    }
    time("get a message 21 nodes down a branch with 1000 changes", 20_000, |_| {
        s.get(tip, pick(&mut rng), "m").unwrap();
    });
    time("history of a message, newest 10", 5000, |_| {
        s.history(root, pick(&mut rng), "m", None, 10).unwrap();
    });
    let chat = Field::at("m", &["chat"]);
    time("query: messages of a chat, first page of 20", 2000, |_| {
        let c = Cond::Eq(chat.clone(), Value::Num(rng.below(CHATS) as f64));
        assert_eq!(s.query(root, &c, &[], None, 20).unwrap().rows.len(), 20);
    });
    let c = Cond::Eq(chat.clone(), Value::Num(3.0));
    let mut cursor = None;
    for _ in 0..(n / CHATS / 20 / 2) {
        cursor = s.query(root, &c, &[], cursor.as_ref(), 20).unwrap().next;
    }
    time("query: a chat's page of 20 halfway through", 2000, |_| {
        s.query(root, &c, &[], cursor.as_ref(), 20).unwrap();
    });
    time("query: messages with a word, page of 20", 2000, |_| {
        let w = Cond::Words(Field::at("m", &["t"]), WORDS[rng.below(8) as usize].into());
        s.query(root, &w, &[], None, 20).unwrap();
    });
    let x = Field::at("m", &["x"]);
    time(
        "query: has m, by x descending (ordered index), page of 20",
        2000,
        |_| {
            s.query(root, &Cond::Has("m".into()), &[Sort::desc(x.clone())], None, 20)
                .unwrap();
        },
    );
    time("query: a chat's messages with x below 500, page of 20", 500, |_| {
        let c = Cond::All(vec![
            Cond::Eq(chat.clone(), Value::Num(rng.below(CHATS) as f64)),
            Cond::Cmp(x.clone(), Ordering::Lt, Value::Num(500.0)),
        ]);
        s.query(root, &c, &[], None, 20).unwrap();
    });
    let key = Value::Num(5.0);
    let len = s.count(root, "m", &key).unwrap();
    println!("a chat's list holds {len}");
    time("list: count of a chat", 2000, |_| {
        s.count(root, "m", &Value::Num(rng.below(CHATS) as f64)).unwrap();
    });
    time("list: 20 entries from the middle of a chat", 2000, |_| {
        s.list(root, "m", &Value::Num(rng.below(CHATS) as f64), len / 2, 20)
            .unwrap();
    });
    time("list: rank of a message in its chat", 2000, |_| {
        let e = pick(&mut rng);
        let c = s.get(root, e, "m").unwrap().one().unwrap().get("chat").unwrap().clone();
        s.rank(root, "m", &c, e).unwrap();
    });
    let mid = Position(s.position().0 / 2);
    let then = s.at(mid).unwrap();
    time("as of a past position: get a message", 5000, |_| {
        then.get(root, pick(&mut rng), "m").unwrap();
    });
    time("as of a past position: a chat's page of 20", 500, |_| {
        let c = Cond::Eq(chat.clone(), Value::Num(rng.below(CHATS) as f64));
        then.query(root, &c, &[], None, 20).unwrap();
    });
    time("as of a past position: 20 entries of a chat's list", 500, |_| {
        then.list(root, "m", &Value::Num(rng.below(CHATS) as f64), 10, 20)
            .unwrap();
    });
    let y = Cond::Eq(Field::at("m", &["y"]), Value::Num(3.0));
    assert_eq!(s.query(root, &y, &[], None, 20), Err(Error::NotCurrent));
    let t = Instant::now();
    let mut steps = 0;
    while s.build(1000).unwrap() {
        steps += 1;
    }
    println!(
        "{:<58} {:>10.1?} in {steps} commits of 1000 entities",
        "build an index on a field no index covers",
        t.elapsed()
    );
    time("query: by the built index, page of 20", 2000, |_| {
        s.query(root, &y, &[], None, 20).unwrap();
    });
    println!("store on disk {} MiB; memory {}", du(&dir) >> 20, rss());
    held(&s.log().engine);

    drop(then);
    drop(s);
    let pool = Pool::new(64 << 20, 256 << 20, 8, 1, 2, 2);
    let e = engine::Engine::open(
        &dir,
        common::sized(),
        pool,
        std::sync::Arc::new(common::StoreDeriver),
        &Unlock::Plain,
    )
    .unwrap();
    let log = common::EngineLog::<common::Counted> {
        engine: e,
        dir: dir.clone(),
        temporary: false,
        probe: std::marker::PhantomData,
    };
    let s = DurableStore::open(log, Rc::new(Toys::default()), Config::default()).unwrap();
    println!("\nthe boundary: the engine work each store call made, through the interface and called directly");
    let engine = &s.log().engine;
    let gets: Vec<_> = (0..2000)
        .map(|_| common::traced(|| s.get(root, pick(&mut rng), "m").unwrap()).1)
        .collect();
    let view = |t: &[common::Call]| common::replay_through(engine, t, false);
    let view_direct = |t: &[common::Call]| common::replay_direct(engine, t, false);
    boundary("get a message", &gets, view, view_direct);
    let pages: Vec<_> = (0..500)
        .map(|_| {
            let c = Cond::Eq(chat.clone(), Value::Num(rng.below(CHATS) as f64));
            common::traced(|| s.query(root, &c, &[], None, 20).unwrap()).1
        })
        .collect();
    boundary("query: messages of a chat, first page of 20", &pages, view, view_direct);
    let lists: Vec<_> = (0..500)
        .map(|_| {
            let key = Value::Num(rng.below(CHATS) as f64);
            common::traced(|| s.list(root, "m", &key, len / 2, 20).unwrap()).1
        })
        .collect();
    boundary("list: 20 entries from the middle of a chat", &lists, view, view_direct);
    let commits: Vec<_> = (0..500)
        .map(|_| {
            let e = pick(&mut rng);
            let ch = vec![set(e, "m", &["x"], Value::Num(rng.below(1000) as f64))];
            common::traced(|| s.apply(root, ch).unwrap()).1
        })
        .collect();
    boundary(
        "a commit of one field change, on its stage",
        &commits,
        |t| common::replay_through(engine, t, true),
        |t| common::replay_direct(engine, t, true),
    );
    boundary(
        "the same commit's deriving, as a replay does it",
        &commits,
        |t| common::replay_deriving(engine, t, true),
        |t| common::replay_deriving(engine, t, false),
    );
}
