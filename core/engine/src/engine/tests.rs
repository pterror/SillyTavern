use std::collections::BTreeMap;
use std::sync::atomic::AtomicU64;

use super::*;
use crate::keyspace::val::counter_value;
use crate::varint::{get_uvarint, put_uvarint};

pub fn temp_dir(name: &str) -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir().join(format!(
        "st-core-engine-{}-{name}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&dir);
    dir
}

pub const SMALL: Config = Config {
    log: LogConfig {
        block_size: 256,
        file_target: 4096,
    },
    ks: KsConfig {
        log_bytes: 2 << 10,
        fan_in: 2,
        block_size: 256,
        max_frozen: 1,
        prefix: None,
    },
    clean_bytes: 1024,
};

/// A toy store over the engine: records set, delete or add to keys, and each key remembers the record that
/// set it, so a record that no longer matters is released.
pub struct Toy;

pub fn set(key: &[u8], value: &[u8]) -> Vec<u8> {
    let mut r = vec![b'S', key.len() as u8];
    r.extend_from_slice(key);
    r.extend_from_slice(value);
    r
}

pub fn del(key: &[u8]) -> Vec<u8> {
    let mut r = vec![b'D', key.len() as u8];
    r.extend_from_slice(key);
    r
}

pub fn add(key: &[u8], n: i8) -> Vec<u8> {
    let mut r = vec![b'A', key.len() as u8];
    r.extend_from_slice(key);
    r.push(n as u8);
    r
}

pub fn bad() -> Vec<u8> {
    vec![b'X', 0]
}

fn prefixed(p: u8, key: &[u8]) -> Vec<u8> {
    let mut k = vec![p];
    k.extend_from_slice(key);
    k
}

pub fn value_key(key: &[u8]) -> Vec<u8> {
    prefixed(b'v', key)
}

pub fn counter_key(key: &[u8]) -> Vec<u8> {
    prefixed(b'c', key)
}

impl Toy {
    fn holder(view: &View, key: &[u8]) -> Result<Option<(u64, u64)>, String> {
        let Some(b) = view.get(&prefixed(b'h', key)).map_err(|e| e.to_string())? else {
            return Ok(None);
        };
        let mut at = 0;
        let pos = get_uvarint(&b, &mut at).map_err(|_| "a holder doesn't decode")?;
        let len = get_uvarint(&b, &mut at).map_err(|_| "a holder doesn't decode")?;
        Ok(Some((pos, len)))
    }
}

impl Deriver for Toy {
    fn derive(&self, pos: u64, record: &mut Record, view: &View, out: &mut Out) -> Result<(), String> {
        let record = &record.rest().map_err(|e| e.to_string())?[..];
        let (&op, rest) = record.split_first().ok_or("an empty record")?;
        let (&n, rest) = rest.split_first().ok_or("a record without a key")?;
        let (key, value) = rest.split_at_checked(n as usize).ok_or("a key longer than its record")?;
        let len = record.len() as u64;
        match op {
            b'S' | b'D' => {
                if let Some((p, l)) = Toy::holder(view, key)? {
                    out.release(p, l);
                }
                if op == b'S' {
                    out.put(&value_key(key), value.to_vec());
                    let mut h = Vec::new();
                    put_uvarint(&mut h, pos);
                    put_uvarint(&mut h, len);
                    out.put(&prefixed(b'h', key), h);
                } else {
                    out.del(&value_key(key));
                    out.del(&prefixed(b'h', key));
                    out.release(pos, len);
                }
            }
            b'A' => {
                out.add(&counter_key(key), i64::from(value[0] as i8));
                out.release(pos, len);
            }
            _ => return Err(format!("record {pos} isn't one the toy store knows")),
        }
        Ok(())
    }
}

pub fn small_pool(seed: Option<u64>) -> Arc<Pool> {
    match seed {
        Some(s) => Pool::simulated(16 << 10, 64 << 10, 2, 2, s),
        None => Pool::new(16 << 10, 64 << 10, 4, 1, 2, 2),
    }
}

pub fn open(dir: &Path, seed: Option<u64>) -> Engine {
    open_with(dir, seed, &Unlock::Plain)
}

pub fn open_with(dir: &Path, seed: Option<u64>, unlock: &Unlock) -> Engine {
    Engine::open(dir, SMALL, small_pool(seed), Arc::new(Toy), unlock).unwrap()
}

/// Encrypted with a key a keystore in memory holds, for tests that open a store often.
pub fn keystore() -> Unlock {
    Unlock::Keystore(Arc::new(crate::unlock::tests::Memory::default()))
}

/// What the toy store must read: values, counters, and the records not released by position.
#[derive(Default, Clone, PartialEq, Debug)]
pub struct Model {
    pub values: BTreeMap<Vec<u8>, Vec<u8>>,
    pub counters: BTreeMap<Vec<u8>, i64>,
    pub live: BTreeMap<u64, Vec<u8>>,
    holders: BTreeMap<Vec<u8>, u64>,
    pub next: u64,
}

impl Model {
    pub fn new() -> Model {
        Model {
            next: 1,
            ..Model::default()
        }
    }

    pub fn apply(&mut self, records: &[Vec<u8>]) {
        for r in records {
            let pos = self.next;
            self.next += 1;
            let key = r[2..2 + r[1] as usize].to_vec();
            self.live.insert(pos, r.clone());
            match r[0] {
                b'S' | b'D' => {
                    if let Some(p) = self.holders.remove(&key) {
                        self.live.remove(&p);
                    }
                    if r[0] == b'S' {
                        self.values.insert(key.clone(), r[2 + key.len()..].to_vec());
                        self.holders.insert(key, pos);
                    } else {
                        self.values.remove(&key);
                        self.live.remove(&pos);
                    }
                }
                _ => {
                    *self.counters.entry(key).or_default() += i64::from(r[2 + r[1] as usize] as i8);
                    self.live.remove(&pos);
                }
            }
        }
    }

    pub fn check(&self, e: &Engine, at: &str) {
        e.view(|v| {
            let got: BTreeMap<Vec<u8>, Vec<u8>> = v
                .scan(b"v", Some(b"w"), usize::MAX)
                .unwrap()
                .into_iter()
                .map(|(k, val)| (k[1..].to_vec(), val.into_bytes(&k)))
                .collect();
            assert_eq!(got, self.values, "{at}: values");
            for (k, n) in &self.counters {
                let got = v.get(&counter_key(k)).unwrap().and_then(|b| counter_value(&b));
                assert_eq!(got.unwrap_or(0), *n, "{at}: counter {k:?}");
            }
        });
        let got: BTreeMap<u64, Vec<u8>> = e.after(0, usize::MAX).unwrap().into_iter().collect();
        assert_eq!(got, self.live, "{at}: records after 0");
    }

    pub fn check_reads(&self, e: &Engine, rng: &mut Rng, at: &str) {
        for _ in 0..8 {
            let p = 1 + rng.below(self.next);
            assert_eq!(e.read(p).unwrap(), self.live.get(&p).cloned(), "{at}: read {p}");
        }
        let p = rng.below(self.next + 1);
        let limit = 1 + rng.below(6) as usize;
        let want: Vec<(u64, Vec<u8>)> = self
            .live
            .range(p + 1..)
            .take(limit)
            .map(|(p, r)| (*p, r.clone()))
            .collect();
        assert_eq!(e.after(p, limit).unwrap(), want, "{at}: after {p} limit {limit}");
    }
}

pub struct Rng(pub u64);

impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    pub fn below(&mut self, n: u64) -> u64 {
        self.next() % n.max(1)
    }
}

