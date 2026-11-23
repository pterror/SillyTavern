//! The record log: files of items in blocks, appended in groups that are whole or not there at all.
//!
//! A file starts with a header, then holds groups: items, then a trailer whose crc covers every byte of the
//! group, seeded with the file's nonce and the group's start. No item crosses a block boundary, so a block, the
//! unit a point read reads, is checked by itself. A record is laid out as pieces, consecutive items of one group,
//! each sealed: its head, holding as much of it as the head's block has room for, then a piece filling each block
//! after, the last holding what is left. A writer appends to a file only in the session that created it.

use std::fs::File;
use std::io;
use std::path::Path;

use crate::seal::{FileKind, HEADER_LEN, Nonce, Seal};
use crate::varint::{VarintError, get_uvarint, put_uvarint, uvarint_len};

/// Bits of a log location that hold the offset in its file; the rest name the file.
pub const FILE_SHIFT: u32 = 40;

pub const PAD: u8 = 0x00;
pub const TRAILER: u8 = 0x01;
/// A record's head, as its commit wrote it, as cleaning copied it, and joined to the commit of the record before it.
const HEAD: u8 = 0x02;
const MOVED: u8 = 0x03;
const JOINED: u8 = 0x09;
const CLEANED: u8 = 0x04;
const SKIP: u8 = 0x05;
const REMOVED: u8 = 0x06;
/// A piece of a record after its head.
const PIECE: u8 = 0x07;
pub const TRAILER_LEN: usize = 5;
const SKIP_LEN: usize = 9;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LogConfig {
    pub block_size: u64,
    pub file_target: u64,
}

impl Default for LogConfig {
    fn default() -> Self {
        LogConfig {
            block_size: 4 << 10,
            file_target: 16 << 20,
        }
    }
}

pub fn location(file: u64, offset: u64) -> u64 {
    (file << FILE_SHIFT) | offset
}

pub fn split(loc: u64) -> (u64, u64) {
    (loc >> FILE_SHIFT, loc & ((1 << FILE_SHIFT) - 1))
}

pub fn file_name(file: u64) -> String {
    format!("log-{file:016x}.log")
}

pub fn parse_file_name(name: &str) -> Option<u64> {
    let hex = name.strip_prefix("log-")?.strip_suffix(".log")?;
    let file = u64::from_str_radix(hex, 16).ok()?;
    (file_name(file) == name && file < 1 << (64 - FILE_SHIFT)).then_some(file)
}

/// The largest group a file can hold.
pub fn max_group(cfg: &LogConfig) -> u64 {
    (1u64 << FILE_SHIFT) - cfg.file_target - cfg.block_size
}

pub fn block_start(block: u64, offset: u64) -> u64 {
    offset - offset % block
}

/// Where an item of `len` bytes goes at `offset`: there, or at the next block when it would cross into it.
fn place(block: u64, offset: u64, len: u64) -> u64 {
    let in_block = offset % block;
    if in_block != 0 && in_block + len > block {
        block_start(block, offset) + block
    } else {
        offset
    }
}

/// Where the item after one at `[start, end)` begins: right after it, or at the next block when it ran into
/// blocks of its own.
fn after(block: u64, start: u64, end: u64) -> u64 {
    if end.is_multiple_of(block) || block_start(block, start) == block_start(block, end - 1) {
        end
    } else {
        block_start(block, end - 1) + block
    }
}

fn group_seed(nonce: &Nonce, offset: u64) -> u32 {
    crc32c::crc32c_append(crc32c::crc32c(nonce), &offset.to_le_bytes())
}

fn zigzag(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
}

fn unzigzag(v: u64) -> i64 {
    ((v >> 1) as i64) ^ -((v & 1) as i64)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Item {
    /// A record's first piece: the first position the record holds (the next one given, for a record of none),
    /// which of the records starting there it is, and how many positions it holds; `joined` when it is of the
    /// commit of the record before it, `moved` when cleaning copied it here from an older file (never both: a copy
    /// is no commit's); `last` when it is the record's only piece.
    Head {
        pos: u64,
        nth: u32,
        count: u64,
        joined: bool,
        moved: bool,
        last: bool,
        payload: Vec<u8>,
    },
    /// A later piece of the record at `pos`, starting its block.
    Piece { pos: u64, last: bool, payload: Vec<u8> },
    /// Cleaning moved what lived of `file`.
    Cleaned { file: u64 },
    /// A cleaned file was removed.
    Removed { file: u64 },
}

/// The fields of a record's head besides its payload.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Head {
    pub pos: u64,
    pub nth: u32,
    pub count: u64,
    pub joined: bool,
    pub moved: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScanError {
    /// The bytes end inside an item.
    Cut,
    /// The bytes aren't items, or an item fails its check.
    Damaged(String),
}

/// What one step of a scan found at an offset.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Found {
    Item(Item),
    /// A group ended; whether its trailer checks out.
    Trailer(bool),
    /// The rest of the block, or a range a failed group left, holds nothing.
    Gap,
}

