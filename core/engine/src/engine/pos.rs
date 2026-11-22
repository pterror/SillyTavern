//! Reads of records by position, through a view's position index.
//!
//! A record not moved is found by two lookups: the `FILE` entry at or before its position names its file, and
//! the `NATIVE` entry at or before it the block it starts in. A moved record's `MOVED` entry names where it is.

use std::collections::VecDeque;
use std::fs::File;
use std::io;
use std::sync::Arc;

use super::view::{Log, View};
use super::{EngineError, EngineResult, Inner, Reader, corrupt_index, keys};
use crate::log::{self, FileScan, Found, Item, LogConfig, Overlay, Piece, ReadAt, ScanState, split};
use crate::seal::{Nonce, Seal};

/// The writer's tail as a read sees it: its file, and what is laid out there and not written yet.
#[derive(Clone, Copy)]
pub(super) struct Fresh<'a> {
    pub file: u64,
    pub handle: &'a File,
    pub nonce: Nonce,
    pub runs: &'a [(u64, Vec<u8>)],
}

/// Where a record is: its file, the block it starts in, and for a moved one where in the block.
#[derive(Clone, Copy)]
struct At {
    file: u64,
    block: u64,
    moved: Option<u64>,
}

/// The items starting in the block at `block` of a file whose bytes `src` reads, `len` long, each checked, a
/// record whole with the pieces after its first read on past the block.
pub(super) fn block_items(
    cfg: &LogConfig,
    seal: &Seal,
    src: &dyn ReadAt,
    len: u64,
    nonce: Nonce,
    block: u64,
    corrupt: impl Fn(String) -> EngineError,
) -> EngineResult<Vec<(u64, Item)>> {
    let mut scan = FileScan::new(cfg, seal, nonce, src, len, ScanState::at(&nonce, block)).by_block();
    let mut out = Vec::new();
    let end = block + cfg.block_size;
    let mut whole: Option<(u64, Item)> = None;
    while whole.is_some() || scan.state().offset() < end {
        let (at, item) = match scan.step()? {
            Ok(Some((at, Found::Item(i)))) => (at, i),
            Ok(Some(_)) => continue,
            Ok(None) if whole.is_none() => break,
            Ok(None) => return Err(corrupt("a record's pieces end before its last".into())),
            Err(e) => return Err(corrupt(format!("{e:?}"))),
        };
        if let Some((_, Item::Record { pos, moved, payload, .. })) = &mut whole {
            let Item::Record {
                pos: p,
                moved: m,
                payload: more,
                piece,
                ..
            } = item
            else {
                return Err(corrupt(format!("an item at {at} inside a record's pieces")));
            };
            if p != *pos || m != *moved || piece.first() {
                return Err(corrupt(format!("an item at {at} inside a record's pieces")));
            }
            payload.extend_from_slice(&more);
            if piece.last() {
                out.extend(whole.take());
            }
            continue;
        }
        match item {
            Item::Record { piece, .. } if !piece.first() => {}
            Item::Record {
                pos,
                moved,
                joined,
                payload,
                piece,
            } if !piece.last() => {
                whole = Some((
                    at,
                    Item::Record {
                        pos,
                        moved,
                        joined,
                        payload,
                        piece: Piece::Whole,
                    },
                ));
            }
            i => out.push((at, i)),
        }
    }
    Ok(out)
}

/// The record at `pos` starting in the block at `block`, moved or not, of a file whose bytes `src` reads.
#[allow(clippy::too_many_arguments)]
pub(super) fn record_in(
    cfg: &LogConfig,
    seal: &Seal,
    src: &dyn ReadAt,
    len: u64,
    nonce: Nonce,
    block: u64,
    pos: u64,
    moved: bool,
    corrupt: impl Fn(String) -> EngineError,
) -> EngineResult<Option<Vec<u8>>> {
    Ok(block_items(cfg, seal, src, len, nonce, block, corrupt)?
        .into_iter()
        .find_map(|(_, i)| match i {
            Item::Record {
                pos: p,
                moved: m,
                payload,
                ..
            } if p == pos && m == moved => Some(payload),
            _ => None,
        }))
}

/// The log files one read reads, the last kept open while the read goes on.
struct Files<'a> {
    inner: &'a Inner,
    fresh: Option<Fresh<'a>>,
    last: Option<(u64, Reader)>,
}

