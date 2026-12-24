//! Extra blocks of runs, and repairing runs with them. Beside `run-….run` is `run-….ecc` with records of extra blocks
//! (`ecc::parity`), whose tables also hold the checksums that say which blocks of a damaged run are bad.
//!
//! An `.ecc` is never beside a run it wasn't made for: `Keyspace::put_in_place` deletes an old one before it puts a run
//! there, and puts the new one there once the run is durable. So one whose range no run has means that a run is lost.
//!
//! Engine builds that don't know these files ignore them. They delete an unfinished `.ecc.tmp`, as they do any
//! `run-….tmp`.

use std::collections::{BTreeMap, HashSet, VecDeque};
use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use super::run::{parse_run_name, run_name};
use crate::disk::{self, DataFile};
use crate::ecc::BlockSums;
use crate::ecc::parity::{Blocks, Covers, Record, SECTION, STRETCH, Shape, make_record, read_record};
use crate::ecc::repaired::{DamagedFile, Repaired, RepairedFile, write_back};
use crate::sync::lock;

/// The records of a run. `total` is the run's length in the last one, and 0 in the others, which are made before it is
/// known. A run's end has its index and footer, and is in a small record, so that one is spread over at least 8
/// stretches: 40 bad blocks in a row are more than the 128 KiB a file system loses at once if it compresses.
pub(super) const SHAPE: Shape = Shape {
    magic: b"STRUNECC",
    block: if cfg!(test) { 64 } else { 4 << 10 },
    per: if cfg!(test) { 10 * STRETCH } else { SECTION },
    least_stretches: 8,
};

const BLOCK: u64 = SHAPE.block;

/// The flushes a run covers, which name it.
pub type RunId = (u64, u64);

pub(super) fn ecc_name((lo, hi): RunId) -> String {
    run_name(lo, hi).replace(".run", ".ecc")
}

pub(super) fn parse_ecc_name(name: &str) -> Option<RunId> {
    parse_run_name(&format!("{}.run", name.strip_suffix(".ecc")?))
}

/// Where the extra blocks of a run being written at `run` are made.
pub(super) fn ecc_tmp(run: &Path) -> PathBuf {
    run.with_extension("ecc.tmp")
}

/// Makes the extra blocks of a run. It takes the checksums of the run's bytes in order, and reads them back from the
/// run's file for each record.
pub(super) struct Maker {
    run: PathBuf,
    out: PathBuf,
    handle: File,
    /// The run up to here has its records.
    start: u64,
    /// Of the bytes from `start` on.
    sums: BlockSums,
}

impl Maker {
    pub(super) fn new(run: &Path, out: &Path) -> io::Result<Maker> {
        let handle = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(out)?;
        Ok(Maker {
            run: run.to_path_buf(),
            out: out.to_path_buf(),
            handle,
            start: 0,
            sums: BlockSums::default(),
        })
    }

    pub(super) fn extend(&mut self, bytes: &[u8]) {
        self.sums.extend(BLOCK, bytes);
    }

    /// Whether `write_full` has something to do. The last record is left to `finish`, so there must be more bytes than
    /// a record covers.
    pub(super) fn is_full(&self) -> bool {
        self.sums.len > SHAPE.section()
    }

    /// Writes the records that are full. The run's file must have all bytes given so far.
    pub(super) fn write_full(&mut self) -> io::Result<()> {
        while self.is_full() {
            self.write_record(SHAPE.section(), 0)?;
        }
        Ok(())
    }

    /// Writes the rest, now that the run is complete, and syncs.
    pub(super) fn finish(&mut self) -> io::Result<()> {
        self.write_full()?;
        self.write_record(self.sums.len, self.start + self.sums.len)?;
        disk::sync(&self.out, &self.handle)
    }

    fn write_record(&mut self, len: u64, total: u64) -> io::Result<()> {
        let covers = Covers {
            file: 0,
            total,
            start: self.start,
            len,
        };
        let run = DataFile::open(&self.run)?;
        let record = make_record(&SHAPE, covers, |(from, to), buf| {
            buf.resize((to - from) as usize, 0);
            run.read_exact_at(buf, from)?;
            let crcs = &self.sums.crcs[((from - self.start) / BLOCK) as usize..];
            let same = |(block, crc): (&[u8], &u32)| crc32c::crc32c(block) == *crc;
            if buf.chunks(BLOCK as usize).zip(crcs).all(same) {
                return Ok(());
            }
            let name = self.run.display();
            Err(io::Error::other(format!("{name} doesn't read as it was written")))
        })?;
        let at = self.start / SHAPE.section() * SHAPE.full_record();
        disk::write_hooked(&self.out, &self.handle, &record, at)?;
        self.sums.crcs.drain(..len.div_ceil(BLOCK) as usize);
        self.sums.len -= len;
        self.start += len;
        Ok(())
    }
}

