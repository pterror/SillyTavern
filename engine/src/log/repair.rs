//! What lets the log be repaired, and the repairs. Beside a finished log file is a file of extra blocks
//! (`parity-….ecc`). The growing file has extra blocks for each full stretch (`parity-….part`), and a second copy of
//! the bytes after those (`copy-….tail`), which is deleted once its stretch has extra blocks. A finished file keeps
//! both until its `.ecc` is on disk.
//!
//! All of them are written after the commits they protect, from log blocks that matched their checksums. While the log
//! is open, whatever they give must match the checksum held for the log block. Opening the growing file has no such
//! checksums; there the checksum of the commit group decides, which can't tell an old group at the same place from the
//! right one. So `settle` deletes what differs from the opened log before anything is appended to it.
//!
//! Engine builds that don't know these files ignore them.

use std::collections::{BTreeMap, BTreeSet, HashSet, VecDeque};
use std::fs::{self, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use super::parity::{Blocks, Builder, SECTION, STRETCH, read_record, record_size, records_size};
use super::sums::{LISTED, Sums};
use super::{
    Config, Corruption, Log, LogError, LogFile, LogResult, Shared, file_name, find_damage,
    parse_file_name, position, split, sync_dir, whole_group_at, write_hooked,
};
use crate::faults;

/// Stretches whose extra blocks are synced together.
const AT_ONCE: usize = 16;

/// Bytes read at a time to make a finished file's extra blocks, in blocks.
const READ_BLOCKS: u64 = 64;

fn stretch_bytes(cfg: &Config) -> u64 {
    STRETCH * cfg.block_size
}

fn beside(cfg: &Config, file: u64, prefix: &str, end: &str) -> String {
    let name = file_name(cfg, file);
    name.replace("log-", prefix).replace(".blk", end)
}

pub(super) fn ecc_name(cfg: &Config, file: u64) -> String {
    beside(cfg, file, "parity-", ".ecc")
}

fn part_name(cfg: &Config, file: u64) -> String {
    beside(cfg, file, "parity-", ".part")
}

/// Named by the number of the first block copied, as log files are.
fn copy_name(cfg: &Config, file: u64, stretch: u64) -> String {
    let first = position(file, stretch * stretch_bytes(cfg)) / cfg.block_size;
    format!("copy-{first:016x}.tail")
}

fn parse_copy_name(cfg: &Config, name: &str) -> Option<(u64, u64)> {
    let hex = name.strip_prefix("copy-")?.strip_suffix(".tail")?;
    let first = u64::from_str_radix(hex, 16).ok()?;
    let (file, offset) = split(first.checked_mul(cfg.block_size)?);
    let stretch = offset / stretch_bytes(cfg);
    (copy_name(cfg, file, stretch) == name).then_some((file, stretch))
}

/// The log file that a file of extra blocks belongs to, and the end of its name.
fn parse_parity_name<'a>(cfg: &Config, name: &'a str) -> Option<(u64, &'a str)> {
    let (number, end) = name.strip_prefix("parity-")?.split_once('.')?;
    let file = parse_file_name(cfg, &format!("log-{number}.blk"))?;
    Some((file, end))
}

type Copies = BTreeMap<u64, BTreeSet<u64>>;

/// The copies in a log's directory, by file and stretch, and the last log file that has a copy or a `.part`.
pub(super) fn list(cfg: &Config, dir: &Path) -> io::Result<(Copies, Option<u64>)> {
    let (mut copies, mut last) = (Copies::new(), None);
    let entries = match fs::read_dir(dir) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok((copies, last)),
        r => r?,
    };
    for e in entries {
        let Ok(name) = e?.file_name().into_string() else {
            continue;
        };
        if let Some((file, stretch)) = parse_copy_name(cfg, &name) {
            copies.entry(file).or_default().insert(stretch);
            last = last.max(Some(file));
        } else if let Some((file, "part")) = parse_parity_name(cfg, &name) {
            last = last.max(Some(file));
        }
    }
    Ok((copies, last))
}

