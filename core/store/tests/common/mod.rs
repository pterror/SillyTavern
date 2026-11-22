//! The store on the engine, wired as a root would wire it: the engine's commits and views as the store's [`Log`],
//! and the store's [`derive`] as the engine's deriver.

#![allow(dead_code)]

use std::marker::PhantomData;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use st_core_engine::engine::{self, Deriver, Engine, Out, Records, Stage, View};
use st_core_engine::keyspace::KsConfig;
use st_core_engine::keyspace::pool::Pool;
use st_core_engine::log::LogConfig;
use st_core_engine::unlock::Unlock;
use st_core_engine::keyspace::cache::{Cache, Shared};
use st_core_store::durable::{self, Cacheable, DurableStore, Fault, Keys, Log, Replay, Staging};
use st_core_store::{Config, Run};

/// What a store's adapters to the engine note of each call; `Quiet` notes nothing and compiles to nothing.
pub trait Probe {
    /// Whether it notes what a put writes, which it then needs in a buffer of its own.
    const PUTS: bool = false;
    fn get(_key: &[u8]) {}
    fn visit(_start: &[u8], _end: &[u8], _rev: bool) {}
    fn put(_key: &[u8], _value: &[u8]) {}
    fn del(_key: &[u8]) {}
}

pub struct Quiet;

impl Probe for Quiet {}

/// Counts the reads and, inside [`traced`], records them.
pub struct Counted;

/// How many gets and visits the store has made of the engine through a [`Counted`] adapter.
pub static GETS: AtomicU64 = AtomicU64::new(0);
pub static SCANS: AtomicU64 = AtomicU64::new(0);

/// A read the store made of the engine.
#[derive(Clone)]
pub enum Call {
    Get(Vec<u8>),
    Visit(Vec<u8>, Vec<u8>, bool),
    Put(Vec<u8>, Vec<u8>),
    Del(Vec<u8>),
}

thread_local! {
    static TRACE: std::cell::RefCell<Option<Vec<Call>>> = const { std::cell::RefCell::new(None) };
}

fn note(c: impl FnOnce() -> Call) {
    TRACE.with(|t| {
        if let Some(v) = t.borrow_mut().as_mut() {
            v.push(c());
        }
    });
}

impl Probe for Counted {
    const PUTS: bool = true;
    fn get(key: &[u8]) {
        GETS.fetch_add(1, Ordering::Relaxed);
        note(|| Call::Get(key.to_vec()));
    }
    fn visit(start: &[u8], end: &[u8], rev: bool) {
        SCANS.fetch_add(1, Ordering::Relaxed);
        note(|| Call::Visit(start.to_vec(), end.to_vec(), rev));
    }
    fn put(key: &[u8], value: &[u8]) {
        note(|| Call::Put(key.to_vec(), value.to_vec()));
    }
    fn del(key: &[u8]) {
        note(|| Call::Del(key.to_vec()));
    }
}

/// Runs `f`, giving the reads of the engine it made through a [`Counted`] adapter.
pub fn traced<T>(f: impl FnOnce() -> T) -> (T, Vec<Call>) {
    TRACE.with(|t| *t.borrow_mut() = Some(Vec::new()));
    let out = f();
    (out, TRACE.with(|t| t.borrow_mut().take().unwrap()))
}

/// What a store does with the bytes it reads: sums them, so no read is optimised away.
fn touch(acc: &mut u64, b: &[u8]) {
    *acc = acc
        .wrapping_add(b.len() as u64)
        .wrapping_add(u64::from(b.first().copied().unwrap_or(0)));
}

/// Makes `calls` of the engine directly: reads on a view, or, when `stage`, reads and writes on a stage it drops.
pub fn replay_direct(engine: &Engine, calls: &[Call], stage: bool) -> u64 {
    let mut acc = 0;
    let mut st = engine.stage();
    for c in calls {
        match c {
            Call::Get(k) if stage => {
                st.get_in(k, |b| b.map(|b| touch(&mut acc, b))).unwrap();
            }
            Call::Get(k) => {
                engine.view(|v| v.get_in(k, |b| b.map(|b| touch(&mut acc, b))).unwrap());
            }
            Call::Visit(s, e, rev) => {
                let mut each = |k: &[u8], b: &[u8]| {
                    touch(&mut acc, k);
                    touch(&mut acc, b);
                    true
                };
                if stage {
                    st.visit(s, e, *rev, &mut each).unwrap();
                } else {
                    engine.view(|v| v.visit(s, e, *rev, &mut each)).unwrap();
                }
            }
            Call::Put(k, v) => st.out().put_slice(k, v),
            Call::Del(k) => st.out().del(k),
        }
    }
    acc
}

