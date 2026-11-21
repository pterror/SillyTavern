//! Scrubbing: every block of every run and every record of every log file read back and checked, in bounded
//! steps on the pool, and backups, which copy what a scrub checks.

use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use super::{EngineError, EngineResult, Inner, last_log_file, sync_dir};
use crate::keyspace::run::{BlockWalk, Run, parse_run_name};
use crate::lock::DirLock;
use crate::log::{self, FileScan, Found, ScanError, ScanState, split};
use crate::seal::Nonce;

/// Bytes one step of a scrub reads.
const STEP_BYTES: u64 = 1 << 20;
const PAGE: usize = 1 << 20;

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct ScrubReport {
    pub runs: u64,
    pub blocks: u64,
    pub log_files: u64,
    pub records: u64,
    pub bytes: u64,
    /// Each file found damaged, and how.
    pub damaged: Vec<(String, String)>,
}

type ScrubDone = Box<dyn FnOnce(EngineResult<ScrubReport>) + Send>;

pub(super) struct Pass {
    runs: Vec<Arc<Run>>,
    walk: Option<BlockWalk>,
    /// The next log file to read, and the last.
    file: u64,
    last: Option<u64>,
    /// The durable end, which the tail file is read to and no further.
    end: u64,
    scan: Option<(Nonce, ScanState)>,
    report: ScrubReport,
    dones: Vec<ScrubDone>,
}

#[derive(Default)]
pub(super) struct ScrubState {
    pass: Option<Pass>,
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct BackupReport {
    pub files: u64,
    pub copied: u64,
    pub kept: u64,
    pub removed: u64,
}

impl Inner {
    pub(super) fn scrub(&self, done: ScrubDone) {
        let mut s = self.scrub.lock().unwrap();
        match &mut s.pass {
            Some(p) => p.dones.push(done),
            None => {
                let runs = self.ks.version().runs.clone();
                let last = match last_log_file(&self.log_dir) {
                    Ok(f) => f,
                    Err(e) => return done(Err(e.into())),
                };
                s.pass = Some(Pass {
                    runs,
                    walk: None,
                    file: 0,
                    last,
                    end: self.durable.lock().unwrap().loc,
                    scan: None,
                    report: ScrubReport::default(),
                    dones: vec![done],
                });
            }
        }
        drop(s);
        self.scrub_act.kick();
    }

    pub(super) fn scrub_step(&self) -> bool {
        let mut s = self.scrub.lock().unwrap();
        let Some(p) = s.pass.as_mut() else {
            return false;
        };
        if self.closed.load(Ordering::Acquire) {
            let p = s.pass.take().unwrap();
            drop(s);
            for d in p.dones {
                d(Err(EngineError::Closed));
            }
            return false;
        }
        match self.scrub_some(p) {
            Ok(true) => true,
            Ok(false) => {
                let p = s.pass.take().unwrap();
                drop(s);
                for d in p.dones {
                    d(Ok(p.report.clone()));
                }
                false
            }
            Err(e) => {
                let p = s.pass.take().unwrap();
                drop(s);
                let why = e.to_string();
                for d in p.dones {
                    d(Err(EngineError::Failed(why.clone())));
                }
                false
            }
        }
    }

