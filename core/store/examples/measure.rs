//! What commits and reads cost on the store on the engine at a realistic size: `cargo run --release --example
//! measure -- <dir> [entities]`. Entities are messages of chats: each a component with an ordered key, a text and
//! a place in its chat's ordered list.

#[path = "../tests/common/mod.rs"]
mod common;

use std::rc::Rc;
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

/// Times `n` runs of `f`, printing the mean and the 99th percentile, and the engine reads each made.
fn time(what: &str, n: usize, mut f: impl FnMut(usize)) {
    use std::sync::atomic::Ordering::Relaxed;
    let (g, sc) = (common::GETS.load(Relaxed), common::SCANS.load(Relaxed));
    let mut ts: Vec<Duration> = (0..n)
        .map(|i| {
            let t = Instant::now();
            f(i);
            t.elapsed()
        })
        .collect();
    ts.sort();
    let mean = ts.iter().sum::<Duration>() / n as u32;
    let reads = |a: &std::sync::atomic::AtomicU64, b| (a.load(Relaxed) - b) as f64 / n as f64;
    println!(
        "{what:<58} mean {:>10.1?}  p99 {:>10.1?}  gets {:>6.1} scans {:>6.1}",
        mean,
        ts[n * 99 / 100],
        reads(&common::GETS, g),
        reads(&common::SCANS, sc)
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
        engine::Config::default(),
        pool,
        std::sync::Arc::new(common::StoreDeriver),
        &Unlock::Plain,
    )
    .unwrap();
    let log = common::EngineLog {
        engine: e,
        dir: dir.clone(),
        temporary: false,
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
    println!("store on disk {} MiB; memory {}", du(&dir) >> 20, rss());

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
}
