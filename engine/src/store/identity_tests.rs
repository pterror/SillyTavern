use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use super::chat_query::Js;
use super::identity::{self, BUILD_CURSOR, BY_IDENTITY, ENTRY, Parts, Probe};
use super::kinds::key;
use super::state::{LINK_MARK, PRODUCED, WORLD_INFO};
use super::{Reads, Store, StoreConfig, books, chat};
use crate::log::format::{FieldRef, Record, Value, kind_by_name};

const TREE: u64 = 1;
const LORE: u64 = 10;
const OLD: u64 = 11;

fn temp_dir(name: &str) -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    let dir = st_test_run_root::run_root().join(format!(
        "st-engine-identity-{}-{name}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&dir);
    dir
}

fn rec(kind: &str, values: Vec<Value>) -> Record {
    Record::new(kind_by_name(kind).unwrap(), values).unwrap()
}

fn text(s: &str) -> Value {
    Value::Text(s.as_bytes().to_vec())
}

fn user() -> Record {
    rec("keyMap", vec![Value::Sel(chat::KEYED_USER, 1), Value::Bytes(b"u".to_vec())])
}

/// A message in `TREE`: a character's when `flags` is 0, a user's when it is 1
fn append(m: u64, parent: Option<u64>, mes: &str, flags: u64) -> Record {
    rec(
        "messageAppend",
        vec![
            Value::Id(m),
            parent.map_or(Value::Absent, Value::Id),
            Value::Id(TREE),
            Value::Absent,
            Value::Absent,
            Value::Time(0),
            text(mes),
            Value::UInt(flags),
            Value::Absent,
            Value::Id(1),
            Value::Absent,
        ],
    )
}

fn edit(m: u64, mes: &str) -> Record {
    rec(
        "textValue",
        vec![Value::Sel(1, m), Value::Field(FieldRef::Code(chat::MES)), text(mes), Value::Absent, Value::Absent],
    )
}

fn json(m: u64, code: u64, j: &str) -> Record {
    rec(
        "jsonValue",
        vec![Value::Sel(1, m), Value::Field(FieldRef::Code(code)), text(j), Value::Absent, Value::Absent],
    )
}

fn move_to(m: u64, parent: Option<u64>) -> Record {
    rec(
        "messageParent",
        vec![Value::Id(m), parent.map_or(Value::Absent, Value::Id), Value::Absent, Value::Id(1)],
    )
}

fn delete(m: u64) -> Record {
    rec("messageDelete", vec![Value::Id(m), Value::Absent, Value::Id(1), Value::Time(0)])
}

fn subtree_delete(m: u64) -> Record {
    rec("subtreeDelete", vec![Value::Id(m), Value::Absent, Value::Id(1), Value::Time(0)])
}

fn link_value(book: u64, name: Option<&str>) -> String {
    let mut v = String::from(LINK_MARK as char);
    v.push_str(&book.to_string());
    if let Some(n) = name {
        v.push_str(&format!(" \"{n}\""));
    }
    v
}

fn produce(c: u64, m: u64, k: &[u8], value: &str) -> Record {
    rec(
        "stateChange",
        vec![
            Value::Id(c),
            Value::Sel(1, m),
            Value::Time(0),
            Value::UInt(PRODUCED),
            Value::Absent,
            Value::Absent,
            Value::Field(FieldRef::Key(k.to_vec())),
            text(value),
            Value::Absent,
            Value::Id(1),
        ],
    )
}

fn unset(c: u64) -> Record {
    rec("stateUnset", vec![Value::Id(c), Value::Absent])
}

fn book(e: u64, name: &str, defined: bool) -> Vec<Record> {
    let mut out = vec![rec(
        "entityCreate",
        vec![Value::Id(e), Value::UInt(books::BOOK), text(name), Value::F64(0.0)],
    )];
    if defined {
        out.push(rec(
            "jsonValue",
            vec![Value::Sel(0, e), Value::Field(FieldRef::Code(books::DEFINED)), text(""), Value::Absent, Value::Absent],
        ));
    }
    out
}

fn key_of(s: &Store, probe: Probe) -> Option<Vec<u8>> {
    match s.derived(|v| identity::identities(v, vec![probe])).unwrap() {
        Js::Arr(mut a) => match a.pop() {
            Some(Js::Bytes(b)) => Some(b),
            _ => None,
        },
        _ => unreachable!(),
    }
}

fn stored_key(s: &Store, m: u64) -> Vec<u8> {
    key_of(s, Probe::Message(m)).unwrap()
}

fn same(s: &Store, parent: Option<u64>, identity: &[u8]) -> Vec<u64> {
    s.derived(|v| identity::same(v, TREE, parent, identity)).unwrap()
}

fn index(s: &Store) -> Vec<(Vec<u8>, Vec<u8>)> {
    s.derived(|v| {
        let mut out = Vec::new();
        for space in [BY_IDENTITY, ENTRY] {
            let p = key::of(space);
            out.extend(v.scan(&p, &key::prefix_end(&p), usize::MAX)?);
        }
        Ok(out)
    })
    .unwrap()
}

fn open(dir: &std::path::Path) -> Store {
    Store::open(dir, StoreConfig::default()).unwrap()
}

#[test]
fn same_messages_are_found_by_identity() {
    let dir = temp_dir("same");
    let s = open(&dir);
    s.commit_wait(vec![
        user(),
        append(100, None, "hello", 0),
        append(101, Some(100), "x", 0),
        append(102, Some(100), "y", 0),
        append(103, Some(100), "x", 1),
        append(104, Some(100), "x", 0),
    ])
    .unwrap();
    let x = stored_key(&s, 101);
    assert_ne!(x, stored_key(&s, 102));
    assert_ne!(x, stored_key(&s, 103), "a user's message isn't the character's");
    assert_eq!(same(&s, Some(100), &x), vec![101, 104]);
    assert_eq!(same(&s, None, &x), Vec::<u64>::new());
    assert_eq!(same(&s, None, &stored_key(&s, 100)), vec![100]);
    let given = Parts { flags: 0, speaker: None, text: Some(b"x".to_vec()), values: Vec::new(), produced: Vec::new() };
    assert_eq!(key_of(&s, Probe::Content { parts: given, changes_of: None }), Some(x.clone()));
    let calls = Parts {
        flags: 0,
        speaker: None,
        text: Some(b"x".to_vec()),
        values: vec![(83, b"[{\"id\":1}]".to_vec())],
        produced: Vec::new(),
    };
    assert_ne!(key_of(&s, Probe::Content { parts: calls, changes_of: None }), Some(x));
    drop(s);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn edits_moves_and_deletes_keep_the_index() {
    let dir = temp_dir("writes");
    let s = open(&dir);
    s.commit_wait(vec![
        user(),
        append(100, None, "hello", 0),
        append(200, None, "other", 0),
        append(101, Some(100), "x", 0),
        append(102, Some(100), "y", 0),
    ])
    .unwrap();
    let (x, y) = (stored_key(&s, 101), stored_key(&s, 102));

    s.commit_wait(vec![edit(101, "y")]).unwrap();
    assert_eq!(stored_key(&s, 101), y);
    assert_eq!(same(&s, Some(100), &x), Vec::<u64>::new());
    assert_eq!(same(&s, Some(100), &y), vec![101, 102]);

    s.commit_wait(vec![json(101, 83, "[{\"id\":1}]")]).unwrap();
    let called = stored_key(&s, 101);
    assert_ne!(called, y, "the tool calls are part of it");
    assert_eq!(same(&s, Some(100), &called), vec![101]);

    s.commit_wait(vec![move_to(101, Some(200))]).unwrap();
    assert_eq!(same(&s, Some(100), &called), Vec::<u64>::new());
    assert_eq!(same(&s, Some(200), &called), vec![101]);

    s.commit_wait(vec![delete(102)]).unwrap();
    assert_eq!(same(&s, Some(100), &y), Vec::<u64>::new());

    let root = stored_key(&s, 200);
    s.commit_wait(vec![subtree_delete(200)]).unwrap();
    assert_eq!(same(&s, None, &root), Vec::<u64>::new(), "a subtree being deleted is in no list");
    drop(s);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn world_links_are_their_book_through_forwards() {
    let dir = temp_dir("links");
    let s = open(&dir);
    let mut setup = vec![user()];
    setup.extend(book(LORE, "lore", true));
    setup.extend(book(OLD, "old", false));
    setup.extend([
        append(100, None, "hello", 0),
        append(101, Some(100), "x", 0),
        produce(1, 101, WORLD_INFO, &link_value(LORE, None)),
        append(102, Some(100), "x", 0),
        produce(2, 102, WORLD_INFO, &link_value(LORE, Some("Lore.json"))),
        append(103, Some(100), "x", 0),
        produce(3, 103, WORLD_INFO, &link_value(OLD, Some("old"))),
    ]);
    s.commit_wait(setup).unwrap();
    let lore = stored_key(&s, 101);
    assert_eq!(stored_key(&s, 102), lore, "a link is its book, whatever name it was given");
    assert_ne!(stored_key(&s, 103), lore);
    assert_eq!(same(&s, Some(100), &lore), vec![101, 102]);

    s.commit_wait(vec![rec(
        "entityUpdate",
        vec![Value::Id(LORE), Value::UInt(books::BOOK), text("renamed"), Value::F64(0.0)],
    )])
    .unwrap();
    assert_eq!(stored_key(&s, 101), lore, "a rename keeps the book");
    assert_eq!(same(&s, Some(100), &lore), vec![101, 102]);

    s.commit_wait(vec![
        rec("bookForward", vec![Value::Id(OLD), Value::Id(LORE)]),
        rec("entityDelete", vec![Value::Id(OLD)]),
    ])
    .unwrap();
    assert_eq!(stored_key(&s, 103), lore, "a forwarded book's links reach the book it forwards to");
    assert_eq!(same(&s, Some(100), &lore), vec![101, 102, 103]);
    drop(s);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn deleting_a_book_unsets_its_links_in_the_index() {
    let dir = temp_dir("unset");
    let s = open(&dir);
    let mut setup = vec![user()];
    setup.extend(book(LORE, "lore", true));
    setup.extend([
        append(100, None, "hello", 0),
        append(101, Some(100), "x", 0),
        produce(1, 101, WORLD_INFO, &link_value(LORE, None)),
    ]);
    s.commit_wait(setup).unwrap();
    let linked = stored_key(&s, 101);
    s.commit_wait(vec![unset(1), rec("entityDelete", vec![Value::Id(LORE)])]).unwrap();
    let unlinked = stored_key(&s, 101);
    assert_ne!(unlinked, linked);
    let given = Parts {
        flags: 0,
        speaker: None,
        text: Some(b"x".to_vec()),
        values: Vec::new(),
        produced: vec![(FieldRef::Key(WORLD_INFO.to_vec()), None)],
    };
    assert_eq!(key_of(&s, Probe::Content { parts: given, changes_of: None }), Some(unlinked.clone()));
    assert_eq!(same(&s, Some(100), &linked), Vec::<u64>::new());
    assert_eq!(same(&s, Some(100), &unlinked), vec![101]);
    drop(s);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn an_edit_probe_adds_its_changes_after_the_stored_ones() {
    let dir = temp_dir("edit-probe");
    let s = open(&dir);
    s.commit_wait(vec![
        user(),
        append(100, None, "hello", 0),
        append(101, Some(100), "x", 0),
        produce(1, 101, b"a", "1"),
        append(102, Some(100), "x", 0),
        produce(2, 102, b"a", "1"),
        produce(3, 102, b"b", "2"),
    ])
    .unwrap();
    let edited = Parts {
        flags: 0,
        speaker: None,
        text: Some(b"x".to_vec()),
        values: Vec::new(),
        produced: vec![(FieldRef::Key(b"b".to_vec()), Some(b"2".to_vec()))],
    };
    assert_eq!(key_of(&s, Probe::Content { parts: edited, changes_of: Some(101) }), Some(stored_key(&s, 102)));
    drop(s);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_store_from_before_the_index_builds_it_like_its_commits() {
    let dir = temp_dir("build");
    let s = open(&dir);
    let mut setup = vec![user()];
    setup.extend(book(LORE, "lore", true));
    setup.extend(book(OLD, "old", false));
    setup.extend([
        append(100, None, "hello", 0),
        append(200, None, "gone", 0),
        append(101, Some(100), "x", 0),
        produce(1, 101, WORLD_INFO, &link_value(OLD, None)),
        append(102, Some(100), "y", 1),
        append(103, Some(101), "z", 0),
    ]);
    s.commit_wait(setup).unwrap();
    s.commit_wait(vec![
        rec("bookForward", vec![Value::Id(OLD), Value::Id(LORE)]),
        rec("entityDelete", vec![Value::Id(OLD)]),
        edit(102, "w"),
        move_to(103, Some(100)),
        subtree_delete(200),
    ])
    .unwrap();
    let built = index(&s);
    assert!(!built.is_empty());

    s.derive_now(|v, out| {
        for space in [BY_IDENTITY, ENTRY, BUILD_CURSOR] {
            let p = key::of(space);
            for (k, _) in v.scan(&p, &key::prefix_end(&p), usize::MAX)? {
                out.del(k);
            }
        }
        Ok(())
    })
    .unwrap();
    assert!(index(&s).is_empty());
    let step = |s: &Store| {
        let more = Arc::new(AtomicBool::new(false));
        let found = more.clone();
        s.derive_now(move |v, out| {
            found.store(identity::build_step(v, out, 2)?, Ordering::Relaxed);
            Ok(())
        })
        .unwrap();
        more.load(Ordering::Relaxed)
    };
    assert!(step(&s));
    drop(s);
    let s = open(&dir);
    while step(&s) {}
    assert_eq!(index(&s), built);
    drop(s);

    let s = open(&dir);
    assert_eq!(index(&s), built, "replay derives the index the commits did");
    drop(s);
    fs::remove_dir_all(dir).unwrap();
}
