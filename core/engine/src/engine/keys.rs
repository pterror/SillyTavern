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

/// The first record of its own a log file holds: `pos` is its position. Its value is the file.
const FILE: u8 = b'F';
/// A block of a log file holding the first records of its own: `pos` is the first. Its value is the block's
/// offset in the file the `FILE` entry at or before `pos` names.
const NATIVE: u8 = b'N';
/// Where a record cleaning moved now is. Its value is a location.
const MOVED: u8 = b'M';
/// A record the user released, by the file it is in. Its value is the tag it was released with, empty for none.
const RELEASED: u8 = b'D';
/// A released record by the tag it was released with, while its bytes are in the log. Its value is the file.
const TAGGED: u8 = b'T';
/// What a log file holds: slot 0 the bytes of every record written to it, slot 1 of those released.
const ACCOUNT: u8 = b'A';
/// A log file to clean: its released share is enough, or it held a purged record.
const QUEUED: u8 = b'Q';
/// A cleaned log file to remove once runs cover the log past the location its value holds.
const GONE: u8 = b'G';
/// The last position given, as a maximum.
const LAST: u8 = b'S';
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

pub fn file(first: u64) -> Vec<u8> {
    key(FILE, &[first])
}

pub fn file_pos(k: &[u8]) -> Option<u64> {
    (k.len() == 10 && k[1] == FILE).then(|| part(k, 0)).flatten()
}

pub fn native(pos: u64) -> Vec<u8> {
    key(NATIVE, &[pos])
}

pub fn native_pos(k: &[u8]) -> Option<u64> {
    (k.len() == 10 && k[1] == NATIVE).then(|| part(k, 0)).flatten()
}

pub fn moved(pos: u64) -> Vec<u8> {
    key(MOVED, &[pos])
}

pub fn moved_pos(k: &[u8]) -> Option<u64> {
    (k.len() == 10 && k[1] == MOVED).then(|| part(k, 0)).flatten()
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

pub fn last() -> Vec<u8> {
    vec![SYS, LAST]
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