/// Makes `calls` of the engine through the store's interface, as the store does: see [`replay_direct`].
pub fn replay_through(engine: &Engine, calls: &[Call], stage: bool) -> u64 {
    fn read<K: Keys>(k: &K, c: &Call, acc: &mut u64) {
        match c {
            Call::Get(key) => {
                k.get(key, |b| b.map(|b| touch(acc, b))).unwrap();
            }
            Call::Visit(s, e, rev) => k
                .visit(s, e, *rev, |key, b| {
                    touch(acc, key);
                    touch(acc, b);
                    true
                })
                .unwrap(),
            _ => {}
        }
    }
    let mut acc = 0;
    let mut st = EngineStage::<Quiet>(engine.stage(), PhantomData);
    for c in calls {
        match c {
            Call::Put(k, v) => st.put(k, v),
            Call::Del(k) => st.del(k),
            c if stage => read(&st, c, &mut acc),
            c => engine.view(|v| read(&ViewKeys::<Quiet>(v, PhantomData), c, &mut acc)),
        }
    }
    acc
}

/// Makes `calls` of a record's deriving on a view: through the store's interface as the deriver does, or directly.
pub fn replay_deriving(engine: &Engine, calls: &[Call], through: bool) -> u64 {
    let mut acc = 0;
    engine.view(|view| {
        let mut out = Out::default();
        if through {
            let mut o = Over { view, out: &mut out };
            for c in calls {
                match c {
                    Call::Get(k) => {
                        o.get(k, |b| b.map(|b| touch(&mut acc, b))).unwrap();
                    }
                    Call::Visit(s, e, rev) => o
                        .visit(s, e, *rev, |k, b| {
                            touch(&mut acc, k);
                            touch(&mut acc, b);
                            true
                        })
                        .unwrap(),
                    Call::Put(k, v) => o.put(k, v),
                    Call::Del(k) => o.del(k),
                }
            }
        } else {
            for c in calls {
                match c {
                    Call::Get(k) => {
                        out.get_in(view, k, |b| b.map(|b| touch(&mut acc, b))).unwrap();
                    }
                    Call::Visit(s, e, rev) => out
                        .visit(view, s, e, *rev, |k, b| {
                            touch(&mut acc, k);
                            touch(&mut acc, b);
                            true
                        })
                        .unwrap(),
                    Call::Put(k, v) => out.put_slice(k, v),
                    Call::Del(k) => out.del(k),
                }
            }
        }
    });
    acc
}

/// A view with what one record's deriving wrote read above it.
struct Over<'a, 'b> {
    view: &'a View<'b>,
    out: &'a mut Out,
}

impl Over<'_, '_> {
    fn cache(&self) -> &Cache {
        self.view.cache()
    }
}

impl Keys for Over<'_, '_> {
    type Cached<T: Cacheable> = Shared<T>;
    #[inline]
    fn cached<T: Cacheable>(&self, key: &[u8]) -> Option<Shared<T>> {
        CACHE.get(self.cache(), key)
    }
    #[inline]
    fn cache<T: Cacheable>(&self, key: &[u8], value: T) -> Shared<T> {
        CACHE.put(self.cache(), key, value)
    }
    #[inline]
    fn uncached<T: Cacheable>(&self, value: T) -> Shared<T> {
        Shared::new(value)
    }
    #[inline]
    fn get<T>(&self, key: &[u8], f: impl FnOnce(Option<&[u8]>) -> T) -> Result<T, Fault> {
        self.out.get_in(self.view, key, f).map_err(|e| e.to_string())
    }

    #[inline]
    fn visit(&self, start: &[u8], end: &[u8], rev: bool, f: impl FnMut(&[u8], &[u8]) -> bool) -> Result<(), Fault> {
        self.out.visit(self.view, start, end, rev, f).map_err(|e| e.to_string())
    }

    fn read_record(&self, pos: u64) -> Result<Option<Vec<u8>>, Fault> {
        self.out.over(self.view).record(pos).map_err(|e| e.to_string())
    }

    fn visit_records(&self, pos: u64, f: impl FnMut(u64, &[u8]) -> bool) -> Result<(), Fault> {
        self.out.over(self.view).visit_records(pos, f).map_err(|e| e.to_string())
    }
}

