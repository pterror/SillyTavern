//! The full check of the log, and of the files that protect it (`crate::full_check`).

use std::sync::Arc;

use super::sums::Sums;
use super::{Log, LogError, LogResult, Shared, file_name};
use crate::disk::DataFile;
use crate::full_check::{Checks, STEP, Step};

pub(super) struct Check {
    pub(super) checks: Checks,
    /// The checksums of the finished file being checked.
    pub(super) sums: Option<(u64, Arc<Sums>)>,
}

impl Shared {
    /// Reads and repairs blocks of a log file from `from` on; where it stopped.
    fn check_blocks(&self, file: u64, sums: &Sums, from: u64) -> LogResult<u64> {
        let end = sums.len().min(from + STEP.max(self.cfg.block_size));
        let reader = DataFile::open(&self.dir.join(file_name(&self.cfg, file)))?;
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

    /// One step in `file`: where to go on in it, or None if it is done, and what was read.
    fn check_in(&self, c: &mut Check, file: u64, from: u64) -> LogResult<(Option<u64>, Step)> {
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
            return Ok((Some(end), Step::read(end - from)));
        }
        if file == tail {
            let protect = self.check_growing_protection(file, &sums);
            return Ok((None, Step::Read { bytes: 0, protect }));
        }
        Ok((None, Step::read(self.check_extra(file, &sums))))
    }
}

impl Log {
    /// Takes the next step of the full check. `now` is in seconds since 1970.
    pub fn check_next(&self, now: u64) -> Step {
        let sh = &self.shared;
        let mut check = sh.check.lock().unwrap();
        let c = &mut *check;
        let (file, offset) = match c.checks.place(now) {
            Ok(at) => at,
            Err(step) => return step,
        };
        let tail = sh.growing().0;
        let next = (file..=tail).find(|f| self.file_path(*f).exists());
        let Some(next) = next else {
            c.sums = None;
            c.checks.finish();
            return Step::read(0);
        };
        let offset = if next == file { offset } else { 0 };
        let (at, step) = sh.check_in(c, next, offset).unwrap_or_else(|e| {
            // Removed by cleaning if it's gone.
            if self.file_path(next).exists() {
                let name = self.file_name(next);
                eprintln!("st-engine: can't check record log file {name}: {e}");
            }
            (None, Step::read(0))
        });
        if at.is_none() {
            c.sums = None;
        }
        let (file, offset) = at.map_or((next + 1, 0), |at| (next, at));
        let Step::Read { bytes, .. } = step else { return step };
        c.checks.go_on_at(file, offset, bytes);
        step
    }

    /// Saves how far the full check came, for the next opening.
    pub fn save_check(&self) {
        self.shared.check.lock().unwrap().checks.save_unfinished();
    }
}
