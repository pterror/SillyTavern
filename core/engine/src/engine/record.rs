//! A commit's record: its parts in order, a part per position it holds (one part and no position for a commit of
//! none), as its deriver reads them and as a stage's committer writes them; neither need fit in memory.
//!
//! A record's payload is its parts, after a table of their lengths when it holds more than one:
//! `varint L | skips | L bytes of lengths | parts`, with a skip for each [`SKIP`] parts after the first, naming where
//! that part starts in the parts and where its length starts in the lengths (two `u32`, little-endian), so finding
//! a part reads at most `SKIP` lengths. A record of several parts holds at most [`HELD`] bytes. A commit whose parts
//! don't fit in that is several records, each after the first joined to it, and a part larger than that is a
//! record of its own.

use std::borrow::Cow;
use std::fs::{File, OpenOptions};
use std::io;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use super::{EngineError, EngineResult, Layered, RecordAt, WRITE_CHUNK, keys};
use crate::keyspace::Keyspace;
use crate::keyspace::val::Val;
use crate::log::{self, Head, Layout, LogConfig, RecordWriter};
use crate::seal::{FileKind, Nonce, Seal};
use crate::varint::{get_uvarint, put_uvarint};

/// The bytes a stage keeps in memory, its parts' and a `u32` for where each starts, before it writes them to a log
/// file of its own: a group's worth of memory, as [`WRITE_CHUNK`] is.
pub(super) const HELD: usize = 1 << 20;

/// Parts between skips of a record's table: a skip's 8 bytes are at most 1/64 of the lengths it passes over, each a
/// byte or more, and a read walks at most this many lengths to the one it wants.
pub(super) const SKIP: usize = 512;

/// A record's table for parts of lengths `lens`, which holds at most [`HELD`] bytes of parts.
pub(super) fn table(lens: &[u64]) -> Vec<u8> {
    let mut l = Vec::new();
    let mut skips = Vec::new();
    let mut at = 0u64;
    for (i, n) in lens.iter().enumerate() {
        if i > 0 && i % SKIP == 0 {
            skips.extend_from_slice(&(at as u32).to_le_bytes());
            skips.extend_from_slice(&(l.len() as u32).to_le_bytes());
        }
        put_uvarint(&mut l, *n);
        at += n;
    }
    let mut out = Vec::with_capacity(10 + skips.len() + l.len());
    put_uvarint(&mut out, l.len() as u64);
    out.extend_from_slice(&skips);
    out.extend_from_slice(&l);
    out
}

/// Random reads of one record's payload.
pub(super) trait Payload {
    /// Up to `n` bytes from `x`, fewer only where the payload ends.
    fn read(&mut self, x: u64, n: usize) -> EngineResult<Vec<u8>>;
}

/// Where part `i` of a record of `parts` parts is in its payload, and how long it is; `None` past its last.
pub(super) fn part_range(src: &mut dyn Payload, parts: u64, i: u64) -> EngineResult<Option<(u64, u64)>> {
    if i >= parts.max(1) {
        return Ok(None);
    }
    if parts <= 1 {
        return Ok(Some((0, u64::MAX)));
    }
    let bad = || corrupt_table();
    let head = src.read(0, 10)?;
    let mut at = 0;
    let lens_len = get_uvarint(&head, &mut at).map_err(|_| bad())?;
    let skips = (parts - 1) / SKIP as u64;
    let lens_at = at as u64 + 8 * skips;
    let parts_at = lens_at + lens_len;
    let k = i / SKIP as u64;
    let (mut offset, mut from) = (0u64, 0u64);
    if k > 0 {
        let s = src.read(at as u64 + 8 * (k - 1), 8)?;
        let s: [u8; 8] = s.try_into().map_err(|_| bad())?;
        offset = u64::from(u32::from_le_bytes(s[..4].try_into().unwrap()));
        from = u64::from(u32::from_le_bytes(s[4..].try_into().unwrap()));
    }
    let walk = (i - k * SKIP as u64 + 1) as usize;
    let lens = src.read(lens_at + from, (walk * 10).min((lens_len - from.min(lens_len)) as usize))?;
    let mut p = 0;
    let mut len = 0;
    for j in 0..walk {
        len = get_uvarint(&lens, &mut p).map_err(|_| bad())?;
        if j + 1 < walk {
            offset += len;
        }
    }
    Ok(Some((parts_at + offset, len)))
}

