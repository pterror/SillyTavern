//! The store on the engine, wired as a root would wire it: the engine's commits and views as the store's [`Log`],
//! and the store's [`derive`] as the engine's deriver.

#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use st_core_engine::engine::{self, Deriver, Engine, Out, Stage, View};
use st_core_engine::keyspace::KsConfig;
use st_core_engine::keyspace::pool::Pool;
use st_core_engine::log::LogConfig;
use st_core_engine::unlock::Unlock;
use st_core_store::durable::{DurableStore, Keys, Log, Staging, derive};
use st_core_store::{Config, Run};

pub struct StoreDeriver;

/// A view with what one record's deriving wrote read above it.
struct Over<'a, 'b> {
    view: &'a View<'b>,
    out: &'a mut Out,
}

impl Keys for Over<'_, '_> {
    fn get(&self, key: &[u8]) -> Result<Option<Vec<u8>>, String> {
        get(&self.out.over(self.view), key)
    }

    fn scan(&self, start: &[u8], end: &[u8], limit: usize, rev: bool) -> Result<Vec<(Vec<u8>, Vec<u8>)>, String> {
        scan(&self.out.over(self.view), start, end, limit, rev)
    }
}

impl Staging for Over<'_, '_> {
    fn put(&mut self, key: &[u8], value: Vec<u8>) {
        self.out.put(key, value);
    }
    fn del(&mut self, key: &[u8]) {
        self.out.del(key);
    }
    fn release(&mut self, pos: u64, len: u64) {
        self.out.release(pos, len);
    }
}

impl Deriver for StoreDeriver {
    fn derive(&self, pos: u64, record: &[u8], view: &View, out: &mut Out) -> Result<(), String> {
        derive(pos, record, &mut Over { view, out })
    }
}

/// How many gets and scans the store has made of the engine.
pub static GETS: AtomicU64 = AtomicU64::new(0);
pub static SCANS: AtomicU64 = AtomicU64::new(0);

fn get(view: &View, key: &[u8]) -> Result<Option<Vec<u8>>, String> {
    GETS.fetch_add(1, Ordering::Relaxed);
    view.get(key).map_err(|e| e.to_string())
}

fn scan(view: &View, start: &[u8], end: &[u8], limit: usize, rev: bool) -> Result<Vec<(Vec<u8>, Vec<u8>)>, String> {
    SCANS.fetch_add(1, Ordering::Relaxed);
    let got = if rev {
        view.scan_rev(start, Some(end), limit)
    } else {
        view.scan(start, Some(end), limit)
    };
    Ok(got
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|(k, v)| {
            let b = v.into_bytes(&k);
            (k, b)
        })
        .collect())
}

struct ViewKeys<'a, 'b>(&'a View<'b>);

impl Keys for ViewKeys<'_, '_> {
    fn get(&self, key: &[u8]) -> Result<Option<Vec<u8>>, String> {
        get(self.0, key)
    }

    fn scan(&self, start: &[u8], end: &[u8], limit: usize, rev: bool) -> Result<Vec<(Vec<u8>, Vec<u8>)>, String> {
        scan(self.0, start, end, limit, rev)
    }
}

/// The engine's stage of a commit, as the store writes on it.
pub struct EngineStage(Stage);

impl Keys for EngineStage {
    fn get(&self, key: &[u8]) -> Result<Option<Vec<u8>>, String> {
        self.0.view(|v| get(v, key))
    }

    fn scan(&self, start: &[u8], end: &[u8], limit: usize, rev: bool) -> Result<Vec<(Vec<u8>, Vec<u8>)>, String> {
        self.0.view(|v| scan(v, start, end, limit, rev))
    }
}

impl Staging for EngineStage {
    fn put(&mut self, key: &[u8], value: Vec<u8>) {
        self.0.out().put(key, value);
    }
    fn del(&mut self, key: &[u8]) {
        self.0.out().del(key);
    }
    fn release(&mut self, pos: u64, len: u64) {
        self.0.out().release(pos, len);
    }
}

pub struct EngineLog {
    pub engine: Engine,
    pub dir: PathBuf,
    /// Removes `dir` once the engine is closed.
    pub temporary: bool,
}

impl Log for EngineLog {
    type Stage = EngineStage;

    fn stage(&self) -> EngineStage {
        EngineStage(self.engine.stage())
    }

    fn next(stage: &EngineStage) -> u64 {
        stage.0.next()
    }

    fn commit(&self, record: Vec<u8>, stage: EngineStage) -> Result<(), String> {
        self.engine
            .commit_staged_wait(record, stage.0)
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    fn read<T>(&self, f: impl FnOnce(&dyn Keys) -> T) -> T {
        self.engine.view(|v| f(&ViewKeys(v)))
    }
}

impl Drop for EngineLog {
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
    },
    clean_bytes: 16 << 10,
};

/// A pool on threads, or simulated from a seed.
pub fn pool(seed: Option<u64>) -> Arc<Pool> {
    match seed {
        Some(s) => Pool::simulated(64 << 10, 256 << 10, 2, 2, s),
        None => Pool::new(256 << 10, 1 << 20, 4, 1, 2, 2),
    }
}

pub fn open_engine(dir: &Path, cfg: engine::Config, seed: Option<u64>) -> Result<Engine, String> {
    Engine::open(dir, cfg, pool(seed), Arc::new(StoreDeriver), &Unlock::Plain).map_err(|e| e.to_string())
}

pub fn open_at(dir: &Path, cfg: engine::Config, seed: Option<u64>, temporary: bool) -> EngineLog {
    EngineLog {
        engine: open_engine(dir, cfg, seed).unwrap(),
        dir: dir.to_path_buf(),
        temporary,
    }
}

/// A new, empty store in a directory of its own, removed when it closes.
pub fn fresh(run: Rc<dyn Run>, config: Config, seed: Option<u64>) -> DurableStore<EngineLog> {
    let dir = temp_dir("suite");
    DurableStore::open(open_at(&dir, SMALL, seed, true), run, config).unwrap()
}
