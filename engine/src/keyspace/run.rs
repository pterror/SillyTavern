use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock, RwLock};

use super::block::{self, Block, BlockBuilder, Cursor, KIND_DATA, KIND_INDEX, RevCursor};
use super::cache::{Cache, Cached};
use super::protect::{self, Maker, Repairs, RunId};
use super::val::Val;
use super::{KsError, KsResult};
use crate::disk::{self, DataFile};
use crate::log::format::{get_uvarint, put_uvarint};

/// The format of everything in a store: log records and what they mean, runs, and the entries derived into them. Raise it
/// with every change of any of them; stores in another one are refused (`store::format`).
pub const FORMAT: u8 = 7;

/// Every format has had the magic, its number after it, and the checksum of the footer in the same places.
const MAGIC: [u8; 8] = [b's', b't', b'-', b'r', b'u', b'n', 0, FORMAT];
const FOOTER: usize = 64;
const KINDS_BYTES: usize = 36;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Kinds([u64; 4]);

impl Kinds {
    pub const ALL: Kinds = Kinds([u64::MAX; 4]);
    pub const NONE: Kinds = Kinds([0; 4]);

    fn bit(key: &[u8]) -> Option<usize> {
        let n = usize::from(*key.first()?);
        let b = key.get(1..1 + n).filter(|_| n <= 8)?;
        let v = b.iter().fold(0u64, |v, &x| v << 8 | u64::from(x));
        Some(v.min(255) as usize)
    }

    fn add(&mut self, key: &[u8]) {
        match Kinds::bit(key) {
            Some(b) => self.0[b / 64] |= 1 << (b % 64),
            None => *self = Kinds::ALL,
        }
    }

    fn union(&mut self, other: Kinds) {
        for (a, b) in self.0.iter_mut().zip(other.0) {
            *a |= b;
        }
    }

    fn may_contain(&self, from: &[u8], to: &[u8]) -> bool {
        let (Some(a), Some(b)) = (Kinds::bit(from), Kinds::bit(to)) else {
            return true;
        };
        (a..=b.max(a)).any(|k| self.0[k / 64] >> (k % 64) & 1 == 1)
    }

    fn bytes(&self) -> Vec<u8> {
        let mut out: Vec<u8> = self.0.iter().flat_map(|x| x.to_le_bytes()).collect();
        let crc = crc32c::crc32c(&out);
        out.extend_from_slice(&crc.to_le_bytes());
        out
    }

