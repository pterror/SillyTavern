//! Timings of lorebook reads and writes: `cargo test --release --lib lorebook_timings -- --ignored --nocapture`.
use std::time::Instant;

use super::books::{self, BOOK};
use super::chat_query::Js;
use super::overview::{self, Grouping, OverviewLayout};
use super::{matching, places};
use super::*;
use crate::log::format::{FieldRef, Record, Value, kind_by_name};

const ENTRIES_OF_BOOK: u64 = 10_000;
const BOOKS_SHARING: u64 = 10;
const PLACE_IDS: u64 = 1_000_000;

fn rec(kind: &str, values: Vec<Value>) -> Record {
    Record::new(kind_by_name(kind).unwrap(), values).unwrap()
}

fn text(s: &str) -> Value {
    Value::Text(s.as_bytes().to_vec())
}

struct Changes(u64);

impl Changes {
    fn stamps(&mut self) -> [Value; 4] {
        self.0 += 1;
        [Value::Id(self.0), Value::Time(1), Value::Absent, Value::Absent]
    }

    fn set(&mut self, entity: u64, field: FieldRef, json: bool, value: &str) -> Record {
        let mut values = vec![Value::Id(entity), Value::Field(field), text(value), Value::Bit(json)];
        values.extend(self.stamps());
        rec("histSet", values)
    }

    fn place_item(&mut self, entity: u64, list: u64, item: u64, position: u64) -> Record {
        let mut values = vec![Value::Id(entity), Value::UInt(list), Value::UInt(item), Value::UInt(position)];
        values.extend(self.stamps());
        rec("histPlace", values)
    }
}

const WORDS: [&str; 16] = [
    "river", "tower", "lantern", "guard", "winter", "harbor", "scholar", "copper", "forest", "bridge", "market",
    "silver", "old", "north", "quiet", "stone",
];

fn words(n: u64, count: u64) -> String {
    (0..count)
        .map(|i| WORDS[((n.wrapping_mul(2654435761) >> 7) + i * (n % 13 + 1)) as usize % 16])
        .collect::<Vec<_>>()
        .join(" ")
}

fn values_of(changes: &mut Changes, entry: u64, n: u64) -> Vec<Record> {
    let code = FieldRef::Code;
    let mut out = vec![
        changes.set(entry, code(103), false, &format!("Entry {n}")),
        changes.set(entry, code(104), false, &words(n, 200)),
    ];
    for (field, json) in [
        (105, "false"), (106, "false"), (107, "true"), (108, "0"), (109, "true"), (110, "100"), (111, "0"),
        (112, "false"), (114, "false"), (115, "false"), (122, "false"), (123, "100"), (124, "true"), (125, "4"),
        (131, "null"), (132, "null"),
    ] {
        out.push(changes.set(entry, code(field), true, json));
    }
    for item in 0..3 {
        out.push(changes.set(entry, code(1024 + item * 8), false, &format!("{} {n}", WORDS[(n + item) as usize % 16])));
        out.push(changes.place_item(entry, 0, item, item));
    }
    out
}

fn create(entity: u64, kind: u64, key: &str) -> Record {
    rec("entityCreate", vec![Value::Id(entity), Value::UInt(kind), text(key), Value::F64(0.0)])
}

const LAYOUT: OverviewLayout = OverviewLayout { regions_by_nesting_level: &[], card_text_characters: 400 };

fn median(mut run: impl FnMut(u64), times: u64) -> f64 {
    let mut took: Vec<f64> = (0..times)
        .map(|n| {
            let start = Instant::now();
            run(n);
            start.elapsed().as_secs_f64() * 1e3
        })
        .collect();
    took.sort_by(f64::total_cmp);
    took[took.len() / 2]
}

