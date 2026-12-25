//! Reads and writes of histories in a made-up store: `histories <new directory> <characters>`. Each character is in 60 of
//! 200 messages; one has 2,500, and each of its replies changes a value.

use std::path::Path;
use std::sync::mpsc;
use std::time::Instant;

use st_engine::log::format::{FieldRef, Record, Value, kind_by_name};
use st_engine::store::chat::{KEYED_SESSION, KEYED_USER};
use st_engine::store::derive::View;
use st_engine::store::{Reads, Store, StoreConfig, StoreError, ends, state};

const CHATS: u64 = 60;
const MESSAGES: u64 = 200;
const LONG: u64 = 2_500;
const DOWN: u64 = 2_000;
const SESSIONS: u64 = 64;
const FIRST_HISTORY: u64 = 100_000;

fn history(character: u64, chat: u64) -> u64 {
    FIRST_HISTORY + character * 1000 + chat
}

fn present(v: &View, tree: u64, at: u64) -> Result<usize, StoreError> {
    Ok(state::stated(v, tree, Some(at), &state::Wanted::Prefix(b"present:".to_vec()), false)?.len())
}

fn value(v: &View, tree: u64, at: u64, key: &str) -> Result<usize, StoreError> {
    Ok(state::stated(v, tree, Some(at), &state::Wanted::Keys(vec![FieldRef::Key(key.into())]), false)?.len())
}

fn newest(v: &View, character: u64) -> Result<usize, StoreError> {
    Ok(ends::rows(v, ends::Scope::Character(character), None, 50)?.len())
}

fn rec(kind: &str, values: Vec<Value>) -> Record {
    Record::new(kind_by_name(kind).unwrap(), values).unwrap()
}

fn opt(v: Option<u64>) -> Value {
    v.map_or(Value::Absent, Value::Id)
}

fn append(id: u64, parent: Option<u64>, tree: u64, speaker: u64, len: usize, session: Option<u64>) -> Record {
    let text: String = "a quiet dragon by the river ".chars().cycle().skip(id as usize % 28).take(len).collect();
    let values = vec![
        Value::Id(id),
        opt(parent),
        Value::Id(tree),
        Value::Id(speaker),
        Value::Absent,
        Value::Time(1_700_000_000_000 + id as i64),
        Value::Text(text.into_bytes()),
        Value::UInt(id % 2),
        opt(session),
        Value::Id(1),
        Value::Absent,
    ];
    rec("messageAppend", values)
}

fn state(id: u64, hang: Value, key: &str, value: &str) -> Record {
    let values = vec![
        Value::Id(id),
        hang,
        Value::Time(5),
        Value::UInt(0),
        Value::Absent,
        Value::Absent,
        Value::Field(FieldRef::Key(key.into())),
        Value::Text(value.into()),
        Value::Absent,
        Value::Id(1),
    ];
    rec("stateChange", values)
}

fn create(e: u64, kind: u64) -> Record {
    rec("entityCreate", vec![Value::Id(e), Value::UInt(kind), Value::Text(format!("{e}").into_bytes()), Value::F64(0.0)])
}

struct Load {
    next_message: u64,
    next_change: u64,
    ends: Vec<(u64, u64, u64)>,
    long: u64,
    long_at: u64,
}

fn load(s: &Store, characters: u64) -> Load {
    let mut first = vec![rec("keyMap", vec![Value::Sel(KEYED_USER, 1), Value::Bytes(b"user".to_vec())])];
    for p in 1..=SESSIONS {
        first.push(rec("keyMap", vec![Value::Sel(KEYED_SESSION, p), Value::Bytes(format!("s{p}").into_bytes())]));
    }
    for c in 1..=characters + 2 {
        first.push(create(c, 0));
        for h in 0..CHATS {
            first.push(create(history(c, h), 1));
        }
    }
    s.commit_wait(first).unwrap();
    let mut l = Load { next_message: 1, next_change: 1, ends: Vec::new(), long: history(characters + 1, 0), long_at: 0 };
    let (tx, rx) = mpsc::channel();
    let mut in_flight = 0;
    let mut commit = |recs: Vec<Record>| {
        let tx = tx.clone();
        s.commit(recs, Box::new(move |r| drop(tx.send(r.map(|_| ())))));
        in_flight += 1;
        if in_flight == 8 {
            rx.recv().unwrap().unwrap();
            in_flight -= 1;
        }
    };
    let start = |l: &mut Load, tree: u64, who: &[u64]| -> Vec<Record> {
        who.iter()
            .map(|c| {
                l.next_change += 1;
                state(l.next_change, Value::Sel(0, tree), &format!("present:{c}"), "true")
            })
            .collect()
    };
    for h in 0..CHATS {
        for c in 1..=characters {
            let tree = history(c, h);
            let mut recs = start(&mut l, tree, &[c]);
            let mut parent = None;
            for _ in 0..MESSAGES {
                let id = l.next_message;
                l.next_message += 1;
                recs.push(append(id, parent, tree, c, 100, Some(1 + (c + h) % SESSIONS)));
                parent = Some(id);
            }
            l.ends.push((c, tree, parent.unwrap()));
            commit(recs);
        }
    }
    let (a, b) = (characters + 1, characters + 2);
    let tree = l.long;
    let mut recs = start(&mut l, tree, &[a, b]);
    let mut parent = None;
    for i in 1..=LONG {
        let id = l.next_message;
        l.next_message += 1;
        recs.push(append(id, parent, tree, if i % 2 == 0 { a } else { b }, 300, Some(1)));
        l.next_change += 1;
        recs.push(state(l.next_change, Value::Sel(1, id), "mood", &format!("{i}")));
        parent = Some(id);
        if i == DOWN {
            l.long_at = id;
        }
        if recs.len() >= 200 {
            commit(std::mem::take(&mut recs));
        }
    }
    commit(recs);
    for _ in 0..in_flight {
        rx.recv().unwrap().unwrap();
    }
    l
}

