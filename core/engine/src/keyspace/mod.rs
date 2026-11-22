pub mod block;
pub mod cache;
pub mod exec;
pub mod filter;
pub mod mem;
pub mod pool;
pub mod read;
pub mod run;
pub mod val;

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock, RwLock};

use cache::Cache;
use exec::Activity;
pub use mem::Mem;
use pool::Pool;
pub use read::Layer;
use run::{Merge, ReadCounts, Run, RunIter, RunWriter, parse_run_name, run_name};
use val::Val;

use crate::seal::Seal;

#[derive(Debug)]
pub enum KsError {
    Io(io::Error),
    Corrupt { file: String, why: String },
}

impl std::fmt::Display for KsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            KsError::Io(e) => write!(f, "derived keyspace I/O error: {e}"),
            KsError::Corrupt { file, why } => write!(
                f,
                "derived keyspace file {file} is damaged: {why}. Nothing was changed; the store won't open \
                 until it is repaired."
            ),
        }
    }
}

impl std::error::Error for KsError {}

impl From<io::Error> for KsError {
    fn from(e: io::Error) -> Self {
        KsError::Io(e)
    }
}

pub type KsResult<T> = Result<T, KsError>;

pub const MERGE_STEP_BYTES: usize = if cfg!(test) { 4 << 10 } else { 4 << 20 };

/// The space bound: runs hold at most this many times what a merge of every run would keep, once merges
/// have caught up and the disk has room for them.
///
/// What is dead is counted as entries are flushed over older ones, and taken off as merges drop them. Operands
/// count at the size they had when they were hidden; merges that fold them only shrink them, so the count
/// never falls below what is dead, and a merge into the oldest run, which drops everything dead, sets it to
/// nothing.
pub const SPACE_FACTOR: u64 = 2;

#[cfg(not(target_family = "wasm"))]
fn free_bytes(dir: &Path) -> Option<u64> {
    let dir = fs::canonicalize(dir).ok()?;
    let disks = sysinfo::Disks::new_with_refreshed_list();
    disks
        .list()
        .iter()
        .filter(|d| dir.starts_with(d.mount_point()))
        .max_by_key(|d| d.mount_point().as_os_str().len())
        .map(|d| d.available_space())
}

#[cfg(target_family = "wasm")]
fn free_bytes(_dir: &Path) -> Option<u64> {
    None
}

pub type Entries = Vec<(Vec<u8>, Vec<u8>)>;

#[derive(Debug, Clone, Copy)]
pub struct KsConfig {
    pub log_bytes: u64,
    pub fan_in: usize,
    pub block_size: usize,
    pub max_frozen: usize,
    /// The prefixes range reads stay within; each run keeps a filter of its keys' prefixes, and a read of a range
    /// inside one prefix passes over the runs whose filter lacks it.
    pub prefix: Option<Prefix>,
}

/// The first byte of the keys the engine keeps for itself: no key starting with it has a prefix.
pub const RESERVED: u8 = 0xFF;

/// Which prefix a key has: its first `len(key)` bytes, none when `len` gives 0 or more than the key holds, and none
/// for a key starting with [`RESERVED`]. `len` must be decided by the bytes it covers, so every key starting with
/// a prefix has that prefix.
#[derive(Debug, Clone, Copy)]
pub struct Prefix {
    pub len: fn(&[u8]) -> usize,
}

impl Prefix {
    pub fn of<'k>(&self, key: &'k [u8]) -> Option<&'k [u8]> {
        if key.first().is_none_or(|&b| b == RESERVED) {
            return None;
        }
        let n = (self.len)(key);
        (n > 0 && n <= key.len()).then(|| &key[..n])
    }

    /// The prefix every key of `[start, end)` has, when they all have one.
    pub fn within<'k>(&self, start: &'k [u8], end: &[u8]) -> Option<&'k [u8]> {
        let p = self.of(start)?;
        if end.starts_with(p) {
            return Some(p);
        }
        let i = p.iter().rposition(|&b| b != 255)?;
        (end.len() == i + 1 && end[..i] == p[..i] && end[i] == p[i] + 1).then_some(p)
    }
}

pub struct Version {
    pub mems: Vec<Arc<RwLock<Mem>>>,
    pub runs: Vec<Arc<Run>>,
}

pub struct Snapshot<'a> {
    ks: &'a Keyspace,
    version: Arc<Version>,
    seq: u64,
}

impl Drop for Snapshot<'_> {
    fn drop(&mut self) {
        let mut seqs = self.ks.seqs.lock().unwrap();
        if let std::collections::btree_map::Entry::Occupied(mut e) = seqs.readers.entry(self.seq) {
            *e.get_mut() -= 1;
            if *e.get() == 0 {
                e.remove();
            }
        }
    }
}