pub fn random_records(rng: &mut Rng, keys: u64, n: u64) -> Vec<Vec<u8>> {
    (0..n)
        .map(|_| {
            let key = format!("k{}", rng.below(keys)).into_bytes();
            match rng.below(10) {
                0 => del(&key),
                1 | 2 => add(&key, (rng.below(21) as i8) - 10),
                _ => {
                    let len = if rng.below(12) == 0 { 300 } else { rng.below(40) };
                    set(&key, &vec![rng.below(256) as u8; len as usize])
                }
            }
        })
        .collect()
}

#[test]
fn records_read_back_by_position_and_their_entries_by_key() {
    let dir = temp_dir("basic");
    let e = open(&dir, None);
    let mut m = Model::new();
    for i in 0..50u8 {
        let rs = vec![set(&[b'a' + i % 5], &[i; 7]), add(b"n", 1)];
        assert_eq!(e.commit_wait(rs.clone()).unwrap(), m.next..m.next + 2);
        m.apply(&rs);
    }
    m.check(&e, "before reopen");
    drop(e);
    let e = open(&dir, None);
    m.check(&e, "after reopen");
    assert_eq!(e.last(), m.next - 1);
    drop(e);
    fs::remove_dir_all(&dir).unwrap();
}

/// A record staged as its committer derives it: the toy's deriver run on the stage's view.
fn staged(e: &Engine, r: &[u8]) -> Stage {
    let mut st = e.stage();
    let next = st.next();
    st.record(r);
    let Stage { pin, out, .. } = &mut st;
    let view = View {
        ks: pin.keyspace(),
        layers: pin.layers(),
    };
    Toy.derive(next, &mut Record::bytes(r), &view, out).unwrap();
    st
}

