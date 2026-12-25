//! Records tests make entries and places with.
use std::sync::atomic::{AtomicU64, Ordering};

use super::books::{BOOK, ENTRY, PLACE};
use super::places::place_field;
use crate::log::format::{FieldRef, Record, Value, kind_by_name};

const ENTRY_IDS: u64 = 1 << 32;
/// A lorebook holding what `also_kept` puts in it, so that its entries can be taken out of others.
pub const KEEPER: u64 = 1 << 33;
const KEPT_IDS: u64 = 1 << 34;

/// The entry that `placed` puts at `place`.
pub fn entry_of(place: u64) -> u64 {
    ENTRY_IDS + place
}

fn rec(kind: &str, values: Vec<Value>) -> Record {
    Record::new(kind_by_name(kind).unwrap(), values).unwrap()
}

pub fn create(entity: u64, kind: u64, key: &str) -> Record {
    let key = Value::Text(key.as_bytes().to_vec());
    rec("entityCreate", vec![Value::Id(entity), Value::UInt(kind), key, Value::F64(0.0)])
}

/// Change ids from here on don't collide with those that tests number themselves.
pub fn next_change() -> u64 {
    static N: AtomicU64 = AtomicU64::new(1 << 40);
    N.fetch_add(1, Ordering::Relaxed)
}

pub fn hist_set(entity: u64, field: FieldRef, json: bool, value: &str) -> Record {
    rec(
        "histSet",
        vec![
            Value::Id(entity),
            Value::Field(field),
            Value::Text(value.as_bytes().to_vec()),
            Value::Bit(json),
            Value::Id(next_change()),
            Value::Time(0),
            Value::Absent,
            Value::Absent,
        ],
    )
}

pub fn place_value(place: u64, entry: u64, position: u64, index: Option<f64>) -> Record {
    let index = index.map_or(String::new(), |x| format!(r#","displayIndex":{x:e}"#));
    hist_set(place, place_field(), true, &format!(r#"{{"entry":"{entry}","position":{position}{index}}}"#))
}

/// `record`, a `histSet`, as change `change`. A purge forgets everything before the greatest change id, so a test that
/// purges numbers its changes in the order it makes them.
pub fn as_change(change: u64, mut record: Record) -> Record {
    record.values[4] = Value::Id(change);
    record
}

/// `placed`'s value of the place, with another display index.
pub fn index(place: u64, index: Option<f64>) -> Record {
    place_value(place, entry_of(place), place, index)
}

/// The entry `entry_of(place)`, and `place` putting it in a lorebook under `key`, at position `place`.
pub fn placed(place: u64, key: &str, display_index: Option<f64>) -> Vec<Record> {
    let entry = entry_of(place);
    vec![
        create(entry, ENTRY, &entry.to_string()),
        index(place, display_index),
        create(place, PLACE, key),
    ]
}

pub fn new_book(book: u64) -> Record {
    create(book, BOOK, &book.to_string())
}

pub fn keeper() -> Record {
    new_book(KEEPER)
}

/// Puts `place`'s entry in `KEEPER` too.
pub fn also_kept(place: u64) -> Vec<Record> {
    let kept = KEPT_IDS + place;
    vec![place_value(kept, entry_of(place), place, None), create(kept, PLACE, &format!("{KEEPER}:{place}"))]
}
