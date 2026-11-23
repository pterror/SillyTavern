//! Reads of records by position, through a view's index of records, and of their bytes a block at a time through
//! the cache.
//!
//! The record holding a position is the last whose key ([`keys::record`]) is at or before it: its entry names where
//! its head is and how many positions it holds.

use std::fs::File;
use std::io;
use std::sync::Arc;

use super::record::{self, Payload};
use super::view::{Log, View};
use super::{EngineError, EngineResult, Inner, Reader, RecordAt, corrupt_index, keys};
use crate::keyspace::cache::{LOG, Shared};
use crate::log::{self, FileScan, Found, Item, LogConfig, Overlay, ReadAt, ScanState, split};
use crate::seal::{Nonce, Seal};

/// The writer's tail as a read sees it: its file, and what is laid out there and not written yet.
#[derive(Clone, Copy)]
pub(super) struct Fresh<'a> {
    pub file: u64,
    pub handle: &'a File,
    pub nonce: Nonce,
    pub runs: &'a [(u64, Vec<u8>)],
}

/// The items starting in one block of a log file, each checked.
pub struct LogBlock {
    items: Vec<(u64, Item)>,
}

impl LogBlock {
    /// The bytes of heap it owns.
    pub fn heap(&self) -> usize {
        self.items.capacity() * size_of::<(u64, Item)>()
            + self
                .items
                .iter()
                .map(|(_, i)| match i {
                    Item::Head { payload, .. } | Item::Piece { payload, .. } => payload.capacity(),
                    _ => 0,
                })
                .sum::<usize>()
    }

    /// Which item is the piece of the record at `pos` starting at `at`.
    fn piece(&self, at: u64, pos: u64) -> Option<usize> {
        self.items.iter().position(|(o, i)| {
            *o == at && matches!(i, Item::Head { pos: p, .. } | Item::Piece { pos: p, .. } if *p == pos)
        })
    }

    /// The payload of item `i`, a piece, and whether it is its record's last.
    fn payload(&self, i: usize) -> (&[u8], bool) {
        match &self.items[i].1 {
            Item::Head { payload, last, .. } | Item::Piece { payload, last, .. } => (payload, *last),
            _ => unreachable!("a piece's item"),
        }
    }
}

/// The items starting in the block at `block` of a file whose bytes `src` reads, `len` long.
pub(super) fn block_items(
    cfg: &LogConfig,
    seal: &Seal,
    src: &dyn ReadAt,
    len: u64,
    nonce: Nonce,
    block: u64,
    corrupt: impl Fn(String) -> EngineError,
) -> EngineResult<LogBlock> {
    let mut scan = FileScan::new(cfg, seal, nonce, src, len, ScanState::at(&nonce, block)).by_block();
    let mut items = Vec::new();
    let end = block + cfg.block_size;
    while scan.state().offset() < end {
        match scan.step()? {
            Ok(Some((at, Found::Item(i)))) => items.push((at, i)),
            Ok(Some(_)) => {}
            Ok(None) => break,
            Err(e) => return Err(corrupt(format!("{e:?}"))),
        }
    }
    items.shrink_to_fit();
    Ok(LogBlock { items })
}

/// A record as the index names it: where it starts in the position order, where its head is, and how many
/// positions it holds.
#[derive(Clone, Copy, Debug)]
pub(super) struct Rec {
    pub at: RecordAt,
    pub loc: u64,
    pub count: u64,
}

impl Rec {
    pub fn file(&self) -> u64 {
        split(self.loc).0
    }
}

/// The record a key and value of the index name.
pub(super) fn rec_of(k: &[u8], v: &[u8]) -> EngineResult<Rec> {
    let (pos, nth) = keys::record_at(k).ok_or_else(corrupt_index)?;
    let (loc, count) = keys::record_of(v).ok_or_else(corrupt_index)?;
    Ok(Rec {
        at: RecordAt { pos, nth },
        loc,
        count,
    })
}

/// The record holding position `pos`, by `v`'s index.
pub(super) fn record_holding(v: &View, pos: u64) -> EngineResult<Option<Rec>> {
    if pos == 0 {
        return Ok(None);
    }
    let (lo, mut hi) = (keys::record(0, 0), keys::record(pos, u32::MAX));
    hi.push(0);
    let found = v.sys_scan(&lo, &hi, 1, true)?.pop();
    let Some((k, val)) = found else { return Ok(None) };
    let b = val.resolved(&k).ok_or_else(corrupt_index)?;
    let r = rec_of(&k, &b)?;
    Ok((r.at.pos + r.count > pos).then_some(r))
}

