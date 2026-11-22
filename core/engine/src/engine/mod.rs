//! The engine: the record log and the derived keyspace under one commit path.
//!
//! A commit's records get positions and are laid out in the log; a deriver the caller hands in turns each into
//! entries of the keyspace, reading what came before it, or the committer hands in what its record derives on a
//! [`Stage`]. The commits waiting when a write starts go out as one
//! group, synced once; the group's entries are published after it is durable. Replay after a crash derives the
//! log past what the runs cover with the same code. Every entry is a function of the log, so a store opened
//! twice from one log reads the same.

mod clean;
mod keys;
mod record;
mod scrub;
mod view;

use std::collections::VecDeque;
use std::fs::{self, File, OpenOptions};
use std::io;
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, Weak};

pub use record::Record;
pub use scrub::{BackupReport, ScrubReport};
pub use view::{Out, RankedScan, View};

use crate::keyspace::exec::Activity;
use crate::keyspace::mem::Mem;
use crate::keyspace::pool::Pool;
use crate::keyspace::read::Layer;
use crate::keyspace::run::Run;
use crate::keyspace::val::Val;
use crate::keyspace::{Hooks, KsConfig, KsError, Keyspace, Snapshot};
use crate::lock::{DirLock, LockError};
use crate::log::{
    self, FileScan, Found, Item, Layout, LogConfig, Piece, ScanError, ScanState, Tail, location, split,
};
use crate::seal::{FileKind, Nonce, Seal};
use crate::unlock::{Unlock, UnlockError};

#[derive(Debug)]
pub enum EngineError {
    Io(io::Error),
    Corrupt { file: String, why: String },
    /// The deriver refused a commit; nothing of it was written.
    Refused(String),
    /// A write failed earlier; nothing more is written until the engine is opened again.
    Failed(String),
    InUse(PathBuf),
    /// The store's key wasn't unlocked: nothing, or the wrong thing, was given to unlock it.
    Key(String),
    Closed,
}

impl std::fmt::Display for EngineError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            EngineError::Io(e) => write!(f, "engine I/O error: {e}"),
            EngineError::Corrupt { file, why } => write!(
                f,
                "{file} is damaged: {why}. Nothing was changed; the store won't open until it is repaired"
            ),
            EngineError::Refused(why) => write!(f, "commit refused: {why}"),
            EngineError::Failed(why) => {
                write!(f, "the engine stopped after a failed write ({why}); open it again")
            }
            EngineError::InUse(dir) => write!(f, "{} is open in another process", dir.display()),
            EngineError::Key(why) => write!(f, "the store's key: {why}"),
            EngineError::Closed => write!(f, "the engine is closed"),
        }
    }
}

impl std::error::Error for EngineError {}

impl From<io::Error> for EngineError {
    fn from(e: io::Error) -> Self {
        EngineError::Io(e)
    }
}

impl From<KsError> for EngineError {
    fn from(e: KsError) -> Self {
        match e {
            KsError::Io(e) => EngineError::Io(e),
            KsError::Corrupt { file, why } => EngineError::Corrupt { file, why },
        }
    }
}

impl From<UnlockError> for EngineError {
    fn from(e: UnlockError) -> Self {
        match e {
            UnlockError::Io(e) => EngineError::Io(e),
            UnlockError::Damaged(why) => EngineError::Corrupt {
                file: crate::unlock::KEY_FILE.into(),
                why,
            },
            e => EngineError::Key(e.to_string()),
        }
    }
}

impl From<LockError> for EngineError {
    fn from(e: LockError) -> Self {
        match e {
            LockError::InUse(dir) => EngineError::InUse(dir),
            LockError::Io(e) => EngineError::Io(e),
        }
    }
}

pub type EngineResult<T> = Result<T, EngineError>;

/// Turns each record into entries of the derived keyspace. The engine calls it for every record of a
/// [`Engine::commit`] at commit, and for every record a replay reads (a staged one too), with what the keyspace held
/// before that record each time, so it must derive from its arguments alone. A replay reads a record's pieces as the
/// deriver reads it, so a record of any size derives in bounded memory.
pub trait Deriver: Send + Sync + 'static {
    fn derive(&self, pos: u64, record: &mut Record, view: &View, out: &mut Out) -> Result<(), String>;
}

#[derive(Debug, Clone, Copy)]
pub struct Config {
    pub log: LogConfig,
    pub ks: KsConfig,
    /// How many bytes of records one step of cleaning moves.
    pub clean_bytes: u64,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            log: LogConfig::default(),
            ks: KsConfig {
                log_bytes: 64 << 20,
                fan_in: 4,
                block_size: 4 << 10,
                max_frozen: 2,
                prefix: None,
            },
            clean_bytes: 1 << 20,
        }
    }
}

/// The prefixes of the keyspace's keys for [`KsConfig::prefix`], given those of the user's keys: `len` is the
/// length of a user key's prefix, as `Prefix::len` is.
pub const fn user_prefix(len: fn(&[u8]) -> usize) -> crate::keyspace::Prefix {
    crate::keyspace::Prefix { tag: keys::USER, len }
}

/// Bytes a group lays out before they go to its file, unsynced.
const WRITE_CHUNK: usize = 1 << 20;

type Done = Box<dyn FnOnce(EngineResult<Range<u64>>) + Send>;
type Records = Box<dyn Iterator<Item = Vec<u8>> + Send>;

enum Work {
    Commit(Records),
    Staged(Box<Stage>),
    /// The records of `file` from `from` to `to` to move to the log's end, those still current, read as they are
    /// moved; `last` holds the positions of the file's own records once these are its last.
    Relocate {
        file: u64,
        nonce: Nonce,
        from: ScanState,
        to: u64,
        last: Option<(u64, u64)>,
    },
    Remove(u64),
}

struct Job {
    work: Work,
    done: Done,
}

/// Entries one writer holds unpublished: a buffer, and the runs it spilled, oldest first.
#[derive(Default)]
struct Layered {
    mem: Mem,
    runs: Vec<Arc<Run>>,
}

impl Layered {
    fn put(&mut self, k: Vec<u8>, v: Val) {
        self.mem.fold_in(&k, v);
    }

    fn is_empty(&self) -> bool {
        self.mem.is_empty() && self.runs.is_empty()
    }

    /// Its layers, newest first.
    fn layers(&self) -> impl Iterator<Item = Layer<'_>> + Clone {
        std::iter::once(Layer::Own(&self.mem)).chain(self.runs.iter().rev().map(Layer::Run))
    }

    fn spill_if_full(&mut self, ks: &Keyspace) -> EngineResult<()> {
        if self.mem.bytes() > spill_budget(ks) {
            self.runs.push(ks.spill(&self.mem)?);
            self.mem = Mem::default();
            merge_spilled(ks, &mut self.runs)?;
        }
        Ok(())
    }

    /// Takes `lay` in, above what it holds.
    fn absorb(&mut self, ks: &Keyspace, lay: Layered) -> EngineResult<()> {
        if lay.runs.is_empty() {
            for (k, v) in lay.mem.iter() {
                self.mem.fold_in(k, v);
            }
        } else {
            if !self.mem.is_empty() {
                self.runs.push(ks.spill(&self.mem)?);
            }
            self.runs.extend(lay.runs);
            self.mem = lay.mem;
            merge_spilled(ks, &mut self.runs)?;
        }
        self.spill_if_full(ks)
    }
}

/// The bytes a writer buffers before it spills them to a run.
fn spill_budget(ks: &Keyspace) -> usize {
    (ks.pool().buffer_bytes / 4).max(1)
}

