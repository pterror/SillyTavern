//! Reads the whole log now and then, with the files that protect it, so that damage in data nobody opens is repaired
//! before it grows past what the extra blocks can repair. The caller decides when each step is taken.
//!
//! How far it came is in a file of its own (`check.progress`), which is derived: without a valid one the check starts
//! over. Engine builds that don't know it ignore it.

use std::fs::{self, OpenOptions};
use std::io;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use super::sums::Sums;
use super::{Log, LogError, LogFile, LogResult, Shared, file_name, write_hooked};
use crate::faults;

/// From the start of one check to the start of the next.
pub const EVERY: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/// Bytes of a log file read in a step.
const STEP: u64 = 256 << 10;

/// Bytes read before the progress is saved again.
const SAVE_EVERY: u64 = 16 << 20;

const NAME: &str = "check.progress";
const MAGIC: &[u8; 8] = b"STLOGCHK";
const SIZE: usize = 36;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Progress {
    /// Seconds since 1970.
    began: u64,
    /// The log file to go on with and how much of it is checked. None once the check is done.
    at: Option<(u64, u64)>,
}

impl Progress {
    fn encode(&self) -> Vec<u8> {
        let mut out = MAGIC.to_vec();
        let (file, offset) = self.at.unwrap_or((u64::MAX, 0));
        for n in [self.began, file, offset] {
            out.extend_from_slice(&n.to_le_bytes());
        }
        out.extend_from_slice(&crc32c::crc32c(&out).to_le_bytes());
        out
    }

    fn decode(bytes: &[u8]) -> Option<Progress> {
        let (body, crc) = bytes.split_last_chunk::<4>()?;
        let whole = bytes.len() == SIZE
            && body.starts_with(MAGIC)
            && u32::from_le_bytes(*crc) == crc32c::crc32c(body);
        let n = |i: usize| u64::from_le_bytes(body[i..i + 8].try_into().unwrap());
        whole.then(|| Progress {
            began: n(8),
            at: (n(16) != u64::MAX).then(|| (n(16), n(24))),
        })
    }
}

#[derive(Default)]
pub(super) struct Check {
    /// None until it is read.
    progress: Option<Progress>,
    /// The checksums of the finished file being checked.
    sums: Option<(u64, Arc<Sums>)>,
    /// Bytes read since the progress was saved.
    unsaved: u64,
    failing: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// Nothing is to be checked for that long.
    Idle(Duration),
    Read {
        bytes: u64,
        /// The growing file's protection was damaged: `protect_next` makes it again.
        protect: bool,
    },
}

impl Shared {
    fn progress_path(&self) -> PathBuf {
        self.dir.join(NAME)
    }

    fn save_progress(&self, c: &mut Check) {
        let Some(progress) = &c.progress else { return };
        let path = self.progress_path();
        let tmp = path.with_extension("tmp");
        let write = || -> io::Result<()> {
            let handle = OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .open(&tmp)?;
            write_hooked(&tmp, &handle, &progress.encode(), 0)?;
            faults::op(faults::Op::Sync, &tmp)?;
            handle.sync_data()?;
            drop(handle);
            faults::rename(&tmp, &path)?;
            fs::rename(&tmp, &path)
        };
        let written = write();
        c.unsaved = 0;
        if let Err(e) = &written
            && !c.failing
        {
            eprintln!("st-engine: can't save how far the record log is checked: {e}");
        }
        c.failing = written.is_err();
    }

    /// Reads and repairs blocks of a log file from `from` on; where it stopped.
    fn check_blocks(&self, file: u64, sums: &Sums, from: u64) -> LogResult<u64> {
        let end = sums.len().min(from + STEP.max(self.cfg.block_size));
        let reader = LogFile::open(&self.dir.join(file_name(&self.cfg, file)))?;
        reader.uncache(from, end - from);
        let (mut at, mut buf) = (from, Vec::new());
        while at < end {
            buf.clear();
            match self.read_blocks(file, &reader, sums, (at, end), true, &mut buf) {
                Ok(()) => break,
                Err(LogError::Damaged { offset, .. }) => at = offset + self.cfg.block_size,
                Err(e) => return Err(e),
            }
        }
        reader.uncache(from, end - from);
        Ok(end)
    }

    /// One step in `file`; whether the file is done, and what was read.
    fn check_in(&self, c: &mut Check, file: u64, from: u64) -> LogResult<(bool, Step)> {
        let (tail, tail_sums) = self.growing();
        let sums = match &c.sums {
            _ if file == tail => tail_sums,
            Some((f, sums)) if *f == file => sums.clone(),
            _ => {
                let sums = self.finished_sums(file)?;
                c.sums = Some((file, sums.clone()));
                sums
            }
        };
        if from < sums.len() {
            let end = self.check_blocks(file, &sums, from)?;
            c.progress.as_mut().unwrap().at = Some((file, end));
            let step = Step::Read {
                bytes: end - from,
                protect: false,
            };
            return Ok((false, step));
        }
        if file == tail {
            let protect = self.check_growing_protection(file, &sums);
            return Ok((true, Step::Read { bytes: 0, protect }));
        }
        let bytes = self.check_extra(file, &sums);
        Ok((true, Step::Read { bytes, protect: false }))
    }
}

impl Log {
    /// Takes the next step of the full check. `now` is in seconds since 1970.
    pub fn check_next(&self, now: u64) -> Step {
        let sh = &self.shared;
        let mut check = sh.check.lock().unwrap();
        let c = &mut *check;
        let start = Progress {
            began: now,
            at: Some((0, 0)),
        };
        let p = c.progress.get_or_insert_with(|| {
            let saved = fs::read(sh.progress_path()).ok();
            saved.and_then(|b| Progress::decode(&b)).unwrap_or(start)
        });
        let Some((file, offset)) = p.at else {
            // The clock was set back.
            if p.began > now {
                p.began = now;
                sh.save_progress(c);
                return Step::Idle(EVERY);
            }
            let left = EVERY.saturating_sub(Duration::from_secs(now - p.began));
            if left.is_zero() {
                *p = start;
                return Step::Read { bytes: 0, protect: false };
            }
            return Step::Idle(left);
        };
        let tail = sh.growing().0;
        let next = (file..=tail).find(|f| self.file_path(*f).exists());
        let Some(next) = next else {
            p.at = None;
            c.sums = None;
            sh.save_progress(c);
            return Step::Read { bytes: 0, protect: false };
        };
        let offset = if next == file { offset } else { 0 };
        p.at = Some((next, offset));
        let (done, step) = sh.check_in(c, next, offset).unwrap_or_else(|e| {
            // Removed by cleaning if it's gone.
            if self.file_path(next).exists() {
                let name = self.file_name(next);
                eprintln!("st-engine: can't check record log file {name}: {e}");
            }
            (true, Step::Read { bytes: 0, protect: false })
        });
        if done {
            c.progress.as_mut().unwrap().at = Some((next + 1, 0));
            c.sums = None;
        }
        if let Step::Read { bytes, .. } = step {
            c.unsaved += bytes;
        }
        if c.unsaved >= SAVE_EVERY {
            sh.save_progress(c);
        }
        step
    }

    /// Saves how far the full check came, for the next opening.
    pub fn save_check(&self) {
        let mut c = self.shared.check.lock().unwrap();
        if c.progress.is_some_and(|p| p.at.is_some()) {
            self.shared.save_progress(&mut c);
        }
    }
}