/// The record at `at`, by `v`'s index, while it has an entry.
pub(super) fn record_at(v: &View, at: RecordAt) -> EngineResult<Option<Rec>> {
    let k = keys::record(at.pos, at.nth);
    match v.sys_get(&k)?.and_then(|val| val.resolved(&k)) {
        Some(b) => Ok(Some(rec_of(&k, &b)?)),
        None => Ok(None),
    }
}

/// The index as published names a removed file.
fn gone(rec: Rec) -> EngineError {
    EngineError::Corrupt {
        file: log::file_name(rec.file()),
        why: format!("the record at position {} is in a file that was removed", rec.at.pos),
    }
}

/// The view `log` reads its index through: `view` with a replayed commit's index above it.
fn with_index<T>(view: &View, log: Log, f: impl FnOnce(&View) -> T) -> T {
    match log.idx {
        Some(idx) => {
            let g = idx.read().unwrap();
            f(&view.under(g.layers()))
        }
        None => f(view),
    }
}

/// The log files one read reads, the last kept open while the read goes on.
pub(super) struct Files<'a> {
    inner: &'a Inner,
    fresh: Option<Fresh<'a>>,
    last: Option<(u64, Reader)>,
    /// Whether a block was asked of a file that is gone.
    pub gone: bool,
}

impl<'a> Files<'a> {
    pub fn new(inner: &'a Inner, fresh: Option<Fresh<'a>>) -> Files<'a> {
        Files {
            inner,
            fresh,
            last: None,
            gone: false,
        }
    }

    /// The items starting in a block of `file`; `None` when the file is gone. A block the writer will append no
    /// more to goes through the cache.
    fn block(&mut self, file: u64, block: u64) -> EngineResult<Option<Shared<LogBlock>>> {
        let i = self.inner;
        let corrupt = |why: String| EngineError::Corrupt {
            file: i.log_dir.join(log::file_name(file)).display().to_string(),
            why,
        };
        if let Some(f) = self.fresh.filter(|f| f.file == file) {
            let src = Overlay {
                file: f.handle,
                runs: f.runs,
            };
            let len = src.file_len()?;
            return block_items(&i.cfg.log, &i.seal, &src, len, f.nonce, block, corrupt).map(|b| Some(Shared::new(b)));
        }
        let key = (LOG | i.uid << 24 | file, block);
        if let Some(b) = i.ks.cache().get_at::<LogBlock>(key) {
            return Ok(Some(b));
        }
        if self.last.as_ref().is_none_or(|(f, _)| *f != file) {
            match i.reader(file)? {
                Some(r) => self.last = Some((file, r)),
                None => {
                    self.gone = true;
                    return Ok(None);
                }
            }
        }
        let r = &self.last.as_ref().unwrap().1;
        let (handle, nonce) = &**r;
        let len = handle.metadata()?.len();
        let b = Shared::new(block_items(&i.cfg.log, &i.seal, handle, len, *nonce, block, corrupt)?);
        let (end_file, end) = split(i.durable.lock().unwrap().loc);
        if file < end_file || file == end_file && block + i.cfg.log.block_size <= end {
            let heap = b.heap();
            i.ks.cache().insert_at(key, b.clone(), heap);
        }
        Ok(Some(b))
    }
}

/// The bytes of one record's payload, read a block at a time.
pub(super) struct RecordBytes<'f, 'a> {
    files: &'f mut Files<'a>,
    rec: Rec,
    /// The block holding its head, and which item the head is, once read.
    head: Option<(Shared<LogBlock>, usize)>,
}

impl<'f, 'a> RecordBytes<'f, 'a> {
    pub fn new(files: &'f mut Files<'a>, rec: Rec) -> RecordBytes<'f, 'a> {
        RecordBytes { files, rec, head: None }
    }

    fn missing(&self) -> EngineError {
        EngineError::Corrupt {
            file: log::file_name(self.rec.file()),
            why: format!("the record at position {} isn't where its entry says", self.rec.at.pos),
        }
    }

    /// The record's piece holding byte `x` of its payload: its block, which item it is, and how far into it `x`
    /// is; `None` when its file is gone.
    fn piece_at(&mut self, x: u64) -> EngineResult<Option<(Shared<LogBlock>, usize, usize)>> {
        let i = self.files.inner;
        let (file, head_at) = split(self.rec.loc);
        let bs = i.cfg.log.block_size;
        if self.head.is_none() {
            let Some(b) = self.files.block(file, log::block_start(bs, head_at))? else {
                return Ok(None);
            };
            let n = b.piece(head_at, self.rec.at.pos).ok_or_else(|| self.missing())?;
            self.head = Some((b, n));
        }
        let (hb, hn) = self.head.as_ref().unwrap();
        let (head, head_last) = hb.payload(*hn);
        if x < head.len() as u64 || head_last {
            return Ok(Some((hb.clone(), *hn, (x as usize).min(head.len()))));
        }
        let (block, within) = log::locate(&i.cfg.log, &i.seal, self.rec.at.pos, head_at, head.len(), x);
        let Some(b) = self.files.block(file, block)? else {
            return Ok(None);
        };
        let n = b.piece(block, self.rec.at.pos).ok_or_else(|| self.missing())?;
        if within as usize > b.payload(n).0.len() {
            return Err(self.missing());
        }
        Ok(Some((b, n, within as usize)))
    }