/// Lays out groups of items at the end of a log file. Bytes are kept as runs at their offsets until the
/// writer takes them.
pub struct Layout {
    block: u64,
    pub file: u64,
    nonce: Nonce,
    offset: u64,
    prev: u64,
    crc: u32,
    runs: Vec<(u64, Vec<u8>)>,
    /// The furthest byte taken for writing; nothing laid out goes below it again.
    written: u64,
    /// Where the group being laid out begins.
    start: u64,
}

#[derive(Clone, Copy)]
pub struct Mark {
    offset: u64,
    prev: u64,
    crc: u32,
    runs: usize,
    last_run: Option<usize>,
}

/// The bytes of a record piece's head after its position: whether it is the record's last piece.
const PIECE_FIELDS: usize = 1;

fn head_fields(h: &Head, last: bool) -> Vec<u8> {
    let mut f = Vec::new();
    put_uvarint(&mut f, u64::from(h.nth));
    put_uvarint(&mut f, h.count);
    f.push(u8::from(last));
    f
}

/// The most bytes of body an item can hold in `space` bytes: its head, of `fields` bytes besides its tag, its
/// position's `delta` and its length, its body and its seal's `overhead`.
fn body_room(space: u64, delta: u64, fields: usize, overhead: usize) -> Option<usize> {
    let fixed = 1 + uvarint_len(zigzag(delta as i64)) + fields + overhead;
    let space = usize::try_from(space).ok()?.checked_sub(fixed)?;
    (1..=10).find_map(|v| space.checked_sub(v).filter(|&l| uvarint_len(l as u64) <= v))
}

/// How many bytes of a record at `pos` a piece starting a block holds when it is full.
pub fn piece_room(cfg: &LogConfig, seal: &Seal, pos: u64) -> usize {
    body_room(cfg.block_size, pos, PIECE_FIELDS, seal.overhead()).expect("a block holds a piece")
}

/// Where byte `x` of the record whose head is at `head_at`, holding `head_len` bytes of it, is: the block whose
/// piece holds it, and how far into that piece.
pub fn locate(cfg: &LogConfig, seal: &Seal, pos: u64, head_at: u64, head_len: usize, x: u64) -> (u64, u64) {
    let first = block_start(cfg.block_size, head_at);
    let head_len = head_len as u64;
    if x < head_len {
        return (first, x);
    }
    let room = piece_room(cfg, seal, pos) as u64;
    let k = (x - head_len) / room;
    (first + (k + 1) * cfg.block_size, (x - head_len) % room)
}

impl Layout {
    /// A layout continuing after a group ended at `offset` of `file`, or a new file's when `offset` is 0.
    pub fn new(cfg: &LogConfig, file: u64, nonce: Nonce, offset: u64) -> Layout {
        let offset = offset.max(HEADER_LEN as u64);
        Layout {
            block: cfg.block_size,
            file,
            nonce,
            offset,
            prev: 0,
            crc: group_seed(&nonce, offset),
            runs: Vec::new(),
            written: offset,
            start: offset,
        }
    }

    pub fn offset(&self) -> u64 {
        self.offset
    }

    pub fn nonce(&self) -> &Nonce {
        &self.nonce
    }

    pub fn mark(&self) -> Mark {
        Mark {
            offset: self.offset,
            prev: self.prev,
            crc: self.crc,
            runs: self.runs.len(),
            last_run: self.runs.last().map(|r| r.1.len()),
        }
    }

    /// Takes back what was laid out since `m`. What was already taken for writing stays on disk, and a skip
    /// over it takes its place, so nothing is ever written twice at one offset.
    pub fn restore(&mut self, m: Mark) {
        self.runs.truncate(m.runs);
        if let (Some(len), Some(last)) = (m.last_run, self.runs.last_mut()) {
            last.1.truncate(len);
        }
        (self.offset, self.prev, self.crc) = (m.offset, m.prev, m.crc);
        if self.written > self.offset {
            let to = block_start(self.block, self.written - 1) + self.block;
            let at = place(self.block, self.offset, SKIP_LEN as u64);
            self.pad_to(at);
            let mut b = vec![SKIP];
            b.extend_from_slice(&to.to_le_bytes());
            self.push(at, &b);
            self.offset = to;
            self.prev = 0;
        }
    }

