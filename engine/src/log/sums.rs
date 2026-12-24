//! Block checksums: a crc32c of each block of a log file, held in memory while the file is read, and for each
//! finished log file also in a checksum file beside it (`sums-….crc`). They are made only from bytes this process
//! wrote, or from bytes whose commit groups passed their own checksums. The exception is a file that failed that
//! check: its blocks are recorded as they were found, and the checksum file marks the log file as damaged.
//!
//! The checksum file is derived: without a valid one, the log file is checked in full and a new one is written.
//! Engine builds that don't know these files ignore them.

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use super::{
    Config, End, Item, Log, LogError, LogFile, LogResult, Scanner, Shared, file_name,
    parse_file_name, repair, split, sync_dir,
};
use crate::direct;
use crate::faults;

const MAGIC: &[u8; 8] = b"STLOGSUM";
const VERSION: u32 = 1;
const HEADER: usize = 48;
const DAMAGED: u32 = 1;
const AT_LEAST: u32 = 2;

/// Finished files whose checksums are held in memory: 16 MiB of them for 16 MiB files of 4 KiB blocks.
const HELD: usize = 1024;

/// Damaged blocks listed per file.
pub(super) const LISTED: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Damage {
    records: u64,
    /// The file's structure is broken too, so there may be more records than could be counted.
    at_least: bool,
}

#[derive(Default)]
struct Blocks {
    len: u64,
    crcs: Vec<u32>,
}

impl Blocks {
    fn extend(&mut self, block: u64, mut bytes: &[u8]) {
        while !bytes.is_empty() {
            let used = self.len % block;
            if used == 0 {
                self.crcs.push(0);
            }
            let n = bytes.len().min((block - used) as usize);
            let last = self.crcs.last_mut().unwrap();
            *last = crc32c::crc32c_append(*last, &bytes[..n]);
            self.len += n as u64;
            bytes = &bytes[n..];
        }
    }
}

pub(super) struct Sums {
    block: u64,
    blocks: Mutex<Blocks>,
    damage: Option<Damage>,
    /// Blocks the disk didn't return when the file was checked. They are read unverified if it returns them later,
    /// and the result of such a check isn't saved.
    unread: Vec<u64>,
}

impl Sums {
    pub(super) fn new(block: u64) -> Sums {
        Sums::of(block, 0, Vec::new())
    }

    pub(super) fn of(block: u64, len: u64, crcs: Vec<u32>) -> Sums {
        Sums {
            block,
            blocks: Mutex::new(Blocks { len, crcs }),
            damage: None,
            unread: Vec::new(),
        }
    }

    /// Adds bytes written at `at`; a gap before them reads as zeros.
    fn append(&self, at: u64, bytes: &[u8]) {
        let mut b = self.blocks.lock().unwrap();
        debug_assert!(at >= b.len);
        while b.len < at {
            let n = (at - b.len).min(self.block) as usize;
            b.extend(self.block, &vec![0; n]);
        }
        b.extend(self.block, bytes);
    }

    /// The checksums of the blocks holding `from..to`, and where the last of them ends. `from` starts a block. The
    /// growing file's last checksum covers its block only up to that end.
    pub(super) fn expected(&self, from: u64, to: u64) -> (u64, Vec<u32>) {
        let b = self.blocks.lock().unwrap();
        let end = to.next_multiple_of(self.block).min(b.len);
        if end <= from {
            return (from, Vec::new());
        }
        let blocks = (from / self.block) as usize..end.div_ceil(self.block) as usize;
        (end, b.crcs[blocks].to_vec())
    }

    pub(super) fn len(&self) -> u64 {
        self.blocks.lock().unwrap().len
    }

    /// Block `b`'s length and checksum.
    pub(super) fn block(&self, b: u64) -> Option<(usize, u32)> {
        let blocks = self.blocks.lock().unwrap();
        let crc = *blocks.crcs.get(b as usize)?;
        let len = (blocks.len - b * self.block).min(self.block);
        Some((len as usize, crc))
    }

    /// Whether the blocks from `start` on have the checksums `crcs`.
    pub(super) fn has(&self, start: u64, crcs: &[u32]) -> bool {
        let first = (start / self.block) as usize;
        let blocks = self.blocks.lock().unwrap();
        blocks.crcs.get(first..first + crcs.len()) == Some(crcs)
    }

    pub(super) fn is_damaged(&self) -> bool {
        self.damage.is_some()
    }