    fn parse(b: &[u8]) -> Option<Kinds> {
        let (set, crc) = b.split_at(32);
        if crc32c::crc32c(set).to_le_bytes() != crc {
            return None;
        }
        let mut k = Kinds::NONE;
        for (i, w) in set.chunks(8).enumerate() {
            k.0[i] = u64::from_le_bytes(w.try_into().unwrap());
        }
        Some(k)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Handle {
    pub offset: u64,
    pub len: u64,
}

impl Handle {
    fn val(self) -> Val {
        let mut b = Vec::new();
        put_uvarint(&mut b, self.offset);
        put_uvarint(&mut b, self.len);
        Val::Put(b)
    }

    fn from_bytes(b: &[u8]) -> Option<Handle> {
        let mut at = 0;
        let offset = get_uvarint(b, &mut at).ok()?;
        let len = get_uvarint(b, &mut at).ok()?;
        (at == b.len()).then_some(Handle { offset, len })
    }
}

pub fn run_name(lo: u64, hi: u64) -> String {
    format!("run-{lo:016x}-{hi:016x}.run")
}

pub fn parse_run_name(name: &str) -> Option<(u64, u64)> {
    let mid = name.strip_prefix("run-")?.strip_suffix(".run")?;
    let (lo, hi) = mid.split_once('-')?;
    let (lo, hi) = (
        u64::from_str_radix(lo, 16).ok()?,
        u64::from_str_radix(hi, 16).ok()?,
    );
    (lo <= hi && run_name(lo, hi) == name).then_some((lo, hi))
}

enum RunFile {
    File(DataFile),
    Memory(Memory),
}

struct Memory {
    bytes: RwLock<Option<Box<[u8]>>>,
    file: OnceLock<Box<RunFile>>,
    len: u64,
}

impl RunFile {
    fn open(path: &Path) -> io::Result<RunFile> {
        Ok(RunFile::File(DataFile::open(path)?))
    }

    fn len(&self, path: &Path) -> io::Result<u64> {
        match self {
            RunFile::Memory(m) => Ok(m.len),
            _ => Ok(fs::metadata(path)?.len()),
        }
    }

    fn read_exact_at(&self, buf: &mut [u8], offset: u64) -> io::Result<()> {
        match self {
            RunFile::File(file) => file.read_exact_at(buf, offset),
            RunFile::Memory(m) => {
                if let Some(f) = m.file.get() {
                    return f.read_exact_at(buf, offset);
                }
                let held = m.bytes.read().unwrap_or_else(|e| e.into_inner());
                let Some(b) = held.as_ref() else {
                    drop(held);
                    let f = m
                        .file
                        .get()
                        .expect("run has neither bytes nor file");
                    return f.read_exact_at(buf, offset);
                };
                let from = usize::try_from(offset).unwrap_or(usize::MAX);
                let bytes = from
                    .checked_add(buf.len())
                    .and_then(|to| b.get(from..to))
                    .ok_or_else(|| io::Error::from(io::ErrorKind::UnexpectedEof))?;
                buf.copy_from_slice(bytes);
                Ok(())
            }
        }
    }

    fn on_disk(&self) -> bool {
        match self {
            RunFile::Memory(m) => m.file.get().is_some(),
            _ => true,
        }
    }
}

static NEXT_UID: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
pub struct ReadCounts {
    pub blocks: AtomicU64,
    pub file_reads: AtomicU64,
}

const ESTIMATE_SAMPLES: u64 = 4;

#[derive(Debug, Default, Clone, Copy)]
struct Split {
    before: f64,
    entries: f64,
}

/// The bytes of a run, and what repairs them.
struct Stored {
    path: PathBuf,
    file: RunFile,
    id: RunId,
    repairs: Option<Arc<Repairs>>,
}

impl Stored {
    fn corrupt(&self, why: String) -> KsError {
        KsError::Corrupt {
            file: self.path.display().to_string(),
            why,
        }
    }

    /// What `parse` makes of `len` bytes at `offset`. If it refuses them or they can't be read, they are repaired.
    fn get<T>(
        &self,
        offset: u64,
        len: u64,
        parse: impl Fn(Vec<u8>) -> Result<T, String>,
    ) -> KsResult<T> {
        let mut buf = vec![0; len as usize];
        let why = match self.file.read_exact_at(&mut buf, offset) {
            Ok(()) => match parse(buf) {
                Ok(t) => return Ok(t),
                Err(why) => why,
            },
            Err(e) if self.repairs.is_none() => return Err(e.into()),
            Err(e) => e.to_string(),
        };
        let repaired = self.repairs.as_ref().and_then(|r| r.restore(self.id, offset, len, parse));
        repaired.ok_or_else(|| self.corrupt(format!("{len} bytes at {offset}: {why}")))
    }
}

struct Footer {
    top: Handle,
    levels: u32,
    entries: u64,
    covered: u64,
    dels: u64,
}

fn footer_format(f: &[u8]) -> Option<u8> {
    let whole = f[..7] == MAGIC[..7] && crc32c::crc32c(&f[..56]).to_le_bytes() == f[56..60];
    whole.then_some(f[7])
}

/// The format of the run in the file `path`, if it is one whose footer is whole.
pub fn format_of(path: &Path) -> Option<u8> {
    path.extension().filter(|e| *e == "run")?;
    let (file, len) = DataFile::open_len(path)?;
    let mut footer = [0; FOOTER];
    file.read_exact_at(&mut footer, len.checked_sub(FOOTER as u64)?).ok()?;
    footer_format(&footer)
}

impl Footer {
    fn parse(f: &[u8], (lo, hi): RunId) -> Result<Footer, String> {
        let u64_at = |i: usize| u64::from_le_bytes(f[i..i + 8].try_into().unwrap());
        let u32_at = |i: usize| u32::from_le_bytes(f[i..i + 4].try_into().unwrap());
        match footer_format(f) {
            Some(FORMAT) => {}
            Some(other) => return Err(format!("it is in format {other}, and this version reads only {FORMAT}")),
            None => return Err("bad footer magic or checksum".into()),
        }
        if (u64_at(40), u64_at(48)) != (lo, hi) {
            return Err("footer flush range doesn't match file name".into());
        }
        Ok(Footer {
            top: Handle {
                offset: u64_at(8),
                len: u64::from(u32_at(16)),
            },
            levels: u32_at(20),
            entries: u64_at(24),
            covered: u64_at(32),
            dels: u64::from(u32_at(60)),
        })
    }
}

pub struct Run {
    pub uid: u64,
    pub path: PathBuf,
    stored: Stored,
    pub lo: u64,
    pub hi: u64,
    pub covered: u64,
    pub entries: u64,
    pub bytes: u64,
    levels: u32,
    pub dels: u64,
    top_at: Handle,
    top: Arc<Block>,
    pub max_key: Vec<u8>,
    pub kinds: Kinds,
    pub obsolete: AtomicBool,
}

impl Drop for Run {
    fn drop(&mut self) {
        if self.stored.file.on_disk() && self.obsolete.load(Ordering::Acquire) {
            let _ = disk::remove(&self.path);
            if let Some(r) = &self.stored.repairs {
                let _ = disk::remove(&r.ecc_path(self.stored.id));
            }
        }
    }
}

impl Run {
    pub fn open(path: &Path, lo: u64, hi: u64) -> KsResult<Run> {
        Run::open_with(path, (lo, hi), None)
    }

    /// Opens a run whose damage `repairs` repairs.
    pub(super) fn open_with(path: &Path, id: RunId, repairs: Option<Arc<Repairs>>) -> KsResult<Run> {
        let file = RunFile::open(path)?;
        let len = file.len(path)?;
        let mut footer = [0; FOOTER];
        let ends_here = len >= FOOTER as u64
            && file.read_exact_at(&mut footer, len - FOOTER as u64).is_ok()
            && Footer::parse(&footer, id).is_ok();
        let stored_len = match &repairs {
            Some(r) if !ends_here => r.stored_len(id).unwrap_or(len),
            _ => len,
        };
        let stored = Stored {
            path: path.to_path_buf(),
            file,
            id,
            repairs: repairs.clone(),
        };
        let run = Run::read(stored, stored_len)?;
        if let Some(r) = repairs.filter(|_| len > stored_len) {
            r.cut(id, stored_len);
        }
        Ok(run)
    }

    pub fn in_memory(path: &Path, bytes: Vec<u8>, lo: u64, hi: u64) -> KsResult<Run> {
        let len = bytes.len() as u64;
        let m = Memory {
            bytes: RwLock::new(Some(bytes.into_boxed_slice())),
            file: OnceLock::new(),
            len,
        };
        let stored = Stored {
            path: path.to_path_buf(),
            file: RunFile::Memory(m),
            id: (lo, hi),
            repairs: None,
        };
        Run::read(stored, len)
    }

    pub fn in_memory_now(&self) -> bool {
        matches!(&self.stored.file, RunFile::Memory(m) if m.file.get().is_none())
    }

    pub fn write_out(&self) -> KsResult<u64> {
        let RunFile::Memory(m) = &self.stored.file else {
            return Ok(0);
        };
        if m.file.get().is_some() {
            return Ok(0);
        }
        {
            let held = m.bytes.read().unwrap_or_else(|e| e.into_inner());
            let Some(b) = held.as_ref() else {
                return Ok(0);
            };
            let mut f = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&self.path)?;
            if let Some(n) = crate::faults::write(&self.path, 0, b.len())? {
                f.write_all(&b[..n])?;
                return Err(crate::faults::torn().into());
            }
            f.write_all(b)?;
            crate::faults::op(crate::faults::Op::Sync, &self.path)?;
            f.sync_data()?;
        }
        let _ = m.file.set(Box::new(RunFile::open(&self.path)?));
        *m.bytes.write().unwrap_or_else(|e| e.into_inner()) = None;
        Ok(m.len)
    }

    fn read(stored: Stored, bytes: u64) -> KsResult<Run> {
        let corrupt = |why: &str| stored.corrupt(why.into());
        let Some(footer_at) = bytes.checked_sub(FOOTER as u64) else {
            return Err(corrupt("shorter than a footer"));
        };
        let footer = stored.get(footer_at, FOOTER as u64, |f| Footer::parse(&f, stored.id))?;
        let Some(blocks_end) = footer_at.checked_sub(KINDS_BYTES as u64) else {
            return Err(corrupt("too short for footer and kinds"));
        };
        let parse = |k: Vec<u8>| Kinds::parse(&k).ok_or_else(|| "bad kinds section".to_string());
        let kinds = stored.get(blocks_end, KINDS_BYTES as u64, parse)?;
        let Footer { top: top_at, levels, .. } = footer;
        if levels == 0 || top_at.offset.checked_add(top_at.len).is_none_or(|end| end > blocks_end) {
            return Err(corrupt("top block outside the file"));
        }
        let top = Arc::new(stored.get(top_at.offset, top_at.len, Block::parse)?);
        if top.kind != KIND_INDEX {
            return Err(corrupt("top block isn't an index block"));
        }
        let mut max_key = Vec::new();
        let mut c = Cursor::first(top.clone()).map_err(|e| corrupt(&e))?;
        while c.valid {
            max_key.clone_from(&c.key);
            c.advance().map_err(|e| corrupt(&e))?;
        }
        let (lo, hi) = stored.id;
        Ok(Run {
            uid: NEXT_UID.fetch_add(1, Ordering::Relaxed),
            path: stored.path.clone(),
            stored,
            lo,
            hi,
            covered: footer.covered,
            entries: footer.entries,
            bytes,
            levels,
            dels: footer.dels,
            top_at,
            top,
            max_key,
            kinds,
            obsolete: AtomicBool::new(false),
        })
    }

    pub fn may_contain(&self, from: &[u8], to: &[u8]) -> bool {
        self.kinds.may_contain(from, to)
    }

    pub fn top_size(&self) -> usize {
        self.top.size()
    }

    fn corrupt(&self, why: String) -> KsError {
        self.stored.corrupt(why)
    }

    fn read_block(
        &self,
        h: Handle,
        kind: u8,
        cache: Option<&Cache<Block>>,
        counts: Option<&ReadCounts>,
    ) -> KsResult<Arc<Block>> {
        if let Some(c) = counts {
            c.blocks.fetch_add(1, Ordering::Relaxed);
        }
        crate::direct::charge(0)?;
        let key = (self.uid, h.offset);
        if let Some(b) = cache.and_then(|c| c.get(key)) {
            return Ok(b);
        }
        crate::direct::may_read_files()?;
        if let Some(c) = counts {
            c.file_reads.fetch_add(1, Ordering::Relaxed);
        }
        if h.offset.checked_add(h.len).is_none_or(|end| end > self.bytes) {
            return Err(self.corrupt(format!("block at {} outside the file", h.offset)));
        }
        let block = self.stored.get(h.offset, h.len, Block::parse)?;
        if block.kind != kind {
            return Err(self.corrupt(format!("block at {} has the wrong kind", h.offset)));
        }
        let block = Arc::new(block);
        if let Some(c) = cache {
            c.insert(key, block.clone());
        }
        Ok(block)
    }

    /// A block as it is in the file, if it passes its checksum.
    fn block_bytes(&self, h: Handle) -> KsResult<Vec<u8>> {
        self.stored.get(h.offset, h.len, |bytes| {
            block::check(&bytes)?;
            Ok(bytes)
        })
    }

    fn child(&self, c: &Cursor) -> KsResult<Handle> {
        c.put_bytes()
            .and_then(Handle::from_bytes)
            .ok_or_else(|| self.corrupt("index entry isn't a handle".into()))
    }

    pub fn data_blocks(&self) -> KsResult<Vec<(Vec<u8>, Handle)>> {
        let mut level: Vec<(Vec<u8>, Handle)> = Vec::new();
        let mut c = Cursor::first(self.top.clone()).map_err(|e| self.corrupt(e))?;
        while c.valid {
            level.push((c.key.clone(), self.child(&c)?));
            c.advance().map_err(|e| self.corrupt(e))?;
        }
        for _ in 1..self.levels {
            let mut below = Vec::new();
            for (_, h) in &level {
                let b = self.read_block(*h, KIND_INDEX, None, None)?;
                let mut c = Cursor::first(b).map_err(|e| self.corrupt(e))?;
                while c.valid {
                    below.push((c.key.clone(), self.child(&c)?));
                    c.advance().map_err(|e| self.corrupt(e))?;
                }
            }
            level = below;
        }
        Ok(level)
    }

    fn children(&self, b: Arc<Block>) -> KsResult<Vec<(Vec<u8>, Handle)>> {
        let mut out = Vec::new();
        let mut c = Cursor::first(b).map_err(|e| self.corrupt(e))?;
        while c.valid {
            out.push((c.key.clone(), self.child(&c)?));
            c.advance().map_err(|e| self.corrupt(e))?;
        }
        Ok(out)
    }

    fn data_block_at(
        &self,
        key: &[u8],
        cache: &Cache<Block>,
        counts: &ReadCounts,
    ) -> KsResult<Option<(Handle, Split)>> {
        if key > self.max_key.as_slice() {
            return Ok(None);
        }
        let mut block = self.top.clone();
        for level in (0..self.levels).rev() {
            let c = Cursor::seek(block, key).map_err(|e| self.corrupt(e))?;
            if !c.valid {
                return Ok(None);
            }
            let h = self.child(&c)?;
            let kind = if level == 0 { KIND_DATA } else { KIND_INDEX };
            block = self.read_block(h, kind, Some(cache), Some(counts))?;
            if level == 0 {
                let mut c = Cursor::first(block).map_err(|e| self.corrupt(e))?;
                let mut s = Split::default();
                while c.valid {
                    s.entries += 1.0;
                    if c.key.as_slice() < key {
                        s.before += 1.0;
                    }
                    c.advance().map_err(|e| self.corrupt(e))?;
                }
                return Ok(Some((h, s)));
            }
        }
        Ok(None)
    }

    fn data_block_containing(
        &self,
        at: u64,
        cache: &Cache<Block>,
        counts: &ReadCounts,
    ) -> KsResult<(f64, f64)> {
        let mut block = self.top.clone();
        for level in (0..self.levels).rev() {
            let ks = self.children(block)?;
            let i = if level == 0 {
                ks.partition_point(|(_, h)| h.offset <= at)
                    .saturating_sub(1)
            } else {
                ks.partition_point(|(_, h)| h.offset < at)
                    .min(ks.len().saturating_sub(1))
            };
            let Some(&(_, h)) = ks.get(i) else {
                return Ok((0.0, 0.0));
            };
            let kind = if level == 0 { KIND_DATA } else { KIND_INDEX };
            block = self.read_block(h, kind, Some(cache), Some(counts))?;
            if level == 0 {
                let mut c = Cursor::first(block).map_err(|e| self.corrupt(e))?;
                let mut n = 0.0;
                while c.valid {
                    n += 1.0;
                    c.advance().map_err(|e| self.corrupt(e))?;
                }
                return Ok((n, h.len as f64));
            }
        }
        Ok((0.0, 0.0))
    }

    pub fn estimate(
        &self,
        lo: &[u8],
        hi: &[u8],
        cache: &Cache<Block>,
        counts: &ReadCounts,
    ) -> KsResult<f64> {
        if lo >= hi || lo > self.max_key.as_slice() {
            return Ok(0.0);
        }
        let Some((first, f)) = self.data_block_at(lo, cache, counts)? else {
            return Ok(0.0);
        };
        let (last, l) = match self.data_block_at(hi, cache, counts)? {
            Some(b) => b,
            None => {
                let (h, mut s) = self
                    .data_block_at(&self.max_key, cache, counts)?
                    .ok_or_else(|| self.corrupt("max key has no data block".into()))?;
                s.before = s.entries;
                (h, s)
            }
        };
        if first == last {
            return Ok(l.before - f.before);
        }
        let ends = f.entries - f.before + l.before;
        let (from, to) = (first.offset + first.len, last.offset);
        if to <= from {
            return Ok(ends);
        }
        let (mut entries, mut len) = (0.0, 0.0);
        for q in 0..ESTIMATE_SAMPLES {
            let at = from + (to - from) * (2 * q + 1) / (2 * ESTIMATE_SAMPLES);
            let (n, l) = self.data_block_containing(at, cache, counts)?;
            entries += n;
            len += l;
        }
        Ok(ends
            + if len > 0.0 {
                (to - from) as f64 * entries / len
            } else {
                0.0
            })
    }

    pub fn get_sorted(
        &self,
        keys: &[&[u8]],
        cache: &Cache<Block>,
        counts: &ReadCounts,
    ) -> KsResult<Vec<Option<Val>>> {
        let mut out = vec![None; keys.len()];
        let mut cached_child: Option<(Arc<Block>, Vec<u8>)> = None;
        for (i, key) in keys.iter().enumerate() {
            if *key > self.max_key.as_slice() {
                break;
            }
            if !self.may_contain(key, key) {
                continue;
            }
            if cached_child.as_ref().is_none_or(|(_, last)| *key > last.as_slice()) {
                cached_child = None;
                let mut block = self.top.clone();
                for level in (0..self.levels).rev() {
                    let c = Cursor::seek(block, key).map_err(|e| self.corrupt(e))?;
                    if !c.valid {
                        break;
                    }
                    let kind = if level == 0 { KIND_DATA } else { KIND_INDEX };
                    let child =
                        self.read_block(self.child(&c)?, kind, Some(cache), Some(counts))?;
                    if level == 0 {
                        cached_child = Some((child, c.key.clone()));
                        break;
                    }
                    block = child;
                }
            }
            let Some((block, _)) = &cached_child else { continue };
            let c = Cursor::seek(block.clone(), key).map_err(|e| self.corrupt(e))?;
            if c.valid && c.key.as_slice() == *key {
                out[i] = Some(c.val().map_err(|e| self.corrupt(e))?);
            }
        }
        Ok(out)
    }

    pub fn get(&self, key: &[u8], cache: &Cache<Block>, counts: &ReadCounts) -> KsResult<Option<Val>> {
        if key > self.max_key.as_slice() || !self.may_contain(key, key) {
            return Ok(None);
        }
        SEEK_KEY.with_borrow_mut(|k| {
            let mut block = self.top.clone();
            for level in (0..self.levels).rev() {
                let Some(at) = block.seek_at_least(key, k).map_err(|e| self.corrupt(e))? else {
                    return Ok(None);
                };
                let h = block
                    .put_bytes(at)
                    .and_then(Handle::from_bytes)
                    .ok_or_else(|| self.corrupt("index entry isn't a handle".into()))?;
                let kind = if level == 0 { KIND_DATA } else { KIND_INDEX };
                block = self.read_block(h, kind, Some(cache), Some(counts))?;
            }
            match block.seek_at_least(key, k).map_err(|e| self.corrupt(e))? {
                Some(at) if k.as_slice() == key => {
                    Ok(Some(block.value(at).map_err(|e| self.corrupt(e))?))
                }
                _ => Ok(None),
            }
        })
    }
}

thread_local! {
    static SEEK_KEY: std::cell::RefCell<Vec<u8>> = const { std::cell::RefCell::new(Vec::new()) };
}

pub trait Source {
    fn key(&self) -> Option<&[u8]>;
    fn val(&self) -> KsResult<Val>;
    fn advance(&mut self) -> KsResult<()>;