    fn push(&mut self, at: u64, bytes: &[u8]) {
        self.crc = crc32c::crc32c_append(self.crc, bytes);
        match self.runs.last_mut() {
            Some((start, run)) if *start + run.len() as u64 == at => run.extend_from_slice(bytes),
            _ => self.runs.push((at, bytes.to_vec())),
        }
    }

    fn pad_to(&mut self, at: u64) {
        if at > self.offset {
            self.push(self.offset, &[PAD]);
        }
        self.offset = at;
        if at.is_multiple_of(self.block) {
            self.prev = 0;
        }
    }

    /// Lays out an item at `at`, a place it fits: its tag, its position's delta, `fields`, its body's length, and
    /// its body sealed; returns where it starts.
    fn item_at(&mut self, seal: &Seal, at: u64, tag: u8, pos: u64, fields: &[u8], body: &[u8]) -> u64 {
        self.pad_to(at);
        let mut head = vec![tag];
        put_uvarint(&mut head, zigzag(pos.wrapping_sub(self.prev) as i64));
        head.extend_from_slice(fields);
        put_uvarint(&mut head, body.len() as u64);
        let mut aad = head.clone();
        aad.extend_from_slice(&pos.to_le_bytes());
        let mut sealed = body.to_vec();
        seal.seal(&self.nonce, at, &aad, &mut sealed);
        let mut bytes = head;
        bytes.extend_from_slice(&sealed);
        debug_assert_eq!(block_start(self.block, at), block_start(self.block, at + bytes.len() as u64 - 1));
        self.push(at, &bytes);
        self.prev = pos;
        self.offset = at + bytes.len() as u64;
        if self.offset.is_multiple_of(self.block) {
            self.prev = 0;
        }
        at
    }

    /// Lays out an item smaller than a block, at the next block when the rest of this one can't hold it.
    fn item(&mut self, seal: &Seal, tag: u8, pos: u64, body: &[u8]) -> u64 {
        let len = 1
            + uvarint_len(zigzag(pos.wrapping_sub(self.prev) as i64))
            + uvarint_len(body.len() as u64)
            + body.len()
            + seal.overhead();
        let at = place(self.block, self.offset, len as u64);
        self.item_at(seal, at, tag, pos, &[], body)
    }

    /// Where the next piece of a record at `pos` goes, with `fields` bytes of head besides its position and
    /// length, and how many bytes of the record it holds there: here, unless `fresh` asks for a block of its own
    /// or the rest of this one can't hold at least `want` of them (`want` is 1 at most), else at the next block.
    fn piece_place(&self, seal: &Seal, pos: u64, fields: usize, want: usize, fresh: bool) -> (u64, usize) {
        let end = block_start(self.block, self.offset) + self.block;
        if !self.offset.is_multiple_of(self.block)
            && !fresh
            && let Some(room) = body_room(end - self.offset, pos.wrapping_sub(self.prev), fields, seal.overhead())
            && room >= want
        {
            return (self.offset, room);
        }
        let at = if self.offset.is_multiple_of(self.block) { self.offset } else { end };
        let room = body_room(self.block, pos, fields, seal.overhead()).expect("a block holds a piece");
        (at, room)
    }

    pub fn file_start(&self) -> u64 {
        block_start(self.block, self.offset)
    }

    /// Whether nothing was laid out since the group began, written or not.
    pub fn is_empty(&self) -> bool {
        self.runs.is_empty() && self.offset == self.start
    }

    /// Lays out a cleaning mark; returns where it starts.
    pub fn cleaned(&mut self, seal: &Seal, file: u64) -> u64 {
        let mut body = Vec::new();
        put_uvarint(&mut body, file);
        self.item(seal, CLEANED, 0, &body)
    }

    pub fn removed(&mut self, seal: &Seal, file: u64) -> u64 {
        let mut body = Vec::new();
        put_uvarint(&mut body, file);
        self.item(seal, REMOVED, 0, &body)
    }