    /// The disk didn't return some blocks when the file was checked, so they have no checksum.
    pub(super) fn is_incomplete(&self) -> bool {
        !self.unread.is_empty()
    }

    pub(super) fn was_unread(&self, offset: u64) -> bool {
        self.unread.contains(&(offset / self.block))
    }

    fn encode(&self, file: u64) -> Vec<u8> {
        let b = self.blocks.lock().unwrap();
        let mut out = Vec::with_capacity(HEADER + b.crcs.len() * 4 + 4);
        out.extend_from_slice(MAGIC);
        out.extend_from_slice(&VERSION.to_le_bytes());
        let flags = self
            .damage
            .map_or(0, |d| DAMAGED | if d.at_least { AT_LEAST } else { 0 });
        out.extend_from_slice(&flags.to_le_bytes());
        let records = self.damage.map_or(0, |d| d.records);
        for n in [self.block, file, b.len, records] {
            out.extend_from_slice(&n.to_le_bytes());
        }
        for c in &b.crcs {
            out.extend_from_slice(&c.to_le_bytes());
        }
        out.extend_from_slice(&crc32c::crc32c(&out).to_le_bytes());
        out
    }

    fn decode(block: u64, file: u64, bytes: &[u8]) -> Option<Sums> {
        let (body, crc) = bytes.split_last_chunk::<4>()?;
        let (header, crcs) = body.split_at_checked(HEADER)?;
        let u32_at = |i: usize| u32::from_le_bytes(header[i..i + 4].try_into().unwrap());
        let u64_at = |i: usize| u64::from_le_bytes(header[i..i + 8].try_into().unwrap());
        let (flags, len, records) = (u32_at(12), u64_at(32), u64_at(40));
        let whole = u32::from_le_bytes(*crc) == crc32c::crc32c(body)
            && header.starts_with(MAGIC)
            && u32_at(8) == VERSION
            && u64_at(16) == block
            && u64_at(24) == file
            && len.div_ceil(block).checked_mul(4) == Some(crcs.len() as u64);
        whole.then(|| Sums {
            damage: (flags & DAMAGED != 0).then_some(Damage {
                records,
                at_least: flags & AT_LEAST != 0,
            }),
            ..Sums::of(
                block,
                len,
                crcs.chunks_exact(4)
                    .map(|c| u32::from_le_bytes(c.try_into().unwrap()))
                    .collect(),
            )
        })
    }
}

/// Checksums of the growing file up to `end`. `seen` are those of the blocks the scan read that passed its groups up
/// to there.
pub(super) fn of_tail(cfg: &Config, reader: &LogFile, seen: &[u32], end: u64) -> LogResult<Sums> {
    let whole = (end / cfg.block_size) as usize;
    let at = whole as u64 * cfg.block_size;
    let sums = Sums::of(cfg.block_size, at, seen[..whole].to_vec());
    let part = (end - at) as usize;
    if part > 0 {
        let mut last = vec![0; cfg.block_size as usize];
        let n = reader.read_at(&mut last, at)?;
        if n < part || crc32c::crc32c(&last[..n]) != seen[whole] {
            return Err(LogError::Io(io::Error::other(
                "the record log's last file changed while it was opened",
            )));
        }
        sums.append(at, &last[..part]);
    }
    Ok(sums)
}

/// Checks every group of a finished file, and takes its blocks' checksums from the same bytes. Fails only when the
/// disk doesn't give the same answer twice, so that a passing read error isn't recorded as damage.
fn check(cfg: &Config, file: u64, reader: &LogFile, len: u64) -> LogResult<Sums> {
    let mut scanner = Scanner::unchecked(cfg, file, reader, 0, len);
    scanner.seen = Some(Vec::new());
    let (mut records, mut passed, mut at_least, mut closed) = (0, true, false, true);
    let mut read_error = None;
    loop {
        match scanner.next_item(false) {
            Ok(Some((_, Item::Trailer(ok)))) => {
                passed &= ok;
                closed = true;
            }
            Ok(Some((_, item))) => {
                records += u64::from(!matches!(item, Item::Pad));
                closed = false;
            }
            Ok(None) => break,
            Err(e) => {
                (passed, at_least) = (false, true);
                read_error = Some(e).filter(|e| matches!(e, LogError::Io(_)));
                break;
            }
        }
    }
    passed &= closed;
    let mut crcs = scanner.seen.take().unwrap();
    let mut unread = Vec::new();
    let mut buf = vec![0; cfg.block_size as usize];
    while (crcs.len() as u64) < len.div_ceil(cfg.block_size) {
        let i = crcs.len() as u64;
        let at = i * cfg.block_size;
        let n = (len - at).min(cfg.block_size) as usize;
        crcs.push(match reader.read_at(&mut buf[..n], at) {
            Ok(got) => crc32c::crc32c(&buf[..got]),
            Err(_) => {
                unread.push(i);
                0
            }
        });
    }
    match read_error {
        Some(e) if unread.is_empty() => Err(e),
        _ => Ok(Sums {
            damage: (!passed).then_some(Damage { records, at_least }),
            unread,
            ..Sums::of(cfg.block_size, len, crcs)
        }),
    }
}

