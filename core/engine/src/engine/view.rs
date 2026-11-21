use std::sync::Arc;

use super::keys;
use super::{EngineError, EngineResult, Layered};
use crate::keyspace::read::{self, Layer, Ranked};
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

/// Calls `f` with `key` as the keyspace holds the user's keys, made on the stack when it is short.
pub(super) fn with_user<T>(key: &[u8], f: impl FnOnce(&[u8]) -> T) -> T {
    const SHORT: usize = 128;
    if key.len() < SHORT {
        let mut b = [0u8; SHORT];
        b[0] = keys::USER;
        b[1..=key.len()].copy_from_slice(key);
        f(&b[..=key.len()])
    } else {
        f(&keys::user(key))
    }
}

/// [`View::visit`] through `layers`.
pub(super) fn visit_in<'a>(
    ks: &Keyspace,
    layers: impl Iterator<Item = Layer<'a>> + Clone,
    start: &[u8],
    end: &[u8],
    rev: bool,
    mut f: impl FnMut(&[u8], &[u8]) -> bool,
) -> EngineResult<()> {
    with_user(start, |s| with_user(end, |e| Ok(read::visit(ks, layers, s, e, rev, |k, v| f(&k[1..], v))?)))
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

    /// Calls `f` with the bytes `key` holds, in place; `None` when it holds nothing. `f` must not read the
    /// keyspace.
    pub fn get_in<T>(&self, key: &[u8], f: impl FnOnce(Option<&[u8]>) -> T) -> EngineResult<T> {
        with_user(key, |k| Ok(read::get_in(self.ks, self.layers.iter().copied(), k, f)?))
    }

    /// Calls `f` with each entry of `[start, end)` in key order (from the end when `rev`), key and bytes in place,
    /// until it returns false. `f` must not read the keyspace.
    pub fn visit(&self, start: &[u8], end: &[u8], rev: bool, f: impl FnMut(&[u8], &[u8]) -> bool) -> EngineResult<()> {
        visit_in(self.ks, self.layers.iter().copied(), start, end, rev, f)
    }

    /// About how many entries `[start, end)` holds: exact when nothing above the oldest run hides or repeats
    /// what is below.
    pub fn estimate(&self, start: &[u8], end: Option<&[u8]>) -> EngineResult<f64> {
        let (s, e) = user_range(start, end);
        Ok(read::estimate(self.ks, &self.layers, &s, &e)?)
    }

    /// The entries of `[start, end)` as a cursor that can pass over keys ranking too low.
    pub fn ranked(&self, start: &[u8], end: &[u8]) -> EngineResult<RankedScan<'_>> {
        Ok(RankedScan {
            inner: Ranked::new(self.ks, &self.layers, &keys::user(start), &keys::user(end))?,
        })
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

/// A cursor over a range of the user's keys, in key order, that knows how high ranks can go ahead of it.
pub struct RankedScan<'a> {
    inner: Ranked<'a>,
}

impl RankedScan<'_> {
    /// The next live entry, settled.
    pub fn next_entry(&mut self) -> EngineResult<Option<(Vec<u8>, Val)>> {
        Ok(self.inner.next_entry()?.map(|(mut k, v)| {
            k.remove(0);
            (k, v)
        }))
    }

    /// Goes on from the first key at or after `key`.
    pub fn seek(&mut self, key: &[u8]) -> EngineResult<()> {
        Ok(self.inner.seek(&keys::user(key))?)
    }

    /// The furthest key up to which no entry from here ranks above `max`; `None` when that can't be told.
    pub fn reach(&mut self, max: u32) -> EngineResult<Option<Vec<u8>>> {
        Ok(self.inner.reach(max)?.and_then(|mut k| {
            (k.first() == Some(&keys::USER)).then(|| {
                k.remove(0);
                k
            })
        }))
    }

    /// The largest rank an entry from here up to and including the returned key can have; `None` when that
    /// can't be told.
    pub fn bound(&mut self) -> Option<(Option<u32>, Vec<u8>)> {
        let (r, mut k) = self.inner.bound()?;
        (k.first() == Some(&keys::USER)).then(|| {
            k.remove(0);
            (r, k)
        })
    }
}

/// What deriving one record writes: entries of the derived keyspace, and records it no longer needs. Its entries
/// spill to runs as a commit's do, so a record of any size derives in bounded memory.
#[derive(Default)]
pub struct Out {
    pub(super) lay: Layered,
    pub(super) releases: Vec<(u64, u64)>,
    writes: usize,
    spill: Option<Arc<Keyspace>>,
    /// Why a spill failed: the commit fails with it.
    pub(super) failed: Option<EngineError>,
}