    fn seek(&mut self, target: &[u8]) -> KsResult<()> {
        while self.key().is_some_and(|k| k < target) {
            self.advance()?;
        }
        Ok(())
    }
}

pub struct RunIter<'a> {
    run: Arc<Run>,
    cache: Option<&'a Cache<Block>>,
    counts: Option<&'a ReadCounts>,
    path: Vec<Cursor>,
}

impl<'a> RunIter<'a> {
    pub fn new(
        run: Arc<Run>,
        from: &[u8],
        cache: Option<&'a Cache<Block>>,
        counts: Option<&'a ReadCounts>,
    ) -> KsResult<RunIter<'a>> {
        let mut it = RunIter {
            path: Vec::new(),
            run,
            cache,
            counts,
        };
        let top = Cursor::seek(it.run.top.clone(), from).map_err(|e| it.run.corrupt(e))?;
        it.path.push(top);
        it.descend(Some(from))?;
        Ok(it)
    }

    fn descend(&mut self, mut from: Option<&[u8]>) -> KsResult<()> {
        loop {
            let depth = self.path.len();
            let last = self.path.last().unwrap();
            if !last.valid {
                self.path.pop();
                let Some(parent) = self.path.last_mut() else {
                    return Ok(());
                };
                parent.advance().map_err(|e| self.run.corrupt(e))?;
                from = None;
                continue;
            }
            if depth as u32 == self.run.levels + 1 {
                return Ok(());
            }
            let level = self.run.levels - depth as u32;
            let kind = if level == 0 { KIND_DATA } else { KIND_INDEX };
            let h = self.run.child(last)?;
            let block = self.run.read_block(h, kind, self.cache, self.counts)?;
            let c = match from {
                Some(k) => Cursor::seek(block, k),
                None => Cursor::first(block),
            }
            .map_err(|e| self.run.corrupt(e))?;
            self.path.push(c);
        }
    }
}

