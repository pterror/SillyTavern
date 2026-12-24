//! Reads and derivations that meet damaged log data: batch reads that give the damage per item, and the marking of
//! what came from a log file that was damaged before its blocks had checksums (`crate::log::DamagedFile`).

use std::cell::Cell;
use std::panic::{AssertUnwindSafe, catch_unwind, resume_unwind};

use super::StoreError;
use super::chat_query::Js;
use crate::log::{Log, LogError};

thread_local! {
    /// The last record this thread read unverified, by position.
    static UNVERIFIED: Cell<Option<u64>> = const { Cell::new(None) };
}

/// Notes that a record was read, for `noted`.
pub(super) fn read(log: &Log, pos: u64) -> Result<(), StoreError> {
    if log.has_unverified() && log.is_unverified(super::file_of(pos))? {
        UNVERIFIED.set(Some(pos));
    }
    Ok(())
}

/// Runs `f`, and gives whether it read a record unverified. Such a record can decode as something else than was
/// stored, even as another kind, which the code reading it takes for impossible; its errors and panics then mean the
/// record is damaged.
fn noted<T>(log: &Log, f: impl FnOnce() -> Result<T, StoreError>) -> (Result<T, StoreError>, bool) {
    let before = UNVERIFIED.take();
    let result = catch_unwind(AssertUnwindSafe(f));
    let read = UNVERIFIED.get();
    UNVERIFIED.set(read.or(before));
    let result = match (result, read) {
        (Ok(Err(StoreError::Entry(_))) | Err(_), Some(pos)) => Err(log.unreadable(pos).into()),
        (Ok(r), _) => r,
        (Err(panic), None) => resume_unwind(panic),
    };
    (result, read.is_some())
}

pub(super) fn guarded<T>(
    log: &Log,
    f: impl FnOnce() -> Result<T, StoreError>,
) -> Result<T, StoreError> {
    noted(log, f).0
}

/// One item of a batch read.
#[derive(Debug, Clone, PartialEq)]
pub enum BatchItem<T> {
    Read(T),
    /// Read from a log file that was damaged before its blocks had checksums, so it may be wrong.
    Unverified(T),
    Damaged { id: u64, file: String, offset: u64 },
}

impl<T> BatchItem<T> {
    /// The item, unless it's damaged.
    pub fn whole(self) -> Result<T, StoreError> {
        match self {
            BatchItem::Read(v) | BatchItem::Unverified(v) => Ok(v),
            BatchItem::Damaged { file, offset, .. } => {
                Err(LogError::Damaged { file, offset }.into())
            }
        }
    }
}

pub(super) fn is_damage(e: &StoreError) -> bool {
    matches!(e, StoreError::Log(LogError::Damaged { .. }))
}

/// What `read` gives, or None if it met damaged records.
pub(super) fn readable<T>(
    log: &Log,
    read: impl FnOnce() -> Result<T, StoreError>,
) -> Result<Option<T>, StoreError> {
    match guarded(log, read) {
        Err(e) if is_damage(&e) => Ok(None),
        r => r.map(Some),
    }
}

impl<T> BatchItem<Option<T>> {
    pub fn existing(self) -> Option<BatchItem<T>> {
        match self {
            BatchItem::Read(v) => v.map(BatchItem::Read),
            BatchItem::Unverified(v) => v.map(BatchItem::Unverified),
            BatchItem::Damaged { id, file, offset } => Some(BatchItem::Damaged { id, file, offset }),
        }
    }
}

/// Reads a batch with `read`, which gives one item per id. When that meets damaged or unverified records, the batch
/// is split until each item it concerns is on its own.
pub(super) fn each<T>(
    log: &Log,
    ids: &[u64],
    read: &dyn Fn(&[u64]) -> Result<Vec<T>, StoreError>,
) -> Result<Vec<BatchItem<T>>, StoreError> {
    let mut out = Vec::with_capacity(ids.len());
    let mut waiting = vec![ids];
    while let Some(ids) = waiting.pop() {
        match noted(log, || read(ids)) {
            (Ok(items), false) => out.extend(items.into_iter().map(BatchItem::Read)),
            (Ok(items), true) if ids.len() <= 1 => {
                out.extend(items.into_iter().map(BatchItem::Unverified));
            }
            (Err(StoreError::Log(LogError::Damaged { file, offset })), _) if ids.len() == 1 => {
                out.push(BatchItem::Damaged {
                    id: ids[0],
                    file,
                    offset,
                });
            }
            (Ok(_) | Err(StoreError::Log(LogError::Damaged { .. })), _) if ids.len() > 1 => {
                let (first, rest) = ids.split_at(ids.len() / 2);
                waiting.extend([rest, first]);
            }
            (Err(e), _) => return Err(e),
            (Ok(_), _) => unreachable!("smaller batches are handled above"),
        }
    }
    Ok(out)
}

/// `each` as a JavaScript list: a damaged item is `{ id, damaged: { file, offset } }`, and an unverified object has
/// `unverified: true`.
pub(super) fn each_js(
    log: &Log,
    ids: &[u64],
    read: &dyn Fn(&[u64]) -> Result<Vec<Js>, StoreError>,
) -> Result<Js, StoreError> {
    let items = each(log, ids, read)?.into_iter().map(|item| match item {
        BatchItem::Unverified(Js::Obj(mut fields)) => {
            fields.push(("unverified", Js::Bool(true)));
            Js::Obj(fields)
        }
        BatchItem::Read(v) | BatchItem::Unverified(v) => v,
        BatchItem::Damaged { id, file, offset } => damaged_js(id, file, offset),
    });
    Ok(Js::Arr(items.collect()))
}

pub fn damaged_js(id: u64, file: String, offset: u64) -> Js {
    Js::Obj(vec![
        ("id", Js::Big(id)),
        (
            "damaged",
            Js::Obj(vec![
                ("file", Js::Text(file.into_bytes())),
                ("offset", Js::Num(offset as f64)),
            ]),
        ),
    ])
}
