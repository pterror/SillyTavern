use super::keys;
use super::{EngineError, EngineResult};
use crate::keyspace::read::{self, Layer};
use crate::keyspace::val::Val;
use crate::keyspace::Keyspace;

/// The derived keyspace as one read sees it: what is published, and under a commit what the commit and the
/// commits before it in its group wrote.
pub struct View<'a> {
    pub(super) ks: &'a Keyspace,
    pub(super) layers: Vec<Layer<'a>>,
}

fn user_range(start: &[u8], end: Option<&[u8]>) -> (Vec<u8>, Vec<u8>) {
    (
        keys::user(start),
        end.map_or_else(|| keys::USER_END.to_vec(), keys::user),
    )
}

fn strip(entries: Vec<(Vec<u8>, Val)>) -> Vec<(Vec<u8>, Val)> {
    entries
        .into_iter()
        .map(|(mut k, v)| {
            k.remove(0);
            (k, v)
        })
        .collect()
}

impl View<'_> {
    /// A key's value with every operand folded in; `None` when it holds nothing.
    pub fn get_val(&self, key: &[u8]) -> EngineResult<Option<Val>> {
        self.sys_get(&keys::user(key))
    }

    /// A key's value as bytes, folded and stored as runs store it.
    pub fn get(&self, key: &[u8]) -> EngineResult<Option<Vec<u8>>> {
        let k = keys::user(key);
        Ok(self.sys_get(&k)?.and_then(|v| v.resolved(&k)))
    }

    /// Up to `limit` entries of `[start, end)` in key order; no `end` reads to the last key.
    pub fn scan(
        &self,
        start: &[u8],
        end: Option<&[u8]>,
        limit: usize,
    ) -> EngineResult<Vec<(Vec<u8>, Val)>> {
        let (s, e) = user_range(start, end);
        Ok(strip(self.sys_scan(&s, &e, limit, false)?))
    }

    /// Up to `limit` entries of `[start, end)` from the end.
    pub fn scan_rev(
        &self,
        start: &[u8],
        end: Option<&[u8]>,
        limit: usize,
    ) -> EngineResult<Vec<(Vec<u8>, Val)>> {
        let (s, e) = user_range(start, end);
        Ok(strip(self.sys_scan(&s, &e, limit, true)?))
    }

    /// About how many entries `[start, end)` holds: exact when nothing above the oldest run hides or repeats
    /// what is below.
    pub fn estimate(&self, start: &[u8], end: Option<&[u8]>) -> EngineResult<f64> {
        let (s, e) = user_range(start, end);
        Ok(read::estimate(self.ks, &self.layers, &s, &e)?)
    }

    pub(super) fn sys_get(&self, key: &[u8]) -> EngineResult<Option<Val>> {
        Ok(read::get_val(self.ks, &self.layers, key)?)
    }

    pub(super) fn sys_scan(
        &self,
        start: &[u8],
        end: &[u8],
        limit: usize,
        rev: bool,
    ) -> EngineResult<Vec<(Vec<u8>, Val)>> {
        Ok(read::scan(self.ks, &self.layers, start, end, limit, rev)?)
    }

    pub(super) fn sys_loc(&self, key: &[u8]) -> EngineResult<Option<u64>> {
        match self.sys_get(key)? {
            None => Ok(None),
            Some(v) => keys::loc_of(&v, key)
                .map(Some)
                .ok_or_else(|| EngineError::Corrupt {
                    file: "derived keyspace".into(),
                    why: "a log location doesn't decode".into(),
                }),
        }
    }
}

/// What deriving one record writes: entries of the derived keyspace, and records it no longer needs.
#[derive(Default)]
pub struct Out {
    pub(super) entries: Vec<(Vec<u8>, Val)>,
    pub(super) releases: Vec<(u64, u64)>,
}

impl Out {
    pub fn put(&mut self, key: &[u8], value: Vec<u8>) {
        self.entries.push((keys::user(key), Val::Put(value)));
    }

    pub fn del(&mut self, key: &[u8]) {
        self.entries.push((keys::user(key), Val::Del));
    }

    /// Adds to a counter, which reads as `val::counter_value` of its bytes.
    pub fn add(&mut self, key: &[u8], n: i64) {
        self.entries.push((keys::user(key), Val::Add(n)));
    }

    /// Raises a maximum, which reads as `val::max_value` of its bytes.
    pub fn max(&mut self, key: &[u8], n: u64) {
        self.entries.push((keys::user(key), Val::Max(n)));
    }

    /// Sets slots of a map of `u32` to `u32`; a slot set to 0 is removed.
    pub fn map(&mut self, key: &[u8], slots: Vec<(u32, u32)>) {
        self.entries.push((keys::user(key), Val::Map(slots)));
    }

    /// Raises slots of a map of `u32` to `u32`.
    pub fn max_map(&mut self, key: &[u8], slots: Vec<(u32, u32)>) {
        self.entries.push((keys::user(key), Val::MaxMap(slots)));
    }

    /// Adds to slots of a map of `u32` to counts; a count must stay at or above 0.
    pub fn add_map(&mut self, key: &[u8], slots: Vec<(u32, i64)>) {
        self.entries.push((keys::user(key), Val::AddMap(slots)));
    }

    /// Releases the record at `pos`, whose bytes were `len` long: nothing reads it again, and cleaning drops
    /// it. A record is released once.
    pub fn release(&mut self, pos: u64, len: u64) {
        self.releases.push((pos, len));
    }
}