/// Writes `end` over the end of a run that isn't in place yet, and makes the extra blocks fit.
pub(super) fn change_end(run: &Path, end: &[u8]) -> io::Result<()> {
    let out = ecc_tmp(run);
    let bad = || io::Error::other(format!("{} doesn't read as it was written", run.display()));
    let (reader, len) = DataFile::open_len(run).ok_or_else(bad)?;
    let (ecc, size) = DataFile::open_len(&out).ok_or_else(bad)?;
    let at = len - end.len() as u64;
    let start = at - at % SHAPE.section();
    let mut crcs = Vec::new();
    for index in start / SHAPE.section()..len.div_ceil(SHAPE.section()) {
        let record = read_record(&SHAPE, &ecc, size, 0, index).ok_or_else(bad)?;
        crcs.extend(record.table.data);
    }
    let from = at - at % BLOCK;
    let changed = crcs.split_off(((from - start) / BLOCK) as usize);
    let mut bytes = vec![0; (len - from) as usize];
    reader.read_exact_at(&mut bytes, from)?;
    if !bytes.chunks(BLOCK as usize).map(crc32c::crc32c).eq(changed) {
        return Err(bad());
    }
    bytes[(at - from) as usize..].copy_from_slice(end);
    crcs.extend(bytes.chunks(BLOCK as usize).map(crc32c::crc32c));

    let handle = OpenOptions::new().write(true).open(run)?;
    disk::write_hooked(run, &handle, end, at)?;
    disk::sync(run, &handle)?;
    let mut maker = Maker {
        run: run.to_path_buf(),
        handle: OpenOptions::new().write(true).open(&out)?,
        out,
        start,
        sums: BlockSums { len: len - start, crcs },
    };
    maker.finish()
}

/// A record of a run's extra blocks, by its index.
pub(super) type Known = (RunId, u64, Record);

type Waiting = Box<dyn Fn() + Send + Sync>;

/// Repairs the runs in a directory.
pub struct Repairs {
    dir: PathBuf,
    read_only: bool,
    /// Held during a repair.
    one: Mutex<()>,
    /// Ranges of runs, by where they start, that couldn't be repaired, which isn't tried again.
    lost: Mutex<HashSet<(RunId, u64)>>,
    repaired: Mutex<BTreeMap<RunId, Repaired>>,
    damaged: Mutex<BTreeMap<RunId, DamagedFile>>,
    /// Runs whose extra blocks are to be made, or made again.
    unprotected: Mutex<VecDeque<RunId>>,
    waiting: OnceLock<Waiting>,
}

/// The good bytes of a range of a run, as far as they could be had, and the blocks that had to be rebuilt.
struct Mended {
    bytes: Option<Vec<u8>>,
    rebuilt: Blocks,
}

impl Repairs {
    pub(super) fn new(dir: &Path, read_only: bool) -> Repairs {
        Repairs {
            dir: dir.to_path_buf(),
            read_only,
            one: Mutex::default(),
            lost: Mutex::default(),
            repaired: Mutex::default(),
            damaged: Mutex::default(),
            unprotected: Mutex::default(),
            waiting: OnceLock::new(),
        }
    }

    pub(super) fn dir(&self) -> &Path {
        &self.dir
    }

    pub(super) fn run_path(&self, (lo, hi): RunId) -> PathBuf {
        self.dir.join(run_name(lo, hi))
    }

    pub(super) fn ecc_path(&self, id: RunId) -> PathBuf {
        self.dir.join(ecc_name(id))
    }

    /// Sets what is called when a run waits for extra blocks.
    pub(super) fn when_unprotected(&self, f: Waiting) {
        let _ = self.waiting.set(f);
    }

    pub(super) fn protect_later(&self, id: RunId) {
        let mut waiting = lock(&self.unprotected);
        if self.read_only || waiting.contains(&id) {
            return;
        }
        waiting.push_back(id);
        drop(waiting);
        if let Some(f) = self.waiting.get() {
            f();
        }
    }

    pub(super) fn next_unprotected(&self) -> Option<RunId> {
        lock(&self.unprotected).pop_front()
    }

    pub(super) fn drop_waiting(&self, id: RunId) {
        lock(&self.unprotected).retain(|w| *w != id);
    }

    /// Whether a run of `len` bytes has an `.ecc` of the right size.
    pub(super) fn seems_protected(&self, id: RunId, len: u64) -> bool {
        fs::metadata(self.ecc_path(id)).is_ok_and(|m| m.len() == SHAPE.records_size(len))
    }

    /// The length a run had, by its extra blocks.
    pub(super) fn stored_len(&self, id: RunId) -> Option<u64> {
        let (ecc, size) = DataFile::open_len(&self.ecc_path(id))?;
        let last = size.div_ceil(SHAPE.full_record()).checked_sub(1)?;
        let total = read_record(&SHAPE, &ecc, size, 0, last)?.table.covers.total;
        (total > 0).then_some(total)
    }

