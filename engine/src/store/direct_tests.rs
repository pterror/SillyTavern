//! Reads that must not wait, and the records kept in memory for them.

use std::fs;
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::Duration;

use super::*;
use crate::direct::without_waiting;
use crate::log::records::{RECORD_CACHE_BYTES, record_cache_bytes};

const FIELD: FieldRef = FieldRef::Code(1);
const LONG: Duration = Duration::from_secs(20);

fn temp_dir(name: &str) -> PathBuf {
    let dir = st_test_run_root::run_root().join(format!("st-engine-direct-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    dir
}

fn open(dir: &Path) -> Store {
    let s = Store::open_in(dir, StoreConfig::default(), Pool::new(16 << 20, 1 << 20, 4, 1, 2, 2)).unwrap();
    s.wait_ready().unwrap();
    s
}

fn set_text(e: u64, text: &[u8]) -> Record {
    let values = vec![Value::Sel(0, e), Value::Field(FIELD), Value::Text(text.to_vec()), Value::Absent, Value::Absent];
    Record::new(kind_by_name("textValue").unwrap(), values).unwrap()
}

fn read(s: &Store, e: u64) -> StoreResult<Option<Vec<u8>>> {
    s.snapshot()?.text(e, &FIELD)
}

/// None if it would have waited each time; other tests hold the lock of the shared record cache now and then.
fn eventually<T>(read: impl Fn() -> T) -> Option<T> {
    (0..1000).find_map(|_| {
        std::thread::yield_now();
        without_waiting(LONG, 1 << 20, &read)
    })
}

fn directly(s: &Store, e: u64) -> Option<Vec<u8>> {
    eventually(|| read(s, e)).map(|r| r.unwrap().unwrap())
}

#[test]
fn what_was_written_or_read_is_in_memory() {
    let dir = temp_dir("kept");
    let s = open(&dir);
    let at = s.commit_wait(vec![set_text(1, b"one")]).unwrap()[0];
    assert_eq!(directly(&s, 1).unwrap(), b"one");
    s.commit_wait_current(vec![set_text(1, b"two")]).unwrap();
    assert_eq!(directly(&s, 1).unwrap(), b"two");

    s.log().forget_records();
    assert_eq!(directly(&s, 1), None);
    assert_eq!(read(&s, 1).unwrap().unwrap(), b"two");
    assert_eq!(directly(&s, 1).unwrap(), b"two");
    assert!(record_cache_bytes() <= RECORD_CACHE_BYTES);

    let from_log = |s: &Store| eventually(|| s.log().read_sized(at).map(|r| r.0));
    assert_eq!(s.log().read_sized(at).unwrap().0, set_text(1, b"one"));
    assert!(from_log(&s).is_some());
    s.close();
    s.log().close();
    assert!(from_log(&s).is_none(), "a closed log's records are dropped");
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_direct_read_stops_at_its_limits() {
    let dir = temp_dir("limits");
    let s = open(&dir);
    s.commit_wait(vec![set_text(1, &[b'x'; 100_000])]).unwrap();
    let within = |time, bytes| without_waiting(time, bytes, || read(&s, 1).map(|t| t.unwrap().len()).ok());
    assert_eq!(directly(&s, 1).unwrap().len(), 100_000);
    assert_eq!(within(LONG, 50_000), None);
    assert_eq!(within(Duration::ZERO, 200_000), None);
    s.close();
    fs::remove_dir_all(&dir).unwrap();
}

/// The cleaner holds its lock while it reads from disk.
#[test]
fn neither_reading_nor_releasing_waits_for_the_cleaner() {
    let dir = temp_dir("cleaner");
    let s = open(&dir);
    s.commit_wait(vec![set_text(1, b"one")]).unwrap();
    let (tx, rx) = mpsc::channel();
    let cleaning = s.inner.clean.lock().unwrap();
    std::thread::scope(|scope| {
        scope.spawn(|| tx.send(directly(&s, 1)).unwrap());
        let got = rx.recv_timeout(LONG);
        drop(cleaning);
        assert_eq!(got.expect("waited").unwrap(), b"one");
    });
    s.close();
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_read_beside_writes_is_right_or_refused() {
    let dir = temp_dir("beside");
    let s = open(&dir);
    s.commit_wait(vec![set_text(1, b"0")]).unwrap();
    let done = AtomicBool::new(false);
    std::thread::scope(|scope| {
        scope.spawn(|| {
            for i in 1..=300u32 {
                s.commit_wait_current(vec![set_text(1, i.to_string().as_bytes())]).unwrap();
            }
            done.store(true, Ordering::Release);
        });
        let (mut last, mut answered) = (0, 0);
        while !done.load(Ordering::Acquire) {
            if let Some(t) = directly(&s, 1) {
                let now: u32 = String::from_utf8(t).unwrap().parse().unwrap();
                assert!(now >= last, "{now} after {last}");
                last = now;
                answered += 1;
            }
        }
        assert!(answered > 0);
    });
    assert_eq!(directly(&s, 1).unwrap(), b"300");
    s.close();
    fs::remove_dir_all(&dir).unwrap();
}