    /// Checks up to a step's bytes; whether more is left.
    fn scrub_some(&self, p: &mut Pass) -> EngineResult<bool> {
        let mut bytes = 0;
        while bytes < STEP_BYTES {
            if let Some(run) = p.runs.first().cloned() {
                let name = run.path.display().to_string();
                if p.walk.is_none() {
                    p.report.runs += 1;
                    match self
                        .check_run_summary(&run)
                        .and_then(|()| Ok(BlockWalk::new(run.clone())?))
                    {
                        Ok(w) => p.walk = Some(w),
                        Err(e) => {
                            p.report.damaged.push((name, e.to_string()));
                            p.runs.remove(0);
                            continue;
                        }
                    }
                }
                match p.walk.as_mut().unwrap().step() {
                    Ok(Some((h, _))) => {
                        bytes += h.len;
                        p.report.blocks += 1;
                    }
                    Ok(None) => {
                        p.report.bytes += run.bytes;
                        p.walk = None;
                        p.runs.remove(0);
                    }
                    Err(e) => {
                        p.report.damaged.push((name, e.to_string()));
                        p.walk = None;
                        p.runs.remove(0);
                    }
                }
                continue;
            }
            let file = p.file;
            if p.last.is_none_or(|l| file > l) {
                return Ok(false);
            }
            let path = self.log_dir.join(log::file_name(file));
            let handle = match File::open(&path) {
                Ok(h) => h,
                Err(e) if e.kind() == io::ErrorKind::NotFound => {
                    p.file += 1;
                    continue;
                }
                Err(e) => return Err(e.into()),
            };
            let (end_file, end_offset) = split(p.end);
            let mut len = handle.metadata()?.len();
            if file == end_file {
                len = len.min(end_offset);
            }
            let (nonce, state) = match p.scan {
                Some(s) => s,
                None => match log::read_nonce(&self.seal, &handle) {
                    Ok(n) => {
                        p.report.log_files += 1;
                        (n, ScanState::at(&n, 0))
                    }
                    Err(why) => {
                        p.report.damaged.push((path.display().to_string(), why));
                        p.file += 1;
                        continue;
                    }
                },
            };
            let mut scan = FileScan::new(&self.cfg.log, &self.seal, nonce, &handle, len, state);
            let from = state.offset();
            let mut finished = false;
            while scan.state().offset() - from < STEP_BYTES - bytes.min(STEP_BYTES) {
                match scan.step()? {
                    Ok(Some((_, Found::Item(_)))) => p.report.records += 1,
                    Ok(Some((at, Found::Trailer(false)))) => {
                        p.report.damaged.push((
                            path.display().to_string(),
                            format!("the trailer at {at} doesn't check out"),
                        ));
                        finished = true;
                        break;
                    }
                    Ok(Some(_)) => {}
                    Ok(None) | Err(ScanError::Cut) => {
                        finished = true;
                        break;
                    }
                    Err(ScanError::Damaged(why)) => {
                        p.report.damaged.push((path.display().to_string(), why));
                        finished = true;
                        break;
                    }
                }
            }
            let read = scan.state().offset() - from;
            bytes += read.max(1);
            p.report.bytes += read;
            if finished {
                p.scan = None;
                p.file += 1;
            } else {
                p.scan = Some((nonce, scan.state()));
            }
        }
        Ok(true)
    }

    fn check_run_summary(&self, run: &Run) -> EngineResult<()> {
        Run::open(&run.path, run.lo, run.hi, &self.seal)?;
        Ok(())
    }

    /// Copies the store into `dest`, a page at a time, each run checked as a scrub checks it first; files
    /// `dest` holds already with the same content are kept, and a log file it holds a prefix of grows by the
    /// rest. `dest` opens as the store did when the copy began, with what it acknowledged since replayed.
    pub(super) fn backup(&self, dest: &Path) -> EngineResult<BackupReport> {
        self.backups.fetch_add(1, Ordering::AcqRel);
        let r = self.backup_pinned(dest);
        self.backups.fetch_sub(1, Ordering::AcqRel);
        self.clean_act.kick();
        r
    }