    /// Ends the group with its trailer; returns where the next group starts.
    pub fn close(&mut self) -> u64 {
        let at = place(self.block, self.offset, TRAILER_LEN as u64);
        self.pad_to(at);
        let mut b = [TRAILER; TRAILER_LEN];
        b[1..].copy_from_slice(&self.crc.to_le_bytes());
        match self.runs.last_mut() {
            Some((start, run)) if *start + run.len() as u64 == at => run.extend_from_slice(&b),
            _ => self.runs.push((at, b.to_vec())),
        }
        self.offset = after(self.block, at, at + TRAILER_LEN as u64);
        self.prev = 0;
        self.crc = group_seed(&self.nonce, self.offset);
        self.start = self.offset;
        self.offset
    }

    /// The bytes laid out and not yet taken, at their offsets.
    pub fn pending(&self) -> &[(u64, Vec<u8>)] {
        &self.runs
    }

    pub fn pending_bytes(&self) -> usize {
        self.runs.iter().map(|r| r.1.len()).sum()
    }

    /// The bytes laid out and not yet taken, at their offsets.
    pub fn take(&mut self) -> Vec<(u64, Vec<u8>)> {
        let runs = std::mem::take(&mut self.runs);
        if let Some((at, b)) = runs.last() {
            self.written = self.written.max(at + b.len() as u64);
        }
        runs
    }
}

/// A record laid out as its bytes come: its head once the head's block is full, each later piece once its block is,
/// and the last piece when the record ends. It holds at most a block of the record.
pub struct RecordWriter {
    head: Head,
    buf: Vec<u8>,
    /// Where its head was laid out and how many bytes of the record the head holds, once it was.
    head_at: Option<(u64, usize)>,
}

impl RecordWriter {
    pub fn new(head: Head) -> RecordWriter {
        RecordWriter {
            head,
            buf: Vec::new(),
            head_at: None,
        }
    }

    /// The next piece's place and room.
    fn next(&self, l: &Layout, seal: &Seal, want: usize) -> (u64, usize) {
        match self.head_at {
            None => l.piece_place(seal, self.head.pos, head_fields(&self.head, false).len(), want, false),
            Some(_) => l.piece_place(seal, self.head.pos, PIECE_FIELDS, want, true),
        }
    }

    fn lay(&mut self, l: &mut Layout, seal: &Seal, at: u64, n: usize, last: bool) {
        let body: Vec<u8> = self.buf.drain(..n).collect();
        let h = self.head;
        match self.head_at {
            None => {
                let tag = match (h.moved, h.joined) {
                    (true, _) => MOVED,
                    (false, true) => JOINED,
                    (false, false) => HEAD,
                };
                let at = l.item_at(seal, at, tag, h.pos, &head_fields(&h, last), &body);
                self.head_at = Some((at, n));
            }
            Some(_) => {
                l.item_at(seal, at, PIECE, h.pos, &[u8::from(last)], &body);
            }
        }
    }

    /// Takes `bytes` in, laying out each piece they fill.
    pub fn write(&mut self, l: &mut Layout, seal: &Seal, mut bytes: &[u8]) {
        while !bytes.is_empty() {
            let (at, room) = self.next(l, seal, 1);
            let take = (room + 1 - self.buf.len().min(room + 1)).min(bytes.len());
            self.buf.extend_from_slice(&bytes[..take]);
            bytes = &bytes[take..];
            if self.buf.len() > room {
                self.lay(l, seal, at, room, false);
            }
        }
    }

    /// Lays out what is left as the last piece; returns where the head is and how many bytes of the record it holds.
    pub fn finish(mut self, l: &mut Layout, seal: &Seal) -> (u64, usize) {
        let (at, room) = self.next(l, seal, self.buf.len().min(1));
        debug_assert!(self.buf.len() <= room);
        let n = self.buf.len();
        self.lay(l, seal, at, n, true);
        self.head_at.expect("a record laid out has a head")
    }
}

/// Where a scan is: what it needs to go on over other bytes of the same file.
#[derive(Debug, Clone, Copy)]
pub struct ScanState {
    offset: u64,
    prev: u64,
    crc: u32,
    group_start: u64,
}

impl ScanState {
    /// A scan from `at`, a block start or the end of a group.
    pub fn at(nonce: &Nonce, at: u64) -> ScanState {
        let offset = at.max(HEADER_LEN as u64);
        ScanState {
            offset,
            prev: 0,
            crc: group_seed(nonce, offset),
            group_start: offset,
        }
    }

    pub fn offset(&self) -> u64 {
        self.offset
    }
}

/// Reads items from bytes of a log file starting at a block's start (or the file's first item).
pub struct Scanner<'a> {
    block: u64,
    seal: &'a Seal,
    nonce: Nonce,
    bytes: &'a [u8],
    base: u64,
    offset: u64,
    prev: u64,
    crc: u32,
    group_start: u64,
}

