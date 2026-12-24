//! The engine's C interface, called by `binding.js`.
//!
//! JavaScript opens one port per realm. A port queues what it is due, answers and notices of changes, and wakes the
//! realm when the queue stops being empty. The stores, snapshots, bulk loads and notices of a port are named by numbers;
//! no address of the engine's gets out, and a number that names nothing is refused.
//!
//! The caller owns the buffers it passes; the engine uses them only during the call. The library is never unloaded:
//! its threads may still run when a port is gone.

mod args;
mod ops;
mod pool;
mod queries;
#[cfg(test)]
mod tests;
mod values;
mod wake;
mod wire;

use std::collections::{HashMap, VecDeque};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, RwLock};

use crate::store::chat_query::Js;
use crate::store::visits::Changed;
use crate::store::{StoreError, StoreResult};
use crate::sync::{lock, panic_message};
use wake::{Wake, WakeFn};
use wire::Status;

/// Raised with every change to the functions or the encoding.
const VERSION: u32 = 2;

/// Changed keys one notice lists; past that it says that anything may have changed.
const NOTICE_KEYS: usize = 100_000;

enum Entry {
    Answer(Vec<u8>),
    /// Changes of the store with that number, oldest first.
    Changes(u32, Vec<Arc<Changed>>),
}

#[derive(Default)]
struct Queue {
    entries: VecDeque<Entry>,
    dropped: bool,
}

pub(crate) struct Port {
    queue: Mutex<Queue>,
    /// Emptied when the port is dropped; held while waking, so no wake runs after that.
    wake: Mutex<Option<Wake>>,
    /// JavaScript's end of the socket until it takes it.
    #[cfg(unix)]
    socket: Mutex<Option<i32>>,
    /// An answer to a call that didn't fit the buffer given.
    large: Mutex<Option<Vec<u8>>>,
    held: Mutex<ops::Held>,
}

static PORTS: LazyLock<RwLock<HashMap<u64, Arc<Port>>>> = LazyLock::new(Default::default);
static NUMBERS: AtomicU64 = AtomicU64::new(1);

fn port(number: u64) -> Option<Arc<Port>> {
    PORTS.read().unwrap_or_else(|e| e.into_inner()).get(&number).cloned()
}

fn drop_port(number: u64) -> bool {
    let Some(port) = PORTS.write().unwrap_or_else(|e| e.into_inner()).remove(&number) else {
        return false;
    };
    let entries = {
        let mut q = lock(&port.queue);
        q.dropped = true;
        std::mem::take(&mut q.entries)
    };
    drop(lock(&port.wake).take());
    let held = lock(&port.held).drop_all();
    // Closing a store writes what it holds in memory.
    pool::alone("st-drop", Box::new(move || drop((entries, held))));
    true
}

impl Port {
    fn queued(&self, was_empty: bool) {
        if was_empty && let Some(wake) = &*lock(&self.wake) {
            wake.wake();
        }
    }

    fn answer(&self, block: Vec<u8>) {
        let mut q = lock(&self.queue);
        if q.dropped {
            return;
        }
        let was_empty = q.entries.is_empty();
        q.entries.push_back(Entry::Answer(block));
        drop(q);
        self.queued(was_empty);
    }

    /// Joins the store's notice still in the queue, which keeps its place there, so that a notice always comes before
    /// the answers of the writes it tells of.
    fn changed(&self, store: u32, changed: Arc<Changed>) {
        let mut q = lock(&self.queue);
        if q.dropped {
            return;
        }
        let queued = q.entries.iter_mut().find_map(|e| match e {
            Entry::Changes(s, list) if *s == store => Some(list),
            _ => None,
        });
        if let Some(list) = queued {
            list.push(changed);
            let keys: usize = list.iter().map(|c| c.len() + 1).sum();
            if keys > NOTICE_KEYS {
                let any = list.last().unwrap().widened();
                *list = vec![Arc::new(any)];
            }
            return;
        }
        let was_empty = q.entries.is_empty();
        q.entries.push_back(Entry::Changes(store, vec![changed]));
        drop(q);
        self.queued(was_empty);
    }

    /// Moves whole entries into `out`. Returns the bytes moved, 0 if there are none, and minus the size of the first if it
    /// doesn't fit.
    fn take(&self, out: &mut [u8]) -> i64 {
        if let Some(block) = lock(&self.large).take_if(|b| b.len() <= out.len()) {
            out[..block.len()].copy_from_slice(&block);
            return block.len() as i64;
        }
        let mut at = 0;
        let mut taken = Vec::new();
        let mut q = lock(&self.queue);
        while let Some(entry) = q.entries.pop_front() {
            let block = match entry {
                Entry::Answer(block) => block,
                Entry::Changes(store, list) => ops::notice(&self.held, store, list),
            };
            let Some(room) = out[at..].get_mut(..block.len()) else {
                let needed = block.len() as i64;
                q.entries.push_front(Entry::Answer(block));
                return if at > 0 { at as i64 } else { -needed };
            };
            room.copy_from_slice(&block);
            at += block.len();
            taken.push(block);
        }
        drop(q);
        at as i64
    }
}