impl Snapshot<'_> {
    /// The published buffers and runs as of this snapshot, newest first.
    pub fn layers(&self) -> Vec<Layer<'_>> {
        let mems = self.version.mems.iter().map(|m| Layer::Shared(m, Some(self.seq)));
        mems.chain(self.version.runs.iter().map(Layer::Run)).collect()
    }

    pub fn keyspace(&self) -> &Keyspace {
        self.ks
    }

    pub fn get_val(&self, key: &[u8]) -> KsResult<Option<Val>> {
        read::get_val(self.ks, &self.layers(), key)
    }

    pub fn scan_vals(&self, start: &[u8], end: &[u8], limit: usize) -> KsResult<Vec<(Vec<u8>, Val)>> {
        read::scan(self.ks, &self.layers(), start, end, limit, false)
    }

    pub fn scan_vals_rev(
        &self,
        start: &[u8],
        end: &[u8],
        limit: usize,
    ) -> KsResult<Vec<(Vec<u8>, Val)>> {
        read::scan(self.ks, &self.layers(), start, end, limit, true)
    }

    pub fn values_sorted(&self, keys: &[&[u8]]) -> KsResult<Vec<Vec<Val>>> {
        let layers = self.layers();
        keys.iter().map(|k| read::values(self.ks, &layers, k)).collect()
    }

    pub fn estimate(&self, start: &[u8], end: &[u8]) -> KsResult<f64> {
        read::estimate(self.ks, &self.layers(), start, end)
    }
}

/// A snapshot that owns its hold on the keyspace, so it can outlive the borrow that made it.
pub struct Pinned {
    ks: Arc<Keyspace>,
    version: Arc<Version>,
    seq: u64,
}

impl Drop for Pinned {
    fn drop(&mut self) {
        let mut seqs = self.ks.seqs.lock().unwrap();
        if let std::collections::btree_map::Entry::Occupied(mut e) = seqs.readers.entry(self.seq) {
            *e.get_mut() -= 1;
            if *e.get() == 0 {
                e.remove();
            }
        }
    }
}

impl Pinned {
    /// The published buffers and runs as of this snapshot, newest first.
    pub fn layers(&self) -> Vec<Layer<'_>> {
        self.layer_iter().collect()
    }

    /// [`Pinned::layers`], made as they are read.
    pub fn layer_iter(&self) -> impl Iterator<Item = Layer<'_>> + Clone {
        let seq = self.seq;
        let mems = self.version.mems.iter().map(move |m| Layer::Shared(m, Some(seq)));
        mems.chain(self.version.runs.iter().map(Layer::Run))
    }

    pub fn keyspace(&self) -> &Arc<Keyspace> {
        &self.ks
    }
}

pub trait Hooks: Send + Sync {
    fn flushed(&self, ks: &Keyspace);
}

#[derive(Debug, Default, Clone, Copy)]
pub struct KsStats {
    pub flushes: u64,
    pub flush_bytes: u64,
    pub merges: u64,
    pub merge_bytes: u64,
    pub inserted: u64,
    pub inserted_bytes: u64,
    pub runs: u64,
    pub run_bytes: u64,
    pub lookups: u64,
    pub blocks: u64,
    pub file_reads: u64,
    pub buffer_bytes: u64,
    pub cache_bytes: u64,
    pub top_bytes: u64,
    pub filter_bytes: u64,
    pub held: u64,
    pub dead: u64,
}

#[derive(Default)]
struct Counters {
    flushes: AtomicU64,
    flush_bytes: AtomicU64,
    merges: AtomicU64,
    merge_bytes: AtomicU64,
    inserted: AtomicU64,
    inserted_bytes: AtomicU64,
    lookups: AtomicU64,
}

struct WriteState {
    log_bytes: u64,
    end: u64,
}

struct Jobs {
    next_flush: u64,
    stop: bool,
    flush_failures: u64,
}

struct MergeJob {
    inputs: Vec<Arc<Run>>,
    merge: Merge<'static, RunIter<'static>>,
    w: RunWriter,
    tmp: PathBuf,
    bottom: bool,
    dropped: u64,
    _slot: pool::MergeSlot,
}

pub struct Keyspace {
    cfg: KsConfig,
    dir: PathBuf,
    seal: Arc<Seal>,
    version: Mutex<Arc<Version>>,
    write: Mutex<WriteState>,
    flushed_cv: Condvar,
    jobs: Mutex<Jobs>,
    pool: Arc<Pool>,
    flush_act: Arc<Activity>,
    merge_act: Arc<Activity>,
    merging: Mutex<Vec<MergeJob>>,
    short_of_room: AtomicBool,
    merges_stopped: AtomicBool,
    freeze_requested: AtomicBool,
    pub counts: ReadCounts,
    counters: Counters,
    hooks: OnceLock<Box<dyn Hooks>>,
    flush_unit: AtomicU64,
    seqs: Mutex<Seqs>,
    /// The furthest location `require_bottom` was asked for.
    #[cfg(test)]
    pub(crate) required: AtomicU64,
}

#[derive(Default)]
struct Seqs {
    published: u64,
    readers: std::collections::BTreeMap<u64, usize>,
}

fn install_name(lo: u64, hi: u64) -> String {
    format!("install-{lo:016x}-{hi:016x}")
}

fn parse_install_name(name: &str) -> Option<(u64, u64)> {
    let mid = name.strip_prefix("install-")?;
    let (lo, hi) = mid.split_once('-')?;
    let (lo, hi) = (u64::from_str_radix(lo, 16).ok()?, u64::from_str_radix(hi, 16).ok()?);
    (lo <= hi && install_name(lo, hi) == name).then_some((lo, hi))
}

fn sync_dir(dir: &Path) -> io::Result<()> {
    crate::faults::op(crate::faults::Op::SyncDir, dir)?;
    #[cfg(not(windows))]
    fs::File::open(dir)?.sync_all()?;
    #[cfg(windows)]
    let _ = dir;
    Ok(())
}

fn rename(from: &Path, to: &Path) -> io::Result<()> {
    crate::faults::rename(from, to)?;
    fs::rename(from, to)
}