impl Source for RunIter<'_> {
    fn key(&self) -> Option<&[u8]> {
        self.path
            .last()
            .filter(|c| c.valid)
            .map(|c| c.key.as_slice())
    }

    fn val(&self) -> KsResult<Val> {
        self.path
            .last()
            .unwrap()
            .val()
            .map_err(|e| self.run.corrupt(e))
    }

    fn advance(&mut self) -> KsResult<()> {
        let Some(c) = self.path.last_mut() else {
            return Ok(());
        };
        c.advance().map_err(|e| self.run.corrupt(e))?;
        self.descend(None)
    }

    fn seek(&mut self, target: &[u8]) -> KsResult<()> {
        if self.key().is_none_or(|k| k >= target) {
            return Ok(());
        }
        let data = self.path.len() - 1;
        let keep = (0..data)
            .rev()
            .find(|&j| self.path[j].valid && self.path[j].key.as_slice() >= target);
        match keep {
            Some(j) => {
                self.path.truncate(j + 2);
                self.path[j + 1]
                    .reseek(target)
                    .map_err(|e| self.run.corrupt(e))?;
            }
            None => {
                self.path.clear();
                let top =
                    Cursor::seek(self.run.top.clone(), target).map_err(|e| self.run.corrupt(e))?;
                self.path.push(top);
            }
        }
        self.descend(Some(target))
    }
}