fn read(s: &Store, name: &str, f: impl Fn(&View) -> Result<usize, StoreError>) {
    s.chat_query(&f).unwrap();
    let before = s.keyspace().stats();
    let got = s.chat_query(&f).unwrap();
    let after = s.keyspace().stats();
    let mut times: Vec<f64> = (0..101)
        .map(|_| {
            let t = Instant::now();
            s.chat_query(&f).unwrap();
            t.elapsed().as_secs_f64() * 1e6
        })
        .collect();
    times.sort_by(f64::total_cmp);
    println!(
        "| {name} | {got} | {} | {} | {:.0} | {:.0} |",
        after.lookups - before.lookups,
        after.blocks - before.blocks,
        times[0],
        times[50]
    );
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let dir = Path::new(&args[1]);
    let characters: u64 = args[2].parse().unwrap();
    let s = Store::open(dir, StoreConfig::default()).unwrap();
    s.wait_ready().unwrap();
    let started = Instant::now();
    let mut l = load(&s, characters);
    let ks = s.keyspace().stats();
    println!(
        "{} messages in {:.1} s, {:.1} entries and {:.0} entry bytes per message",
        l.next_message - 1,
        started.elapsed().as_secs_f64(),
        ks.inserted as f64 / l.next_message as f64,
        ks.inserted_bytes as f64 / l.next_message as f64,
    );
    s.close();
    drop(s);
    let s = Store::open(dir, StoreConfig::default()).unwrap();
    s.wait_ready().unwrap();
    println!("| read | found | lookups | blocks | best us | median us |\n|---|---|---|---|---|---|");
    read(&s, "who is present 2,000 messages down", |v| present(v, l.long, l.long_at));
    read(&s, "a value each reply changes, there", |v| value(v, l.long, l.long_at, "mood"));
    read(&s, "a character's newest 50 ends", |v| newest(v, 7));

    println!("| write | entries | entry bytes | lookups | best us | median us |\n|---|---|---|---|---|---|");
    let n = 200;
    for (name, with_state) in [("message", false), ("message, and a value with it", true)] {
        let before = s.keyspace().stats();
        let mut times = Vec::new();
        for i in 0..n {
            let at = i * 7 % l.ends.len();
            let (c, tree, end) = l.ends[at];
            let id = l.next_message;
            l.next_message += 1;
            l.ends[at].2 = id;
            let mut recs = vec![append(id, Some(end), tree, c, 600, Some(1 + i as u64 % SESSIONS))];
            if with_state {
                l.next_change += 1;
                recs.push(state(l.next_change, Value::Sel(1, id), "mood", "1"));
            }
            let t = Instant::now();
            s.commit_wait(recs).unwrap();
            times.push(t.elapsed().as_secs_f64() * 1e6);
        }
        times.sort_by(f64::total_cmp);
        let after = s.keyspace().stats();
        let per = |a: u64, b: u64| (a - b) as f64 / n as f64;
        println!(
            "| {name} | {:.1} | {:.0} | {:.0} | {:.0} | {:.0} |",
            per(after.inserted, before.inserted),
            per(after.inserted_bytes, before.inserted_bytes),
            per(after.lookups, before.lookups),
            times[0],
            times[n / 2]
        );
    }
    s.close();
    drop(s);
    std::fs::remove_dir_all(dir).unwrap();
}