impl Staging for Over<'_, '_> {
    #[inline]
    fn before<T>(&self, key: &[u8], f: impl FnOnce(Option<&[u8]>) -> T) -> Result<T, Fault> {
        self.view.get_in(key, f).map_err(|e| e.to_string())
    }
    #[inline]
    fn put_with(&mut self, key: &[u8], len: usize, fill: impl FnOnce(&mut [u8])) {
        self.out.put_with(key, len, fill);
    }
    #[inline]
    fn del(&mut self, key: &[u8]) {
        self.out.del(key);
    }
    #[inline]
    fn release(&mut self, pos: u64, len: u64, tag: u64) {
        self.out.release(pos, len, tag);
    }
    fn purge(&mut self, pos: u64, len: u64, tag: u64) {
        self.out.purge(pos, len, tag);
    }
    fn purge_tagged(&mut self, tag: u64) {
        self.out.purge_tagged(tag);
    }
    fn forget(&mut self) {
        self.out.forget();
    }
    fn record(&mut self, _: &[u8]) {}
    fn record_len(&self) -> u64 {
        0
    }
    fn next_record(&mut self) {}
}

/// The engine's records of one commit, as the store reads them.
struct CommitRecords<'a, 'b>(&'a mut Records<'b>);

impl std::io::Read for CommitRecords<'_, '_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.0.read(buf)
    }
}

impl durable::Records for CommitRecords<'_, '_> {
    fn next_record(&mut self) -> Result<Option<u64>, Fault> {
        self.0.next_record().map_err(|e| e.to_string())
    }
}

/// The store's replay as the engine's deriver: one replay at a time, carrying what it carries across commits.
#[derive(Default)]
pub struct StoreDeriver(std::sync::Mutex<Replay>);

impl Deriver for StoreDeriver {
    fn derive(&self, _first: u64, records: &mut Records, view: &View, out: &mut Out) -> Result<(), String> {
        self.0.lock().unwrap().derive(&mut CommitRecords(records), &mut Over { view, out })
    }
}

/// The engine's cache as the store keeps values in it: each weighed by its box, the heap it owns, and its key.
struct StoreCache;

const CACHE: StoreCache = StoreCache;

impl StoreCache {
    #[inline]
    fn get<T: Cacheable>(&self, cache: &Cache, key: &[u8]) -> Option<Shared<T>> {
        cache.get::<T>(key)
    }

    #[inline]
    fn put<T: Cacheable>(&self, cache: &Cache, key: &[u8], value: T) -> Shared<T> {
        let heap = value.heap();
        let v = Shared::new(value);
        cache.insert(key, v.clone(), heap);
        v
    }
}

/// The engine's view as the store reads it.
pub struct ViewKeys<'a, P>(&'a View<'a>, PhantomData<P>);

impl<P> ViewKeys<'_, P> {
    fn cache(&self) -> &Cache {
        self.0.cache()
    }
}

impl<P: Probe> Keys for ViewKeys<'_, P> {
    type Cached<T: Cacheable> = Shared<T>;
    #[inline]
    fn cached<T: Cacheable>(&self, key: &[u8]) -> Option<Shared<T>> {
        CACHE.get(self.cache(), key)
    }
    #[inline]
    fn cache<T: Cacheable>(&self, key: &[u8], value: T) -> Shared<T> {
        CACHE.put(self.cache(), key, value)
    }
    #[inline]
    fn uncached<T: Cacheable>(&self, value: T) -> Shared<T> {
        Shared::new(value)
    }
    #[inline]
    fn get<T>(&self, key: &[u8], f: impl FnOnce(Option<&[u8]>) -> T) -> Result<T, Fault> {
        P::get(key);
        self.0.get_in(key, f).map_err(|e| e.to_string())
    }

    #[inline]
    fn visit(&self, start: &[u8], end: &[u8], rev: bool, f: impl FnMut(&[u8], &[u8]) -> bool) -> Result<(), Fault> {
        P::visit(start, end, rev);
        self.0.visit(start, end, rev, f).map_err(|e| e.to_string())
    }

    fn read_record(&self, pos: u64) -> Result<Option<Vec<u8>>, Fault> {
        self.0.record(pos).map_err(|e| e.to_string())
    }

    fn visit_records(&self, pos: u64, f: impl FnMut(u64, &[u8]) -> bool) -> Result<(), Fault> {
        self.0.visit_records(pos, f).map_err(|e| e.to_string())
    }
}

/// The engine's stage of a commit, as the store writes on it.
pub struct EngineStage<P>(Stage, PhantomData<P>);

impl<P> EngineStage<P> {
    fn cache(&self) -> &Cache {
        self.0.cache()
    }
}