/// The right to answer one request. Dropped without answering, because its thread panicked or its job was lost, it says
/// so.
pub(crate) struct Answer {
    port: Arc<Port>,
    ticket: f64,
    given: bool,
}

impl Answer {
    fn new(port: &Arc<Port>, ticket: f64) -> Answer {
        Answer {
            port: port.clone(),
            ticket,
            given: false,
        }
    }

    fn give(mut self, result: StoreResult<Js>) {
        self.given = true;
        self.port.answer(encoded(self.ticket, result));
    }
}

impl Drop for Answer {
    fn drop(&mut self) {
        if !self.given {
            let why = "the engine failed at this request; a write may or may not have been kept";
            self.port.answer(encoded(self.ticket, Err(StoreError::Failed(why.into()))));
        }
    }
}

fn encoded(ticket: f64, result: StoreResult<Js>) -> Vec<u8> {
    match result {
        Ok(v) => wire::answer(ticket, Status::Done, &v),
        Err(e) => {
            let (rejected, message) = values::error(e);
            let status = if rejected { Status::Rejected } else { Status::Failed };
            wire::answer(ticket, status, &Js::Text(message.into_bytes()))
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn st_version() -> u32 {
    VERSION
}

/// A new port's number, or 0 if it can't be made. It is woken by `wake`, or without one through the socket `st_socket`
/// gives. `wake` must stay callable until `st_drop` returns.
#[unsafe(no_mangle)]
pub extern "C" fn st_new(wake: Option<WakeFn>) -> u64 {
    let number = NUMBERS.fetch_add(1, Ordering::Relaxed);
    #[cfg(unix)]
    let (wake, socket) = match wake {
        Some(f) => (Wake::Call(f), None),
        None => match wake::unix::Socket::new(move || {
            drop_port(number);
        }) {
            Ok((ours, theirs)) => (Wake::Socket(ours), Some(theirs)),
            Err(_) => return 0,
        },
    };
    #[cfg(not(unix))]
    let Some(wake) = wake.map(Wake::Call) else {
        return 0;
    };
    let port = Port {
        queue: Mutex::default(),
        wake: Mutex::new(Some(wake)),
        #[cfg(unix)]
        socket: Mutex::new(socket),
        large: Mutex::default(),
        held: Mutex::default(),
    };
    PORTS.write().unwrap_or_else(|e| e.into_inner()).insert(number, Arc::new(port));
    number
}

/// The descriptor that becomes readable when the port's queue stops being empty, given once; the caller closes it.
/// -1 if there is none.
#[unsafe(no_mangle)]
pub extern "C" fn st_socket(number: u64) -> i32 {
    #[cfg(unix)]
    if let Some(fd) = port(number).and_then(|p| lock(&p.socket).take()) {
        return fd;
    }
    let _ = number;
    -1
}

/// Runs or queues a request (`wire`). Returns the size of its answer if it is answered at once: it is in `out` if it
/// fits, else the next `st_take` gives it. 0: the answer comes through the queue. -1: no such port, or no request.
///
/// # Safety
/// `request` must be readable for `len` bytes and `out` writable for `cap` bytes until this returns.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn st_call(number: u64, request: *const u8, len: usize, out: *mut u8, cap: usize) -> i64 {
    let Some(port) = port(number) else { return -1 };
    if request.is_null() || len < wire::REQUEST_HEAD {
        return -1;
    }
    // SAFETY: promised by the caller.
    let request = unsafe { std::slice::from_raw_parts(request, len) };
    let ticket = f64::from_le_bytes(request[..8].try_into().unwrap());
    let answered = catch_unwind(AssertUnwindSafe(|| ops::call(&port, ticket, request)));
    let block = match answered {
        Ok(None) => return 0,
        Ok(Some(block)) => block,
        Err(panic) => encoded(ticket, Err(StoreError::Failed(panic_message(&*panic)))),
    };
    if block.len() <= cap && !out.is_null() {
        // SAFETY: promised by the caller; a block just made doesn't overlap `out`.
        unsafe { std::ptr::copy_nonoverlapping(block.as_ptr(), out, block.len()) };
        return block.len() as i64;
    }
    let len = block.len() as i64;
    *lock(&port.large) = Some(block);
    len
}

/// Moves as many whole answers and notices into `out` as fit and returns their size. 0: there are none, and the next to
/// come wakes. Below 0: the first takes that many bytes.
///
/// # Safety
/// `out` must be writable for `cap` bytes until this returns.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn st_take(number: u64, out: *mut u8, cap: usize) -> i64 {
    let Some(port) = port(number) else { return 0 };
    if out.is_null() {
        return 0;
    }
    // SAFETY: promised by the caller.
    let out = unsafe { std::slice::from_raw_parts_mut(out, cap) };
    port.take(out)
}

/// Closes a port: nothing wakes it from here on, and an engine thread releases what it holds, closing stores that no
/// other port has open. 0 if there is no such port.
#[unsafe(no_mangle)]
pub extern "C" fn st_drop(number: u64) -> u32 {
    u32::from(drop_port(number))
}