/// Where the first group that ends after `from` and doesn't pass its checksum starts.
fn failing_group(cfg: &Config, file: u64, reader: &LogFile, len: u64, from: u64) -> Option<u64> {
    let mut scanner = Scanner::unchecked(cfg, file, reader, 0, len);
    let mut start = 0;
    loop {
        match scanner.next_item(false) {
            Ok(Some((_, Item::Trailer(ok)))) => {
                if !ok && scanner.at() > from {
                    return Some(start);
                }
                start = scanner.at();
            }
            Ok(Some(_)) => {}
            Ok(None) => return (start < scanner.at()).then_some(start),
            Err(_) => return Some(start),
        }
    }
}

/// Locked while its file is checked, so other readers of that file wait for the result.
type Slot = Arc<Mutex<Option<Arc<Sums>>>>;

type Waiting = Box<dyn Fn() + Send + Sync>;

#[derive(Default)]
struct Finished {
    clock: u64,
    /// By file: when it was last used, by `clock`, and its checksums.
    held: HashMap<u64, (u64, Slot)>,
}

pub(super) struct Kept {
    /// The growing file.
    tail: Mutex<(u64, Arc<Sums>)>,
    finished: Mutex<Finished>,
    /// Files of a bulk load that isn't installed yet.
    staged: Mutex<HashMap<u64, Arc<Sums>>>,
    unsaved: Mutex<Vec<(u64, Arc<Sums>)>>,
    waiting: Mutex<Option<Waiting>>,
    /// Held while a checksum file or a finished file's extra blocks are put in place or removed, so none is written
    /// for a removed log file.
    pub(super) disk: Mutex<()>,
    found: Mutex<BTreeMap<u64, DamagedFile>>,
    /// Some file's records are read unverified.
    unverified: AtomicBool,
}

impl Kept {
    pub(super) fn new(tail_file: u64, tail: Sums) -> Kept {
        Kept {
            tail: Mutex::new((tail_file, Arc::new(tail))),
            finished: Mutex::default(),
            staged: Mutex::default(),
            unsaved: Mutex::default(),
            waiting: Mutex::default(),
            disk: Mutex::default(),
            found: Mutex::default(),
            unverified: AtomicBool::new(false),
        }
    }

    fn slot(&self, file: u64) -> Slot {
        let mut f = self.finished.lock().unwrap();
        f.clock += 1;
        let clock = f.clock;
        if f.held.len() >= HELD && !f.held.contains_key(&file) {
            let oldest = f.held.iter().min_by_key(|(_, (used, _))| *used);
            if let Some(oldest) = oldest.map(|(file, _)| *file) {
                f.held.remove(&oldest);
            }
        }
        let (used, slot) = f.held.entry(file).or_default();
        *used = clock;
        slot.clone()
    }
}

/// A log file with damage found in it since the store was opened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DamagedFile {
    pub file: String,
    /// Records in a file that failed its first full check. Which of them are damaged isn't known, so all are read
    /// unverified. None if the damage came later, when only the blocks at `offsets` are lost.
    pub records: Option<u64>,
    /// There may be more than `records`.
    pub at_least: bool,
    /// Where reads failed, up to a limit.
    pub offsets: Vec<u64>,
}

impl Shared {
    fn sums_path(&self, file: u64) -> PathBuf {
        let name = file_name(&self.cfg, file);
        let name = name.replace("log-", "sums-").replace(".blk", ".crc");
        self.dir.join(name)
    }

    fn undamaged(&self, file: u64) -> DamagedFile {
        DamagedFile {
            file: file_name(&self.cfg, file),
            records: None,
            at_least: false,
            offsets: Vec::new(),
        }
    }