impl<P: Probe> Keys for EngineStage<P> {
    type Cached<T: Cacheable> = Shared<T>;
    #[inline]
    fn cached<T: Cacheable>(&self, key: &[u8]) -> Option<Shared<T>> {
        CACHE.get(self.cache(), key)
    }
    #[inline]
    fn cache<T: Cacheable>(&self, key: &[u8], value: T) -> Shared<T> {
        CACHE.put(self.cache(), key, value)
    }
    #[inline]
    fn uncached<T: Cacheable>(&self, value: T) -> Shared<T> {
        Shared::new(value)
    }
    #[inline]
    fn get<T>(&self, key: &[u8], f: impl FnOnce(Option<&[u8]>) -> T) -> Result<T, Fault> {
        P::get(key);
        self.0.get_in(key, f).map_err(|e| e.to_string())
    }

    #[inline]
    fn visit(&self, start: &[u8], end: &[u8], rev: bool, f: impl FnMut(&[u8], &[u8]) -> bool) -> Result<(), Fault> {
        P::visit(start, end, rev);
        self.0.visit(start, end, rev, f).map_err(|e| e.to_string())
    }

    fn read_record(&self, pos: u64) -> Result<Option<Vec<u8>>, Fault> {
        self.0.read_record(pos).map_err(|e| e.to_string())
    }

    fn visit_records(&self, pos: u64, f: impl FnMut(u64, &[u8]) -> bool) -> Result<(), Fault> {
        self.0.view(|v| v.visit_records(pos, f)).map_err(|e| e.to_string())
    }
}

impl<P: Probe> Staging for EngineStage<P> {
    #[inline]
    fn before<T>(&self, key: &[u8], f: impl FnOnce(Option<&[u8]>) -> T) -> Result<T, Fault> {
        self.0.get_before(key, f).map_err(|e| e.to_string())
    }
    #[inline]
    fn put_with(&mut self, key: &[u8], len: usize, fill: impl FnOnce(&mut [u8])) {
        if P::PUTS {
            let mut v = vec![0; len];
            fill(&mut v);
            P::put(key, &v);
            self.0.out().put_slice(key, &v);
        } else {
            self.0.out().put_with(key, len, fill);
        }
    }
    #[inline]
    fn del(&mut self, key: &[u8]) {
        P::del(key);
        self.0.out().del(key);
    }
    #[inline]
    fn release(&mut self, pos: u64, len: u64, tag: u64) {
        self.0.out().release(pos, len, tag);
    }
    fn purge(&mut self, pos: u64, len: u64, tag: u64) {
        self.0.out().purge(pos, len, tag);
    }
    fn purge_tagged(&mut self, tag: u64) {
        self.0.out().purge_tagged(tag);
    }
    fn forget(&mut self) {
        self.0.out().forget();
    }
    #[inline]
    fn record(&mut self, bytes: &[u8]) {
        self.0.record(bytes);
    }
    fn record_len(&self) -> u64 {
        self.0.record_len()
    }
    fn next_record(&mut self) {
        self.0.next_record();
    }
}

pub struct EngineLog<P = Quiet> {
    pub engine: Engine,
    pub dir: PathBuf,
    /// Removes `dir` once the engine is closed.
    pub temporary: bool,
    pub probe: PhantomData<P>,
}

impl<P: Probe> Log for EngineLog<P> {
    type Stage = EngineStage<P>;
    type View<'v>
        = ViewKeys<'v, P>
    where
        P: 'v;

    fn stage(&self) -> EngineStage<P> {
        EngineStage(self.engine.stage(), PhantomData)
    }

    fn next(stage: &EngineStage<P>) -> u64 {
        stage.0.next()
    }

