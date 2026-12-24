//! Times what writes runs: `runs <flush|bulk|live|open> <dir> [entries]`, on synthetic records. `open` opens what `bulk`
//! or `live` left. Each prints one line of JSON.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use st_engine::keyspace::pool::Pool;
use st_engine::keyspace::run::Run;
use st_engine::keyspace::val::Val;
use st_engine::keyspace::{Hooks, Keyspace, KsResult, Mem};
use st_engine::log::format::{Record, Value, kind_by_name};
use st_engine::store::kinds::key;
use st_engine::store::{Reads, Store, StoreConfig};

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
}

struct NoHooks;

impl Hooks for NoHooks {
    fn flush_extra(&self, _: &Keyspace, _: &Mem, _: &[Arc<Run>]) -> KsResult<Vec<(Vec<u8>, Val)>> {
        Ok(Vec::new())
    }
    fn flushed(&self, _: &Keyspace) {}
    fn died(&self, why: &str) {
        panic!("{why}");
    }
}

fn set(id: u64, k: u64) -> Record {
    let bytes = Value::Bytes(id.to_le_bytes().to_vec());
    Record::new(kind_by_name("testSet").unwrap(), vec![Value::Id(id), Value::UInt(k), bytes]).unwrap()
}

fn peak_mb() -> f64 {
    let status = std::fs::read_to_string("/proc/self/status").unwrap();
    let line = status.lines().find_map(|l| l.strip_prefix("VmHWM:")).unwrap();
    line.trim().trim_end_matches(" kB").trim().parse::<f64>().unwrap() / 1024.0
}

fn mb(dir: &Path) -> f64 {
    let files = std::fs::read_dir(dir).unwrap();
    let bytes: u64 = files.map(|e| e.unwrap().metadata().unwrap()).filter(|m| m.is_file()).map(|m| m.len()).sum();
    bytes as f64 / 1e6
}

fn ms(d: Duration) -> f64 {
    d.as_secs_f64() * 1e3
}

/// The middle, the slowest hundredth and the slowest, in µs.
fn spread(mut times: Vec<Duration>) -> String {
    times.sort_unstable();
    let at = |q: f64| ms(times[((times.len() - 1) as f64 * q) as usize]) * 1e3;
    format!("[{:.1},{:.1},{:.1}]", at(0.5), at(0.99), at(1.0))
}

/// Four flushes and the merge of what they wrote, twice.
fn flush(dir: &Path, entries: u64) {
    let cfg = StoreConfig::default().ks;
    let ks = Keyspace::open(dir, cfg, Pool::new(usize::MAX / 4, 64 << 20, 4, 1, 2, 2)).unwrap();
    ks.start(Box::new(NoHooks)).unwrap();
    let mut rng = Rng(1);
    let (mut flushes, mut merges) = (Vec::new(), Vec::new());
    for round in 0..8 {
        let batch = (0..entries).map(|_| {
            let value = (0..5).flat_map(|_| rng.next().to_le_bytes()).collect();
            (key::id(key::TEST_SET, rng.next()), Val::Put(value))
        });
        ks.insert(batch.collect::<Vec<_>>(), None);
        let started = Instant::now();
        ks.freeze_at(round + 1);
        ks.wait_flushed().unwrap();
        flushes.push(started.elapsed());
        if round % 4 == 3 {
            let started = Instant::now();
            ks.wait_merged();
            merges.push(started.elapsed());
        }
    }
    let s = ks.stats();
    assert!(s.merges >= 2, "{s:?}");
    flushes.sort_unstable();
    println!(
        "{{\"mode\":\"flush\",\"flush_ms\":{:.0},\"flush_mb\":{:.1},\"merge_ms\":{:.0},\"merge_mb\":{:.1},\"runs_mb\":{:.1},\"dir_mb\":{:.1},\"peak_mb\":{:.0}}}",
        ms(flushes[4]),
        s.flush_bytes as f64 / 8e6,
        ms(merges.iter().sum()),
        s.merge_bytes as f64 / 1e6,
        s.run_bytes as f64 / 1e6,
        mb(dir),
        peak_mb()
    );
    ks.stop();
}