/// Keeps a writer's spilled runs few, as the keyspace keeps its own: whenever the newest `fan_in` of them are of
/// one tier, they become one run of the next.
fn merge_spilled(ks: &Keyspace, runs: &mut Vec<Arc<Run>>) -> EngineResult<()> {
    let fan_in = ks.config().fan_in.max(2);
    let unit = spill_budget(ks) as f64;
    let tier = |r: &Arc<Run>| ((r.bytes as f64 / unit).max(1.0).ln() / (fan_in as f64).ln()).floor() as u32;
    while runs.len() >= fan_in {
        let newest = &runs[runs.len() - fan_in..];
        if !newest.iter().all(|r| tier(r) == tier(&newest[0])) {
            break;
        }
        let merged = ks.merge_spilled(newest)?;
        runs.truncate(runs.len() - fan_in);
        runs.push(merged);
    }
    Ok(())
}

/// The last position whose record `view` holds what it derived.
fn last_derived(view: &View) -> EngineResult<u64> {
    Ok(view
        .sys_get(&keys::last())?
        .and_then(|v| v.resolved(&keys::last()))
        .and_then(|b| crate::keyspace::val::max_value(&b))
        .unwrap_or(0))
}

/// What one commit derives, made by its committer: a record, written as it is made, and entries over the keyspace
/// as published when the stage was made. The engine takes them as what the record derives, without deriving it, and
/// refuses the commit when a record was derived since the stage was made; a replay derives the record, so the
/// deriver must make from it what the stage held. Neither the record nor the entries need fit in memory.
pub struct Stage {
    pin: crate::keyspace::Pinned,
    out: Out,
    base: u64,
    record: record::Pending,
}

impl Stage {
    /// Reads the keyspace as it was published when the stage was made, under what the stage holds.
    pub fn view<T>(&self, f: impl FnOnce(&View) -> T) -> T {
        let mut layers: Vec<Layer> = self.out.lay.layers().collect();
        layers.extend(self.pin.layers());
        f(&View {
            ks: self.pin.keyspace(),
            layers,
        })
    }

    /// Reads the keyspace as it was published when the stage was made, without what the stage holds.
    pub fn before<T>(&self, f: impl FnOnce(&View) -> T) -> T {
        f(&View {
            ks: self.pin.keyspace(),
            layers: self.pin.layers(),
        })
    }

    /// Calls `f` with the bytes `key` holds on the stage, in place: what the stage wrote, or else what the
    /// keyspace held when the stage was made. `f` must not read the keyspace.
    pub fn get_in<T>(&self, key: &[u8], f: impl FnOnce(Option<&[u8]>) -> T) -> EngineResult<T> {
        let ks = self.pin.keyspace();
        view::with_user(key, |k| {
            Ok(crate::keyspace::read::get_in(ks, self.out.lay.layers().chain(self.pin.layer_iter()), k, f)?)
        })
    }

    /// Calls `f` with each entry of `[start, end)` on the stage in key order (from the end when `rev`), in place,
    /// until it returns false. `f` must not read the keyspace.
    pub fn visit(&self, start: &[u8], end: &[u8], rev: bool, f: impl FnMut(&[u8], &[u8]) -> bool) -> EngineResult<()> {
        view::visit_in(self.pin.keyspace(), self.out.lay.layers().chain(self.pin.layer_iter()), start, end, rev, f)
    }

    /// Calls `f` with the bytes `key` held when the stage was made, in place.
    pub fn get_before<T>(&self, key: &[u8], f: impl FnOnce(Option<&[u8]>) -> T) -> EngineResult<T> {
        let ks = self.pin.keyspace();
        view::with_user(key, |k| Ok(crate::keyspace::read::get_in(ks, self.pin.layer_iter(), k, f)?))
    }

    pub fn out(&mut self) -> &mut Out {
        &mut self.out
    }

    /// Appends `bytes` to the record the stage commits.
    pub fn record(&mut self, bytes: &[u8]) {
        self.record.write(bytes);
    }

    /// How long the record is so far.
    pub fn record_len(&self) -> u64 {
        self.record.len()
    }

    /// The position the staged record gets.
    pub fn next(&self) -> u64 {
        self.base + 1
    }
}

struct TailFile {
    file: u64,
    path: PathBuf,
    handle: File,
    nonce: Nonce,
    offset: u64,
    last_first: Option<u64>,
}

struct Writer {
    tail: Option<TailFile>,
    next_file: u64,
    next_pos: u64,
    failed: Option<String>,
}

#[derive(Debug, Clone, Copy, Default)]
struct Durable {
    loc: u64,
    last_pos: u64,
}

#[derive(Debug, Default, Clone, Copy)]
pub struct EngineStats {
    pub groups: u64,
    pub log_bytes: u64,
    pub records: u64,
    pub replayed: u64,
    pub moved: u64,
    pub moved_bytes: u64,
    pub cleaned_files: u64,
    pub removed_files: u64,
    pub log_files: u64,
    pub log_file_bytes: u64,
    pub ks: crate::keyspace::KsStats,
}

#[derive(Default)]
struct Counters {
    groups: AtomicU64,
    log_bytes: AtomicU64,
    records: AtomicU64,
    replayed: AtomicU64,
    moved: AtomicU64,
    moved_bytes: AtomicU64,
    cleaned_files: AtomicU64,
    removed_files: AtomicU64,
}

const READERS: usize = 8;

/// An open log file and its nonce.
type Reader = Arc<(File, Nonce)>;

/// Records with their positions.
pub type Positioned = Vec<(u64, Vec<u8>)>;

/// What a writer reads below its own entries: its group's, and what is published.
#[derive(Clone, Copy)]
struct Below<'a> {
    group: &'a Layered,
    snap: &'a Snapshot<'a>,
}

pub struct Inner {
    log_dir: PathBuf,
    cfg: Config,
    seal: Arc<Seal>,
    pool: Arc<Pool>,
    ks: Arc<Keyspace>,
    deriver: Arc<dyn Deriver>,
    writer: Mutex<Writer>,
    queue: Mutex<VecDeque<Job>>,
    closed: AtomicBool,
    /// Whether `Writer::failed` is set, for tasks that must not wait on the writer: under simulation a task runs
    /// inside whatever wait the writer's holder is in.
    write_failed: AtomicBool,
    write_act: Arc<Activity>,
    clean_act: Arc<Activity>,
    durable: Mutex<Durable>,
    readers: Mutex<VecDeque<(u64, Reader)>>,
    clean: Mutex<clean::CleanState>,
    clean_cv: Condvar,
    scrub_act: Arc<Activity>,
    scrub: Mutex<scrub::ScrubState>,
    /// Backups under way, while which no log file is removed.
    backups: AtomicUsize,
    counters: Counters,
    me: Weak<Inner>,
    lock: Mutex<Option<DirLock>>,
}

pub struct Engine {
    inner: Arc<Inner>,
}

fn sync_dir(dir: &Path) -> io::Result<()> {
    crate::faults::op(crate::faults::Op::SyncDir, dir)?;
    #[cfg(not(windows))]
    File::open(dir)?.sync_all()?;
    #[cfg(windows)]
    let _ = dir;
    Ok(())
}

fn ensure_dir(dir: &Path) -> io::Result<()> {
    if !dir.exists() {
        fs::create_dir_all(dir)?;
        if let Some(parent) = dir.parent() {
            sync_dir(parent)?;
        }
    }
    Ok(())
}

/// Calls `each` with every log file's index and length, in no order.
fn each_log_file(dir: &Path, mut each: impl FnMut(u64, u64)) -> io::Result<()> {
    for e in fs::read_dir(dir)? {
        let e = e?;
        if let Some(f) = e.file_name().to_str().and_then(log::parse_file_name) {
            each(f, e.metadata()?.len());
        }
    }
    Ok(())
}

