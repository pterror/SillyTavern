use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use super::block::{Block, BlockBuilder, Cursor, KIND_DATA, KIND_FILTER, KIND_INDEX, KIND_META, RevCursor};
use super::cache::Cache;
use super::filter::{self, FilterBuilder, PREFIXES_PER_BLOCK};
use super::val::Val;
use super::{KsError, KsResult, Prefix};
use crate::seal::{FileKind, HEADER_LEN, Nonce, Seal};
use crate::varint::{get_uvarint, put_uvarint};

const FOOTER: usize = 24;
const FOOTER_MAGIC: &[u8; 8] = b"stfoot\0\x01";
const COMPRESSED: u8 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Handle {
    pub offset: u64,
    pub len: u64,
}

/// An index entry's value: where its child block is, how many entries are under it, the largest rank of a
/// ranked value under it, and for an entry of the lowest index level the filter of its data block.
struct Child<'a> {
    at: Handle,
    entries: u64,
    rank: Option<u32>,
    filter: &'a [u8],
}

fn put_child(out: &mut Vec<u8>, at: Handle, entries: u64, rank: Option<u32>) {
    put_uvarint(out, at.offset);
    put_uvarint(out, at.len);
    put_uvarint(out, entries);
    put_uvarint(out, rank.map_or(0, |r| u64::from(r) + 1));
}

impl Child<'_> {
    fn parse(b: &[u8]) -> Option<Child<'_>> {
        let mut at = 0;
        let offset = get_uvarint(b, &mut at).ok()?;
        let len = get_uvarint(b, &mut at).ok()?;
        let entries = get_uvarint(b, &mut at).ok()?;
        let rank = match get_uvarint(b, &mut at).ok()? {
            0 => None,
            r => Some(u32::try_from(r - 1).ok()?),
        };
        Some(Child {
            at: Handle { offset, len },
            entries,
            rank,
            filter: &b[at..],
        })
    }
}

impl Handle {
    fn put(self, out: &mut Vec<u8>) {
        put_uvarint(out, self.offset);
        put_uvarint(out, self.len);
    }

    fn from_bytes(b: &[u8]) -> Option<Handle> {
        Child::parse(b).map(|c| c.at)
    }

    /// A handle as [`Handle::put`] wrote it, alone.
    fn parse(b: &[u8]) -> Option<Handle> {
        let mut at = 0;
        let offset = get_uvarint(b, &mut at).ok()?;
        let len = get_uvarint(b, &mut at).ok()?;
        (at == b.len()).then_some(Handle { offset, len })
    }
}

