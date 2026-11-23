use std::sync::{Arc, RwLock};

use super::pos::Fresh;
use super::record::StageRecords;
use super::{EngineError, EngineResult, Inner, Layered, keys};
use crate::keyspace::Keyspace;
use crate::keyspace::cache::Cache;
use crate::keyspace::read::{self, Layer, Ranked};
use crate::keyspace::val::Val;

/// The derived keyspace as one read sees it: what is published, and under a commit what the commit and the
/// commits before it in its group wrote.
pub struct View<'a> {
    pub(super) ks: &'a Keyspace,
    pub(super) layers: Vec<Layer<'a>>,
    pub(super) log: Option<Log<'a>>,
}

/// Where a view reads records by position from, beside its layers.
#[derive(Clone, Copy)]
pub(super) struct Log<'a> {
    pub inner: &'a Inner,
    /// The position index of a commit a replay is deriving, read above the view's layers.
    pub idx: Option<&'a RwLock<Layered>>,
    /// The writer's tail file, with what it laid out there and has not written yet.
    pub fresh: Option<Fresh<'a>>,
    /// A stage's own records.
    pub stage: Option<&'a StageRecords>,
}

impl<'a> Log<'a> {
    pub(super) fn of(inner: &'a Inner) -> Log<'a> {
        Log {
            inner,
            idx: None,
            fresh: None,
            stage: None,
        }
    }
}

/// `end`, or the end of the user's keys when it has none or reaches past them.
fn user_end(end: Option<&[u8]>) -> &[u8] {
    match end {
        Some(e) if e < keys::USER_END => e,
        _ => keys::USER_END,
    }
}

/// [`View::visit`] through `layers`.
pub(super) fn visit_in<'a>(
    ks: &Keyspace,
    layers: impl Iterator<Item = Layer<'a>> + Clone,
    start: &[u8],
    end: &[u8],
    rev: bool,
    f: impl FnMut(&[u8], &[u8]) -> bool,
) -> EngineResult<()> {
    let end = user_end(Some(end));
    if start >= end {
        return Ok(());
    }
    Ok(read::visit(ks, layers, start, end, rev, f)?)
}

/// [`View::get_in`] through `layers`.
pub(super) fn get_in<'a, T>(
    ks: &Keyspace,
    layers: impl Iterator<Item = Layer<'a>> + Clone,
    key: &[u8],
    f: impl FnOnce(Option<&[u8]>) -> T,
) -> EngineResult<T> {
    if keys::is_sys(key) {
        return Ok(f(None));
    }
    Ok(read::get_in(ks, layers, key, f)?)
}