impl<'a> Scanner<'a> {
    /// A scanner over `bytes`, which are the file's bytes from `base`, a block start, starting there.
    pub fn new(cfg: &LogConfig, seal: &'a Seal, nonce: Nonce, bytes: &'a [u8], base: u64) -> Scanner<'a> {
        Scanner::resume(cfg, seal, nonce, bytes, base, ScanState::at(&nonce, base))
    }

    /// A scanner going on from `state` over `bytes`, the file's bytes from `base`, which hold its offset.
    pub fn resume(
        cfg: &LogConfig,
        seal: &'a Seal,
        nonce: Nonce,
        bytes: &'a [u8],
        base: u64,
        state: ScanState,
    ) -> Scanner<'a> {
        debug_assert!(base <= state.offset);
        Scanner {
            block: cfg.block_size,
            seal,
            nonce,
            bytes,
            base,
            offset: state.offset,
            prev: state.prev,
            crc: state.crc,
            group_start: state.group_start,
        }
    }

    pub fn state(&self) -> ScanState {
        ScanState {
            offset: self.offset,
            prev: self.prev,
            crc: self.crc,
            group_start: self.group_start,
        }
    }

    /// Where the next item starts.
    pub fn offset(&self) -> u64 {
        self.offset
    }

    /// Where the group the next item is in started.
    pub fn group_start(&self) -> u64 {
        self.group_start
    }

    /// The next item at or after `offset()`, and where it started; `None` at the end of the bytes.
    pub fn step(&mut self) -> Result<Option<(u64, Found)>, ScanError> {
        let start = self.offset;
        let Some(i) = start.checked_sub(self.base).map(|i| i as usize) else {
            return Ok(None);
        };
        let Some(&tag) = self.bytes.get(i) else {
            return Ok(None);
        };
        let damaged = |why: &str| ScanError::Damaged(format!("at offset {start}: {why}"));
        match tag {
            PAD if start.is_multiple_of(self.block) => Err(damaged("a pad starts a block")),
            PAD => {
                self.crc = crc32c::crc32c_append(self.crc, &[PAD]);
                self.offset = block_start(self.block, start) + self.block;
                self.prev = 0;
                Ok(Some((start, Found::Gap)))
            }
            TRAILER => {
                let stored = self.bytes.get(i + 1..i + TRAILER_LEN).ok_or(ScanError::Cut)?;
                let ok = u32::from_le_bytes(stored.try_into().unwrap()) == self.crc;
                if start % self.block + TRAILER_LEN as u64 > self.block {
                    return Err(damaged("a trailer crosses a block boundary"));
                }
                self.offset = after(self.block, start, start + TRAILER_LEN as u64);
                self.prev = 0;
                self.crc = group_seed(&self.nonce, self.offset);
                self.group_start = self.offset;
                Ok(Some((start, Found::Trailer(ok))))
            }
            SKIP => {
                let b = self.bytes.get(i..i + SKIP_LEN).ok_or(ScanError::Cut)?;
                let to = u64::from_le_bytes(b[1..].try_into().unwrap());
                if to <= start || !to.is_multiple_of(self.block) {
                    return Err(damaged("a skip that goes nowhere"));
                }
                self.crc = crc32c::crc32c_append(self.crc, b);
                self.offset = to;
                self.prev = 0;
                Ok(Some((start, Found::Gap)))
            }
            HEAD | MOVED | JOINED | PIECE | CLEANED | REMOVED => {
                let mut at = i + 1;
                let varint = |e: VarintError| match e {
                    VarintError::Incomplete => ScanError::Cut,
                    VarintError::Invalid(why) => damaged(why),
                };
                let delta = get_uvarint(self.bytes, &mut at).map_err(varint)?;
                let pos = self.prev.wrapping_add(unzigzag(delta) as u64);
                let last_flag = |at: &mut usize| -> Result<bool, ScanError> {
                    let b = *self.bytes.get(*at).ok_or(ScanError::Cut)?;
                    *at += 1;
                    match b {
                        0 => Ok(false),
                        1 => Ok(true),
                        _ => Err(damaged("a piece neither last nor not")),
                    }
                };
                let fields = match tag {
                    HEAD | MOVED | JOINED => {
                        let nth = get_uvarint(self.bytes, &mut at).map_err(varint)?;
                        let nth = u32::try_from(nth).map_err(|_| damaged("a record's place among those at its position"))?;
                        let count = get_uvarint(self.bytes, &mut at).map_err(varint)?;
                        Some((nth, count, last_flag(&mut at)?))
                    }
                    PIECE => Some((0, 0, last_flag(&mut at)?)),
                    _ => None,
                };
                let len = get_uvarint(self.bytes, &mut at).map_err(varint)?;
                let head_end = at;
                let end = usize::try_from(len)
                    .ok()
                    .and_then(|l| at.checked_add(l)?.checked_add(self.seal.overhead()))
                    .ok_or_else(|| damaged("an item longer than a file"))?;
                let sealed = self.bytes.get(head_end..end).ok_or(ScanError::Cut)?;
                let item_end = self.base + end as u64;
                if block_start(self.block, start) != block_start(self.block, item_end - 1) {
                    return Err(damaged("an item crosses a block boundary"));
                }
                let mut aad = self.bytes[i..head_end].to_vec();
                aad.extend_from_slice(&pos.to_le_bytes());
                let mut body = sealed.to_vec();
                if !self.seal.open(&self.nonce, start, &aad, &mut body) {
                    return Err(damaged("an item doesn't check out"));
                }
                let mut p = 0;
                let mut v = || get_uvarint(&body, &mut p).map_err(|_| damaged("a cleaning mark"));
                let item = match (tag, fields) {
                    (CLEANED, _) => Item::Cleaned { file: v()? },
                    (REMOVED, _) => Item::Removed { file: v()? },
                    (PIECE, Some((_, _, last))) => Item::Piece {
                        pos,
                        last,
                        payload: body,
                    },
                    (_, Some((nth, count, last))) => Item::Head {
                        pos,
                        nth,
                        count,
                        joined: tag == JOINED,
                        moved: tag == MOVED,
                        last,
                        payload: body,
                    },
                    _ => unreachable!("every record item has its fields"),
                };
                self.crc = crc32c::crc32c_append(self.crc, &self.bytes[i..end]);
                self.prev = pos;
                self.offset = item_end;
                if self.offset.is_multiple_of(self.block) {
                    self.prev = 0;
                }
                Ok(Some((start, Found::Item(item))))
            }
            t => Err(damaged(&format!("unknown item tag {t}"))),
        }
    }
}

