//! What the store needs of the engine under it, and the records it writes there.
//!
//! The store's position is the log's: one write is one commit, a record whose parts are the positions it takes in
//! history (see `ops`), or one part and no position for a write that changes no history, written to its
//! [`Log::stage`] as the operation runs there and committed with what it derived there. The engine's deriver,
//! [`Replay::derive`](super::Replay::derive), makes the same entries from a commit's record and the keyspace before
//! it, for a replay, reading its parts as it goes. Neither need fit in memory. History is read back from the log by
//! position ([`Keys::read_record`]).

use std::any::Any;
use std::ops::Deref;

/// What a storage error says.
pub type Fault = String;

/// Where a record is in the log's order: the first position it holds (the next one given, for a record of none),
/// and which of the records starting there it is.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub struct RecordAt {
    pub pos: u64,
    pub nth: u32,
}

/// A value the engine's cache can hold: one owning `heap` bytes of heap besides itself, exactly, so the cache's
/// bound holds in memory.
pub trait Cacheable: Any + Send + Sync {
    fn heap(&self) -> usize;
}

/// The derived keyspace as one read sees it, handing out what it holds in place, the log as it sees it, and the
/// engine's cache. A callback must not read the keyspace while it runs.
pub trait Keys {
    /// A value the cache holds, shared with it.
    type Cached<T: Cacheable>: Deref<Target = T> + Clone;
    /// The value the cache keeps at `key`, when it keeps a `T` there.
    fn cached<T: Cacheable>(&self, key: &[u8]) -> Option<Self::Cached<T>>;
    /// Keeps `value` at `key`, for as long as the cache does.
    fn cache<T: Cacheable>(&self, key: &[u8], value: T) -> Self::Cached<T>;
    /// `value` as one the cache would hand out, not kept.
    fn uncached<T: Cacheable>(&self, value: T) -> Self::Cached<T>;
    /// Calls `f` with the bytes `key` holds; `None` when it holds nothing.
    fn get<T>(&self, key: &[u8], f: impl FnOnce(Option<&[u8]>) -> T) -> Result<T, Fault>;
    /// Calls `f` with each entry of `[start, end)` in key order (from the end when `rev`) until it returns false.
    fn visit(&self, start: &[u8], end: &[u8], rev: bool, f: impl FnMut(&[u8], &[u8]) -> bool) -> Result<(), Fault>;
    /// The record at `pos`, a position this read has reached; `None` once it was released.
    fn read_record(&self, pos: u64) -> Result<Option<Vec<u8>>, Fault>;
    /// The part at `pos`, which history keeps: a change whose entry is still there, never released.
    fn read_part(&self, pos: u64) -> Result<Option<Vec<u8>>, Fault> {
        self.read_record(pos)
    }
    /// The record of no position at `at`, while a commit's [`Staging::hold`] keeps it.
    fn read_held(&self, at: RecordAt) -> Result<Option<Vec<u8>>, Fault>;
    /// Calls `f` with each position's part after `pos` in position order, released ones left out, until it returns
    /// false. `f` may read the keyspace.
    fn visit_records(&self, pos: u64, f: impl FnMut(u64, &[u8]) -> bool) -> Result<(), Fault>;
}

/// The keyspace a commit derives over: what it reads from, under what it has written, and the records it writes.
/// What it holds need not fit in memory.
pub trait Staging: Keys {
    /// Calls `f` with the bytes `key` held before anything was written on this stage.
    fn before<T>(&self, key: &[u8], f: impl FnOnce(Option<&[u8]>) -> T) -> Result<T, Fault>;
    /// Puts a value of `len` bytes, which `fill` writes where the stage keeps them.
    fn put_with(&mut self, key: &[u8], len: usize, fill: impl FnOnce(&mut [u8]));
    fn put(&mut self, key: &[u8], value: &[u8]) {
        self.put_with(key, value.len(), |b| b.copy_from_slice(value));
    }
    fn del(&mut self, key: &[u8]);
    /// Adds `n` to the count at `key`, which reads as [`counter_of`](super::codec::counter_of) decodes it: a fold
    /// the engine makes on read, so no write reads the count first.
    fn add(&mut self, key: &[u8], n: i64);
    /// Releases the record at `pos`, `len` bytes long: history no longer holds anything of it, and nothing reads it
    /// again. `tag` (0 for none) names what it held, for [`Staging::purge_tagged`].
    fn release(&mut self, pos: u64, len: u64, tag: u64);
    /// Releases the record at `pos`, `len` bytes long, whose bytes must leave the log.
    fn purge(&mut self, pos: u64, len: u64, tag: u64);
    /// The bytes of every released record tagged `tag` must leave the log.
    fn purge_tagged(&mut self, tag: u64);
    /// What this commit deletes must leave every run of the keyspace.
    fn forget(&mut self);
    /// Keeps the record of this commit, which takes no position, until [`Staging::release_held`]; else nothing
    /// reads it once the commit ends.
    fn hold(&mut self);
    /// Releases the record of no position at `at`, `len` bytes long, that a commit held.
    fn release_held(&mut self, at: RecordAt, len: u64);
    /// Where this commit's record goes.
    fn at(&self) -> RecordAt;
    /// Appends `bytes` to the current part of this stage's commit. A stage a replay derives on keeps none.
    fn record(&mut self, bytes: &[u8]);
    /// How long the current part is so far.
    fn record_len(&self) -> u64;
    /// Gives the current part the next position: the first part's own the first time, and else it ends and the
    /// next part begins; returns the position.
    fn take_position(&mut self) -> u64;
}

/// The record of one commit, as a replay reads it: each part in turn, read from its first byte to its end.
pub trait Records: std::io::Read {
    /// Moves to the next part of the commit (the first, on the first call), giving its position, or for the one
    /// part of a commit of none, the position after the last; `None` after the last.
    fn next_record(&mut self) -> Result<Option<u64>, Fault>;
}

/// The log of records and the keyspace derived from them through [`Replay::derive`](super::Replay::derive).
pub trait Log {
    type Stage: Staging;
    type View<'v>: Keys
    where
        Self: 'v;
    /// A stage over the keyspace as published now; its first record is at [`Log::next`].
    fn stage(&self) -> Self::Stage;
    /// The position of the first record committed with `stage`.
    fn next(stage: &Self::Stage) -> u64;
    /// Appends the records `stage` holds as one commit, deriving what `stage` holds: they are durable, and what it
    /// derives is published, when this returns `Ok`; nothing is when it returns `Err`. `stage` must hold what
    /// [`Replay::derive`](super::Replay::derive) makes of the records over the stage's keyspace.
    fn commit(&self, stage: Self::Stage) -> Result<(), Fault>;
    /// Reads the keyspace as published now.
    fn read<T>(&self, f: impl FnOnce(&mut Self::View<'_>) -> T) -> T;
    /// The last position durable and published.
    fn last(&self) -> u64;
    /// The cache lets go of what it keeps at `key`.
    fn uncache(&self, key: &[u8]);
}