impl<'a> View<'a> {
    /// The cache the view reads runs through, which holds the engine user's values too, within the same bytes.
    pub fn cache(&self) -> &'a Cache {
        self.ks.cache()
    }

    /// A key's value with every operand folded in; `None` when it holds nothing.
    pub fn get_val(&self, key: &[u8]) -> EngineResult<Option<Val>> {
        if keys::is_sys(key) {
            return Ok(None);
        }
        self.sys_get(key)
    }

    /// A key's value as bytes, folded and stored as runs store it.
    pub fn get(&self, key: &[u8]) -> EngineResult<Option<Vec<u8>>> {
        Ok(self.get_val(key)?.and_then(|v| v.resolved(key)))
    }

    /// Up to `limit` entries of `[start, end)` in key order; no `end` reads to the last key.
    pub fn scan(&self, start: &[u8], end: Option<&[u8]>, limit: usize) -> EngineResult<Vec<(Vec<u8>, Val)>> {
        let end = user_end(end);
        if start >= end {
            return Ok(Vec::new());
        }
        self.sys_scan(start, end, limit, false)
    }

    /// Up to `limit` entries of `[start, end)` from the end.
    pub fn scan_rev(&self, start: &[u8], end: Option<&[u8]>, limit: usize) -> EngineResult<Vec<(Vec<u8>, Val)>> {
        let end = user_end(end);
        if start >= end {
            return Ok(Vec::new());
        }
        self.sys_scan(start, end, limit, true)
    }

    /// Calls `f` with the bytes `key` holds, in place; `None` when it holds nothing. `f` must not read the
    /// keyspace.
    pub fn get_in<T>(&self, key: &[u8], f: impl FnOnce(Option<&[u8]>) -> T) -> EngineResult<T> {
        get_in(self.ks, self.layers.iter().copied(), key, f)
    }

    /// Calls `f` with each entry of `[start, end)` in key order (from the end when `rev`), key and bytes in place,
    /// until it returns false. `f` must not read the keyspace.
    pub fn visit(&self, start: &[u8], end: &[u8], rev: bool, f: impl FnMut(&[u8], &[u8]) -> bool) -> EngineResult<()> {
        visit_in(self.ks, self.layers.iter().copied(), start, end, rev, f)
    }

    /// About how many entries `[start, end)` holds: exact when nothing above the oldest run hides or repeats
    /// what is below.
    pub fn estimate(&self, start: &[u8], end: Option<&[u8]>) -> EngineResult<f64> {
        let end = user_end(end);
        if start >= end {
            return Ok(0.0);
        }
        Ok(read::estimate(self.ks, &self.layers, start, end)?)
    }

    /// The entries of `[start, end)` as a cursor that can pass over keys ranking too low.
    pub fn ranked(&self, start: &[u8], end: &[u8]) -> EngineResult<RankedScan<'_>> {
        let end = user_end(Some(end));
        let start = if start < end { start } else { end };
        Ok(RankedScan {
            inner: Ranked::new(self.ks, &self.layers, start, end)?,
        })
    }

    /// The part at `pos`, read through this view's index of records; `None` when no record has it or it was
    /// released.
    pub fn record(&self, pos: u64) -> EngineResult<Option<Vec<u8>>> {
        let log = self.log.ok_or(EngineError::Closed)?;
        log.inner.record(self, log, pos, true)
    }

    /// The part at `pos`, which the caller knows holds what was written there and wasn't released: read through
    /// this view's index of records with no look for its release.
    pub fn part(&self, pos: u64) -> EngineResult<Option<Vec<u8>>> {
        let log = self.log.ok_or(EngineError::Closed)?;
        log.inner.record(self, log, pos, false)
    }

    /// The record of no position at `at`, while something holds it.
    pub fn held(&self, at: super::RecordAt) -> EngineResult<Option<Vec<u8>>> {
        let log = self.log.ok_or(EngineError::Closed)?;
        log.inner.held(self, log, at)
    }

    /// Calls `f` with each part after position `after` in position order, read through this view's index of
    /// records, released ones left out, until `f` returns false. `f` may read the keyspace.
    pub fn visit_records(&self, after: u64, f: impl FnMut(u64, &[u8]) -> bool) -> EngineResult<()> {
        let log = self.log.ok_or(EngineError::Closed)?;
        log.inner.visit_records(self, log, after, f)
    }

    pub(super) fn sys_get(&self, key: &[u8]) -> EngineResult<Option<Val>> {
        Ok(read::get_val(self.ks, &self.layers, key)?)
    }

    pub(super) fn sys_scan(&self, start: &[u8], end: &[u8], limit: usize, rev: bool) -> EngineResult<Vec<(Vec<u8>, Val)>> {
        Ok(read::scan(self.ks, &self.layers, start, end, limit, rev)?)
    }

    /// Calls `f` with each entry of `[start, end)` of any keys, as [`View::visit`] does.
    pub(super) fn sys_visit(&self, start: &[u8], end: &[u8], f: impl FnMut(&[u8], &[u8]) -> bool) -> EngineResult<()> {
        Ok(read::visit(self.ks, self.layers.iter().copied(), start, end, false, f)?)
    }

    pub(super) fn sys_num(&self, key: &[u8]) -> EngineResult<Option<u64>> {
        match self.sys_get(key)? {
            None => Ok(None),
            Some(v) => keys::num_of(&v, key).map(Some).ok_or_else(super::corrupt_index),
        }
    }

    /// This view with `top` read above its layers.
    pub(super) fn under<'b>(&'b self, top: impl Iterator<Item = Layer<'b>>) -> View<'b> {
        let mut layers: Vec<Layer<'b>> = top.collect();
        layers.extend(self.layers.iter().copied());
        View {
            ks: self.ks,
            layers,
            log: self.log,
        }
    }
}

