//! The records of a commit as its deriver reads them, and as a stage's committer writes them: bytes in order,
//! which need not fit in memory.

use std::borrow::Cow;
use std::fs::{File, OpenOptions};
use std::io;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use super::keys;
use super::view::View;
use super::{EngineError, EngineResult, Layered, WRITE_CHUNK};
use crate::keyspace::Keyspace;
use crate::keyspace::val::Val;
use crate::log::{self, Layout, LogConfig, Overlay, PIECE_BYTES, Piece};
use crate::seal::{FileKind, Nonce, Seal};

/// The bytes a stage keeps in memory, its records' and a `Vec` for each, before it writes them to a log file of
/// its own: a group's worth of memory, as [`WRITE_CHUNK`] is.
const HELD: usize = 1 << 20;

/// Where a replay reads a commit's records from: the log, a piece at a time.
pub(super) trait Stream {
    /// The commit's next record: its position, its first piece, and whether that is its last.
    fn next_record(&mut self) -> io::Result<Option<(u64, Vec<u8>, bool)>>;
    /// The current record's next piece and whether it is its last.
    fn next_piece(&mut self) -> io::Result<(Vec<u8>, bool)>;
}

enum Src<'a> {
    Whole { first: u64, records: &'a [&'a [u8]], next: usize },
    Stream(&'a mut dyn Stream),
}

/// The records of one commit, in position order, as its deriver reads them: [`Records::next_record`] moves to
/// the next, and reading reads the current one to its end. A record not read to its end is read past.
pub struct Records<'a> {
    src: Src<'a>,
    piece: Cow<'a, [u8]>,
    at: usize,
    /// Whether `piece` is the current record's last.
    last: bool,
    pos: Option<u64>,
    read: u64,
}

impl<'a> Records<'a> {
    /// `records`, whole, at the positions from `first` on.
    pub fn whole(first: u64, records: &'a [&'a [u8]]) -> Records<'a> {
        Records::of(Src::Whole { first, records, next: 0 })
    }

    pub(super) fn stream(s: &'a mut dyn Stream) -> Records<'a> {
        Records::of(Src::Stream(s))
    }

    fn of(src: Src<'a>) -> Records<'a> {
        Records {
            src,
            piece: Cow::Borrowed(&[]),
            at: 0,
            last: true,
            pos: None,
            read: 0,
        }
    }

    /// Moves to the next record, the first at the first call, and returns its position; `None` past the last.
    pub fn next_record(&mut self) -> EngineResult<Option<u64>> {
        self.finish()?;
        let next = match &mut self.src {
            Src::Whole { first, records, next } => {
                let r = records.get(*next).map(|r| (*first + *next as u64, Cow::Borrowed(*r), true));
                *next += 1;
                r
            }
            Src::Stream(s) => s.next_record()?.map(|(p, b, last)| (p, Cow::Owned(b), last)),
        };
        Ok(match next {
            Some((pos, piece, last)) => {
                (self.piece, self.at, self.last, self.pos, self.read) = (piece, 0, last, Some(pos), 0);
                Some(pos)
            }
            None => {
                (self.piece, self.at, self.last, self.pos, self.read) = (Cow::Borrowed(&[][..]), 0, true, None, 0);
                None
            }
        })
    }

    /// The current record's position.
    pub fn position(&self) -> Option<u64> {
        self.pos
    }

    /// How many of the current record's bytes were read.
    pub fn read_bytes(&self) -> u64 {
        self.read
    }

    /// Reads the current record to its end; returns how many bytes it held.
    pub fn finish(&mut self) -> io::Result<u64> {
        let mut sink = [0u8; 4096];
        while io::Read::read(self, &mut sink)? > 0 {}
        Ok(self.read)
    }

    /// What is left of the current record, whole.
    pub fn rest(&mut self) -> io::Result<Vec<u8>> {
        let mut out = Vec::new();
        io::Read::read_to_end(self, &mut out)?;
        Ok(out)
    }
}

impl io::Read for Records<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        while self.at == self.piece.len() {
            if self.last {
                return Ok(0);
            }
            let Src::Stream(s) = &mut self.src else { return Ok(0) };
            let (p, last) = s.next_piece()?;
            (self.piece, self.at, self.last) = (Cow::Owned(p), 0, last);
        }
        let n = buf.len().min(self.piece.len() - self.at);
        buf[..n].copy_from_slice(&self.piece[self.at..self.at + n]);
        self.at += n;
        self.read += n as u64;
        Ok(n)
    }
}