    /// What `parse` makes of the `len` bytes of a run at `from`, repaired. To be called when they couldn't be read, or
    /// weren't what they should be. None if they can't be repaired.
    pub(super) fn restore<T>(
        &self,
        id: RunId,
        from: u64,
        len: u64,
        parse: impl Fn(Vec<u8>) -> Result<T, String>,
    ) -> Option<T> {
        if lock(&self.lost).contains(&(id, from)) {
            return None;
        }
        let _one = lock(&self.one);
        let path = self.run_path(id);
        let run = open_or_missing(&path)?;
        let mended = self.mend(id, &run, from, from + len);
        drop(run);
        if !mended.rebuilt.is_empty() {
            let written = !self.read_only && {
                let written = write_back(&path, BLOCK, &mended.rebuilt);
                if let Err(e) = &written {
                    eprintln!("st-engine: can't write the repaired blocks of {}: {e}", path.display());
                }
                written.is_ok()
            };
            self.repaired(id, &mended.rebuilt, written);
        }
        let whole = mended.bytes.and_then(|bytes| parse(bytes).ok());
        if whole.is_none() {
            lock(&self.lost).insert((id, from));
            let mut damaged = lock(&self.damaged);
            let name = run_name(id.0, id.1);
            damaged.entry(id).or_insert_with(|| DamagedFile::new(name)).add(from);
        }
        whole
    }

    /// Forgets what was lost of a run: it was written again, or all of it could be read.
    pub(super) fn forget(&self, id: RunId) {
        lock(&self.lost).retain(|(of, _)| *of != id);
    }

    fn repaired(&self, id: RunId, blocks: &Blocks, written: bool) {
        let offsets: Vec<u64> = blocks.iter().map(|(b, _)| b * BLOCK).collect();
        lock(&self.repaired).entry(id).or_default().add(&offsets, written);
    }

    fn mend(&self, id: RunId, run: &DataFile, from: u64, to: u64) -> Mended {
        let mut out = Vec::with_capacity((to - from) as usize);
        let mut rebuilt = BTreeMap::new();
        let whole = self.mend_into(id, run, (from, to), &mut out, &mut rebuilt);
        Mended {
            bytes: whole.map(|()| out),
            rebuilt: rebuilt.into_iter().collect(),
        }
    }

    fn mend_into(
        &self,
        id: RunId,
        run: &DataFile,
        (from, to): (u64, u64),
        out: &mut Vec<u8>,
        rebuilt: &mut BTreeMap<u64, Vec<u8>>,
    ) -> Option<()> {
        let (ecc, size) = DataFile::open_len(&self.ecc_path(id))?;
        let mut record: Option<(u64, Record)> = None;
        let mut whole = true;
        let mut lost = false;
        for b in from / BLOCK..to.div_ceil(BLOCK) {
            let (index, i) = (b / SHAPE.per, b % SHAPE.per);
            if record.as_ref().is_none_or(|(n, _)| *n != index) {
                record = read_record(&SHAPE, &ecc, size, 0, index).map(|r| (index, r));
                whole &= record.as_ref().is_some_and(|(_, r)| r.whole);
            }
            let r = record.as_ref().map(|(_, r)| r).filter(|r| i < r.blocks());
            let Some(r) = r else {
                lost = true;
                continue;
            };
            if !rebuilt.contains_key(&b)
                && let Some(good) = good_block(run, r, i)
            {
                out.extend_from_slice(part_of(&good, b, (from, to)));
                continue;
            }
            if !rebuilt.contains_key(&b) {
                let (blocks, extra_whole) = r.rebuild(&ecc, i, |i| good_block(run, r, i));
                whole &= extra_whole;
                let blocks = blocks.unwrap_or_default().into_iter();
                rebuilt.extend(blocks.map(|(i, block)| (index * SHAPE.per + i, block)));
            }
            match rebuilt.get(&b) {
                Some(block) => out.extend_from_slice(part_of(block, b, (from, to))),
                None => lost = true,
            }
        }
        if !whole {
            self.protect_later(id);
        }
        (!lost).then_some(())
    }

    /// A run that has extra blocks but no file, if they are enough to make it.
    pub(super) fn missing_run(&self, id: RunId) -> Option<Vec<u8>> {
        let len = self.stored_len(id)?;
        let _one = lock(&self.one);
        // A run that can be made from its extra blocks alone has at most 5 blocks in each stretch.
        if len > SHAPE.section() {
            return None;
        }
        let mended = self.mend(id, &DataFile::Memory(Vec::new()), 0, len);
        let bytes = mended.bytes?;
        let write = || -> io::Result<()> {
            let path = self.run_path(id);
            let tmp = path.with_extension("tmp");
            let handle = disk::open_to_write(&tmp)?;
            disk::write_hooked(&tmp, &handle, &bytes, 0)?;
            disk::sync(&tmp, &handle)?;
            drop(handle);
            disk::rename(&tmp, &path)?;
            disk::sync_dir(&self.dir)
        };
        let written = !self.read_only && write().is_ok();
        self.repaired(id, &mended.rebuilt, written);
        Some(bytes)
    }

