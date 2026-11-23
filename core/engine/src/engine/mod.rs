//! The engine: the record log and the derived keyspace under one commit path.
//!
//! A commit's records get consecutive positions and are laid out in the log; a deriver the caller hands in turns
//! a commit into entries of the keyspace, reading what came before it, or the committer hands in what its records
//! derive on a [`Stage`]. The commits waiting when a write starts go out as one group, synced once; the group's
//! entries are published after it is durable. Replay after a crash derives the log past what the runs cover with
//! the same code. Every entry is a function of the log, so a store opened twice from one log reads the same.

mod clean;
mod keys;
mod pos;
mod record;
mod scrub;
mod view;

use std::collections::VecDeque;
use std::fs::{self, File, OpenOptions};
use std::io;
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, RwLock, Weak};

pub use record::Records;
pub use scrub::{BackupReport, ScrubReport};
pub use view::{Out, RankedScan, View};

use crate::keyspace::exec::Activity;
use crate::keyspace::mem::Mem;
use crate::keyspace::pool::Pool;
use crate::keyspace::read::Layer;
use crate::keyspace::run::Run;
use crate::keyspace::val::Val;
use crate::keyspace::cache::Cache;
use crate::keyspace::{Hooks, KsConfig, KsError, Keyspace, Snapshot};
use crate::lock::{DirLock, LockError};
use crate::log::{self, FileScan, Found, Head, Item, Layout, LogConfig, RecordWriter, ScanError, ScanState, Tail, location, split};
use crate::varint::get_uvarint;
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

/// Where a record is in the log's order: the first position it holds (the next one given, for a record of none),
/// and which of the records starting there it is. Records of no position share the position of what follows them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct RecordAt {
    pub pos: u64,
    pub nth: u32,
}

/// Turns each commit into entries of the derived keyspace. The engine calls it for each record of an
/// [`Engine::commit`], as a commit of its own, at commit, and for every commit a replay reads (a staged one too),
/// with what the keyspace held before that commit each time, so it must derive from its arguments alone. `at` is
/// where the commit's record is; `records` hands out its parts in turn. A replay reads each part as the deriver
/// reads it, so a commit of any size derives in bounded memory. `view` reads the commit's own parts by position
/// too.
pub trait Deriver: Send + Sync + 'static {
    fn derive(&self, at: RecordAt, records: &mut Records, view: &View, out: &mut Out) -> Result<(), String>;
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
                // A filter of 10 bits a key passes about 1% of other keys, so about one read in a hundred of a key a
                // run lacks reads a block of it.
                bits_per_key: 10,
                max_frozen: 2,
                prefix: None,
            },
            clean_bytes: 1 << 20,
        }
    }
}

/// The prefixes of the keyspace's keys for [`KsConfig::prefix`], given those of the user's keys: `len` is the
/// length of a user key's prefix, as `Prefix::len` is. The engine's own keys have none.
pub const fn user_prefix(len: fn(&[u8]) -> usize) -> crate::keyspace::Prefix {
    crate::keyspace::Prefix { len }
}

/// Bytes a group lays out before they go to its file, unsynced.
const WRITE_CHUNK: usize = 1 << 20;

type Done = Box<dyn FnOnce(EngineResult<Range<u64>>) + Send>;
type Whole = Box<dyn Iterator<Item = Vec<u8>> + Send>;

enum Work {
    Commit(Whole),
    Staged(Box<Stage>),
    /// The records of `file` from `from` to `to` to move to the log's end, those still current, read as they are
    /// moved; `last` when these are its last.
    Relocate {
        file: u64,
        nonce: Nonce,
        from: ScanState,
        to: u64,
        last: bool,
    },
    Remove(u64),
}

struct Job {
    work: Work,
    done: Done,
}

/// Entries one writer holds unpublished: a buffer, charged to the pool's budget, and the runs it spilled, oldest
/// first, each with how many spills it holds.
#[derive(Default)]
struct Layered {
    mem: Mem,
    runs: Vec<(Arc<Run>, u64)>,
    charged: usize,
    pool: Option<Arc<Pool>>,
}

impl Drop for Layered {
    fn drop(&mut self) {
        self.uncharge();
    }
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
        std::iter::once(Layer::Own(&self.mem)).chain(self.runs.iter().rev().map(|(r, _)| Layer::Run(r)))
    }

    fn uncharge(&mut self) {
        if let Some(p) = &self.pool {
            p.charge(-(self.charged as i64));
        }
        self.charged = 0;
    }

    /// Charges its buffer to the pool, and spills it to a run when the pool has no room left.
    fn spill_if_full(&mut self, ks: &Keyspace) -> EngineResult<()> {
        let pool = self.pool.get_or_insert_with(|| ks.pool().clone());
        let bytes = self.mem.bytes();
        pool.charge(bytes as i64 - self.charged as i64);
        self.charged = bytes;
        if bytes > 0 && !pool.has_room() {
            self.spill(ks)?;
        }
        Ok(())
    }

    fn spill(&mut self, ks: &Keyspace) -> EngineResult<()> {
        self.runs.push((ks.spill(&self.mem)?, 1));
        self.mem = Mem::default();
        self.uncharge();
        merge_spilled(ks, &mut self.runs)
    }

    /// Takes `lay` in, above what it holds.
    fn absorb(&mut self, ks: &Keyspace, mut lay: Layered) -> EngineResult<()> {
        if self.is_empty() {
            self.uncharge();
            std::mem::swap(&mut self.mem, &mut lay.mem);
            std::mem::swap(&mut self.runs, &mut lay.runs);
            drop(lay);
            return self.spill_if_full(ks);
        }
        if lay.runs.is_empty() {
            for (k, v) in lay.mem.iter() {
                self.mem.fold_in(k, v);
            }
        } else {
            if !self.mem.is_empty() {
                self.runs.push((ks.spill(&self.mem)?, 1));
            }
            self.uncharge();
            self.runs.append(&mut lay.runs);
            self.mem = std::mem::take(&mut lay.mem);
            merge_spilled(ks, &mut self.runs)?;
        }
        drop(lay);
        self.spill_if_full(ks)
    }
}

/// Keeps a writer's spilled runs few, by the tiers the keyspace gives its upper runs, counted in spills: whenever
/// the newest `fan_in` of them are of one tier, they become one run of a higher one, so a writer holds fewer than
/// `fan_in` runs of each tier.
fn merge_spilled(ks: &Keyspace, runs: &mut Vec<(Arc<Run>, u64)>) -> EngineResult<()> {
    let fan_in = ks.config().fan_in.max(2);
    while runs.len() >= fan_in {
        let newest = &runs[runs.len() - fan_in..];
        let tier = crate::keyspace::tier(newest[0].1, fan_in);
        if !newest.iter().all(|r| crate::keyspace::tier(r.1, fan_in) == tier) {
            break;
        }
        let inputs: Vec<Arc<Run>> = newest.iter().map(|r| r.0.clone()).collect();
        let spills = newest.iter().map(|r| r.1).sum();
        let merged = ks.merge_spilled(&inputs)?;
        runs.truncate(runs.len() - fan_in);
        runs.push((merged, spills));
    }
    Ok(())
}

/// Where the next record goes after those `view` holds what they derived.
fn next_record(view: &View) -> EngineResult<RecordAt> {
    match view.sys_get(&keys::next())?.and_then(|v| v.resolved(&keys::next())) {
        None => Ok(RecordAt { pos: 1, nth: 0 }),
        Some(b) => {
            let (pos, nth) = keys::next_of(&b).ok_or_else(corrupt_index)?;
            Ok(RecordAt { pos, nth })
        }
    }
}

/// Where the record after one at `at` holding `count` positions goes.
fn after_record(at: RecordAt, count: u64) -> RecordAt {
    match count {
        0 => RecordAt {
            pos: at.pos,
            nth: at.nth + 1,
        },
        n => RecordAt { pos: at.pos + n, nth: 0 },
    }
}

/// What one commit derives, made by its committer: a record of parts, a part per position it takes from
/// [`Stage::next`] (or one part and no position), written as they are made, and entries over the keyspace as
/// published when the stage was made. The engine takes the entries as what the record derives, without deriving
/// it, and refuses the commit when a record was committed since the stage was made; a replay derives the record as
/// its commit, so the deriver must make from it what the stage held. Neither the parts nor the entries need fit in
/// memory: past a group's worth, the parts are written to a log file of the stage's own, which the commit makes the
/// log's next.
pub struct Stage {
    inner: Arc<Inner>,
    pin: crate::keyspace::Pinned,
    out: Out,
    recs: record::StageRecords,
}

