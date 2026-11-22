//! What the store's files hold once history no longer keeps something: a purge's data, a current-only or expiring
//! component's old versions, and the runs' space after many overwrites.

mod common;

use std::path::Path as Dir;
use std::rc::Rc;

use st_core_store::durable::DurableStore;
use st_core_store::suite::toys::{Toys, f};
use st_core_store::*;

type Engine = DurableStore<common::EngineLog>;

fn open(dir: &Dir) -> Engine {
    DurableStore::open(
        common::open_at(dir, common::SMALL, None, false),
        Rc::new(Toys::default()),
        Config::default(),
    )
    .unwrap()
}

/// A text no other write of a test holds, of bytes no compression of the files can shorten, so finding it in a
/// file finds what it was written in.
fn marker(what: &str, i: usize) -> String {
    let mut z = what.bytes().fold(i as u64, |h, b| (h ^ u64::from(b)).wrapping_mul(0x100_0000_01b3));
    (0..24)
        .map(|_| {
            z = z.wrapping_add(0x9e37_79b9_7f4a_7c15);
            let mut x = z;
            x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
            x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
            char::from(b'!' + ((x ^ (x >> 31)) % 94) as u8)
        })
        .collect()
}

fn set(component: &str, v: Value) -> (Name, Path, Value) {
    (component.into(), path(&[]), v)
}

fn write(s: &Engine, n: NodeId, e: EntityId, (component, field, arg): (Name, Path, Value), expires: Option<Time>) {
    s.apply(
        n,
        vec![Change::Write {
            entity: e,
            component,
            field,
            func: f("set"),
            arg,
            expires,
        }],
    )
    .unwrap();
}

/// The files of the store under `dir` holding `needle`.
fn holding(dir: &Dir, needle: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut todo = vec![dir.to_path_buf()];
    while let Some(d) = todo.pop() {
        for e in std::fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                todo.push(p);
            } else if let Ok(b) = std::fs::read(&p)
                && b.windows(needle.len()).any(|w| w == needle.as_bytes())
            {
                out.push(p.display().to_string());
            }
        }
    }
    out
}

/// Writes unrelated values until the log has moved on to files after the ones written so far.
fn fill(s: &Engine, n: NodeId, bytes: usize) {
    let e = s.entity().unwrap();
    let mut written = 0;
    let mut i = 0;
    while written < bytes {
        let v = format!("{:0>200}", i);
        written += v.len();
        write(s, n, e, set("filler", Value::Str(v.into())), None);
        i += 1;
    }
}

/// Lets the log's cleaning and the keyspace's merges finish what they were asked to do.
fn settle(s: &Engine) {
    let engine = &s.log().engine;
    engine.clean().unwrap();
    engine.keyspace().wait_merged();
    engine.clean().unwrap();
}

