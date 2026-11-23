//! Memory stays bounded by the engine's constants whatever the data: records in commits of every size,
//! cleaned, scrubbed and read, never take more at their peak than the pool's buffers and cache and what the
//! engine's writers and readers hold at once.
//!
//! Alone in its binary, so the allocation count it reads is the engine's.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use st_core_engine::engine::{Config, Deriver, Engine, Out, RecordAt, Records, View};
use st_core_engine::keyspace::KsConfig;
use st_core_engine::keyspace::pool::Pool;
use st_core_engine::log::LogConfig;
use st_core_engine::memory::{Counting, committed};
use st_core_engine::unlock::Unlock;
use st_core_engine::varint::{get_uvarint, put_uvarint};

#[global_allocator]
static ALLOCATOR: Counting<std::alloc::System> = Counting(std::alloc::System);

/// Sets keys; a key's previous record is released.
struct Sets;

impl Deriver for Sets {
    fn derive(&self, _: RecordAt, records: &mut Records, view: &View, out: &mut Out) -> Result<(), String> {
        while let Some(pos) = records.next_record().map_err(|e| e.to_string())? {
            let record = records.rest().map_err(|e| e.to_string())?;
            Sets::one(pos, &record, view, out)?;
        }
        Ok(())
    }
}

impl Sets {
    fn one(pos: u64, record: &[u8], view: &View, out: &mut Out) -> Result<(), String> {
        let key = &record[..8];
        let mut h = b"h".to_vec();
        h.extend_from_slice(key);
        if let Some(b) = view.get(&h).map_err(|e| e.to_string())? {
            let mut at = 0;
            let p = get_uvarint(&b, &mut at).map_err(|_| "a holder")?;
            let l = get_uvarint(&b, &mut at).map_err(|_| "a holder")?;
            out.release(p, l, 0);
        }
        let mut v = b"v".to_vec();
        v.extend_from_slice(key);
        out.put(&v, record[8..].to_vec());
        let mut held = Vec::new();
        put_uvarint(&mut held, pos);
        put_uvarint(&mut held, record.len() as u64);
        out.put(&h, held);
        Ok(())
    }
}

fn record(i: u64, keys: u64) -> Vec<u8> {
    let k = i.wrapping_mul(0x9e37_79b9_7f4a_7c15) % keys;
    let mut r = k.to_be_bytes().to_vec();
    r.extend(std::iter::repeat_n(i as u8, 24 + (i % 40) as usize));
    r
}

const CFG: Config = Config {
    log: LogConfig {
        block_size: 4096,
        file_target: 1 << 20,
    },
    ks: KsConfig {
        log_bytes: 512 << 10,
        fan_in: 4,
        block_size: 4096,
        bits_per_key: 10,
        max_frozen: 2,
        prefix: None,
    },
    clean_bytes: 256 << 10,
};

/// The peak of memory allocated above what was allocated before, over a workload of `n` records.
fn peak(dir: &Path, n: u64) -> usize {
    let _ = std::fs::remove_dir_all(dir);
    let base = committed();
    let top = Arc::new(AtomicUsize::new(base));
    let stop = Arc::new(AtomicBool::new(false));
    let sampler = {
        let (top, stop) = (top.clone(), stop.clone());
        std::thread::spawn(move || {
            while !stop.load(Ordering::Relaxed) {
                top.fetch_max(committed(), Ordering::Relaxed);
                std::thread::sleep(std::time::Duration::from_micros(200));
            }
        })
    };
    {
        let pool = Pool::new(BUFFER, CACHE, 4, 1, 2, 2);
        let e = Engine::open(dir, CFG, pool, Arc::new(Sets), &Unlock::Plain).unwrap();
        let keys = n / 4;
        let mut i = 0;
        while i < n / 2 {
            let batch: Vec<Vec<u8>> = (i..i + 1 + i % 7).map(|j| record(j, keys)).collect();
            i += batch.len() as u64;
            e.commit_wait(batch).unwrap();
        }
        let (tx, rx) = std::sync::mpsc::channel();
        e.commit((i..n).map(move |j| record(j, keys)), move |r| tx.send(r).unwrap());
        let range = rx.recv().unwrap().unwrap();
        assert_eq!(range.end, n + 1);
        e.clean().unwrap();
        assert!(e.scrub_wait().unwrap().damaged.is_empty());
        for j in (0..n).step_by(97) {
            let k = j.wrapping_mul(0x9e37_79b9_7f4a_7c15) % keys;
            let mut v = b"v".to_vec();
            v.extend_from_slice(&k.to_be_bytes());
            assert!(e.view(|v_| v_.get(&v)).unwrap().is_some());
        }
        let mut from = 0;
        loop {
            let page = e.after(from, 500).unwrap();
            let Some(&(p, _)) = page.last() else { break };
            from = p;
        }
    }
    stop.store(true, Ordering::Relaxed);
    sampler.join().unwrap();
    let _ = std::fs::remove_dir_all(dir);
    top.load(Ordering::Relaxed).saturating_sub(base)
}

const BUFFER: usize = 256 << 10;
const CACHE: usize = 256 << 10;

/// The pool's two buffers' worth and its cache, and 6 MiB: a 1 MiB write buffer for each of the pool's two
/// merges, the flush and a spill, the log's 1 MiB write chunk and read window, cleaning's batches, and the
/// blocks every open run and iterator holds.
const BOUND: usize = 2 * BUFFER + CACHE + (6 << 20);

#[test]
fn memory_at_its_peak_stays_within_the_engine_s_constants_whatever_the_records_held() {
    let dir = st_test_run_root::run_root().join(format!("st-core-engine-memory-{}", std::process::id()));
    let n = std::env::var("ST_MEMORY_RECORDS")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(100_000);
    for records in [n / 4, n] {
        let p = peak(&dir, records);
        eprintln!("{records} records: {p} bytes above the start at the peak");
        assert!(p <= BOUND, "{records} records took {p} bytes at the peak, past {BOUND}");
    }
}