pub struct RunRevIter<'a> {
    run: Arc<Run>,
    cache: Option<&'a Cache<Block>>,
    counts: Option<&'a ReadCounts>,
    start: Vec<u8>,
    path: Vec<RevCursor>,
}

impl<'a> RunRevIter<'a> {
    pub fn new(
        run: Arc<Run>,
        before: &[u8],
        start: &[u8],
        cache: Option<&'a Cache<Block>>,
        counts: Option<&'a ReadCounts>,
    ) -> KsResult<RunRevIter<'a>> {
        let mut it = RunRevIter {
            path: Vec::new(),
            run,
            cache,
            counts,
            start: start.to_vec(),
        };
        let top = RevCursor::covering(it.run.top.clone(), before).map_err(|e| it.run.corrupt(e))?;
        it.path.push(top);
        it.descend(Some(before))?;
        Ok(it)
    }

    fn descend(&mut self, mut before: Option<&[u8]>) -> KsResult<()> {
        loop {
            let depth = self.path.len();
            let last = self.path.last().unwrap();
            if !last.valid {
                self.path.pop();
                let Some(parent) = self.path.last_mut() else {
                    return Ok(());
                };
                parent.prev().map_err(|e| self.run.corrupt(e))?;
                before = None;
                continue;
            }
            if last.key() < self.start.as_slice() {
                self.path.clear();
                return Ok(());
            }
            if depth as u32 == self.run.levels + 1 {
                return Ok(());
            }
            let level = self.run.levels - depth as u32;
            let kind = if level == 0 { KIND_DATA } else { KIND_INDEX };
            let h = last
                .put_bytes()
                .and_then(Handle::from_bytes)
                .ok_or_else(|| self.run.corrupt("index entry isn't a handle".into()))?;
            let block = self.run.read_block(h, kind, self.cache, self.counts)?;
            let c = match before {
                Some(b) if level == 0 => RevCursor::before(block, b),
                Some(b) => RevCursor::covering(block, b),
                None => RevCursor::last(block),
            }
            .map_err(|e| self.run.corrupt(e))?;
            self.path.push(c);
        }
    }
}

impl Source for RunRevIter<'_> {
    fn key(&self) -> Option<&[u8]> {
        if self.path.len() as u32 != self.run.levels + 1 {
            return None;
        }
        self.path.last().map(|c| c.key())
    }

    fn val(&self) -> KsResult<Val> {
        self.path
            .last()
            .unwrap()
            .val()
            .map_err(|e| self.run.corrupt(e))
    }

    fn advance(&mut self) -> KsResult<()> {
        let Some(c) = self.path.last_mut() else {
            return Ok(());
        };
        c.prev().map_err(|e| self.run.corrupt(e))?;
        self.descend(None)
    }
}