/// What an entry costs in a run, for counting dead space: its key and value and a little for their framing.
pub fn entry_size(key: &[u8], val: &Val) -> u64 {
    (key.len() + val.payload_len() + 2) as u64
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

/// A block as stored: what it holds (compressed when that saves an eighth), sealed, then its flags.
fn seal_block(seal: &Seal, nonce: &Nonce, at: u64, payload: Vec<u8>) -> Vec<u8> {
    let packed = lz4_flex::block::compress_prepend_size(&payload);
    if packed.len() + packed.len() / 8 < payload.len() {
        seal_as(seal, nonce, at, packed, COMPRESSED)
    } else {
        seal_as(seal, nonce, at, payload, 0)
    }
}

/// `body` sealed in place, then `flags`.
fn seal_as(seal: &Seal, nonce: &Nonce, at: u64, mut body: Vec<u8>, flags: u8) -> Vec<u8> {
    seal.seal(nonce, at, &[flags], &mut body);
    body.push(flags);
    body
}

fn open_block(seal: &Seal, nonce: &Nonce, at: u64, mut unit: Vec<u8>) -> Result<Vec<u8>, String> {
    let flags = unit.pop().ok_or("an empty block")?;
    if flags & !COMPRESSED != 0 {
        return Err("a block with unknown flags".into());
    }
    if !seal.open(nonce, at, &[flags], &mut unit) {
        return Err("a block doesn't check out".into());
    }
    if flags & COMPRESSED == 0 {
        return Ok(unit);
    }
    let size = unit
        .get(..4)
        .map(|b| u32::from_le_bytes(b.try_into().unwrap()) as usize)
        .ok_or("a compressed block shorter than its size")?;
    if size > unit.len().saturating_mul(255) + 16 {
        return Err("a compressed block larger than lz4 can make it".into());
    }
    lz4_flex::block::decompress_size_prepended(&unit)
        .map_err(|e| format!("a compressed block doesn't decompress: {e}"))
}

enum RunFile {
    #[cfg(not(target_family = "wasm"))]
    File(File),
    #[cfg(target_family = "wasm")]
    Path(PathBuf),
    Memory(Box<[u8]>),
}

#[cfg(target_family = "wasm")]
thread_local! {
    static HANDLES: std::cell::RefCell<Vec<(PathBuf, std::rc::Rc<File>)>> = const { std::cell::RefCell::new(Vec::new()) };
}

impl RunFile {
    fn open(path: &Path) -> io::Result<RunFile> {
        #[cfg(not(target_family = "wasm"))]
        return Ok(RunFile::File(File::open(path)?));
        #[cfg(target_family = "wasm")]
        {
            File::open(path)?;
            Ok(RunFile::Path(path.to_path_buf()))
        }
    }

    fn len(&self, path: &Path) -> io::Result<u64> {
        match self {
            RunFile::Memory(m) => Ok(m.len() as u64),
            _ => Ok(fs::metadata(path)?.len()),
        }
    }

    fn read_exact_at(&self, buf: &mut [u8], offset: u64) -> io::Result<()> {
        match self {
            #[cfg(not(target_family = "wasm"))]
            RunFile::File(file) => read_exact_at(file, buf, offset),
            #[cfg(target_family = "wasm")]
            RunFile::Path(path) => {
                let file = HANDLES.with(|h| -> io::Result<std::rc::Rc<File>> {
                    let mut h = h.borrow_mut();
                    if let Some(i) = h.iter().position(|(p, _)| p == path) {
                        let e = h.remove(i);
                        h.push(e);
                    } else {
                        if h.len() == 16 {
                            h.remove(0);
                        }
                        h.push((path.clone(), std::rc::Rc::new(File::open(path)?)));
                    }
                    Ok(h.last().unwrap().1.clone())
                })?;
                read_exact_at(&file, buf, offset)
            }
            RunFile::Memory(b) => {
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

    #[cfg(target_family = "wasm")]
    fn forget(&self) {
        if let RunFile::Path(path) = self {
            HANDLES.with(|h| h.borrow_mut().retain(|(p, _)| p != path));
        }
    }

    fn on_disk(&self) -> bool {
        !matches!(self, RunFile::Memory(_))
    }
}

pub fn read_exact_at(file: &File, mut buf: &mut [u8], mut offset: u64) -> io::Result<()> {
    while !buf.is_empty() {
        #[cfg(unix)]
        let n = std::os::unix::fs::FileExt::read_at(file, buf, offset)?;
        #[cfg(windows)]
        let n = std::os::windows::fs::FileExt::seek_read(file, buf, offset)?;
        #[cfg(not(any(unix, windows)))]
        let n = {
            use std::io::{Read, Seek, SeekFrom};
            let mut f = file;
            f.seek(SeekFrom::Start(offset))?;
            f.read(buf)?
        };
        if n == 0 {
            return Err(io::Error::from(io::ErrorKind::UnexpectedEof));
        }
        buf = &mut buf[n..];
        offset += n as u64;
    }
    Ok(())
}

static NEXT_UID: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
pub struct ReadCounts {
    pub blocks: AtomicU64,
    pub file_reads: AtomicU64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Meta {
    covered: u64,
    lo: u64,
    hi: u64,
    entries: u64,
    dels: u64,
    held: u64,
    dead: u64,
    levels: u32,
    top: Handle,
    min_key: Vec<u8>,
    max_key: Vec<u8>,
    /// The distinct prefixes of the run's keys, the bytes their filter's blocks take, and where the index of those
    /// blocks is; none in a run written without one.
    prefixes: u64,
    filter_bytes: u64,
    filter: Option<Handle>,
}

impl Meta {
    fn payload(&self) -> Vec<u8> {
        let mut b = Vec::new();
        for v in [self.covered, self.lo, self.hi, self.entries, self.dels, self.held, self.dead] {
            put_uvarint(&mut b, v);
        }
        put_uvarint(&mut b, u64::from(self.levels));
        self.top.put(&mut b);
        for k in [&self.min_key, &self.max_key] {
            put_uvarint(&mut b, k.len() as u64);
            b.extend_from_slice(k);
        }
        if let Some(f) = self.filter {
            put_uvarint(&mut b, self.prefixes);
            put_uvarint(&mut b, self.filter_bytes);
            f.put(&mut b);
        }
        b.push(KIND_META);
        b
    }

    fn parse(b: &[u8]) -> Option<Meta> {
        let (&kind, b) = b.split_last()?;
        if kind != KIND_META {
            return None;
        }
        let mut at = 0;
        let mut next = || get_uvarint(b, &mut at).ok();
        let (covered, lo, hi, entries, dels) = (next()?, next()?, next()?, next()?, next()?);
        let (held, dead) = (next()?, next()?);
        let levels = u32::try_from(next()?).ok()?;
        let top = Handle {
            offset: next()?,
            len: next()?,
        };
        let mut key = || -> Option<Vec<u8>> {
            let n = usize::try_from(get_uvarint(b, &mut at).ok()?).ok()?;
            let k = b.get(at..at.checked_add(n)?)?.to_vec();
            at += n;
            Some(k)
        };
        let (min_key, max_key) = (key()?, key()?);
        let (mut prefixes, mut filter_bytes, mut filter) = (0, 0, None);
        if at < b.len() {
            let mut next = || get_uvarint(b, &mut at).ok();
            prefixes = next()?;
            filter_bytes = next()?;
            filter = Some(Handle {
                offset: next()?,
                len: next()?,
            });
        }
        (at == b.len()).then_some(Meta {
            covered,
            lo,
            hi,
            entries,
            dels,
            held,
            dead,
            levels,
            top,
            min_key,
            max_key,
            prefixes,
            filter_bytes,
            filter,
        })
    }
}

fn footer(nonce: &Nonce, meta: Handle) -> [u8; FOOTER] {
    let mut f = [0u8; FOOTER];
    f[..8].copy_from_slice(&meta.offset.to_le_bytes());
    f[8..12].copy_from_slice(&u32::try_from(meta.len).unwrap_or(u32::MAX).to_le_bytes());
    f[12..20].copy_from_slice(FOOTER_MAGIC);
    let crc = crc32c::crc32c_append(crc32c::crc32c(nonce), &f[..20]);
    f[20..].copy_from_slice(&crc.to_le_bytes());
    f
}

fn parse_footer(nonce: &Nonce, f: &[u8; FOOTER]) -> Option<Handle> {
    let crc = crc32c::crc32c_append(crc32c::crc32c(nonce), &f[..20]);
    (&f[12..20] == FOOTER_MAGIC && f[20..] == crc.to_le_bytes()).then(|| Handle {
        offset: u64::from_le_bytes(f[..8].try_into().unwrap()),
        len: u64::from(u32::from_le_bytes(f[8..12].try_into().unwrap())),
    })
}

pub struct Run {
    pub uid: u64,
    pub path: PathBuf,
    file: RunFile,
    seal: Arc<Seal>,
    nonce: Nonce,
    pub lo: u64,
    pub hi: u64,
    pub covered: u64,
    pub entries: u64,
    pub bytes: u64,
    levels: u32,
    pub dels: u64,
    /// The `entry_size` of every entry, and of those a merge of every run would drop.
    pub held: u64,
    pub dead: u64,
    top: Arc<Block>,
    pub min_key: Vec<u8>,
    pub max_key: Vec<u8>,
    /// The distinct prefixes of its keys its filter holds; with no filter, none.
    pub prefixes: u64,
    filter_bytes: u64,
    /// Its prefix filter's blocks, by the last prefix each holds, in order.
    filters: Option<Vec<(Box<[u8]>, Handle)>>,
    pub obsolete: AtomicBool,
}

impl Drop for Run {
    fn drop(&mut self) {
        if self.file.on_disk() && self.obsolete.load(Ordering::Acquire) {
            #[cfg(target_family = "wasm")]
            self.file.forget();
            let _ = crate::faults::op(crate::faults::Op::Remove, &self.path)
                .and_then(|()| fs::remove_file(&self.path));
        }
    }
}

impl Run {
    pub fn open(path: &Path, lo: u64, hi: u64, seal: &Arc<Seal>) -> KsResult<Run> {
        Run::read(path, RunFile::open(path)?, lo, hi, seal)
    }

    pub fn in_memory(path: &Path, bytes: Vec<u8>, lo: u64, hi: u64, seal: &Arc<Seal>) -> KsResult<Run> {
        Run::read(path, RunFile::Memory(bytes.into_boxed_slice()), lo, hi, seal)
    }

    fn read(path: &Path, file: RunFile, lo: u64, hi: u64, seal: &Arc<Seal>) -> KsResult<Run> {
        let corrupt = |why: String| KsError::Corrupt {
            file: path.display().to_string(),
            why,
        };
        let bytes = file.len(path)?;
        if bytes < (HEADER_LEN + FOOTER) as u64 {
            return Err(corrupt("shorter than a header and a footer".into()));
        }
        let mut h = [0u8; HEADER_LEN];
        file.read_exact_at(&mut h, 0)?;
        let nonce = seal.read_header(FileKind::Run, &h).map_err(corrupt)?;
        let mut f = [0u8; FOOTER];
        file.read_exact_at(&mut f, bytes - FOOTER as u64)?;
        let at = parse_footer(&nonce, &f).ok_or_else(|| corrupt("footer doesn't check out".into()))?;
        if at.offset < HEADER_LEN as u64 || at.offset + at.len > bytes - FOOTER as u64 {
            return Err(corrupt("its summary lies outside the file".into()));
        }
        let mut buf = vec![0; at.len as usize];
        file.read_exact_at(&mut buf, at.offset)?;
        let meta = open_block(seal, &nonce, at.offset, buf)
            .ok()
            .and_then(|b| Meta::parse(&b))
            .ok_or_else(|| corrupt("its summary doesn't check out".into()))?;
        if (meta.lo, meta.hi) != (lo, hi) {
            return Err(corrupt("its summary names other flushes than its name".into()));
        }
        if meta.levels == 0 || meta.top.offset + meta.top.len > at.offset {
            return Err(corrupt("top block outside the file".into()));
        }
        if meta.filter.is_some_and(|f| f.offset < HEADER_LEN as u64 || f.offset + f.len > at.offset) {
            return Err(corrupt("the prefix filter's index lies outside the file".into()));
        }
        let mut run = Run {
            uid: NEXT_UID.fetch_add(1, Ordering::Relaxed),
            path: path.to_path_buf(),
            file,
            seal: seal.clone(),
            nonce,
            lo,
            hi,
            covered: meta.covered,
            entries: meta.entries,
            bytes,
            levels: meta.levels,
            dels: meta.dels,
            held: meta.held,
            dead: meta.dead,
            top: Arc::new(empty_index()),
            min_key: meta.min_key,
            max_key: meta.max_key,
            prefixes: meta.prefixes,
            filter_bytes: meta.filter_bytes,
            filters: None,
            obsolete: AtomicBool::new(false),
        };
        run.top = run.read_block(meta.top, KIND_INDEX, None, None)?;
        if let Some(h) = meta.filter {
            let index = run.read_block(h, KIND_INDEX, None, None)?;
            let mut filters = Vec::new();
            let mut c = Cursor::first(index).map_err(|e| run.corrupt(e))?;
            while c.valid {
                let h = c
                    .put_bytes()
                    .and_then(Handle::parse)
                    .ok_or_else(|| run.corrupt("a prefix filter's index entry isn't a handle".into()))?;
                filters.push((c.key.clone().into_boxed_slice(), h));
                c.advance().map_err(|e| run.corrupt(e))?;
            }
            run.filters = Some(filters);
        }
        Ok(run)
    }

    pub fn may_hold(&self, from: &[u8], to: &[u8]) -> bool {
        self.entries > 0 && from <= self.max_key.as_slice() && to > self.min_key.as_slice()
    }

    /// Whether the run may hold a key with prefix `p`, by the block of its filter holding the prefixes up to `p`'s,
    /// read through the cache.
    pub fn may_hold_prefix(&self, p: &[u8], cache: &Cache, counts: &ReadCounts) -> KsResult<bool> {
        let Some(filters) = &self.filters else { return Ok(true) };
        let Some((_, h)) = filters.get(filters.partition_point(|(last, _)| &**last < p)) else {
            return Ok(false);
        };
        let b = self.read_block(*h, KIND_FILTER, Some(cache), Some(counts))?;
        Ok(filter::may_hold(b.body(), p))
    }

    /// The bytes its prefix filter's blocks take.
    pub fn filter_bytes(&self) -> u64 {
        self.filter_bytes
    }

    fn may_hold_key(&self, key: &[u8]) -> bool {
        self.entries > 0 && key >= self.min_key.as_slice() && key <= self.max_key.as_slice()
    }

    pub fn top_size(&self) -> usize {
        self.top.size()
    }

    fn corrupt(&self, why: String) -> KsError {
        KsError::Corrupt {
            file: self.path.display().to_string(),
            why,
        }
    }

    pub(super) fn read_block(
        &self,
        h: Handle,
        kind: u8,
        cache: Option<&Cache>,
        counts: Option<&ReadCounts>,
    ) -> KsResult<Arc<Block>> {
        self.read_block_filling(h, kind, cache, counts, true)
    }

    /// A block, through `cache`; one read from the file goes into it when `fill`.
    fn read_block_filling(
        &self,
        h: Handle,
        kind: u8,
        cache: Option<&Cache>,
        counts: Option<&ReadCounts>,
        fill: bool,
    ) -> KsResult<Arc<Block>> {
        if let Some(c) = counts {
            c.blocks.fetch_add(1, Ordering::Relaxed);
        }
        let key = (self.uid, h.offset);
        if let Some(b) = cache.and_then(|c| c.get(key)) {
            return Ok(b);
        }
        if let Some(c) = counts {
            c.file_reads.fetch_add(1, Ordering::Relaxed);
        }
        if h.offset < HEADER_LEN as u64 || h.offset + h.len > self.bytes {
            return Err(self.corrupt(format!("block at {} outside the file", h.offset)));
        }
        let mut buf = vec![0; h.len as usize];
        self.file.read_exact_at(&mut buf, h.offset)?;
        let payload = open_block(&self.seal, &self.nonce, h.offset, buf)
            .map_err(|e| self.corrupt(format!("block at {}: {e}", h.offset)))?;
        let block =
            Block::parse(payload).map_err(|e| self.corrupt(format!("block at {}: {e}", h.offset)))?;
        if block.kind != kind {
            return Err(self.corrupt(format!("block at {} has the wrong kind", h.offset)));
        }
        let block = Arc::new(block);
        if let Some(c) = cache.filter(|_| fill) {
            c.insert(key, block.clone());
        }
        Ok(block)
    }

    fn child(&self, c: &Cursor) -> KsResult<Handle> {
        c.put_bytes()
            .and_then(Handle::from_bytes)
            .ok_or_else(|| self.corrupt("index entry isn't a handle".into()))
    }

    /// How many of the run's entries have keys below `key`, read through one block per level.
    fn rank(&self, key: &[u8], cache: &Cache, counts: &ReadCounts) -> KsResult<u64> {
        let mut below = 0;
        let mut block = self.top.clone();
        for level in (0..self.levels).rev() {
            let mut c = Cursor::first(block).map_err(|e| self.corrupt(e))?;
            let mut into = None;
            while c.valid {
                let child = c
                    .put_bytes()
                    .and_then(Child::parse)
                    .ok_or_else(|| self.corrupt("index entry isn't a handle".into()))?;
                if c.key.as_slice() >= key {
                    into = Some(child.at);
                    break;
                }
                below += child.entries;
                c.advance().map_err(|e| self.corrupt(e))?;
            }
            let Some(h) = into else { return Ok(below) };
            let kind = if level == 0 { KIND_DATA } else { KIND_INDEX };
            block = self.read_block(h, kind, Some(cache), Some(counts))?;
        }
        let mut c = Cursor::first(block).map_err(|e| self.corrupt(e))?;
        while c.valid && c.key.as_slice() < key {
            below += 1;
            c.advance().map_err(|e| self.corrupt(e))?;
        }
        Ok(below)
    }

    /// The number of the run's entries in `[lo, hi)`, deletions and entries newer runs hide included.
    pub fn estimate(
        &self,
        lo: &[u8],
        hi: &[u8],
        cache: &Cache,
        counts: &ReadCounts,
    ) -> KsResult<f64> {
        if lo >= hi || !self.may_hold(lo, hi) {
            return Ok(0.0);
        }
        let to = if hi > self.max_key.as_slice() {
            self.entries
        } else {
            self.rank(hi, cache, counts)?
        };
        let from = if lo <= self.min_key.as_slice() {
            0
        } else {
            self.rank(lo, cache, counts)?
        };
        Ok(to.saturating_sub(from) as f64)
    }

    /// The data block that may hold `key`, from a leaf index block positioned at its entry; `None` when the
    /// entry's filter says the block doesn't hold it.
    fn filtered_child(&self, index: &Block, at: usize, key: &[u8]) -> KsResult<Option<Handle>> {
        let c = index
            .put_bytes(at)
            .and_then(Child::parse)
            .ok_or_else(|| self.corrupt("index entry isn't a handle".into()))?;
        Ok(filter::may_hold(c.filter, key).then_some(c.at))
    }

    /// The value of `key`, whose prefix is `prefix`. A data block it reads from the file goes into the cache when
    /// `fill`.
    pub fn get(
        &self,
        key: &[u8],
        prefix: Option<&[u8]>,
        cache: &Cache,
        counts: &ReadCounts,
        fill: bool,
    ) -> KsResult<Option<Val>> {
        match self.locate_filling(key, prefix, cache, counts, fill)? {
            Some((block, at)) => Ok(Some(block.value(at).map_err(|e| self.corrupt(e))?)),
            None => Ok(None),
        }
    }

    /// The data block holding `key`, whose prefix is `prefix`, and where in it the key's entry is. A run with a
    /// prefix filter keeps a key with a prefix out of its block's filter, so the prefix filter stands for it.
    pub fn locate(
        &self,
        key: &[u8],
        prefix: Option<&[u8]>,
        cache: &Cache,
        counts: &ReadCounts,
    ) -> KsResult<Option<(Arc<Block>, usize)>> {
        self.locate_filling(key, prefix, cache, counts, true)
    }

    fn locate_filling(
        &self,
        key: &[u8],
        prefix: Option<&[u8]>,
        cache: &Cache,
        counts: &ReadCounts,
        fill: bool,
    ) -> KsResult<Option<(Arc<Block>, usize)>> {
        if !self.may_hold_key(key) {
            return Ok(None);
        }
        let by_prefix = self.filters.is_some() && prefix.is_some();
        if let Some(p) = prefix.filter(|_| by_prefix)
            && !self.may_hold_prefix(p, cache, counts)?
        {
            return Ok(None);
        }
        SEEK_KEY.with_borrow_mut(|k| {
            let mut block = self.top.clone();
            for level in (0..self.levels).rev() {
                let Some(at) = block.seek_at_least(key, k).map_err(|e| self.corrupt(e))? else {
                    return Ok(None);
                };
                let h = if level == 0 && !by_prefix {
                    match self.filtered_child(&block, at, key)? {
                        Some(h) => h,
                        None => return Ok(None),
                    }
                } else {
                    block
                        .put_bytes(at)
                        .and_then(Handle::from_bytes)
                        .ok_or_else(|| self.corrupt("index entry isn't a handle".into()))?
                };
                let kind = if level == 0 { KIND_DATA } else { KIND_INDEX };
                block = self.read_block_filling(h, kind, Some(cache), Some(counts), fill || level > 0)?;
            }
            match block.seek_at_least(key, k).map_err(|e| self.corrupt(e))? {
                Some(at) if k.as_slice() == key => Ok(Some((block, at))),
                _ => Ok(None),
            }
        })
    }
}

/// A walk through every block of a run under its top block, each read and checked as the walk reaches it:
/// an index block before the blocks under it. It holds one block per level.
pub struct BlockWalk {
    run: Arc<Run>,
    stack: Vec<Cursor>,
}

impl BlockWalk {
    pub fn new(run: Arc<Run>) -> KsResult<BlockWalk> {
        let top = Cursor::first(run.top.clone()).map_err(|e| run.corrupt(e))?;
        Ok(BlockWalk {
            run,
            stack: vec![top],
        })
    }

    pub fn step(&mut self) -> KsResult<Option<(Handle, u8)>> {
        loop {
            let Some(c) = self.stack.last_mut() else {
                return Ok(None);
            };
            if !c.valid {
                self.stack.pop();
                if let Some(p) = self.stack.last_mut() {
                    p.advance().map_err(|e| self.run.corrupt(e))?;
                }
                continue;
            }
            let h = self.run.child(c)?;
            let level = self.run.levels as usize - self.stack.len();
            if level == 0 {
                self.run.read_block(h, KIND_DATA, None, None)?;
                self.stack.last_mut().unwrap().advance().map_err(|e| self.run.corrupt(e))?;
                return Ok(Some((h, KIND_DATA)));
            }
            let b = self.run.read_block(h, KIND_INDEX, None, None)?;
            self.stack.push(Cursor::first(b).map_err(|e| self.run.corrupt(e))?);
            return Ok(Some((h, KIND_INDEX)));
        }
    }
}

#[cfg(test)]
impl Run {
    /// Damages the content of the block at `h` in `bytes`, a copy of this run's file, and seals it again, so
    /// that what reads it gets past its check.
    pub(super) fn damage_sealed(&self, bytes: &mut [u8], h: Handle, flip: impl FnOnce(&mut Vec<u8>)) {
        let (from, to) = (h.offset as usize, (h.offset + h.len) as usize);
        let unit = &bytes[from..to];
        let flags = unit[unit.len() - 1];
        let mut body = unit[..unit.len() - 1 - self.seal.overhead()].to_vec();
        let len = body.len();
        flip(&mut body);
        body.resize(len, 0);
        self.seal.seal(&self.nonce, h.offset, &[flags], &mut body);
        body.push(flags);
        bytes[from..to].copy_from_slice(&body);
    }
}

fn empty_index() -> Block {
    Block::parse(BlockBuilder::default().finish(KIND_INDEX)).expect("an empty index block parses")
}

thread_local! {
    static SEEK_KEY: std::cell::RefCell<Vec<u8>> = const { std::cell::RefCell::new(Vec::new()) };
}

pub trait Source {
    fn key(&self) -> Option<&[u8]>;
    fn val(&self) -> KsResult<Val>;
    /// The current entry's bytes in place, when it is a put.
    fn put_bytes(&self) -> Option<&[u8]> {
        None
    }
    fn advance(&mut self) -> KsResult<()>;

    /// The largest rank this source can still hold up to and including some key, and that key; `None` when
    /// the source can't tell.
    fn bound(&self) -> Option<(Option<u32>, &[u8])> {
        None
    }

    /// The furthest key up to which nothing this source still holds ranks above `max`; `None` when the
    /// source can't tell or its next entries may.
    fn reach(&self, max: u32) -> KsResult<Option<Vec<u8>>> {
        let _ = max;
        Ok(None)
    }

    fn seek(&mut self, target: &[u8]) -> KsResult<()> {
        while self.key().is_some_and(|k| k < target) {
            self.advance()?;
        }
        Ok(())
    }
}

pub struct RunIter<'a> {
    run: Arc<Run>,
    cache: Option<&'a Cache>,
    counts: Option<&'a ReadCounts>,
    path: Vec<Cursor>,
}

impl<'a> RunIter<'a> {
    pub fn new(
        run: Arc<Run>,
        from: &[u8],
        cache: Option<&'a Cache>,
        counts: Option<&'a ReadCounts>,
    ) -> KsResult<RunIter<'a>> {
        let mut it = RunIter {
            path: Vec::with_capacity(run.levels as usize + 1),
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
    fn reach(&self, max: u32) -> KsResult<Option<Vec<u8>>> {
        let leaf = self.run.levels as usize - 1;
        let mut reached = None;
        for level in (0..=leaf).rev() {
            let Some(c) = self.path.get(level).filter(|c| c.valid) else {
                return Ok(reached);
            };
            let mut c = c.clone();
            if level < leaf {
                c.advance().map_err(|e| self.run.corrupt(e))?;
            }
            while c.valid {
                let child = c
                    .put_bytes()
                    .and_then(Child::parse)
                    .ok_or_else(|| self.run.corrupt("index entry isn't a handle".into()))?;
                if child.rank.is_some_and(|r| r > max) {
                    return Ok(reached);
                }
                reached = Some(c.key.clone());
                c.advance().map_err(|e| self.run.corrupt(e))?;
            }
        }
        Ok(reached)
    }

    fn bound(&self) -> Option<(Option<u32>, &[u8])> {
        let leaf = self.path.get(self.run.levels as usize - 1).filter(|c| c.valid)?;
        let child = leaf.put_bytes().and_then(Child::parse)?;
        Some((child.rank, leaf.key.as_slice()))
    }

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

    fn put_bytes(&self) -> Option<&[u8]> {
        self.path.last()?.put_bytes()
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
    cache: Option<&'a Cache>,
    counts: Option<&'a ReadCounts>,
    start: Vec<u8>,
    path: Vec<RevCursor>,
}

impl<'a> RunRevIter<'a> {
    pub fn new(
        run: Arc<Run>,
        before: &[u8],
        start: &[u8],
        cache: Option<&'a Cache>,
        counts: Option<&'a ReadCounts>,
    ) -> KsResult<RunRevIter<'a>> {
        let mut it = RunRevIter {
            path: Vec::with_capacity(run.levels as usize + 1),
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

    fn put_bytes(&self) -> Option<&[u8]> {
        self.path.last()?.put_bytes()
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
    /// The largest rank from each entry on.
    ranks: Vec<Option<u32>>,
}

impl VecSource {
    pub fn new(entries: Vec<(Vec<u8>, Val)>) -> VecSource {
        let mut ranks = vec![None; entries.len()];
        let mut max = None;
        for (i, (_, v)) in entries.iter().enumerate().rev() {
            max = max.max(v.rank());
            ranks[i] = max;
        }
        VecSource {
            entries,
            at: 0,
            ranks,
        }
    }
}

impl Source for VecSource {
    fn reach(&self, max: u32) -> KsResult<Option<Vec<u8>>> {
        let mut reached = None;
        for (k, v) in &self.entries[self.at.min(self.entries.len())..] {
            if v.rank().is_some_and(|r| r > max) {
                break;
            }
            reached = Some(k);
        }
        Ok(reached.cloned())
    }

    fn bound(&self) -> Option<(Option<u32>, &[u8])> {
        let last = self.entries.last()?;
        (self.at < self.entries.len()).then(|| (self.ranks[self.at], last.0.as_slice()))
    }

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

    /// The largest rank any source can still hold up to and including the returned key: the smallest key
    /// any source bounds itself to. `None` when a source can't tell.
    pub fn bound(&mut self) -> Option<(Option<u32>, Vec<u8>)> {
        self.start();
        let mut rank = None;
        let mut upto: Option<&[u8]> = None;
        for s in &self.sources {
            if s.key().is_none() {
                continue;
            }
            let (r, k) = s.bound()?;
            rank = rank.max(r);
            upto = Some(upto.map_or(k, |u| u.min(k)));
        }
        Some((rank, upto?.to_vec()))
    }

    /// The furthest key up to which no source still holds an entry ranked above `max`: the nearest any
    /// source reaches. `None` when a source can't tell.
    pub fn reach(&mut self, max: u32) -> KsResult<Option<Vec<u8>>> {
        self.start();
        let mut upto: Option<Vec<u8>> = None;
        for s in &self.sources {
            if s.key().is_none() {
                continue;
            }
            let Some(k) = s.reach(max)? else {
                return Ok(None);
            };
            upto = Some(match upto {
                Some(u) if u <= k => u,
                _ => k,
            });
        }
        Ok(upto)
    }

    pub fn next_entry(&mut self) -> KsResult<Option<(Vec<u8>, Val)>> {
        Ok(self.next_counted()?.map(|(k, v, _)| (k, v)))
    }

    /// The next key, its folded value, and the `entry_size` of the entries folding it dropped that dead-space
    /// counting counted: those under the newest entry that isn't an operand, and that entry when it is a
    /// deletion operands fold into.
    pub fn next_counted(&mut self) -> KsResult<Option<(Vec<u8>, Val, u64)>> {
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
        let dropped = match vals.iter().position(|v| !v.is_partial()) {
            Some(j) => {
                let folded_del = if j > 0 && vals[j] == Val::Del {
                    entry_size(&key, &vals[j])
                } else {
                    0
                };
                folded_del + vals[j + 1..].iter().map(|v| entry_size(&key, v)).sum::<u64>()
            }
            None => 0,
        };
        let v = super::val::fold(&key, vals).unwrap();
        Ok(Some((key, v, dropped)))
    }
}

/// Gives a finished run new flushes and coverage: a new summary and footer go after the old ones, which nothing
/// reads again.
pub fn restamp(path: &Path, seal: &Seal, covered: u64, lo: u64, hi: u64) -> KsResult<()> {
    let corrupt = |why: &str| KsError::Corrupt {
        file: path.display().to_string(),
        why: why.into(),
    };
    let file = OpenOptions::new().read(true).write(true).open(path)?;
    let bytes = file.metadata()?.len();
    if bytes < (HEADER_LEN + FOOTER) as u64 {
        return Err(corrupt("shorter than a header and a footer"));
    }
    let mut h = [0u8; HEADER_LEN];
    read_exact_at(&file, &mut h, 0)?;
    let nonce = seal.read_header(FileKind::Run, &h).map_err(|e| corrupt(&e))?;
    let mut f = [0u8; FOOTER];
    read_exact_at(&file, &mut f, bytes - FOOTER as u64)?;
    let at = parse_footer(&nonce, &f).ok_or_else(|| corrupt("footer doesn't check out"))?;
    let mut buf = vec![0; at.len as usize];
    read_exact_at(&file, &mut buf, at.offset)?;
    let mut meta = open_block(seal, &nonce, at.offset, buf)
        .ok()
        .and_then(|b| Meta::parse(&b))
        .ok_or_else(|| corrupt("its summary doesn't check out"))?;
    (meta.covered, meta.lo, meta.hi) = (covered, lo, hi);
    let unit = seal_block(seal, &nonce, bytes, meta.payload());
    let mut tail = unit.clone();
    tail.extend_from_slice(&footer(
        &nonce,
        Handle {
            offset: bytes,
            len: unit.len() as u64,
        },
    ));
    write_at(path, &file, &tail, bytes)?;
    crate::faults::op(crate::faults::Op::Sync, path)?;
    file.sync_data()?;
    Ok(())
}

fn write_at(path: &Path, file: &File, bytes: &[u8], offset: u64) -> io::Result<()> {
    let n = match crate::faults::write(path, offset, bytes.len())? {
        None => bytes.len(),
        Some(n) => n,
    };
    #[cfg(unix)]
    std::os::unix::fs::FileExt::write_all_at(file, &bytes[..n], offset)?;
    #[cfg(not(unix))]
    {
        use std::io::{Seek, SeekFrom};
        let mut w = file;
        w.seek(SeekFrom::Start(offset))?;
        w.write_all(&bytes[..n])?;
    }
    if n < bytes.len() {
        return Err(crate::faults::torn());
    }
    Ok(())
}

pub struct RunWriter {
    out: RunOut,
    path: Option<PathBuf>,
    seal: Arc<Seal>,
    nonce: Nonce,
    offset: u64,
    block_size: usize,
    data: BlockBuilder,
    filter: FilterBuilder,
    index: Vec<(BlockBuilder, u64, Option<u32>)>,
    block_entries: u64,
    block_rank: Option<u32>,
    entries: u64,
    dels: u64,
    held: u64,
    dead: u64,
    min_key: Option<Vec<u8>>,
    prefixes: Option<Prefixes>,
}

/// A run's prefix filter as it is written: the block being filled, and the index of those written.
struct Prefixes {
    prefix: Prefix,
    block: FilterBuilder,
    last: Vec<u8>,
    count: u64,
    bytes: u64,
    index: BlockBuilder,
}

enum RunOut {
    File(BufWriter<File>),
    Memory(Vec<u8>),
}

impl RunWriter {
    pub fn create(path: &Path, block_size: usize, seal: &Arc<Seal>) -> io::Result<RunWriter> {
        let file = OpenOptions::new().write(true).create_new(true).open(path)?;
        let mut w = RunWriter::to(
            RunOut::File(BufWriter::with_capacity(1 << 20, file)),
            block_size,
            seal,
        )?;
        w.path = Some(path.to_path_buf());
        w.header()?;
        Ok(w)
    }

    pub fn in_memory(block_size: usize, seal: &Arc<Seal>) -> RunWriter {
        let mut w = RunWriter::to(RunOut::Memory(Vec::new()), block_size, seal)
            .expect("a run in memory needs no file");
        w.header().expect("a run in memory takes any write");
        w
    }

    fn to(out: RunOut, block_size: usize, seal: &Arc<Seal>) -> io::Result<RunWriter> {
        Ok(RunWriter {
            out,
            path: None,
            seal: seal.clone(),
            nonce: [0; 16],
            offset: 0,
            block_size,
            data: BlockBuilder::default(),
            filter: FilterBuilder::default(),
            index: Vec::new(),
            block_entries: 0,
            block_rank: None,
            entries: 0,
            dels: 0,
            held: 0,
            dead: 0,
            min_key: None,
            prefixes: None,
        })
    }

    /// Keeps a filter of the prefixes of the keys added; a key with a prefix is then left out of its block's
    /// filter.
    pub fn filter_prefixes(&mut self, prefix: Prefix) {
        self.prefixes = Some(Prefixes {
            prefix,
            block: FilterBuilder::prefixes(),
            last: Vec::new(),
            count: 0,
            bytes: 0,
            index: BlockBuilder::default(),
        });
    }

    /// Writes the prefix filter's block being filled, and its entry in their index.
    fn flush_prefixes(&mut self) -> io::Result<()> {
        let mut px = self.prefixes.take().expect("a prefix filter being written");
        let mut body = Vec::new();
        px.block.finish(&mut body);
        let unit = seal_as(&self.seal, &self.nonce, self.offset, Block::unit(body, KIND_FILTER), 0);
        let h = self.write_unit(unit);
        if let Ok(h) = &h {
            px.bytes += h.len;
            let mut v = Vec::new();
            h.put(&mut v);
            px.index.add(&px.last, &Val::Put(v));
        }
        self.prefixes = Some(px);
        h.map(|_| ())
    }

    fn header(&mut self) -> io::Result<()> {
        let (nonce, h) = self.seal.header(FileKind::Run)?;
        self.nonce = nonce;
        self.write(&h)
    }

    pub fn entries(&self) -> u64 {
        self.entries
    }

    pub fn held(&self) -> u64 {
        self.held
    }

    /// Records how much of what this run and older ones hold a merge of every run would drop.
    pub fn set_dead(&mut self, bytes: u64) {
        self.dead = bytes;
    }

    pub fn offset(&self) -> u64 {
        self.offset
    }

    fn write(&mut self, bytes: &[u8]) -> io::Result<()> {
        match &mut self.out {
            RunOut::File(out) => {
                if let Some(path) = &self.path
                    && let Some(n) = crate::faults::write(path, self.offset, bytes.len())?
                {
                    out.write_all(&bytes[..n])?;
                    out.flush()?;
                    return Err(crate::faults::torn());
                }
                out.write_all(bytes)?
            }
            RunOut::Memory(out) => out.extend_from_slice(bytes),
        }
        self.offset += bytes.len() as u64;
        Ok(())
    }

    fn write_block(&mut self, payload: Vec<u8>) -> io::Result<Handle> {
        let unit = seal_block(&self.seal, &self.nonce, self.offset, payload);
        self.write_unit(unit)
    }

    fn write_unit(&mut self, unit: Vec<u8>) -> io::Result<Handle> {
        let h = Handle {
            offset: self.offset,
            len: unit.len() as u64,
        };
        self.write(&unit)?;
        Ok(h)
    }

    fn push_index(
        &mut self,
        level: usize,
        key: &[u8],
        value: Vec<u8>,
        entries: u64,
        rank: Option<u32>,
    ) -> io::Result<()> {
        if self.index.len() == level {
            self.index.push((BlockBuilder::default(), 0, None));
        }
        let b = &self.index[level].0;
        if b.len() >= 2 && b.size() + key.len() + value.len() + 16 > self.block_size {
            self.flush_index(level)?;
        }
        let (b, under, max) = &mut self.index[level];
        b.add(key, &Val::Put(value));
        *under += entries;
        *max = (*max).max(rank);
        Ok(())
    }

    fn flush_index(&mut self, level: usize) -> io::Result<()> {
        let last = self.index[level].0.last_key().to_vec();
        let payload = self.index[level].0.finish(KIND_INDEX);
        let entries = std::mem::take(&mut self.index[level].1);
        let rank = self.index[level].2.take();
        let h = self.write_block(payload)?;
        let mut v = Vec::new();
        put_child(&mut v, h, entries, rank);
        self.push_index(level + 1, &last, v, entries, rank)
    }

    fn flush_data(&mut self) -> io::Result<()> {
        let last = self.data.last_key().to_vec();
        let payload = self.data.finish(KIND_DATA);
        let entries = std::mem::take(&mut self.block_entries);
        let rank = self.block_rank.take();
        let h = self.write_block(payload)?;
        let mut v = Vec::new();
        put_child(&mut v, h, entries, rank);
        self.filter.finish(&mut v);
        self.push_index(0, &last, v, entries, rank)
    }

    pub fn add(&mut self, key: &[u8], val: &Val) -> io::Result<()> {
        if !self.data.is_empty()
            && self.data.size() + key.len() + val.payload_len() + 24 > self.block_size
        {
            self.flush_data()?;
        }
        if self.min_key.is_none() {
            self.min_key = Some(key.to_vec());
        }
        self.data.add(key, val);
        match self.prefixes.as_ref().and_then(|px| px.prefix.of(key)) {
            None => self.filter.add(key),
            Some(p) => {
                let px = self.prefixes.as_ref().unwrap();
                if px.count == 0 || px.last != p {
                    if px.block.len() == PREFIXES_PER_BLOCK {
                        self.flush_prefixes()?;
                    }
                    let px = self.prefixes.as_mut().unwrap();
                    px.block.add(p);
                    px.last.clear();
                    px.last.extend_from_slice(p);
                    px.count += 1;
                }
            }
        }
        self.block_entries += 1;
        self.block_rank = self.block_rank.max(val.rank());
        self.entries += 1;
        self.held += entry_size(key, val);
        if matches!(val, Val::Del) {
            self.dels += 1;
        }
        Ok(())
    }

    fn close(&mut self, covered: u64, lo: u64, hi: u64) -> io::Result<()> {
        let max_key = self.data.last_key().to_vec();
        if !self.data.is_empty() {
            self.flush_data()?;
        }
        if self.index.is_empty() {
            self.index.push((BlockBuilder::default(), 0, None));
        }
        let mut level = 0;
        while level + 1 < self.index.len() {
            if !self.index[level].0.is_empty() {
                self.flush_index(level)?;
            }
            level += 1;
        }
        let top_payload = self.index[level].0.finish(KIND_INDEX);
        let top = self.write_block(top_payload)?;
        let (mut prefixes, mut filter_bytes, mut filter) = (0, 0, None);
        if self.prefixes.as_ref().is_some_and(|px| !px.block.is_empty()) {
            self.flush_prefixes()?;
        }
        if let Some(mut px) = self.prefixes.take() {
            (prefixes, filter_bytes) = (px.count, px.bytes);
            filter = Some(self.write_block(px.index.finish(KIND_INDEX))?);
        }
        let meta = Meta {
            covered,
            lo,
            hi,
            entries: self.entries,
            dels: self.dels,
            held: self.held,
            dead: self.dead,
            levels: self.index.len() as u32,
            top,
            min_key: self.min_key.clone().unwrap_or_default(),
            max_key,
            prefixes,
            filter_bytes,
            filter,
        };
        let at = self.write_block(meta.payload())?;
        let f = footer(&self.nonce, at);
        self.write(&f)
    }

    pub fn finish(self, covered: u64, lo: u64, hi: u64) -> io::Result<u64> {
        self.finish_file(covered, lo, hi, true)
    }

    /// Finishes a run that is synced later, when it is published.
    pub fn finish_unsynced(self) -> io::Result<u64> {
        self.finish_file(0, 0, 0, false)
    }

    fn finish_file(mut self, covered: u64, lo: u64, hi: u64, sync: bool) -> io::Result<u64> {
        self.close(covered, lo, hi)?;
        match self.out {
            RunOut::File(out) => {
                let file = out.into_inner().map_err(|e| e.into_error())?;
                if sync {
                    if let Some(path) = &self.path {
                        crate::faults::op(crate::faults::Op::Sync, path)?;
                    }
                    file.sync_data()?
                }
            }
            RunOut::Memory(_) => return Err(io::Error::other("a run in memory has no file")),
        }
        Ok(self.offset)
    }

    pub fn finish_in_memory(mut self, covered: u64, lo: u64, hi: u64) -> io::Result<Vec<u8>> {
        self.close(covered, lo, hi)?;
        match self.out {
            RunOut::Memory(bytes) => Ok(bytes),
            RunOut::File(_) => Err(io::Error::other("a run written to a file isn't in memory")),
        }
    }
}

#[cfg(test)]
mod writer_tests {
    use super::*;

    fn plain() -> Arc<Seal> {
        Arc::new(Seal::plain())
    }

    #[test]
    fn a_get_of_a_key_a_block_lacks_reads_no_data_block() {
        let mut writer = RunWriter::in_memory(256, &plain());
        let mine: Vec<Vec<u8>> = (0..400u32).map(|i| (i * 2).to_be_bytes().to_vec()).collect();
        for k in &mine {
            writer.add(k, &Val::Add(1)).unwrap();
        }
        let bytes = writer.finish_in_memory(0, 0, 0).unwrap();
        let run = Run::in_memory(Path::new("filtered.run"), bytes, 0, 0, &plain()).unwrap();
        let cache = Cache::new(1 << 20);
        for k in &mine {
            assert_eq!(run.get(k, None, &cache, &ReadCounts::default(), true).unwrap(), Some(Val::Add(1)));
        }
        let counts = ReadCounts::default();
        let mut found = 0;
        for i in 0..400u32 {
            found += usize::from(run.get(&(i * 2 + 1).to_be_bytes(), None, &cache, &counts, true).unwrap().is_some());
        }
        assert_eq!(found, 0);
        let data_reads = counts.blocks.load(Ordering::Relaxed) - 400 * u64::from(run.levels - 1);
        assert!(data_reads < 400 / 20, "{data_reads} of 400 absent keys read a data block");
        for (from, to) in [(&[0u8, 0, 3, 32][..], &[0u8, 0, 4, 0][..]), (&[9, 0, 0, 0], &[9, 9])] {
            assert!(!run.may_hold(from, to), "{from:?}..{to:?}");
        }
        assert!(run.may_hold(&[0, 0, 0, 3], &[0, 0, 0, 4]));
    }

    #[test]
    fn oversized_index_keys_finish_and_remain_seekable() {
        for count in [1u32, 2, 3, 17, 64] {
            let keys: Vec<_> = (0..count)
                .map(|i| {
                    let mut key = i.to_be_bytes().to_vec();
                    key.extend(vec![b'x'; 1024]);
                    key
                })
                .collect();
            let mut writer = RunWriter::in_memory(256, &plain());
            for key in &keys {
                writer.add(key, &Val::Add(1)).unwrap();
                assert!(writer.index.len() <= 7);
            }
            let bytes = writer.finish_in_memory(0, 0, 0).unwrap();
            assert!(bytes.len() < (count as usize + 1) * 4096);
            let run =
                Arc::new(Run::in_memory(Path::new("synthetic.run"), bytes, 0, 0, &plain()).unwrap());
            for key in &keys {
                let mut it = RunIter::new(run.clone(), key, None, None).unwrap();
                assert_eq!(it.key(), Some(key.as_slice()));
                it.advance().unwrap();
            }
        }
    }

    #[test]
    fn repetitive_blocks_are_stored_compressed_and_read_back() {
        let mut plainer = RunWriter::in_memory(4096, &plain());
        let mut keys = Vec::new();
        for i in 0..2000u32 {
            let k = format!("key-{i:08}").into_bytes();
            plainer.add(&k, &Val::Put(b"the same words again and again ".repeat(3))).unwrap();
            keys.push(k);
        }
        let bytes = plainer.finish_in_memory(0, 0, 0).unwrap();
        let raw: usize = keys.iter().map(|k| k.len() + 93).sum();
        assert!(bytes.len() < raw / 4, "{} bytes for {raw} raw", bytes.len());
        let run = Run::in_memory(Path::new("packed.run"), bytes, 0, 0, &plain()).unwrap();
        let cache = Cache::new(1 << 20);
        for k in &keys {
            assert!(run.get(k, None, &cache, &ReadCounts::default(), true).unwrap().is_some());
        }
    }
}