fn placed(changes: &mut Changes, place: u64, book: u64, entry: u64, n: u64) -> [Record; 2] {
    let value = format!(r#"{{"entry":"{entry}","position":{},"displayIndex":{n}}}"#, (n + 1) << 20);
    [changes.set(place, places::place_field(), true, &value), create(place, books::PLACE, &format!("{book}:{n}"))]
}

/// Creates entry `n` with id `entry` in lorebook 1.
fn entry_in(changes: &mut Changes, entry: u64, n: u64) -> Vec<Record> {
    let mut out = values_of(changes, entry, n);
    out.push(create(entry, books::ENTRY, &entry.to_string()));
    out.extend(placed(changes, PLACE_IDS + entry, 1, entry, n));
    out
}

/// Creates `entry` in `BOOKS_SHARING` lorebooks.
fn share(changes: &mut Changes, entry: u64) -> Vec<Record> {
    let mut out = values_of(changes, entry, 7);
    out.push(create(entry, books::ENTRY, &entry.to_string()));
    for b in 0..BOOKS_SHARING {
        out.extend(placed(changes, PLACE_IDS + entry + b, 100 + b, entry, 7));
    }
    out
}

fn matching_read(view: &View, book: u64) -> usize {
    let Js::Obj(page) = matching::matching(view, book, None, usize::MAX).unwrap() else { panic!() };
    let Js::Arr(entries) = &page[0].1 else { panic!() };
    entries.len()
}

#[test]
#[ignore]
fn lorebook_timings() {
    let dir = st_test_run_root::run_root().join(format!("st-lorebook-bench-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir, StoreConfig::default()).unwrap();
    store.wait_ready().unwrap();
    let mut changes = Changes(0);
    let mut first = vec![create(1, BOOK, "Large")];
    first.extend((0..BOOKS_SHARING).map(|b| create(100 + b, BOOK, &format!("Small {b}"))));
    store.commit_wait(first).unwrap();
    let start = Instant::now();
    for chunk in 0..ENTRIES_OF_BOOK / 100 {
        let records = (chunk * 100..chunk * 100 + 100).flat_map(|n| entry_in(&mut changes, 1000 + n, n)).collect();
        store.commit_wait(records).unwrap();
    }
    println!("write {ENTRIES_OF_BOOK} entries: {:.0} ms", start.elapsed().as_secs_f64() * 1e3);
    store.commit_wait(share(&mut changes, 500_000)).unwrap();
    let mut edit = |entry: u64, field: u64, json: bool, value: String| {
        store.commit_wait(vec![changes.set(entry, FieldRef::Code(field), json, &value)]).unwrap();
    };
    for (name, field, json) in [("text", 104, false), ("order", 110, true)] {
        let value = |n: u64| if json { (n + 1000).to_string() } else { words(n + 1, 200) };
        println!("edit {name}, 1 lorebook: {:.2} ms", median(|n| edit(1000 + n, field, json, value(n)), 200));
        println!(
            "edit {name}, {BOOKS_SHARING} lorebooks: {:.2} ms",
            median(|n| edit(500_000, field, json, value(n)), 200)
        );
    }
    store.close();
    let store = Store::open(&dir, StoreConfig::default()).unwrap();
    store.wait_ready().unwrap();
    let grouping = Grouping::World { book: 1, kind: None };
    let page = |at: u64| {
        store.chat_query(|v| overview::read_overview(v, grouping, &LAYOUT, at, at + 50, None)).unwrap();
    };
    println!("first page after opening: {:.2} ms", median(|_| page(0), 1));
    println!("first page again: {:.2} ms", median(|_| page(0), 20));
    let matching = || store.chat_query(|v| Ok(matching_read(v, 1))).unwrap();
    let time = |what: &str, times| {
        println!("{what}: {:.1} ms", median(|_| assert_eq!(matching() as u64, ENTRIES_OF_BOOK), times));
    };
    time("read for matching, first", 1);
    time("read for matching, again", 5);
    store.close();
    let _ = std::fs::remove_dir_all(&dir);
}
