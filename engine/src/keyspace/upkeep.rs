//! Putting runs in place with their extra blocks, making the extra blocks of runs that have none, and the full check
//! of the runs.

use std::io;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use super::protect::{self, Maker, Repairs, RunId};
use super::run::{Run, Walk};
use super::{Keyspace, KsResult, MERGE_STEP_BYTES};
use crate::disk::{remove, rename, sync_dir};
use crate::ecc::repaired::{DamagedFile, RepairedFile};
use crate::full_check::{Checked, FileId, Piece, Read};
use crate::sync::lock;

/// Making the extra blocks of a run that is in place.
pub(super) struct Protecting {
    run: Arc<Run>,
    walk: Walk,
    maker: Maker,
    repairs: Arc<Repairs>,
}

impl Protecting {
    fn new(run: Arc<Run>, repairs: &Arc<Repairs>) -> KsResult<Protecting> {
        Ok(Protecting {
            walk: Walk::new(run.clone())?,
            maker: Maker::new(&run.path, &protect::ecc_tmp(&run.path))?,
            run,
            repairs: repairs.clone(),
        })
    }

    /// Whether it is done.
    fn step(&mut self) -> KsResult<bool> {
        let mut bytes = 0;
        while bytes < MERGE_STEP_BYTES {
            if let Some(part) = self.walk.next_part()? {
                bytes += part.len();
                self.maker.extend(&part);
                self.maker.write_full()?;
                continue;
            }
            self.maker.finish()?;
            // The run may be from before a crash, and not be durable by this name yet.
            let id = (self.run.lo, self.run.hi);
            sync_dir(self.repairs.dir())?;
            rename(&protect::ecc_tmp(&self.run.path), &self.repairs.ecc_path(id))?;
            sync_dir(self.repairs.dir())?;
            self.repairs.forget(id);
            return Ok(true);
        }
        Ok(false)
    }
}

pub(super) fn discard(tmp: &Path) {
    let _ = remove(tmp);
    let _ = remove(&protect::ecc_tmp(tmp));
}

impl Keyspace {
    /// Puts a run that was written to `tmp` with its extra blocks in place, and opens it. Until it returns, nothing may
    /// be deleted that the run replaces. If it fails, the run is taken away again.
    pub(super) fn put_in_place(&self, tmp: &Path, id: RunId) -> KsResult<Arc<Run>> {
        let put = || -> KsResult<Arc<Run>> {
            let (path, ecc) = (self.repairs.run_path(id), self.repairs.ecc_path(id));
            if ecc.exists() {
                remove(&ecc)?;
                sync_dir(&self.dir)?;
            }
            rename(tmp, &path)?;
            sync_dir(&self.dir)?;
            rename(&protect::ecc_tmp(tmp), &ecc)?;
            sync_dir(&self.dir)?;
            self.repairs.forget(id);
            Ok(Arc::new(Run::open_with(&path, id, Some(self.repairs.clone()))?))
        };
        let run = put();
        let mut strays = lock(&self.strays);
        strays.retain(|s| *s != id);
        if run.is_err() && self.take_away(id).is_err() {
            strays.push(id);
        }
        run
    }

    fn take_away(&self, id: RunId) -> io::Result<()> {
        // In this order, so that no crash leaves extra blocks that say a run is lost.
        remove(&self.repairs.ecc_path(id))?;
        sync_dir(&self.dir)?;
        remove(&self.repairs.run_path(id))
    }

    /// Deletes merged runs that could neither be put in place nor taken away; whether all are gone. Another merge could
    /// make a run that overlaps such a one in part. A flush that failed is written again by the same name.
    pub(super) fn remove_strays(&self) -> bool {
        let mut strays = lock(&self.strays);
        strays.retain(|id| id.0 < id.1 && self.take_away(*id).is_err());
        strays.is_empty()
    }

    /// Sets what is called when a run waits for extra blocks, which `protect_next` makes.
    pub fn when_unprotected(&self, f: Box<dyn Fn() + Send + Sync>) {
        self.repairs.when_unprotected(f);
    }

    /// Takes a step in making the extra blocks of a run that has none or bad ones, from data that passes its checksums;
    /// whether there was something to do.
    pub fn protect_next(&self) -> bool {
        let mut protecting = lock(&self.protecting);
        let Some(p) = protecting.as_mut() else {
            let Some(id) = self.repairs.next_unprotected() else {
                return false;
            };
            let version = self.version();
            let run = version.runs.iter().find(|r| (r.lo, r.hi) == id);
            if let Some(run) = run.filter(|r| r.path.exists()) {
                match Protecting::new(run.clone(), &self.repairs) {
                    Ok(p) => *protecting = Some(p),
                    Err(e) => self.not_protected(run, &e),
                }
            }
            return true;
        };
        let obsolete = p.run.obsolete.load(Ordering::Acquire);
        let done = obsolete
            || p.step().unwrap_or_else(|e| {
                self.not_protected(&p.run, &e);
                true
            });
        if done {
            // A repair on the way may have found the old extra blocks bad.
            self.repairs.drop_waiting((p.run.lo, p.run.hi));
            Self::stop_protecting(&mut protecting);
        }
        true
    }

    fn not_protected(&self, run: &Run, e: &super::KsError) {
        eprintln!("st-engine: can't make extra blocks for {}: {e}", run.path.display());
        self.repairs.not_protected((run.lo, run.hi));
    }

    pub(super) fn stop_protecting(protecting: &mut Option<Protecting>) {
        if let Some(Protecting { run, maker, .. }) = protecting.take() {
            drop(maker);
            let _ = remove(&protect::ecc_tmp(&run.path));
        }
    }

    /// Runs found damaged since the keyspace was opened.
    pub fn damaged_files(&self) -> Vec<DamagedFile> {
        self.repairs.damaged_files()
    }

    /// Runs repaired since the keyspace was opened.
    pub fn repaired_files(&self) -> Vec<RepairedFile> {
        self.repairs.repaired_files()
    }
}

impl Checked for Keyspace {
    fn check_files(&self, files: &mut Vec<(FileId, u64)>) -> io::Result<()> {
        for run in &self.version().runs {
            files.push((FileId::Run(run.lo, run.hi), run.bytes));
            files.push((FileId::RunExtra(run.lo, run.hi), protect::SHAPE.records_size(run.bytes)));
        }
        Ok(())
    }

    fn check_piece(&self, piece: &Piece) -> Read {
        let (FileId::Run(lo, hi) | FileId::RunExtra(lo, hi)) = piece.file else {
            unreachable!("a keyspace has only runs");
        };
        // Held meanwhile, since the last to drop a merged run deletes its files.
        let version = self.version();
        let Some(run) = version.runs.iter().find(|r| (r.lo, r.hi) == (lo, hi)) else {
            return Read::default();
        };
        let part = (piece.from, piece.to);
        let bytes = if matches!(piece.file, FileId::Run(..)) {
            self.repairs.check((lo, hi), part)
        } else {
            self.repairs.check_extra((lo, hi), run.bytes, part)
        };
        Read { bytes, protect: false }
    }
}