/// `k`, or where the user's keys end when it is past them.
fn clamp_user(k: Vec<u8>) -> Vec<u8> {
    if keys::is_sys(&k) { keys::USER_END.to_vec() } else { k }
}

/// A cursor over a range of the user's keys, in key order, that knows how high ranks can go ahead of it.
pub struct RankedScan<'a> {
    inner: Ranked<'a>,
}

impl RankedScan<'_> {
    /// The next live entry, settled.
    pub fn next_entry(&mut self) -> EngineResult<Option<(Vec<u8>, Val)>> {
        Ok(self.inner.next_entry()?)
    }

    /// Goes on from the first key at or after `key`.
    pub fn seek(&mut self, key: &[u8]) -> EngineResult<()> {
        Ok(self.inner.seek(key)?)
    }

    /// The furthest key up to which no entry from here ranks above `max`; `None` when that can't be told.
    pub fn reach(&mut self, max: u32) -> EngineResult<Option<Vec<u8>>> {
        Ok(self.inner.reach(max)?.map(clamp_user))
    }

    /// The largest rank an entry from here up to and including the returned key can have; `None` when that
    /// can't be told.
    pub fn bound(&mut self) -> Option<(Option<u32>, Vec<u8>)> {
        self.inner.bound().map(|(r, k)| (r, clamp_user(k)))
    }
}

/// A position deriving releases: its position, its part's length, the tag it is released with (0 for none), and
/// whether its bytes must leave the log.
#[derive(Clone, Copy)]
pub(super) struct Release {
    pub pos: u64,
    pub len: u64,
    pub tag: u64,
    pub purge: bool,
}

/// The first byte of an `Out`'s pending keys of a release, by position, of a held record's release, by its place,
/// and of a purged tag, by tag.
pub(super) const PENDING_RELEASE: u8 = b'R';
pub(super) const PENDING_HELD: u8 = b'H';
pub(super) const PENDING_TAG: u8 = b'T';

/// The record and length a pending release of a held record holds.
pub(super) fn decode_held(k: &[u8], v: &[u8]) -> Option<(super::RecordAt, u64)> {
    let pos = u64::from_be_bytes(k.get(1..9)?.try_into().ok()?);
    let nth = u32::from_be_bytes(k.get(9..13)?.try_into().ok()?);
    let mut at = 0;
    let len = crate::varint::get_uvarint(v, &mut at).ok()?;
    Some((super::RecordAt { pos, nth }, len))
}

fn pending_key(kind: u8, n: u64) -> Vec<u8> {
    let mut k = vec![kind];
    k.extend_from_slice(&n.to_be_bytes());
    k
}

impl Release {
    /// The release a pending entry of an `Out` holds.
    pub(super) fn decode(k: &[u8], v: &[u8]) -> Option<Release> {
        let pos = u64::from_be_bytes(k.get(1..9)?.try_into().ok()?);
        let mut at = 0;
        let len = crate::varint::get_uvarint(v, &mut at).ok()?;
        let tag = crate::varint::get_uvarint(v, &mut at).ok()?;
        let purge = *v.get(at)? == 1;
        Some(Release { pos, len, tag, purge })
    }
}