#[test]
fn purge_leaves_no_byte_of_what_it_took_in_any_file() {
    let dir = common::temp_dir("purge-bytes");
    let s = open(&dir);
    s.declare(
        "now",
        Decl {
            retention: Retention::Current,
            schema: None,
        },
    )
    .unwrap();
    let n = s.node(&[]).unwrap();
    let gone = s.entity().unwrap();
    let kept = s.entity().unwrap();
    let mut markers = Vec::new();
    for i in 0..40 {
        let m = marker("purged", i);
        write(&s, n, gone, set("full", Value::Str(m.clone().into())), None);
        markers.push(m);
        let m = marker("purged-now", i);
        write(&s, n, gone, set("now", Value::Str(m.clone().into())), None);
        markers.push(m);
        if i % 10 == 0 {
            fill(&s, n, 4 << 10);
        }
    }
    let keep = marker("kept", 0);
    write(&s, n, kept, set("full", Value::Str(keep.clone().into())), None);
    s.log().engine.keyspace().freeze_at(u64::MAX);
    s.log().engine.keyspace().wait_flushed().unwrap();
    let last = markers.last().unwrap();
    assert!(!holding(&dir.join("log"), last).is_empty(), "the data was written to the log");
    assert!(!holding(&dir.join("runs"), last).is_empty(), "the data was written to the runs");
    s.purge(Purge::Entity(gone)).unwrap();
    settle(&s);
    for m in &markers {
        let found = holding(&dir, m);
        assert!(found.is_empty(), "{m} is still in {found:?}");
    }
    assert!(!holding(&dir, &keep).is_empty(), "what the purge didn't take stays");
    assert_eq!(s.get(n, kept, "full").unwrap(), Got::One(Value::Str(keep.clone().into())));
    drop(s);
    let s = open(&dir);
    assert_eq!(s.get(n, gone, "full").unwrap(), Got::Absent);
    drop(s);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn current_only_and_expiring_components_keep_no_old_version_on_disk() {
    let dir = common::temp_dir("old-versions");
    let (n, e, last_now, last_exp, old) = {
        let s = open(&dir);
        for (c, retention) in [("now", Retention::Current), ("exp", Retention::Expiring)] {
            s.declare(c, Decl { retention, schema: None }).unwrap();
        }
        let n = s.node(&[]).unwrap();
        let e = s.entity().unwrap();
        let mut old = Vec::new();
        let (mut last_now, mut last_exp) = (String::new(), String::new());
        for i in 0..200 {
            let m = marker("now", i);
            write(&s, n, e, set("now", Value::Str(m.clone().into())), None);
            old.push(std::mem::replace(&mut last_now, m));
            let m = marker("exp", i);
            write(&s, n, e, set("exp", Value::Str(m.clone().into())), Some(Time(1_000)));
            old.push(std::mem::replace(&mut last_exp, m));
        }
        old.retain(|m| !m.is_empty());
        (n, e, last_now, last_exp, old)
    };
    let s = open(&dir);
    fill(&s, n, 1 << 10);
    settle(&s);
    s.log().engine.compact().unwrap();
    settle(&s);
    for m in &old {
        let found = holding(&dir, m);
        assert!(found.is_empty(), "the old version {m} is still in {found:?}");
    }
    assert!(!holding(&dir, &last_now).is_empty());
    assert_eq!(s.get(n, e, "now").unwrap(), Got::One(Value::Str(last_now.clone().into())));
    s.expire(Time(1_000)).unwrap();
    fill(&s, n, 1 << 10);
    drop(s);
    let s = open(&dir);
    fill(&s, n, 1 << 10);
    settle(&s);
    s.log().engine.compact().unwrap();
    settle(&s);
    assert_eq!(s.get(n, e, "exp").unwrap(), Got::Absent);
    let found = holding(&dir, &last_exp);
    assert!(found.is_empty(), "the expired {last_exp} is still in {found:?}");
    drop(s);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn space_after_many_overwrites_stays_within_the_leveling_bound() {
    let dir = common::temp_dir("leveling");
    let s = open(&dir);
    s.declare(
        "now",
        Decl {
            retention: Retention::Current,
            schema: None,
        },
    )
    .unwrap();
    let n = s.node(&[]).unwrap();
    let es: Vec<EntityId> = (0..50).map(|_| s.entity().unwrap()).collect();
    for round in 0..60 {
        for (i, e) in es.iter().enumerate() {
            write(&s, n, *e, set("now", Value::Str(format!("{round:04}-{i:04}-{:0>64}", 0).into())), None);
        }
    }
    let engine = &s.log().engine;
    engine.keyspace().wait_merged();
    let before = engine.stats().ks;
    engine.compact().unwrap();
    let after = engine.stats().ks;
    let t = common::SMALL.ks.fan_in as u64;
    // Each run besides the bottom carries its own index, filter and footer, at most a block each beyond its data.
    let overhead = before.runs * 3 * common::SMALL.ks.block_size as u64;
    assert!(
        before.run_bytes <= after.run_bytes * t / (t - 1) + overhead,
        "{} bytes in {} runs, {} once merged",
        before.run_bytes,
        before.runs,
        after.run_bytes
    );
    for (i, e) in es.iter().enumerate() {
        assert_eq!(
            s.get(n, *e, "now").unwrap(),
            Got::One(Value::Str(format!("{:04}-{i:04}-{:0>64}", 59, 0).into()))
        );
    }
    drop(s);
    let _ = std::fs::remove_dir_all(&dir);
}
