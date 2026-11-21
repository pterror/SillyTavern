//! What the store needs of the engine under it, and the records it writes there.
//!
//! A write is one record (see `ops`): the operation and what the module functions it ran gave. The store runs the
//! operation on a [`Log::stage`] and commits the record with what it derived there; the engine's deriver,
//! [`derive`](super::derive), makes the same entries from the record and the keyspace before it, for a replay.

/// Entries in key order.
pub type Entries = Vec<(Vec<u8>, Vec<u8>)>;

/// The derived keyspace as one read sees it.
pub trait Keys {
    fn get(&self, key: &[u8]) -> std::result::Result<Option<Vec<u8>>, String>;
    /// Up to `limit` entries of `[start, end)` in key order, or from the end when `rev`.
    fn scan(&self, start: &[u8], end: &[u8], limit: usize, rev: bool) -> std::result::Result<Entries, String>;
}

/// The keyspace a record derives over: what it reads from, under what it has written. What it holds need not fit
/// in memory.
pub trait Staging: Keys {
    fn put(&mut self, key: &[u8], value: Vec<u8>);
    fn del(&mut self, key: &[u8]);
    /// Releases the record at `pos`, `len` bytes long: nothing reads it again.
    fn release(&mut self, pos: u64, len: u64);
}

/// The log of records and the keyspace derived from them through [`derive`](super::derive).
pub trait Log {
    type Stage: Staging;
    /// A stage over the keyspace as published now.
    fn stage(&self) -> Self::Stage;
    /// The position the record committed with `stage` gets.
    fn next(stage: &Self::Stage) -> u64;
    /// Appends `record` as one commit, deriving what `stage` holds: it is durable, and what it derives is
    /// published, when this returns `Ok`; nothing is when it returns `Err`. `stage` must hold what
    /// [`derive`](super::derive) makes of `record` over the stage's keyspace.
    fn commit(&self, record: Vec<u8>, stage: Self::Stage) -> std::result::Result<(), String>;
    /// Reads the keyspace as published now.
    fn read<T>(&self, f: impl FnOnce(&dyn Keys) -> T) -> T;
}
