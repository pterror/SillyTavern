use std::fs;
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;

use super::basis::{self, Based, Basis};
use super::drafts::{self, Owner as DraftOwner};
use super::*;
use crate::log::format::{Value, kind_by_name};

fn temp_dir(name: &str) -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    let dir = st_test_run_root::run_root().join(format!(
        "st-engine-basis-{}-{name}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&dir);
    dir
}

fn rec(kind: &str, values: Vec<Value>) -> Record {
    Record::new(kind_by_name(kind).unwrap(), values).unwrap()
}

const CARD: u64 = 10;
const HISTORY: u64 = 900;
const MESSAGE: u64 = 1;
const FIELD: u64 = 3;

fn open(dir: &std::path::Path) -> Store {
    let s = Store::open_in(dir, StoreConfig::default(), Pool::new(16 << 20, 16 << 20, 4, 1, 2, 2)).unwrap();
    let s = super::bin_tests::with_histories(s, [HISTORY]);
    s.commit_wait(vec![
        rec(
            "keyMap",
            vec![Value::Sel(super::chat::KEYED_USER, 1), Value::Bytes(b"user-1".to_vec())],
        ),
        rec(
            "entityCreate",
            vec![
                Value::Id(CARD),
                Value::UInt(super::library::CHARACTER),
                Value::Text(b"c.png".to_vec()),
                Value::F64(0.0),
            ],
        ),
        rec(
            "messageAppend",
            vec![
                Value::Id(MESSAGE),
                Value::Absent,
                Value::Id(HISTORY),
                Value::Id(CARD),
                Value::Absent,
                Value::Time(1),
                Value::Text(b"m".to_vec()),
                Value::UInt(0),
                Value::Absent,
                Value::Id(1),
                Value::Absent,
            ],
        ),
    ])
    .unwrap();
    s
}

fn text_value(at: Value, s: &str) -> Record {
    rec(
        "textValue",
        vec![at, Value::Field(FieldRef::Code(FIELD)), Value::Text(s.as_bytes().to_vec()), Value::Absent, Value::Absent],
    )
}

fn text_edit(at: Value, before: &str, after: &str) -> Record {
    let (offset, removed, inserted) = splice(before, after);
    rec(
        "textEdit",
        vec![
            at,
            Value::Field(FieldRef::Code(FIELD)),
            Value::UInt(offset),
            Value::UInt(removed),
            Value::Text(inserted.into_bytes()),
            Value::Absent,
            Value::Absent,
        ],
    )
}

fn draft_value(s: &str) -> Record {
    rec(
        "draftValue",
        vec![Value::Sel(1, MESSAGE), Value::Absent, Value::Text(s.as_bytes().to_vec()), Value::Absent, Value::Absent],
    )
}

fn draft_edit(before: &str, after: &str) -> Record {
    let (offset, removed, inserted) = splice(before, after);
    rec(
        "draftEdit",
        vec![
            Value::Sel(1, MESSAGE),
            Value::Absent,
            Value::UInt(offset),
            Value::UInt(removed),
            Value::Text(inserted.into_bytes()),
            Value::Absent,
            Value::Absent,
        ],
    )
}

fn splice(before: &str, after: &str) -> (u64, u64, String) {
    let head = before.bytes().zip(after.bytes()).take_while(|(a, b)| a == b).count();
    let tail = before[head..].bytes().rev().zip(after[head..].bytes().rev()).take_while(|(a, b)| a == b).count();
    let removed = before.len() - head - tail;
    (head as u64, removed as u64, after[head..after.len() - tail].to_string())
}

fn read(s: &Store, of: &Based) -> String {
    let bytes = s
        .derived(|v| match of {
            Based::Entity(e) => kinds::text_value(v, *e, &FieldRef::Code(FIELD)),
            Based::MessageField(m, f) => kinds::text_value_of(v, kinds::Owner::Message(*m), f),
            Based::Draft(o) => drafts::draft(v, *o),
        })
        .unwrap()
        .unwrap();
    String::from_utf8(bytes).unwrap()
}

fn version(s: &Store, of: &Based) -> Option<u64> {
    s.derived(|v| basis::version(v, of)).unwrap()
}

/// Two writers edit from the same read: the first applies; the second gets a conflict and writes nothing, then applies
/// once recomputed from the current value.
fn two_writers_from_one_read(of: Based, set: impl Fn(&str) -> Record, edit: impl Fn(&str, &str) -> Record) {
    let dir = temp_dir("two-writers");
    let s = open(&dir);
    let start = r#"{"a":1,"b":2}"#;
    s.commit_wait(vec![set(start)]).unwrap();
    let read_at = version(&s, &of);
    let seen = read(&s, &of);
    let based = |version| vec![Basis { of: of.clone(), version }];

    let first = r#"{"a":1,"b":2,"c":3}"#;
    s.commit_wait_from(vec![edit(&seen, first)], based(read_at)).unwrap();
    let second = r#"{"b":2}"#;
    assert!(matches!(
        s.commit_wait_from(vec![edit(&seen, second)], based(read_at)),
        Err(StoreError::Conflict(_))
    ));
    assert_eq!(read(&s, &of), first, "a stale edit writes nothing");

    let now = read(&s, &of);
    s.commit_wait_from(vec![edit(&now, r#"{"b":2,"c":3}"#)], based(version(&s, &of))).unwrap();
    assert_eq!(read(&s, &of), r#"{"b":2,"c":3}"#, "the edit computed again keeps the first writer's change");
    assert!(
        matches!(s.commit_wait(vec![edit(&read(&s, &of), "{}")]), Err(StoreError::Rejected(_))),
        "an edit names its basis"
    );
    drop(s);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn an_entity_text_edit_from_a_stale_read_conflicts() {
    two_writers_from_one_read(
        Based::Entity(CARD),
        |t| text_value(Value::Sel(0, CARD), t),
        |b, a| text_edit(Value::Sel(0, CARD), b, a),
    );
}

#[test]
fn a_message_text_edit_from_a_stale_read_conflicts() {
    two_writers_from_one_read(
        Based::MessageField(MESSAGE, FieldRef::Code(FIELD)),
        |t| text_value(Value::Sel(1, MESSAGE), t),
        |b, a| text_edit(Value::Sel(1, MESSAGE), b, a),
    );
}

#[test]
fn a_draft_edit_from_a_stale_read_conflicts() {
    two_writers_from_one_read(Based::Draft(DraftOwner::Message(MESSAGE)), draft_value, draft_edit);
}

#[test]
fn a_set_from_a_stale_read_conflicts_and_one_from_absence_needs_absence() {
    let dir = temp_dir("sets");
    let s = open(&dir);
    let of = Based::MessageField(MESSAGE, FieldRef::Code(FIELD));
    let absent = vec![Basis { of: of.clone(), version: None }];
    s.commit_wait_from(vec![text_value(Value::Sel(1, MESSAGE), "one")], absent.clone()).unwrap();
    assert!(matches!(
        s.commit_wait_from(vec![text_value(Value::Sel(1, MESSAGE), "two")], absent),
        Err(StoreError::Conflict(_))
    ));
    assert_eq!(read(&s, &of), "one");
    drop(s);
    let _ = fs::remove_dir_all(&dir);
}