    fn backup_pinned(&self, dest: &Path) -> EngineResult<BackupReport> {
        let _lock = DirLock::take(dest)?;
        let runs = self.ks.version().runs.clone();
        let end = self.durable.lock().unwrap().loc;
        let mut report = BackupReport::default();
        let (dest_runs, dest_log) = (dest.join("runs"), dest.join("log"));
        for d in [&dest_runs, &dest_log] {
            super::ensure_dir(d)?;
        }
        let key = self.log_dir.parent().map(|d| d.join(crate::unlock::KEY_FILE));
        if let Some(key) = key.filter(|k| k.exists()) {
            report.files += 1;
            report.copied += copy_from(&key, &dest.join(crate::unlock::KEY_FILE), 0, None)?;
        }
        let mut names = Vec::new();
        for run in &runs {
            let name = run.path.file_name().unwrap().to_owned();
            names.push(name.clone());
            let to = dest_runs.join(&name);
            report.files += 1;
            if same_file(&run.path, &to)? {
                report.kept += run.bytes;
                continue;
            }
            self.check_run_summary(run)?;
            let mut walk = BlockWalk::new(run.clone())?;
            while walk.step()?.is_some() {}
            let _ = fs::remove_file(&to);
            report.copied += copy_from(&run.path, &to, 0, None)?;
        }
        report.removed += remove_others(&dest_runs, |n| parse_run_name(n).is_some() && !names.iter().any(|k| k == n))?;
        let (end_file, end_offset) = split(end);
        for file in 0..=end_file {
            let name = std::ffi::OsString::from(log::file_name(file));
            let from = self.log_dir.join(&name);
            let to = dest_log.join(&name);
            let len = match fs::metadata(&from) {
                Ok(m) => m.len(),
                Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e.into()),
            };
            let upto = if file == end_file { len.min(end_offset) } else { len };
            report.files += 1;
            let kept = if same_start(&from, &to)? {
                fs::metadata(&to)?.len().min(upto)
            } else {
                let _ = fs::remove_file(&to);
                0
            };
            report.kept += kept;
            report.copied += copy_from(&from, &to, kept, Some(upto))?;
        }
        report.removed += remove_others(&dest_log, |n| {
            log::parse_file_name(n).is_some_and(|f| f > end_file || !self.log_dir.join(n).exists())
        })?;
        sync_dir(&dest_runs)?;
        sync_dir(&dest_log)?;
        sync_dir(dest)?;
        Ok(report)
    }
}

/// Whether `to` is a copy of `from`, which never changes once written: the same length, and the same header
/// and footer, whose nonce no other file has.
fn same_file(from: &Path, to: &Path) -> io::Result<bool> {
    let Ok(t) = fs::metadata(to) else {
        return Ok(false);
    };
    let f = fs::metadata(from)?;
    if t.len() != f.len() {
        return Ok(false);
    }
    let ends = |p: &Path| -> io::Result<Vec<u8>> {
        let h = File::open(p)?;
        let len = h.metadata()?.len();
        let mut a = vec![0; 64.min(len as usize)];
        log::read_at(&h, &mut a, 0)?;
        let n = 64.min(len as usize);
        let mut b = vec![0; n];
        log::read_at(&h, &mut b, len - n as u64)?;
        a.extend(b);
        Ok(a)
    };
    Ok(ends(from)? == ends(to)?)
}

/// Whether `to` starts as `from` does: the same file header, so the same file.
fn same_start(from: &Path, to: &Path) -> io::Result<bool> {
    let Ok(t) = File::open(to) else {
        return Ok(false);
    };
    let f = File::open(from)?;
    let (mut a, mut b) = ([0u8; crate::seal::HEADER_LEN], [0u8; crate::seal::HEADER_LEN]);
    Ok(log::read_at(&f, &mut a, 0)? == a.len() && log::read_at(&t, &mut b, 0)? == b.len() && a == b)
}

/// Copies `from` past `at`, up to `upto` or its end, onto `to` at the same offsets, a page at a time.
fn copy_from(from: &Path, to: &Path, at: u64, upto: Option<u64>) -> io::Result<u64> {
    let src = File::open(from)?;
    let end = upto.unwrap_or(src.metadata()?.len());
    let dst = OpenOptions::new().write(true).create(true).truncate(false).open(to)?;
    let mut page = vec![0u8; PAGE];
    let mut off = at;
    while off < end {
        let n = ((end - off) as usize).min(PAGE);
        let got = log::read_at(&src, &mut page[..n], off)?;
        if got < n {
            return Err(io::Error::from(io::ErrorKind::UnexpectedEof));
        }
        log::write_at(to, &dst, &page[..n], off)?;
        off += n as u64;
    }
    dst.set_len(end)?;
    crate::faults::op(crate::faults::Op::Sync, to)?;
    dst.sync_data()?;
    Ok(end - at)
}

/// Removes the files of `dir` that `stale` names.
fn remove_others(dir: &Path, stale: impl Fn(&str) -> bool) -> io::Result<u64> {
    let mut removed = 0;
    for e in fs::read_dir(dir)? {
        let name = e?.file_name();
        if name.to_str().is_some_and(&stale) {
            crate::faults::op(crate::faults::Op::Remove, &dir.join(&name))?;
            fs::remove_file(dir.join(&name))?;
            removed += 1;
        }
    }
    Ok(removed)
}