fn last_log_file(dir: &Path) -> io::Result<Option<u64>> {
    let mut last = None;
    each_log_file(dir, |f, _| last = last.max(Some(f)))?;
    Ok(last)
}

struct EngineHooks(Weak<Inner>);

impl Hooks for EngineHooks {
    fn flushed(&self, _: &Keyspace) {
        if let Some(i) = self.0.upgrade() {
            i.clean_act.kick();
        }
    }
}

enum JobError {
    Refused(String),
    Fail(EngineError),
}

impl From<EngineError> for JobError {
    fn from(e: EngineError) -> Self {
        JobError::Fail(e)
    }
}

impl From<KsError> for JobError {
    fn from(e: KsError) -> Self {
        JobError::Fail(e.into())
    }
}

impl From<io::Error> for JobError {
    fn from(e: io::Error) -> Self {
        JobError::Fail(e.into())
    }
}

/// Where a write of one group is, between its records.
struct Writing<'a> {
    layout: Layout,
    tail: &'a mut TailFile,
    snap: &'a Snapshot<'a>,
    group: Layered,
}

impl Engine {
    /// Opens the store in `dir`, taking its lock, and replays what the runs don't cover. A store that doesn't
    /// exist yet is made, encrypted when `unlock` gives a credential or a keystore.
    pub fn open(
        dir: &Path,
        cfg: Config,
        pool: Arc<Pool>,
        deriver: Arc<dyn Deriver>,
        unlock: &Unlock,
    ) -> EngineResult<Engine> {
        let lock = DirLock::take(dir)?;
        let log_dir = dir.join("log");
        let new = !log_dir.exists() && !dir.join("runs").exists();
        let seal = Arc::new(crate::unlock::seal_for(dir, unlock, new)?);
        ensure_dir(&log_dir)?;
        let ks = Keyspace::open(&dir.join("runs"), cfg.ks, pool.clone(), seal.clone())?;
        for e in fs::read_dir(&log_dir)? {
            let name = e?.file_name();
            if name.to_str().is_some_and(record::is_pending) {
                crate::faults::op(crate::faults::Op::Remove, &log_dir.join(&name))?;
                fs::remove_file(log_dir.join(&name))?;
            }
        }
        let last = last_log_file(&log_dir)?;
        if let Some(last) = last {
            recover_tail(&cfg.log, &seal, &log_dir, last)?;
        }
        let inner = Arc::new_cyclic(|me: &Weak<Inner>| {
            let activity = |step: fn(&Inner) -> bool| {
                let a = Activity::new(&pool.exec);
                let me = me.clone();
                a.set_step(Box::new(move || me.upgrade().is_some_and(|i| step(&i))));
                a
            };
            Inner {
                log_dir: log_dir.clone(),
                cfg,
                seal: seal.clone(),
                pool: pool.clone(),
                ks: ks.clone(),
                deriver,
                writer: Mutex::new(Writer {
                    tail: None,
                    next_file: last.map_or(0, |f| f + 1),
                    next_pos: 1,
                    failed: None,
                }),
                queue: Mutex::new(VecDeque::new()),
                closed: AtomicBool::new(false),
                write_failed: AtomicBool::new(false),
                write_act: activity(Inner::write_step),
                clean_act: activity(Inner::clean_step),
                durable: Mutex::new(Durable::default()),
                readers: Mutex::new(VecDeque::new()),
                clean: Mutex::new(clean::CleanState::default()),
                clean_cv: Condvar::new(),
                scrub_act: activity(Inner::scrub_step),
                scrub: Mutex::new(scrub::ScrubState::default()),
                backups: AtomicUsize::new(0),
                counters: Counters::default(),
                me: me.clone(),
                lock: Mutex::new(Some(lock)),
            }
        });
        inner.replay()?;
        ks.start(Box::new(EngineHooks(Arc::downgrade(&inner))))?;
        inner.clean_act.kick();
        Ok(Engine { inner })
    }

    /// Appends `records` as one commit: each gets the next position and is derived in turn. `done` gets their
    /// positions once all are durable and their entries published, or why none were written.
    pub fn commit<I>(&self, records: I, done: impl FnOnce(EngineResult<Range<u64>>) + Send + 'static)
    where
        I: IntoIterator<Item = Vec<u8>>,
        I::IntoIter: Send + 'static,
    {
        self.inner.submit(Job {
            work: Work::Commit(Box::new(records.into_iter())),
            done: Box::new(done),
        });
    }

    pub fn commit_wait(&self, records: Vec<Vec<u8>>) -> EngineResult<Range<u64>> {
        let (tx, rx) = std::sync::mpsc::channel();
        self.commit(records, move |r| drop(tx.send(r)));
        self.inner.pool.exec.recv(&rx).unwrap_or(Err(EngineError::Closed))
    }

    /// A stage over the keyspace as published now, for a commit of one record whose entries its committer
    /// derives itself.
    pub fn stage(&self) -> Stage {
        let pin = self.inner.ks.pin();
        let base = {
            let view = View {
                ks: &self.inner.ks,
                layers: pin.layers(),
            };
            last_derived(&view)
        };
        Stage {
            pin,
            out: Out::spilling(self.inner.ks.clone()),
            base: base.unwrap_or(u64::MAX),
            record: record::Pending::new(&self.inner.log_dir),
        }
    }

    /// Appends the record `stage` holds as one commit, with the entries it holds as what the record derives; see
    /// [`Stage`].
    pub fn commit_staged(&self, stage: Stage, done: impl FnOnce(EngineResult<Range<u64>>) + Send + 'static) {
        self.inner.submit(Job {
            work: Work::Staged(Box::new(stage)),
            done: Box::new(done),
        });
    }

    pub fn commit_staged_wait(&self, stage: Stage) -> EngineResult<Range<u64>> {
        let (tx, rx) = std::sync::mpsc::channel();
        self.commit_staged(stage, move |r| drop(tx.send(r)));
        self.inner.pool.exec.recv(&rx).unwrap_or(Err(EngineError::Closed))
    }

    /// Reads the derived keyspace as published now.
    pub fn view<T>(&self, f: impl FnOnce(&View) -> T) -> T {
        let snap = self.inner.ks.snapshot();
        let view = View {
            ks: &self.inner.ks,
            layers: snap.layers(),
        };
        f(&view)
    }

    /// The record at `pos`; `None` when no record has it or it was released.
    pub fn read(&self, pos: u64) -> EngineResult<Option<Vec<u8>>> {
        self.inner.read(pos)
    }

    /// Up to `limit` records after `pos` in position order, released ones left out.
    pub fn after(&self, pos: u64, limit: usize) -> EngineResult<Positioned> {
        self.inner.after(pos, limit)
    }

    /// The last position durable and published.
    pub fn last(&self) -> u64 {
        self.inner.durable.lock().unwrap().last_pos
    }

    pub fn stats(&self) -> EngineStats {
        self.inner.stats()
    }

    /// Cleans every log file queued for cleaning and removes those runs cover; returns once none is left.
    pub fn clean(&self) -> EngineResult<()> {
        self.inner.clean_all()
    }

    /// Reads back and checks every block of every run and every record of every log file, in bounded steps
    /// on the pool, then hands `done` what it found. A scrub asked for while one runs joins it.
    pub fn scrub(&self, done: impl FnOnce(EngineResult<ScrubReport>) + Send + 'static) {
        self.inner.scrub(Box::new(done));
    }

    pub fn scrub_wait(&self) -> EngineResult<ScrubReport> {
        let (tx, rx) = std::sync::mpsc::channel();
        self.scrub(move |r| drop(tx.send(r)));
        self.inner.pool.exec.recv(&rx).unwrap_or(Err(EngineError::Closed))
    }

    /// Copies the store into `dest`, which then opens as a store; see `BackupReport` for what it copied.
    pub fn backup(&self, dest: &Path) -> EngineResult<BackupReport> {
        self.inner.backup(dest)
    }

    /// Seals the data key of the closed, encrypted store in `dir` with `new` in place of `old`; nothing else
    /// is rewritten.
    pub fn change_key(dir: &Path, old: &Unlock, new: &Unlock) -> EngineResult<()> {
        let _lock = DirLock::take(dir)?;
        Ok(crate::unlock::change(dir, old, new)?)
    }

    pub fn keyspace(&self) -> &Arc<Keyspace> {
        &self.inner.ks
    }

    /// Flushes what is buffered so runs cover the whole log, then stops.
    pub fn close(&self) {
        self.inner.shut(true);
    }

    /// Stops without flushing, as a crash would leave the files.
    pub fn abandon(&self) {
        self.inner.shut(false);
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.inner.shut(true);
    }
}

fn recover_tail(cfg: &LogConfig, seal: &Seal, dir: &Path, file: u64) -> EngineResult<()> {
    let path = dir.join(log::file_name(file));
    let handle = OpenOptions::new().read(true).write(true).open(&path)?;
    match log::recover_file(cfg, seal, &handle)? {
        Ok(Tail::Unmade) => {
            drop(handle);
            crate::faults::op(crate::faults::Op::Remove, &path)?;
            fs::remove_file(&path)?;
            sync_dir(dir)?;
        }
        Ok(Tail::Whole { end, .. }) => {
            if handle.metadata()?.len() > end {
                crate::faults::set_len(&path, end)?;
                handle.set_len(end)?;
                crate::faults::op(crate::faults::Op::Sync, &path)?;
                handle.sync_data()?;
            }
        }
        Err(d) => {
            return Err(EngineError::Corrupt {
                file: path.display().to_string(),
                why: format!(
                    "bytes {}..{}, after its first {} groups, hold no whole group ({}), but whole groups follow",
                    d.damaged_from, d.damaged_to, d.groups_before, d.why
                ),
            });
        }
    }
    Ok(())
}

impl Inner {
    fn submit(&self, job: Job) {
        if self.closed.load(Ordering::Acquire) {
            return (job.done)(Err(EngineError::Closed));
        }
        self.queue.lock().unwrap().push_back(job);
        self.write_act.kick();
    }