    pub(super) fn found_block(&self, file: u64, offset: u64) -> LogError {
        let mut found = self.sums.found.lock().unwrap();
        let d = found.entry(file).or_insert_with(|| self.undamaged(file));
        if d.offsets.len() < LISTED && !d.offsets.contains(&offset) {
            d.offsets.push(offset);
        }
        LogError::Damaged {
            file: file_name(&self.cfg, file),
            offset,
        }
    }

    fn found_file(&self, file: u64, damage: Damage) {
        self.sums.unverified.store(true, Ordering::Release);
        let mut found = self.sums.found.lock().unwrap();
        let d = found.entry(file).or_insert_with(|| self.undamaged(file));
        if d.records.is_none() {
            (d.records, d.at_least) = (Some(damage.records), damage.at_least);
        }
    }

    fn save_later(&self, file: u64, sums: Arc<Sums>) {
        if self.read_only {
            return;
        }
        self.sums.unsaved.lock().unwrap().push((file, sums));
        self.wake();
    }

    pub(super) fn wake(&self) {
        if let Some(f) = &*self.sums.waiting.lock().unwrap() {
            f();
        }
    }

    /// The growing file and its checksums.
    pub(super) fn growing(&self) -> (u64, Arc<Sums>) {
        self.sums.tail.lock().unwrap().clone()
    }

    fn finish(&self, file: u64, sums: Arc<Sums>) {
        *self.sums.slot(file).lock().unwrap() = Some(sums.clone());
        self.save_later(file, sums);
    }

    pub(super) fn start_tail(&self, file: u64) {
        let mut tail = self.sums.tail.lock().unwrap();
        let next = (file, Arc::new(Sums::new(self.cfg.block_size)));
        let (old, sums) = std::mem::replace(&mut *tail, next);
        self.finish(old, sums);
    }

    pub(super) fn wrote(&self, file: u64, runs: &[(u64, Vec<u8>)]) {
        let tail = self.sums.tail.lock().unwrap();
        debug_assert_eq!(tail.0, file);
        for (at, bytes) in runs {
            tail.1.append(*at, bytes);
        }
    }

    fn saved(&self, file: u64) -> Option<Sums> {
        let mut bytes = Vec::new();
        File::open(self.sums_path(file))
            .ok()?
            .read_to_end(&mut bytes)
            .ok()?;
        Sums::decode(self.cfg.block_size, file, &bytes)
    }

    /// A finished file's checksums from its commit groups, if it still has what protected it while it grew, and every
    /// group is whole with the help of that. What had to be repaired is written back.
    fn mended(&self, file: u64) -> LogResult<Option<Sums>> {
        if !self.has_growing_protection(file) {
            return Ok(None);
        }
        let m = repair::mend(&self.cfg, &self.dir, file, &self.copies_of(file), 0)?;
        let len = m.good.len() as u64;
        if len == 0 || m.cut || m.stored_to > len || m.unread_after.is_some() {
            return Ok(None);
        }
        let sums = check(&self.cfg, file, &LogFile::Memory(m.good.clone()), len)?;
        if !m.changed.is_empty() {
            let written = if self.read_only {
                Ok(false)
            } else {
                repair::write_mended(&self.cfg, &self.dir, file, &m).map(|()| true)
            };
            if let Err(e) = &written {
                self.unwritten(file, e);
            }
            self.repaired(file, &m.changed, written.unwrap_or(false));
        }
        Ok(Some(sums))
    }

