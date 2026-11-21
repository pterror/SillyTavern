//! What the store needs of the engine under it, and the records it writes there.
//!
//! A write is one record (see `ops`): the operation and what the module functions it ran gave. The engine's
//! deriver, [`derive`](super::derive), makes every entry from it and the keyspace before it.

/// Entries in key order.
pub type Entries = Vec<(Vec<u8>, Vec<u8>)>;

/// The derived keyspace as one read sees it.
pub trait Keys {
    fn get(&self, key: &[u8]) -> std::result::Result<Option<Vec<u8>>, String>;
    /// Up to `limit` entries of `[start, end)` in key order, or from the end when `rev`.
    fn scan(&self, start: &[u8], end: &[u8], limit: usize, rev: bool) -> std::result::Result<Entries, String>;
}

/// The log of records and the keyspace derived from them through [`derive`](super::derive).
pub trait Log {
    /// Appends `records` as one commit: all are durable, and what they derive is published, when it returns `Ok`;
    /// none is when it returns `Err`.
    fn commit(&self, records: Vec<Vec<u8>>) -> std::result::Result<(), String>;
    /// Reads the keyspace as published now.
    fn read<T>(&self, f: impl FnOnce(&dyn Keys) -> T) -> T;
}

/// Where [`derive`](super::derive) writes.
pub trait Derived {
    fn put(&mut self, key: &[u8], value: Vec<u8>);
    fn del(&mut self, key: &[u8]);
    /// Releases the record at `pos`, `len` bytes long: nothing reads it again.
    fn release(&mut self, pos: u64, len: u64);
}