fn bulk(dir: &Path, entries: u64) {
    let s = Store::open(dir, StoreConfig::default()).unwrap();
    s.wait_ready().unwrap();
    let mut l = s.loader().unwrap();
    l.add((0..entries).map(|id| set(id, Rng(id).next() % (1 << 32)))).unwrap();
    let st = l.finish().unwrap();
    let us = |us: u64| us as f64 / 1e3;
    println!(
        "{{\"mode\":\"bulk\",\"total_ms\":{:.0},\"merge_ms\":{:.0},\"install_ms\":{:.1},\"run_mb\":{:.1},\"dir_mb\":{:.1},\"peak_mb\":{:.0}}}",
        us(st.total_micros),
        us(st.merge_micros),
        us(st.install_micros),
        st.run_bytes as f64 / 1e6,
        mb(&dir.join("runs")),
        peak_mb()
    );
    s.close();
}

/// Single saves and reads while other commits make the store flush and merge all the time.
fn live(dir: &Path, entries: u64) {
    let s = Arc::new(Store::open(dir, StoreConfig::default()).unwrap());
    s.wait_ready().unwrap();
    s.commit_wait((0..1000).map(|id| set(id, id)).collect()).unwrap();
    let done = Arc::new(AtomicBool::new(false));
    let timed = |f: fn(&Store, &mut Rng)| {
        let (s, done) = (s.clone(), done.clone());
        std::thread::spawn(move || {
            let (mut rng, mut times) = (Rng(9), Vec::new());
            while !done.load(Ordering::Relaxed) {
                let started = Instant::now();
                f(&s, &mut rng);
                times.push(started.elapsed());
                std::thread::sleep(Duration::from_micros(500));
            }
            times
        })
    };
    let saves = timed(|s, rng| drop(s.commit_wait(vec![set(rng.next() % 1000, 1)]).unwrap()));
    let reads = timed(|s, rng| {
        let id = rng.next() % 1000;
        assert!(s.get(&key::id(key::TEST_SET, id)).unwrap().is_some());
    });
    let started = Instant::now();
    for at in (1000..entries).step_by(1000) {
        s.commit((at..at + 1000).map(|id| set(id, Rng(id).next() % (1 << 32))).collect(), Box::new(|r| drop(r.unwrap())));
        if at % 8000 == 0 {
            s.commit_wait(vec![set(0, 0)]).unwrap();
        }
    }
    let load = started.elapsed();
    done.store(true, Ordering::Relaxed);
    let (saves, reads) = (saves.join().unwrap(), reads.join().unwrap());
    let ks = s.stats().ks;
    println!(
        "{{\"mode\":\"live\",\"load_ms\":{:.0},\"flushes\":{},\"merges\":{},\"save_us\":{},\"read_us\":{},\"peak_mb\":{:.0}}}",
        ms(load),
        ks.flushes,
        ks.merges,
        spread(saves),
        spread(reads),
        peak_mb()
    );
    s.close();
}

fn open(dir: &Path) {
    let mut times: Vec<Duration> = (0..20)
        .map(|_| {
            let started = Instant::now();
            let s = Store::open(dir, StoreConfig::default()).unwrap();
            let opened = started.elapsed();
            s.wait_ready().unwrap();
            s.close();
            opened
        })
        .collect();
    times.sort_unstable();
    println!("{{\"mode\":\"open\",\"open_ms\":{:.2},\"peak_mb\":{:.0}}}", ms(times[10]), peak_mb());
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let dir = Path::new(&args[2]);
    let entries = args.get(3).map_or(500_000, |n| n.parse().unwrap());
    match args[1].as_str() {
        "flush" => flush(dir, entries),
        "bulk" => bulk(dir, entries),
        "live" => live(dir, entries),
        "open" => open(dir),
        mode => panic!("no mode {mode}"),
    }
}