    /// Up to `n` bytes of the payload from `x`, fewer where it ends; `None` when its file is gone.
    fn read_some(&mut self, mut x: u64, n: usize) -> EngineResult<Option<Vec<u8>>> {
        let mut out = Vec::new();
        while out.len() < n {
            let Some((b, item, within)) = self.piece_at(x)? else {
                return Ok(None);
            };
            let (p, last) = b.payload(item);
            let take = (p.len() - within).min(n - out.len());
            out.extend_from_slice(&p[within..within + take]);
            x += take as u64;
            if last && within + take == p.len() {
                break;
            }
        }
        Ok(Some(out))
    }

    /// Part `i`; `None` when its file is gone, `Some(None)` when it holds nothing: a part of no bytes is one
    /// released or never written.
    pub fn part(&mut self, i: u64) -> EngineResult<Option<Option<Vec<u8>>>> {
        if self.rec.count <= 1 {
            let all = self.read_some(0, usize::MAX)?;
            return Ok(all.map(|b| (!b.is_empty()).then_some(b)));
        }
        let count = self.rec.count;
        let range = record::part_range(self, count, i);
        if self.files.gone {
            return Ok(None);
        }
        let Some((x, len)) = range? else {
            return Ok(Some(None));
        };
        if len == 0 {
            return Ok(Some(None));
        }
        Ok(self.read_some(x, len as usize)?.map(Some))
    }
}

impl Payload for RecordBytes<'_, '_> {
    fn read(&mut self, x: u64, n: usize) -> EngineResult<Vec<u8>> {
        Ok(self.read_some(x, n)?.unwrap_or_default())
    }
}