    /// A finished file's saved checksums, or new ones from a full check. Also whether it was checked now.
    fn saved_or_checked(&self, file: u64) -> LogResult<(Arc<Sums>, bool)> {
        let saved = self.saved(file).map(Arc::new).or_else(|| {
            let sums = Arc::new(self.sums_from_ecc(file)?);
            self.save_later(file, sums.clone());
            Some(sums)
        });
        let checked = saved.is_none();
        let sums = match saved {
            Some(s) => s,
            None => {
                let sums = Arc::new(match self.mended(file)? {
                    Some(sums) => sums,
                    None => {
                        let path = self.dir.join(file_name(&self.cfg, file));
                        let f = match LogFile::open(&path) {
                            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                                return Err(LogError::Removed(file));
                            }
                            f => f?,
                        };
                        check(&self.cfg, file, &f, fs::metadata(&path)?.len())?
                    }
                });
                if sums.unread.is_empty() {
                    self.save_later(file, sums.clone());
                }
                sums
            }
        };
        if let Some(d) = sums.damage {
            self.found_file(file, d);
        }
        Ok((sums, checked))
    }

    fn sums_of(&self, file: u64) -> LogResult<Arc<Sums>> {
        {
            let tail = direct::lock(&self.sums.tail)?;
            if tail.0 == file {
                return Ok(tail.1.clone());
            }
        }
        let slot = self.sums.slot(file);
        let mut held = direct::lock(&slot)?;
        if let Some(s) = &*held {
            return Ok(s.clone());
        }
        direct::may_read_files()?;
        let (sums, _) = self.saved_or_checked(file)?;
        *held = Some(sums.clone());
        Ok(sums)
    }

    /// A finished file's checksums, which are written again if those on disk are damaged.
    pub(super) fn finished_sums(&self, file: u64) -> LogResult<Arc<Sums>> {
        let Some(sums) = self.held(file) else {
            return Ok(self.saved_or_checked(file)?.0);
        };
        let same = |saved: Sums| saved.encode(file) == sums.encode(file);
        if let Ok(f) = LogFile::open(&self.sums_path(file)) {
            f.uncache(0, sums.len());
        }
        if !sums.is_incomplete() && !self.saved(file).is_some_and(same) {
            self.save_later(file, sums.clone());
        }
        Ok(sums)
    }

    fn held(&self, file: u64) -> Option<Arc<Sums>> {
        let slot = {
            let f = self.sums.finished.lock().unwrap();
            f.held.get(&file)?.1.clone()
        };
        slot.lock().unwrap().clone()
    }

    fn save(&self, file: u64, sums: &Sums) -> io::Result<()> {
        let _disk = self.sums.disk.lock().unwrap();
        if !self.dir.join(file_name(&self.cfg, file)).exists() {
            return Ok(());
        }
        let path = self.sums_path(file);
        let tmp = path.with_extension("tmp");
        let handle = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&tmp)?;
        super::write_hooked(&tmp, &handle, &sums.encode(file), 0)?;
        faults::op(faults::Op::Sync, &tmp)?;
        handle.sync_data()?;
        drop(handle);
        faults::rename(&tmp, &path)?;
        fs::rename(&tmp, &path)?;
        sync_dir(&self.dir)
    }
}

impl Log {
    /// Sets what is called when checksums wait for `save_next`.
    pub fn when_unsaved(&self, f: Box<dyn Fn() + Send + Sync>) {
        *self.shared.sums.waiting.lock().unwrap() = Some(f);
    }

    /// Writes one waiting checksum file; false if none waits. Failing to write it is reported and loses nothing:
    /// the log file is checked again at a later opening.
    pub fn save_next(&self) -> bool {
        let Some((file, sums)) = self.shared.sums.unsaved.lock().unwrap().pop() else {
            return false;
        };
        if let Err(e) = self.shared.save(file, &sums) {
            eprintln!(
                "st-engine: can't write the checksums of record log file {}: {e}",
                self.file_name(file)
            );
        }
        self.shared.protect_later(file);
        true
    }

    /// The finished files. Also removes checksum files, extra blocks and copies that belong to none of them nor to the
    /// growing one, or whose writing was cut short.
    pub fn finished_files(&self) -> io::Result<Vec<u64>> {
        let sh = &self.shared;
        let _disk = sh.sums.disk.lock().unwrap();
        let tail = sh.sums.tail.lock().unwrap().0;
        let (mut files, mut ours) = (Vec::new(), Vec::new());
        for e in fs::read_dir(&sh.dir)? {
            let Ok(name) = e?.file_name().into_string() else {
                continue;
            };
            if let Some(f) = parse_file_name(&sh.cfg, &name) {
                if f < tail {
                    files.push(f);
                }
            } else {
                ours.push(name);
            }
        }
        for name in ours {
            let of = name.replace("sums-", "log-").replace(".crc", ".blk");
            let leftover = if name.starts_with("sums-") {
                parse_file_name(&sh.cfg, &of).is_none_or(|f| !files.contains(&f))
            } else {
                sh.is_leftover(&name, &files, tail)
            };
            if leftover {
                let path = sh.dir.join(name);
                faults::op(faults::Op::Remove, &path)?;
                fs::remove_file(path)?;
            }
        }
        files.sort_unstable();
        Ok(files)
    }

