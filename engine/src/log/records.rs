//! Records kept in memory, decoded, so that reading them again needs neither the file nor its lock. They come from
//! blocks that matched their checksums or from writes that are durable. The record at a position never changes; a
//! removed file's records go with it.

use std::sync::LazyLock;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use super::format::{FieldRef, Record, Value};
use super::{LogResult, Shared, split};
use crate::direct;
use crate::keyspace::cache::{Cache, Cached};

/// Bytes of records kept by the whole process, as `Kept::size` counts them.
pub const RECORD_CACHE_BYTES: usize = 32 << 20;
const LARGEST: usize = 1 << 20;
/// What a kept record takes besides its values: its place in the cache, and the allocator's rounding.
const OVERHEAD: usize = 128;

pub(super) struct Kept {
    record: Record,
    len: u64,
}

fn heap(v: &Value) -> usize {
    match v {
        Value::Text(b) | Value::Bytes(b) | Value::Field(FieldRef::Key(b)) => b.capacity(),
        _ => 0,
    }
}

impl Cached for Kept {
    fn size(&self) -> usize {
        let values = &self.record.values;
        OVERHEAD + values.capacity() * size_of::<Value>() + values.iter().map(heap).sum::<usize>()
    }
}

static RECORDS: LazyLock<Cache<Kept>> = LazyLock::new(|| Cache::new(RECORD_CACHE_BYTES));

static LOGS: AtomicU64 = AtomicU64::new(0);

pub(super) fn next_log() -> u64 {
    LOGS.fetch_add(1, Ordering::Relaxed)
}

/// Bytes of records kept now.
pub fn record_cache_bytes() -> usize {
    RECORDS.bytes()
}

/// So that the next reads go to the files, for tests that changed them.
pub fn forget_all() {
    RECORDS.remove(|_| true);
}

impl Shared {
    pub(super) fn kept(&self, pos: u64) -> LogResult<Option<(Record, u64)>> {
        let Some(k) = RECORDS.get((self.id, pos)) else {
            return Ok(None);
        };
        if direct::on() {
            direct::charge(k.size())?;
        }
        Ok(Some((k.record.clone(), k.len)))
    }

    pub(super) fn keep(&self, pos: u64, record: Record, len: u64) {
        let kept = Kept { record, len };
        if kept.size() <= LARGEST {
            RECORDS.insert((self.id, pos), Arc::new(kept));
        }
    }

    pub(super) fn forget(&self, file: Option<u64>) {
        RECORDS.remove(|(log, pos)| log == self.id && file.is_none_or(|f| split(pos).0 == f));
    }
}