fn remove(path: &Path) -> io::Result<()> {
    faults::op(faults::Op::Remove, path)?;
    match fs::remove_file(path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

fn open_len(path: &Path) -> Option<(LogFile, u64)> {
    let f = LogFile::open(path).ok()?;
    let len = fs::metadata(path).ok()?.len();
    Some((f, len))
}

/// Log blocks that were rebuilt since the store was opened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepairedFile {
    pub file: String,
    pub blocks: u64,
    /// Where they are, up to a limit.
    pub offsets: Vec<u64>,
    /// All of them were written back. If not, the disk refused it or the log is open read-only, and each read of
    /// them rebuilds them.
    pub written: bool,
}

/// How far the growing file is protected.
#[derive(Default)]
struct Work {
    file: Option<u64>,
    /// Full stretches seen so far, and those among them that still need extra blocks.
    full: u64,
    todo: BTreeSet<u64>,
    /// The stretch being copied, and how many of its bytes are.
    copied: Option<(u64, u64)>,
    failing: bool,
}

#[derive(Default)]
pub(super) struct Repairs {
    copies: Mutex<Copies>,
    /// Locked before all other locks here.
    work: Mutex<Work>,
    /// Finished files that may need extra blocks.
    unprotected: Mutex<VecDeque<u64>>,
    /// Files whose extra blocks were found damaged.
    remake: Mutex<HashSet<u64>>,
    /// Held during a repair.
    one: Mutex<()>,
    /// Blocks that couldn't be rebuilt, which isn't tried again.
    lost: Mutex<HashSet<(u64, u64)>>,
    repaired: Mutex<BTreeMap<u64, Repaired>>,
}

/// Offsets of a file's repaired blocks.
#[derive(Default)]
struct Repaired {
    all: BTreeSet<u64>,
    unwritten: BTreeSet<u64>,
}

impl Repairs {
    pub(super) fn new(copies: Copies) -> Repairs {
        Repairs {
            copies: Mutex::new(copies),
            ..Repairs::default()
        }
    }
}

/// A log file as its commit groups are in the best of its sources.
pub(super) struct Mended {
    /// Whole groups from the start of the file on.
    pub(super) good: Vec<u8>,
    /// A source has more bytes.
    pub(super) cut: bool,
    /// Whole groups that a source has after them, and what is damaged before those.
    pub(super) corruption: Option<Corruption>,
    /// Offsets of the blocks of `good` that differ from the log file's.
    pub(super) changed: Vec<u64>,
    /// The file was at least this long, by its copies and extra blocks.
    pub(super) stored_to: u64,
    /// The disk didn't return a block of the log file after `good`.
    pub(super) unread_after: Option<io::Error>,
}

/// The first `len` bytes of a file, and the offsets of the blocks that the disk didn't return, which are zeros.
fn read_all(cfg: &Config, f: &LogFile, len: u64) -> (Vec<u8>, BTreeMap<u64, io::Error>) {
    let mut bytes = vec![0; len as usize];
    let mut unread = BTreeMap::new();
    if f.read_at(&mut bytes, 0).is_err() {
        for (i, b) in bytes.chunks_mut(cfg.block_size as usize).enumerate() {
            let at = i as u64 * cfg.block_size;
            if let Err(e) = f.read_at(b, at) {
                b.fill(0);
                unread.insert(at, e);
            }
        }
    }
    (bytes, unread)
}

fn overlay(bytes: &mut Vec<u8>, at: u64, over: &[u8]) {
    let (at, end) = (at as usize, at as usize + over.len());
    if bytes.len() < end {
        bytes.resize(end, 0);
    }
    bytes[at..end].copy_from_slice(over);
}

/// Follows the groups of a log file from `from`, before which they are whole, taking each from the first of these where
/// it passes its checksum: the file, the file with blocks rebuilt from its `.part`, and that with its copies over it.
pub(super) fn mend(
    cfg: &Config,
    dir: &Path,
    file: u64,
    copies: &BTreeSet<u64>,
    from: u64,
) -> io::Result<Mended> {
    let block = cfg.block_size as usize;
    let path = dir.join(file_name(cfg, file));
    let (log, mut unread) = match LogFile::open(&path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => (Vec::new(), BTreeMap::new()),
        f => read_all(cfg, &f?, fs::metadata(&path)?.len()),
    };
    let mut stored_to = 0;
    let copies: Vec<(u64, Vec<u8>)> = copies
        .iter()
        .filter_map(|s| Some((s * stretch_bytes(cfg), read_copy(cfg, dir, file, *s)?)))
        .collect();
    let mut rebuilt = log.clone();
    if let Some((f, size)) = open_len(&dir.join(part_name(cfg, file))) {
        for s in 0..size.div_ceil(record_size(cfg, STRETCH)) {
            let Some(record) = read_record(cfg, &f, size, file, STRETCH, s) else {
                continue;
            };
            let start = record.table.start;
            stored_to = stored_to.max(start + record.table.len);
            let copy = copies.iter().find(|(at, _)| *at == start).map(|(_, b)| b);
            let block_of = |bytes: &[u8], at: u64, crc: u32| {
                let b = bytes.get(at as usize..at as usize + block)?;
                (crc32c::crc32c(b) == crc).then(|| b.to_vec())
            };
            let mut data = Vec::new();
            for (i, crc) in (0u64..).zip(&record.table.data) {
                let at = i * cfg.block_size;
                let mut b = block_of(&rebuilt, start + at, *crc);
                if b.is_none() {
                    b = copy.and_then(|c| block_of(c, at, *crc));
                    if let Some(b) = &b {
                        overlay(&mut rebuilt, start + at, b);
                    }
                }
                data.push(b);
            }
            if data.iter().any(Option::is_none) {
                for (i, b) in record.rebuild(cfg, &f, 0, &data).0.unwrap_or_default() {
                    overlay(&mut rebuilt, start + i * cfg.block_size, &b);
                }
            }
        }
    }
    let mut copied = rebuilt.clone();
    for (start, bytes) in &copies {
        stored_to = stored_to.max(start + bytes.len() as u64);
        overlay(&mut copied, *start, bytes);
    }

    let group = |bytes: &[u8], at: u64| {
        let rest = bytes.get(at as usize..)?;
        whole_group_at(cfg.block_size, file, rest, at, at)
    };
    let mut good = log.get(..from as usize).unwrap_or_default().to_vec();
    // Where the next group starts that is whole in the log file.
    let mut next_whole = None;
    loop {
        let at = good.len() as u64;
        if let Some(end) = group(&log, at) {
            good.extend_from_slice(&log[at as usize..end as usize]);
            continue;
        }
        if next_whole.is_none_or(|n| n < at) {
            let rest = log.get(at as usize..).unwrap_or_default();
            next_whole = Some(find_damage(cfg, file, rest, at).map_or(u64::MAX, |c| c.damaged_to));
        }
        let found = [&rebuilt, &copied].into_iter().find_map(|bytes| {
            let end = group(bytes, at).filter(|end| Some(*end) <= next_whole)?;
            Some(&bytes[at as usize..end as usize])
        });
        match found {
            Some(bytes) => good.extend_from_slice(bytes),
            None => break,
        }
    }
    let mut rests: Vec<&[u8]> = [&log, &rebuilt, &copied]
        .into_iter()
        .filter_map(|bytes| bytes.get(good.len()..).filter(|rest| !rest.is_empty()))
        .collect();
    rests.dedup();
    let corruption = rests
        .iter()
        .find_map(|rest| find_damage(cfg, file, rest, good.len() as u64));
    let cut = !rests.is_empty();
    let changed = (0u64..)
        .step_by(block)
        .zip(good.chunks(block))
        .filter(|(at, b)| {
            unread.contains_key(at) || log.get(*at as usize..*at as usize + b.len()) != Some(b)
        })
        .map(|(at, _)| at)
        .collect();
    Ok(Mended {
        cut,
        corruption,
        changed,
        stored_to,
        unread_after: unread.split_off(&(good.len() as u64)).into_values().next(),
        good,
    })
}

fn read_copy(cfg: &Config, dir: &Path, file: u64, stretch: u64) -> Option<Vec<u8>> {
    let (f, len) = open_len(&dir.join(copy_name(cfg, file, stretch)))?;
    Some(read_all(cfg, &f, len.min(stretch_bytes(cfg))).0)
}

/// Whether the copies or extra blocks of a growing file reach past `end`.
pub(super) fn reaches_past(
    cfg: &Config,
    dir: &Path,
    file: u64,
    copies: &BTreeSet<u64>,
    end: u64,
) -> bool {
    let len = |name: String| fs::metadata(dir.join(name)).map_or(0, |m| m.len());
    let stretches = len(part_name(cfg, file)).div_ceil(record_size(cfg, STRETCH));
    stretches * stretch_bytes(cfg) > end
        || copies
            .iter()
            .any(|s| s * stretch_bytes(cfg) + len(copy_name(cfg, file, *s)) > end)
}

/// Makes a log file what `mend` found, up to the end of its last group. Only for a file nothing is appended to
/// meanwhile. The copies and extra blocks stay as they are, so a write that is cut short can be done again.
pub(super) fn write_mended(cfg: &Config, dir: &Path, file: u64, m: &Mended) -> io::Result<()> {
    let path = dir.join(file_name(cfg, file));
    let created = !path.exists();
    let handle = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(&path)?;
    for at in &m.changed {
        let end = m.good.len().min((at + cfg.block_size) as usize);
        // A full block, since a disk that can't read a block can't change a part of it.
        let mut bytes = m.good[*at as usize..end].to_vec();
        bytes.resize(cfg.block_size as usize, 0);
        write_hooked(&path, &handle, &bytes, *at)?;
    }
    faults::set_len(&path, m.good.len() as u64)?;
    handle.set_len(m.good.len() as u64)?;
    faults::op(faults::Op::Sync, &path)?;
    handle.sync_data()?;
    if created {
        sync_dir(dir)?;
    }
    Ok(())
}

impl Shared {
    fn beside(&self, name: String) -> PathBuf {
        self.dir.join(name)
    }

    pub(super) fn copies_of(&self, file: u64) -> BTreeSet<u64> {
        let copies = self.repairs.copies.lock().unwrap();
        copies.get(&file).cloned().unwrap_or_default()
    }

    /// Whether a finished file still has what protected it while it grew.
    pub(super) fn has_growing_protection(&self, file: u64) -> bool {
        !self.copies_of(file).is_empty() || self.beside(part_name(&self.cfg, file)).exists()
    }

    /// Appends the blocks `from..to` to `buf`, each checked against its checksum and, if it doesn't match, repaired
    /// if `repair`. `from` starts a block, and `to` ends one or is the end of the file.
    pub(super) fn read_blocks(
        &self,
        file: u64,
        reader: &LogFile,
        sums: &Sums,
        (from, to): (u64, u64),
        repair: bool,
        buf: &mut Vec<u8>,
    ) -> LogResult<()> {
        let old = buf.len();
        let (end, crcs) = sums.expected(from, to);
        buf.resize(old + (end - from) as usize, 0);
        let read = reader.read_at(&mut buf[old..], from);
        let offsets = (from..).step_by(self.cfg.block_size as usize);
        for ((offset, crc), block) in offsets
            .zip(crcs)
            .zip(buf[old..].chunks_mut(self.cfg.block_size as usize))
        {
            let mut unread = false;
            if read.is_err() {
                block.fill(0);
                unread = reader.read_at(block, offset).is_err();
            }
            if !unread && (crc32c::crc32c(block) == crc || sums.was_unread(offset)) {
                continue;
            }
            let good = if repair {
                self.repair(file, sums, offset / self.cfg.block_size)
            } else {
                None
            };
            match good {
                Some(good) => block.copy_from_slice(&good[..block.len()]),
                None => {
                    buf.truncate(old);
                    return Err(self.found_block(file, offset));
                }
            }
        }
        Ok(())
    }

    /// The block as the log file has it, if it matches its checksum.
    fn good_block(&self, log: &LogFile, sums: &Sums, b: u64) -> Option<Vec<u8>> {
        let (len, crc) = sums.block(b)?;
        let mut bytes = vec![0; len];
        log.read_at(&mut bytes, b * self.cfg.block_size).ok()?;
        (crc32c::crc32c(&bytes) == crc).then_some(bytes)
    }

    /// The block with the copy's bytes over those of the log file, which may have more of them than were copied.
    fn copied_block(&self, file: u64, log: &LogFile, sums: &Sums, b: u64) -> Option<Vec<u8>> {
        let (len, crc) = sums.block(b)?;
        let stretch = b / STRETCH;
        if !self.copies_of(file).contains(&stretch) {
            return None;
        }
        let mut bytes = vec![0; len];
        if log.read_at(&mut bytes, b * self.cfg.block_size).is_err() {
            bytes.fill(0);
        }
        let copy = LogFile::open(&self.beside(copy_name(&self.cfg, file, stretch))).ok()?;
        copy.read_at(&mut bytes, b % STRETCH * self.cfg.block_size)
            .ok()?;
        (crc32c::crc32c(&bytes) == crc).then_some(bytes)
    }

    /// The bad blocks of the stretch of `b`, from a file of extra blocks.
    fn rebuilt_blocks(
        &self,
        file: u64,
        log: &LogFile,
        sums: &Sums,
        b: u64,
        name: String,
        per: u64,
    ) -> Option<Blocks> {
        let cfg = &self.cfg;
        let (f, size) = open_len(&self.beside(name))?;
        let record = read_record(cfg, &f, size, file, per, b / per);
        let record = record.filter(|r| sums.has(r.table.start, &r.table.data));
        let make_again = || {
            if per == SECTION {
                self.make_ecc_again(file);
            }
        };
        let Some(record) = record else {
            make_again();
            return None;
        };
        let first = b / per * per;
        let mut found = Vec::new();
        let data: Vec<Option<Vec<u8>>> = record
            .members(b % per)
            .map(|i| {
                self.good_block(log, sums, first + i).or_else(|| {
                    let block = self.copied_block(file, log, sums, first + i)?;
                    found.push((first + i, block.clone()));
                    Some(block)
                })
            })
            .collect();
        let (rebuilt, whole) = record.rebuild(cfg, &f, b % per, &data);
        if !whole || !record.whole {
            make_again();
        }
        found.extend(rebuilt?.into_iter().map(|(i, block)| (first + i, block)));
        Some(found)
    }

    /// Block `b`, if the copy or the extra blocks give it. It and what else had to be rebuilt for it are written back
    /// in place: only bad blocks are written, so a write that is cut short loses nothing.
    fn repair(&self, file: u64, sums: &Sums, b: u64) -> Option<Vec<u8>> {
        if sums.is_damaged() || self.repairs.lost.lock().unwrap().contains(&(file, b)) {
            return None;
        }
        let _one = self.repairs.one.lock().unwrap();
        let path = self.dir.join(file_name(&self.cfg, file));
        let log = LogFile::open(&path).ok()?;
        if let Some(good) = self.good_block(&log, sums, b) {
            return Some(good);
        }
        let ecc = || (ecc_name(&self.cfg, file), SECTION);
        let part = || (part_name(&self.cfg, file), STRETCH);
        let found = self
            .copied_block(file, &log, sums, b)
            .map(|block| vec![(b, block)])
            .or_else(|| {
                [ecc(), part()]
                    .into_iter()
                    .find_map(|(name, per)| self.rebuilt_blocks(file, &log, sums, b, name, per))
            });
        drop(log);
        let Some(found) = found else {
            self.repairs.lost.lock().unwrap().insert((file, b));
            return None;
        };
        let offsets: Vec<u64> = found.iter().map(|(b, _)| b * self.cfg.block_size).collect();
        let written = !self.read_only && {
            let written = self.write_back(&path, &found);
            if let Err(e) = &written {
                self.unwritten(file, e);
            }
            written.is_ok()
        };
        self.repaired(file, &offsets, written);
        found
            .into_iter()
            .find(|(i, _)| *i == b)
            .map(|(_, block)| block)
    }

    fn write_back(&self, path: &Path, blocks: &[(u64, Vec<u8>)]) -> io::Result<()> {
        let handle = OpenOptions::new().write(true).open(path)?;
        for (b, bytes) in blocks {
            write_hooked(path, &handle, bytes, b * self.cfg.block_size)?;
        }
        faults::op(faults::Op::Sync, path)?;
        handle.sync_data()
    }

    /// Prints that repaired blocks couldn't be written back. Nothing is lost: each read of them repairs them again.
    pub(super) fn unwritten(&self, file: u64, e: &io::Error) {
        let name = file_name(&self.cfg, file);
        eprintln!("st-engine: can't write the repaired blocks of record log file {name}: {e}");
    }

    pub(super) fn repaired(&self, file: u64, offsets: &[u64], written: bool) {
        if offsets.is_empty() {
            return;
        }
        let mut repaired = self.repairs.repaired.lock().unwrap();
        let r = repaired.entry(file).or_default();
        for at in offsets {
            r.all.insert(*at);
            if written {
                r.unwritten.remove(at);
            } else {
                r.unwritten.insert(*at);
            }
        }
    }

    /// Compares the copies and extra blocks of the growing file with it, and deletes those that differ. To be called
    /// before anything is appended to it.
    pub(super) fn settle(&self) -> LogResult<()> {
        let (file, sums) = self.growing();
        let path = self.dir.join(file_name(&self.cfg, file));
        let reader = match LogFile::open(&path) {
            Ok(f) => f,
            Err(_) if sums.len() == 0 => LogFile::Memory(Vec::new()),
            Err(e) => return Err(e.into()),
        };
        let stretch = stretch_bytes(&self.cfg);
        let full = sums.len() / stretch;
        let mut todo: BTreeSet<u64> = (0..full).collect();
        let mut removed = false;

        let part = self.beside(part_name(&self.cfg, file));
        if let Some((f, size)) = open_len(&part) {
            let records = size.div_ceil(record_size(&self.cfg, STRETCH));
            let mut stale = records > full;
            for s in 0..records.min(full) {
                if let Some(r) = read_record(&self.cfg, &f, size, file, STRETCH, s) {
                    if !sums.has(r.table.start, &r.table.data) {
                        stale = true;
                    } else if r.whole && r.extra_is_whole(&self.cfg, &f) {
                        todo.remove(&s);
                    }
                }
            }
            drop(f);
            if stale {
                remove(&part)?;
                removed = true;
                todo = (0..full).collect();
            }
        }

        let mut copied = None;
        for s in self.copies_of(file) {
            let start = s * stretch;
            let copy = read_copy(&self.cfg, &self.dir, file, s);
            let same = match copy {
                Some(copy) if start + copy.len() as u64 <= sums.len() => {
                    let mut log = Vec::new();
                    let end = start + copy.len() as u64;
                    self.read_blocks(file, &reader, &sums, (start, end), true, &mut log)?;
                    log.starts_with(&copy).then_some(copy.len() as u64)
                }
                _ => None,
            };
            match same {
                Some(len) if s == full => copied = Some((s, len)),
                Some(len) if len == stretch && todo.contains(&s) => {}
                _ => {
                    self.remove_copy(file, s)?;
                    removed = true;
                }
            }
        }
        if removed {
            sync_dir(&self.dir)?;
        }
        *self.repairs.work.lock().unwrap() = Work {
            file: Some(file),
            full,
            todo,
            copied,
            failing: false,
        };
        Ok(())
    }

    fn remove_copy(&self, file: u64, stretch: u64) -> io::Result<()> {
        remove(&self.beside(copy_name(&self.cfg, file, stretch)))?;
        let mut copies = self.repairs.copies.lock().unwrap();
        if let Some(of) = copies.get_mut(&file) {
            of.remove(&stretch);
            if of.is_empty() {
                copies.remove(&file);
            }
        }
        Ok(())
    }

    /// Protects what was appended to the growing file; whether there is more to do.
    fn protect_growing(&self, w: &mut Work) -> LogResult<bool> {
        let (file, sums) = self.growing();
        if w.file != Some(file) {
            *w = Work {
                file: Some(file),
                ..Work::default()
            };
        }
        let cfg = &self.cfg;
        let (len, stretch) = (sums.len(), stretch_bytes(cfg));
        let full = len / stretch;
        w.todo.extend(w.full..full);
        w.full = full;
        if len == 0 {
            return Ok(false);
        }
        let reader = LogFile::open(&self.dir.join(file_name(cfg, file)))?;
        if !w.todo.is_empty() {
            let now: Vec<u64> = w.todo.iter().copied().take(AT_ONCE).collect();
            let done = self.write_part(file, &reader, &sums, &now)?;
            for s in &now {
                w.todo.remove(s);
            }
            for s in self.copies_of(file).intersection(&done) {
                self.remove_copy(file, *s)?;
            }
            return Ok(true);
        }

        let start = full * stretch;
        let mut have = w.copied.take().filter(|(s, _)| *s == full).map(|(_, n)| n);
        if start + have.unwrap_or(0) < len {
            self.write_copy(file, &reader, &sums, (full, len - start), have)?;
            have = Some(len - start);
        }
        w.copied = have.map(|n| (full, n));
        Ok(false)
    }

    /// Writes the extra blocks of `stretches`. Gives those that have them now: all but damaged ones.
    fn write_part(
        &self,
        file: u64,
        reader: &LogFile,
        sums: &Sums,
        stretches: &[u64],
    ) -> LogResult<BTreeSet<u64>> {
        let cfg = &self.cfg;
        let stretch = stretch_bytes(cfg);
        let path = self.beside(part_name(cfg, file));
        let created = !path.exists();
        let handle = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(&path)?;
        let mut done = BTreeSet::new();
        for &s in stretches {
            let range = (s * stretch, (s + 1) * stretch);
            let mut bytes = Vec::with_capacity(stretch as usize);
            match self.read_blocks(file, reader, sums, range, true, &mut bytes) {
                Err(LogError::Damaged { .. }) => continue,
                r => r?,
            }
            let mut b = Builder::new(cfg, file, range.1, range.0, stretch);
            for block in bytes.chunks(cfg.block_size as usize) {
                b.push(block);
            }
            write_hooked(&path, &handle, &b.finish(), s * record_size(cfg, STRETCH))?;
            done.insert(s);
        }
        faults::op(faults::Op::Sync, &path)?;
        handle.sync_data()?;
        if created {
            sync_dir(&self.dir)?;
        }
        Ok(done)
    }

    /// Brings the copy of a stretch, which has `have` bytes or doesn't exist, to `len` bytes. Blocks that are damaged
    /// in the log are left out.
    fn write_copy(
        &self,
        file: u64,
        reader: &LogFile,
        sums: &Sums,
        (stretch, len): (u64, u64),
        have: Option<u64>,
    ) -> LogResult<()> {
        let start = stretch * stretch_bytes(&self.cfg);
        let path = self.beside(copy_name(&self.cfg, file, stretch));
        {
            let mut copies = self.repairs.copies.lock().unwrap();
            copies.entry(file).or_default().insert(stretch);
        }
        let handle = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(&path)?;
        let mut have = have.unwrap_or(0);
        let created = have == 0;
        while have < len {
            let from = have - have % self.cfg.block_size;
            let mut bytes = Vec::new();
            let mut range = (start + from, start + len);
            let mut next = len;
            if let Err(e) = self.read_blocks(file, reader, sums, range, true, &mut bytes) {
                let LogError::Damaged { offset, .. } = e else {
                    return Err(e);
                };
                range.1 = offset;
                next = offset + self.cfg.block_size - start;
                self.read_blocks(file, reader, sums, range, true, &mut bytes)?;
            }
            let until = (range.1 - start).max(have);
            let new = bytes.get((have - from) as usize..(until - from) as usize);
            if let Some(new) = new.filter(|b| !b.is_empty()) {
                write_hooked(&path, &handle, new, have)?;
            }
            have = next;
        }
        faults::op(faults::Op::Sync, &path)?;
        handle.sync_data()?;
        if created {
            sync_dir(&self.dir)?;
        }
        Ok(())
    }

    /// Checksums of a finished file from its extra blocks' tables.
    pub(super) fn sums_from_ecc(&self, file: u64) -> Option<Sums> {
        let (f, size) = open_len(&self.beside(ecc_name(&self.cfg, file)))?;
        let mut crcs = Vec::new();
        loop {
            let index = crcs.len() as u64 / SECTION;
            let table = read_record(&self.cfg, &f, size, file, SECTION, index)?.table;
            crcs.extend(table.data);
            if table.start + table.len == table.total {
                return Some(Sums::of(self.cfg.block_size, table.total, crcs));
            }
            if !(crcs.len() as u64).is_multiple_of(SECTION) {
                return None;
            }
        }
    }

    fn has_ecc(&self, file: u64, sums: &Sums) -> bool {
        let Some((f, size)) = open_len(&self.beside(ecc_name(&self.cfg, file))) else {
            return false;
        };
        size == records_size(&self.cfg, SECTION, sums.len())
            && !self.repairs.remake.lock().unwrap().contains(&file)
            && (0..sums.len().div_ceil(SECTION * self.cfg.block_size)).all(|index| {
                read_record(&self.cfg, &f, size, file, SECTION, index).is_some_and(|r| {
                    r.whole && r.table.total == sums.len() && sums.has(r.table.start, &r.table.data)
                })
            })
    }

    pub(super) fn make_ecc_again(&self, file: u64) {
        if self.repairs.remake.lock().unwrap().insert(file) {
            self.protect_later(file);
        }
    }

    /// Reads all of a finished file's extra blocks, and has them made again if any is bad; how many bytes it read.
    pub(super) fn check_extra(&self, file: u64, sums: &Sums) -> u64 {
        if sums.is_damaged() || sums.is_incomplete() || sums.len() == 0 {
            return 0;
        }
        let Some((f, size)) = open_len(&self.beside(ecc_name(&self.cfg, file))) else {
            self.make_ecc_again(file);
            return 0;
        };
        f.uncache(0, size);
        let good = size == records_size(&self.cfg, SECTION, sums.len())
            && (0..sums.len().div_ceil(SECTION * self.cfg.block_size)).all(|index| {
                read_record(&self.cfg, &f, size, file, SECTION, index).is_some_and(|r| {
                    r.whole
                        && r.table.total == sums.len()
                        && sums.has(r.table.start, &r.table.data)
                        && r.extra_is_whole(&self.cfg, &f)
                })
            });
        f.uncache(0, size);
        if !good {
            self.make_ecc_again(file);
        }
        size
    }

    /// Compares what protects the growing file with it; whether some is to be made again, by `protect_next`.
    pub(super) fn check_growing_protection(&self, file: u64, sums: &Sums) -> bool {
        let mut w = self.repairs.work.lock().unwrap();
        if w.file != Some(file) {
            return false;
        }
        let part = open_len(&self.beside(part_name(&self.cfg, file)));
        if let Some((f, size)) = &part {
            f.uncache(0, *size);
        }
        let good = |s: u64| {
            part.as_ref().is_some_and(|(f, size)| {
                read_record(&self.cfg, f, *size, file, STRETCH, s).is_some_and(|r| {
                    r.whole
                        && sums.has(r.table.start, &r.table.data)
                        && r.extra_is_whole(&self.cfg, f)
                })
            })
        };
        let bad: Vec<u64> = (0..w.full).filter(|s| !w.todo.contains(s) && !good(*s)).collect();
        w.todo.extend(&bad);
        let copy_is_bad = w.copied.is_some_and(|(s, len)| {
            let start = s * stretch_bytes(&self.cfg);
            let Ok(reader) = LogFile::open(&self.dir.join(file_name(&self.cfg, file))) else {
                return false;
            };
            let mut log = Vec::new();
            let read = self.read_blocks(file, &reader, sums, (start, start + len), true, &mut log);
            read.is_ok()
                && read_copy(&self.cfg, &self.dir, file, s).is_none_or(|copy| {
                    copy.len() as u64 != len || !log.starts_with(&copy)
                })
        });
        if copy_is_bad {
            w.copied = None;
        }
        !bad.is_empty() || copy_is_bad
    }

    /// Makes a finished file's extra blocks unless it has them; whether it did.
    pub(super) fn protect_finished(&self, file: u64, sums: &Sums) -> LogResult<bool> {
        if self.read_only || sums.is_damaged() || sums.is_incomplete() || sums.len() == 0 {
            return Ok(false);
        }
        let made = !self.has_ecc(file, sums);
        if made {
            let tmp = self.beside(beside(&self.cfg, file, "parity-", ".ecc.tmp"));
            let written = self.write_ecc(file, sums, &tmp);
            if !matches!(written, Ok(true)) {
                let _ = fs::remove_file(&tmp);
            }
            if !written? {
                return Ok(false);
            }
        }
        self.drop_growing_protection(file)?;
        Ok(made)
    }

    /// False if the log file was removed meanwhile.
    fn write_ecc(&self, file: u64, sums: &Sums, tmp: &Path) -> LogResult<bool> {
        let cfg = &self.cfg;
        let log_path = self.dir.join(file_name(cfg, file));
        let reader = match LogFile::open(&log_path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
            f => f?,
        };
        let handle = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(tmp)?;
        let (section, len) = (SECTION * cfg.block_size, sums.len());
        let mut buf = Vec::new();
        for (index, start) in (0..len).step_by(section as usize).enumerate() {
            let end = len.min(start + section);
            let mut b = Builder::new(cfg, file, len, start, end - start);
            for from in (start..end).step_by((READ_BLOCKS * cfg.block_size) as usize) {
                let to = end.min(from + READ_BLOCKS * cfg.block_size);
                buf.clear();
                self.read_blocks(file, &reader, sums, (from, to), true, &mut buf)?;
                for block in buf.chunks(cfg.block_size as usize) {
                    b.push(block);
                }
            }
            write_hooked(
                tmp,
                &handle,
                &b.finish(),
                index as u64 * record_size(cfg, SECTION),
            )?;
        }
        faults::op(faults::Op::Sync, tmp)?;
        handle.sync_data()?;
        drop(handle);
        let _disk = self.sums.disk.lock().unwrap();
        if !log_path.exists() {
            return Ok(false);
        }
        let path = self.beside(ecc_name(cfg, file));
        faults::rename(tmp, &path)?;
        fs::rename(tmp, &path)?;
        sync_dir(&self.dir)?;
        self.repairs.remake.lock().unwrap().remove(&file);
        Ok(true)
    }

    fn drop_growing_protection(&self, file: u64) -> io::Result<()> {
        let mut w = self.repairs.work.lock().unwrap();
        if w.file == Some(file) {
            *w = Work::default();
        }
        for s in self.copies_of(file) {
            self.remove_copy(file, s)?;
        }
        let part = self.beside(part_name(&self.cfg, file));
        if part.exists() {
            remove(&part)?;
        }
        Ok(())
    }

    /// Deletes everything here that belongs to a removed log file.
    pub(super) fn remove_protection(&self, file: u64) -> io::Result<()> {
        self.repairs
            .unprotected
            .lock()
            .unwrap()
            .retain(|f| *f != file);
        self.drop_growing_protection(file)?;
        let _disk = self.sums.disk.lock().unwrap();
        let ecc = self.beside(ecc_name(&self.cfg, file));
        if ecc.exists() {
            remove(&ecc)?;
        }
        Ok(())
    }

    /// Whether a file in the log's directory, by its name, is one of those here and belongs to no log file or to one
    /// that can't have it. `finished` are the files before the growing one, `growing`.
    pub(super) fn is_leftover(&self, name: &str, finished: &[u64], growing: u64) -> bool {
        let gone = |file: u64| file < growing && !finished.contains(&file);
        match (
            parse_parity_name(&self.cfg, name),
            parse_copy_name(&self.cfg, name),
        ) {
            (Some((_, "ecc.tmp")), _) => true,
            (Some((file, "ecc")), _) => file >= growing || gone(file),
            (Some((file, _)), _) | (_, Some((file, _))) => gone(file),
            _ => false,
        }
    }

    pub(super) fn protect_later(&self, file: u64) {
        self.repairs.unprotected.lock().unwrap().push_back(file);
        self.wake();
    }
}

impl Log {
    /// Protects what was appended to the growing file since the last call; whether there is more to do. An error is
    /// printed, loses nothing of the log, and is made up for by a later call.
    pub fn protect_next(&self) -> bool {
        let sh = &self.shared;
        if sh.read_only {
            return false;
        }
        let mut w = sh.repairs.work.lock().unwrap();
        match sh.protect_growing(&mut w) {
            Ok(more) => {
                w.failing = false;
                more
            }
            Err(e) => {
                w.copied = None;
                if !std::mem::replace(&mut w.failing, true) {
                    eprintln!("st-engine: can't protect the end of the record log: {e}");
                }
                false
            }
        }
    }

    /// A finished file that may need extra blocks, for `check_file`.
    pub fn next_unprotected(&self) -> Option<u64> {
        self.shared.repairs.unprotected.lock().unwrap().pop_front()
    }

    pub fn repaired_files(&self) -> Vec<RepairedFile> {
        let repaired = self.shared.repairs.repaired.lock().unwrap();
        repaired
            .iter()
            .map(|(file, r)| RepairedFile {
                file: self.file_name(*file),
                blocks: r.all.len() as u64,
                offsets: r.all.iter().copied().take(LISTED).collect(),
                written: r.unwritten.is_empty(),
            })
            .collect()
    }
}
