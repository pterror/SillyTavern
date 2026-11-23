use std::collections::BTreeMap;
use std::sync::atomic::AtomicU64;

use super::val::{counter_bytes, put_u64};
use super::*;

fn plain() -> Arc<Seal> {
    Arc::new(Seal::plain())
}

pub fn temp_dir(name: &str) -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    let dir = st_test_run_root::run_root().join(format!(
        "st-engine-ks-{}-{name}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&dir);
    dir
}

const SMALL: KsConfig = KsConfig {
    log_bytes: u64::MAX,
    fan_in: 3,
    block_size: 256,
    bits_per_key: 10,
    max_frozen: 2,
    prefix: None,
};

fn small_pool() -> Arc<Pool> {
    Pool::new(16 << 10, 64 << 10, 4, 1, 2, 2)
}

struct NoHooks;

impl Hooks for NoHooks {
    fn flushed(&self, _: &Keyspace) {}
}

fn open_with(dir: &Path, cfg: KsConfig) -> Arc<Keyspace> {
    let ks = Keyspace::open(dir, cfg, small_pool(), plain()).unwrap();
    ks.start(Box::new(NoHooks)).unwrap();
    ks
}

fn open(dir: &Path) -> Arc<Keyspace> {
    open_with(dir, SMALL)
}

/// Opened with merges stopped, so its runs stay as flushes leave them.
fn open_unmerged(dir: &Path, cfg: KsConfig) -> Arc<Keyspace> {
    let ks = Keyspace::open(dir, cfg, small_pool(), plain()).unwrap();
    ks.merges_stopped.store(true, Ordering::Release);
    ks.start(Box::new(NoHooks)).unwrap();
    ks
}

fn key(i: u64) -> Vec<u8> {
    let mut k = vec![7];
    put_u64(&mut k, i);
    k
}

fn wait_for_room(pool: &Pool) {
    loop {
        let (active, frozen) = pool.buffered();
        if active + frozen < 2 * pool.buffer_bytes as u64 {
            return;
        }
        pool.request_room();
        if pool.exec.is_simulated() {
            assert!(pool.exec.pump(), "no room and no step queued to make some");
        } else {
            std::thread::sleep(std::time::Duration::from_micros(100));
        }
    }
}

fn load(ks: &Keyspace, n: u64, model: &mut BTreeMap<Vec<u8>, Vec<u8>>, end: &mut u64) {
    for i in 0..n {
        let k = key(i * 7919 % 2000);
        let (v, m) = match i % 5 {
            0 => (Val::Del, None),
            1 => match model.get(&k) {
                Some(b) if val::counter_value(b).is_none() => {
                    let b = i.to_le_bytes().to_vec();
                    (Val::Put(b.clone()), Some(b))
                }
                other => {
                    let base = other.and_then(|b| val::counter_value(b)).unwrap_or(0);
                    (Val::Add(3), Some(counter_bytes(base + 3)))
                }
            },
            _ => {
                let b = format!("value {i} {}", "x".repeat((i % 40) as usize)).into_bytes();
                (Val::Put(b.clone()), Some(b))
            }
        };
        match m {
            Some(b) => model.insert(k.clone(), b),
            None => model.remove(&k),
        };
        *end += 1;
        wait_for_room(ks.pool());
        ks.insert([(k, v)], Some((*end, 1)));
    }
}

fn check(ks: &Keyspace, model: &BTreeMap<Vec<u8>, Vec<u8>>) {
    for i in 0..2000 {
        assert_eq!(
            ks.get(&key(i)).unwrap().as_ref(),
            model.get(&key(i)),
            "key {i}"
        );
    }
    let all = ks.scan(&key(0), &[8], usize::MAX).unwrap();
    let expect: Vec<(Vec<u8>, Vec<u8>)> = model.clone().into_iter().collect();
    assert_eq!(all, expect);
    for i in (0..2000).step_by(97) {
        let page = ks.scan(&key(i), &[8], 10).unwrap();
        let expect: Vec<_> = model
            .range(key(i)..)
            .take(10)
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        assert_eq!(page, expect, "page from {i}");
        let rev: Vec<_> = ks
            .scan_vals_rev(&key(0), &key(i), 10)
            .unwrap()
            .into_iter()
            .map(|(k, v)| {
                let b = v.into_bytes(&k);
                (k, b)
            })
            .collect();
        let expect: Vec<_> = model
            .range(..key(i))
            .rev()
            .take(10)
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        assert_eq!(rev, expect, "page down from {i}");
        let snap: Vec<_> = ks
            .snapshot()
            .scan_vals_rev(&key(i), &[8], 7)
            .unwrap()
            .into_iter()
            .map(|(k, v)| {
                let b = v.into_bytes(&k);
                (k, b)
            })
            .collect();
        let expect: Vec<_> = model
            .range(key(i)..)
            .rev()
            .take(7)
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        assert_eq!(snap, expect, "snapshot page down to {i}");
    }
    let all: Vec<_> = ks
        .scan_vals_rev(&key(0), &[8], usize::MAX)
        .unwrap()
        .into_iter()
        .map(|(k, v)| {
            let b = v.into_bytes(&k);
            (k, b)
        })
        .collect();
    let expect: Vec<_> = model.clone().into_iter().rev().collect();
    assert_eq!(all, expect);
}

#[test]
fn reads_merge_buffers_and_runs_through_flushes_and_merges() {
    let dir = temp_dir("rw");
    let ks = open(&dir);
    let mut model = BTreeMap::new();
    let mut end = 0;
    for _ in 0..6 {
        load(&ks, 3000, &mut model, &mut end);
        check(&ks, &model);
    }
    ks.freeze_at(end);
    ks.wait_flushed().unwrap();
    ks.wait_merged();
    let s = ks.stats();
    assert!(s.flushes > 10 && s.merges > 3, "{s:?}");
    assert!(s.runs < 12, "{s:?}");
    check(&ks, &model);
    assert_eq!(ks.covered(), end);
    ks.stop();
    drop(ks);
    let ks = open(&dir);
    assert_eq!(ks.covered(), end);
    check(&ks, &model);
    drop(ks);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_merge_runs_as_many_steps_reads_see_through_it_and_a_stop_part_way_leaves_nothing() {
    let dir = temp_dir("steps");
    // Simulated, so no step runs but those this test runs: it stops a merge between two of its steps.
    let ks = Keyspace::open(&dir, SMALL, Pool::simulated(16 << 10, 64 << 10, 4, 1, 1), plain()).unwrap();
    ks.start(Box::new(NoHooks)).unwrap();
    let mut model = BTreeMap::new();
    let mut end = 0;
    let mut seen = false;
    for _ in 0..40 {
        load(&ks, 1500, &mut model, &mut end);
        ks.freeze_at(end);
        ks.wait_flushed().unwrap();
        while ks.merge_step() {
            if !ks.merging.lock().unwrap().is_empty() {
                seen = true;
                break;
            }
        }
        if seen {
            check(&ks, &model);
            break;
        }
    }
    assert!(seen, "no merge was under way between steps");
    ks.stop();
    assert!(ks.merging.lock().unwrap().is_empty());
    drop(ks);
    let tmps = fs::read_dir(&dir)
        .unwrap()
        .filter(|e| {
            e.as_ref()
                .unwrap()
                .file_name()
                .to_string_lossy()
                .ends_with(".tmp")
        })
        .count();
    assert_eq!(tmps, 0, "a stopped merge left its partial run");
    let ks = open(&dir);
    assert_eq!(ks.covered(), end);
    check(&ks, &model);
    ks.wait_merged();
    check(&ks, &model);
    drop(ks);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn runs_left_over_from_a_merge_and_unfinished_runs_are_removed_on_open() {
    let dir = temp_dir("leftover");
    let ks = open(&dir);
    let mut model = BTreeMap::new();
    let mut end = 0;
    load(&ks, 3000, &mut model, &mut end);
    ks.freeze_at(end);
    ks.wait_flushed().unwrap();
    ks.wait_merged();
    let runs: Vec<(u64, u64)> = ks.version().runs.iter().map(|r| (r.lo, r.hi)).collect();
    ks.stop();
    drop(ks);
    let (lo, hi) = *runs.iter().find(|(lo, hi)| hi > lo).unwrap();
    for i in lo..=hi {
        fs::write(dir.join(run_name(i, i)), b"anything").unwrap();
    }
    fs::write(
        dir.join("run-0000000000000009-0000000000000009.tmp"),
        b"half",
    )
    .unwrap();
    let ks = open_unmerged(&dir, SMALL);
    check(&ks, &model);
    let mut names: Vec<String> = fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    let mut expect: Vec<String> = runs.iter().map(|&(lo, hi)| run_name(lo, hi)).collect();
    expect.sort();
    assert_eq!(names, expect);
    drop(ks);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_missing_or_damaged_run_refuses_to_open() {
    let dir = temp_dir("damaged");
    let ks = open_unmerged(&dir, SMALL);
    let mut model = BTreeMap::new();
    let mut end = 0;
    load(&ks, 1500, &mut model, &mut end);
    ks.freeze_at(end);
    ks.wait_flushed().unwrap();
    ks.stop();
    drop(ks);
    let mut names: Vec<PathBuf> = fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    names.sort();
    assert!(names.len() >= 3);
    let original = fs::read(&names[0]).unwrap();
    for i in [original.len() - 10, original.len() - 70] {
        let mut d = original.clone();
        d[i] ^= 1;
        fs::write(&names[0], &d).unwrap();
        assert!(
            matches!(
                Keyspace::open(&dir, SMALL, small_pool(), plain()),
                Err(KsError::Corrupt { .. })
            ),
            "byte {i}"
        );
    }
    let mut d = original.clone();
    d[original.len() / 3] ^= 1;
    fs::write(&names[0], &d).unwrap();
    let ks = Keyspace::open(&dir, SMALL, small_pool(), plain()).unwrap();
    let r = (0..2000).try_for_each(|i| ks.get(&key(i)).map(drop));
    assert!(matches!(r, Err(KsError::Corrupt { .. })));
    drop(ks);
    fs::write(&names[0], &original).unwrap();
    fs::remove_file(&names[1]).unwrap();
    let err = Keyspace::open(&dir, SMALL, small_pool(), plain()).err().unwrap();
    assert!(err.to_string().contains("are in no run"), "{err}");
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn keyspaces_sharing_a_pool_stay_within_its_budget_together() {
    let pool = Pool::new(16 << 10, 64 << 10, 4, 1, 2, 2);
    let dirs: Vec<PathBuf> = (0..8).map(|i| temp_dir(&format!("pool{i}"))).collect();
    let all: Vec<Arc<Keyspace>> = dirs
        .iter()
        .map(|d| {
            let ks = Keyspace::open(d, SMALL, pool.clone(), plain()).unwrap();
            ks.start(Box::new(NoHooks)).unwrap();
            ks
        })
        .collect();
    let mut models = vec![BTreeMap::new(); all.len()];
    let mut ends = vec![0; all.len()];
    let mut peak = 0;
    for round in 0..40 {
        for (i, ks) in all.iter().enumerate() {
            load(
                ks,
                20 + (i as u64 * 37 + round) % 200,
                &mut models[i],
                &mut ends[i],
            );
            let (active, frozen) = pool.buffered();
            peak = peak.max(active + frozen);
        }
    }
    assert!(peak <= 2 * (16 << 10) + 64 * 1024, "peak {peak}");
    for (ks, model) in all.iter().zip(&models) {
        check(ks, model);
        assert!(ks.stats().flushes > 0);
    }
    for ks in &all {
        ks.stop();
    }
    drop(all);
    assert_eq!(pool.buffered(), (0, 0));
    for d in dirs {
        fs::remove_dir_all(d).unwrap();
    }
}

#[test]
fn a_range_estimate_reads_few_blocks_and_comes_near_the_count() {
    let dir = temp_dir("estimate");
    let ks = open_unmerged(
        &dir,
        KsConfig {
            block_size: 4096,
            ..SMALL
        },
    );
    let n = 40_000u64;
    let mut end = 0;
    for i in 0..n {
        end += 1;
        wait_for_room(ks.pool());
        ks.insert([(key(i * 7919 % n), Val::Put(vec![1; 9]))], Some((end, 1)));
    }
    ks.freeze_at(end);
    ks.wait_flushed().unwrap();
    for i in n..n + 500 {
        end += 1;
        ks.insert([(key(i), Val::Put(vec![1; 9]))], Some((end, 1)));
    }
    assert!(ks.stats().runs > 1);
    for (a, b) in [
        (0, n + 500),
        (100, 101),
        (1000, 1300),
        (5000, 21_000),
        (39_000, 40_200),
        (n + 600, n + 700),
    ] {
        let exact = (b.min(n + 500) - a.min(n + 500)) as f64;
        let blocks = ks.stats().blocks;
        let est = ks.estimate(&key(a), &key(b)).unwrap();
        let read = ks.stats().blocks - blocks;
        assert!(
            (est - exact).abs() <= exact * 0.05 + 10.0,
            "[{a}, {b}): {est} for {exact}"
        );
        assert!(read <= 4 * 6 * ks.stats().runs, "[{a}, {b}): {read} blocks");
        assert_eq!(ks.snapshot().estimate(&key(a), &key(b)).unwrap(), est);
    }
    ks.stop();
    drop(ks);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_narrow_page_down_reads_few_blocks_in_each_run() {
    let dir = temp_dir("rev-bound");
    let ks = open_unmerged(
        &dir,
        KsConfig {
            block_size: 4096,
            ..SMALL
        },
    );
    let n = 20_000u64;
    let mut model = BTreeMap::new();
    let mut end = 0;
    for i in 0..n {
        let k = key(2 * (i * 7919 % n));
        end += 1;
        wait_for_room(ks.pool());
        ks.insert([(k.clone(), Val::Put(vec![2; 9]))], Some((end, 1)));
        model.insert(k, vec![2; 9]);
    }
    ks.freeze_at(end);
    ks.wait_flushed().unwrap();
    let runs = ks.stats().runs;
    assert!(runs > 1);
    for a in (0..2 * n).step_by(997) {
        for (lo, hi, limit) in [(a, a + 1, 1), (a, a + 6, 2), (a + 1, a + 2, 1), (a, a + 40, usize::MAX)] {
            let blocks = ks.stats().blocks;
            let got: Vec<_> = ks
                .scan_vals_rev(&key(lo), &key(hi), limit)
                .unwrap()
                .into_iter()
                .map(|(k, v)| {
                    let b = v.into_bytes(&k);
                    (k, b)
                })
                .collect();
            let read = ks.stats().blocks - blocks;
            let expect: Vec<_> = model
                .range(key(lo)..key(hi))
                .rev()
                .take(limit)
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            assert_eq!(got, expect, "[{lo}, {hi})");
            assert!(read <= 4 * runs, "[{lo}, {hi}): {read} blocks over {runs} runs");
        }
    }
    ks.stop();
    drop(ks);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn sorted_reads_give_each_key_what_a_read_of_it_gives() {
    let dir = temp_dir("sorted");
    let ks = open(&dir);
    let mut model = BTreeMap::new();
    let mut end = 0;
    for round in 0..4 {
        load(&ks, 3000, &mut model, &mut end);
        if round == 2 {
            ks.freeze_at(end);
            ks.wait_flushed().unwrap();
        }
        let keys: Vec<Vec<u8>> = (0..2100).step_by(3).map(key).collect();
        let refs: Vec<&[u8]> = keys.iter().map(Vec::as_slice).collect();
        let together = ks.values_sorted(&refs).unwrap();
        let snap = ks.snapshot().values_sorted(&refs).unwrap();
        for (i, k) in keys.iter().enumerate() {
            let one = val::fold(k, ks.values(k).unwrap()).and_then(|v| v.resolved(k));
            assert_eq!(
                val::fold(k, together[i].clone()).and_then(|v| v.resolved(k)),
                one,
                "key {i}"
            );
            assert_eq!(
                val::fold(k, snap[i].clone()).and_then(|v| v.resolved(k)),
                one,
                "snapshot key {i}"
            );
            assert_eq!(one.as_ref(), model.get(k));
        }
    }
    ks.stop();
    drop(ks);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn an_older_buffers_page_reaches_past_the_entries_a_newer_buffer_hides() {
    let mut older = Mem::default();
    let mut newer = Mem::default();
    for i in [1, 2] {
        older.insert(&key(i), Val::Put(vec![i as u8]), 1, &mem::Readers(&[]));
    }
    newer.insert(&key(2), Val::Del, 2, &mem::Readers(&[]));
    let (start, end) = (key(0), key(9));
    let dir = temp_dir("hidden");
    let ks = open(&dir);
    let layers = [Layer::Own(&newer), Layer::Own(&older)];
    for rev in [false, true] {
        let found = read::scan(&ks, &layers, &start, &end, 1, rev).unwrap();
        assert_eq!(found, vec![(key(1), Val::Put(vec![1]))], "rev {rev}");
    }
    ks.stop();
    drop(ks);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn a_seek_ahead_lands_where_a_fresh_iterator_starts() {
    use run::{Merge, Run, RunIter, RunWriter, Source};
    let dir = temp_dir("seek");
    fs::create_dir_all(&dir).unwrap();
    let key = |i: u32| format!("k{i:06}").into_bytes();
    let mut runs = Vec::new();
    for (r, keep) in [|i: u32| i % 3 != 1, |i: u32| i % 3 != 2].into_iter().enumerate() {
        let path = dir.join(format!("{r}.run"));
        let mut w = RunWriter::create(&path, 256, 10, &plain()).unwrap();
        for i in (0..6000).filter(|&i| keep(i)) {
            w.add(&key(i), &val::Val::Add(1)).unwrap();
        }
        w.finish(0, 0, 0).unwrap();
        runs.push(Arc::new(Run::open(&path, 0, 0, &plain()).unwrap()));
    }
    for stride in [1u32, 2, 7, 40, 333, 2500] {
        let mut it = RunIter::new(runs[0].clone(), &key(0), None, None).unwrap();
        let mut m = Merge::new(
            runs.iter()
                .map(|r| -> Box<dyn Source> {
                    Box::new(RunIter::new(r.clone(), &key(0), None, None).unwrap())
                })
                .collect(),
        );
        let mut t = 0;
        while t < 6100 {
            let target = key(t);
            it.seek(&target).unwrap();
            let fresh = RunIter::new(runs[0].clone(), &target, None, None).unwrap();
            assert_eq!(it.key(), fresh.key(), "stride {stride} target {t}");
            m.seek(&target).unwrap();
            let want = (t..6000).next().map(key);
            assert_eq!(m.peek().map(<[u8]>::to_vec), want, "stride {stride} target {t}");
            if let Some((k, v)) = m.next_entry().unwrap() {
                assert_eq!(k, key(t));
                let both = t % 3 == 0;
                assert_eq!(v, val::Val::Add(if both { 2 } else { 1 }));
            }
            t += stride;
        }
        it.seek(&key(6100)).unwrap();
        assert_eq!(it.key(), None);
    }
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn added_maps_survive_flushes_merges_and_a_reopen() {
    let dir = temp_dir("addmap");
    let ks = open(&dir);
    let mut model: BTreeMap<Vec<u8>, BTreeMap<u32, u32>> = BTreeMap::new();
    let mut end = 0;
    let check = |ks: &Keyspace, model: &BTreeMap<Vec<u8>, BTreeMap<u32, u32>>| {
        for i in 0..40 {
            let k = key(i);
            let want: Vec<(u32, u32)> = model
                .get(&k)
                .map(|m| m.iter().map(|(&s, &n)| (s, n)).collect())
                .unwrap_or_default();
            let got = ks.get_val(&k).unwrap().and_then(|v| v.into_pairs(&k));
            assert_eq!(got.unwrap_or_default(), want, "key {i}");
            let bytes = ks.get(&k).unwrap();
            assert_eq!(
                bytes,
                (!want.is_empty()).then(|| val::map_bytes(&want)),
                "key {i}"
            );
        }
    };
    for round in 0..8u64 {
        for i in 0..1500u64 {
            let n = round * 1500 + i;
            let k = key(n * 7919 % 40);
            let slot = (n * 104729 % 64) as u32;
            let m = model.entry(k.clone()).or_default();
            let v = if n % 97 == 0 {
                m.clear();
                Val::Del
            } else {
                let have = m.get(&slot).copied().unwrap_or(0);
                let d: i32 = match (have, n % 3) {
                    (0, _) => (n % 4 + 1) as i32,
                    (h, 0) => -(h as i32),
                    (_, 1) => -1,
                    _ => 2,
                };
                let next = (i64::from(have) + i64::from(d)) as u32;
                if next == 0 {
                    m.remove(&slot);
                } else {
                    m.insert(slot, next);
                }
                Val::AddMap(vec![(slot, i64::from(d))])
            };
            end += 1;
            wait_for_room(ks.pool());
            ks.insert([(k, v)], Some((end, 1)));
        }
        check(&ks, &model);
        ks.freeze_at(end);
        ks.wait_flushed().unwrap();
    }
    ks.wait_merged();
    let s = ks.stats();
    assert!(s.merges > 0, "{s:?}");
    check(&ks, &model);
    ks.stop();
    drop(ks);
    let ks = open(&dir);
    check(&ks, &model);
    drop(ks);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn removed_maps_in_a_buffer_hide_a_runs_maps_past_a_page_in_every_scan() {
    let dir = temp_dir("removed-maps");
    let ks = open(&dir);
    let mut end = 0;
    for i in 0..40u64 {
        end += 1;
        ks.insert(
            [(key(i), Val::Put(val::map_bytes(&[(1, 1), (2, 1)])))],
            Some((end, 1)),
        );
    }
    ks.freeze_at(end);
    ks.wait_flushed().unwrap();
    let (lo, hi) = (key(0), key(40));
    let scans = |ks: &Keyspace, from: &[u8], to: &[u8], n: usize| {
        let names = |v: Vec<(Vec<u8>, Val)>| v.into_iter().map(|(k, _)| k).collect::<Vec<_>>();
        let snap = ks.snapshot();
        (
            names(ks.scan_vals(from, to, n).unwrap()),
            names(ks.scan_vals_rev(from, to, n).unwrap()),
            names(snap.scan_vals(from, to, n).unwrap()),
            names(snap.scan_vals_rev(from, to, n).unwrap()),
        )
    };
    for i in 0..40u64 {
        end += 1;
        ks.insert([(key(i), Val::Map(vec![(1, 0), (2, 0)]))], Some((end, 1)));
    }
    for n in [1, 3, 16, 100] {
        let (f, r, sf, sr) = scans(&ks, &lo, &hi, n);
        assert!(
            f.is_empty() && r.is_empty() && sf.is_empty() && sr.is_empty(),
            "{n}"
        );
    }
    for i in (0..40u64).step_by(5) {
        end += 1;
        ks.insert([(key(i), Val::Map(vec![(2, 3)]))], Some((end, 1)));
    }
    let live: Vec<Vec<u8>> = (0..40u64).step_by(5).map(key).collect();
    for n in [1, 2, 3, 7, 8, 100] {
        for from in [0u64, 1, 5, 17, 39] {
            let want: Vec<Vec<u8>> = live
                .iter()
                .filter(|k| **k >= key(from))
                .take(n)
                .cloned()
                .collect();
            let want_rev: Vec<Vec<u8>> = live
                .iter()
                .rev()
                .filter(|k| **k < key(from + 1))
                .take(n)
                .cloned()
                .collect();
            let (f, _, sf, _) = scans(&ks, &key(from), &hi, n);
            let (_, r, _, sr) = scans(&ks, &lo, &key(from + 1), n);
            assert_eq!(f, want, "forward {n} from {from}");
            assert_eq!(sf, want, "snapshot forward {n} from {from}");
            assert_eq!(r, want_rev, "reverse {n} to {from}");
            assert_eq!(sr, want_rev, "snapshot reverse {n} to {from}");
        }
    }
    ks.stop();
    drop(ks);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn a_scan_reads_on_past_a_buffers_cut_page_whatever_the_runs_hold_beyond_it() {
    for outside in [&[100u64][..], &[0, 1], &[0, 1, 100]] {
        let dir = temp_dir("short-page");
        let ks = open(&dir);
        let mut end = 0;
        for &i in outside {
            end += 1;
            ks.insert([(key(i), Val::Put(vec![1]))], Some((end, 1)));
        }
        ks.freeze_at(end);
        ks.wait_flushed().unwrap();
        let mut live = Vec::new();
        for i in 10..50u64 {
            end += 1;
            let v = if i % 2 == 0 {
                Val::Map(vec![(1, 0)])
            } else {
                live.push(key(i));
                Val::Map(vec![(2, 3)])
            };
            ks.insert([(key(i), v)], Some((end, 1)));
        }
        let names = |v: Vec<(Vec<u8>, Val)>| v.into_iter().map(|(k, _)| k).collect::<Vec<_>>();
        let (lo, hi) = (key(5), key(60));
        for n in [1, 2, 3, 4, 7, 8, 100] {
            for from in [5u64, 10, 11, 12, 30, 49] {
                let want: Vec<Vec<u8>> = live
                    .iter()
                    .filter(|k| **k >= key(from))
                    .take(n)
                    .cloned()
                    .collect();
                let want_rev: Vec<Vec<u8>> = live
                    .iter()
                    .rev()
                    .filter(|k| **k < key(from + 1))
                    .take(n)
                    .cloned()
                    .collect();
                let snap = ks.snapshot();
                let (f, sf) = (
                    names(ks.scan_vals(&key(from), &hi, n).unwrap()),
                    names(snap.scan_vals(&key(from), &hi, n).unwrap()),
                );
                let (r, sr) = (
                    names(ks.scan_vals_rev(&lo, &key(from + 1), n).unwrap()),
                    names(snap.scan_vals_rev(&lo, &key(from + 1), n).unwrap()),
                );
                let at = format!("{n} from {from}, run {outside:?}");
                assert_eq!(f, want, "forward {at}");
                assert_eq!(sf, want, "snapshot forward {at}");
                assert_eq!(r, want_rev, "reverse {at}");
                assert_eq!(sr, want_rev, "snapshot reverse {at}");
            }
        }
        ks.stop();
        drop(ks);
        let _ = fs::remove_dir_all(&dir);
    }
}

#[test]
fn a_scan_stops_at_a_cut_page_before_folding_a_key_an_older_buffer_holds_past_it() {
    let dir = temp_dir("fold-past-cut");
    let ks = open(&dir);
    let counts = |pairs: &[(u32, u64)]| Val::Put(val::count_bytes(pairs));
    let (gone_one, gone_two, held) = (key(1), key(2), key(5));
    ks.insert(
        [
            (gone_one.clone(), counts(&[(1, 1)])),
            (gone_two.clone(), counts(&[(1, 1)])),
            (held.clone(), counts(&[(5, 1)])),
        ],
        Some((3, 1)),
    );
    ks.freeze_at(3);
    ks.wait_flushed().unwrap();
    let mut older = Mem::default();
    let mut newer = Mem::default();
    for k in [&gone_one, &gone_two] {
        older.insert(k, Val::AddMap(vec![(1, -1)]), 4, &mem::Readers(&[]));
    }
    older.insert(&held, Val::AddMap(vec![(9, 1)]), 4, &mem::Readers(&[]));
    newer.insert(&held, Val::AddMap(vec![(9, -1)]), 5, &mem::Readers(&[]));
    let (start, end) = (key(0), key(9));
    let v = ks.version();
    let mut layers = vec![Layer::Own(&newer), Layer::Own(&older)];
    layers.extend(v.runs.iter().map(Layer::Run));
    let found = read::scan(&ks, &layers, &start, &end, 1, false).unwrap();
    let found: Vec<_> = found.into_iter().map(|(k, v)| { let c = v.into_counts(&k); (k, c) }).collect();
    assert_eq!(found, vec![(held.clone(), Some(vec![(5, 1)]))]);
    ks.stop();
    drop(ks);
    let _ = fs::remove_dir_all(&dir);
}

/// Merges everything into the bottom run, as `Engine::compact` does.
fn compact(ks: &Keyspace, end: u64) {
    ks.require_bottom(end);
    ks.freeze_at(end);
    ks.wait_flushed().unwrap();
    ks.wait_merged();
}

/// The tiers of the upper runs, oldest first, and whether their bytes stay below the bottom's over T - 1.
fn upper_tiers(ks: &Keyspace) -> (Vec<u32>, bool) {
    let t = ks.config().fan_in;
    let v = ks.version();
    let (bottom, upper) = v.runs.split_last().unwrap();
    let tiers = upper.iter().rev().map(|r| tier(r.hi - r.lo + 1, t)).collect();
    let bytes: u64 = upper.iter().map(|r| r.bytes).sum();
    (tiers, bytes * (t as u64 - 1) < bottom.bytes.max(1) || upper.is_empty())
}

#[test]
fn overwrites_settle_within_the_leveling_bound_of_what_a_merge_of_everything_keeps() {
    let dir = temp_dir("space");
    let ks = open_with(&dir, KsConfig { log_bytes: 3 << 10, ..SMALL });
    let t = SMALL.fan_in as u64;
    let mut model = BTreeMap::new();
    let mut end = 0;
    let mut settled = 0;
    for round in 0..60u64 {
        for i in 0..200u64 {
            let k = key(i);
            let v = format!("{round:04}-{i:04}-{}", "v".repeat(40)).into_bytes();
            model.insert(k.clone(), v.clone());
            end += 1;
            wait_for_room(ks.pool());
            ks.insert([(k, Val::Put(v))], Some((end, 64)));
        }
        if round % 7 != 6 {
            continue;
        }
        ks.freeze_at(end);
        ks.wait_flushed().unwrap();
        ks.wait_merged();
        let before = ks.stats();
        let (tiers, below) = upper_tiers(&ks);
        assert!(below, "round {round}: the upper runs outgrew the bottom: {before:?}");
        for w in tiers.windows(t as usize) {
            assert!(w.iter().any(|&x| x != w[0]), "round {round}: {t} runs of one tier left unmerged: {tiers:?}");
        }
        compact(&ks, end);
        let after = ks.stats();
        assert_eq!(after.runs, 1);
        // Each run beside the bottom carries its own index, filter, summary and footer, and a data block short
        // of full: at most three blocks beyond its entries.
        let overhead = before.runs * 3 * SMALL.block_size as u64;
        assert!(
            before.run_bytes <= after.run_bytes * t / (t - 1) + overhead,
            "round {round}: {} bytes in {} runs, {} once merged",
            before.run_bytes,
            before.runs,
            after.run_bytes
        );
        settled += 1;
    }
    assert!(settled >= 8 && ks.stats().merges > 20, "{:?}", ks.stats());
    check_all(&ks, &model);
    ks.stop();
    drop(ks);
    fs::remove_dir_all(&dir).unwrap();
}

fn check_all(ks: &Keyspace, model: &BTreeMap<Vec<u8>, Vec<u8>>) {
    let got = ks.scan(&[7], &[8], usize::MAX).unwrap();
    assert_eq!(got, model.clone().into_iter().collect::<Vec<_>>());
}

#[test]
fn a_read_faces_the_bottom_and_fewer_than_t_upper_runs_of_each_tier() {
    let dir = temp_dir("read-runs");
    let ks = open(&dir);
    let t = SMALL.fan_in;
    let mut model = BTreeMap::new();
    let mut end = 0;
    let mut most = 0;
    for round in 0..120u64 {
        let k = key(round * 7919 % 3000);
        let v = vec![round as u8; 20 + (round % 50) as usize];
        model.insert(k.clone(), v.clone());
        end += 1;
        ks.insert([(k, Val::Put(v))], Some((end, 1)));
        ks.freeze_at(end);
        ks.wait_flushed().unwrap();
        ks.wait_merged();
        let (tiers, below) = upper_tiers(&ks);
        assert!(below, "round {round}");
        let top = tiers.iter().copied().max().unwrap_or(0) as usize;
        for tier in 0..=top as u32 {
            let n = tiers.iter().filter(|&&x| x == tier).count();
            assert!(n < t, "round {round}: {n} upper runs of tier {tier}: {tiers:?}");
        }
        let runs = ks.stats().runs as usize;
        assert!(runs <= 1 + (t - 1) * (top + 1), "round {round}: {runs} runs");
        most = most.max(runs);
        let counts = ks.counts.blocks.load(Ordering::Relaxed);
        check_all(&ks, &model);
        assert!(ks.counts.blocks.load(Ordering::Relaxed) > counts);
    }
    assert!(most > 2, "the upper runs never held more than one");
    ks.stop();
    drop(ks);
    fs::remove_dir_all(&dir).unwrap();
}

/// Whether any run file in `dir` holds `needle`.
fn runs_hold(dir: &Path, needle: &[u8]) -> bool {
    fs::read_dir(dir).unwrap().any(|e| {
        let b = fs::read(e.unwrap().path()).unwrap();
        b.windows(needle.len()).any(|w| w == needle)
    })
}

#[test]
fn a_required_bottom_leaves_no_entry_of_a_deleted_key_in_any_run_file() {
    let dir = temp_dir("require");
    let ks = open(&dir);
    let gone = [&[7u8][..], b"a key nobody may keep"].concat();
    let secret: Vec<u8> = (0..64u64).map(|i| (i * 167 + 13) as u8 ^ 0x5a).collect();
    let mut model = BTreeMap::new();
    let mut end = 1;
    ks.insert([(gone.clone(), Val::Put(secret.clone()))], Some((end, 1)));
    for round in 0..6 {
        load(&ks, 500, &mut model, &mut end);
        if round % 2 == 0 {
            end += 1;
            ks.insert([(gone.clone(), Val::Put([&secret[..], &[round]].concat()))], Some((end, 1)));
        }
        ks.freeze_at(end);
        ks.wait_flushed().unwrap();
    }
    assert!(runs_hold(&dir, &secret) && runs_hold(&dir, &gone));
    end += 1;
    ks.insert([(gone.clone(), Val::Del)], Some((end, 1)));
    load(&ks, 50, &mut model, &mut end);
    ks.require_bottom(end);
    load(&ks, 50, &mut model, &mut end);
    ks.wait_merged();
    assert!(ks.version().runs.last().unwrap().covered >= end - 50);
    assert!(!runs_hold(&dir, &secret), "the deleted value is left in a run");
    assert!(!runs_hold(&dir, &gone), "the deleted key is left in a run");
    assert_eq!(ks.get(&gone).unwrap(), None);
    check(&ks, &model);
    ks.stop();
    drop(ks);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_merge_without_room_on_the_disk_waits_for_a_kick_without_stepping() {
    let dir = temp_dir("room");
    let pool = Pool::simulated(16 << 10, 64 << 10, 2, 1, 7);
    let ks = Keyspace::open(&dir, SMALL, pool.clone(), plain()).unwrap();
    ks.start(Box::new(NoHooks)).unwrap();
    ks.free.store(0, Ordering::Relaxed);
    let mut model = BTreeMap::new();
    let mut end = 0;
    for _ in 0..4 {
        load(&ks, 300, &mut model, &mut end);
        ks.freeze_at(end);
        ks.wait_flushed().unwrap();
    }
    pool.exec.run_until_quiet();
    let runs = ks.stats().runs;
    assert!(runs > 2 && ks.stats().merges == 0, "{:?}", ks.stats());
    assert!(ks.pick(&[]).is_some(), "a merge is due");
    ks.kick_merges();
    assert!(pool.exec.run_until_quiet() <= 1, "a merge short of room stepped again");
    assert!(ks.short_of_room.load(Ordering::Relaxed));
    ks.free.store(u64::MAX, Ordering::Relaxed);
    ks.wait_merged();
    assert!(ks.stats().merges > 0 && ks.stats().runs < runs, "{:?}", ks.stats());
    assert!(!ks.short_of_room.load(Ordering::Relaxed));
    check(&ks, &model);
    ks.stop();
    drop(ks);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_lone_run_of_deletions_is_kept_and_reopens() {
    let dir = temp_dir("lone");
    let ks = open(&dir);
    ks.insert((0..50).map(|i| (key(i), Val::Del)), Some((1, 1)));
    ks.freeze_at(1);
    ks.wait_flushed().unwrap();
    ks.wait_merged();
    assert_eq!(ks.stats().runs, 1);
    ks.stop();
    drop(ks);
    let ks = open(&dir);
    assert_eq!(ks.covered(), 1);
    assert!(ks.scan(&[7], &[8], usize::MAX).unwrap().is_empty());
    ks.stop();
    drop(ks);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_read_inside_one_prefix_reads_only_the_runs_holding_it() {
    let dir = temp_dir("prefix");
    let cfg = KsConfig {
        prefix: Some(Prefix {
            len: |k| match k {
                [7, n, ..] if *n > 0 => 1 + usize::from(*n),
                _ => 0,
            },
        }),
        ..SMALL
    };
    let ks = open_unmerged(&dir, cfg);
    let mut end = 0;
    for group in 1..7u64 {
        let mut entries: Vec<_> = (0..40).map(|i| (key(group << 8 | i), Val::Put(vec![group as u8; 20]))).collect();
        entries.push((key(1 << 40 | group), Val::Put(vec![0; 20])));
        end += 1;
        ks.insert(entries, Some((end, 1)));
        ks.freeze_at(end);
        ks.wait_flushed().unwrap();
    }
    assert_eq!(ks.stats().runs, 6);
    let blocks = |f: &dyn Fn()| {
        let before = ks.counts.blocks.load(Ordering::Relaxed);
        f();
        ks.counts.blocks.load(Ordering::Relaxed) - before
    };
    let wide = blocks(&|| assert_eq!(ks.scan(&key(1 << 8), &key(7 << 8), usize::MAX).unwrap().len(), 240));
    for group in 1..7u64 {
        let (s, e) = (key(group << 8), key((group + 1) << 8));
        let read = ks.scan(&s, &e, usize::MAX).unwrap();
        assert_eq!(read.len(), 40);
        assert!(read.iter().all(|(_, v)| v == &vec![group as u8; 20]));
        let rev = ks.scan_vals_rev(&s, &e, 3).unwrap();
        assert_eq!(rev.len(), 3);
        let one = blocks(&|| drop(ks.scan(&s, &e, usize::MAX).unwrap()));
        assert!(one * 3 < wide, "a read of one prefix read {one} blocks, of all six {wide}");
        assert_eq!(ks.get(&key(group << 8 | 5)).unwrap(), Some(vec![group as u8; 20]));
        assert_eq!(ks.get(&key(group << 8 | 50)).unwrap(), None);
    }
    assert_eq!(ks.scan(&key(9 << 8), &key(10 << 8), usize::MAX).unwrap(), vec![]);
    drop(ks);
    let ks = open_unmerged(&dir, cfg);
    assert_eq!(ks.scan(&key(2 << 8), &key(3 << 8), usize::MAX).unwrap().len(), 40);
    assert!(ks.stats().filter_bytes > 0);
    drop(ks);
    let _ = fs::remove_dir_all(&dir);
}
