//! Cleaning: a log file whose released share reaches half is read through, what is current of it is moved to
//! the log's end at the same positions, and once runs cover the move the file is removed.

use std::fs::{self, File};
use std::sync::atomic::Ordering;

use super::{EngineError, EngineResult, Inner, Job, Moving, View, Work, keys};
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
    /// Cleaned files runs now cover past their cleaning, and queued files runs cover all of: a replay derives
    /// what follows the runs from the log, so what it reads must still be there.
    fn clean_work(&self) -> EngineResult<(Vec<u64>, Vec<u64>)> {
        let snap = self.ks.snapshot();
        let view = View {
            ks: &self.ks,
            layers: snap.layers(),
        };
        let covered = self.ks.covered();
        let (from, to) = keys::gones();
        let mut removable = Vec::new();
        for (k, v) in view.sys_scan(&from, &to, usize::MAX, false)? {
            let file = keys::file_of_key(&k).ok_or_else(super::corrupt_index)?;
            let mark = keys::loc_of(&v, &k).ok_or_else(super::corrupt_index)?;
            if covered > mark {
                removable.push(file);
            }
        }
        let (from, to) = keys::queue();
        let mut queued = Vec::new();
        for (k, _) in view.sys_scan(&from, &to, usize::MAX, false)? {
            let file = keys::file_of_key(&k).ok_or_else(super::corrupt_index)?;
            if file < log::split(covered).0 {
                queued.push(file);
            }
        }
        Ok((removable, queued))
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
            if c.stop || c.waiting || self.writer.lock().unwrap().failed.is_some() {
                self.clean_cv.notify_all();
                return Ok(false);
            }
        }
        let (removable, queued) = self.clean_work()?;
        if let Some(&file) = removable.first().filter(|_| self.backups.load(Ordering::Acquire) == 0) {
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
                let Some(&file) = queued.first() else {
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
        let mut scan = FileScan::new(&self.cfg.log, &self.seal, cleaning.nonce, &handle, len, cleaning.state);
        let (mut records, mut bytes, mut ended) = (Vec::new(), 0u64, false);
        while bytes < self.cfg.clean_bytes {
            match scan.step()? {
                Ok(Some((at, Found::Item(Item::Record { pos, moved, payload })))) => {
                    if !moved {
                        cleaning.native = (cleaning.native.0.min(pos), cleaning.native.1.max(pos));
                    }
                    bytes += payload.len() as u64;
                    records.push(Moving {
                        offset: at,
                        pos,
                        moved,
                        payload,
                    });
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
        let file = cleaning.file;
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
                records,
                last,
            },
            done: Box::new(self.after_job()),
        });
        Ok(false)
    }

    /// Cleans until no file is queued but the one being written, and removes every cleaned file.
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
            let (removable, queued) = self.clean_work()?;
            let (from, to) = keys::gones();
            let pending = {
                let snap = self.ks.snapshot();
                let view = View {
                    ks: &self.ks,
                    layers: snap.layers(),
                };
                !view.sys_scan(&from, &to, 1, false)?.is_empty()
            };
            if removable.is_empty() && queued.is_empty() {
                if !pending {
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
