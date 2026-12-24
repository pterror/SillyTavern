//! When all data of a kind (the record log, or the runs) is read again with the files that protect it, so that damage in
//! data nobody opens is repaired before it grows past what the extra blocks can repair, and how far that came. The
//! caller decides when each step is taken.
//!
//! How far it came is in a file of its own (`check.progress`), which is derived: without a valid one the check starts
//! over. Engine builds that don't know it ignore it.

use std::fs::{self, OpenOptions};
use std::io;
use std::path::PathBuf;
use std::time::Duration;

use crate::disk;

/// From the start of one check to the start of the next.
pub const EVERY: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/// Bytes of a data file read in a step.
pub const STEP: u64 = 256 << 10;

/// Bytes read before the progress is saved again.
const SAVE_EVERY: u64 = 16 << 20;

pub const NAME: &str = "check.progress";
const MAGIC: &[u8; 8] = b"STLOGCHK";
const SIZE: usize = 36;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Progress {
    /// Seconds since 1970.
    began: u64,
    /// The file to go on with and how much of it is checked. None once the check is done.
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// Nothing is to be checked for that long.
    Idle(Duration),
    Read {
        bytes: u64,
        /// The growing log file's protection was damaged: `Log::protect_next` makes it again.
        protect: bool,
    },
}

impl Step {
    pub fn read(bytes: u64) -> Step {
        Step::Read { bytes, protect: false }
    }
}

/// The checks of the files in one directory.
pub struct Checks {
    path: PathBuf,
    /// None until it is read.
    progress: Option<Progress>,
    /// Bytes read since the progress was saved.
    unsaved: u64,
    failing: bool,
}

impl Checks {
    pub fn new(dir: &std::path::Path) -> Checks {
        Checks {
            path: dir.join(NAME),
            progress: None,
            unsaved: 0,
            failing: false,
        }
    }

    /// Where the check goes on, or the step to take instead of reading. `now` is in seconds since 1970.
    pub fn place(&mut self, now: u64) -> Result<(u64, u64), Step> {
        let start = Progress {
            began: now,
            at: Some((0, 0)),
        };
        let path = &self.path;
        let p = self.progress.get_or_insert_with(|| {
            let saved = fs::read(path).ok();
            saved.and_then(|b| Progress::decode(&b)).unwrap_or(start)
        });
        if let Some(at) = p.at {
            return Ok(at);
        }
        // The clock was set back.
        if p.began > now {
            p.began = now;
            self.save();
            return Err(Step::Idle(EVERY));
        }
        let left = EVERY.saturating_sub(Duration::from_secs(now - p.began));
        if left.is_zero() {
            *p = start;
            return Err(Step::read(0));
        }
        Err(Step::Idle(left))
    }

    /// Sets where to go on, after `read` more bytes.
    pub fn go_on_at(&mut self, file: u64, offset: u64, read: u64) {
        if let Some(p) = &mut self.progress {
            p.at = Some((file, offset));
        }
        self.unsaved += read;
        if self.unsaved >= SAVE_EVERY {
            self.save();
        }
    }

    pub fn finish(&mut self) {
        if let Some(p) = &mut self.progress {
            p.at = None;
        }
        self.save();
    }

    /// Saves how far an unfinished check came, for the next opening.
    pub fn save_unfinished(&mut self) {
        if self.progress.is_some_and(|p| p.at.is_some()) {
            self.save();
        }
    }

    fn save(&mut self) {
        let Some(progress) = &self.progress else { return };
        let tmp = self.path.with_extension("tmp");
        let write = || -> io::Result<()> {
            let handle = OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .open(&tmp)?;
            disk::write_hooked(&tmp, &handle, &progress.encode(), 0)?;
            disk::sync(&tmp, &handle)?;
            drop(handle);
            disk::rename(&tmp, &self.path)
        };
        let written = write();
        self.unsaved = 0;
        if let Err(e) = &written
            && !self.failing
        {
            eprintln!("st-engine: can't write {}: {e}", self.path.display());
        }
        self.failing = written.is_err();
    }
}