/// Where a file's whole groups end, read from its bytes; or why bytes before whole groups are damaged.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Recovered {
    /// Where the last whole group ends: everything past it is a torn write.
    pub end: u64,
    pub groups: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Damage {
    pub groups_before: u64,
    pub damaged_from: u64,
    pub damaged_to: u64,
    pub why: String,
}

/// Every whole group of a file's bytes in order, then where they end. Bytes past the last whole group that
/// hold no whole group are a torn write; damage followed by a whole group is damage.
pub fn recover(
    cfg: &LogConfig,
    seal: &Seal,
    nonce: Nonce,
    bytes: &[u8],
    mut group: impl FnMut(Vec<(u64, Item)>, u64),
) -> Result<Recovered, Damage> {
    let mut s = Scanner::new(cfg, seal, nonce, bytes, 0);
    let mut end = s.offset();
    let mut groups = 0;
    let mut items = Vec::new();
    let why = loop {
        match s.step() {
            Ok(None) => break None,
            Ok(Some((at, Found::Item(item)))) => items.push((at, item)),
            Ok(Some((_, Found::Gap))) => {}
            Ok(Some((_, Found::Trailer(true)))) if !items.is_empty() => {
                end = s.offset();
                groups += 1;
                group(std::mem::take(&mut items), end);
            }
            Ok(Some((at, Found::Trailer(_)))) => break Some(format!("at offset {at}: a trailer that doesn't check out")),
            Err(ScanError::Cut) => break None,
            Err(ScanError::Damaged(why)) => break Some(why),
        }
    };
    let total = bytes.len() as u64;
    if end < total
        && let Some(after) = (end + 1..total).find(|&at| whole_group_at(cfg, seal, nonce, bytes, 0, at))
    {
        return Err(Damage {
            groups_before: groups,
            damaged_from: end,
            damaged_to: after,
            why: why.unwrap_or_else(|| "a group that never ended".into()),
        });
    }
    Ok(Recovered { end, groups })
}