impl Out {
    pub(super) fn spilling(ks: Arc<Keyspace>) -> Out {
        Out {
            spill: Some(ks),
            ..Out::default()
        }
    }

    /// How many entries were written.
    pub fn len(&self) -> usize {
        self.writes
    }

    pub fn is_empty(&self) -> bool {
        self.lay.is_empty() && self.releases.is_empty()
    }

    /// Calls `f` with the bytes `key` holds in `view` with what this has written read above it, in place. `f`
    /// must not read the keyspace.
    pub fn get_in<T>(&self, view: &View, key: &[u8], f: impl FnOnce(Option<&[u8]>) -> T) -> EngineResult<T> {
        let layers = self.lay.layers().chain(view.layers.iter().copied());
        with_user(key, |k| Ok(read::get_in(view.ks, layers, k, f)?))
    }

    /// Calls `f` with each entry of `[start, end)` in `view` with what this has written read above it, as
    /// [`View::visit`] does.
    pub fn visit(
        &self,
        view: &View,
        start: &[u8],
        end: &[u8],
        rev: bool,
        f: impl FnMut(&[u8], &[u8]) -> bool,
    ) -> EngineResult<()> {
        visit_in(view.ks, self.lay.layers().chain(view.layers.iter().copied()), start, end, rev, f)
    }

    /// `view` with what this has written read above it.
    pub fn over<'v>(&'v self, view: &View<'v>) -> View<'v> {
        let mut layers: Vec<Layer<'v>> = self.lay.layers().collect();
        layers.extend(view.layers.iter().map(|l| match l {
            Layer::Own(m) => Layer::Own(m),
            Layer::Shared(m, s) => Layer::Shared(m, *s),
            Layer::Run(r) => Layer::Run(r),
        }));
        View { ks: view.ks, layers }
    }

    fn push(&mut self, key: &[u8], v: Val) {
        with_user(key, |k| self.lay.mem.fold_in(k, v));
        self.wrote();
    }

    fn wrote(&mut self) {
        self.writes += 1;
        if let Some(ks) = &self.spill
            && self.failed.is_none()
            && let Err(e) = self.lay.spill_if_full(ks)
        {
            self.failed = Some(e);
        }
    }

    pub fn put(&mut self, key: &[u8], value: Vec<u8>) {
        self.push(key, Val::Put(value));
    }

    /// Puts `value`, copied once into the buffer.
    pub fn put_slice(&mut self, key: &[u8], value: &[u8]) {
        with_user(key, |k| self.lay.mem.put_slice(k, value));
        self.wrote();
    }

    /// Puts a value of `len` bytes, which `fill` writes where the buffer keeps them.
    pub fn put_with(&mut self, key: &[u8], len: usize, fill: impl FnOnce(&mut [u8])) {
        with_user(key, |k| self.lay.mem.put_with(k, len, fill));
        self.wrote();
    }

    /// Puts a value with a rank: see `Val::Ranked`.
    pub fn put_ranked(&mut self, key: &[u8], rank: u32, value: Vec<u8>) {
        self.push(key, Val::Ranked(rank, value));
    }

    pub fn del(&mut self, key: &[u8]) {
        self.push(key, Val::Del);
    }

    /// Adds to a counter, which reads as `val::counter_value` of its bytes.
    pub fn add(&mut self, key: &[u8], n: i64) {
        self.push(key, Val::Add(n));
    }

    /// Raises a maximum, which reads as `val::max_value` of its bytes.
    pub fn max(&mut self, key: &[u8], n: u64) {
        self.push(key, Val::Max(n));
    }

    /// Sets slots of a map of `u32` to `u32`; a slot set to 0 is removed.
    pub fn map(&mut self, key: &[u8], slots: Vec<(u32, u32)>) {
        self.push(key, Val::Map(slots));
    }

    /// Raises slots of a map of `u32` to `u32`.
    pub fn max_map(&mut self, key: &[u8], slots: Vec<(u32, u32)>) {
        self.push(key, Val::MaxMap(slots));
    }

    /// Adds to slots of a map of `u32` to counts; a count must stay at or above 0.
    pub fn add_map(&mut self, key: &[u8], slots: Vec<(u32, i64)>) {
        self.push(key, Val::AddMap(slots));
    }

    /// Releases the record at `pos`, whose bytes were `len` long: nothing reads it again, and cleaning drops
    /// it. A record is released once.
    pub fn release(&mut self, pos: u64, len: u64) {
        self.releases.push((pos, len));
    }
}