/// A stage's log file being made: one group of its records at the positions they will have, renamed into the
/// log when the stage commits and removed when it is dropped.
pub(super) struct StageFile {
    pub path: PathBuf,
    pub handle: File,
    pub nonce: Nonce,
    pub layout: Layout,
}

/// A stage file a crash left, which an open removes.
pub(super) fn is_stage_file(name: &str) -> bool {
    name.starts_with("stage-") && name.ends_with(".tmp")
}

/// The records a stage commits, one per position from `first`: in memory while they fit in [`HELD`], and past
/// that in a log file of their own, laid out as they are written.
pub(super) struct StageRecords {
    pub first: u64,
    /// The position of the record being written.
    pub pos: u64,
    held: Vec<Vec<u8>>,
    held_bytes: usize,
    /// The record being written: all of it while held, else what is not yet laid out, under a piece.
    cur: Vec<u8>,
    cur_len: u64,
    /// Whether a piece of the record being written was laid out.
    cur_laid: bool,
    pub file: Option<StageFile>,
    /// The bytes of each record, summed, for its file's account.
    pub total: u64,
    /// The position index of the records in the file, which the commit publishes.
    pub idx: Layered,
    pub failed: Option<io::Error>,
    /// Why the records can't be one group, when they can't.
    pub too_large: Option<String>,
    dir: PathBuf,
    cfg: LogConfig,
    ks: Arc<Keyspace>,
}

impl StageRecords {
    pub(super) fn new(dir: PathBuf, cfg: LogConfig, ks: Arc<Keyspace>, first: u64) -> StageRecords {
        StageRecords {
            first,
            pos: first,
            held: Vec::new(),
            held_bytes: 0,
            cur: Vec::new(),
            cur_len: 0,
            cur_laid: false,
            file: None,
            total: 0,
            idx: Layered::default(),
            failed: None,
            too_large: None,
            dir,
            cfg,
            ks,
        }
    }

    pub(super) fn cur_len(&self) -> u64 {
        self.cur_len
    }

    /// The ended records while they are held.
    pub(super) fn held(&self) -> Option<&[Vec<u8>]> {
        self.file.is_none().then_some(&self.held[..])
    }

    pub(super) fn write(&mut self, seal: &Seal, bytes: &[u8]) {
        self.cur_len += bytes.len() as u64;
        if self.file.is_none() {
            self.cur.extend_from_slice(bytes);
            self.held_bytes += bytes.len();
            self.spill_if_full(seal);
            return;
        }
        let mut b = bytes;
        loop {
            let take = (PIECE_BYTES - self.cur.len()).min(b.len());
            self.cur.extend_from_slice(&b[..take]);
            b = &b[take..];
            if b.is_empty() {
                return;
            }
            let piece = std::mem::take(&mut self.cur);
            let kind = if self.cur_laid { Piece::Middle } else { Piece::First };
            self.lay(seal, self.pos, kind, &piece);
            self.cur = piece;
            self.cur.clear();
            self.cur_laid = true;
        }
    }

    /// Ends the record being written and begins the next; returns its position.
    pub(super) fn next_record(&mut self, seal: &Seal) -> u64 {
        self.end_record(seal);
        self.pos += 1;
        self.pos
    }

    /// Ends the record being written.
    pub(super) fn end_record(&mut self, seal: &Seal) {
        self.total += self.cur_len;
        if self.file.is_none() {
            self.held.push(std::mem::take(&mut self.cur));
            self.held_bytes += size_of::<Vec<u8>>();
        } else {
            let piece = std::mem::take(&mut self.cur);
            let kind = if self.cur_laid { Piece::Last } else { Piece::Whole };
            self.lay(seal, self.pos, kind, &piece);
            self.cur = piece;
            self.cur.clear();
        }
        (self.cur_len, self.cur_laid) = (0, false);
        if self.file.is_none() {
            self.spill_if_full(seal);
        }
    }