impl Stage {
    fn log(&self) -> view::Log<'_> {
        view::Log {
            stage: Some(&self.recs),
            ..view::Log::of(&self.inner)
        }
    }

    /// Reads the keyspace as it was published when the stage was made, under what the stage holds; its parts
    /// read by position.
    pub fn view<T>(&self, f: impl FnOnce(&View) -> T) -> T {
        let mut layers: Vec<Layer> = self.out.lay.layers().collect();
        layers.extend(self.pin.layers());
        f(&View {
            ks: self.pin.keyspace(),
            layers,
            log: Some(self.log()),
        })
    }

    /// The cache the stage reads runs through, which holds the engine user's values too.
    pub fn cache(&self) -> &Cache {
        self.pin.keyspace().cache()
    }

    /// Reads the keyspace as it was published when the stage was made, without what the stage holds.
    pub fn before<T>(&self, f: impl FnOnce(&View) -> T) -> T {
        f(&View {
            ks: self.pin.keyspace(),
            layers: self.pin.layers(),
            log: Some(view::Log::of(&self.inner)),
        })
    }

    /// Calls `f` with the bytes `key` holds on the stage, in place: what the stage wrote, or else what the
    /// keyspace held when the stage was made. `f` must not read the keyspace.
    pub fn get_in<T>(&self, key: &[u8], f: impl FnOnce(Option<&[u8]>) -> T) -> EngineResult<T> {
        view::get_in(self.pin.keyspace(), self.out.lay.layers().chain(self.pin.layer_iter()), key, f)
    }

    /// Calls `f` with each entry of `[start, end)` on the stage in key order (from the end when `rev`), in place,
    /// until it returns false. `f` must not read the keyspace.
    pub fn visit(&self, start: &[u8], end: &[u8], rev: bool, f: impl FnMut(&[u8], &[u8]) -> bool) -> EngineResult<()> {
        view::visit_in(self.pin.keyspace(), self.out.lay.layers().chain(self.pin.layer_iter()), start, end, rev, f)
    }

    /// Calls `f` with the bytes `key` held when the stage was made, in place.
    pub fn get_before<T>(&self, key: &[u8], f: impl FnOnce(Option<&[u8]>) -> T) -> EngineResult<T> {
        view::get_in(self.pin.keyspace(), self.pin.layer_iter(), key, f)
    }

    pub fn out(&mut self) -> &mut Out {
        &mut self.out
    }

    /// Appends `bytes` to the current part.
    pub fn record(&mut self, bytes: &[u8]) {
        self.recs.write(&self.inner.seal, bytes);
    }

    /// How long the current part is so far.
    pub fn record_len(&self) -> u64 {
        self.recs.cur_len()
    }

    /// Gives the current part a position, the first part's own the first time, and else ends it and begins the
    /// next part at the next position; returns the position. A part's position is taken before it holds more than a
    /// stage keeps in memory.
    pub fn take_position(&mut self) -> u64 {
        self.recs.take_position(&self.inner.seal)
    }

    /// The current part's position, once it has one.
    pub fn position(&self) -> Option<u64> {
        self.recs.position()
    }

    /// The part at `pos`, before the current one: one the stage ended, or one in the log as the stage's view
    /// reads it; `None` when it was released or never written.
    pub fn read_record(&self, pos: u64) -> EngineResult<Option<Vec<u8>>> {
        if self.position().is_some_and(|p| pos >= p) || self.recs.count == 0 && pos >= self.recs.at.pos {
            return Ok(None);
        }
        self.view(|v| v.record(pos))
    }

    /// The position the stage's first part gets.
    pub fn next(&self) -> u64 {
        self.recs.at.pos
    }

    /// Where the stage's record goes.
    pub fn at(&self) -> RecordAt {
        self.recs.at
    }
}

struct TailFile {
    file: u64,
    path: PathBuf,
    reader: Reader,
    offset: u64,
}

impl TailFile {
    fn handle(&self) -> &File {
        &self.reader.0
    }

    fn nonce(&self) -> Nonce {
        self.reader.1
    }
}

struct Writer {
    tail: Option<TailFile>,
    next_file: u64,
    next: RecordAt,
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

/// An open log file and its nonce.
type Reader = Arc<(File, Nonce)>;

/// Records with their positions.
pub type Positioned = Vec<(u64, Vec<u8>)>;

static NEXT_UID: AtomicU64 = AtomicU64::new(0);

/// The file number a stage's records are at in its index until the stage commits and its file gets one: one no
/// log file has, since a location's file is below `1 << (64 - FILE_SHIFT)`.
pub(super) const STAGE_FILE: u64 = (1 << (64 - log::FILE_SHIFT)) - 1;

/// What a writer reads below its own entries: its group's, and what is published.
#[derive(Clone, Copy)]
struct Below<'a> {
    group: &'a Layered,
    snap: &'a Snapshot<'a>,
}

pub struct Inner {
    /// Names this engine's log blocks in a cache other engines may share.
    uid: u64,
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
    /// The writer's tail file, which reads share: the one file every recent record is in. Any other file a read
    /// opens for as long as it reads it.
    tail_reader: Mutex<Option<(u64, Reader)>>,
    /// The file the writer appends to, `u64::MAX` for none, for cleaning, which must not wait on the writer.
    tail_file: AtomicU64,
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

/// Where a write of one group to the writer's tail is, between its jobs.
struct Writing<'a> {
    layout: Layout,
    snap: Snapshot<'a>,
    group: Layered,
    /// Where the group starts in the tail.
    start: u64,
    taken: Taken,
}

/// What the commits of a group ask of it once it is published.
#[derive(Default, Clone, Copy)]
struct Taken {
    /// End the tail after the group: a record in it was purged.
    roll: bool,
    /// Merge the runs older than this location into the bottom one.
    forget: Option<u64>,
}

impl Taken {
    fn and(self, o: Taken) -> Taken {
        Taken {
            roll: self.roll || o.roll,
            forget: self.forget.max(o.forget),
        }
    }
}

/// Bytes charged to the pool while what they hold lives.
struct Charge(Arc<Pool>, i64);

impl Drop for Charge {
    fn drop(&mut self) {
        self.0.charge(-self.1);
    }
}

