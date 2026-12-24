//! Panics on the store's own threads, and closing.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;

use super::*;
use crate::faults::{Fault, Faults};

const LONG: Duration = Duration::from_secs(20);

fn temp_dir(name: &str) -> PathBuf {
    let dir = st_test_run_root::run_root().join(format!("st-engine-broken-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    dir
}

fn open(dir: &Path) -> Arc<Store> {
    let s = Store::open_in(dir, StoreConfig::default(), Pool::new(16 << 20, 1 << 20, 4, 1, 2, 2)).unwrap();
    s.wait_ready().unwrap();
    Arc::new(s)
}

fn fav(e: u64) -> Record {
    Record::new(kind_by_name("fav").unwrap(), vec![Value::Id(e), Value::Bit(true)]).unwrap()
}

/// `f`'s result from another thread; fails instead of waiting forever.
fn within<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> T {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || tx.send(f()));
    rx.recv_timeout(LONG).expect("no answer")
}

fn commit(s: &Arc<Store>, e: u64) -> StoreResult<Vec<u64>> {
    let s = s.clone();
    within(move || s.commit_wait(vec![fav(e)]))
}

/// After the panic of `break_it`: calls fail with its message, `close` returns, and every answered commit is there
/// after reopening.
fn breaks(name: &str, message: &str, break_it: impl FnOnce(&Arc<Store>, &Path)) {
    let dir = temp_dir(name);
    let s = open(&dir);
    commit(&s, 1).unwrap();
    let held = s.snapshot().unwrap();
    break_it(&s, &dir);
    let is_broken = |e: StoreError| {
        assert!(matches!(&e, StoreError::Broken(why) if why.contains(message)), "{e}");
    };
    is_broken(commit(&s, 3).unwrap_err());
    is_broken(s.fav(1).unwrap_err());
    is_broken(held.fav(1).unwrap_err());
    is_broken(s.clean().unwrap_err());
    drop(held);
    let closing = s.clone();
    within(move || closing.close());
    drop(s);
    let s = open(&dir);
    assert_eq!(s.fav(1).unwrap(), Some(true));
    commit(&s, 4).unwrap();
    s.close();
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn panic_while_preparing() {
    breaks("prepare", "on purpose", |s, _| {
        let (tx, rx) = mpsc::channel();
        s.inner.submit(Job::Derive(Box::new(|_, _| panic!("on purpose")), Box::new(|_| ())));
        for e in 10..20 {
            let tx = tx.clone();
            s.commit(vec![fav(e)], Box::new(move |r| tx.send(r).unwrap()));
        }
        for _ in 10..20 {
            assert!(rx.recv_timeout(LONG).expect("unanswered commit").is_err());
        }
    });
}

#[test]
fn panic_while_publishing() {
    breaks("publish", "on purpose", |s, _| {
        s.watch(Box::new(|_| panic!("on purpose")));
        let (tx, rx) = mpsc::channel::<StoreResult<Vec<u64>>>();
        s.commit(vec![fav(2)], Box::new(move |r| tx.send(r).unwrap()));
        assert!(!matches!(rx.recv_timeout(LONG), Ok(Ok(_)) | Err(mpsc::RecvTimeoutError::Timeout)));
    });
}

#[test]
fn panic_while_flushing() {
    breaks("flush", "unknown panic", |s, dir| {
        let faults = Faults::install(&dir.join("runs"), Some((1, Fault::Crash)), 1);
        s.inner.ks.freeze_at(s.inner.log.durable_end());
        let ks = s.inner.ks.clone();
        assert!(within(move || ks.wait_flushed()).is_err());
        // `wait_flushed` returns while the panic is still being dealt with.
        while s.inner.broken.get().is_none() {
            std::thread::yield_now();
        }
        drop(faults);
    });
}

#[test]
fn panic_while_replaying() {
    let dir = temp_dir("replay");
    let s = open(&dir);
    *s.inner.ready.lock().unwrap() = Replay::Running(Vec::new());
    let (tx, rx) = mpsc::channel();
    assert!(s.after_replay(Box::new(move || tx.send(()).unwrap())).is_none());
    let waiting = s.clone();
    let waiter = std::thread::spawn(move || waiting.wait_ready());
    s.inner.died("on purpose");
    rx.recv_timeout(LONG).expect("a read waiting for the replay never ran");
    assert!(within(move || waiter.join().unwrap()).is_err());
    let closing = s.clone();
    within(move || closing.close());
    drop(s);
    open(&dir).close();
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_failed_preview_breaks_nothing() {
    let dir = temp_dir("preview");
    let s = open(&dir);
    let previewed = catch_unwind(AssertUnwindSafe(|| s.preview(vec![fav(1)], |_| -> StoreResult<()> { panic!("on purpose") })));
    assert!(previewed.is_err());
    commit(&s, 1).unwrap();
    s.close();
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn every_close_waits_until_closed() {
    let dir = temp_dir("close");
    let s = open(&dir);
    let (tx, rx) = mpsc::channel();
    let writing = s.inner.pipe.lock().unwrap();
    for _ in 0..3 {
        let (s, tx) = (s.clone(), tx.clone());
        std::thread::spawn(move || {
            s.close();
            tx.send(()).unwrap();
        });
    }
    assert!(rx.recv_timeout(Duration::from_millis(100)).is_err(), "answered while still closing");
    drop(writing);
    rx.recv_timeout(LONG).unwrap();
    open(&dir).close();
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn dropping_a_snapshot_does_not_wait_for_the_cleaner() {
    let dir = temp_dir("cleaner");
    let s = open(&dir);
    let snap = s.snapshot().unwrap();
    let cleaning = s.inner.clean.lock().unwrap();
    within(move || drop(snap));
    drop(cleaning);
    s.close();
    fs::remove_dir_all(&dir).unwrap();
}