pub struct MergeRev<'a> {
    sources: Vec<Box<dyn Source + 'a>>,
    heap: BinaryHeap<(Vec<u8>, Reverse<usize>)>,
    started: bool,
}

impl<'a> MergeRev<'a> {
    pub fn new(sources: Vec<Box<dyn Source + 'a>>) -> MergeRev<'a> {
        MergeRev {
            sources,
            heap: BinaryHeap::new(),
            started: false,
        }
    }

    fn start(&mut self) {
        if !self.started {
            self.started = true;
            for (i, s) in self.sources.iter().enumerate() {
                if let Some(k) = s.key() {
                    self.heap.push((k.to_vec(), Reverse(i)));
                }
            }
        }
    }

    pub fn next_key(&mut self) -> Option<&[u8]> {
        self.start();
        self.heap.peek().map(|(k, _)| k.as_slice())
    }

    pub fn next_entry(&mut self) -> KsResult<Option<(Vec<u8>, Val)>> {
        self.start();
        let Some((key, Reverse(first))) = self.heap.pop() else {
            return Ok(None);
        };
        let mut at = vec![first];
        while let Some((k, _)) = self.heap.peek()
            && *k == key
        {
            let (_, Reverse(i)) = self.heap.pop().unwrap();
            at.push(i);
        }
        let mut vals = Vec::with_capacity(at.len());
        for i in at {
            let s = &mut self.sources[i];
            vals.push(s.val()?);
            s.advance()?;
            if let Some(k) = s.key() {
                self.heap.push((k.to_vec(), Reverse(i)));
            }
        }
        let v = super::val::fold(&key, vals).unwrap();
        Ok(Some((key, v)))
    }
}

pub struct VecSource {
    entries: Vec<(Vec<u8>, Val)>,
    at: usize,
}

impl VecSource {
    pub fn new(entries: Vec<(Vec<u8>, Val)>) -> VecSource {
        VecSource { entries, at: 0 }
    }
}

impl Source for VecSource {
    fn key(&self) -> Option<&[u8]> {
        self.entries.get(self.at).map(|(k, _)| k.as_slice())
    }

    fn val(&self) -> KsResult<Val> {
        Ok(self.entries[self.at].1.clone())
    }

    fn advance(&mut self) -> KsResult<()> {
        self.at += 1;
        Ok(())
    }
}

pub struct Merge<'a, S: Source + ?Sized + 'a = dyn Source + 'a> {
    sources: Vec<Box<S>>,
    heap: BinaryHeap<Reverse<(Vec<u8>, usize)>>,
    started: bool,
    _life: std::marker::PhantomData<&'a ()>,
}

impl<'a, S: Source + ?Sized + 'a> Merge<'a, S> {
    pub fn new(sources: Vec<Box<S>>) -> Merge<'a, S> {
        Merge {
            sources,
            heap: BinaryHeap::new(),
            started: false,
            _life: std::marker::PhantomData,
        }
    }

    fn start(&mut self) {
        if !self.started {
            self.started = true;
            for (i, s) in self.sources.iter().enumerate() {
                if let Some(k) = s.key() {
                    self.heap.push(Reverse((k.to_vec(), i)));
                }
            }
        }
    }

    pub fn peek(&mut self) -> Option<&[u8]> {
        self.start();
        self.heap.peek().map(|Reverse((k, _))| k.as_slice())
    }

    pub fn seek(&mut self, target: &[u8]) -> KsResult<()> {
        self.start();
        while let Some(Reverse((k, _))) = self.heap.peek()
            && k.as_slice() < target
        {
            let Reverse((_, i)) = self.heap.pop().unwrap();
            let s = &mut self.sources[i];
            s.seek(target)?;
            if let Some(k) = s.key() {
                self.heap.push(Reverse((k.to_vec(), i)));
            }
        }
        Ok(())
    }

    pub fn next_key(&mut self) -> Option<&[u8]> {
        self.start();
        self.heap.peek().map(|Reverse((k, _))| k.as_slice())
    }

    pub fn next_entry(&mut self) -> KsResult<Option<(Vec<u8>, Val)>> {
        self.start();
        let Some(Reverse((key, first))) = self.heap.pop() else {
            return Ok(None);
        };
        let mut at = vec![first];
        while let Some(Reverse((k, _))) = self.heap.peek()
            && *k == key
        {
            let Reverse((_, i)) = self.heap.pop().unwrap();
            at.push(i);
        }
        let mut vals = Vec::with_capacity(at.len());
        for i in at {
            let s = &mut self.sources[i];
            vals.push(s.val()?);
            s.advance()?;
            if let Some(k) = s.key() {
                self.heap.push(Reverse((k.to_vec(), i)));
            }
        }
        let v = super::val::fold(&key, vals).unwrap();
        Ok(Some((key, v)))
    }
}

/// Reads a whole run in the order of its file, each part checked by its own checksum. The parts must follow each other
/// without a gap, so that every byte was checked.
pub struct Walk {
    run: Arc<Run>,
    /// Where it is in each level of index blocks, and that level.
    path: Vec<(Cursor, u32)>,
    /// Blocks found through the index whose turn hasn't come. Few wait: at most an index block of each level, which is
    /// found before the blocks below it and is after them in the file.
    waiting: BinaryHeap<Reverse<(u64, u64)>>,
    next: u64,
}

impl Walk {
    pub fn new(run: Arc<Run>) -> KsResult<Walk> {
        let top = Cursor::first(run.top.clone()).map_err(|e| run.corrupt(e))?;
        Ok(Walk {
            path: vec![(top, run.levels)],
            waiting: BinaryHeap::from([Reverse((run.top_at.offset, run.top_at.len))]),
            next: 0,
            run,
        })
    }