#[test]
fn a_staged_commit_reads_as_its_record_derived_and_a_stage_behind_the_keyspace_is_refused() {
    let dir = temp_dir("staged");
    let e = open(&dir, None);
    let mut m = Model::new();
    let mut rng = Rng(3);
    for (i, r) in random_records(&mut rng, 12, 300).into_iter().enumerate() {
        match i % 3 {
            0 => {
                e.commit_wait(vec![r.clone()]).unwrap();
            }
            1 => {
                let st = staged(&e, &r);
                assert_eq!(e.commit_staged_wait(st).unwrap(), m.next..m.next + 1);
            }
            _ => {
                let mut st = staged(&e, &r);
                st.out().put(b"zstale", b"what a stage made before another commit".to_vec());
                let other = set(b"k0", &[i as u8]);
                e.commit_wait(vec![other.clone()]).unwrap();
                m.apply(&[other]);
                assert!(matches!(e.commit_staged_wait(st), Err(EngineError::Refused(_))));
                e.commit_staged_wait(staged(&e, &r)).unwrap();
            }
        }
        m.apply(&[r]);
    }
    let stale = |e: &Engine| e.view(|v| v.get(b"zstale").unwrap());
    m.check(&e, "before reopen");
    assert_eq!(stale(&e), None);
    drop(e);
    let e = open(&dir, None);
    m.check(&e, "after reopen");
    assert_eq!(stale(&e), None);
    drop(e);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_stage_spills_what_it_holds_and_reads_it_back() {
    let dir = temp_dir("stage-spill");
    let e = open(&dir, None);
    let mut st = e.stage();
    for i in 0..4000u32 {
        if i % 2 == 0 {
            st.out().put(&value_key(&i.to_be_bytes()), vec![7; 40]);
        } else {
            st.out().put_with(&value_key(&i.to_be_bytes()), 40, |b| b.fill(7));
        }
    }
    assert!(!st.out.lay.runs.is_empty(), "a stage past its budget spills");
    st.view(|v| {
        assert_eq!(v.scan(b"v", Some(b"w"), usize::MAX).unwrap().len(), 4000);
        assert_eq!(v.get(&value_key(&17u32.to_be_bytes())).unwrap(), Some(vec![7; 40]));
    });
    stage_reads_as_its_view(&st, b"v", b"w");
    drop(st);
    drop(e);
    fs::remove_dir_all(&dir).unwrap();
}

/// Every entry of `[start, end)` as `scan` reads it and as `visit` hands it out, which must be the same.
fn both_ways(v: &View, start: &[u8], end: &[u8], rev: bool) {
    let scanned: Vec<(Vec<u8>, Vec<u8>)> = if rev {
        v.scan_rev(start, Some(end), usize::MAX)
    } else {
        v.scan(start, Some(end), usize::MAX)
    }
    .unwrap()
    .into_iter()
    .map(|(k, val)| {
        let b = val.into_bytes(&k);
        (k, b)
    })
    .collect();
    let mut visited = Vec::new();
    v.visit(start, end, rev, |k, b| {
        visited.push((k.to_vec(), b.to_vec()));
        true
    })
    .unwrap();
    assert_eq!(visited, scanned, "{start:?}..{end:?} rev {rev}");
    for (k, b) in &scanned {
        assert_eq!(v.get_in(k, |x| x.map(<[u8]>::to_vec)).unwrap().as_ref(), Some(b));
        assert_eq!(v.get(k).unwrap().as_ref(), Some(b));
    }
}

/// A stage's own reads of `[start, end)` hand out what its view does, and what was there before it, what its
/// `before` view does.
fn stage_reads_as_its_view(st: &Stage, start: &[u8], end: &[u8]) {
    for rev in [false, true] {
        let mut seen = Vec::new();
        st.view(|v| {
            v.visit(start, end, rev, |k, b| {
                seen.push((k.to_vec(), b.to_vec()));
                true
            })
        })
        .unwrap();
        let mut own = Vec::new();
        st.visit(start, end, rev, |k, b| {
            own.push((k.to_vec(), b.to_vec()));
            true
        })
        .unwrap();
        assert_eq!(own, seen, "{start:?}..{end:?} rev {rev}");
        for (k, b) in &seen {
            assert_eq!(st.get_in(k, |x| x.map(<[u8]>::to_vec)).unwrap().as_ref(), Some(b));
            let was = st.before(|v| v.get_in(k, |x| x.map(<[u8]>::to_vec))).unwrap();
            assert_eq!(st.get_before(k, |x| x.map(<[u8]>::to_vec)).unwrap(), was);
        }
    }
}

#[test]
fn reads_in_place_hand_out_what_owned_reads_return() {
    let dir = temp_dir("in-place");
    let e = open(&dir, None);
    let mut rng = Rng(11);
    for round in 0..6 {
        for r in random_records(&mut rng, 40, 200) {
            e.commit_wait(vec![r]).unwrap();
        }
        e.view(|v| {
            for (s, t) in [(&b"c"[..], &b"w"[..]), (b"ck2", b"v"), (b"v", b"vk3")] {
                both_ways(v, s, t, false);
                both_ways(v, s, t, true);
            }
            assert!(v.get_in(b"absent", |x| x.is_none()).unwrap());
        });
        let mut st = e.stage();
        for i in 0..50u8 {
            st.out().put_slice(&value_key(&[b'k', b'0' + i % 10]), &[round, i]);
            st.out().del(&value_key(&[b'k', b'1', i]));
        }
        st.view(|v| {
            both_ways(v, b"c", b"w", false);
            both_ways(v, b"c", b"w", true);
        });
        stage_reads_as_its_view(&st, b"c", b"w");
    }
    drop(e);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_refused_commit_writes_nothing_and_the_rest_of_its_group_goes_on() {
    let dir = temp_dir("refused");
    let e = open(&dir, None);
    let (tx, rx) = std::sync::mpsc::channel();
    let mut m = Model::new();
    for i in 0..30u8 {
        let rs = if i % 3 == 1 {
            vec![set(b"x", &[i]), bad(), set(b"y", &[i])]
        } else {
            vec![set(b"k", &[i; 300]), set(&[i], b"v")]
        };
        let tx = tx.clone();
        let refused = i % 3 == 1;
        if !refused {
            m.apply(&rs);
        }
        e.commit(rs, move |r| tx.send((refused, r)).unwrap());
    }
    drop(tx);
    let mut want = 1;
    for (refused, r) in rx {
        match r {
            Err(EngineError::Refused(_)) => assert!(refused),
            Ok(range) => {
                assert!(!refused);
                assert_eq!(range.start, want);
                want = range.end;
            }
            Err(e) => panic!("{e}"),
        }
    }
    m.check(&e, "after the group");
    drop(e);
    let e = open(&dir, None);
    m.check(&e, "after reopen");
    drop(e);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_second_open_of_a_store_is_refused_while_the_first_holds_it() {
    let dir = temp_dir("lock");
    let e = open(&dir, None);
    assert!(matches!(
        Engine::open(&dir, SMALL, small_pool(None), Arc::new(Toy), &Unlock::Plain),
        Err(EngineError::InUse(_))
    ));
    drop(e);
    drop(open(&dir, None));
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn positions_and_records_stay_through_cleaning_and_files_cleaned_are_removed() {
    let dir = temp_dir("clean");
    let e = open(&dir, None);
    let mut m = Model::new();
    let mut rng = Rng(5);
    for _ in 0..300 {
        let n = 1 + rng.below(4);
        let rs = random_records(&mut rng, 12, n);
        e.commit_wait(rs.clone()).unwrap();
        m.apply(&rs);
    }
    let before = e.stats();
    e.keyspace().freeze_at(e.inner.durable.lock().unwrap().loc);
    e.keyspace().wait_flushed().unwrap();
    e.clean().unwrap();
    let after = e.stats();
    assert!(after.cleaned_files > 0 && after.removed_files > 0, "{after:?}");
    assert!(after.log_file_bytes < before.log_file_bytes, "{before:?} {after:?}");

    m.check(&e, "after cleaning");
    for p in 1..m.next {
        assert_eq!(e.read(p).unwrap(), m.live.get(&p).cloned(), "read {p}");
    }
    drop(e);
    let e = open(&dir, None);
    m.check(&e, "after reopen");
    drop(e);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_commit_of_any_size_takes_the_one_write_path_and_memory_stays_bounded() {
    let dir = temp_dir("big");
    let e = open(&dir, None);
    let mut m = Model::new();
    let mut rng = Rng(9);
    let big: Vec<Vec<u8>> = (0..8000u32)
        .map(|i| set(format!("b{i}").as_bytes(), &[i as u8; 24]))
        .collect();
    let small = random_records(&mut rng, 20, 5);
    e.commit_wait(small.clone()).unwrap();
    m.apply(&small);
    let range = e.commit_wait(big.clone()).unwrap();
    m.apply(&big);
    assert_eq!(range.end - range.start, big.len() as u64);
    let (active, frozen) = e.inner.pool.buffered();
    assert!(active + frozen <= 2 * e.inner.pool.buffer_bytes as u64);
    assert!(e.stats().ks.runs > 1);
    m.check(&e, "after a large commit");
    drop(e);
    let e = open(&dir, None);
    m.check(&e, "after reopen");
    drop(e);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_commit_that_spills_publishes_under_simulation_while_other_tasks_run_in_its_wait() {
    let cfg = Config {
        log: LogConfig {
            block_size: 512,
            file_target: 64 << 10,
        },
        ks: KsConfig {
            log_bytes: 32 << 10,
            fan_in: 2,
            block_size: 512,
            max_frozen: 1,
            prefix: None,
        },
        clean_bytes: 16 << 10,
    };
    for seed in crate::keyspace::exec::sim_seeds(8) {
        let dir = temp_dir("big-sim");
        let pool = Pool::simulated(64 << 10, 256 << 10, 2, 2, seed);
        let e = Engine::open(&dir, cfg, pool, Arc::new(Toy), &Unlock::Plain).unwrap();
        let mut m = Model::new();
        let mut rng = Rng(seed);
        for round in 0..6u32 {
            for _ in 0..20 {
                let small = random_records(&mut rng, 20, 5);
                e.commit_wait(small.clone()).unwrap();
                m.apply(&small);
            }
            let big: Vec<Vec<u8>> = (0..2000u32)
                .map(|i| set(format!("b{}-{i}", round % 2).as_bytes(), &[i as u8; 40]))
                .collect();
            e.commit_wait(big.clone()).unwrap();
            m.apply(&big);
        }
        m.check(&e, &format!("seed {seed}, after large commits"));
        drop(e);
        let e = Engine::open(&dir, cfg, small_pool(Some(seed)), Arc::new(Toy), &Unlock::Plain).unwrap();
        m.check(&e, &format!("seed {seed}, after reopen"));
        drop(e);
        fs::remove_dir_all(&dir).unwrap();
    }
}

fn files_hold(dir: &Path, needle: &[u8]) -> bool {
    let mut found = false;
    for sub in ["log", "runs"] {
        for e in fs::read_dir(dir.join(sub)).unwrap() {
            let b = fs::read(e.unwrap().path()).unwrap();
            found |= b.windows(needle.len()).any(|w| w == needle);
        }
    }
    found
}

#[test]
fn an_encrypted_store_reads_as_a_plain_one_and_its_files_hold_none_of_it() {
    let needle = b"a plainly visible sentence";
    for encrypted in [false, true] {
        let dir = temp_dir("encrypted");
        let pw = Unlock::Credential(b"open sesame".to_vec());
        let unlock = if encrypted { pw.clone() } else { Unlock::Plain };
        let e = open_with(&dir, None, &unlock);
        let mut m = Model::new();
        for i in 0..40u8 {
            let rs = vec![set(&[b'k', i % 7], needle), add(needle, 1)];
            e.commit_wait(rs.clone()).unwrap();
            m.apply(&rs);
        }
        drop(e);
        assert_eq!(files_hold(&dir, needle), !encrypted, "encrypted {encrypted}");
        if encrypted {
            for wrong in [Unlock::Plain, Unlock::Credential(b"open says me".to_vec())] {
                assert!(matches!(
                    Engine::open(&dir, SMALL, small_pool(None), Arc::new(Toy), &wrong),
                    Err(EngineError::Key(_))
                ));
            }
            let ks = keystore();
            Engine::change_key(&dir, &pw, &ks).unwrap();
            let e = open_with(&dir, None, &ks);
            m.check(&e, "with the key moved to a keystore");
            drop(e);
        } else {
            assert!(matches!(
                Engine::open(&dir, SMALL, small_pool(None), Arc::new(Toy), &pw),
                Err(EngineError::Key(_))
            ));
            let e = open(&dir, None);
            m.check(&e, "plain");
            drop(e);
        }
        fs::remove_dir_all(&dir).unwrap();
    }
}

#[test]
fn a_scrub_reads_everything_back_and_names_each_damaged_file() {
    let dir = temp_dir("scrub");
    let e = open(&dir, None);
    let mut rng = Rng(21);
    for _ in 0..150 {
        let n = 1 + rng.below(4);
        e.commit_wait(random_records(&mut rng, 30, n)).unwrap();
    }
    e.keyspace().freeze_at(e.inner.durable.lock().unwrap().loc);
    e.keyspace().wait_flushed().unwrap();
    let clean = e.scrub_wait().unwrap();
    assert!(clean.damaged.is_empty(), "{clean:?}");
    assert!(clean.runs > 0 && clean.blocks > 0 && clean.log_files > 0 && clean.records >= 150, "{clean:?}");
    let run = e.keyspace().version().runs[0].path.clone();
    let log = dir.join("log").join(log::file_name(0));
    for p in [&run, &log] {
        let mut b = fs::read(p).unwrap();
        let at = b.len() / 2;
        b[at] ^= 0x40;
        fs::write(p, &b).unwrap();
    }
    let found = e.scrub_wait().unwrap();
    let names: Vec<&str> = found.damaged.iter().map(|(f, _)| f.as_str()).collect();
    assert!(names.contains(&run.display().to_string().as_str()), "{found:?}");
    assert!(names.contains(&log.display().to_string().as_str()), "{found:?}");
    drop(e);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_backup_opens_as_the_store_and_a_second_copies_only_what_changed() {
    for unlock in [Unlock::Plain, keystore()] {
        let (dir, dest) = (temp_dir("backed"), temp_dir("backup"));
        let e = open_with(&dir, None, &unlock);
        let mut m = Model::new();
        let mut rng = Rng(33);
        let mut commit = |e: &Engine, m: &mut Model, n: u64| {
            for _ in 0..n {
                let k = 1 + rng.below(4);
                let rs = random_records(&mut rng, 25, k);
                e.commit_wait(rs.clone()).unwrap();
                m.apply(&rs);
            }
        };
        commit(&e, &mut m, 120);
        e.keyspace().freeze_at(e.inner.durable.lock().unwrap().loc);
        e.keyspace().wait_flushed().unwrap();
        let first = e.backup(&dest).unwrap();
        assert!(first.copied > 0 && first.kept == 0, "{first:?}");
        commit(&e, &mut m, 3);
        let second = e.backup(&dest).unwrap();
        assert!(second.kept > second.copied, "{second:?}");
        commit(&e, &mut m, 60);
        e.clean().unwrap();
        e.backup(&dest).unwrap();
        let copy = open_with(&dest, None, &unlock);
        m.check(&copy, "the backup");
        assert_eq!(copy.scrub_wait().unwrap().damaged, Vec::new());
        drop(copy);
        m.check(&e, "the store after its backup");
        drop(e);
        fs::remove_dir_all(&dir).unwrap();
        fs::remove_dir_all(&dest).unwrap();
    }
}

#[test]
fn cleaning_keeps_the_log_within_twice_what_lives_in_it_and_the_file_being_written() {
    let dir = temp_dir("log-space");
    let e = open(&dir, None);
    let mut m = Model::new();
    for round in 0..12u64 {
        for i in 0..100u64 {
            let key = format!("k{:03}", (i * 7 + round * 31) % 300).into_bytes();
            let rs = vec![set(&key, &[round as u8; 20])];
            e.commit_wait(rs.clone()).unwrap();
            m.apply(&rs);
        }
        e.keyspace().freeze_at(e.inner.durable.lock().unwrap().loc);
        e.keyspace().wait_flushed().unwrap();
        e.clean().unwrap();
        let s = e.stats();
        let framed = |r: &Vec<u8>| r.len() as u64 + 12;
        let live: u64 = m.live.values().map(framed).sum();
        let blocks = |b: u64| b.div_ceil(SMALL.log.block_size) * SMALL.log.block_size;
        let bound = 2 * blocks(live) + 2 * SMALL.log.file_target + s.log_files * 2 * SMALL.log.block_size;
        assert!(
            s.log_file_bytes <= bound,
            "round {round}: {} bytes of log in {} files for {live} live",
            s.log_file_bytes,
            s.log_files
        );
    }
    m.check(&e, "the end");
    drop(e);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_record_larger_than_a_piece_commits_staged_or_not_reads_back_replays_and_moves_whole() {
    let dir = temp_dir("pieces");
    let cfg = Config {
        log: LogConfig {
            block_size: 4096,
            file_target: 1 << 20,
        },
        clean_bytes: 64 << 10,
        ..SMALL
    };
    let big = |i: u8, n: usize| set(&[b'b', i], &(0..n).map(|j| (j * 7 + usize::from(i)) as u8).collect::<Vec<_>>());
    let records = [
        big(1, 3 * crate::log::PIECE_BYTES + 17),
        set(b"small", b"one"),
        big(2, crate::log::PIECE_BYTES),
        big(3, 5 << 20),
    ];
    let mut m = Model::new();
    {
        let e = Engine::open(&dir, cfg, small_pool(None), Arc::new(Toy), &Unlock::Plain).unwrap();
        for (i, r) in records.iter().enumerate() {
            let at = if i % 2 == 0 {
                e.commit_wait(vec![r.clone()]).unwrap()
            } else {
                e.commit_staged_wait(staged(&e, r)).unwrap()
            };
            m.apply(std::slice::from_ref(r));
            assert_eq!(e.read(at.start).unwrap().as_deref(), Some(&r[..]), "record {i}");
        }
        let after: Vec<Vec<u8>> = e.after(0, 10).unwrap().into_iter().map(|(_, r)| r).collect();
        assert_eq!(after, records);
        m.check(&e, "after the commits");
        e.abandon();
    }
    let e = Engine::open(&dir, cfg, small_pool(None), Arc::new(Toy), &Unlock::Plain).unwrap();
    m.check(&e, "replayed");
    for i in 0..60u8 {
        let r = set(&[b'b', 1 + i % 3], &[i; 300]);
        e.commit_wait(vec![r.clone()]).unwrap();
        m.apply(&[r]);
    }
    e.commit_staged_wait(staged(&e, &records[3])).unwrap();
    m.apply(std::slice::from_ref(&records[3]));
    e.clean().unwrap();
    assert!(e.stats().cleaned_files > 0);
    m.check(&e, "cleaned");
    let last = e.last();
    assert_eq!(e.read(last).unwrap().as_deref(), Some(&records[3][..]));
    assert!(e.scrub_wait().unwrap().damaged.is_empty());
    drop(e);
    let e = Engine::open(&dir, cfg, small_pool(None), Arc::new(Toy), &Unlock::Plain).unwrap();
    m.check(&e, "reopened");
    assert_eq!(e.read(last).unwrap().as_deref(), Some(&records[3][..]));
    assert!(fs::read_dir(dir.join("log")).unwrap().all(|f| !f.unwrap().file_name().to_string_lossy().starts_with("pend-")));
    drop(e);
    fs::remove_dir_all(&dir).unwrap();
}
