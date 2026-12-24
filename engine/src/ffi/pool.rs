//! The threads that reads run on, shared by every port. Started as reads come in, up to `THREADS`; they stay.

use std::collections::VecDeque;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Mutex;
use std::thread::Thread;

use crate::sync::lock;

const THREADS: usize = 16;

pub type Job = Box<dyn FnOnce() + Send>;

struct Pool {
    jobs: VecDeque<Job>,
    /// The last to become idle is woken first: every thread that runs keeps some freed memory.
    idle: Vec<Thread>,
    threads: usize,
}

static POOL: Mutex<Pool> = Mutex::new(Pool {
    jobs: VecDeque::new(),
    idle: Vec::new(),
    threads: 0,
});

pub fn spawn(job: Job) {
    let mut p = lock(&POOL);
    p.jobs.push_back(job);
    if let Some(thread) = p.idle.pop() {
        thread.unpark();
    } else if p.threads < THREADS {
        p.threads += 1;
        drop(p);
        let started = std::thread::Builder::new().name("st-read".into()).spawn(work);
        if started.is_err() {
            lock(&POOL).threads -= 1;
            // Without any thread at all, the job runs here.
            work_off(0);
        }
    }
}

/// Runs queued jobs here if fewer than `threads + 1` threads could.
fn work_off(threads: usize) {
    while let Some(job) = {
        let mut p = lock(&POOL);
        if p.threads > threads { None } else { p.jobs.pop_front() }
    } {
        run(job);
    }
}

fn run(job: Job) {
    // The job's `Answer`, dropped by the panic, has answered.
    let _ = catch_unwind(AssertUnwindSafe(job));
}

fn work() {
    let mut p = lock(&POOL);
    loop {
        if let Some(job) = p.jobs.pop_front() {
            drop(p);
            run(job);
            p = lock(&POOL);
        } else {
            let me = std::thread::current();
            p.idle.push(me.clone());
            drop(p);
            std::thread::park();
            p = lock(&POOL);
            // Parking can end without being woken.
            p.idle.retain(|t| t.id() != me.id());
        }
    }
}

/// Runs `job` on a thread of its own: for what takes long, so it can't use up the readers.
pub fn alone(name: &str, job: Job) {
    // If no thread can be started, the job is dropped, and its `Answer` says so.
    let _ = std::thread::Builder::new().name(name.into()).spawn(job);
}