/// The entries of one page of a range, and whether more follow.
type Page = (Vec<(Vec<u8>, Vec<u8>)>, bool, Charge);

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
            if name.to_str().is_some_and(record::is_stage_file) {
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
                uid: NEXT_UID.fetch_add(1, Ordering::Relaxed),
                log_dir: log_dir.clone(),
                cfg,
                seal: seal.clone(),
                pool: pool.clone(),
                ks: ks.clone(),
                deriver,
                writer: Mutex::new(Writer {
                    tail: None,
                    next_file: last.map_or(0, |f| f + 1),
                    next: RecordAt { pos: 1, nth: 0 },
                    failed: None,
                }),
                queue: Mutex::new(VecDeque::new()),
                closed: AtomicBool::new(false),
                write_failed: AtomicBool::new(false),
                write_act: activity(Inner::write_step),
                clean_act: activity(Inner::clean_step),
                durable: Mutex::new(Durable::default()),
                tail_reader: Mutex::new(None),
                tail_file: AtomicU64::new(u64::MAX),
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
        let forgotten = {
            let snap = ks.snapshot();
            let view = View {
                ks: &ks,
                layers: snap.layers(),
                log: None,
            };
            view.sys_num(&keys::forget())?
        };
        if let Some(loc) = forgotten {
            ks.require_bottom(loc);
        }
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

    /// A stage over the keyspace as published now, for a commit of records whose entries its committer derives
    /// itself.
    pub fn stage(&self) -> Stage {
        let pin = self.inner.ks.pin();
        let at = {
            let view = View {
                ks: &self.inner.ks,
                layers: pin.layers(),
                log: None,
            };
            next_record(&view)
        };
        let at = at.unwrap_or(RecordAt {
            pos: u64::MAX,
            nth: u32::MAX,
        });
        Stage {
            inner: self.inner.clone(),
            pin,
            out: Out::spilling(self.inner.ks.clone()),
            recs: record::StageRecords::new(self.inner.log_dir.clone(), self.inner.cfg.log, self.inner.ks.clone(), at),
        }
    }

    /// Appends the records `stage` holds as one commit, with the entries it holds as what they derive; see
    /// [`Stage`].
    pub fn commit_staged(&self, mut stage: Stage, done: impl FnOnce(EngineResult<Range<u64>>) + Send + 'static) {
        let Stage { inner, recs, .. } = &mut stage;
        recs.end(&inner.seal);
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
            log: Some(view::Log::of(&self.inner)),
        };
        f(&view)
    }

    /// The part at `pos`; `None` when no record has it or it was released.
    pub fn read(&self, pos: u64) -> EngineResult<Option<Vec<u8>>> {
        self.view(|v| v.record(pos))
    }

    /// The record of no position at `at`, while something holds it.
    pub fn read_held(&self, at: RecordAt) -> EngineResult<Option<Vec<u8>>> {
        self.view(|v| v.held(at))
    }

    /// Up to `limit` records after `pos` in position order, released ones left out.
    pub fn after(&self, pos: u64, limit: usize) -> EngineResult<Positioned> {
        let mut out = Vec::new();
        if limit > 0 {
            self.view(|v| {
                v.visit_records(pos, |p, r| {
                    out.push((p, r.to_vec()));
                    out.len() < limit
                })
            })?;
        }
        Ok(out)
    }

    /// Makes what every commit so far deleted, hid or released leave every run: the keyspace merges every run
    /// into its bottom one. Returns once it has.
    pub fn compact(&self) -> EngineResult<()> {
        let end = self.inner.durable.lock().unwrap().loc;
        self.inner.ks.require_bottom(end);
        self.inner.ks.freeze_at(end);
        self.inner.ks.wait_flushed()?;
        self.inner.ks.wait_merged();
        Ok(())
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

    /// The cache the engine reads runs through, which holds its user's values too, within the same bytes.
    pub fn cache(&self) -> &Cache {
        self.inner.ks.cache()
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
            log: Some(view::Log::of(self)),
        }
    }

    fn spill_if_full(&self, lay: &mut Layered) -> EngineResult<()> {
        lay.spill_if_full(&self.ks)
    }

    /// The engine's own entries of a record not moved, whose head is at `loc` and whose parts are `total` bytes:
    /// its entry in the index, its bytes in its file's account, and where the next record goes.
    fn place_record(&self, lay: &mut Layered, head: Head, loc: u64, total: u64) {
        lay.put(keys::record(head.pos, head.nth, head.count), Val::Put(keys::record_value(loc, head.count)));
        lay.put(keys::account(split(loc).0), Val::AddMap(vec![(keys::TOTAL, total as i64)]));
        let next = after_record(RecordAt { pos: head.pos, nth: head.nth }, head.count);
        lay.put(keys::next(), Val::Put(keys::next_value(next.pos, next.nth)));
    }

    /// Takes in what deriving a commit wrote; the commit's first record is `first`, whose parts are `total` bytes
    /// when it holds no position, and the commit ends at log location `end`; `tail` is the file the writer appends
    /// to; `lay_is_own` when `lay` holds nothing but the engine's entries of this commit's record.
    #[allow(clippy::too_many_arguments)]
    fn take_out(
        &self,
        lay: &mut Layered,
        below: Below,
        mut out: Out,
        first: Head,
        total: u64,
        end: u64,
        tail: Option<u64>,
        lay_is_own: bool,
    ) -> Result<Taken, JobError> {
        if let Some(e) = out.failed.take() {
            return Err(JobError::Fail(e));
        }
        if let Some(why) = out.refused.take() {
            return Err(JobError::Refused(why));
        }
        if lay_is_own {
            // `lay` holds only the engine's entries of the commit's record, none of whose keys an entry the commit
            // derived has, so the commit's entries, the larger, are taken whole and the record's folded in.
            let own = std::mem::take(lay);
            lay.absorb(&self.ks, std::mem::take(&mut out.lay))?;
            lay.absorb(&self.ks, own)?;
        } else {
            lay.absorb(&self.ks, std::mem::take(&mut out.lay))?;
        }
        let mut taken = Taken {
            roll: false,
            forget: out.forget.then_some(end),
        };
        let asked = std::mem::take(&mut out.pending);
        let pending = View {
            ks: &self.ks,
            layers: asked.layers().collect(),
            log: None,
        };
        let mut at = vec![view::PENDING_RELEASE];
        loop {
            let (page, more, _charge) = self.page(&pending, &mut at, &[view::PENDING_RELEASE + 1])?;
            for (k, v) in page {
                let r = view::Release::decode(&k, &v).ok_or_else(corrupt_index)?;
                taken.roll |= self.release(lay, below, r, tail)?;
            }
            self.spill_if_full(lay)?;
            if !more {
                break;
            }
        }
        let mut at = vec![view::PENDING_HELD];
        loop {
            let (page, more, _charge) = self.page(&pending, &mut at, &[view::PENDING_HELD + 1])?;
            for (k, v) in page {
                let (rec, len) = view::decode_held(&k, &v).ok_or_else(corrupt_index)?;
                self.release_held(lay, below, rec, len)?;
            }
            self.spill_if_full(lay)?;
            if !more {
                break;
            }
        }
        if first.count == 0 && !out.held {
            self.release_held(lay, below, RecordAt { pos: first.pos, nth: first.nth }, total)?;
        }
        let mut at = vec![view::PENDING_TAG];
        loop {
            let (page, more, _charge) = self.page(&pending, &mut at, &[view::PENDING_TAG + 1])?;
            for (k, _) in page {
                let tag = u64::from_be_bytes(k[1..9].try_into().map_err(|_| corrupt_index())?);
                taken.roll |= self.purge_tagged(lay, below, tag, tail)?;
            }
            if !more {
                break;
            }
        }
        if out.forget {
            lay.put(keys::forget(), Val::Max(end));
        }
        Ok(taken)
    }

    /// Counts `len` released bytes in `file`'s account, and queues the file for cleaning once half of it is
    /// released, or at once for a purge: cleaning a file at half released moves at most as many bytes as it frees,
    /// which keeps the log within twice what lives in it.
    fn released_bytes(&self, lay: &mut Layered, below: Below, file: u64, len: u64, purge: bool) -> EngineResult<()> {
        let account = self
            .view(lay, below)
            .sys_get(&keys::account(file))?
            .and_then(|v| v.into_counts(&keys::account(file)))
            .unwrap_or_default();
        let slot = |s: u32| account.iter().find(|p| p.0 == s).map_or(0, |p| p.1);
        let (total, released) = (slot(keys::TOTAL), slot(keys::RELEASED_BYTES) + len);
        lay.put(keys::account(file), Val::AddMap(vec![(keys::RELEASED_BYTES, len as i64)]));
        if purge || released * 2 >= total {
            lay.put(keys::queued(file), Val::Put(Vec::new()));
        }
        Ok(())
    }

    /// Releases a position's part; whether it was purged from `tail`.
    fn release(&self, lay: &mut Layered, below: Below, r: view::Release, tail: Option<u64>) -> Result<bool, JobError> {
        let pos = r.pos;
        let file = {
            let view = self.view(lay, below);
            let Some(rec) = pos::record_holding(&view, pos)? else {
                return Err(JobError::Refused(format!("position {pos} has no record")));
            };
            if view.sys_get(&keys::released(rec.file(), pos))?.is_some() {
                return Err(JobError::Refused(format!("position {pos} was released already")));
            }
            rec.file()
        };
        let tag = if r.tag == 0 { Vec::new() } else { keys::num_bytes(r.tag) };
        lay.put(keys::released(file, pos), Val::Put(tag));
        if r.tag != 0 {
            lay.put(keys::tagged(r.tag, pos), Val::Put(keys::num_bytes(file)));
        }
        self.released_bytes(lay, below, file, r.len, r.purge)?;
        Ok(r.purge && tail == Some(file))
    }

    /// Releases the record of no position at `at`, whose part is `len` bytes long: its entry goes, so nothing reads
    /// it again and cleaning drops it.
    fn release_held(&self, lay: &mut Layered, below: Below, at: RecordAt, len: u64) -> Result<(), JobError> {
        let rec = pos::record_at(&self.view(lay, below), at, 0)?;
        let Some(rec) = rec else {
            return Err(JobError::Refused(format!("no record of no position is held at {at:?}")));
        };
        lay.put(keys::record(at.pos, at.nth, 0), Val::Del);
        self.released_bytes(lay, below, rec.file(), len, false)?;
        Ok(())
    }

    /// Queues every file holding a part released with `tag`; whether one is `tail`.
    fn purge_tagged(&self, lay: &mut Layered, below: Below, tag: u64, tail: Option<u64>) -> Result<bool, JobError> {
        let (mut at, to) = keys::tagged_in(tag);
        let mut roll = false;
        loop {
            let (page, more, _charge) = self.page(&self.view(lay, below), &mut at, &to)?;
            for (_, v) in page {
                let file = keys::num(&v).ok_or_else(corrupt_index)?;
                roll |= tail == Some(file);
                lay.put(keys::queued(file), Val::Put(Vec::new()));
            }
            self.spill_if_full(lay)?;
            if !more {
                return Ok(roll);
            }
        }
    }

    /// The entries of `[at, to)` in key order, as many as the pool has room for and one at least, charged to the
    /// pool while the page lives (each entry's bytes and the page's slots, as allocated); `at` moves past them.
    fn page(&self, view: &View, at: &mut Vec<u8>, to: &[u8]) -> EngineResult<Page> {
        let mut got: Vec<(Vec<u8>, Vec<u8>)> = Vec::new();
        let (mut bytes, mut more) = (0i64, false);
        view.sys_visit(at, to, |k, v| {
            if !got.is_empty() && !self.pool.has_room() {
                more = true;
                return false;
            }
            let slots = got.capacity();
            got.push((k.to_vec(), v.to_vec()));
            let n = (k.len() + v.len() + (got.capacity() - slots) * size_of::<(Vec<u8>, Vec<u8>)>()) as i64;
            self.pool.charge(n);
            bytes += n;
            true
        })?;
        if let Some((k, _)) = got.last() {
            *at = k.clone();
            at.push(0);
        }
        Ok((got, more, Charge(self.pool.clone(), bytes)))
    }

    /// What a cleaning mark derives: the cleaned file's releases and their tags go, so do the entries of the
    /// records still named as in it, every part of which is released there, and it waits to be removed once runs
    /// cover the mark at `mark`.
    fn cleaned(&self, lay: &mut Layered, below: Below, file: u64, mark: u64) -> Result<(), JobError> {
        let (from, to) = keys::released_in(file);
        let mut at = from;
        // The record holding the last released position read, and how many of its positions were released.
        let mut cur: Option<(pos::Rec, u64)> = None;
        let drop_dead = |lay: &mut Layered, cur: Option<(pos::Rec, u64)>| {
            if let Some((r, n)) = cur
                && n == r.count
                && r.file() == file
            {
                lay.put(r.key(), Val::Del);
            }
        };
        loop {
            let (page, more, _charge) = self.page(&self.view(lay, below), &mut at, &to)?;
            for (k, v) in page {
                let p = keys::released_pos(&k).ok_or_else(corrupt_index)?;
                if !v.is_empty() {
                    lay.put(keys::tagged(keys::num(&v).ok_or_else(corrupt_index)?, p), Val::Del);
                }
                lay.put(k, Val::Del);
                if cur.is_none_or(|(r, _)| p >= r.at.pos + r.count) {
                    drop_dead(lay, cur.take());
                    cur = pos::record_holding(&self.view(lay, below), p)?.map(|r| (r, 0));
                }
                if let Some((_, n)) = &mut cur {
                    *n += 1;
                }
            }
            self.spill_if_full(lay)?;
            if !more {
                break;
            }
        }
        drop_dead(lay, cur);
        lay.put(keys::account(file), Val::Del);
        lay.put(keys::queued(file), Val::Del);
        lay.put(keys::gone(file), Val::Put(keys::num_bytes(mark)));
        Ok(())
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
        let (mut dones, settled, failed) = self.write_group(&mut w, jobs);
        if let Some(e) = failed {
            let why = e.to_string();
            eprintln!("st-core-engine: writing the log failed: {why}");
            w.failed = Some(why.clone());
            self.write_failed.store(true, Ordering::Release);
            for d in &mut dones[settled..] {
                d.1 = Err(EngineError::Failed(why.clone()));
            }
        }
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
        let reader = Arc::new((handle, nonce));
        *self.tail_reader.lock().unwrap() = Some((file, reader.clone()));
        self.tail_file.store(file, Ordering::Release);
        Ok(TailFile {
            file,
            path,
            reader,
            offset: 0,
        })
    }

    /// The writer stops appending to its tail; the next group starts a file.
    fn end_tail(&self, w: &mut Writer) {
        w.tail = None;
        self.tail_file.store(u64::MAX, Ordering::Release);
    }

    /// A group of the writer's tail, starting a file when it has none or it is full.
    fn segment(&self, w: &mut Writer) -> EngineResult<Writing<'_>> {
        if w.tail.as_ref().is_none_or(|t| t.offset >= self.cfg.log.file_target) {
            w.tail = Some(self.new_tail(w)?);
        }
        let tail = w.tail.as_ref().unwrap();
        let layout = Layout::new(&self.cfg.log, tail.file, tail.nonce(), tail.offset);
        Ok(Writing {
            start: layout.offset(),
            layout,
            snap: self.ks.snapshot(),
            group: Layered::default(),
            taken: Taken::default(),
        })
    }

    /// Ends a group of the tail, makes it durable and publishes it.
    fn finish_segment(&self, w: &mut Writer, g: Writing, next: RecordAt) -> EngineResult<()> {
        let Writing {
            mut layout,
            snap,
            group,
            start,
            taken,
        } = g;
        if layout.is_empty() {
            return Ok(());
        }
        let tail = w.tail.as_mut().unwrap();
        let end = layout.close();
        for (at, b) in layout.take() {
            log::write_at(&tail.path, tail.handle(), &b, at)?;
        }
        crate::faults::op(crate::faults::Op::Sync, &tail.path)?;
        tail.handle().sync_data()?;
        let end_loc = location(tail.file, end);
        tail.offset = end;
        *self.durable.lock().unwrap() = Durable {
            loc: end_loc,
            last_pos: next.pos - 1,
        };
        w.next = next;
        drop(snap);
        self.publish(group, end_loc, end - start)?;
        self.counters.groups.fetch_add(1, Ordering::Relaxed);
        self.counters.log_bytes.fetch_add(end - start, Ordering::Relaxed);
        if taken.roll {
            self.end_tail(w);
        }
        if let Some(loc) = taken.forget {
            self.forgot(end_loc, loc);
        }
        Ok(())
    }

    /// What a commit that forgot what it deleted asks once published: the buffer holding its entries frozen, and
    /// the runs older than `loc` merged into the bottom one.
    fn forgot(&self, end: u64, loc: u64) {
        self.ks.freeze_at(end);
        self.ks.require_bottom(loc);
    }

    /// Writes the jobs in order: the tail's groups, and a stage's own file between them, each made durable and
    /// published in turn. Returns each job's result, how many of them stand whatever else happens, and why the
    /// write failed, when it did.
    #[allow(clippy::type_complexity)]
    fn write_group(
        &self,
        w: &mut Writer,
        jobs: Vec<Job>,
    ) -> (Vec<(Done, EngineResult<Range<u64>>)>, usize, Option<EngineError>) {
        let mut dones: Vec<(Done, EngineResult<Range<u64>>)> = Vec::new();
        let mut settled = 0;
        let mut next = w.next;
        let mut seg: Option<Writing> = None;
        let mut jobs = jobs.into_iter();
        let failed = loop {
            let Some(job) = jobs.next() else {
                if let Some(g) = seg.take()
                    && let Err(e) = self.finish_segment(w, g, next)
                {
                    break Some(e);
                }
                settled = dones.len();
                break None;
            };
            if matches!(&job.work, Work::Staged(st) if st.recs.file.is_some()) {
                if let Some(g) = seg.take()
                    && let Err(e) = self.finish_segment(w, g, next)
                {
                    dones.push((job.done, Err(EngineError::Closed)));
                    break Some(e);
                }
                settled = dones.len();
                self.end_tail(w);
                let Work::Staged(st) = job.work else { unreachable!() };
                match self.commit_filed(w, *st, &mut next) {
                    Ok(r) => dones.push((job.done, Ok(r))),
                    Err(JobError::Refused(why)) => dones.push((job.done, Err(EngineError::Refused(why)))),
                    Err(JobError::Fail(e)) => {
                        dones.push((job.done, Err(EngineError::Closed)));
                        break Some(e);
                    }
                }
                settled = dones.len();
                continue;
            }
            if seg.is_none() {
                match self.segment(w) {
                    Ok(g) => seg = Some(g),
                    Err(e) => {
                        dones.push((job.done, Err(EngineError::Closed)));
                        break Some(e);
                    }
                }
            }
            let g = seg.as_mut().unwrap();
            let tail = w.tail.as_ref().unwrap();
            let mark = g.layout.mark();
            let first = next;
            let mut lay = Layered::default();
            match self.run_job(tail, g, &mut lay, job.work, &mut next) {
                Ok((range, taken)) => match g.group.absorb(&self.ks, lay) {
                    Ok(()) => {
                        g.taken = g.taken.and(taken);
                        dones.push((job.done, Ok(range)));
                    }
                    Err(e) => {
                        dones.push((job.done, Err(EngineError::Closed)));
                        break Some(e);
                    }
                },
                Err(JobError::Refused(why)) => {
                    g.layout.restore(mark);
                    next = first;
                    dones.push((job.done, Err(EngineError::Refused(why))));
                }
                Err(JobError::Fail(e)) => {
                    dones.push((job.done, Err(EngineError::Closed)));
                    break Some(e);
                }
            }
        };
        if failed.is_some() {
            dones.extend(jobs.map(|j| (j.done, Err(EngineError::Closed))));
        }
        (dones, settled, failed)
    }

    /// Refuses a stage made over a keyspace through other records than those the writer has given.
    fn check_base(&self, view: &View, stage: RecordAt, next: RecordAt) -> Result<(), JobError> {
        if next_record(view)? != stage || stage != next {
            return Err(JobError::Refused(format!(
                "the stage is of the keyspace before the record at {stage:?}, and more was derived since"
            )));
        }
        Ok(())
    }

    /// Commits a stage whose records are in a file of its own: the file, its group ended and synced, becomes the
    /// log's next, and its entries are published.
    fn commit_filed(&self, w: &mut Writer, stage: Stage, next: &mut RecordAt) -> Result<Range<u64>, JobError> {
        let Stage { pin, out, mut recs, .. } = stage;
        drop(pin);
        if let Some(e) = recs.failed.take() {
            return Err(JobError::Fail(e.into()));
        }
        if let Some(why) = recs.too_large.take() {
            return Err(JobError::Refused(why));
        }
        let snap = self.ks.snapshot();
        let empty = Layered::default();
        let below = Below {
            group: &empty,
            snap: &snap,
        };
        self.check_base(&self.view(&empty, below), recs.at, *next)?;
        let (at, count) = (recs.at, recs.count);
        let file = w.next_file;
        let mut f = recs.file.take().expect("a stage committed from its file has one");
        let remove = |f: &record::StageFile| {
            let _ = crate::faults::op(crate::faults::Op::Remove, &f.path).and_then(|()| fs::remove_file(&f.path));
        };
        let mut lay = Layered::default();
        {
            let idx = std::mem::take(&mut recs.idx);
            let staged = View {
                ks: &self.ks,
                layers: idx.layers().collect(),
                log: None,
            };
            let (mut k, to) = keys::all_records();
            loop {
                let (page, more, _charge) = self.page(&staged, &mut k, &to)?;
                for (key, v) in page {
                    let r = pos::rec_of(&key, &v)?;
                    let loc = location(file, split(r.loc).1);
                    lay.put(key, Val::Put(keys::record_value(loc, r.count)));
                }
                self.spill_if_full(&mut lay)?;
                if !more {
                    break;
                }
            }
        }
        lay.put(keys::account(file), Val::AddMap(vec![(keys::TOTAL, recs.total as i64)]));
        let after = after_record(at, count);
        lay.put(keys::next(), Val::Put(keys::next_value(after.pos, after.nth)));
        let items_end = location(file, f.layout.offset());
        let first = Head {
            pos: at.pos,
            nth: at.nth,
            count,
            joined: false,
            moved: false,
        };
        let taken = match self.take_out(&mut lay, below, out, first, recs.total, items_end, None, true) {
            Ok(t) => t,
            Err(e) => {
                remove(&f);
                return Err(e);
            }
        };
        let dest = self.log_dir.join(log::file_name(file));
        let written = (|| -> EngineResult<u64> {
            let end = f.layout.close();
            for (at, b) in f.layout.take() {
                log::write_at(&f.path, &f.handle, &b, at)?;
            }
            crate::faults::op(crate::faults::Op::Sync, &f.path)?;
            f.handle.sync_data()?;
            crate::faults::rename(&f.path, &dest)?;
            fs::rename(&f.path, &dest)?;
            sync_dir(&self.log_dir)?;
            Ok(end)
        })();
        let end = match written {
            Ok(end) => end,
            Err(e) => {
                remove(&f);
                return Err(JobError::Fail(e));
            }
        };
        w.next_file += 1;
        *next = after;
        w.next = after;
        let end_loc = location(file, end);
        *self.durable.lock().unwrap() = Durable {
            loc: end_loc,
            last_pos: after.pos - 1,
        };
        drop(snap);
        let bytes = end - crate::seal::HEADER_LEN as u64;
        self.publish(lay, end_loc, bytes)?;
        self.counters.groups.fetch_add(1, Ordering::Relaxed);
        self.counters.log_bytes.fetch_add(bytes, Ordering::Relaxed);
        self.counters.records.fetch_add(recs.records, Ordering::Relaxed);
        if let Some(loc) = taken.forget {
            self.forgot(end_loc, loc);
        }
        Ok(at.pos..after.pos)
    }

    fn publish(&self, mut group: Layered, end_loc: u64, bytes: u64) -> EngineResult<()> {
        if group.runs.is_empty() {
            self.ks.insert(
                group.mem.iter().map(|(k, v)| (k.to_vec(), v)),
                Some((end_loc, bytes)),
            );
        } else {
            let mut runs: Vec<Arc<Run>> = std::mem::take(&mut group.runs).into_iter().map(|r| r.0).collect();
            if !group.mem.is_empty() {
                runs.push(self.ks.spill(&group.mem)?);
            }
            self.ks.install(runs, end_loc)?;
        }
        Ok(())
    }

    /// Writes out what a group laid out once it holds enough, so a group of any size keeps little in memory.
    fn write_some(&self, tail: &TailFile, g: &mut Writing) -> EngineResult<()> {
        if g.layout.pending_bytes() >= WRITE_CHUNK {
            for (at, b) in g.layout.take() {
                log::write_at(&tail.path, tail.handle(), &b, at)?;
            }
        }
        Ok(())
    }

    fn check_size(&self, g: &Writing) -> Result<(), JobError> {
        let size = g.layout.offset() - g.start;
        if size > log::max_group(&self.cfg.log) {
            return Err(JobError::Refused(format!(
                "a group of {size} bytes is larger than a log file can hold"
            )));
        }
        Ok(())
    }

    /// Lays out a record not moved of the parts `held` holds, each starting where `starts` says, and its engine
    /// entries; returns where its head is.
    fn lay_record(
        &self,
        tail: &TailFile,
        g: &mut Writing,
        lay: &mut Layered,
        head: Head,
        held: &[u8],
        starts: &[u32],
    ) -> Result<u64, JobError> {
        let (at, _) = record::lay_parts(&mut g.layout, &self.seal, head, held, starts);
        self.check_size(g)?;
        self.write_some(tail, g)?;
        let loc = location(g.layout.file, at);
        self.place_record(lay, head, loc, held.len() as u64);
        self.counters.records.fetch_add(1, Ordering::Relaxed);
        Ok(loc)
    }

    fn run_job(
        &self,
        tail: &TailFile,
        g: &mut Writing,
        lay: &mut Layered,
        work: Work,
        next: &mut RecordAt,
    ) -> Result<(Range<u64>, Taken), JobError> {
        let first = next.pos;
        let mut taken = Taken::default();
        match work {
            Work::Commit(records) => {
                for record in records {
                    let head = Head {
                        pos: next.pos,
                        nth: next.nth,
                        count: 1,
                        joined: false,
                        moved: false,
                    };
                    self.lay_record(tail, g, lay, head, &record, &[0])?;
                    *next = after_record(*next, 1);
                    let mut out = Out::spilling(self.ks.clone());
                    let derived = {
                        let below = Below {
                            group: &g.group,
                            snap: &g.snap,
                        };
                        let mut view = self.view(lay, below);
                        view.log = Some(view::Log {
                            fresh: Some(pos::Fresh {
                                file: tail.file,
                                handle: tail.handle(),
                                nonce: tail.nonce(),
                                runs: g.layout.pending(),
                            }),
                            ..view::Log::of(self)
                        });
                        let one = [&record[..]];
                        let at = RecordAt { pos: head.pos, nth: head.nth };
                        self.deriver.derive(at, &mut Records::whole(head.pos, &one), &view, &mut out)
                    };
                    if let Some(e) = out.failed.take() {
                        return Err(JobError::Fail(e));
                    }
                    derived.map_err(JobError::Refused)?;
                    let below = Below {
                        group: &g.group,
                        snap: &g.snap,
                    };
                    let end = location(g.layout.file, g.layout.offset());
                    taken = taken.and(self.take_out(lay, below, out, head, record.len() as u64, end, Some(tail.file), false)?);
                    self.spill_if_full(lay)?;
                }
            }
            Work::Staged(stage) => {
                let Stage { pin, out, recs, .. } = *stage;
                drop(pin);
                let mut recs = recs;
                if let Some(e) = recs.failed.take() {
                    return Err(JobError::Fail(e.into()));
                }
                if let Some(why) = recs.too_large.take() {
                    return Err(JobError::Refused(why));
                }
                {
                    let below = Below {
                        group: &g.group,
                        snap: &g.snap,
                    };
                    self.check_base(&self.view(lay, below), recs.at, *next)?;
                }
                let (held, starts) = recs.held().expect("a stage committed from memory holds its parts");
                let head = Head {
                    pos: recs.at.pos,
                    nth: recs.at.nth,
                    count: recs.count,
                    joined: false,
                    moved: false,
                };
                self.lay_record(tail, g, lay, head, held, starts)?;
                *next = after_record(*next, recs.count);
                self.spill_if_full(lay)?;
                let below = Below {
                    group: &g.group,
                    snap: &g.snap,
                };
                let end = location(g.layout.file, g.layout.offset());
                taken = self.take_out(lay, below, out, head, held.len() as u64, end, Some(tail.file), true)?;
                self.spill_if_full(lay)?;
            }
            Work::Relocate {
                file,
                nonce,
                from,
                to,
                last,
            } => {
                self.relocate(tail, g, lay, file, nonce, from, to)?;
                if last {
                    let at = g.layout.cleaned(&self.seal, file);
                    let mark = location(g.layout.file, at);
                    let below = Below {
                        group: &g.group,
                        snap: &g.snap,
                    };
                    self.cleaned(lay, below, file, mark)?;
                    self.counters.cleaned_files.fetch_add(1, Ordering::Relaxed);
                }
            }
            Work::Remove(file) => {
                g.layout.removed(&self.seal, file);
                lay.put(keys::gone(file), Val::Del);
            }
        }
        Ok((first..next.pos, taken))
    }

    /// Moves what is current of the records of `file` whose heads are in `[from, to)` to the log's end, a record at
    /// a time as it reads them: a record whose entry still names it, without its released parts, once any is left.
    #[allow(clippy::too_many_arguments)]
    fn relocate(
        &self,
        tail: &TailFile,
        g: &mut Writing,
        lay: &mut Layered,
        file: u64,
        nonce: Nonce,
        from: ScanState,
        to: u64,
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
        let mut copying: Option<Copying> = None;
        loop {
            if scan.state().offset() >= to && copying.is_none() {
                return Ok(());
            }
            let (at, item) = match scan.step()? {
                Ok(Some((at, Found::Item(i)))) => (at, i),
                Ok(Some(_)) => continue,
                Ok(None) => return Ok(()),
                Err(e) => return Err(corrupt(format!("{e:?}"))),
            };
            let (payload, last) = match item {
                Item::Head {
                    pos,
                    nth,
                    count,
                    last,
                    payload,
                    ..
                } => {
                    if copying.is_some() {
                        return Err(corrupt(format!("a record at {at} starts inside another")));
                    }
                    let rec = RecordAt { pos, nth };
                    let live = self.live_parts(lay, Below { group: &g.group, snap: &g.snap }, rec, location(file, at), count)?;
                    copying = Some(Copying::new(rec, count, live));
                    (payload, last)
                }
                Item::Piece { pos, last, payload } => {
                    if copying.as_ref().is_none_or(|c| c.at.pos != pos) {
                        return Err(corrupt(format!("a piece at {at} of no record before it")));
                    }
                    (payload, last)
                }
                _ => continue,
            };
            let c = copying.as_mut().unwrap();
            c.take(self, g, &payload)?;
            self.write_some(tail, g)?;
            if last {
                let c = copying.take().unwrap();
                let live = c.live.clone();
                if let Some((head, loc, total)) = c.finish(self, g).map_err(|e| corrupt(e.to_string()))? {
                    lay.put(keys::record(head.pos, head.nth, head.count), Val::Put(keys::record_value(loc, head.count)));
                    lay.put(keys::account(g.layout.file), Val::AddMap(vec![(keys::TOTAL, total as i64)]));
                    for (i, l) in live.iter().flatten().enumerate() {
                        if !l {
                            lay.put(keys::released(g.layout.file, head.pos + i as u64), Val::Put(Vec::new()));
                        }
                    }
                    self.counters.moved.fetch_add(1, Ordering::Relaxed);
                    self.counters.moved_bytes.fetch_add(total, Ordering::Relaxed);
                }
                self.check_size(g)?;
                self.write_some(tail, g)?;
                self.spill_if_full(lay)?;
            }
        }
    }

    /// Which of the parts of the record at `at`, whose head is at `loc`, holding `count` positions, are current:
    /// `None` when the record is not (its entry names another place, or none), else for each part whether it is.
    fn live_parts(
        &self,
        lay: &Layered,
        below: Below,
        at: RecordAt,
        loc: u64,
        count: u64,
    ) -> EngineResult<Option<Vec<bool>>> {
        let view = self.view(lay, below);
        if pos::record_at(&view, at, count)?.is_none_or(|r| r.loc != loc) {
            return Ok(None);
        }
        let mut live = vec![true; count.max(1) as usize];
        if count > 0 {
            let file = split(loc).0;
            let (from, to) = (keys::released(file, at.pos), keys::released(file, at.pos + count));
            view.sys_visit(&from, &to, |k, _| {
                if let Some(p) = keys::released_pos(k) {
                    live[(p - at.pos) as usize] = false;
                }
                true
            })?;
        }
        Ok(live.iter().any(|l| *l).then_some(live))
    }

    /// Derives every whole group of the log past what the runs cover, as its commit did.
    fn replay(&self) -> EngineResult<()> {
        let covered = self.ks.covered();
        let (from_file, from_offset) = split(covered);
        let mut next = {
            let snap = self.ks.snapshot();
            let view = View {
                ks: &self.ks,
                layers: snap.layers(),
                log: None,
            };
            next_record(&view)?
        };
        let mut durable = Durable {
            loc: covered,
            last_pos: next.pos - 1,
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
            let mut scan = FileScan::new(&self.cfg.log, &self.seal, nonce, &handle, len, ScanState::at(&nonce, at));
            let mut lay = Layered::default();
            let mut start = scan.state().offset();
            let mut pushback: Option<(u64, Found)> = None;
            let corrupt = |why: String| EngineError::Corrupt {
                file: path.display().to_string(),
                why,
            };
            loop {
                let (at, found) = match pushback.take() {
                    Some(f) => f,
                    None => match scan.step()? {
                        Ok(Some(f)) => f,
                        Ok(None) => break,
                        Err(ScanError::Cut) => return Err(corrupt("a group cut short before the log's end".into())),
                        Err(ScanError::Damaged(why)) => return Err(corrupt(why)),
                    },
                };
                let r = match found {
                    Found::Gap => Ok(()),
                    Found::Trailer(false) => return Err(corrupt(format!("a trailer at {at} doesn't check out"))),
                    Found::Trailer(true) => {
                        let end = scan.state().offset();
                        let group = std::mem::take(&mut lay);
                        let end_loc = location(file, end);
                        self.publish(group, end_loc, end - start)?;
                        start = end;
                        durable = Durable {
                            loc: end_loc,
                            last_pos: next.pos - 1,
                        };
                        continue;
                    }
                    Found::Item(Item::Head {
                        pos,
                        nth,
                        count,
                        moved: true,
                        last,
                        payload,
                        ..
                    }) => {
                        let mut total = payload.len() as u64;
                        let mut bytes = if count > 1 { payload } else { Vec::new() };
                        let mut done = last;
                        while !done {
                            match scan.step()? {
                                Ok(Some((_, Found::Gap))) => {}
                                Ok(Some((_, Found::Item(Item::Piece { pos: p, last, payload })))) if p == pos => {
                                    total += payload.len() as u64;
                                    if count > 1 {
                                        bytes.extend_from_slice(&payload);
                                    }
                                    done = last;
                                }
                                _ => {
                                    return Err(corrupt(format!(
                                        "the pieces of the record at position {pos} end before its last"
                                    )));
                                }
                            }
                        }
                        if count > 1 {
                            let parts = record::parts_of(&bytes, count)?;
                            total = parts.iter().map(|p| p.1 as u64).sum::<u64>();
                            for (i, p) in parts.iter().enumerate() {
                                if p.1 == 0 {
                                    lay.put(keys::released(file, pos + i as u64), Val::Put(Vec::new()));
                                }
                            }
                        }
                        lay.put(keys::record(pos, nth, count), Val::Put(keys::record_value(location(file, at), count)));
                        lay.put(keys::account(file), Val::AddMap(vec![(keys::TOTAL, total as i64)]));
                        Ok(())
                    }
                    Found::Item(Item::Head {
                        pos,
                        nth,
                        count,
                        joined: false,
                        moved: false,
                        last,
                        payload,
                    }) => {
                        let rec = RecordAt { pos, nth };
                        if rec != next {
                            return Err(corrupt(format!("a record at {at} is at {rec:?}, where {next:?} was due")));
                        }
                        let idx = RwLock::new(Layered::default());
                        let first = Head {
                            pos,
                            nth,
                            count,
                            joined: false,
                            moved: false,
                        };
                        let mut st = Replaying {
                            inner: self,
                            scan: &mut scan,
                            file,
                            idx: &idx,
                            pushback: &mut pushback,
                            first: Some((at, first, payload, last)),
                            cur: None,
                            next,
                            total: 0,
                            end: 0,
                            error: None,
                        };
                        match self.replay_commit(&mut lay, &mut st, first) {
                            Err(_) if st.error.is_some() => return Err(corrupt(st.error.take().unwrap())),
                            Ok(n) => {
                                next = n;
                                Ok(())
                            }
                            Err(e) => Err(e),
                        }
                    }
                    Found::Item(Item::Head { pos, .. }) => {
                        return Err(corrupt(format!("a record at {at}, position {pos}, joined to no commit before it")));
                    }
                    Found::Item(Item::Piece { pos, .. }) => {
                        return Err(corrupt(format!("a piece at {at} of the record at position {pos}, before its head")));
                    }
                    Found::Item(Item::Cleaned { file: f }) => {
                        let (empty, snap) = (Layered::default(), self.ks.snapshot());
                        let below = Below {
                            group: &empty,
                            snap: &snap,
                        };
                        self.cleaned(&mut lay, below, f, location(file, at))
                    }
                    Found::Item(Item::Removed { file: f }) => {
                        lay.put(keys::gone(f), Val::Del);
                        Ok(())
                    }
                };
                match r {
                    Ok(()) => {}
                    Err(JobError::Refused(why)) => {
                        return Err(corrupt(format!(
                            "the deriver refuses a commit it took at commit, at offset {at}: {why}"
                        )));
                    }
                    Err(JobError::Fail(e)) => return Err(e),
                }
                self.spill_if_full(&mut lay)?;
            }
            if !lay.is_empty() {
                return Err(corrupt("a group without its trailer before the log's end".into()));
            }
        }
        let mut w = self.writer.lock().unwrap();
        w.next = next;
        *self.durable.lock().unwrap() = durable;
        Ok(())
    }

    /// Derives the commit whose first record `st` holds the head of, as its commit did; returns where the next
    /// record goes.
    fn replay_commit(&self, lay: &mut Layered, st: &mut Replaying, first: Head) -> Result<RecordAt, JobError> {
        let snap = self.ks.snapshot();
        let empty = Layered::default();
        let idx = st.idx;
        let mut out = Out::spilling(self.ks.clone());
        let at = RecordAt { pos: first.pos, nth: first.nth };
        let (derived, rest) = {
            let below = Below {
                group: &empty,
                snap: &snap,
            };
            let mut view = self.view(lay, below);
            view.log = Some(view::Log {
                idx: Some(idx),
                ..view::Log::of(self)
            });
            let mut recs = Records::stream(at, &mut *st);
            let derived = self.deriver.derive(at, &mut recs, &view, &mut out);
            let rest = (|| -> EngineResult<()> {
                while recs.next_part()? {}
                Ok(())
            })();
            (derived, rest)
        };
        rest?;
        if let Some(e) = out.failed.take() {
            return Err(JobError::Fail(e));
        }
        derived.map_err(JobError::Refused)?;
        let entries = std::mem::take(&mut *idx.write().unwrap());
        lay.absorb(&self.ks, entries)?;
        let below = Below {
            group: &empty,
            snap: &snap,
        };
        self.take_out(lay, below, out, first, st.total, location(st.file, st.end), None, false)?;
        Ok(st.next)
    }

    fn forget_reader(&self, file: u64) {
        let mut t = self.tail_reader.lock().unwrap();
        if t.as_ref().is_some_and(|(f, _)| *f == file) {
            *t = None;
        }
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

/// A record cleaning is copying: what of its payload it read, and which parts live.
struct Copying {
    at: RecordAt,
    count: u64,
    /// For each part whether it lives; `None` when the record doesn't.
    live: Option<Vec<bool>>,
    /// A record of several parts, whole, which holds at most what a stage holds; a record of one part goes straight
    /// to its copy.
    bytes: Vec<u8>,
    writer: Option<(RecordWriter, u64)>,
}

impl Copying {
    fn new(at: RecordAt, count: u64, live: Option<Vec<bool>>) -> Copying {
        Copying {
            at,
            count,
            live,
            bytes: Vec::new(),
            writer: None,
        }
    }

    fn head(&self, count: u64) -> Head {
        Head {
            pos: self.at.pos,
            nth: self.at.nth,
            count,
            joined: false,
            moved: true,
        }
    }

    fn take(&mut self, inner: &Inner, g: &mut Writing, payload: &[u8]) -> Result<(), JobError> {
        if self.live.is_none() {
            return Ok(());
        }
        if self.count > 1 {
            self.bytes.extend_from_slice(payload);
            return Ok(());
        }
        let head = self.head(self.count);
        let (w, n) = self.writer.get_or_insert_with(|| (RecordWriter::new(head), 0));
        w.write(&mut g.layout, &inner.seal, payload);
        *n += payload.len() as u64;
        inner.check_size(g)
    }

    /// Ends the copy: where its head is and the bytes of its parts, once anything of it lived.
    fn finish(self, inner: &Inner, g: &mut Writing) -> EngineResult<Option<(Head, u64, u64)>> {
        let Some(live) = self.live.as_ref() else { return Ok(None) };
        let head = self.head(self.count);
        if self.count <= 1 {
            let (w, n) = match self.writer {
                Some(w) => w,
                None => (RecordWriter::new(head), 0),
            };
            let (at, _) = w.finish(&mut g.layout, &inner.seal);
            return Ok(Some((head, location(g.layout.file, at), n)));
        }
        let parts = record::parts_of(&self.bytes, self.count)?;
        let mut held = Vec::new();
        let mut starts = Vec::with_capacity(parts.len());
        for ((x, n), l) in parts.iter().zip(live) {
            starts.push(held.len() as u32);
            if *l {
                held.extend_from_slice(&self.bytes[*x..x + n]);
            }
        }
        let (at, _) = record::lay_parts(&mut g.layout, &inner.seal, head, &held, &starts);
        Ok(Some((head, location(g.layout.file, at), held.len() as u64)))
    }
}

/// A replay's reading of one commit's records from the log, entering each record's entry in the index as it reads
/// it.
struct Replaying<'s, 'f> {
    inner: &'s Inner,
    scan: &'s mut FileScan<'f>,
    file: u64,
    idx: &'s RwLock<Layered>,
    pushback: &'s mut Option<(u64, Found)>,
    /// The commit's first record's head, read before the commit began: where it starts, its fields, its bytes and
    /// whether they are all of it.
    first: Option<(u64, Head, Vec<u8>, bool)>,
    cur: Option<Reading>,
    /// Where the record after the last one begun goes.
    next: RecordAt,
    /// The bytes of the parts of the last record ended.
    total: u64,
    /// Where the last piece read ends in the file.
    end: u64,
    /// Why the log is damaged, when it is.
    error: Option<String>,
}

/// The record a replay is reading.
struct Reading {
    head: Head,
    /// Its bytes read and not handed out, and whether its last piece was read.
    buf: Vec<u8>,
    done: bool,
    /// The lengths of its parts when it holds several, the part being read, and how much of it is not handed out
    /// (`None` for the one part of a record of one, which ends with it).
    lens: Vec<u64>,
    part: usize,
    left: Option<u64>,
    total: u64,
}

impl Replaying<'_, '_> {
    fn fail(&mut self, why: String) -> io::Error {
        let e = io::Error::new(io::ErrorKind::InvalidData, why.clone());
        self.error.get_or_insert(why);
        e
    }

    fn step(&mut self) -> io::Result<Option<(u64, Found)>> {
        match self.scan.step()? {
            Ok(f) => Ok(f),
            Err(ScanError::Cut) => Err(self.fail("a group cut short before the log's end".into())),
            Err(ScanError::Damaged(why)) => Err(self.fail(why)),
        }
    }

    /// Reads the current record's next piece into its buffer; whether there was one.
    fn more_of_record(&mut self) -> io::Result<bool> {
        let Some(r) = &self.cur else { return Ok(false) };
        if r.done {
            return Ok(false);
        }
        let pos = r.head.pos;
        loop {
            match self.step()? {
                Some((_, Found::Gap)) => {}
                Some((_, Found::Item(Item::Piece { pos: p, last, payload }))) if p == pos => {
                    self.end = self.scan.state().offset();
                    let r = self.cur.as_mut().unwrap();
                    r.buf.extend_from_slice(&payload);
                    r.done = last;
                    return Ok(true);
                }
                _ => return Err(self.fail(format!("the pieces of the record at position {pos} end before its last"))),
            }
        }
    }

    /// At least `n` bytes of the current record in its buffer, or all it has left.
    fn fill(&mut self, n: usize) -> io::Result<()> {
        while self.cur.as_ref().is_some_and(|r| r.buf.len() < n) && self.more_of_record()? {}
        Ok(())
    }

    /// Begins a record: enters it in the index, and reads its table when it holds several parts.
    fn begin(&mut self, at: u64, head: Head, payload: Vec<u8>, last: bool) -> io::Result<()> {
        self.end = self.scan.state().offset();
        if (RecordAt { pos: head.pos, nth: head.nth }) != self.next {
            return Err(self.fail(format!("a record at {at} is not at the place due after the one before it")));
        }
        self.inner.counters.replayed.fetch_add(1, Ordering::Relaxed);
        self.cur = Some(Reading {
            head,
            buf: payload,
            done: last,
            lens: Vec::new(),
            part: 0,
            left: None,
            total: 0,
        });
        if head.count > 1 {
            self.fill(10)?;
            let mut p = 0;
            let lens_len = get_uvarint(&self.cur.as_ref().unwrap().buf, &mut p);
            let Ok(lens_len) = lens_len else {
                return Err(self.fail("a record's table doesn't read".into()));
            };
            let from = p + 8 * ((head.count - 1) as usize / record::SKIP);
            let to = from + lens_len as usize;
            self.fill(to)?;
            let r = self.cur.as_mut().unwrap();
            if r.buf.len() < to {
                return Err(self.fail("a record ends inside its table".into()));
            }
            let lens: Vec<u8> = r.buf.drain(..to).skip(from).collect();
            let mut p = 0;
            let mut out = Vec::with_capacity(head.count as usize);
            for _ in 0..head.count {
                match get_uvarint(&lens, &mut p) {
                    Ok(n) => out.push(n),
                    Err(_) => return Err(self.fail("a record's table doesn't read".into())),
                }
            }
            if p != lens.len() {
                return Err(self.fail("a record's table runs on".into()));
            }
            let r = self.cur.as_mut().unwrap();
            r.left = Some(out[0]);
            r.lens = out;
        }
        let mut idx = self.idx.write().unwrap();
        idx.put(keys::record(head.pos, head.nth, head.count), Val::Put(keys::record_value(location(self.file, at), head.count)));
        drop(idx);
        self.next = after_record(RecordAt { pos: head.pos, nth: head.nth }, head.count);
        Ok(())
    }

    /// Ends the current record, read to its end: its bytes counted in its file's account, and where the next record
    /// goes.
    fn end_record(&mut self) -> io::Result<()> {
        self.fill(1)?;
        let r = self.cur.take().expect("a record begun");
        if !r.buf.is_empty() || !r.done {
            return Err(self.fail(format!("the record at position {} runs on past its parts", r.head.pos)));
        }
        self.total = r.total;
        let mut idx = self.idx.write().unwrap();
        idx.put(keys::account(self.file), Val::AddMap(vec![(keys::TOTAL, r.total as i64)]));
        idx.put(keys::next(), Val::Put(keys::next_value(self.next.pos, self.next.nth)));
        idx.spill_if_full(&self.inner.ks).map_err(io::Error::other)
    }

    /// The first bytes of the current part, and whether they are all of it.
    fn hand(&mut self) -> io::Result<(Option<u64>, Vec<u8>, bool)> {
        let (head, part) = {
            let r = self.cur.as_ref().unwrap();
            (r.head, r.part)
        };
        let pos = (head.count > 0).then_some(head.pos + part as u64);
        let (b, last) = record::Stream::more(self)?;
        Ok((pos, b, last))
    }
}

impl record::Stream for Replaying<'_, '_> {
    fn next_part(&mut self) -> io::Result<Option<(Option<u64>, Vec<u8>, bool)>> {
        if let Some((at, head, payload, last)) = self.first.take() {
            self.begin(at, head, payload, last)?;
            return self.hand().map(Some);
        }
        let Some(r) = self.cur.as_mut() else { return Ok(None) };
        if r.part + 1 < r.lens.len() {
            r.part += 1;
            r.left = Some(r.lens[r.part]);
            return self.hand().map(Some);
        }
        self.end_record()?;
        let next = match self.pushback.take() {
            Some(f) => Some(f),
            None => loop {
                match self.step()? {
                    Some((_, Found::Gap)) => {}
                    other => break other,
                }
            },
        };
        match next {
            Some((
                at,
                Found::Item(Item::Head {
                    pos,
                    nth,
                    count,
                    joined: true,
                    moved: false,
                    last,
                    payload,
                }),
            )) => {
                let head = Head {
                    pos,
                    nth,
                    count,
                    joined: true,
                    moved: false,
                };
                self.begin(at, head, payload, last)?;
                self.hand().map(Some)
            }
            other => {
                *self.pushback = other;
                Ok(None)
            }
        }
    }

    fn more(&mut self) -> io::Result<(Vec<u8>, bool)> {
        let Some(r) = self.cur.as_ref() else {
            return Ok((Vec::new(), true));
        };
        if r.left == Some(0) {
            return Ok((Vec::new(), true));
        }
        if r.buf.is_empty() {
            self.fill(1)?;
        }
        let r = self.cur.as_mut().unwrap();
        let n = match r.left {
            Some(left) => (left as usize).min(r.buf.len()),
            None => r.buf.len(),
        };
        if n == 0 && r.left.is_some() {
            return Err(self.fail("a record ends inside a part".into()));
        }
        let b: Vec<u8> = r.buf.drain(..n).collect();
        r.total += n as u64;
        let last = match &mut r.left {
            Some(left) => {
                *left -= n as u64;
                *left == 0
            }
            None => r.done && r.buf.is_empty(),
        };
        Ok((b, last))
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