/// The lengths of a record's parts and where they start, from its whole payload.
pub(super) fn parts_of(payload: &[u8], parts: u64) -> EngineResult<Vec<(usize, usize)>> {
    if parts <= 1 {
        return Ok(vec![(0, payload.len())]);
    }
    let bad = || corrupt_table();
    let mut at = 0;
    let lens_len = get_uvarint(payload, &mut at).map_err(|_| bad())? as usize;
    let lens_at = at + 8 * ((parts - 1) as usize / SKIP);
    let lens = payload.get(lens_at..lens_at + lens_len).ok_or_else(bad)?;
    let mut x = lens_at + lens_len;
    let mut p = 0;
    let mut out = Vec::new();
    for _ in 0..parts {
        let n = get_uvarint(lens, &mut p).map_err(|_| bad())? as usize;
        if x + n > payload.len() {
            return Err(bad());
        }
        out.push((x, n));
        x += n;
    }
    if p != lens.len() || x != payload.len() {
        return Err(bad());
    }
    Ok(out)
}

fn corrupt_table() -> EngineError {
    EngineError::Corrupt {
        file: "log".into(),
        why: "a record's table of parts doesn't read".into(),
    }
}

/// Lays out a record of the parts `held` holds, each starting where `starts` says, as `head` says; returns where
/// its head is and how many of its payload's bytes the head holds.
pub(super) fn lay_parts(l: &mut Layout, seal: &Seal, head: Head, held: &[u8], starts: &[u32]) -> (u64, usize) {
    let mut w = RecordWriter::new(head);
    if starts.len() > 1 {
        let lens: Vec<u64> = starts
            .iter()
            .enumerate()
            .map(|(i, s)| starts.get(i + 1).map_or(held.len() as u64, |n| u64::from(*n)) - u64::from(*s))
            .collect();
        w.write(l, seal, &table(&lens));
    }
    w.write(l, seal, held);
    w.finish(l, seal)
}

/// Where a replay reads a commit's records from: the log, a piece at a time.
pub(super) trait Stream {
    /// The commit's next part: its position, when its record holds positions, and its first bytes, and whether
    /// those are all of it. `None` after the commit's last part.
    fn next_part(&mut self) -> io::Result<Option<(Option<u64>, Vec<u8>, bool)>>;
    /// The current part's next bytes, and whether they are its last.
    fn more(&mut self) -> io::Result<(Vec<u8>, bool)>;
}

enum Src<'a> {
    Whole { first: u64, records: &'a [&'a [u8]], next: usize },
    Stream(&'a mut dyn Stream),
}

/// The parts of one commit, in order, as its deriver reads them: [`Records::next_part`] moves to the next, and
/// reading reads the current one to its end. A part not read to its end is read past.
pub struct Records<'a> {
    at: RecordAt,
    src: Src<'a>,
    piece: Cow<'a, [u8]>,
    off: usize,
    /// Whether `piece` is the current part's last.
    last: bool,
    pos: Option<u64>,
    begun: bool,
    read: u64,
}