fn remove(path: impl AsRef<Path>) -> io::Result<()> {
    crate::faults::op(crate::faults::Op::Remove, path.as_ref())?;
    fs::remove_file(path)
}

impl Keyspace {
    pub fn open(
        dir: &Path,
        cfg: KsConfig,
        pool: Arc<Pool>,
        seal: Arc<Seal>,
    ) -> KsResult<Arc<Keyspace>> {
        if !dir.exists() {
            fs::create_dir_all(dir)?;
            if let Some(parent) = dir.parent() {
                sync_dir(parent)?;
            }
        }
        Keyspace::finish_installs(dir)?;
        let mut found = Vec::new();
        for entry in fs::read_dir(dir)? {
            let name = entry?.file_name();
            let Some(name) = name.to_str() else { continue };
            let leftover = name.ends_with(".tmp") && (name.starts_with("run-") || name.starts_with("install-"));
            if leftover || name.starts_with("pend-") {
                remove(dir.join(name))?;
            } else if let Some(range) = parse_run_name(name) {
                found.push(range);
            }
        }
        found.sort_by_key(|&(lo, hi)| (lo, std::cmp::Reverse(hi)));
        let mut runs: Vec<Arc<Run>> = Vec::new();
        let mut next = 0;
        for (lo, hi) in found {
            if hi < next {
                remove(dir.join(run_name(lo, hi)))?;
                continue;
            }
            if lo != next {
                return Err(KsError::Corrupt {
                    file: dir.join(run_name(lo, hi)).display().to_string(),
                    why: if lo > next {
                        format!("flushes {next} to {} are in no run", lo - 1)
                    } else {
                        "holds some of another run's flushes but not all".into()
                    },
                });
            }
            runs.push(Arc::new(Run::open(&dir.join(run_name(lo, hi)), lo, hi, &seal)?));
            next = hi + 1;
        }
        runs.reverse();
        for w in runs.windows(2) {
            if w[0].covered < w[1].covered {
                return Err(KsError::Corrupt {
                    file: w[0].path.display().to_string(),
                    why: "covers less of the log than the run before it".into(),
                });
            }
        }
        let end = runs.first().map_or(0, |r| r.covered);
        let unit = (pool.buffer_bytes as u64 / 6).max(1);
        let ks = Arc::new_cyclic(|me: &std::sync::Weak<Keyspace>| {
            let activity = |step: fn(&Keyspace) -> bool| {
                let a = Activity::new(&pool.exec);
                let me = me.clone();
                a.set_step(Box::new(move || me.upgrade().is_some_and(|ks| step(&ks))));
                a
            };
            Keyspace {
                cfg,
                dir: dir.to_path_buf(),
                seal: seal.clone(),
                version: Mutex::new(Arc::new(Version {
                    mems: vec![Arc::new(RwLock::new(Mem::default()))],
                    runs,
                })),
                write: Mutex::new(WriteState { log_bytes: 0, end }),
                flushed_cv: Condvar::new(),
                jobs: Mutex::new(Jobs {
                    next_flush: next,
                    stop: false,
                    flush_failures: 0,
                }),
                pool: pool.clone(),
                flush_act: activity(Keyspace::flush_step),
                merge_act: activity(Keyspace::merge_step),
                merging: Mutex::new(Vec::new()),
                short_of_room: AtomicBool::new(false),
                merges_stopped: AtomicBool::new(false),
                freeze_requested: AtomicBool::new(false),
                counts: ReadCounts::default(),
                counters: Counters::default(),
                seqs: Mutex::new(Seqs::default()),
                hooks: OnceLock::new(),
                flush_unit: AtomicU64::new(unit),
                #[cfg(test)]
                required: AtomicU64::new(0),
            }
        });
        pool.register(&ks);
        Ok(ks)
    }

    pub fn cache(&self) -> &Cache {
        &self.pool.cache
    }

    pub fn pool(&self) -> &Arc<Pool> {
        &self.pool
    }

    pub(crate) fn freeze_requested(&self) -> bool {
        self.freeze_requested.load(Ordering::Relaxed)
    }

    pub(crate) fn active_bytes(&self) -> usize {
        self.version().mems[0].read().unwrap().bytes()
    }

    pub(crate) fn request_freeze(&self) {
        self.freeze_requested.store(true, Ordering::Relaxed);
        self.flush_act.kick();
    }

    pub fn config(&self) -> &KsConfig {
        &self.cfg
    }