impl<'a> Files<'a> {
    fn new(inner: &'a Inner, fresh: Option<Fresh<'a>>) -> Files<'a> {
        Files {
            inner,
            fresh,
            last: None,
        }
    }

    /// The items starting in a block of `file`; `None` when the file is gone.
    fn items(&mut self, file: u64, block: u64) -> EngineResult<Option<Vec<(u64, Item)>>> {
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
            return block_items(&i.cfg.log, &i.seal, &src, len, f.nonce, block, corrupt).map(Some);
        }
        if self.last.as_ref().is_none_or(|(f, _)| *f != file) {
            match i.reader(file)? {
                Some(r) => self.last = Some((file, r)),
                None => return Ok(None),
            }
        }
        let r = &self.last.as_ref().unwrap().1;
        let (handle, nonce) = &**r;
        let len = handle.metadata()?.len();
        block_items(&i.cfg.log, &i.seal, handle, len, *nonce, block, corrupt).map(Some)
    }

    /// The record at `pos` where `at` says; `None` when its file is gone.
    fn record(&mut self, at: At, pos: u64) -> EngineResult<Option<Option<Vec<u8>>>> {
        let Some(items) = self.items(at.file, at.block)? else {
            return Ok(None);
        };
        Ok(Some(items.into_iter().find_map(|(o, i)| match i {
            Item::Record {
                pos: p,
                moved,
                payload,
                ..
            } if p == pos && moved == at.moved.is_some() && at.moved.is_none_or(|m| m == o) => Some(payload),
            _ => None,
        })))
    }
}

/// The entry of `[start, end)` nearest `end` (`rev`) or `start`.
fn nearest(v: &View, start: &[u8], end: &[u8], rev: bool) -> EngineResult<Option<(Vec<u8>, u64)>> {
    match v.sys_scan(start, end, 1, rev)?.pop() {
        None => Ok(None),
        Some((k, val)) => {
            let n = keys::num_of(&val, &k).ok_or_else(corrupt_index)?;
            Ok(Some((k, n)))
        }
    }
}

/// The file whose own records `pos` is among, and the first position of them.
pub(super) fn file_of_pos(v: &View, pos: u64) -> EngineResult<Option<(u64, u64)>> {
    Ok(match nearest(v, &keys::file(0), &keys::file(pos.saturating_add(1)), true)? {
        Some((k, file)) => Some((keys::file_pos(&k).ok_or_else(corrupt_index)?, file)),
        None => None,
    })
}

/// Where the record at `pos` is, by `v`'s position index; `None` when it has none or it was released.
fn locate(v: &View, pos: u64, block_size: u64) -> EngineResult<Option<At>> {
    let at = match v.sys_num(&keys::moved(pos))? {
        Some(loc) => {
            let (file, o) = split(loc);
            At {
                file,
                block: log::block_start(block_size, o),
                moved: Some(o),
            }
        }
        None => {
            let Some((first, file)) = file_of_pos(v, pos)? else {
                return Ok(None);
            };
            let Some((_, block)) = nearest(v, &keys::native(first), &keys::native(pos + 1), true)? else {
                return Err(corrupt_index());
            };
            At { file, block, moved: None }
        }
    };
    if v.sys_get(&keys::released(at.file, pos))?.is_some() {
        return Ok(None);
    }
    Ok(Some(at))
}