    pub fn next_part(&mut self) -> KsResult<Option<Vec<u8>>> {
        if self.next == self.run.bytes {
            return Ok(None);
        }
        loop {
            let first = self.waiting.peek().map(|Reverse(b)| *b);
            if let Some((offset, len)) = first.filter(|(offset, _)| *offset == self.next) {
                self.waiting.pop();
                self.next += len;
                return Ok(Some(self.run.block_bytes(Handle { offset, len })?));
            }
            if !self.find_block()? {
                break;
            }
        }
        let rest = self.run.bytes - self.next;
        let id = self.run.stored.id;
        let is_end = |b: Vec<u8>| {
            let (kinds, footer) = b.split_at(b.len() - FOOTER);
            Footer::parse(footer, id)?;
            if Kinds::parse(kinds).is_some() { Ok(b) } else { Err("bad kinds section".to_string()) }
        };
        if rest != (KINDS_BYTES + FOOTER) as u64 || !self.waiting.is_empty() {
            return Err(self.run.corrupt(format!("no block at {}", self.next)));
        }
        let part = self.run.stored.get(self.next, rest, is_end)?;
        self.next = self.run.bytes;
        Ok(Some(part))
    }

    /// Goes on in the index to the next block; false at the end.
    fn find_block(&mut self) -> KsResult<bool> {
        let run = self.run.clone();
        while let Some((at, level)) = self.path.last_mut() {
            if !at.valid {
                self.path.pop();
                continue;
            }
            let (h, below) = (run.child(at)?, *level - 1);
            at.advance().map_err(|e| run.corrupt(e))?;
            self.waiting.push(Reverse((h.offset, h.len)));
            if below > 0 {
                let block = run.read_block(h, KIND_INDEX, None, None)?;
                self.path.push((Cursor::first(block).map_err(|e| run.corrupt(e))?, below));
            }
            return Ok(true);
        }
        Ok(false)
    }
}

/// Changes the footer of a run that has its extra blocks but isn't in place yet.
pub(super) fn restamp(path: &Path, covered: u64, (lo, hi): RunId) -> io::Result<()> {
    let bytes = fs::metadata(path)?.len();
    let mut f = [0u8; FOOTER];
    DataFile::open(path)?.read_exact_at(&mut f, bytes - FOOTER as u64)?;
    if f[..8] != MAGIC {
        return Err(io::Error::other("not a run file"));
    }
    f[32..40].copy_from_slice(&covered.to_le_bytes());
    f[40..48].copy_from_slice(&lo.to_le_bytes());
    f[48..56].copy_from_slice(&hi.to_le_bytes());
    let crc = crc32c::crc32c(&f[..56]);
    f[56..60].copy_from_slice(&crc.to_le_bytes());
    protect::change_end(path, &f)
}

pub struct RunWriter {
    out: RunOut,
    protect: Option<Maker>,
    path: Option<PathBuf>,
    offset: u64,
    block_size: usize,
    data: BlockBuilder,
    index: Vec<(BlockBuilder, u64)>,
    entries: u64,
    dels: u64,
    kinds: Kinds,
}

#[cfg(test)]
mod writer_tests {
    use super::*;

    fn kinded(kind: u64, rest: u32) -> Vec<u8> {
        let mut k = Vec::new();
        crate::keyspace::val::put_u64(&mut k, kind);
        k.extend_from_slice(&rest.to_be_bytes());
        k
    }

    #[test]
    fn run_skips_absent_kinds() {
        let mut writer = RunWriter::in_memory(256, 0);
        let mine: Vec<Vec<u8>> = (0..200).map(|i| kinded(32, i)).collect();
        for k in &mine {
            writer.add(k, &Val::Add(1)).unwrap();
        }
        let bytes = writer.finish_in_memory(0, 0, 0).unwrap();
        let run = Run::in_memory(Path::new("kinds.run"), bytes, 0, 0).unwrap();
        let cache = Cache::new(1 << 20);
        let counts = ReadCounts::default();
        for other in [kinded(18, 5), kinded(33, 0), kinded(300, 1)] {
            assert_eq!(run.get(&other, &cache, &counts).unwrap(), None);
        }
        assert_eq!(counts.blocks.load(Ordering::Relaxed), 0);
        assert!(!run.may_contain(&kinded(18, 0), &kinded(31, 0)));
        assert!(run.may_contain(&kinded(18, 0), &kinded(40, 0)));
        for k in &mine {
            assert_eq!(run.get(k, &cache, &counts).unwrap(), Some(Val::Add(1)));
        }
    }

    #[test]
    fn oversized_index_keys_stay_seekable() {
        for count in [1u32, 2, 3, 17, 64] {
            let keys: Vec<_> = (0..count)
                .map(|i| {
                    let mut key = i.to_be_bytes().to_vec();
                    key.extend(vec![b'x'; 1024]);
                    key
                })
                .collect();
            let mut writer = RunWriter::in_memory(256, 0);
            for key in &keys {
                writer.add(key, &Val::Add(1)).unwrap();
                assert!(writer.index.len() <= 7);
            }
            let bytes = writer.finish_in_memory(0, 0, 0).unwrap();
            assert!(bytes.len() < (count as usize + 1) * 4096);
            let run = Arc::new(Run::in_memory(Path::new("synthetic.run"), bytes, 0, 0).unwrap());
            for key in &keys {
                let mut it = RunIter::new(run.clone(), key, None, None).unwrap();
                assert_eq!(it.key(), Some(key.as_slice()));
                it.advance().unwrap();
            }
        }
    }
}

enum RunOut {
    File(BufWriter<File>),
    Memory(Vec<u8>),
}

impl RunWriter {
    pub fn create(path: &Path, block_size: usize) -> io::Result<RunWriter> {
        let file = OpenOptions::new().write(true).create_new(true).open(path)?;
        let mut w = RunWriter::to(
            RunOut::File(BufWriter::with_capacity(1 << 20, file)),
            block_size,
        );
        w.path = Some(path.to_path_buf());
        Ok(w)
    }

