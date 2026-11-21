//! What the store needs of the engine under it, and the records it writes there.
//!
//! The store computes every entry a change derives (it holds the [`Run`](crate::Run) that change functions, schema
//! readers and computed keys need) and writes them to the log as one commit of records. [`derive`] turns a record
//! back into those entries, from the record alone, so a replay derives exactly what the commit did.

use super::codec::{R, W, put_u64};
use super::keys;

/// Entries in key order.
pub type Entries = Vec<(Vec<u8>, Vec<u8>)>;

/// The derived keyspace as one read sees it.
pub trait Keys {
    fn get(&self, key: &[u8]) -> std::result::Result<Option<Vec<u8>>, String>;
    /// Up to `limit` entries of `[start, end)` in key order, or from the end when `rev`.
    fn scan(&self, start: &[u8], end: &[u8], limit: usize, rev: bool) -> std::result::Result<Entries, String>;
}

/// The log of records and the keyspace derived from them through [`derive`].
pub trait Log {
    /// Appends `records` as one commit: all are durable, and what they derive is published, when it returns `Ok`;
    /// none is when it returns `Err`.
    fn commit(&self, records: Vec<Vec<u8>>) -> std::result::Result<(), String>;
    /// Reads the keyspace as published now.
    fn read<T>(&self, f: impl FnOnce(&dyn Keys) -> T) -> T;
}

/// Where [`derive`] writes.
pub trait Derived {
    fn put(&mut self, key: &[u8], value: Vec<u8>);
    fn del(&mut self, key: &[u8]);
    /// Releases the record at `pos`, `len` bytes long: nothing reads it again.
    fn release(&mut self, pos: u64, len: u64);
}

const VERSION: u8 = 1;
const PUT: u8 = 1;
const DEL: u8 = 0;

/// One commit's records: its entries, each record at most about `limit` bytes; the first also carries the tags
/// (each derives `tag ++ pos` naming the record that holds it) and the releases.
pub fn records(
    entries: impl IntoIterator<Item = (Vec<u8>, Option<Vec<u8>>)>,
    tags: &[Vec<u8>],
    releases: &[(u64, u64)],
    limit: usize,
) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    let mut body = W::new();
    let mut n = 0u64;
    for (k, v) in entries {
        match v {
            Some(v) => body.byte(PUT).bytes(&k).bytes(&v),
            None => body.byte(DEL).bytes(&k),
        };
        n += 1;
        if body.0.len() >= limit {
            let first = out.is_empty();
            out.push(record(first, tags, releases, n, body.done()));
            n = 0;
        }
    }
    if n > 0 || out.is_empty() {
        let first = out.is_empty();
        out.push(record(first, tags, releases, n, body.done()));
    }
    out
}

fn record(first: bool, tags: &[Vec<u8>], releases: &[(u64, u64)], n: u64, body: Vec<u8>) -> Vec<u8> {
    let mut w = W::new();
    w.byte(VERSION);
    if first {
        w.var(tags.len() as u64);
        for t in tags {
            w.bytes(t);
        }
        w.var(releases.len() as u64);
        for (p, l) in releases {
            w.var(*p).var(*l);
        }
    } else {
        w.var(0).var(0);
    }
    w.var(n);
    w.0.extend_from_slice(&body);
    w.done()
}

/// The entries the record at `pos` derives.
pub fn derive(pos: u64, record: &[u8], out: &mut dyn Derived) -> std::result::Result<(), String> {
    let bad = |e: crate::Error| format!("a store record doesn't decode: {e:?}");
    let mut r = R::new(record);
    if r.byte().map_err(bad)? != VERSION {
        return Err("a store record of another version".into());
    }
    for _ in 0..r.var().map_err(bad)? {
        let mut k = r.bytes().map_err(bad)?.to_vec();
        put_u64(&mut k, pos);
        let mut len = Vec::new();
        put_u64(&mut len, record.len() as u64);
        out.put(&k, len);
    }
    for _ in 0..r.var().map_err(bad)? {
        let (p, l) = (r.var().map_err(bad)?, r.var().map_err(bad)?);
        out.put(&keys::released(p), Vec::new());
        out.release(p, l);
    }
    for _ in 0..r.var().map_err(bad)? {
        match r.byte().map_err(bad)? {
            PUT => {
                let k = r.bytes().map_err(bad)?;
                let v = r.bytes().map_err(bad)?;
                out.put(k, v.to_vec());
            }
            DEL => out.del(r.bytes().map_err(bad)?),
            _ => return Err("a store record's entry".into()),
        }
    }
    if !r.end() {
        return Err("a store record runs on".into());
    }
    Ok(())
}
