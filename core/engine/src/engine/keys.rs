//! The engine's own entries, beside the user's in one keyspace. Every user key is stored after `USER`; every
//! key of the engine's starts with `SYS` and a byte naming what it is.

use crate::keyspace::val::Val;
use crate::varint::{get_uvarint, put_uvarint};

pub const SYS: u8 = 0;
pub const USER: u8 = 1;

/// A block of a log file holding the first records of its own: `pos` is the first. Its value is a location.
const NATIVE: u8 = b'N';
/// Where a record cleaning moved now is. Its value is a location.
const MOVED: u8 = b'M';
/// A record the user released, by the file it is in.
const RELEASED: u8 = b'D';
/// What a log file holds: slot 0 the bytes of every record written to it, slot 1 of those released.
const ACCOUNT: u8 = b'A';
/// A log file whose released share is enough to clean it.
const QUEUED: u8 = b'Q';
/// A cleaned log file to remove once runs cover the log past the location its value holds.
const GONE: u8 = b'G';
/// The last position given, as a maximum.
const LAST: u8 = b'S';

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

pub fn user(k: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(k.len() + 1);
    out.push(USER);
    out.extend_from_slice(k);
    out
}

/// The end of the user's keys a range without an end of its own reads to.
pub const USER_END: &[u8] = &[USER + 1];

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

pub fn loc_bytes(loc: u64) -> Vec<u8> {
    let mut b = Vec::new();
    put_uvarint(&mut b, loc);
    b
}

pub fn loc_of(v: &Val, k: &[u8]) -> Option<u64> {
    let b = v.clone().resolved(k)?;
    let mut at = 0;
    let loc = get_uvarint(&b, &mut at).ok()?;
    (at == b.len()).then_some(loc)
}