    /// Checks a finished file in full unless it has a valid checksum file, and makes its extra blocks unless it has
    /// them; whether it did either.
    pub fn check_file(&self, file: u64) -> LogResult<bool> {
        let (sums, checked) = match self.shared.held(file) {
            Some(sums) => (sums, false),
            None => self.shared.saved_or_checked(file)?,
        };
        Ok(self.shared.protect_finished(file, &sums)? || checked)
    }

    /// Whether the file failed its first full check, so its records are read unverified.
    pub fn is_unverified(&self, file: u64) -> LogResult<bool> {
        let sums = self.shared.sums_of(file)?;
        Ok(sums.damage.is_some())
    }

    /// Whether `is_unverified` holds for any file read so far.
    pub fn has_unverified(&self) -> bool {
        self.shared.sums.unverified.load(Ordering::Acquire)
    }

    /// Reports a record that decoded, but not as what was stored there.
    pub fn unreadable(&self, pos: u64) -> LogError {
        let (file, offset) = split(pos);
        self.shared.found_block(file, offset)
    }

    /// Fails if a group that ends after `pos`, in the same finished file, was damaged before the file's blocks had
    /// checksums.
    pub fn verify_from(&self, pos: u64) -> LogResult<()> {
        let (file, from) = split(pos);
        if !self.is_unverified(file)? {
            return Ok(());
        }
        let reader = self.reader(file)?;
        let len = fs::metadata(self.file_path(file))?.len();
        match failing_group(&self.shared.cfg, file, &reader, len, from) {
            Some(offset) => Err(self.shared.found_block(file, offset)),
            None => Ok(()),
        }
    }

    pub fn damaged_files(&self) -> Vec<DamagedFile> {
        let found = self.shared.sums.found.lock().unwrap();
        found.values().cloned().collect()
    }

    pub(super) fn stage(&self, file: u64, runs: &[(u64, Vec<u8>)]) {
        let sums = Sums::new(self.shared.cfg.block_size);
        for (at, bytes) in runs {
            sums.append(*at, bytes);
        }
        let mut staged = self.shared.sums.staged.lock().unwrap();
        staged.insert(file, Arc::new(sums));
    }

    pub fn drop_staged(&self) {
        self.shared.sums.staged.lock().unwrap().clear();
    }

    /// Takes over the checksums of an installed bulk load, whose `last` file goes on growing.
    pub fn install_staged(&self, last: u64) {
        let mut staged = std::mem::take(&mut *self.shared.sums.staged.lock().unwrap());
        let mut tail = self.shared.sums.tail.lock().unwrap();
        let sums = staged.remove(&last).expect("the load wrote its last file");
        let (old, old_sums) = std::mem::replace(&mut *tail, (last, sums));
        for (file, sums) in staged.into_iter().chain([(old, old_sums)]) {
            self.shared.finish(file, sums);
        }
    }

    /// Forgets a removed log file.
    pub(super) fn remove_sums(&self, file: u64) -> io::Result<()> {
        self.shared.remove_protection(file)?;
        let sums = &self.shared.sums;
        sums.finished.lock().unwrap().held.remove(&file);
        sums.unsaved.lock().unwrap().retain(|(f, _)| *f != file);
        let _disk = sums.disk.lock().unwrap();
        let path = self.shared.sums_path(file);
        if !path.exists() {
            return Ok(());
        }
        faults::op(faults::Op::Remove, &path)?;
        fs::remove_file(path)
    }

    /// The way to read records: the scanner fails on a block that doesn't match its checksum.
    pub(super) fn checked<'a>(
        &'a self,
        file: u64,
        reader: &'a LogFile,
        start: u64,
        end: End,
    ) -> LogResult<Scanner<'a>> {
        let limit = if file == end.file {
            end.offset
        } else {
            u64::MAX
        };
        let mut s = Scanner::unchecked(&self.shared.cfg, file, reader, start, limit);
        s.sums = Some((self.shared.sums_of(file)?, &self.shared));
        s.repair = true;
        Ok(s)
    }

    /// Like `checked`, for a file of a bulk load that isn't installed yet.
    pub(super) fn checked_staged<'a>(
        &'a self,
        file: u64,
        reader: &'a LogFile,
        start: u64,
    ) -> LogResult<Scanner<'a>> {
        let sums = self.shared.sums.staged.lock().unwrap().get(&file).cloned();
        let mut s = Scanner::unchecked(&self.shared.cfg, file, reader, start, u64::MAX);
        s.sums = Some((sums.ok_or(LogError::Removed(file))?, &self.shared));
        Ok(s)
    }
}