/// What deriving one commit writes: entries of the derived keyspace, and records it no longer needs. Its entries
/// spill to runs as a commit's do, so a commit of any size derives in bounded memory.
#[derive(Default)]
pub struct Out {
    pub(super) lay: Layered,
    /// The releases and purged tags asked for, which the commit takes in once deriving is done; a buffer that
    /// spills as `lay` does, so a commit may release any number of records.
    pub(super) pending: Layered,
    pub(super) forget: bool,
    /// Whether the commit's record, of no position, is held.
    pub(super) held: bool,
    /// Why the commit is refused, when it wrote where the user may not.
    pub(super) refused: Option<String>,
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
        self.lay.is_empty() && self.pending.is_empty() && !self.forget
    }

    /// Calls `f` with the bytes `key` holds in `view` with what this has written read above it, in place. `f`
    /// must not read the keyspace.
    pub fn get_in<T>(&self, view: &View, key: &[u8], f: impl FnOnce(Option<&[u8]>) -> T) -> EngineResult<T> {
        get_in(view.ks, self.lay.layers().chain(view.layers.iter().copied()), key, f)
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
        layers.extend(view.layers.iter().copied());
        View {
            ks: view.ks,
            layers,
            log: view.log,
        }
    }

    /// Whether `key` is the user's to write; a commit writing a key of the engine's is refused.
    fn user(&mut self, key: &[u8]) -> bool {
        if !keys::is_sys(key) {
            return true;
        }
        self.refused.get_or_insert_with(|| {
            format!("the key {key:02x?} is in the range the engine keeps for itself, from {:02x?}", keys::USER_END)
        });
        false
    }

    fn push(&mut self, key: &[u8], v: Val) {
        if self.user(key) {
            self.lay.mem.fold_in(key, v);
            self.wrote();
        }
    }

    fn wrote(&mut self) {
        self.writes += 1;
        self.spill_if_full();
    }

    fn spill_if_full(&mut self) {
        if let Some(ks) = &self.spill
            && self.failed.is_none()
            && let Err(e) = self.lay.spill_if_full(ks)
        {
            self.failed = Some(e);
        }
    }

    fn pend(&mut self, key: Vec<u8>, value: Vec<u8>) {
        self.pending.put(key, Val::Put(value));
        if let Some(ks) = &self.spill
            && self.failed.is_none()
            && let Err(e) = self.pending.spill_if_full(ks)
        {
            self.failed = Some(e);
        }
    }

    fn pend_release(&mut self, pos: u64, len: u64, tag: u64, purge: bool) {
        let mut v = Vec::new();
        crate::varint::put_uvarint(&mut v, len);
        crate::varint::put_uvarint(&mut v, tag);
        v.push(u8::from(purge));
        self.pend(pending_key(PENDING_RELEASE, pos), v);
    }

    pub fn put(&mut self, key: &[u8], value: Vec<u8>) {
        self.push(key, Val::Put(value));
    }

    /// Puts `value`, copied once into the buffer.
    pub fn put_slice(&mut self, key: &[u8], value: &[u8]) {
        if self.user(key) {
            self.lay.mem.put_slice(key, value);
            self.wrote();
        }
    }

    /// Puts a value of `len` bytes, which `fill` writes where the buffer keeps them.
    pub fn put_with(&mut self, key: &[u8], len: usize, fill: impl FnOnce(&mut [u8])) {
        if self.user(key) {
            self.lay.mem.put_with(key, len, fill);
            self.wrote();
        }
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

    /// Releases the part at `pos`, whose bytes were `len` long: nothing reads it again, and cleaning drops it,
    /// with its record once none of the record's parts is left. A position is released once; released again in
    /// the same commit, the last release stands. `tag` is the caller's (0 for none): [`Out::purge_tagged`] finds
    /// the released parts of a tag while their bytes are in the log.
    pub fn release(&mut self, pos: u64, len: u64, tag: u64) {
        self.pend_release(pos, len, tag, false);
    }

    /// Releases the part at `pos` as [`Out::release`] does, and its bytes leave the log: its file is cleaned once
    /// runs cover all of it, whatever share of it is released; when it is the file being written, that file is
    /// ended after this commit's group.
    pub fn purge(&mut self, pos: u64, len: u64, tag: u64) {
        self.pend_release(pos, len, tag, true);
    }

    /// Keeps this commit's record, of no position, which is released as the commit ends unless something holds
    /// it: [`View::held`] reads it until [`Out::release_held`].
    pub fn hold(&mut self) {
        self.held = true;
    }

    /// Releases the record of no position at `at`, `len` bytes long, which a commit held.
    pub fn release_held(&mut self, at: super::RecordAt, len: u64) {
        let mut k = vec![PENDING_HELD];
        k.extend_from_slice(&at.pos.to_be_bytes());
        k.extend_from_slice(&at.nth.to_be_bytes());
        let mut v = Vec::new();
        crate::varint::put_uvarint(&mut v, len);
        self.pend(k, v);
    }

    /// The bytes of every part released with `tag` and still in the log leave it, as a purge's do.
    pub fn purge_tagged(&mut self, tag: u64) {
        self.pend(pending_key(PENDING_TAG, tag), Vec::new());
    }

    /// What this commit deletes, hides or releases leaves every run as well as the log: once it is published,
    /// the keyspace merges every run holding entries older than the commit into its bottom run.
    pub fn forget(&mut self) {
        self.forget = true;
    }
}
