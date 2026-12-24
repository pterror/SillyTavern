//! The C interface driven as JavaScript does, with panics and slow or failing disks that release builds can't have.

use std::cell::{Cell, RefCell};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::wire::tests::{parse, request};
use super::*;
use crate::faults::{Fault, Faults};

const NOW: u32 = 1;
const DIRECT: u32 = 2;
const WATCHED: u32 = 4;
const LONG: Duration = Duration::from_secs(20);

fn temp_dir(name: &str) -> PathBuf {
    let dir = st_test_run_root::run_root().join(format!("st-engine-ffi-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

fn text(s: &str) -> Js {
    Js::Text(s.as_bytes().to_vec())
}

fn fav(e: u64, on: bool) -> Js {
    Js::Obj(vec![("kind", text("fav")), ("entity", Js::Big(e)), ("fav", Js::Bool(on))])
}

type Entry = (f64, u32, Js);

/// One realm's side of a port.
struct Host {
    port: u64,
    #[cfg(unix)]
    socket: std::os::unix::net::UnixStream,
    tickets: Cell<u32>,
    /// Taken while waiting for others.
    early: RefCell<Vec<Entry>>,
}

impl Drop for Host {
    fn drop(&mut self) {
        st_drop(self.port);
    }
}

#[cfg(unix)]
impl Host {
    fn new() -> Host {
        use std::os::fd::FromRawFd;
        let port = st_new(None);
        assert_ne!(port, 0);
        let fd = st_socket(port);
        assert!(fd >= 0);
        assert_eq!(st_socket(port), -1, "the socket is given once");
        // SAFETY: the descriptor was just given to us.
        let socket = unsafe { std::os::unix::net::UnixStream::from_raw_fd(fd) };
        socket.set_nonblocking(false).unwrap();
        socket.set_read_timeout(Some(LONG)).unwrap();
        Host { port, socket, tickets: Cell::new(0), early: RefCell::default() }
    }

    fn open(dir: &Path) -> Host {
        let h = Host::new();
        assert_eq!(h.done(h.call(1, 0.0, NOW, &[text("open"), text(dir.to_str().unwrap())])), Js::Null);
        h
    }

    /// The answer if it came at once, else the ticket.
    fn call(&self, store: u32, snapshot: f64, flags: u32, values: &[Js]) -> Result<Entry, f64> {
        self.tickets.set(self.tickets.get() + 1);
        let ticket = f64::from(self.tickets.get());
        let request = request(ticket, snapshot, store, flags, values);
        let mut out = vec![0; 4096];
        // SAFETY: both buffers live through the call.
        let n = unsafe { st_call(self.port, request.as_ptr(), request.len(), out.as_mut_ptr(), out.len()) };
        match n {
            0 => return Err(ticket),
            n if n > 0 && n as usize <= out.len() => out.truncate(n as usize),
            n if n > 0 => {
                out = vec![0; n as usize];
                // SAFETY: as above.
                assert_eq!(unsafe { st_take(self.port, out.as_mut_ptr(), out.len()) }, n);
            }
            n => panic!("{n}"),
        }
        let answer = parse(&out);
        assert_eq!(answer.0, ticket);
        Ok(answer)
    }

    fn done(&self, answer: Result<Entry, f64>) -> Js {
        let (_, status, v) = answer.unwrap_or_else(|ticket| self.wait(ticket));
        assert_eq!(status, Status::Done as u32, "{v:?}");
        v
    }

    fn take(&self) -> Vec<Entry> {
        let mut out = vec![0; 1 << 20];
        // SAFETY: the buffer lives through the call.
        let n = unsafe { st_take(self.port, out.as_mut_ptr(), out.len()) };
        assert!(n >= 0);
        let (mut at, mut entries) = (0, Vec::new());
        while at < n as usize {
            let len = u32::from_le_bytes(out[at + 8..at + 12].try_into().unwrap()) as usize;
            entries.push(parse(&out[at..at + wire::ANSWER_HEAD + len]));
            at += wire::ANSWER_HEAD + len;
        }
        entries
    }

    /// Waits for a wake, then takes what is there.
    fn woken(&self) -> Vec<Entry> {
        use std::io::Read;
        let mut byte = [0; 1];
        (&self.socket).read_exact(&mut byte).expect("no wake");
        self.take()
    }

    /// Everything up to the answer of `ticket`.
    fn until(&self, ticket: f64) -> Vec<Entry> {
        let mut all = self.take();
        while !all.iter().any(|(t, s, _)| *t == ticket && *s != Status::Notice as u32) {
            all.extend(self.woken());
        }
        all
    }

    fn wait(&self, ticket: f64) -> Entry {
        let mut early = self.early.borrow_mut();
        let find = |all: &[Entry]| all.iter().position(|(t, s, _)| *t == ticket && *s != Status::Notice as u32);
        if find(&early).is_none() {
            early.extend(self.until(ticket));
        }
        let at = find(&early).unwrap();
        early.swap_remove(at)
    }

    fn wait_failed(&self, ticket: f64) -> u32 {
        let (_, status, v) = self.wait(ticket);
        assert!(matches!(v, Js::Text(_)), "{v:?}");
        status
    }

    fn commit(&self, records: Vec<Js>) -> f64 {
        self.call(1, 0.0, 0, &[text("commit"), Js::Arr(records)]).unwrap_err()
    }
}

#[cfg(unix)]
#[test]
fn writes_and_reads() {
    let dir = temp_dir("writes");
    let h = Host::open(&dir);
    let v = h.wait(h.commit(vec![fav(1, true), fav(2, false)])).2;
    assert!(matches!(&v, Js::Arr(p) if p.len() == 2), "{v:?}");
    let read = |e, flags| h.done(h.call(1, 0.0, flags, &[text("fav"), Js::Big(e)]));
    assert_eq!(read(1, 0), Js::Bool(true));
    assert_eq!(read(2, NOW), Js::Bool(false));
    assert_eq!(read(3, NOW), Js::Null);
    let direct = h.call(1, 0.0, DIRECT, &[text("fav"), Js::Big(1)]);
    assert_eq!(direct.expect("what was just written is in memory").2, Js::Bool(true));

    let refused = |values: &[Js], why: &str| {
        let (_, status, v) = h.call(1, 0.0, 0, values).unwrap();
        assert_eq!(status, Status::Refused as u32);
        assert!(matches!(&v, Js::Text(t) if String::from_utf8_lossy(t).contains(why)), "{v:?}");
    };
    refused(&[text("commit"), Js::Arr(vec![fav(1, true), text("no")])], "record must be an object");
    refused(&[text("nothing")], "no operation nothing");
    refused(&[], "no operation");
    refused(&[text("fav"), text("1")], "entity must be an integer");
    let (_, status, _) = h.call(9, 0.0, 0, &[text("fav"), Js::Big(1)]).unwrap();
    assert_eq!(status, Status::Refused as u32);

    let closing = h.call(1, 0.0, 0, &[text("close")]).unwrap_err();
    let again = h.call(1, 0.0, 0, &[text("close")]).unwrap_err();
    assert_eq!([again, closing].map(|t| h.done(Err(t))), [Js::Null, Js::Null]);
    let (_, status, v) = h.call(1, 0.0, 0, &[text("commit"), Js::Arr(vec![fav(1, false)])]).unwrap_or_else(|t| h.wait(t));
    assert_eq!(status, Status::Failed as u32, "{v:?}");
    assert_eq!(st_drop(h.port), 1);
    assert_eq!(st_drop(h.port), 0);
    // SAFETY: the port is gone, so nothing is read or written.
    unsafe {
        assert_eq!(st_call(h.port, [0u8; 24].as_ptr(), 24, std::ptr::null_mut(), 0), -1);
        assert_eq!(st_take(h.port, [0u8; 24].as_mut_ptr(), 24), 0);
    }
}

#[cfg(unix)]
#[test]
fn answers_larger_than_the_buffer() {
    let dir = temp_dir("large");
    let h = Host::open(&dir);
    let long = "x".repeat(3 << 20);
    let set = Js::Obj(vec![
        ("kind", text("textValue")),
        ("entity", Js::Big(1)),
        ("field", Js::Num(1.0)),
        ("text", text(&long)),
    ]);
    h.wait(h.commit(vec![set]));
    let read = [text("text"), Js::Big(1), Js::Num(1.0)];
    assert_eq!(h.done(h.call(1, 0.0, NOW, &read)), text(&long));
    let _ = h.call(1, 0.0, 0, &read).unwrap_err();
    let mut out = vec![0; 100];
    let mut byte = [0; 1];
    std::io::Read::read_exact(&mut &h.socket, &mut byte).unwrap();
    // SAFETY: `out` is as long as said.
    let needs = -unsafe { st_take(h.port, out.as_mut_ptr(), out.len()) };
    assert!(needs > 3 << 20);
    out.resize(needs as usize, 0);
    // SAFETY: as above.
    assert_eq!(unsafe { st_take(h.port, out.as_mut_ptr(), out.len()) }, needs);
    assert_eq!(parse(&out).2, text(&long));
}

#[cfg(unix)]
#[test]
fn an_answer_waits_for_the_disk() {
    let dir = temp_dir("durable");
    let h = Host::open(&dir);
    let faults = Faults::install(&dir, None, 1);
    faults.slow_syncs(Duration::from_millis(150));
    let t = Instant::now();
    h.wait(h.commit(vec![fav(1, true)]));
    assert!(t.elapsed() >= Duration::from_millis(150));
    drop(faults);
    let faults = Faults::install(&dir, None, 1);
    faults.fail_syncs();
    let tickets: Vec<f64> = (0..50).map(|e| h.commit(vec![fav(e, false)])).collect();
    for t in tickets {
        assert_eq!(h.wait_failed(t), Status::Failed as u32);
    }
    assert_eq!(h.done(h.call(1, 0.0, 0, &[text("fav"), Js::Big(1)])), Js::Bool(true));
    drop(faults);
}

#[cfg(unix)]
#[test]
fn notices_come_before_answers_and_merge() {
    let dir = temp_dir("notices");
    let h = Host::open(&dir);
    h.done(h.call(1, 0.0, 0, &[text("watch")]));
    h.done(h.call(1, 7.0, WATCHED, &[text("fav"), Js::Big(1)]));
    h.done(h.call(1, 8.0, 0, &[text("fav"), Js::Big(1)]));
    let meets = |entries: &[Entry], snapshot: f64| {
        let number = entries.iter().find_map(|(_, s, v)| match v {
            Js::Obj(o) if *s == Status::Notice as u32 => Some(o[0].1.clone()),
            _ => None,
        });
        h.done(h.call(0, snapshot, 0, &[text("meets"), number.expect("no notice")]))
    };
    let entries = h.until(h.commit(vec![fav(1, true)]));
    assert_eq!(entries[0].1, Status::Notice as u32);
    assert_eq!((entries[0].0, entries.len()), (1.0, 2));
    assert_eq!(meets(&entries, 7.0), Js::Bool(true));
    assert_eq!(meets(&entries, 8.0), Js::Bool(false), "not watched");
    let entries = h.until(h.commit(vec![fav(2, true)]));
    assert_eq!(meets(&entries, 7.0), Js::Bool(false));

    // Not taking anything: one notice for all.
    let last = (0..500).map(|i| h.commit(vec![fav(i, true)])).last().unwrap();
    while !matches!(lock(&port(h.port).unwrap().queue).entries.back(),
        Some(super::Entry::Answer(b)) if parse(b).0 == last)
    {
        std::thread::sleep(Duration::from_millis(1));
    }
    let entries = h.take();
    assert_eq!(entries.iter().filter(|(_, s, _)| *s == Status::Notice as u32).count(), 1);
    assert_eq!(entries[0].1, Status::Notice as u32);
    assert_eq!(meets(&entries, 7.0), Js::Bool(true));
}

#[cfg(unix)]
#[test]
fn a_notice_of_many_keys_says_that_anything_changed() {
    let port = Port {
        queue: Mutex::default(),
        wake: Mutex::default(),
        socket: Mutex::default(),
        large: Mutex::default(),
        held: Mutex::default(),
    };
    let keys = |from: u32| (from..from + 40_000).map(|k| k.to_be_bytes().to_vec()).collect();
    for i in 0..5 {
        port.changed(1, Arc::new(Changed::keys(1, keys(i * 40_000))));
        let q = lock(&port.queue);
        let Some(super::Entry::Changes(1, list)) = q.entries.front() else { panic!() };
        assert!(list.iter().map(|c| c.len()).sum::<usize>() <= NOTICE_KEYS);
        assert_eq!(q.entries.len(), 1);
    }
    let v = crate::store::visits::Visited::new(1);
    v.key(b"anything");
    let q = lock(&port.queue);
    let Some(super::Entry::Changes(1, list)) = q.entries.front() else { panic!() };
    assert!(list.iter().any(|c| v.meets(c)));
}

#[cfg(unix)]
#[test]
fn panics_answer() {
    let dir = temp_dir("panics");
    let h = Host::open(&dir);
    h.wait(h.commit(vec![fav(1, true)]));
    let port = port(h.port).unwrap();
    let lost = Answer::new(&port, 999.0);
    pool::spawn(Box::new(move || {
        let _lost = lost;
        panic!("on purpose");
    }));
    assert_eq!(h.wait_failed(999.0), Status::Failed as u32);
    assert_eq!(h.done(h.call(1, 0.0, 0, &[text("fav"), Js::Big(1)])), Js::Bool(true), "the store goes on");

    // A panic on the store's own thread: what is outstanding and what comes later fail, and reopening has the rest.
    let faults = Faults::install(&dir, Some((1, Fault::Crash)), 1);
    let tickets: Vec<f64> = (2..20).map(|e| h.commit(vec![fav(e, true)])).collect();
    for t in tickets {
        assert_eq!(h.wait_failed(t), Status::Failed as u32);
    }
    let later = h.call(1, 0.0, 0, &[text("fav"), Js::Big(1)]);
    assert_eq!(later.map_or_else(|t| h.wait_failed(t), |e| e.1), Status::Failed as u32);
    h.done(h.call(1, 0.0, 0, &[text("close")]));
    drop(faults);
    drop(h);
    let h = Host::open(&dir);
    assert_eq!(h.done(h.call(1, 0.0, 0, &[text("fav"), Js::Big(1)])), Js::Bool(true));
}

#[cfg(unix)]
#[test]
fn opening_waits_for_closing() {
    let dir = temp_dir("reopen");
    for i in 0..20 {
        let h = Host::open(&dir);
        h.wait(h.commit(vec![fav(i, true)]));
        match i % 3 {
            // Closed or dropped without waiting for either.
            0 => assert!(h.call(1, 0.0, 0, &[text("close")]).is_err()),
            1 => assert!(h.call(1, 0.0, 0, &[text("forgetStore")]).is_ok()),
            _ => {}
        }
    }
    let h = Host::open(&dir);
    for i in 0..20 {
        assert_eq!(h.done(h.call(1, 0.0, 0, &[text("fav"), Js::Big(i)])), Js::Bool(true));
    }
    // Two ports share one open store.
    let other = Host::open(&dir);
    other.wait(other.commit(vec![fav(100, true)]));
    drop(other);
    assert_eq!(h.done(h.call(1, 0.0, 0, &[text("fav"), Js::Big(100)])), Js::Bool(true));
}

#[cfg(unix)]
#[test]
fn a_realm_that_went_away_is_dropped() {
    let dir = temp_dir("gone");
    let mut h = Host::open(&dir);
    let number = h.port;
    // Its end closes without `st_drop`, as when a worker is terminated.
    h.socket = std::os::unix::net::UnixStream::pair().unwrap().0;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while port(number).is_some() {
        assert!(std::time::Instant::now() < deadline);
        std::thread::yield_now();
    }
}

#[cfg(unix)]
#[test]
fn a_snapshot_keeps_its_state_until_released() {
    let dir = temp_dir("snapshot");
    let h = Host::open(&dir);
    h.wait(h.commit(vec![fav(1, true)]));
    let read = |snapshot: f64| h.call(1, snapshot, 0, &[text("fav"), Js::Big(1)]);
    assert_eq!(h.done(read(5.0)), Js::Bool(true));
    h.wait(h.commit(vec![fav(1, false)]));
    assert_eq!(h.done(read(5.0)), Js::Bool(true));
    assert_eq!(h.done(read(0.0)), Js::Bool(false));
    h.done(h.call(0, 5.0, 0, &[text("release")]));
    assert_eq!(h.done(read(5.0)), Js::Bool(false), "a number is free again once released");
    h.done(h.call(1, 6.0, WATCHED, &[text("fav"), Js::Big(1)]));
    h.done(h.call(0, 6.0, 0, &[text("release")]));
    assert_eq!(read(6.0).unwrap().1, Status::Refused as u32, "kept for `meets` only");
    h.done(h.call(0, 6.0, 0, &[text("forgetSnapshot")]));
    assert_eq!(lock(&port(h.port).unwrap().held).snapshots.len(), 1);
}