impl<'a> Records<'a> {
    /// `records`, whole, each a part at its position from `first` on, of the record at `first`.
    pub fn whole(first: u64, records: &'a [&'a [u8]]) -> Records<'a> {
        Records::of(RecordAt { pos: first, nth: 0 }, Src::Whole { first, records, next: 0 })
    }

    pub(super) fn stream(at: RecordAt, s: &'a mut dyn Stream) -> Records<'a> {
        Records::of(at, Src::Stream(s))
    }

    fn of(at: RecordAt, src: Src<'a>) -> Records<'a> {
        Records {
            at,
            src,
            piece: Cow::Borrowed(&[]),
            off: 0,
            last: true,
            pos: None,
            begun: false,
            read: 0,
        }
    }

    /// Where the commit's first record is.
    pub fn at(&self) -> RecordAt {
        self.at
    }

    /// Moves to the next part, the first at the first call; whether there is one.
    pub fn next_part(&mut self) -> EngineResult<bool> {
        self.finish()?;
        let next = match &mut self.src {
            Src::Whole { first, records, next } => {
                let r = records.get(*next).map(|r| (Some(*first + *next as u64), Cow::Borrowed(*r), true));
                *next += 1;
                r
            }
            Src::Stream(s) => s.next_part()?.map(|(p, b, last)| (p, Cow::Owned(b), last)),
        };
        self.begun = next.is_some();
        Ok(match next {
            Some((pos, piece, last)) => {
                (self.piece, self.off, self.last, self.pos, self.read) = (piece, 0, last, pos, 0);
                true
            }
            None => {
                (self.piece, self.off, self.last, self.pos, self.read) = (Cow::Borrowed(&[][..]), 0, true, None, 0);
                false
            }
        })
    }

    /// Moves to the next part and returns its position; `None` past the last, and for the one part of a commit of
    /// no position, its record's.
    pub fn next_record(&mut self) -> EngineResult<Option<u64>> {
        Ok(self.next_part()?.then(|| self.pos.unwrap_or(self.at.pos)))
    }

    /// The current part's position; `None` for the part of a commit of none.
    pub fn position(&self) -> Option<u64> {
        self.pos
    }

    /// How many of the current part's bytes were read.
    pub fn read_bytes(&self) -> u64 {
        self.read
    }

    /// Reads the current part to its end; returns how many bytes it held.
    pub fn finish(&mut self) -> io::Result<u64> {
        let mut sink = [0u8; 4096];
        while io::Read::read(self, &mut sink)? > 0 {}
        Ok(self.read)
    }

    /// What is left of the current part, whole.
    pub fn rest(&mut self) -> io::Result<Vec<u8>> {
        let mut out = Vec::new();
        io::Read::read_to_end(self, &mut out)?;
        Ok(out)
    }
}

impl io::Read for Records<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if !self.begun {
            return Ok(0);
        }
        while self.off == self.piece.len() {
            if self.last {
                return Ok(0);
            }
            let Src::Stream(s) = &mut self.src else { return Ok(0) };
            let (p, last) = s.more()?;
            (self.piece, self.off, self.last) = (Cow::Owned(p), 0, last);
        }
        let n = buf.len().min(self.piece.len() - self.off);
        buf[..n].copy_from_slice(&self.piece[self.off..self.off + n]);
        self.off += n;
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

/// The parts a stage commits, from the record at `at`: in memory while they fit in [`HELD`], and past that in a log
/// file of their own, as records laid out as they are made.
pub(super) struct StageRecords {
    pub at: RecordAt,
    /// How many positions the stage took: its parts are its positions, or it took none and has one part.
    pub count: u64,
    /// The current part's index.
    pub part: u64,
    /// The held parts, from the part `held_from` on, each starting in `held` where `starts` says.
    held: Vec<u8>,
    starts: Vec<u32>,
    held_from: u64,
    /// The current part, laid out as a record of its own since it outgrew what the stage holds.
    streaming: Option<RecordWriter>,
    cur_len: u64,
    pub file: Option<StageFile>,
    /// How many records the stage's file holds.
    pub records: u64,
    /// The bytes of each part, summed, for its file's account.
    pub total: u64,
    /// The records in the stage's file, by [`keys::record`], each at its offset in the file, which the commit
    /// publishes at the file's number.
    pub idx: Layered,
    pub failed: Option<io::Error>,
    /// Why the records can't be one group, when they can't.
    pub too_large: Option<String>,
    dir: PathBuf,
    cfg: LogConfig,
    ks: Arc<Keyspace>,
}

impl StageRecords {
    pub(super) fn new(dir: PathBuf, cfg: LogConfig, ks: Arc<Keyspace>, at: RecordAt) -> StageRecords {
        StageRecords {
            at,
            count: 0,
            part: 0,
            held: Vec::new(),
            starts: vec![0],
            held_from: 0,
            streaming: None,
            cur_len: 0,
            file: None,
            records: 0,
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

    /// The position of the current part, once it has one.
    pub(super) fn position(&self) -> Option<u64> {
        (self.count > self.part).then_some(self.at.pos + self.part)
    }

    /// The parts held and where each starts, when the stage holds all of them.
    pub(super) fn held(&self) -> Option<(&[u8], &[u32])> {
        (self.file.is_none() && self.streaming.is_none()).then_some((&self.held[..], &self.starts[..]))
    }

    fn held_bytes(&self) -> usize {
        self.held.len() + self.starts.len() * size_of::<u32>()
    }

    pub(super) fn write(&mut self, seal: &Seal, bytes: &[u8]) {
        self.cur_len += bytes.len() as u64;
        if let Some(w) = &mut self.streaming {
            let f = self.file.as_mut().expect("a part laid out as it comes is in the stage's file");
            w.write(&mut f.layout, seal, bytes);
            self.write_some();
            return;
        }
        self.held.extend_from_slice(bytes);
        if self.held_bytes() > HELD {
            self.spill(seal);
        }
    }

    /// The head of the record of parts `from..to`, the first `joined` to what came before it.
    fn head(&self, from: u64, to: u64) -> Head {
        let positioned = self.count > from;
        Head {
            pos: self.at.pos + if positioned { from } else { 0 },
            nth: if from == 0 { self.at.nth } else { 0 },
            count: if positioned { to - from } else { 0 },
            joined: from > 0,
            moved: false,
        }
    }

    /// Lays out the held parts before the current one as a record of the stage's file, and the current one as a
    /// record of its own when it alone outgrows what the stage holds.
    fn spill(&mut self, seal: &Seal) {
        if self.failed.is_some() || self.too_large.is_some() {
            self.held.clear();
            self.starts.truncate(1);
            return;
        }
        if self.file.is_none() {
            match self.make_file(seal) {
                Ok(f) => self.file = Some(f),
                Err(e) => {
                    self.failed = Some(e);
                    return;
                }
            }
        }
        let cur = *self.starts.last().unwrap() as usize;
        if self.part > self.held_from {
            let (from, to) = (self.held_from, self.part);
            let head = self.head(from, to);
            let starts = self.starts[..self.starts.len() - 1].to_vec();
            let f = self.file.as_mut().unwrap();
            let (at, _) = lay_parts(&mut f.layout, seal, head, &self.held[..cur], &starts);
            self.indexed(head, at);
            self.held.drain(..cur);
            self.starts = vec![0];
            self.held_from = self.part;
        }
        if self.held_bytes() > HELD {
            let head = self.head(self.part, self.part + 1);
            let mut w = RecordWriter::new(head);
            let f = self.file.as_mut().unwrap();
            w.write(&mut f.layout, seal, &self.held);
            self.held.clear();
            self.streaming = Some(w);
        }
        self.write_some();
    }

    fn indexed(&mut self, head: Head, at: u64) {
        self.records += 1;
        self.idx.put(
            keys::record(head.pos, head.nth, head.count),
            Val::Put(keys::record_value(log::location(super::STAGE_FILE, at), head.count)),
        );
        if let Err(e) = self.idx.spill_if_full(&self.ks) {
            self.failed = Some(io::Error::other(e.to_string()));
        }
        if let Some(f) = &self.file
            && f.layout.offset() > log::max_group(&self.cfg)
        {
            self.too_large = Some(format!("a group of {} bytes is larger than a log file can hold", f.layout.offset()));
        }
    }

    fn write_some(&mut self) {
        let Some(f) = &mut self.file else { return };
        if f.layout.pending_bytes() >= WRITE_CHUNK && self.failed.is_none() {
            for (at, b) in f.layout.take() {
                if let Err(e) = log::write_at(&f.path, &f.handle, &b, at) {
                    self.failed = Some(e);
                    return;
                }
            }
        }
    }

    /// Ends the current part, which a record of its own was being laid out for.
    fn end_streaming(&mut self, seal: &Seal) {
        if let Some(w) = self.streaming.take() {
            let head = self.head(self.part, self.part + 1);
            let f = self.file.as_mut().unwrap();
            let (at, _) = w.finish(&mut f.layout, seal);
            self.indexed(head, at);
            self.held_from = self.part + 1;
            self.write_some();
        }
    }

    /// Gives the current part a position: the first part's own, or the next part's, which begins.
    pub(super) fn take_position(&mut self, seal: &Seal) -> u64 {
        if self.count == 0 && self.part == 0 {
            if self.streaming.is_some() {
                self.too_large
                    .get_or_insert_with(|| "a part's position must be taken before it outgrows a stage".into());
            }
            self.count = 1;
            return self.at.pos;
        }
        self.total += self.cur_len;
        self.cur_len = 0;
        if self.streaming.is_some() {
            self.end_streaming(seal);
        }
        self.part += 1;
        self.count += 1;
        self.starts.push(self.held.len() as u32);
        if self.held_bytes() > HELD {
            self.spill(seal);
        }
        self.at.pos + self.part
    }

    /// Ends the last part: what is held goes to the stage's file as its last record when it has one.
    pub(super) fn end(&mut self, seal: &Seal) {
        self.total += self.cur_len;
        self.cur_len = 0;
        if self.streaming.is_some() {
            self.end_streaming(seal);
            self.starts = vec![0];
            return;
        }
        if self.file.is_some() && self.held_from <= self.part {
            let head = self.head(self.held_from, self.part + 1);
            let f = self.file.as_mut().unwrap();
            let (at, _) = lay_parts(&mut f.layout, seal, head, &self.held, &self.starts);
            self.indexed(head, at);
            self.held.clear();
            self.starts = vec![0];
            self.held_from = self.part + 1;
        }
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
            layout: Layout::new(&self.cfg, 0, nonce, 0),
            path,
            handle,
            nonce,
        })
    }

    /// The held part `i`, when the stage holds it and it ended.
    pub(super) fn held_part(&self, i: u64) -> Option<&[u8]> {
        if i < self.held_from || i >= self.part || self.streaming.is_some() && i == self.part {
            return None;
        }
        let j = (i - self.held_from) as usize;
        let (s, e) = (self.starts[j] as usize, self.starts[j + 1] as usize);
        Some(&self.held[s..e])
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

#[cfg(test)]
mod tests {
    use super::*;

    struct Bytes(Vec<u8>);

    impl Payload for Bytes {
        fn read(&mut self, x: u64, n: usize) -> EngineResult<Vec<u8>> {
            let x = (x as usize).min(self.0.len());
            Ok(self.0[x..(x + n.min(self.0.len() - x))].to_vec())
        }
    }

    #[test]
    fn every_part_is_where_its_record_s_table_says() {
        for parts in [2usize, 3, 63, 64, 65, SKIP - 1, SKIP, SKIP + 1, 3 * SKIP + 7] {
            let lens: Vec<u64> = (0..parts).map(|i| [0, 1, 5, 127, 128, 300][i % 6]).collect();
            let mut payload = table(&lens);
            for (i, n) in lens.iter().enumerate() {
                payload.extend(std::iter::repeat_n(i as u8, *n as usize));
            }
            let whole = parts_of(&payload, parts as u64).unwrap();
            let mut src = Bytes(payload.clone());
            for (i, n) in lens.iter().enumerate() {
                let (x, len) = part_range(&mut src, parts as u64, i as u64).unwrap().unwrap();
                assert_eq!((len, (x as usize, len as usize)), (*n, whole[i]), "{parts} parts, part {i}");
                assert!(payload[x as usize..(x + len) as usize].iter().all(|b| *b == i as u8));
            }
            assert_eq!(part_range(&mut src, parts as u64, parts as u64).unwrap(), None);
        }
    }
}