/// Whether a whole group starts at `at` of a file whose bytes from `from` are `bytes`.
fn whole_group_at(cfg: &LogConfig, seal: &Seal, nonce: Nonce, bytes: &[u8], from: u64, at: u64) -> bool {
    let base = block_start(cfg.block_size, at);
    let mut s = Scanner::new(cfg, seal, nonce, &bytes[(base - from) as usize..], base);
    (s.offset, s.crc, s.group_start) = (at, group_seed(&nonce, at), at);
    let mut items = 0;
    loop {
        match s.step() {
            Ok(Some((_, Found::Item(_)))) => items += 1,
            Ok(Some((_, Found::Gap))) => {}
            Ok(Some((_, Found::Trailer(ok)))) => return ok && items > 0,
            _ => return false,
        }
    }
}

/// Bytes of a log file read by offset.
pub trait ReadAt {
    /// Reads into `buf` from `offset`; returns how many bytes there were, fewer only at the end.
    fn read_at(&self, buf: &mut [u8], offset: u64) -> io::Result<usize>;
}

impl ReadAt for File {
    fn read_at(&self, buf: &mut [u8], offset: u64) -> io::Result<usize> {
        read_at(self, buf, offset)
    }
}

/// A file being written as it will read once what a layout holds unwritten is: `runs` at their offsets, past
/// what the file holds.
pub struct Overlay<'a> {
    pub file: &'a File,
    pub runs: &'a [(u64, Vec<u8>)],
}

impl Overlay<'_> {
    /// How long the file will be.
    pub fn file_len(&self) -> io::Result<u64> {
        let end = self.runs.last().map_or(0, |(at, b)| at + b.len() as u64);
        Ok(self.file.metadata()?.len().max(end))
    }
}

impl ReadAt for Overlay<'_> {
    fn read_at(&self, buf: &mut [u8], offset: u64) -> io::Result<usize> {
        let mut n = read_at(self.file, buf, offset)?;
        buf[n..].fill(0);
        for (at, b) in self.runs {
            let (from, to) = ((*at).max(offset), (at + b.len() as u64).min(offset + buf.len() as u64));
            if from < to {
                let (i, j) = ((from - offset) as usize, (to - offset) as usize);
                buf[i..j].copy_from_slice(&b[(from - at) as usize..(to - at) as usize]);
                n = n.max(j);
            }
        }
        Ok(n)
    }
}

/// Bytes a scan reads at once: the log's write chunk, so reading costs no more memory than writing.
const WINDOW: usize = 1 << 20;

/// A scan over a log file, read a window at a time; a window grows to hold an item larger than it.
pub struct FileScan<'a> {
    cfg: LogConfig,
    seal: &'a Seal,
    nonce: Nonce,
    file: &'a dyn ReadAt,
    len: u64,
    buf: Vec<u8>,
    base: u64,
    state: ScanState,
    window: usize,
}

impl<'a> FileScan<'a> {
    /// A scan of `file`, `len` bytes long, whose nonce is `nonce`, from `state`.
    pub fn new(
        cfg: &LogConfig,
        seal: &'a Seal,
        nonce: Nonce,
        file: &'a dyn ReadAt,
        len: u64,
        state: ScanState,
    ) -> FileScan<'a> {
        FileScan {
            cfg: *cfg,
            seal,
            nonce,
            file,
            len,
            buf: Vec::new(),
            base: block_start(cfg.block_size, state.offset),
            state,
            window: WINDOW,
        }
    }

    /// A scan that reads a block at a time, for reading little.
    pub fn by_block(mut self) -> FileScan<'a> {
        self.window = self.cfg.block_size as usize;
        self
    }

    pub fn state(&self) -> ScanState {
        self.state
    }

    pub fn nonce(&self) -> &Nonce {
        &self.nonce
    }

    pub fn step(&mut self) -> io::Result<Result<Option<(u64, Found)>, ScanError>> {
        loop {
            let mut s =
                Scanner::resume(&self.cfg, self.seal, self.nonce, &self.buf, self.base, self.state);
            let r = s.step();
            let end = self.base + self.buf.len() as u64;
            match r {
                Ok(None) | Err(ScanError::Cut) if end < self.len => {
                    let from = block_start(self.cfg.block_size, self.state.offset);
                    let want = if from == self.base {
                        (self.buf.len() * 2).max(self.window)
                    } else {
                        self.window.max(self.buf.len())
                    };
                    let want = want.min((self.len - from) as usize);
                    self.buf.resize(want, 0);
                    let n = self.file.read_at(&mut self.buf, from)?;
                    self.buf.truncate(n);
                    self.base = from;
                    if n == 0 {
                        return Ok(Ok(None));
                    }
                }
                r => {
                    self.state = s.state();
                    return Ok(r);
                }
            }
        }
    }
}

