//! Cleaning: a log file whose released share reaches half, or that held a purged record, is read through once
//! runs cover all of it, what is current of it is moved to the log's end at the same positions, and once runs
//! cover the move the file is removed.

use std::fs::{self, File};
use std::sync::atomic::Ordering;

use super::{EngineError, EngineResult, Inner, Job, View, Work, keys};
use crate::log::{self, FileScan, Found, Item, ScanState};
use crate::seal::Nonce;

pub(super) struct Cleaning {
    file: u64,
    nonce: Nonce,
    state: ScanState,
    native: (u64, u64),
}

#[derive(Default)]
pub(super) struct CleanState {
    pub stop: bool,
    cleaning: Option<Cleaning>,
    waiting: bool,
}

impl Inner {
    /// The first cleaned file runs now cover past its cleaning; the first queued file runs cover all of, as a
    /// replay derives what follows the runs from the log, so what it reads must still be there; and whether a
    /// queued file the writer no longer appends to waits for runs to cover it.
    fn clean_work(&self) -> EngineResult<(Option<u64>, Option<u64>, bool)> {
        let snap = self.ks.snapshot();
        let view = View {
            ks: &self.ks,
            layers: snap.layers(),
            log: None,
        };
        let covered = self.ks.covered();
        let (covered_file, covered_offset) = log::split(covered);
        let tail = self.tail_file.load(Ordering::Acquire);
        let (from, to) = keys::gones();
        let removable = first_where(&view, &from, &to, |k, v| {
            let file = keys::file_of_key(k).ok_or_else(super::corrupt_index)?;
            let mark = keys::num(v).ok_or_else(super::corrupt_index)?;
            Ok((covered > mark).then_some(file))
        })?;
        let mut waiting = false;
        let (from, to) = keys::queue();
        let queued = first_where(&view, &from, &to, |k, _| {
            let file = keys::file_of_key(k).ok_or_else(super::corrupt_index)?;
            if file < covered_file {
                return Ok(Some(file));
            }
            if file != tail {
                let len = fs::metadata(self.log_dir.join(log::file_name(file)))?.len();
                if file == covered_file && covered_offset >= len {
                    return Ok(Some(file));
                }
                waiting = true;
            }
            Ok(None)
        })?;
        Ok((removable, queued, waiting))
    }

    pub(super) fn clean_step(&self) -> bool {
        match self.clean_next() {
            Ok(more) => more,
            Err(e) => {
                eprintln!("st-core-engine: cleaning the log failed: {e}");
                let mut c = self.clean.lock().unwrap();
                c.cleaning = None;
                c.stop = true;
                self.clean_cv.notify_all();
                false
            }
        }
    }