    /// Cuts off what is after the end of a run.
    pub(super) fn cut(&self, id: RunId, len: u64) {
        let path = self.run_path(id);
        let cut = || -> io::Result<()> {
            let handle = OpenOptions::new().write(true).open(&path)?;
            crate::faults::set_len(&path, len)?;
            handle.set_len(len)?;
            disk::sync(&path, &handle)
        };
        let written = !self.read_only && cut().is_ok();
        lock(&self.repaired).entry(id).or_default().add(&[len], written);
    }

    /// Reads a part of a run and repairs its bad blocks; how many bytes were read, or None if the part has no table.
    /// `known` keeps the record used last. `from` starts a block.
    pub(super) fn check(
        &self,
        id: RunId,
        from: u64,
        len: u64,
        known: &mut Option<Known>,
    ) -> Option<u64> {
        let index = from / SHAPE.section();
        if known.as_ref().is_none_or(|(i, n, _)| (*i, *n) != (id, index)) {
            let (ecc, size) = DataFile::open_len(&self.ecc_path(id))?;
            *known = Some((id, index, read_record(&SHAPE, &ecc, size, 0, index)?));
        }
        let record = &known.as_ref()?.2;
        let covers = record.table.covers;
        let left = (covers.start + covers.len).checked_sub(from);
        let len = len.min(left.filter(|n| *n > 0)?);
        let run = open_or_missing(&self.run_path(id))?;
        run.uncache(from, len);
        let bad: Vec<u64> = (from..from + len)
            .step_by(BLOCK as usize)
            .filter(|at| good_block(&run, record, at / BLOCK % SHAPE.per).is_none())
            .collect();
        for at in bad {
            let len = BLOCK.min(covers.start + covers.len - at);
            self.restore(id, at, len, |_| Ok(()));
        }
        run.uncache(from, len);
        Some(len)
    }

    /// Reads record `index` of a run of `len` bytes, and has the run's extra blocks made again if it is bad. How many
    /// bytes it read, or None if there is no such record.
    pub(super) fn check_extra(&self, id: RunId, len: u64, index: u64) -> Option<u64> {
        if index >= len.div_ceil(SHAPE.section()) {
            return None;
        }
        let good = DataFile::open_len(&self.ecc_path(id)).is_some_and(|(ecc, size)| {
            let at = index * SHAPE.full_record();
            ecc.uncache(at, SHAPE.full_record());
            let record = read_record(&SHAPE, &ecc, size, 0, index);
            let good = size == SHAPE.records_size(len) && record.is_some_and(|r| r.whole && r.extra_is_whole(&ecc));
            ecc.uncache(at, SHAPE.full_record());
            good
        });
        if !good {
            self.protect_later(id);
        }
        Some(SHAPE.full_record())
    }

    pub(super) fn repaired_files(&self) -> Vec<RepairedFile> {
        let repaired = lock(&self.repaired);
        repaired
            .iter()
            .map(|((lo, hi), r)| r.report(run_name(*lo, *hi)))
            .collect()
    }

    pub(super) fn damaged_files(&self) -> Vec<DamagedFile> {
        lock(&self.damaged).values().cloned().collect()
    }
}

/// Where the next record begins to cover, after the one that covers `offset`.
pub(super) fn after_record(offset: u64) -> u64 {
    (offset / SHAPE.section() + 1) * SHAPE.section()
}

/// A run that is missing reads as if it were empty.
fn open_or_missing(path: &Path) -> Option<DataFile> {
    match DataFile::open(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Some(DataFile::Memory(Vec::new())),
        f => f.ok(),
    }
}

/// Block `i` of what a record covers, if the run has it as the table says.
fn good_block(run: &DataFile, record: &Record, i: u64) -> Option<Vec<u8>> {
    let covers = record.table.covers;
    let mut bytes = vec![0; BLOCK.min(covers.len - i * BLOCK) as usize];
    run.read_exact_at(&mut bytes, covers.start + i * BLOCK).ok()?;
    (crc32c::crc32c(&bytes) == record.table.data[i as usize]).then_some(bytes)
}

/// What block `b` has of the bytes `from..to`.
fn part_of(block: &[u8], b: u64, (from, to): (u64, u64)) -> &[u8] {
    let start = b * BLOCK;
    let end = (to - start).min(block.len() as u64);
    &block[(from.saturating_sub(start).min(end)) as usize..end as usize]
}
