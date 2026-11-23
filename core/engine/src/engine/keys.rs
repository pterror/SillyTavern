//! The engine's own entries, beside the user's in one keyspace. The user's keys are stored as given and sort
//! before every key starting with `SYS`, which the engine keeps for its own: `SYS`, a byte naming what it is, and
//! its parts.

use crate::keyspace::val::Val;
use crate::varint::{get_uvarint, put_uvarint};

pub const SYS: u8 = crate::keyspace::RESERVED;

/// Where the user's keys end: every key before it is one, and none at or after it.
pub const USER_END: &[u8] = &[SYS];

/// Whether `key` is in the engine's range, where the user may not write.
pub fn is_sys(key: &[u8]) -> bool {
    key >= USER_END
}

/// A record holding positions, by the last of them, so the record holding a position is the first at or after it.
/// Its value is where it is and how many positions it holds.
const RECORD: u8 = b'N';
/// A record of no position while something holds it, by the position of what follows it and which of the records
/// starting there it is. Its value is as a `RECORD`'s.
const HELD: u8 = b'H';
/// A position the user released, by the file its record is in. Its value is the tag it was released with, empty
/// for none.
const RELEASED: u8 = b'D';
/// A released position by the tag it was released with, while its bytes are in the log. Its value is the file.
const TAGGED: u8 = b'T';
/// What a log file holds: slot 0 the bytes of every record's parts written to it, slot 1 of those released.
const ACCOUNT: u8 = b'A';
/// A log file to clean: its released share is enough, or it held a purged part.
const QUEUED: u8 = b'Q';
/// A cleaned log file to remove once runs cover the log past the location its value holds.
const GONE: u8 = b'G';
/// Where the next record goes: the next position given, and how many records of no position start there.
const NEXT: u8 = b'S';
/// The log location the last commit that forgot what it deleted ends at, as a maximum.
const FORGET: u8 = b'P';

pub const TOTAL: u32 = 0;
pub const RELEASED_BYTES: u32 = 1;

fn key(kind: u8, parts: &[u64]) -> Vec<u8> {
    let mut k = vec![SYS, kind];
    for p in parts {
        k.extend_from_slice(&p.to_be_bytes());
    }
    k
}

fn part(k: &[u8], i: usize) -> Option<u64> {
    k.get(2 + 8 * i..10 + 8 * i).map(|b| u64::from_be_bytes(b.try_into().unwrap()))
}

/// The key of the record at `pos` and `nth` holding `count` positions.
pub fn record(pos: u64, nth: u32, count: u64) -> Vec<u8> {
    if count > 0 {
        return key(RECORD, &[pos + count - 1]);
    }
    let mut k = key(HELD, &[pos]);
    k.extend_from_slice(&nth.to_be_bytes());
    k
}

/// The keys of the records holding positions whose last is at or after `pos`.
pub fn records_from(pos: u64) -> (Vec<u8>, Vec<u8>) {
    (key(RECORD, &[pos]), vec![SYS, RECORD + 1])
}

/// The keys of every record's entry, of either kind.
pub fn all_records() -> (Vec<u8>, Vec<u8>) {
    (vec![SYS, HELD], vec![SYS, RECORD + 1])
}

/// The record a key names with the count its value holds: its first position and place.
pub fn record_at(k: &[u8], count: u64) -> Option<(u64, u32)> {
    match (k.len(), k.get(1)) {
        (10, Some(&RECORD)) if count > 0 => Some((part(k, 0)?.checked_sub(count - 1)?, 0)),
        (14, Some(&HELD)) if count == 0 => Some((part(k, 0)?, u32::from_be_bytes(k[10..14].try_into().ok()?))),
        _ => None,
    }
}

/// A record's entry: where it is and how many positions it holds.
pub fn record_value(loc: u64, count: u64) -> Vec<u8> {
    let mut b = Vec::new();
    put_uvarint(&mut b, loc);
    put_uvarint(&mut b, count);
    b
}

pub fn record_of(b: &[u8]) -> Option<(u64, u64)> {
    let mut at = 0;
    let loc = get_uvarint(b, &mut at).ok()?;
    let count = get_uvarint(b, &mut at).ok()?;
    (at == b.len()).then_some((loc, count))
}

pub fn released(file: u64, pos: u64) -> Vec<u8> {
    key(RELEASED, &[file, pos])
}

pub fn released_in(file: u64) -> (Vec<u8>, Vec<u8>) {
    (key(RELEASED, &[file]), key(RELEASED, &[file + 1]))
}

pub fn released_pos(k: &[u8]) -> Option<u64> {
    (k.len() == 18 && k[1] == RELEASED).then(|| part(k, 1)).flatten()
}

pub fn tagged(tag: u64, pos: u64) -> Vec<u8> {
    key(TAGGED, &[tag, pos])
}

pub fn tagged_in(tag: u64) -> (Vec<u8>, Vec<u8>) {
    let end = match tag.checked_add(1) {
        Some(t) => key(TAGGED, &[t]),
        None => vec![SYS, TAGGED + 1],
    };
    (key(TAGGED, &[tag]), end)
}

pub fn account(file: u64) -> Vec<u8> {
    key(ACCOUNT, &[file])
}

pub fn queued(file: u64) -> Vec<u8> {
    key(QUEUED, &[file])
}

pub fn queue() -> (Vec<u8>, Vec<u8>) {
    (vec![SYS, QUEUED], vec![SYS, QUEUED + 1])
}

pub fn gone(file: u64) -> Vec<u8> {
    key(GONE, &[file])
}

pub fn gones() -> (Vec<u8>, Vec<u8>) {
    (vec![SYS, GONE], vec![SYS, GONE + 1])
}

pub fn file_of_key(k: &[u8]) -> Option<u64> {
    part(k, 0)
}

pub fn next() -> Vec<u8> {
    vec![SYS, NEXT]
}

/// The next record's place as its entry holds it.
pub fn next_value(pos: u64, nth: u32) -> Vec<u8> {
    let mut b = Vec::new();
    put_uvarint(&mut b, pos);
    put_uvarint(&mut b, u64::from(nth));
    b
}

pub fn next_of(b: &[u8]) -> Option<(u64, u32)> {
    let mut at = 0;
    let pos = get_uvarint(b, &mut at).ok()?;
    let nth = u32::try_from(get_uvarint(b, &mut at).ok()?).ok()?;
    (at == b.len()).then_some((pos, nth))
}

pub fn forget() -> Vec<u8> {
    vec![SYS, FORGET]
}

/// A number as an entry's value: a location, an offset or a file.
pub fn num_bytes(n: u64) -> Vec<u8> {
    let mut b = Vec::new();
    put_uvarint(&mut b, n);
    b
}

/// The number a value made by [`num_bytes`] holds.
pub fn num(b: &[u8]) -> Option<u64> {
    let mut at = 0;
    let n = get_uvarint(b, &mut at).ok()?;
    (at == b.len()).then_some(n)
}

pub fn num_of(v: &Val, k: &[u8]) -> Option<u64> {
    num(&v.clone().resolved(k)?)
}