    fn commit(&self, stage: EngineStage<P>) -> Result<(), Fault> {
        self.engine
            .commit_staged_wait(stage.0)
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    fn read<T>(&self, f: impl FnOnce(&mut ViewKeys<'_, P>) -> T) -> T {
        self.engine.view(|v| f(&mut ViewKeys(v, PhantomData)))
    }

    fn last(&self) -> u64 {
        self.engine.last()
    }

    fn uncache(&self, key: &[u8]) {
        self.engine.cache().remove(key);
    }
}

impl<P> EngineLog<P> {
    pub fn new(engine: Engine, dir: &Path, temporary: bool) -> EngineLog<P> {
        EngineLog {
            engine,
            dir: dir.to_path_buf(),
            temporary,
            probe: PhantomData,
        }
    }
}

impl<P> Drop for EngineLog<P> {
    fn drop(&mut self) {
        self.engine.close();
        if self.temporary {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }
}

pub fn temp_dir(name: &str) -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir().join(format!(
        "st-core-store-{}-{name}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

/// Small files, blocks and buffers, so a test's few commits flush, merge and clean.
pub const SMALL: engine::Config = engine::Config {
    log: LogConfig {
        block_size: 512,
        file_target: 64 << 10,
    },
    ks: KsConfig {
        log_bytes: 32 << 10,
        fan_in: 2,
        block_size: 512,
        max_frozen: 1,
        bits_per_key: 10,
        prefix: Some(engine::user_prefix(st_core_store::durable::prefix)),
    },
    clean_bytes: 16 << 10,
};

/// The engine's own sizes, with the store's prefixes.
pub fn sized() -> engine::Config {
    let mut c = engine::Config::default();
    c.ks.prefix = Some(engine::user_prefix(st_core_store::durable::prefix));
    c
}

/// A pool on threads, or simulated from a seed.
pub fn pool(seed: Option<u64>) -> Arc<Pool> {
    match seed {
        Some(s) => Pool::simulated(64 << 10, 256 << 10, 2, 2, s),
        None => Pool::new(256 << 10, 1 << 20, 4, 1, 2, 2),
    }
}

pub fn open_engine(dir: &Path, cfg: engine::Config, seed: Option<u64>) -> Result<Engine, String> {
    Engine::open(dir, cfg, pool(seed), Arc::new(StoreDeriver::default()), &Unlock::Plain).map_err(|e| e.to_string())
}

pub fn open_at(dir: &Path, cfg: engine::Config, seed: Option<u64>, temporary: bool) -> EngineLog {
    EngineLog::new(open_engine(dir, cfg, seed).unwrap(), dir, temporary)
}

/// A new, empty store in a directory of its own, removed when it closes.
pub fn fresh(run: Rc<dyn Run>, config: Config, seed: Option<u64>) -> DurableStore<EngineLog> {
    let dir = temp_dir("suite");
    DurableStore::open(open_at(&dir, SMALL, seed, true), run, config).unwrap()
}

/// Which of the store's positions holds each of a model's: the store gives a position to every write, a model only to
/// what changes history, in the same order. Tests comparing the two read the store's positions through it.
#[derive(Clone, Default)]
pub struct Positions {
    pub store: std::collections::BTreeMap<u64, u64>,
    model: std::collections::BTreeMap<u64, u64>,
}

impl Positions {
    /// Pairs the model's positions `(m0, m1]` with the store's last as many up to `s1`.
    pub fn pair(&mut self, m0: u64, m1: u64, s1: u64) {
        let k = m1 - m0;
        for i in 0..k {
            let (m, st) = (m0 + 1 + i, s1 + 1 - k + i);
            self.store.insert(m, st);
            self.model.insert(st, m);
        }
    }

    /// The store's position reading as the model at `m` does.
    pub fn to_store(&self, m: u64) -> u64 {
        self.store.range(..=m).next_back().map_or(0, |e| *e.1)
    }

    /// The store's position of the model's change at `m`; one the store never gives when the model gave `m` to none.
    pub fn exact(&self, m: u64) -> u64 {
        self.store.get(&m).copied().unwrap_or(u64::MAX / 2)
    }

    /// The model's position reading as the store at `st` does.
    pub fn to_model(&self, st: u64) -> u64 {
        self.model.range(..=st).next_back().map_or(0, |e| *e.1)
    }

    /// The store's bound before which its history entries are the model's before `m`.
    pub fn before(&self, m: u64) -> u64 {
        if m == 0 { 0 } else { self.to_store(m - 1) + 1 }
    }

    /// A span of the store's positions as the model's.
    pub fn span(&self, s: &std::ops::Range<st_core_store::Position>) -> std::ops::Range<st_core_store::Position> {
        use st_core_store::Position;
        if s.is_empty() {
            return Position(self.to_model(s.start.0) + 1)..Position(self.to_model(s.start.0) + 1);
        }
        Position(self.to_model(s.start.0))..Position(self.to_model(s.end.0 - 1) + 1)
    }

    /// A change naming the model's positions as one naming the store's.
    pub fn change(&self, c: &st_core_store::Change) -> st_core_store::Change {
        match c {
            st_core_store::Change::Revert { position } => st_core_store::Change::Revert {
                position: st_core_store::Position(self.exact(position.0)),
            },
            c => c.clone(),
        }
    }
}