    fn after_job(&self) -> impl FnOnce(EngineResult<std::ops::Range<u64>>) + Send + 'static {
        let me = self.me.clone();
        move |r| {
            let Some(i) = me.upgrade() else { return };
            {
                let mut c = i.clean.lock().unwrap();
                c.waiting = false;
                if let Err(e) = r {
                    if !matches!(e, EngineError::Closed) {
                        eprintln!("st-core-engine: cleaning the log failed: {e}");
                    }
                    c.cleaning = None;
                    c.stop = true;
                }
            }
            i.clean_cv.notify_all();
            i.clean_act.kick();
        }
    }

    fn clean_next(&self) -> EngineResult<bool> {
        {
            let c = self.clean.lock().unwrap();
            if c.stop || c.waiting || self.write_failed.load(Ordering::Acquire) {
                self.clean_cv.notify_all();
                return Ok(false);
            }
        }
        let (removable, queued, _) = self.clean_work()?;
        if let Some(file) = removable.filter(|_| self.backups.load(Ordering::Acquire) == 0) {
            self.forget_reader(file);
            let path = self.log_dir.join(log::file_name(file));
            if path.exists() {
                crate::faults::op(crate::faults::Op::Remove, &path)?;
                fs::remove_file(&path)?;
                super::sync_dir(&self.log_dir)?;
                self.counters.removed_files.fetch_add(1, Ordering::Relaxed);
            }
            self.clean.lock().unwrap().waiting = true;
            self.submit(Job {
                work: Work::Remove(file),
                done: Box::new(self.after_job()),
            });
            return Ok(false);
        }
        let cleaning = self.clean.lock().unwrap().cleaning.take();
        let mut cleaning = match cleaning {
            Some(c) => c,
            None => {
                let Some(file) = queued else {
                    self.clean_cv.notify_all();
                    return Ok(false);
                };
                let path = self.log_dir.join(log::file_name(file));
                let handle = File::open(&path)?;
                let nonce = log::read_nonce(&self.seal, &handle).map_err(|why| EngineError::Corrupt {
                    file: path.display().to_string(),
                    why,
                })?;
                Cleaning {
                    file,
                    nonce,
                    state: ScanState::at(&nonce, 0),
                    native: (u64::MAX, 0),
                }
            }
        };
        let path = self.log_dir.join(log::file_name(cleaning.file));
        let handle = File::open(&path)?;
        let len = handle.metadata()?.len();
        let from = cleaning.state;
        let mut scan = FileScan::new(&self.cfg.log, &self.seal, cleaning.nonce, &handle, len, from);
        let (mut bytes, mut ended, mut inside) = (0u64, false, false);
        while bytes < self.cfg.clean_bytes || inside {
            match scan.step()? {
                Ok(Some((_, Found::Item(Item::Record { pos, moved, payload, piece, .. })))) => {
                    if !moved && piece.first() {
                        cleaning.native = (cleaning.native.0.min(pos), cleaning.native.1.max(pos));
                    }
                    bytes += payload.len() as u64;
                    inside = !piece.last();
                }
                Ok(Some(_)) => {}
                Ok(None) => {
                    ended = true;
                    break;
                }
                Err(e) => {
                    return Err(EngineError::Corrupt {
                        file: path.display().to_string(),
                        why: format!("{e:?}"),
                    });
                }
            }
        }
        cleaning.state = scan.state();
        let (file, nonce, to) = (cleaning.file, cleaning.nonce, cleaning.state.offset());
        let last = ended.then_some(cleaning.native);
        {
            let mut c = self.clean.lock().unwrap();
            c.waiting = true;
            if !ended {
                c.cleaning = Some(cleaning);
            }
        }
        self.submit(Job {
            work: Work::Relocate {
                file,
                nonce,
                from,
                to,
                last,
            },
            done: Box::new(self.after_job()),
        });
        Ok(false)
    }

    /// Cleans until no file is queued but the one being written, and removes every cleaned file; a queued file
    /// runs don't cover yet is waited for, the keyspace flushed.
    pub(super) fn clean_all(&self) -> EngineResult<()> {
        loop {
            {
                let c = self.clean.lock().unwrap();
                if c.stop {
                    return match &self.writer.lock().unwrap().failed {
                        Some(why) => Err(EngineError::Failed(why.clone())),
                        None => Err(EngineError::Closed),
                    };
                }
                if c.waiting || c.cleaning.is_some() {
                    self.clean_act.kick();
                    drop(self.pool.exec.wait(&self.clean, &self.clean_cv, c));
                    continue;
                }
            }
            let (removable, queued, waiting) = self.clean_work()?;
            let (from, to) = keys::gones();
            let pending = {
                let snap = self.ks.snapshot();
                let view = View {
                    ks: &self.ks,
                    layers: snap.layers(),
                    log: None,
                };
                !view.sys_scan(&from, &to, 1, false)?.is_empty()
            };
            if removable.is_none() && queued.is_none() {
                if !pending && !waiting {
                    return Ok(());
                }
                let end = self.durable.lock().unwrap().loc;
                self.ks.freeze_at(end);
                self.ks.wait_flushed()?;
            }
            let c = self.clean.lock().unwrap();
            self.clean_act.kick();
            drop(self.pool.exec.wait(&self.clean, &self.clean_cv, c));
        }
    }
}

/// The first of `[from, to)` `pick` picks, read in key order.
fn first_where(
    view: &View,
    from: &[u8],
    to: &[u8],
    mut pick: impl FnMut(&[u8], &[u8]) -> EngineResult<Option<u64>>,
) -> EngineResult<Option<u64>> {
    let mut found = Ok(None);
    view.sys_visit(from, to, |k, v| {
        found = pick(k, v);
        matches!(found, Ok(None))
    })?;
    found
}