    /// Like `create`, and makes the run's extra blocks at `protect::ecc_tmp(path)`.
    pub fn create_protected(path: &Path, block_size: usize) -> io::Result<RunWriter> {
        let mut w = RunWriter::create(path, block_size)?;
        w.protect = Some(Maker::new(path, &protect::ecc_tmp(path))?);
        Ok(w)
    }

    pub fn in_memory(block_size: usize, capacity: usize) -> RunWriter {
        RunWriter::to(RunOut::Memory(Vec::with_capacity(capacity)), block_size)
    }

    fn to(out: RunOut, block_size: usize) -> RunWriter {
        RunWriter {
            out,
            protect: None,
            path: None,
            offset: 0,
            block_size,
            data: BlockBuilder::default(),
            index: Vec::new(),
            entries: 0,
            dels: 0,
            kinds: Kinds::NONE,
        }
    }

    pub fn entries(&self) -> u64 {
        self.entries
    }

    pub fn offset(&self) -> u64 {
        self.offset
    }

    fn write_block(&mut self, bytes: &[u8]) -> io::Result<Handle> {
        match &mut self.out {
            RunOut::File(out) => {
                if let Some(path) = &self.path
                    && let Some(n) = crate::faults::write(path, self.offset, bytes.len())?
                {
                    out.write_all(&bytes[..n])?;
                    return Err(crate::faults::torn());
                }
                out.write_all(bytes)?;
                if let Some(p) = &mut self.protect {
                    p.extend(bytes);
                    if p.is_full() {
                        out.flush()?;
                        p.write_full()?;
                    }
                }
            }
            RunOut::Memory(out) => out.extend_from_slice(bytes),
        }
        let h = Handle {
            offset: self.offset,
            len: bytes.len() as u64,
        };
        self.offset += h.len;
        Ok(h)
    }

    fn push_index(&mut self, level: usize, key: &[u8], h: Handle) -> io::Result<()> {
        if self.index.len() == level {
            self.index.push((BlockBuilder::default(), 0));
        }
        let v = h.val();
        let b = &self.index[level].0;
        if b.len() >= 2 && b.size() + key.len() + 32 > self.block_size {
            self.flush_index(level)?;
        }
        self.index[level].0.add(key, &v);
        Ok(())
    }

    fn flush_index(&mut self, level: usize) -> io::Result<()> {
        let last = self.index[level].0.last_key().to_vec();
        let bytes = self.index[level].0.finish(KIND_INDEX);
        self.index[level].1 += 1;
        let h = self.write_block(&bytes)?;
        self.push_index(level + 1, &last, h)
    }

    fn flush_data(&mut self) -> io::Result<()> {
        let last = self.data.last_key().to_vec();
        let bytes = self.data.finish(KIND_DATA);
        let h = self.write_block(&bytes)?;
        self.push_index(0, &last, h)
    }

    pub fn append_run(&mut self, run: &Run) -> KsResult<()> {
        if !self.data.is_empty() {
            self.flush_data()?;
        }
        for (last, h) in run.data_blocks()? {
            let at = self.write_block(&run.block_bytes(h)?)?;
            self.push_index(0, &last, at)?;
        }
        self.entries += run.entries;
        self.kinds.union(run.kinds);
        Ok(())
    }

    pub fn add(&mut self, key: &[u8], val: &Val) -> io::Result<()> {
        if !self.data.is_empty()
            && self.data.size() + key.len() + val.payload_len() + 24 > self.block_size
        {
            self.flush_data()?;
        }
        self.data.add(key, val);
        self.kinds.add(key);
        self.entries += 1;
        if matches!(val, Val::Del) {
            self.dels += 1;
        }
        Ok(())
    }

    fn close(&mut self, covered: u64, lo: u64, hi: u64) -> io::Result<()> {
        if !self.data.is_empty() {
            self.flush_data()?;
        }
        if self.index.is_empty() {
            self.index.push((BlockBuilder::default(), 0));
        }
        let mut level = 0;
        while level + 1 < self.index.len() {
            if !self.index[level].0.is_empty() {
                self.flush_index(level)?;
            }
            level += 1;
        }
        let top_bytes = self.index[level].0.finish(KIND_INDEX);
        let top = self.write_block(&top_bytes)?;
        let kinds = self.kinds.bytes();
        self.write_block(&kinds)?;
        let mut f = Vec::with_capacity(FOOTER);
        f.extend_from_slice(&MAGIC);
        f.extend_from_slice(&top.offset.to_le_bytes());
        f.extend_from_slice(&(top.len as u32).to_le_bytes());
        f.extend_from_slice(&(self.index.len() as u32).to_le_bytes());
        f.extend_from_slice(&self.entries.to_le_bytes());
        f.extend_from_slice(&covered.to_le_bytes());
        f.extend_from_slice(&lo.to_le_bytes());
        f.extend_from_slice(&hi.to_le_bytes());
        let crc = crc32c::crc32c(&f);
        f.extend_from_slice(&crc.to_le_bytes());
        f.extend_from_slice(&u32::try_from(self.dels).unwrap_or(u32::MAX).to_le_bytes());
        f.resize(FOOTER, 0);
        self.write_block(&f)?;
        Ok(())
    }

    pub fn finish(mut self, covered: u64, lo: u64, hi: u64) -> io::Result<u64> {
        self.close(covered, lo, hi)?;
        match self.out {
            RunOut::File(out) => {
                let file = out.into_inner().map_err(|e| e.into_error())?;
                if let Some(path) = &self.path {
                    crate::faults::op(crate::faults::Op::Sync, path)?;
                }
                file.sync_data()?;
                if let Some(p) = &mut self.protect {
                    p.finish()?;
                }
            }
            RunOut::Memory(_) => return Err(io::Error::other("in-memory run has no file")),
        }
        Ok(self.offset)
    }

    pub fn finish_in_memory(mut self, covered: u64, lo: u64, hi: u64) -> io::Result<Vec<u8>> {
        self.close(covered, lo, hi)?;
        match self.out {
            RunOut::Memory(bytes) => Ok(bytes),
            RunOut::File(_) => Err(io::Error::other("file-backed run isn't in memory")),
        }
    }
}