    fn view<'a>(&'a self, lay: &'a Layered, below: Below<'a>) -> View<'a> {
        let mut layers: Vec<Layer> = lay.layers().collect();
        layers.extend(below.group.layers());
        layers.extend(below.snap.layers());
        View {
            ks: &self.ks,
            layers,
        }
    }

    fn spill_if_full(&self, lay: &mut Layered) -> EngineResult<()> {
        lay.spill_if_full(&self.ks)
    }

    /// What the deriver makes of a record not moved, and the engine's own entries of it; `at` is where its first
    /// piece is. Returns how long the record is.
    fn derive_record(
        &self,
        lay: &mut Layered,
        below: Below,
        at: (u64, u64, Option<u64>),
        pos: u64,
        record: &mut Record,
        next_pos: u64,
    ) -> Result<u64, JobError> {
        let mut out = Out::spilling(self.ks.clone());
        let derived = {
            let view = self.view(lay, below);
            self.deriver.derive(pos, record, &view, &mut out)
        };
        let len = record.finish();
        if let Some(e) = out.failed.take() {
            return Err(JobError::Fail(e));
        }
        derived.map_err(JobError::Refused)?;
        let len = len?;
        self.place_record(lay, at, pos, len);
        self.take_out(lay, below, out, next_pos)?;
        Ok(len)
    }

    /// The engine's own entries of a record not moved, `len` bytes long: its block in the position index when it
    /// is the first there, and its bytes in its file's account.
    fn place_record(&self, lay: &mut Layered, at: (u64, u64, Option<u64>), pos: u64, len: u64) {
        let (file, _, first) = at;
        if let Some(block) = first {
            lay.put(keys::native(pos), Val::Put(keys::loc_bytes(location(file, block))));
        }
        lay.put(keys::account(file), Val::AddMap(vec![(keys::TOTAL, len as i64)]));
        lay.put(keys::last(), Val::Max(pos));
    }

    /// Takes in what deriving a record wrote.
    fn take_out(&self, lay: &mut Layered, below: Below, out: Out, next_pos: u64) -> Result<(), JobError> {
        lay.absorb(&self.ks, out.lay)?;
        for (rpos, len) in out.releases {
            self.release(lay, below, rpos, len, next_pos)?;
        }
        Ok(())
    }

    /// The log file a record is in now, by the position index.
    fn file_of(&self, view: &View, pos: u64) -> EngineResult<Option<u64>> {
        if let Some(loc) = view.sys_loc(&keys::moved(pos))? {
            return Ok(Some(split(loc).0));
        }
        let found = view.sys_scan(&keys::native(0), &keys::native(pos + 1), 1, true)?;
        Ok(match found.first() {
            Some((k, v)) => Some(split(keys::loc_of(v, k).ok_or_else(corrupt_index)?).0),
            None => None,
        })
    }

    fn release(
        &self,
        lay: &mut Layered,
        below: Below,
        pos: u64,
        len: u64,
        next_pos: u64,
    ) -> Result<(), JobError> {
        if pos == 0 || pos >= next_pos {
            return Err(JobError::Refused(format!("position {pos} was never given")));
        }
        let (file, account) = {
            let view = self.view(lay, below);
            let Some(file) = self.file_of(&view, pos)? else {
                return Err(JobError::Refused(format!("position {pos} has no record")));
            };
            if view.sys_get(&keys::released(file, pos))?.is_some() {
                return Err(JobError::Refused(format!("position {pos} was released already")));
            }
            let account = view
                .sys_get(&keys::account(file))?
                .and_then(|v| v.into_counts(&keys::account(file)))
                .unwrap_or_default();
            (file, account)
        };
        let slot = |s: u32| account.iter().find(|p| p.0 == s).map_or(0, |p| p.1);
        let (total, released) = (slot(keys::TOTAL), slot(keys::RELEASED_BYTES) + len);
        lay.put(keys::released(file, pos), Val::Put(Vec::new()));
        lay.put(keys::account(file), Val::AddMap(vec![(keys::RELEASED_BYTES, len as i64)]));
        if released * 2 >= total {
            lay.put(keys::queued(file), Val::Put(Vec::new()));
        }
        Ok(())
    }

    fn moved_here(&self, lay: &mut Layered, file: u64, at: u64, pos: u64, len: usize) {
        lay.put(keys::moved(pos), Val::Put(keys::loc_bytes(location(file, at))));
        self.moved_bytes(lay, file, len);
    }

    /// Counts bytes of a moved record in the account of the file it is moved to.
    fn moved_bytes(&self, lay: &mut Layered, file: u64, len: usize) {
        lay.put(keys::account(file), Val::AddMap(vec![(keys::TOTAL, len as i64)]));
    }

    /// What a cleaning mark derives: the cleaned file's releases, accounts and own blocks of the position index
    /// go, and it waits to be removed once runs cover the mark at `mark`.
    fn cleaned(
        &self,
        lay: &mut Layered,
        below: Below,
        file: u64,
        native: (u64, u64),
        mark: u64,
    ) -> Result<(), JobError> {
        let (from, to) = keys::released_in(file);
        self.delete_pages(lay, below, &from, &to, |view, k, dels| {
            let pos = keys::released_pos(k).ok_or_else(corrupt_index)?;
            if let Some(loc) = view.sys_loc(&keys::moved(pos))?
                && split(loc).0 == file
            {
                dels.push(keys::moved(pos));
            }
            Ok(())
        })?;
        let (lo, hi) = native;
        if lo <= hi {
            self.delete_pages(lay, below, &keys::native(lo), &keys::native(hi + 1), |_, _, _| Ok(()))?;
        }
        lay.put(keys::account(file), Val::Del);
        lay.put(keys::queued(file), Val::Del);
        lay.put(keys::gone(file), Val::Put(keys::loc_bytes(mark)));
        Ok(())
    }

    /// Deletes every key of `[from, to)` a page at a time, and what `also` adds for each.
    fn delete_pages(
        &self,
        lay: &mut Layered,
        below: Below,
        from: &[u8],
        to: &[u8],
        also: impl Fn(&View, &[u8], &mut Vec<Vec<u8>>) -> EngineResult<()>,
    ) -> Result<(), JobError> {
        const PAGE: usize = 1024;
        let mut at = from.to_vec();
        loop {
            let mut dels = Vec::new();
            let more = {
                let view = self.view(lay, below);
                let page = view.sys_scan(&at, to, PAGE, false)?;
                for (k, _) in &page {
                    also(&view, k, &mut dels)?;
                    dels.push(k.clone());
                }
                match page.last() {
                    Some((k, _)) if page.len() == PAGE => {
                        at = k.clone();
                        at.push(0);
                        true
                    }
                    _ => false,
                }
            };
            for k in dels {
                lay.put(k, Val::Del);
            }
            self.spill_if_full(lay)?;
            if !more {
                return Ok(());
            }
        }
    }

    fn write_step(&self) -> bool {
        if !self.pool.room_or_wait(&self.write_act) {
            return false;
        }
        let jobs: Vec<Job> = self.queue.lock().unwrap().drain(..).collect();
        if jobs.is_empty() {
            return false;
        }
        let mut w = self.writer.lock().unwrap();
        if let Some(why) = &w.failed {
            let why = why.clone();
            drop(w);
            for j in jobs {
                (j.done)(Err(EngineError::Failed(why.clone())));
            }
            return true;
        }
        let dones = match self.write_group(&mut w, jobs) {
            Ok(dones) => dones,
            Err((e, dones)) => {
                let why = e.to_string();
                eprintln!("st-core-engine: writing the log failed: {why}");
                w.failed = Some(why.clone());
                self.write_failed.store(true, Ordering::Release);
                dones
                    .into_iter()
                    .map(|(d, _)| (d, Err(EngineError::Failed(why.clone()))))
                    .collect()
            }
        };
        drop(w);
        for (d, r) in dones {
            d(r);
        }
        !self.queue.lock().unwrap().is_empty()
    }

    fn new_tail(&self, w: &mut Writer) -> EngineResult<TailFile> {
        let file = w.next_file;
        w.next_file += 1;
        let path = self.log_dir.join(log::file_name(file));
        let handle = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(&path)?;
        sync_dir(&self.log_dir)?;
        let (nonce, header) = self.seal.header(FileKind::Log)?;
        log::write_at(&path, &handle, &header, 0)?;
        crate::faults::op(crate::faults::Op::Sync, &path)?;
        handle.sync_data()?;
        Ok(TailFile {
            file,
            path,
            handle,
            nonce,
            offset: 0,
            last_first: None,
        })
    }

    #[allow(clippy::type_complexity)]
    fn write_group(
        &self,
        w: &mut Writer,
        jobs: Vec<Job>,
    ) -> Result<Vec<(Done, EngineResult<Range<u64>>)>, (EngineError, Vec<(Done, EngineResult<Range<u64>>)>)>
    {
        let mut dones: Vec<(Done, EngineResult<Range<u64>>)> = Vec::new();
        let mut jobs = jobs.into_iter();
        let fail = |e: EngineError, mut dones: Vec<(Done, _)>, rest: std::vec::IntoIter<Job>| {
            dones.extend(rest.map(|j| (j.done, Err(EngineError::Closed))));
            Err((e, dones))
        };
        if w.tail.as_ref().is_none_or(|t| t.offset >= self.cfg.log.file_target) {
            match self.new_tail(w) {
                Ok(t) => w.tail = Some(t),
                Err(e) => return fail(e, dones, jobs),
            }
        }
        let snap = self.ks.snapshot();
        let mut next_pos = w.next_pos;
        let tail = w.tail.as_mut().unwrap();
        let layout = Layout::new(&self.cfg.log, tail.file, tail.nonce, tail.offset, tail.last_first);
        let mut g = Writing {
            layout,
            tail,
            snap: &snap,
            group: Layered::default(),
        };
        let start = g.layout.offset();
        for job in jobs.by_ref() {
            let mark = g.layout.mark();
            let first = next_pos;
            let mut lay = Layered::default();
            let r = self.run_job(&mut g, &mut lay, job.work, &mut next_pos, start);
            match r {
                Ok(range) => {
                    if let Err(e) = g.group.absorb(&self.ks, lay) {
                        dones.push((job.done, Err(EngineError::Closed)));
                        return fail(e, dones, jobs);
                    }
                    dones.push((job.done, Ok(range)));
                }
                Err(JobError::Refused(why)) => {
                    g.layout.restore(mark);
                    next_pos = first;
                    dones.push((job.done, Err(EngineError::Refused(why))));
                }
                Err(JobError::Fail(e)) => {
                    dones.push((job.done, Err(EngineError::Closed)));
                    return fail(e, dones, jobs);
                }
            }
        }
        if g.layout.is_empty() {
            return Ok(dones);
        }
        let end = g.layout.close();
        let runs = g.layout.take();
        let bytes = end - start;
        let written = (|| -> EngineResult<()> {
            for (at, b) in runs {
                log::write_at(&g.tail.path, &g.tail.handle, &b, at)?;
            }
            crate::faults::op(crate::faults::Op::Sync, &g.tail.path)?;
            g.tail.handle.sync_data()?;
            Ok(())
        })();
        if let Err(e) = written {
            return Err((e, dones));
        }
        let end_loc = location(g.tail.file, end);
        g.tail.offset = end;
        g.tail.last_first = g.layout.last_first();
        *self.durable.lock().unwrap() = Durable {
            loc: end_loc,
            last_pos: next_pos - 1,
        };
        w.next_pos = next_pos;
        let group = std::mem::take(&mut g.group);
        drop(snap);
        if let Err(e) = self.publish(group, end_loc, bytes) {
            return Err((e, dones));
        }
        self.counters.groups.fetch_add(1, Ordering::Relaxed);
        self.counters.log_bytes.fetch_add(bytes, Ordering::Relaxed);
        Ok(dones)
    }

    fn publish(&self, group: Layered, end_loc: u64, bytes: u64) -> EngineResult<()> {
        if group.runs.is_empty() {
            self.ks.insert(
                group.mem.iter().map(|(k, v)| (k.to_vec(), v)),
                Some((end_loc, bytes)),
            );
        } else {
            let mut runs = group.runs;
            if !group.mem.is_empty() {
                runs.push(self.ks.spill(&group.mem)?);
            }
            self.ks.install(runs, end_loc)?;
        }
        Ok(())
    }

    /// Writes out what a group laid out once it holds enough, so a group of any size keeps little in memory.
    fn write_some(&self, g: &mut Writing) -> EngineResult<()> {
        if g.layout.pending_bytes() >= WRITE_CHUNK {
            for (at, b) in g.layout.take() {
                log::write_at(&g.tail.path, &g.tail.handle, &b, at)?;
            }
        }
        Ok(())
    }

    fn check_size(&self, g: &Writing, start: u64) -> Result<(), JobError> {
        let size = g.layout.offset() - start;
        if size > log::max_group(&self.cfg.log) {
            return Err(JobError::Refused(format!(
                "a group of {size} bytes is larger than a log file can hold"
            )));
        }
        Ok(())
    }

    fn run_job(
        &self,
        g: &mut Writing,
        lay: &mut Layered,
        work: Work,
        next_pos: &mut u64,
        start: u64,
    ) -> Result<Range<u64>, JobError> {
        let first = *next_pos;
        match work {
            Work::Commit(records) => {
                for record in records {
                    let pos = *next_pos;
                    *next_pos += 1;
                    let mut at = (g.layout.file, 0, None);
                    for (piece, r) in Piece::split(record.len()) {
                        let (o, block) = g.layout.piece(&self.seal, pos, false, piece, &record[r]);
                        if piece.first() {
                            at = (g.layout.file, o, block);
                        }
                        self.check_size(g, start)?;
                        self.write_some(g)?;
                    }
                    let below = Below {
                        group: &g.group,
                        snap: g.snap,
                    };
                    self.derive_record(lay, below, at, pos, &mut Record::bytes(&record), *next_pos)?;
                    self.counters.records.fetch_add(1, Ordering::Relaxed);
                    self.spill_if_full(lay)?;
                }
                Ok(first..*next_pos)
            }
            Work::Staged(stage) => {
                let Stage {
                    pin,
                    mut out,
                    base,
                    record,
                } = *stage;
                drop(pin);
                if let Some(e) = out.failed.take() {
                    return Err(JobError::Fail(e));
                }
                let mut record = record;
                if let Some(e) = record.failed.take() {
                    return Err(JobError::Fail(e.into()));
                }
                let below = Below {
                    group: &g.group,
                    snap: g.snap,
                };
                if last_derived(&self.view(lay, below))? != base {
                    return Err(JobError::Refused(format!(
                        "the stage is of the keyspace through position {base}, and more was derived since"
                    )));
                }
                let pos = *next_pos;
                *next_pos += 1;
                let mut at = (g.layout.file, 0, None);
                record.pieces(|piece, bytes| -> Result<(), JobError> {
                    let (o, block) = g.layout.piece(&self.seal, pos, false, piece, bytes);
                    if piece.first() {
                        at = (g.layout.file, o, block);
                    }
                    self.check_size(g, start)?;
                    Ok(self.write_some(g)?)
                })?;
                let below = Below {
                    group: &g.group,
                    snap: g.snap,
                };
                self.place_record(lay, at, pos, record.len());
                self.take_out(lay, below, out, *next_pos)?;
                self.counters.records.fetch_add(1, Ordering::Relaxed);
                self.spill_if_full(lay)?;
                Ok(first..*next_pos)
            }
            Work::Relocate {
                file,
                nonce,
                from,
                to,
                last,
            } => {
                self.relocate(g, lay, file, nonce, from, to, start)?;
                if let Some(native) = last {
                    let at = g.layout.cleaned(&self.seal, file, native.0, native.1);
                    let mark = location(g.layout.file, at);
                    let below = Below {
                        group: &g.group,
                        snap: g.snap,
                    };
                    self.cleaned(lay, below, file, native, mark)?;
                    self.counters.cleaned_files.fetch_add(1, Ordering::Relaxed);
                }
                Ok(first..first)
            }
            Work::Remove(file) => {
                g.layout.removed(&self.seal, file);
                lay.put(keys::gone(file), Val::Del);
                Ok(first..first)
            }
        }
    }

    /// Moves the records of `file` that start in `[from, to)` and are still current to the log's end, a piece at a
    /// time as it reads them.
    #[allow(clippy::too_many_arguments)]
    fn relocate(
        &self,
        g: &mut Writing,
        lay: &mut Layered,
        file: u64,
        nonce: Nonce,
        from: ScanState,
        to: u64,
        start: u64,
    ) -> Result<(), JobError> {
        let path = self.log_dir.join(log::file_name(file));
        let handle = File::open(&path)?;
        let len = handle.metadata()?.len();
        let corrupt = |why: String| {
            JobError::Fail(EngineError::Corrupt {
                file: path.display().to_string(),
                why,
            })
        };
        let mut scan = FileScan::new(&self.cfg.log, &self.seal, nonce, &handle, len, from);
        // The record being copied: its position, whether it is current, and where its copy starts.
        let mut copying: Option<(u64, bool, u64)> = None;
        loop {
            let at_end = scan.state().offset() >= to && copying.is_none();
            if at_end {
                return Ok(());
            }
            let (at, item) = match scan.step()? {
                Ok(Some((at, Found::Item(i)))) => (at, i),
                Ok(Some(_)) => continue,
                Ok(None) => return Ok(()),
                Err(e) => return Err(corrupt(format!("{e:?}"))),
            };
            let Item::Record {
                pos,
                moved,
                payload,
                piece,
            } = item
            else {
                continue;
            };
            if piece.first() {
                if copying.is_some() {
                    return Err(corrupt(format!("a record at {at} starts inside another")));
                }
                let current = {
                    let below = Below {
                        group: &g.group,
                        snap: g.snap,
                    };
                    let view = self.view(lay, below);
                    let here = view.sys_loc(&keys::moved(pos))?;
                    let current = if moved {
                        here == Some(location(file, at))
                    } else {
                        here.is_none()
                    };
                    current && view.sys_get(&keys::released(file, pos))?.is_none()
                };
                copying = Some((pos, current, 0));
            } else if copying.is_none_or(|(p, ..)| p != pos) {
                return Err(corrupt(format!("a piece at {at} of no record before it")));
            }
            let (p, current, loc) = copying.as_mut().unwrap();
            if *current {
                let (o, _) = g.layout.piece(&self.seal, *p, true, piece, &payload);
                if piece.first() {
                    *loc = location(g.layout.file, o);
                }
                self.check_size(g, start)?;
                self.write_some(g)?;
                self.counters.moved_bytes.fetch_add(payload.len() as u64, Ordering::Relaxed);
                self.moved_bytes(lay, g.layout.file, payload.len());
            }
            if piece.last() {
                let (p, current, loc) = copying.take().unwrap();
                if current {
                    lay.put(keys::moved(p), Val::Put(keys::loc_bytes(loc)));
                    self.counters.moved.fetch_add(1, Ordering::Relaxed);
                    self.spill_if_full(lay)?;
                }
            }
        }
    }

    /// Derives every whole group of the log past what the runs cover, as its commit did.
    fn replay(&self) -> EngineResult<()> {
        let covered = self.ks.covered();
        let (from_file, from_offset) = split(covered);
        let mut next_pos = {
            let snap = self.ks.snapshot();
            let view = View {
                ks: &self.ks,
                layers: snap.layers(),
            };
            last_derived(&view)? + 1
        };
        let mut durable = Durable {
            loc: covered,
            last_pos: next_pos - 1,
        };
        let last = last_log_file(&self.log_dir)?;
        for file in from_file..=last.unwrap_or(0) {
            let path = self.log_dir.join(log::file_name(file));
            let handle = match File::open(&path) {
                Ok(h) => h,
                Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e.into()),
            };
            let len = handle.metadata()?.len();
            let nonce = log::read_nonce(&self.seal, &handle).map_err(|why| EngineError::Corrupt {
                file: path.display().to_string(),
                why,
            })?;
            let at = if file == from_file { from_offset } else { 0 };
            let mut last_first = if at > 0 {
                self.first_before(&handle, len, nonce, at)?
            } else {
                None
            };
            let mut scan = FileScan::new(&self.cfg.log, &self.seal, nonce, &handle, len, ScanState::at(&nonce, at));
            let mut lay = Layered::default();
            let mut group_bytes = 0u64;
            let group_start = scan.state().offset();
            let mut start = group_start;
            let corrupt = |why: String| EngineError::Corrupt {
                file: path.display().to_string(),
                why,
            };
            loop {
                let step = scan.step()?;
                let (at, found) = match step {
                    Ok(Some(f)) => f,
                    Ok(None) => break,
                    Err(ScanError::Cut) => return Err(corrupt("a group cut short before the log's end".into())),
                    Err(ScanError::Damaged(why)) => return Err(corrupt(why)),
                };
                let empty = Layered::default();
                let snap = self.ks.snapshot();
                let r = match found {
                    Found::Gap => Ok(()),
                    Found::Trailer(false) => return Err(corrupt(format!("a trailer at {at} doesn't check out"))),
                    Found::Trailer(true) => {
                        drop(snap);
                        let end = scan.state().offset();
                        group_bytes += end - start;
                        let group = std::mem::take(&mut lay);
                        let end_loc = location(file, end);
                        self.publish(group, end_loc, end - start)?;
                        start = end;
                        durable = Durable {
                            loc: end_loc,
                            last_pos: next_pos - 1,
                        };
                        continue;
                    }
                    Found::Item(Item::Record {
                        pos,
                        moved,
                        payload,
                        piece,
                    }) if piece.first() => {
                        let mut done = piece.last();
                        let mut next = || -> io::Result<Option<Vec<u8>>> {
                            while !done {
                                match scan.step()? {
                                    Ok(Some((_, Found::Gap))) => {}
                                    Ok(Some((
                                        _,
                                        Found::Item(Item::Record {
                                            pos: p,
                                            moved: m,
                                            payload,
                                            piece,
                                        }),
                                    ))) if p == pos && m == moved && !piece.first() => {
                                        done = piece.last();
                                        return Ok(Some(payload));
                                    }
                                    _ => {
                                        return Err(io::Error::new(
                                            io::ErrorKind::InvalidData,
                                            format!("the pieces of the record at position {pos} end before its last"),
                                        ));
                                    }
                                }
                            }
                            Ok(None)
                        };
                        let mut record = Record::pieces(payload, &mut next);
                        if moved {
                            match record.finish() {
                                Ok(len) => {
                                    self.moved_here(&mut lay, file, at, pos, len as usize);
                                    Ok(())
                                }
                                Err(e) => return Err(corrupt(e.to_string())),
                            }
                        } else {
                            let block = log::block_start(self.cfg.log.block_size, at);
                            let first = (last_first != Some(block)).then_some(block);
                            last_first = Some(block);
                            next_pos = next_pos.max(pos + 1);
                            self.counters.replayed.fetch_add(1, Ordering::Relaxed);
                            let below = Below {
                                group: &empty,
                                snap: &snap,
                            };
                            self.derive_record(&mut lay, below, (file, at, first), pos, &mut record, next_pos)
                                .map(|_| ())
                        }
                    }
                    Found::Item(Item::Record { pos, .. }) => {
                        return Err(corrupt(format!("a piece at {at} of the record at position {pos}, before its first")));
                    }
                    Found::Item(Item::Cleaned { file: f, lo, hi }) => {
                        let below = Below {
                            group: &empty,
                            snap: &snap,
                        };
                        self.cleaned(&mut lay, below, f, (lo, hi), location(file, at))
                    }
                    Found::Item(Item::Removed { file: f }) => {
                        lay.put(keys::gone(f), Val::Del);
                        Ok(())
                    }
                };
                drop(snap);
                match r {
                    Ok(()) => {}
                    Err(JobError::Refused(why)) => {
                        return Err(corrupt(format!(
                            "the deriver refuses a record it took at commit, at offset {at}: {why}"
                        )));
                    }
                    Err(JobError::Fail(e)) => return Err(e),
                }
                self.spill_if_full(&mut lay)?;
            }
            if !lay.is_empty() {
                return Err(corrupt("a group without its trailer before the log's end".into()));
            }
            let _ = group_bytes;
        }
        let mut w = self.writer.lock().unwrap();
        w.next_pos = next_pos;
        *self.durable.lock().unwrap() = durable;
        Ok(())
    }

    /// The last block before `at` of a file where a record not moved starts, when it is `at`'s own block.
    fn first_before(&self, handle: &File, len: u64, nonce: Nonce, at: u64) -> EngineResult<Option<u64>> {
        let block = log::block_start(self.cfg.log.block_size, at);
        let mut scan =
            FileScan::new(&self.cfg.log, &self.seal, nonce, handle, len, ScanState::at(&nonce, block)).by_block();
        while scan.state().offset() < at {
            match scan.step()? {
                Ok(Some((o, Found::Item(Item::Record { moved: false, piece, .. })))) if o < at && piece.first() => {
                    return Ok(Some(block));
                }
                Ok(Some(_)) => {}
                _ => break,
            }
        }
        Ok(None)
    }

    fn reader(&self, file: u64) -> EngineResult<Option<Reader>> {
        let mut readers = self.readers.lock().unwrap();
        if let Some(i) = readers.iter().position(|(f, _)| *f == file) {
            let r = readers.remove(i).unwrap();
            readers.push_back(r.clone());
            return Ok(Some(r.1));
        }
        let path = self.log_dir.join(log::file_name(file));
        let handle = match File::open(&path) {
            Ok(h) => h,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        let nonce = log::read_nonce(&self.seal, &handle).map_err(|why| EngineError::Corrupt {
            file: path.display().to_string(),
            why,
        })?;
        let r = Arc::new((handle, nonce));
        if readers.len() == READERS {
            readers.pop_front();
        }
        readers.push_back((file, r.clone()));
        Ok(Some(r))
    }

    fn forget_reader(&self, file: u64) {
        self.readers.lock().unwrap().retain(|(f, _)| *f != file);
    }

    /// The items starting in the block at `block` of `file`, each checked, a record whole with the pieces after its
    /// first read on past the block; `None` when the file is gone.
    fn block_records(&self, file: u64, block: u64) -> EngineResult<Option<Vec<(u64, Item)>>> {
        let Some(r) = self.reader(file)? else {
            return Ok(None);
        };
        let (handle, nonce) = &*r;
        let len = handle.metadata()?.len();
        let mut scan =
            FileScan::new(&self.cfg.log, &self.seal, *nonce, handle, len, ScanState::at(nonce, block)).by_block();
        let corrupt = |why: String| EngineError::Corrupt {
            file: self.log_dir.join(log::file_name(file)).display().to_string(),
            why,
        };
        let mut out = Vec::new();
        let end = block + self.cfg.log.block_size;
        let mut whole: Option<(u64, Item)> = None;
        while whole.is_some() || scan.state().offset() < end {
            let (at, item) = match scan.step()? {
                Ok(Some((at, Found::Item(i)))) => (at, i),
                Ok(Some(_)) => continue,
                Ok(None) if whole.is_none() => break,
                Ok(None) => return Err(corrupt("a record's pieces end before its last".into())),
                Err(e) => return Err(corrupt(format!("{e:?}"))),
            };
            if let Some((_, Item::Record { pos, moved, payload, .. })) = &mut whole {
                let Item::Record {
                    pos: p,
                    moved: m,
                    payload: more,
                    piece,
                } = item
                else {
                    return Err(corrupt(format!("an item at {at} inside a record's pieces")));
                };
                if p != *pos || m != *moved || piece.first() {
                    return Err(corrupt(format!("an item at {at} inside a record's pieces")));
                }
                payload.extend_from_slice(&more);
                if piece.last() {
                    out.extend(whole.take());
                }
                continue;
            }
            match item {
                Item::Record { piece, .. } if !piece.first() => {}
                Item::Record {
                    pos,
                    moved,
                    payload,
                    piece,
                } if !piece.last() => {
                    whole = Some((
                        at,
                        Item::Record {
                            pos,
                            moved,
                            payload,
                            piece: Piece::Whole,
                        },
                    ));
                }
                i => out.push((at, i)),
            }
        }
        Ok(Some(out))
    }

    fn read(&self, pos: u64) -> EngineResult<Option<Vec<u8>>> {
        loop {
            match self.try_read(pos)? {
                Some(r) => return Ok(r),
                None => continue,
            }
        }
    }

    /// The record at `pos`, or `None` when a file the index named was removed while reading, which a fresh
    /// read finds moved.
    fn try_read(&self, pos: u64) -> EngineResult<Option<Option<Vec<u8>>>> {
        let snap = self.ks.snapshot();
        let view = View {
            ks: &self.ks,
            layers: snap.layers(),
        };
        let (file, block, moved) = match view.sys_loc(&keys::moved(pos))? {
            Some(loc) => {
                let (f, o) = split(loc);
                (f, log::block_start(self.cfg.log.block_size, o), true)
            }
            None => {
                let found = view.sys_scan(&keys::native(0), &keys::native(pos + 1), 1, true)?;
                let Some((k, v)) = found.first() else {
                    return Ok(Some(None));
                };
                let (f, o) = split(keys::loc_of(v, k).ok_or_else(corrupt_index)?);
                (f, o, false)
            }
        };
        if view.sys_get(&keys::released(file, pos))?.is_some() {
            return Ok(Some(None));
        }
        let Some(items) = self.block_records(file, block)? else {
            return Ok(None);
        };
        Ok(Some(items.into_iter().find_map(|(_, i)| match i {
            Item::Record {
                pos: p,
                moved: m,
                payload,
                ..
            } if p == pos && m == moved => Some(payload),
            _ => None,
        })))
    }

    fn after(&self, pos: u64, limit: usize) -> EngineResult<Positioned> {
        loop {
            if let Some(r) = self.try_after(pos, limit)? {
                return Ok(r);
            }
        }
    }

    /// Merges the records the position index names in blocks, in position order, with those it names as
    /// moved; a record named both ways was moved, and its block holds an old copy.
    fn try_after(&self, pos: u64, limit: usize) -> EngineResult<Option<Positioned>> {
        let snap = self.ks.snapshot();
        let view = View {
            ks: &self.ks,
            layers: snap.layers(),
        };
        let from = pos.saturating_add(1);
        let mut native_from = match view
            .sys_scan(&keys::native(0), &keys::native(from.saturating_add(1)), 1, true)?
            .first()
        {
            Some((k, _)) => k.clone(),
            None => keys::native(from),
        };
        let mut moved_from = keys::moved(from);
        let page = limit.clamp(1, 256);
        let mut natives: VecDeque<(u64, u64, Vec<u8>)> = VecDeque::new();
        let mut moves: VecDeque<(u64, u64)> = VecDeque::new();
        let (mut natives_done, mut moves_done) = (false, false);
        let mut out = Vec::new();
        while out.len() < limit {
            while natives.is_empty() && !natives_done {
                let Some((k, v)) = view
                    .sys_scan(&native_from, &keys::native(u64::MAX), 1, false)?
                    .pop()
                else {
                    natives_done = true;
                    break;
                };
                let first = keys::native_pos(&k).ok_or_else(corrupt_index)?;
                let (file, block) = split(keys::loc_of(&v, &k).ok_or_else(corrupt_index)?);
                let Some(items) = self.block_records(file, block)? else {
                    return Ok(None);
                };
                for (_, i) in items {
                    if let Item::Record {
                        pos: p,
                        moved: false,
                        payload,
                        ..
                    } = i
                        && p >= from.max(first)
                    {
                        natives.push_back((p, file, payload));
                    }
                }
                native_from = keys::native(first + 1);
            }
            if moves.is_empty() && !moves_done {
                let found = view.sys_scan(&moved_from, &keys::moved(u64::MAX), page, false)?;
                moves_done = found.len() < page;
                for (k, v) in found {
                    let p = keys::moved_pos(&k).ok_or_else(corrupt_index)?;
                    moves.push_back((p, keys::loc_of(&v, &k).ok_or_else(corrupt_index)?));
                    moved_from = keys::moved(p + 1);
                }
            }
            let take_moved = match (natives.front().map(|n| n.0), moves.front().map(|m| m.0)) {
                (None, None) => break,
                (Some(_), None) => false,
                (None, Some(_)) => true,
                (Some(n), Some(m)) => {
                    if n == m {
                        natives.pop_front();
                    }
                    m <= n
                }
            };
            let (p, file, payload) = if take_moved {
                let (p, loc) = moves.pop_front().unwrap();
                let (file, offset) = split(loc);
                let block = log::block_start(self.cfg.log.block_size, offset);
                let Some(items) = self.block_records(file, block)? else {
                    return Ok(None);
                };
                let payload = items
                    .into_iter()
                    .find_map(|(at, i)| match i {
                        Item::Record { pos: q, payload, .. } if q == p && at == offset => Some(payload),
                        _ => None,
                    })
                    .ok_or_else(corrupt_index)?;
                (p, file, payload)
            } else {
                natives.pop_front().unwrap()
            };
            if view.sys_get(&keys::released(file, p))?.is_none() {
                out.push((p, payload));
            }
        }
        Ok(Some(out))
    }

    fn stats(&self) -> EngineStats {
        let c = &self.counters;
        let (mut log_files_n, mut log_file_bytes) = (0, 0);
        let _ = each_log_file(&self.log_dir, |_, len| {
            log_files_n += 1;
            log_file_bytes += len;
        });
        EngineStats {
            groups: c.groups.load(Ordering::Relaxed),
            log_bytes: c.log_bytes.load(Ordering::Relaxed),
            records: c.records.load(Ordering::Relaxed),
            replayed: c.replayed.load(Ordering::Relaxed),
            moved: c.moved.load(Ordering::Relaxed),
            moved_bytes: c.moved_bytes.load(Ordering::Relaxed),
            cleaned_files: c.cleaned_files.load(Ordering::Relaxed),
            removed_files: c.removed_files.load(Ordering::Relaxed),
            log_files: log_files_n,
            log_file_bytes,
            ks: self.ks.stats(),
        }
    }

    fn shut(&self, flush: bool) {
        if self.closed.swap(true, Ordering::AcqRel) {
            return;
        }
        self.write_act.wait_idle();
        let queued: Vec<Job> = self.queue.lock().unwrap().drain(..).collect();
        for j in queued {
            (j.done)(Err(EngineError::Closed));
        }
        self.clean.lock().unwrap().stop = true;
        self.clean_cv.notify_all();
        self.clean_act.wait_idle();
        self.scrub_act.kick();
        self.scrub_act.wait_idle();
        if flush && self.writer.lock().unwrap().failed.is_none() {
            let end = self.durable.lock().unwrap().loc;
            self.ks.freeze_at(end);
            let _ = self.ks.wait_flushed();
        }
        self.ks.stop();
        self.lock.lock().unwrap().take();
    }
}

fn corrupt_index() -> EngineError {
    EngineError::Corrupt {
        file: "derived keyspace".into(),
        why: "the position index doesn't decode".into(),
    }
}


#[cfg(test)]
pub(crate) mod tests;
#[cfg(test)]
mod model_tests;
#[cfg(test)]
mod fault_tests;