impl Inner {
    /// An open log file and its nonce; `None` when it is gone.
    pub(super) fn reader(&self, file: u64) -> EngineResult<Option<Reader>> {
        if let Some((f, r)) = &*self.tail_reader.lock().unwrap()
            && *f == file
        {
            return Ok(Some(r.clone()));
        }
        let path = self.log_dir.join(log::file_name(file));
        let handle = match File::open(&path) {
            Ok(h) => h,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        let nonce = log::read_nonce(&self.seal, &handle).map_err(|why| EngineError::Corrupt {
            file: path.display().to_string(),
            why,
        })?;
        Ok(Some(Arc::new((handle, nonce))))
    }

    /// The part at position `pos` of the record `rec`, unless it was released; `None` when its file is gone.
    fn read_part(&self, files: &mut Files, v: &View, rec: Rec, pos: u64) -> EngineResult<Option<Option<Vec<u8>>>> {
        if v.sys_get(&keys::released(rec.file(), pos))?.is_some() {
            return Ok(Some(None));
        }
        files.gone = false;
        RecordBytes::new(files, rec).part(pos - rec.at.pos)
    }

    pub(super) fn record(&self, view: &View, log: Log, pos: u64) -> EngineResult<Option<Vec<u8>>> {
        if pos == 0 {
            return Ok(None);
        }
        if let Some(st) = log.stage
            && pos >= st.at.pos
        {
            return st.read(self, pos);
        }
        let mut files = Files::new(self, log.fresh);
        let found = with_index(view, log, |v| -> EngineResult<_> {
            let Some(rec) = record_holding(v, pos)? else { return Ok(Some(None)) };
            self.read_part(&mut files, v, rec, pos)
        })?;
        if let Some(r) = found {
            return Ok(r);
        }
        // The file the view's index names was cleaned and removed since: the record is where the index as
        // published now says, at the same position with the same bytes, since a file is removed only once what
        // moved out of it is published.
        let snap = self.ks.snapshot();
        let v = View {
            ks: &self.ks,
            layers: snap.layers(),
            log: None,
        };
        let Some(rec) = record_holding(&v, pos)? else { return Ok(None) };
        self.read_part(&mut files, &v, rec, pos)?.ok_or_else(|| gone(rec))
    }

    /// The bytes of the record of no position at `at`, while something holds it.
    pub(super) fn held(&self, view: &View, log: Log, at: RecordAt) -> EngineResult<Option<Vec<u8>>> {
        let mut files = Files::new(self, log.fresh);
        let found = with_index(view, log, |v| -> EngineResult<_> {
            let Some(rec) = record_at(v, at)?.filter(|r| r.count == 0) else { return Ok(Some(None)) };
            files.gone = false;
            RecordBytes::new(&mut files, rec).part(0)
        })?;
        if let Some(r) = found {
            return Ok(r);
        }
        let snap = self.ks.snapshot();
        let v = View {
            ks: &self.ks,
            layers: snap.layers(),
            log: None,
        };
        let Some(rec) = record_at(&v, at)?.filter(|r| r.count == 0) else { return Ok(None) };
        files.gone = false;
        RecordBytes::new(&mut files, rec).part(0)?.ok_or_else(|| gone(rec))
    }

    pub(super) fn visit_records(
        &self,
        view: &View,
        log: Log,
        after: u64,
        mut f: impl FnMut(u64, &[u8]) -> bool,
    ) -> EngineResult<()> {
        let mut files = Files::new(self, log.fresh);
        let mut at = after;
        let go = match self.try_visit(&mut files, &mut at, &mut f, |g| with_index(view, log, |v| g(v)))? {
            Some(go) => go,
            None => loop {
                let snap = self.ks.snapshot();
                let v = View {
                    ks: &self.ks,
                    layers: snap.layers(),
                    log: None,
                };
                let from = at;
                if let Some(go) = self.try_visit(&mut files, &mut at, &mut f, |g| g(&v))? {
                    break go;
                }
                if at == from {
                    return Err(EngineError::Corrupt {
                        file: self.log_dir.display().to_string(),
                        why: format!("the record after position {at} is in a file that was removed"),
                    });
                }
            },
        };
        if let Some(st) = log.stage
            && go
        {
            for p in st.at.pos.max(at.saturating_add(1))..st.at.pos + st.count {
                if let Some(r) = st.read(self, p)?
                    && !f(p, &r)
                {
                    break;
                }
            }
        }
        Ok(())
    }

    /// Hands each part after `*at` that the index `look` reads names, in position order, to `f`, moving `*at` to
    /// it, until `f` wants no more. Whether `f` wants more, or `None` when a file the index names is gone. Each
    /// lookup reads the index anew, so `f` may read the keyspace.
    fn try_visit(
        &self,
        files: &mut Files,
        at: &mut u64,
        f: &mut impl FnMut(u64, &[u8]) -> bool,
        look: impl Fn(&mut dyn FnMut(&View) -> EngineResult<()>) -> EngineResult<()>,
    ) -> EngineResult<Option<bool>> {
        loop {
            let from = at.saturating_add(1);
            let mut next = None;
            look(&mut |v| {
                next = match record_holding(v, from)? {
                    Some(r) => Some(r),
                    None => {
                        let (lo, hi) = keys::records(from, u64::MAX);
                        let mut found = None;
                        v.sys_visit(&lo, &hi, |k, b| {
                            found = Some(rec_of(k, b));
                            found.as_ref().is_some_and(|r| r.as_ref().is_ok_and(|r| r.count == 0))
                        })?;
                        found.transpose()?.filter(|r| r.count > 0)
                    }
                };
                Ok(())
            })?;
            let Some(rec) = next else { return Ok(Some(true)) };
            for p in from.max(rec.at.pos)..rec.at.pos + rec.count {
                let mut released = false;
                look(&mut |v| {
                    released = v.sys_get(&keys::released(rec.file(), p))?.is_some();
                    Ok(())
                })?;
                *at = p;
                if released {
                    continue;
                }
                files.gone = false;
                let Some(part) = RecordBytes::new(files, rec).part(p - rec.at.pos)? else {
                    *at = p - 1;
                    return Ok(None);
                };
                if let Some(b) = part
                    && !f(p, &b)
                {
                    return Ok(Some(false));
                }
            }
        }
    }
}

impl record::StageRecords {
    /// The ended part at `pos`: held, or in the stage's file.
    pub(super) fn read(&self, inner: &Inner, pos: u64) -> EngineResult<Option<Vec<u8>>> {
        let Some(i) = pos.checked_sub(self.at.pos).filter(|_| self.count > 0) else {
            return Ok(None);
        };
        if i >= self.part {
            return Ok(None);
        }
        if let Some(b) = self.held_part(i) {
            return Ok(Some(b.to_vec()));
        }
        let Some(f) = &self.file else { return Ok(None) };
        let view = View {
            ks: &inner.ks,
            layers: self.idx.layers().collect(),
            log: None,
        };
        let Some(rec) = record_holding(&view, pos)? else {
            return Err(corrupt_index());
        };
        let fresh = Fresh {
            file: super::STAGE_FILE,
            handle: &f.handle,
            nonce: f.nonce,
            runs: f.layout.pending(),
        };
        let mut files = Files::new(inner, Some(fresh));
        Ok(RecordBytes::new(&mut files, rec).part(pos - rec.at.pos)?.flatten())
    }
}