/// The view `log` reads its position index through: `view` with a replayed commit's index above it.
fn with_index<T>(view: &View, log: Log, f: impl FnOnce(&View) -> T) -> T {
    match log.idx {
        Some(idx) => {
            let g = idx.read().unwrap();
            f(&view.under(g.layers()))
        }
        None => f(view),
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

    pub(super) fn record(&self, view: &View, log: Log, pos: u64) -> EngineResult<Option<Vec<u8>>> {
        if pos == 0 {
            return Ok(None);
        }
        if let Some(st) = log.stage
            && pos >= st.first
        {
            return st.read(&self.seal, pos);
        }
        let mut files = Files::new(self, log.fresh);
        let bs = self.cfg.log.block_size;
        let Some(at) = with_index(view, log, |v| locate(v, pos, bs))? else {
            return Ok(None);
        };
        if let Some(r) = files.record(at, pos)? {
            return Ok(r);
        }
        // The file the view's index names was cleaned and removed since: the record is where the index as
        // published now says, at the same position with the same bytes.
        loop {
            let snap = self.ks.snapshot();
            let v = View {
                ks: &self.ks,
                layers: snap.layers(),
                log: None,
            };
            let Some(at) = locate(&v, pos, bs)? else {
                return Ok(None);
            };
            if let Some(r) = files.record(at, pos)? {
                return Ok(r);
            }
        }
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
                if let Some(go) = self.try_visit(&mut files, &mut at, &mut f, |g| g(&v))? {
                    break go;
                }
            },
        };
        if let Some(st) = log.stage
            && go
        {
            for p in st.first.max(at.saturating_add(1))..st.pos {
                if let Some(r) = st.read(&self.seal, p)?
                    && !f(p, &r)
                {
                    break;
                }
            }
        }
        Ok(())
    }

    /// Merges the records the position index `look` reads names in blocks, in position order, with those it
    /// names as moved, handing each after `*at` to `f` and moving `*at` to it; a record named both ways was
    /// moved, and its block holds an old copy. Whether `f` wants more, or `None` when a file the index names is
    /// gone. Each lookup reads the index anew, so `f` may read the keyspace.
    fn try_visit(
        &self,
        files: &mut Files,
        at: &mut u64,
        f: &mut impl FnMut(u64, &[u8]) -> bool,
        look: impl Fn(&mut dyn FnMut(&View) -> EngineResult<()>) -> EngineResult<()>,
    ) -> EngineResult<Option<bool>> {
        let from = at.saturating_add(1);
        let mut native_from = keys::native(from);
        look(&mut |v| {
            if let Some((k, _)) = v.sys_scan(&keys::native(0), &keys::native(from.saturating_add(1)), 1, true)?.pop() {
                native_from = k;
            }
            Ok(())
        })?;
        let mut moved_from = keys::moved(from);
        // The file whose own records start at `.0`, up to `.1`.
        let mut file_span: Option<(u64, u64, u64)> = None;
        let mut natives: VecDeque<(u64, u64, Vec<u8>)> = VecDeque::new();
        let mut moves: VecDeque<(u64, u64)> = VecDeque::new();
        let (mut natives_done, mut moves_done) = (false, false);
        loop {
            while natives.is_empty() && !natives_done {
                let mut found = None;
                look(&mut |v| {
                    found = nearest(v, &native_from, &keys::native(u64::MAX), false)?;
                    Ok(())
                })?;
                let Some((k, block)) = found else {
                    natives_done = true;
                    break;
                };
                let first = keys::native_pos(&k).ok_or_else(corrupt_index)?;
                if file_span.is_none_or(|(lo, hi, _)| first < lo || first >= hi) {
                    look(&mut |v| {
                        let (lo, file) = file_of_pos(v, first)?.ok_or_else(corrupt_index)?;
                        let hi = match nearest(v, &keys::file(lo + 1), &keys::file(u64::MAX), false)? {
                            Some((k, _)) => keys::file_pos(&k).ok_or_else(corrupt_index)?,
                            None => u64::MAX,
                        };
                        file_span = Some((lo, hi, file));
                        Ok(())
                    })?;
                }
                let file = file_span.unwrap().2;
                let Some(items) = files.items(file, block)? else {
                    return Ok(None);
                };
                for (_, i) in items {
                    if let Item::Record {
                        pos: p,
                        moved: false,
                        payload,
                        ..
                    } = i
                        && p >= from.max(first)
                    {
                        natives.push_back((p, file, payload));
                    }
                }
                native_from = keys::native(first + 1);
            }
            if moves.is_empty() && !moves_done {
                let mut found = None;
                look(&mut |v| {
                    found = nearest(v, &moved_from, &keys::moved(u64::MAX), false)?;
                    Ok(())
                })?;
                match found {
                    Some((k, loc)) => {
                        let p = keys::moved_pos(&k).ok_or_else(corrupt_index)?;
                        moves.push_back((p, loc));
                        moved_from = keys::moved(p + 1);
                    }
                    None => moves_done = true,
                }
            }
            let take_moved = match (natives.front().map(|n| n.0), moves.front().map(|m| m.0)) {
                (None, None) => return Ok(Some(true)),
                (Some(_), None) => false,
                (None, Some(_)) => true,
                (Some(n), Some(m)) => {
                    if n == m {
                        natives.pop_front();
                    }
                    m <= n
                }
            };
            let (p, file, payload) = if take_moved {
                let (p, loc) = moves.pop_front().unwrap();
                let (file, offset) = split(loc);
                let at = At {
                    file,
                    block: log::block_start(self.cfg.log.block_size, offset),
                    moved: Some(offset),
                };
                let Some(r) = files.record(at, p)? else {
                    return Ok(None);
                };
                (p, file, r.ok_or_else(corrupt_index)?)
            } else {
                natives.pop_front().unwrap()
            };
            let mut released = false;
            look(&mut |v| {
                released = v.sys_get(&keys::released(file, p))?.is_some();
                Ok(())
            })?;
            *at = p;
            if !released && !f(p, &payload) {
                return Ok(Some(false));
            }
        }
    }
}
