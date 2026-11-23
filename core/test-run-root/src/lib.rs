//! A test process's run root: the one directory every temp dir of its tests goes under, removed when the process
//! exits. A run root whose owner died (killed, aborted) is removed, with the processes left of its run, by the next
//! test run of any suite to open one: the JS suites (`tests/util/temp-run-root.js`) and this crate keep one protocol.
//!
//! A run root is `<base>/st-test-run-<pid>-<start>-<kind>-<random>`, named for its owner: its pid and, on Linux, its
//! start time in clock ticks since boot (`/proc/<pid>/stat`), so a reused pid is not taken for the owner. Every process
//! of a run has `ST_TEST_RUN_ROOT=<root>` in its environment; a process started under one uses that root and leaves
//! its removal to the owner.

use std::fs;
use std::hash::{BuildHasher, RandomState};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const PREFIX: &str = "st-test-run-";
const ENV: &str = "ST_TEST_RUN_ROOT";
/// A tmpfs keeps the run's files off the disk, and is one place for every shell however its TMPDIR is set.
const SHM: &str = "/dev/shm";

static ROOT: OnceLock<PathBuf> = OnceLock::new();
static OWNED: OnceLock<PathBuf> = OnceLock::new();

/// The run root of this process, opened on first use.
pub fn run_root() -> &'static Path {
    ROOT.get_or_init(|| match std::env::var_os(ENV) {
        Some(root) => PathBuf::from(root),
        None => open(),
    })
}

fn base() -> PathBuf {
    let shm = Path::new(SHM);
    let writable = fs::metadata(shm).is_ok_and(|m| m.is_dir() && !m.permissions().readonly());
    if writable {
        shm.to_path_buf()
    } else {
        std::env::temp_dir()
    }
}

fn open() -> PathBuf {
    let base = base();
    remove_dead_run_roots(&base);
    let pid = std::process::id();
    let start = start_time(pid).unwrap_or_else(|| "0".into());
    let root = loop {
        let random = RandomState::new().hash_one(pid) & 0xff_ffff;
        let root = base.join(format!("{PREFIX}{pid}-{start}-rust-{random:06x}"));
        match fs::create_dir(&root) {
            Ok(()) => break root,
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => panic!("making the test run root {} failed: {e}", root.display()),
        }
    };
    let _ = OWNED.set(root.clone());
    on_exit::remove_owned_at_exit();
    root
}

fn remove_owned() {
    if let Some(root) = OWNED.get() {
        let _ = fs::remove_dir_all(root);
    }
}

/// The process's start time, or `None` when it is not running or the system has no `/proc`.
fn start_time(pid: u32) -> Option<String> {
    let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let after_name = &stat[stat.rfind(')')? + 2..];
    after_name.split(' ').nth(19).map(str::to_owned)
}

fn is_alive(pid: u32, start: &str) -> bool {
    if Path::new("/proc/self/stat").exists() {
        start_time(pid).as_deref() == Some(start)
    } else {
        on_exit::exists(pid)
    }
}

/// Removes every run root under `base` whose owner is no longer running, and the processes left of its run.
fn remove_dead_run_roots(base: &Path) {
    let Ok(entries) = fs::read_dir(base) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(rest) = name.to_str().and_then(|n| n.strip_prefix(PREFIX)) else {
            continue;
        };
        let mut parts = rest.splitn(3, '-');
        let (Some(pid), Some(start)) = (parts.next(), parts.next()) else {
            continue;
        };
        let (Ok(pid), true) = (
            pid.parse::<u32>(),
            !start.is_empty() && start.bytes().all(|b| b.is_ascii_digit()),
        ) else {
            continue;
        };
        if !is_alive(pid, start) {
            let root = entry.path();
            kill_processes_of(&root);
            let _ = fs::remove_dir_all(&root);
        }
    }
}

fn kill_processes_of(root: &Path) {
    let Ok(procs) = fs::read_dir("/proc") else { return };
    let mut entry = format!("{ENV}=").into_bytes();
    entry.extend_from_slice(root.as_os_str().as_encoded_bytes());
    entry.push(0);
    for proc in procs.flatten() {
        let Some(pid) = proc.file_name().to_str().and_then(|n| n.parse::<i32>().ok()) else {
            continue;
        };
        let Ok(environ) = fs::read(proc.path().join("environ")) else {
            continue;
        };
        let holds = environ.split_inclusive(|&b| b == 0).any(|var| var == entry.as_slice());
        if holds {
            on_exit::kill(pid);
        }
    }
}

#[cfg(unix)]
mod on_exit {
    use std::ffi::c_int;

    unsafe extern "C" {
        fn atexit(callback: extern "C" fn()) -> c_int;
        #[link_name = "kill"]
        fn libc_kill(pid: c_int, signal: c_int) -> c_int;
    }

    const SIGKILL: c_int = 9;
    const EPERM: i32 = 1;

    extern "C" fn remove() {
        super::remove_owned();
    }

    /// The test harness ends the process through `exit`, which runs this however its tests ended.
    pub fn remove_owned_at_exit() {
        // SAFETY: `remove` is a plain function that neither unwinds nor calls `exit`.
        unsafe { atexit(remove) };
    }

    pub fn kill(pid: c_int) {
        // SAFETY: sending a signal has no memory effects on this process.
        unsafe { libc_kill(pid, SIGKILL) };
    }

    pub fn exists(pid: u32) -> bool {
        let Ok(pid) = c_int::try_from(pid) else { return false };
        // SAFETY: signal 0 only checks that the process exists.
        unsafe { libc_kill(pid, 0) == 0 || std::io::Error::last_os_error().raw_os_error() == Some(EPERM) }
    }
}

#[cfg(not(unix))]
mod on_exit {
    pub fn remove_owned_at_exit() {}
    pub fn kill(_pid: i32) {}
    /// A dead owner can't be told from a live one here, so no root is taken for dead.
    pub fn exists(_pid: u32) -> bool {
        true
    }
}