    pub(crate) fn prefix_of<'k>(&self, key: &'k [u8]) -> Option<&'k [u8]> {
        self.cfg.prefix.and_then(|p| p.of(key))
    }

    /// The prefix every key of `[start, end)` has, when they all have one.
    pub(crate) fn prefix_within<'k>(&self, start: &'k [u8], end: &[u8]) -> Option<&'k [u8]> {
        self.cfg.prefix.and_then(|p| p.within(start, end))
    }

    pub fn start(self: &Arc<Self>, hooks: Box<dyn Hooks>) -> io::Result<()> {
        let _ = self.hooks.set(hooks);
        self.merge_act.kick();
        self.flush_act.kick();
        Ok(())
    }

    pub fn version(&self) -> Arc<Version> {
        self.version.lock().unwrap().clone()
    }

    pub fn covered(&self) -> u64 {
        self.version().runs.first().map_or(0, |r| r.covered)
    }

    pub fn has_runs(&self) -> bool {
        !self.version().runs.is_empty()
    }

    fn latest(v: &Version) -> Vec<Layer<'_>> {
        let mems = v.mems.iter().map(|m| Layer::Shared(m, None));
        mems.chain(v.runs.iter().map(Layer::Run)).collect()
    }

    pub(crate) fn count_lookups(&self, n: u64) {
        self.counters.lookups.fetch_add(n, Ordering::Relaxed);
    }

    pub fn values(&self, key: &[u8]) -> KsResult<Vec<Val>> {
        let v = self.version();
        read::values(self, &Keyspace::latest(&v), key)
    }

    pub fn values_sorted(&self, keys: &[&[u8]]) -> KsResult<Vec<Vec<Val>>> {
        let v = self.version();
        let layers = Keyspace::latest(&v);
        keys.iter().map(|k| read::values(self, &layers, k)).collect()
    }

    pub fn estimate(&self, start: &[u8], end: &[u8]) -> KsResult<f64> {
        let v = self.version();
        read::estimate(self, &Keyspace::latest(&v), start, end)
    }

    pub fn get(&self, key: &[u8]) -> KsResult<Option<Vec<u8>>> {
        Ok(val::fold(key, self.values(key)?).and_then(|v| v.resolved(key)))
    }

    pub fn get_val(&self, key: &[u8]) -> KsResult<Option<Val>> {
        Ok(val::fold(key, self.values(key)?).and_then(|v| v.settled(key)))
    }

    pub fn scan(&self, start: &[u8], end: &[u8], limit: usize) -> KsResult<Entries> {
        Ok(self
            .scan_vals(start, end, limit)?
            .into_iter()
            .map(|(k, v)| {
                let b = v.into_bytes(&k);
                (k, b)
            })
            .collect())
    }

    pub fn scan_vals(&self, start: &[u8], end: &[u8], limit: usize) -> KsResult<Vec<(Vec<u8>, Val)>> {
        let v = self.version();
        read::scan(self, &Keyspace::latest(&v), start, end, limit, false)
    }

    pub fn scan_vals_rev(
        &self,
        start: &[u8],
        end: &[u8],
        limit: usize,
    ) -> KsResult<Vec<(Vec<u8>, Val)>> {
        let v = self.version();
        read::scan(self, &Keyspace::latest(&v), start, end, limit, true)
    }

    pub fn snapshot(&self) -> Snapshot<'_> {
        let mut seqs = self.seqs.lock().unwrap();
        let seq = seqs.published;
        *seqs.readers.entry(seq).or_default() += 1;
        let version = self.version();
        drop(seqs);
        Snapshot {
            ks: self,
            version,
            seq,
        }
    }

    pub fn pin(self: &Arc<Self>) -> Pinned {
        let mut seqs = self.seqs.lock().unwrap();
        let seq = seqs.published;
        *seqs.readers.entry(seq).or_default() += 1;
        let version = self.version();
        drop(seqs);
        Pinned {
            ks: self.clone(),
            version,
            seq,
        }
    }

    pub fn insert<I: IntoIterator<Item = (Vec<u8>, Val)>>(
        &self,
        entries: I,
        log: Option<(u64, u64)>,
    ) {
        let mut w = self.write.lock().unwrap();
        {
            let mut seqs = self.seqs.lock().unwrap();
            let seq = seqs.published + 1;
            let readers: Vec<u64> = seqs.readers.keys().copied().collect();
            let v = self.version();
            let mut m = v.mems[0].write().unwrap();
            let (mut n, mut bytes, mut grew) = (0, 0, 0);
            for (k, val) in entries {
                bytes += (k.len() + val.payload_len() + 1) as u64;
                grew += m.insert(&k, val, seq, &mem::Readers(&readers));
                n += 1;
            }
            drop(m);
            seqs.published = seq;
            drop(seqs);
            self.pool.add_active(grew);
            self.counters.inserted.fetch_add(n, Ordering::Relaxed);
            self.counters
                .inserted_bytes
                .fetch_add(bytes, Ordering::Relaxed);
        }
        if let Some((end, bytes)) = log {
            w.end = end;
            w.log_bytes += bytes;
            if w.log_bytes >= self.cfg.log_bytes && self.version().mems.len() <= self.cfg.max_frozen
            {
                self.freeze(&mut w, end, false);
            }
        }
        drop(w);
        self.pool.after_insert();
    }

    pub fn freeze_at(&self, end: u64) {
        let mut w = self.write.lock().unwrap();
        while self.version().mems.len() > self.cfg.max_frozen {
            self.flush_act.kick();
            w = self.pool.exec.wait(&self.write, &self.flushed_cv, w);
        }
        let v = self.version();
        let newest = v.mems.get(1).map(|m| m.read().unwrap().covered);
        let covered = newest.unwrap_or_else(|| v.runs.first().map_or(0, |r| r.covered));
        if v.mems[0].read().unwrap().bytes() > 0 || end > covered {
            self.freeze(&mut w, end, false);
        }
    }

    fn freeze(&self, w: &mut WriteState, end: u64, full: bool) {
        let mut version = self.version.lock().unwrap();
        let mut mems = version.mems.clone();
        {
            let mut m = mems[0].write().unwrap();
            (m.covered, m.full) = (end, full);
            self.pool.froze(m.bytes() as i64);
        }
        self.freeze_requested.store(false, Ordering::Relaxed);
        mems.insert(0, Arc::new(RwLock::new(Mem::default())));
        *version = Arc::new(Version {
            mems,
            runs: version.runs.clone(),
        });
        drop(version);
        w.log_bytes = 0;
        self.flush_act.kick();
    }

    pub fn wait_flushed(&self) -> KsResult<()> {
        let failures = self.jobs.lock().unwrap().flush_failures;
        let mut w = self.write.lock().unwrap();
        while self.version().mems.len() > 1 {
            if self.jobs.lock().unwrap().flush_failures > failures {
                return Err(KsError::Io(io::Error::other("a flush failed")));
            }
            self.flush_act.kick();
            w = self.pool.exec.wait(&self.write, &self.flushed_cv, w);
        }
        Ok(())
    }

    fn flush_step(&self) -> bool {
        if self.jobs.lock().unwrap().stop {
            return false;
        }
        let v = self.version();
        if v.mems.len() == 1 {
            if !self.freeze_requested() {
                return false;
            }
            let mut w = self.write.lock().unwrap();
            if self.version().mems.len() == 1 && v.mems[0].read().unwrap().bytes() > 0 {
                let end = w.end;
                self.freeze(&mut w, end, true);
            } else {
                self.freeze_requested.store(false, Ordering::Relaxed);
            }
            return true;
        }
        let Some(slot) = self.pool.flush_slot(&self.flush_act) else {
            return false;
        };
        let mem = v.mems.last().unwrap().clone();
        drop(v);
        let bytes = mem.read().unwrap().bytes() as i64;
        let result = self.flush(&mem);
        drop(slot);
        match result {
            Ok(()) => {
                drop(mem);
                self.pool.released(bytes, 0);
                {
                    let _w = self.write.lock().unwrap();
                    self.flushed_cv.notify_all();
                }
                if let Some(h) = self.hooks.get() {
                    h.flushed(self);
                }
                self.merge_act.kick();
                true
            }
            Err(e) => {
                eprintln!("st-engine: flushing the derived keyspace failed: {e}");
                self.jobs.lock().unwrap().flush_failures += 1;
                {
                    let _w = self.write.lock().unwrap();
                    self.flushed_cv.notify_all();
                }
                if !self.pool.exec.is_simulated() {
                    std::thread::sleep(std::time::Duration::from_secs(1));
                }
                true
            }
        }
    }

    fn flush(&self, mem: &Arc<RwLock<Mem>>) -> KsResult<()> {
        let seq = self.jobs.lock().unwrap().next_flush;
        let older = self.version().runs.clone();
        let m = mem.read().unwrap();
        let name = run_name(seq, seq);
        let tmp = self.dir.join(name.replace(".run", ".tmp"));
        let _ = remove(&tmp);
        let mut w = self.writer(&tmp)?;
        let mut dead = 0;
        for (k, v) in m.iter() {
            dead += self.shadows(k, &v, &older)?;
            w.add(k, &v)?;
        }
        w.set_dead(dead);
        let (covered, full) = (m.covered, m.full);
        drop(m);
        let bytes = w.finish(covered, seq, seq)?;
        if full {
            self.flush_unit.store(bytes, Ordering::Relaxed);
        }
        let path = self.dir.join(&name);
        rename(&tmp, &path)?;
        sync_dir(&self.dir)?;
        let run = Arc::new(Run::open(&path, seq, seq, &self.seal)?);
        {
            let mut version = self.version.lock().unwrap();
            let mut mems = version.mems.clone();
            mems.retain(|x| !Arc::ptr_eq(x, mem));
            let mut runs = version.runs.clone();
            runs.insert(0, run);
            *version = Arc::new(Version { mems, runs });
        }
        self.jobs.lock().unwrap().next_flush = seq + 1;
        self.counters.flushes.fetch_add(1, Ordering::Relaxed);
        self.counters
            .flush_bytes
            .fetch_add(bytes, Ordering::Relaxed);
        Ok(())
    }

    /// What writing `v` at `key` over `older` makes dead: the entries it hides down to the first that isn't an
    /// operand, and a deletion itself, which only a merge into the oldest run drops. A hidden deletion was
    /// counted when it was written. The data blocks it reads stay out of the cache, which keeps what reads use.
    fn shadows(&self, key: &[u8], v: &Val, older: &[Arc<Run>]) -> KsResult<u64> {
        if v.is_partial() {
            return Ok(0);
        }
        let mut dead = if *v == Val::Del {
            run::entry_size(key, v)
        } else {
            0
        };
        let prefix = self.prefix_of(key);
        for r in older {
            if let Some(e) = r.get(key, prefix, &self.pool.cache, &self.counts, false)? {
                if e != Val::Del {
                    dead += run::entry_size(key, &e);
                }
                if !e.is_partial() {
                    break;
                }
            }
        }
        Ok(dead)
    }

    fn tier(&self, bytes: u64) -> u32 {
        let unit = self.flush_unit.load(Ordering::Relaxed).max(1) as f64;
        let t = (bytes.max(1) as f64 / unit).ln() / (self.cfg.fan_in as f64).ln();
        (t + 0.5).floor().max(0.0) as u32
    }

    fn pick(&self, busy: &[u64]) -> Option<Vec<Arc<Run>>> {
        let delta = self.cfg.fan_in;
        let v = self.version();
        let all: Vec<&Arc<Run>> = v.runs.iter().rev().collect();
        let mut stretches: Vec<&[&Arc<Run>]> = Vec::new();
        for s in all.split(|r| busy.contains(&r.uid)) {
            if !s.is_empty() {
                stretches.push(s);
            }
        }
        let held: u64 = all.iter().map(|r| r.held).sum();
        let dead: u64 = all.iter().map(|r| r.dead).sum();
        if let Some(runs) = stretches
            .first()
            .filter(|s| all.first().is_some_and(|o| o.uid == s[0].uid))
            && runs.len() >= 2
            && dead > 0
            && dead * SPACE_FACTOR >= held * (SPACE_FACTOR - 1)
            && self.room_to_merge(runs.iter().map(|r| r.bytes).sum())
        {
            return Some(runs.iter().map(|r| (*r).clone()).collect());
        }
        let mut best: Option<(u32, &[&Arc<Run>])> = None;
        for runs in &stretches {
            let mut i = 0;
            while i < runs.len() {
                let t = self.tier(runs[i].bytes);
                let mut j = i;
                while j < runs.len() && self.tier(runs[j].bytes) == t {
                    j += 1;
                }
                if j - i >= delta && best.is_none_or(|(bt, _)| t < bt) {
                    best = Some((t, &runs[i..i + delta]));
                }
                i = j.max(i + 1);
            }
        }
        if let Some((_, w)) = best {
            return Some(w.iter().map(|r| (*r).clone()).collect());
        }
        if all.len() > delta * 16 {
            return stretches
                .iter()
                .flat_map(|s| s.windows(delta))
                .min_by_key(|w| w.iter().map(|r| r.bytes).sum::<u64>())
                .map(|w| w.iter().map(|r| (*r).clone()).collect());
        }
        None
    }

    fn room_to_merge(&self, bytes: u64) -> bool {
        let Some(free) = free_bytes(&self.dir) else {
            return true;
        };
        let room = free >= bytes + bytes / 8 + (1 << 30);
        if !room && !self.short_of_room.swap(true, Ordering::Relaxed) {
            eprintln!(
                "st-engine: a merge into the oldest run needs about {} MB free beside {}; it waits for room",
                (bytes + bytes / 8 + (1 << 30)) >> 20,
                self.dir.display()
            );
        } else if room {
            self.short_of_room.store(false, Ordering::Relaxed);
        }
        room
    }

    /// A failed merge stops merging until the keyspace is opened again: its output may be in place beside its
    /// inputs, which an open resolves and a later merge of the inputs would not.
    fn merge_failed(&self, e: &KsError, merging: &mut Vec<MergeJob>) {
        eprintln!("st-core-engine: merging runs failed, so merges stop until the store is opened again: {e}");
        self.merges_stopped.store(true, Ordering::Release);
        Self::abandon(merging);
    }

    fn merge_step(&self) -> bool {
        let mut merging = self.merging.lock().unwrap();
        if self.jobs.lock().unwrap().stop || self.merges_stopped.load(Ordering::Acquire) {
            Self::abandon(&mut merging);
            return false;
        }
        loop {
            let busy: Vec<u64> = merging
                .iter()
                .flat_map(|j| j.inputs.iter().map(|r| r.uid))
                .collect();
            let Some(inputs) = self.pick(&busy) else {
                break;
            };
            let Some(slot) = self.pool.merge_slot(&self.merge_act) else {
                break;
            };
            match self.begin_merge(inputs, slot) {
                Ok(job) => merging.push(job),
                Err(e) => {
                    self.merge_failed(&e, &mut merging);
                    return false;
                }
            }
        }
        if merging.is_empty() {
            return false;
        }
        let mut job = merging.remove(0);
        let done = match self.advance_merge(&mut job) {
            Ok(false) => {
                merging.push(job);
                Ok(())
            }
            Ok(true) => self.finish_merge(job),
            Err(e) => {
                let MergeJob { w, tmp, .. } = job;
                drop(w);
                let _ = remove(&tmp);
                Err(e)
            }
        };
        if let Err(e) = done {
            self.merge_failed(&e, &mut merging);
            return false;
        }
        let busy: Vec<u64> = merging
            .iter()
            .flat_map(|j| j.inputs.iter().map(|r| r.uid))
            .collect();
        !merging.is_empty() || self.pick(&busy).is_some()
    }

    fn abandon(merging: &mut Vec<MergeJob>) {
        for MergeJob { w, tmp, .. } in merging.drain(..) {
            drop(w);
            let _ = remove(&tmp);
        }
    }

    fn begin_merge(&self, inputs: Vec<Arc<Run>>, slot: pool::MergeSlot) -> KsResult<MergeJob> {
        let (lo, hi) = (inputs[0].lo, inputs.last().unwrap().hi);
        let bottom = self.version().runs.last().map(|r| r.uid) == Some(inputs[0].uid);
        let tmp = self.dir.join(run_name(lo, hi).replace(".run", ".tmp"));
        let mut sources = Vec::new();
        for r in inputs.iter().rev() {
            sources.push(Box::new(RunIter::new(r.clone(), &[], None, None)?));
        }
        let _ = remove(&tmp);
        let w = self.writer(&tmp)?;
        Ok(MergeJob {
            inputs,
            merge: Merge::new(sources),
            w,
            tmp,
            bottom,
            dropped: 0,
            _slot: slot,
        })
    }

    fn advance_merge(&self, job: &mut MergeJob) -> KsResult<bool> {
        let mut bytes = 0;
        while bytes < MERGE_STEP_BYTES {
            let Some((k, v, dropped)) = job.merge.next_counted()? else {
                return Ok(true);
            };
            job.dropped += dropped;
            let v = if job.bottom {
                if v == Val::Del {
                    job.dropped += run::entry_size(&k, &v);
                }
                match v.bottom(&k) {
                    Some(v) => v,
                    None => continue,
                }
            } else {
                v
            };
            bytes += k.len() + v.payload_len();
            job.w.add(&k, &v)?;
        }
        Ok(false)
    }

    fn finish_merge(&self, job: MergeJob) -> KsResult<()> {
        let MergeJob {
            inputs,
            mut w,
            tmp,
            dropped,
            bottom,
            ..
        } = job;
        let (lo, hi) = (inputs[0].lo, inputs.last().unwrap().hi);
        let covered = inputs.last().unwrap().covered;
        let dead = inputs.iter().map(|r| r.dead).sum::<u64>();
        w.set_dead(if bottom { 0 } else { dead.saturating_sub(dropped) });
        let bytes = w.finish(covered, lo, hi)?;
        let path = self.dir.join(run_name(lo, hi));
        rename(&tmp, &path)?;
        sync_dir(&self.dir)?;
        let run = Arc::new(Run::open(&path, lo, hi, &self.seal)?);
        {
            let mut version = self.version.lock().unwrap();
            let mut runs = Vec::with_capacity(version.runs.len());
            for r in &version.runs {
                if inputs.iter().any(|i| i.uid == r.uid) {
                    if r.uid == inputs.last().unwrap().uid {
                        runs.push(run.clone());
                    }
                } else {
                    runs.push(r.clone());
                }
            }
            *version = Arc::new(Version {
                mems: version.mems.clone(),
                runs,
            });
        }
        for r in inputs {
            r.obsolete.store(true, Ordering::Release);
        }
        self.counters.merges.fetch_add(1, Ordering::Relaxed);
        self.counters
            .merge_bytes
            .fetch_add(bytes, Ordering::Relaxed);
        Ok(())
    }

    /// Writes `mem` as a run outside the keyspace, for a writer whose entries don't fit in memory until they
    /// can be published; `install` publishes it.
    pub fn spill(&self, mem: &Mem) -> KsResult<Arc<Run>> {
        let (path, mut w) = self.spill_writer()?;
        for (k, v) in mem.iter() {
            w.add(k, &v)?;
        }
        w.finish_unsynced()?;
        let run = Arc::new(Run::open(&path, 0, 0, &self.seal)?);
        run.obsolete.store(true, Ordering::Release);
        Ok(run)
    }

    /// Merges spilled runs, oldest first, into one spilled run.
    pub fn merge_spilled(&self, runs: &[Arc<Run>]) -> KsResult<Arc<Run>> {
        let mut sources = Vec::new();
        for r in runs.iter().rev() {
            sources.push(Box::new(RunIter::new(r.clone(), &[], Some(&self.pool.cache), Some(&self.counts))?));
        }
        let mut merge: Merge<RunIter> = Merge::new(sources);
        let mut mem_free = self.spill_writer()?;
        while let Some((k, v)) = merge.next_entry()? {
            mem_free.1.add(&k, &v)?;
        }
        let (path, w) = mem_free;
        w.finish_unsynced()?;
        let run = Arc::new(Run::open(&path, 0, 0, &self.seal)?);
        run.obsolete.store(true, Ordering::Release);
        for r in runs {
            r.obsolete.store(true, Ordering::Release);
        }
        Ok(run)
    }

    /// A writer of a run at `path` keeping a filter of its prefixes.
    fn writer(&self, path: &Path) -> io::Result<RunWriter> {
        let mut w = RunWriter::create(path, self.cfg.block_size, &self.seal)?;
        if let Some(p) = self.cfg.prefix {
            w.filter_prefixes(p);
        }
        Ok(w)
    }

    fn spill_writer(&self) -> KsResult<(PathBuf, RunWriter)> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let path = self.dir.join(format!(
            "pend-{:016x}-{:08x}.run",
            NEXT.fetch_add(1, Ordering::Relaxed),
            std::process::id()
        ));
        let w = self.writer(&path)?;
        Ok((path, w))
    }

    /// Publishes spilled runs, oldest first, as the newest runs, covering the log to `covered`: everything
    /// inserted before is flushed first, so they go above it. All of them are published or, after a crash,
    /// none: a list of them is made durable before the first is renamed into place, and an open finishes
    /// what a list names.
    pub fn install(&self, runs: Vec<Arc<Run>>, covered: u64) -> KsResult<()> {
        if runs.is_empty() {
            return Ok(());
        }
        let end = self.write.lock().unwrap().end;
        self.freeze_at(end);
        self.wait_flushed()?;
        let mut w = self.write.lock().unwrap();
        let mut jobs = self.jobs.lock().unwrap();
        let lo = jobs.next_flush;
        let hi = lo + runs.len() as u64 - 1;
        let mut names = String::new();
        for (i, r) in runs.iter().enumerate() {
            let seq = lo + i as u64;
            run::restamp(&r.path, &self.seal, covered, seq, seq)?;
            let name = r.path.file_name().and_then(|n| n.to_str()).unwrap_or_default();
            names.push_str(name);
            names.push('\n');
        }
        let list = self.dir.join(install_name(lo, hi));
        let tmp = list.with_extension("tmp");
        let _ = remove(&tmp);
        {
            let f = fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
            crate::log::write_at(&tmp, &f, names.as_bytes(), 0)?;
            crate::faults::op(crate::faults::Op::Sync, &tmp)?;
            f.sync_data()?;
        }
        rename(&tmp, &list)?;
        sync_dir(&self.dir)?;
        // Once the list is durable an open renames what it names, so no run it names may be removed, even when
        // a rename below fails.
        for r in &runs {
            r.obsolete.store(false, Ordering::Release);
        }
        let mut installed = Vec::with_capacity(runs.len());
        for (i, r) in runs.iter().enumerate() {
            let seq = lo + i as u64;
            let dest = self.dir.join(run_name(seq, seq));
            rename(&r.path, &dest)?;
            installed.push(dest);
        }
        sync_dir(&self.dir)?;
        remove(&list)?;
        sync_dir(&self.dir)?;
        jobs.next_flush = hi + 1;
        drop(jobs);
        let mut opened = Vec::with_capacity(installed.len());
        for (i, dest) in installed.iter().enumerate() {
            let seq = lo + i as u64;
            opened.push(Arc::new(Run::open(dest, seq, seq, &self.seal)?));
        }
        {
            let mut version = self.version.lock().unwrap();
            let mut all = version.runs.clone();
            for r in opened {
                all.insert(0, r);
            }
            *version = Arc::new(Version {
                mems: version.mems.clone(),
                runs: all,
            });
        }
        w.end = w.end.max(covered);
        drop(w);
        self.merge_act.kick();
        Ok(())
    }

    /// Finishes installs a crash cut short: renames what each durable list names into place.
    fn finish_installs(dir: &Path) -> KsResult<()> {
        for entry in fs::read_dir(dir)? {
            let name = entry?.file_name();
            let Some(name) = name.to_str() else { continue };
            let Some((lo, hi)) = parse_install_name(name) else {
                continue;
            };
            let list = fs::read_to_string(dir.join(name))?;
            let names: Vec<&str> = list.lines().collect();
            if names.len() as u64 != hi - lo + 1 {
                return Err(KsError::Corrupt {
                    file: dir.join(name).display().to_string(),
                    why: "an install list that doesn't name its runs".into(),
                });
            }
            for (i, pend) in names.iter().enumerate() {
                let from = dir.join(pend);
                if from.exists() {
                    let seq = lo + i as u64;
                    rename(&from, &dir.join(run_name(seq, seq)))?;
                }
            }
            sync_dir(dir)?;
            remove(dir.join(name))?;
            sync_dir(dir)?;
        }
        Ok(())
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Asks that every run holding entries older than log location `covered` be merged into the bottom run, in
    /// bounded steps, so that what those entries hid or deleted leaves every run. Asking again with a location
    /// no further is asking nothing new; [`Keyspace::wait_merged`] returns once it is done.
    // TODO(E2): merge toward the bottom; until then this records the request for the engine's tests only.
    pub fn require_bottom(&self, covered: u64) {
        #[cfg(test)]
        self.required.fetch_max(covered, Ordering::AcqRel);
        #[cfg(not(test))]
        let _ = covered;
    }

    pub fn wait_merged(&self) {
        loop {
            self.flush_act.wait_idle();
            self.merge_act.wait_idle();
            if self.version().mems.len() == 1
                && (self.merges_stopped.load(Ordering::Acquire) || {
                    let merging = self.merging.lock().unwrap();
                    merging.is_empty() && self.pick(&[]).is_none()
                })
            {
                return;
            }
            self.flush_act.kick();
            self.merge_act.kick();
            self.pool.exec.pause(std::time::Duration::from_millis(10));
        }
    }

    pub fn stop(&self) {
        self.jobs.lock().unwrap().stop = true;
        self.flush_act.wait_idle();
        self.merge_act.wait_idle();
        Self::abandon(&mut self.merging.lock().unwrap());
    }

    pub fn inserted(&self) -> u64 {
        self.counters.inserted.load(Ordering::Acquire)
    }

    pub fn stats(&self) -> KsStats {
        let v = self.version();
        let c = &self.counters;
        KsStats {
            flushes: c.flushes.load(Ordering::Relaxed),
            flush_bytes: c.flush_bytes.load(Ordering::Relaxed),
            merges: c.merges.load(Ordering::Relaxed),
            merge_bytes: c.merge_bytes.load(Ordering::Relaxed),
            inserted: c.inserted.load(Ordering::Relaxed),
            inserted_bytes: c.inserted_bytes.load(Ordering::Relaxed),
            runs: v.runs.len() as u64,
            run_bytes: v.runs.iter().map(|r| r.bytes).sum(),
            lookups: c.lookups.load(Ordering::Relaxed),
            blocks: self.counts.blocks.load(Ordering::Relaxed),
            file_reads: self.counts.file_reads.load(Ordering::Relaxed),
            buffer_bytes: v
                .mems
                .iter()
                .map(|m| m.read().unwrap().bytes() as u64)
                .sum(),
            cache_bytes: self.pool.cache.bytes() as u64,
            top_bytes: v.runs.iter().map(|r| r.top_size() as u64).sum(),
            filter_bytes: v.runs.iter().map(|r| r.filter_bytes()).sum(),
            held: v.runs.iter().map(|r| r.held).sum(),
            dead: v.runs.iter().map(|r| r.dead).sum(),
        }
    }
}

impl Drop for Keyspace {
    fn drop(&mut self) {
        self.jobs.lock().unwrap().stop = true;
        let v = self.version();
        let bytes: Vec<i64> = v
            .mems
            .iter()
            .map(|m| m.read().unwrap().bytes() as i64)
            .collect();
        self.pool.released(bytes[1..].iter().sum(), bytes[0]);
    }
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod model_tests;
#[cfg(test)]
mod fuzz_tests;