    fn spill_if_full(&mut self, seal: &Seal) {
        if self.held_bytes + size_of::<Vec<u8>>() <= HELD || self.failed.is_some() {
            return;
        }
        match self.make_file(seal) {
            Ok(f) => self.file = Some(f),
            Err(e) => {
                self.failed = Some(e);
                return;
            }
        }
        for (i, r) in std::mem::take(&mut self.held).into_iter().enumerate() {
            let pos = self.first + i as u64;
            for (piece, range) in Piece::split(r.len()) {
                self.lay(seal, pos, piece, &r[range]);
            }
        }
        self.held_bytes = 0;
        let cur = std::mem::take(&mut self.cur);
        self.cur_len -= cur.len() as u64;
        self.write(seal, &cur);
    }

    fn make_file(&self, seal: &Seal) -> io::Result<StageFile> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let path = self.dir.join(format!(
            "stage-{:08x}-{:016x}.tmp",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let handle = OpenOptions::new().read(true).write(true).create_new(true).open(&path)?;
        let (nonce, header) = seal.header(FileKind::Log)?;
        log::write_at(&path, &handle, &header, 0)?;
        Ok(StageFile {
            layout: Layout::new(&self.cfg, 0, nonce, 0, None),
            path,
            handle,
            nonce,
        })
    }

    /// Lays out a piece of the record at `pos` in the stage's file, and the record's block in the position
    /// index when it is the first to start there.
    fn lay(&mut self, seal: &Seal, pos: u64, piece: Piece, bytes: &[u8]) {
        if self.failed.is_some() || self.too_large.is_some() {
            return;
        }
        let f = self.file.as_mut().expect("a stage lays out records only in its file");
        let (_, block) = f.layout.piece(seal, pos, false, pos != self.first, piece, bytes);
        if let Some(block) = block {
            self.idx.put(keys::native(pos), Val::Put(keys::num_bytes(block)));
            if let Err(e) = self.idx.spill_if_full(&self.ks) {
                self.failed = Some(io::Error::other(e.to_string()));
                return;
            }
        }
        let size = f.layout.offset();
        if size > log::max_group(&self.cfg) {
            self.too_large = Some(format!("a group of {size} bytes is larger than a log file can hold"));
            return;
        }
        if f.layout.pending_bytes() >= WRITE_CHUNK {
            for (at, b) in f.layout.take() {
                if let Err(e) = log::write_at(&f.path, &f.handle, &b, at) {
                    self.failed = Some(e);
                    return;
                }
            }
        }
    }

    /// The ended record at `pos`.
    pub(super) fn read(&self, seal: &Seal, pos: u64) -> EngineResult<Option<Vec<u8>>> {
        if pos < self.first || pos >= self.pos {
            return Ok(None);
        }
        let Some(f) = &self.file else {
            return Ok(Some(self.held[(pos - self.first) as usize].clone()));
        };
        let view = View {
            ks: &self.ks,
            layers: self.idx.layers().collect(),
            log: None,
        };
        let found = view.sys_scan(&keys::native(self.first), &keys::native(pos + 1), 1, true)?;
        let Some((k, v)) = found.first() else {
            return Err(super::corrupt_index());
        };
        let block = keys::num_of(v, k).ok_or_else(super::corrupt_index)?;
        let src = Overlay {
            file: &f.handle,
            runs: f.layout.pending(),
        };
        let len = src.file_len()?;
        let corrupt = |why: String| EngineError::Corrupt {
            file: f.path.display().to_string(),
            why,
        };
        super::pos::record_in(&self.cfg, seal, &src, len, f.nonce, block, pos, false, corrupt)
    }
}

impl Drop for StageRecords {
    fn drop(&mut self) {
        if let Some(f) = self.file.take() {
            drop(f.handle);
            let _ = crate::faults::op(crate::faults::Op::Remove, &f.path).and_then(|()| std::fs::remove_file(&f.path));
        }
    }
}
