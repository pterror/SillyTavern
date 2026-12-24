//! Reads that must not wait. While `without_waiting` runs on a thread, a read on it refuses instead of opening or
//! reading a file or waiting for a lock (beyond `LOCK`), and once its time or bytes are used up. The first refusal sticks:
//! every later step refuses too, and `without_waiting` gives nothing, so what a refused read returned never gets out.

use std::cell::Cell;
use std::io;
use std::sync::{Mutex, MutexGuard, RwLock, RwLockReadGuard};
use std::time::{Duration, Instant};

/// How long a held lock is tried. Most are held for less; handing the read to another thread costs about as much.
const LOCK: Duration = Duration::from_micros(10);

#[derive(Clone, Copy)]
struct Limit {
    until: Instant,
    bytes: usize,
    refused: bool,
}

thread_local!(static LIMIT: Cell<Option<Limit>> = const { Cell::new(None) });

pub fn on() -> bool {
    LIMIT.get().is_some()
}

/// `f`'s result, or None if it was refused something.
pub fn without_waiting<T>(time: Duration, bytes: usize, f: impl FnOnce() -> T) -> Option<T> {
    struct Off;
    impl Drop for Off {
        fn drop(&mut self) {
            LIMIT.set(None);
        }
    }
    LIMIT.set(Some(Limit {
        until: Instant::now() + time,
        bytes,
        refused: false,
    }));
    let _off = Off;
    let out = f();
    LIMIT.get().is_some_and(|l| !l.refused).then_some(out)
}

pub fn refuse() -> io::Error {
    if let Some(l) = LIMIT.get() {
        LIMIT.set(Some(Limit { refused: true, ..l }));
    }
    io::ErrorKind::WouldBlock.into()
}

/// Refuses if this thread may not read files.
pub fn may_read_files() -> io::Result<()> {
    if on() { Err(refuse()) } else { Ok(()) }
}

/// Counts `bytes` against the limit and checks the time.
pub fn charge(bytes: usize) -> io::Result<()> {
    let Some(l) = LIMIT.get() else { return Ok(()) };
    if l.refused || bytes > l.bytes || Instant::now() > l.until {
        return Err(refuse());
    }
    LIMIT.set(Some(Limit {
        bytes: l.bytes - bytes,
        ..l
    }));
    Ok(())
}

/// Tries for `LOCK` at most.
fn soon<G, E>(mut attempt: impl FnMut() -> Result<G, E>) -> io::Result<G> {
    let mut until = None;
    loop {
        if let Ok(guard) = attempt() {
            return Ok(guard);
        }
        let now = Instant::now();
        if now >= *until.get_or_insert(now + LOCK) {
            return Err(refuse());
        }
        std::hint::spin_loop();
    }
}

pub fn lock<T>(m: &Mutex<T>) -> io::Result<MutexGuard<'_, T>> {
    if on() {
        soon(|| m.try_lock())
    } else {
        Ok(m.lock().unwrap())
    }
}

pub fn read<T>(m: &RwLock<T>) -> io::Result<RwLockReadGuard<'_, T>> {
    if on() {
        soon(|| m.try_read())
    } else {
        Ok(m.read().unwrap())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LONG: Duration = Duration::from_secs(60);

    #[test]
    fn refuses_what_would_wait() {
        let (m, rw) = (Mutex::new(1), RwLock::new(1));
        assert_eq!(without_waiting(LONG, 0, || *lock(&m).unwrap() + *read(&rw).unwrap()), Some(2));
        let (held, written) = (m.lock().unwrap(), rw.write().unwrap());
        assert_eq!(without_waiting(LONG, 0, || lock(&m).is_err()), None);
        assert_eq!(without_waiting(LONG, 0, || read(&rw).is_err()), None);
        drop((held, written));
        assert_eq!(without_waiting(LONG, 0, || may_read_files().is_err()), None);
        assert!(may_read_files().is_ok());
        assert!(!on());
    }

    #[test]
    fn a_refusal_sticks() {
        let refused = without_waiting(LONG, 10, || {
            assert!(charge(10).is_ok());
            assert!(charge(1).is_err());
            assert!(charge(0).is_err());
        });
        assert_eq!(refused, None);
        assert_eq!(without_waiting(LONG, 10, || charge(10).is_ok()), Some(true));
        assert_eq!(without_waiting(Duration::ZERO, 10, || charge(0).is_ok()), None);
        assert!(charge(usize::MAX).is_ok());
    }

    #[test]
    fn a_panic_ends_it() {
        let _ = std::panic::catch_unwind(|| without_waiting(LONG, 0, || panic!("on purpose")));
        assert!(!on());
    }
}