/// How a log file's tail stands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Tail {
    /// Whole groups end at `end`; anything past it is a torn write.
    Whole { nonce: Nonce, end: u64, groups: u64 },
    /// The file holds less than a header: a crash cut it as it was made.
    Unmade,
}

/// Where a file's whole groups end, reading it a window at a time; damage before a whole group is an error.
pub fn recover_file(cfg: &LogConfig, seal: &Seal, file: &File) -> io::Result<Result<Tail, Damage>> {
    let len = file.metadata()?.len();
    let nonce = match read_nonce(seal, file) {
        Ok(n) => n,
        Err(_) if len <= HEADER_LEN as u64 => return Ok(Ok(Tail::Unmade)),
        Err(why) => {
            return Ok(Err(Damage {
                groups_before: 0,
                damaged_from: 0,
                damaged_to: HEADER_LEN as u64,
                why,
            }));
        }
    };
    let mut scan = FileScan::new(cfg, seal, nonce, file, len, ScanState::at(&nonce, 0));
    let (mut end, mut groups, mut items) = (HEADER_LEN as u64, 0, 0);
    let damaged = loop {
        match scan.step()? {
            Ok(None) | Err(ScanError::Cut) => break None,
            Ok(Some((_, Found::Item(_)))) => items += 1,
            Ok(Some((_, Found::Gap))) => {}
            Ok(Some((_, Found::Trailer(true)))) if items > 0 => {
                (end, groups, items) = (scan.state().offset(), groups + 1, 0);
            }
            Ok(Some((at, Found::Trailer(_)))) => {
                break Some((at, format!("at offset {at}: a trailer that doesn't check out")));
            }
            Err(ScanError::Damaged(why)) => break Some((scan.state().offset(), why)),
        }
    };
    if let Some((at, why)) = damaged {
        let from = block_start(cfg.block_size, at);
        let mut rest = vec![0; (len - from) as usize];
        let n = read_at(file, &mut rest, from)?;
        rest.truncate(n);
        let to = from + rest.len() as u64;
        if let Some(after) = (at + 1..to).find(|&o| whole_group_at(cfg, seal, nonce, &rest, from, o)) {
            return Ok(Err(Damage {
                groups_before: groups,
                damaged_from: end,
                damaged_to: after,
                why,
            }));
        }
    }
    Ok(Ok(Tail::Whole { nonce, end, groups }))
}

pub fn read_at(file: &File, buf: &mut [u8], offset: u64) -> io::Result<usize> {
    let mut total = 0;
    while total < buf.len() {
        #[cfg(unix)]
        let n = std::os::unix::fs::FileExt::read_at(file, &mut buf[total..], offset + total as u64)?;
        #[cfg(windows)]
        let n = std::os::windows::fs::FileExt::seek_read(file, &mut buf[total..], offset + total as u64)?;
        #[cfg(not(any(unix, windows)))]
        let n = {
            use std::io::{Read, Seek, SeekFrom};
            let mut f = file;
            f.seek(SeekFrom::Start(offset + total as u64))?;
            f.read(&mut buf[total..])?
        };
        if n == 0 {
            break;
        }
        total += n;
    }
    Ok(total)
}

pub fn write_at(path: &Path, file: &File, bytes: &[u8], offset: u64) -> io::Result<()> {
    let n = crate::faults::write(path, offset, bytes.len())?.unwrap_or(bytes.len());
    #[cfg(unix)]
    std::os::unix::fs::FileExt::write_all_at(file, &bytes[..n], offset)?;
    #[cfg(not(unix))]
    {
        let (mut rest, mut at) = (&bytes[..n], offset);
        while !rest.is_empty() {
            #[cfg(windows)]
            let k = std::os::windows::fs::FileExt::seek_write(file, rest, at)?;
            #[cfg(not(windows))]
            let k = {
                use std::io::{Seek, SeekFrom, Write};
                let mut f = file;
                f.seek(SeekFrom::Start(at))?;
                f.write(rest)?
            };
            if k == 0 {
                return Err(io::Error::from(io::ErrorKind::WriteZero));
            }
            rest = &rest[k..];
            at += k as u64;
        }
    }
    if n < bytes.len() {
        return Err(crate::faults::torn());
    }
    Ok(())
}

/// A log file's nonce from its header.
pub fn read_nonce(seal: &Seal, file: &File) -> Result<Nonce, String> {
    let mut h = [0u8; HEADER_LEN];
    let n = read_at(file, &mut h, 0).map_err(|e| e.to_string())?;
    seal.read_header(FileKind::Log, &h[..n])
}

#[cfg(test)]
mod tests;
