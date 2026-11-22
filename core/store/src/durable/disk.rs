//! What the store needs of the engine under it, and the records it writes there.
//!
//! A write is one record (see `ops`): the operation and what the module functions it ran gave, written to its
//! [`Log::stage`] as the operation runs there and committed with what it derived there; the engine's deriver,
//! [`derive`](super::derive), makes the same entries from the record and the keyspace before it, for a replay,
//! reading the record as it goes. Neither need fit in memory.

/// What a storage error says.
pub type Fault = String;

/// The derived keyspace as one read sees it, handing out what it holds in place. A callback must not read the
/// keyspace while it runs.
pub trait Keys {
    /// Calls `f` with the bytes `key` holds; `None` when it holds nothing.
    fn get<T>(&self, key: &[u8], f: impl FnOnce(Option<&[u8]>) -> T) -> Result<T, Fault>;
    /// Calls `f` with each entry of `[start, end)` in key order (from the end when `rev`) until it returns false.
    fn visit(&self, start: &[u8], end: &[u8], rev: bool, f: impl FnMut(&[u8], &[u8]) -> bool) -> Result<(), Fault>;
}

/// The keyspace a record derives over: what it reads from, under what it has written. What it holds need not fit
/// in memory.
pub trait Staging: Keys {
    /// Calls `f` with the bytes `key` held before anything was written on this stage.
    fn before<T>(&self, key: &[u8], f: impl FnOnce(Option<&[u8]>) -> T) -> Result<T, Fault>;
    /// Puts a value of `len` bytes, which `fill` writes where the stage keeps them.
    fn put_with(&mut self, key: &[u8], len: usize, fill: impl FnOnce(&mut [u8]));
    fn put(&mut self, key: &[u8], value: &[u8]) {
        self.put_with(key, value.len(), |b| b.copy_from_slice(value));
    }
    fn del(&mut self, key: &[u8]);
    /// Releases the record at `pos`, `len` bytes long: nothing reads it again.
    fn release(&mut self, pos: u64, len: u64);
    /// Appends `bytes` to the record committed with this stage. A stage a replay derives on keeps none.
    fn record(&mut self, bytes: &[u8]);
    /// How long the record committed with this stage is so far.
    fn record_len(&self) -> u64;
}

/// The log of records and the keyspace derived from them through [`derive`](super::derive).
pub trait Log {
    type Stage: Staging;
    type View<'v>: Keys
    where
        Self: 'v;
    /// A stage over the keyspace as published now.
    fn stage(&self) -> Self::Stage;
    /// The position the record committed with `stage` gets.
    fn next(stage: &Self::Stage) -> u64;
    /// Appends the record `stage` holds as one commit, deriving what `stage` holds: it is durable, and what it
    /// derives is published, when this returns `Ok`; nothing is when it returns `Err`. `stage` must hold what
    /// [`derive`](super::derive) makes of the record over the stage's keyspace.
    fn commit(&self, stage: Self::Stage) -> Result<(), Fault>;
    /// Reads the keyspace as published now.
    fn read<T>(&self, f: impl FnOnce(&mut Self::View<'_>) -> T) -> T;
}
