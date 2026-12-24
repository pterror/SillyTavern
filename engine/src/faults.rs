use std::io;
#[cfg(not(test))]
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Op {
    Sync,
    SyncDir,
    Remove,
}

#[cfg(not(test))]
#[inline(always)]
pub fn op(_: Op, _: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(not(test))]
#[inline(always)]
pub fn write(_: &Path, _: u64, _: usize) -> io::Result<Option<usize>> {
    Ok(None)
}

#[cfg(not(test))]
#[inline(always)]
pub fn rename(_: &Path, _: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(not(test))]
#[inline(always)]
pub fn set_len(_: &Path, _: u64) -> io::Result<()> {
    Ok(())
}

pub fn torn() -> io::Error {
    io::Error::other("injected: torn write")
}

#[cfg(test)]
pub use sim::*;

#[cfg(test)]
mod sim {
    use std::collections::BTreeMap;
    use std::io;
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use super::Op;

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum Fault {
        Eio,
        Enospc,
        Torn,
        Crash,
    }

    pub struct Crashed;

    pub fn catch_crash<T>(f: impl FnOnce() -> T) -> Option<T> {
        static QUIET: std::sync::Once = std::sync::Once::new();
        QUIET.call_once(|| {
            let default = std::panic::take_hook();
            std::panic::set_hook(Box::new(move |info| {
                if info.payload().downcast_ref::<Crashed>().is_none() {
                    default(info);
                }
            }));
        });
        match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
            Ok(v) => Some(v),
            Err(e) if e.downcast_ref::<Crashed>().is_some() => None,
            Err(e) => std::panic::resume_unwind(e),
        }
    }

    #[derive(Default, Debug, Clone, Copy)]
    struct Lengths {
        written: u64,
        synced: u64,
    }

    struct Plan {
        dir: PathBuf,
        ops: u64,
        at: Option<(u64, Fault)>,
        crashed: bool,
        sync_takes: Duration,
        syncs_fail: bool,
        seed: u64,
        files: BTreeMap<PathBuf, Lengths>,
    }

    impl Plan {
        /// What was in a file before the plan's first operation on it counts as synced.
        fn lengths(&mut self, path: &Path) -> &mut Lengths {
            self.files.entry(path.to_path_buf()).or_insert_with(|| {
                let len = std::fs::metadata(path).map_or(0, |m| m.len());
                Lengths {
                    written: len,
                    synced: len,
                }
            })
        }
    }

    static PLANS:Mutex<Vec<Arc<Mutex<Plan>>>> = Mutex::new(Vec::new());

    pub struct Faults(Arc<Mutex<Plan>>);

    impl Faults {
        pub fn install(dir: &Path, at: Option<(u64, Fault)>, seed: u64) -> Faults {
            let plan = Arc::new(Mutex::new(Plan {
                dir: dir.to_path_buf(),
                ops: 0,
                at,
                crashed: false,
                sync_takes: Duration::ZERO,
                syncs_fail: false,
                seed,
                files: BTreeMap::new(),
            }));
            PLANS.lock().unwrap().push(plan.clone());
            Faults(plan)
        }

        pub fn slow_syncs(&self, takes: Duration) {
            self.0.lock().unwrap().sync_takes = takes;
        }

        pub fn fail_syncs(&self) {
            self.0.lock().unwrap().syncs_fail = true;
        }

        pub fn ops(&self) -> u64 {
            self.0.lock().unwrap().ops
        }

        pub fn fired(&self) -> bool {
            let p = self.0.lock().unwrap();
            p.at.is_some_and(|(n, _)| p.ops >= n)
        }

        pub fn crash_cut(&self) -> u64 {
            let mut p = self.0.lock().unwrap();
            let mut cut = 0;
            let files: Vec<_> = p.files.iter().map(|(f, l)| (f.clone(), *l)).collect();
            for (f, l) in files {
                let Ok(meta) = std::fs::metadata(&f) else {
                    continue;
                };
                let len = meta.len();
                if len <= l.synced {
                    continue;
                }
                let keep = l.synced + next(&mut p.seed) % (len - l.synced + 1);
                if keep < len {
                    let h = std::fs::OpenOptions::new().write(true).open(&f).unwrap();
                    h.set_len(keep).unwrap();
                    cut += len - keep;
                }
            }
            cut
        }
    }

    impl Drop for Faults {
        fn drop(&mut self) {
            PLANS.lock().unwrap().retain(|p| !Arc::ptr_eq(p, &self.0));
        }
    }

    fn next(state: &mut u64) -> u64 {
        *state = state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = *state;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn plan_for(path: &Path) -> Option<Arc<Mutex<Plan>>> {
        PLANS
            .lock()
            .unwrap()
            .iter()
            .find(|p| path.starts_with(&p.lock().unwrap().dir))
            .cloned()
    }

    fn error(f: Fault) -> io::Error {
        match f {
            Fault::Enospc => io::Error::from_raw_os_error(28),
            _ => io::Error::from_raw_os_error(5),
        }
    }

    fn count(p: &mut Plan, what: &str, path: &Path) -> Option<Fault> {
        p.ops += 1;
        if std::env::var_os("ST_FAULT_TRACE").is_some() {
            eprintln!("fault op {} {what} {}", p.ops, path.display());
        }
        if p.crashed {
            return Some(Fault::Crash);
        }
        match p.at {
            Some((n, f)) if n == p.ops => {
                if f != Fault::Eio && f != Fault::Enospc {
                    p.crashed = true;
                }
                Some(f)
            }
            _ => None,
        }
    }

    fn fail(p: std::sync::MutexGuard<'_, Plan>, f: Fault) -> io::Error {
        drop(p);
        if f == Fault::Crash && !std::thread::panicking() {
            std::panic::panic_any(Crashed);
        }
        error(f)
    }

    pub fn op(op: Op, path: &Path) -> io::Result<()> {
        if op == Op::Remove {
            forget_unreadable(path);
        }
        let Some(plan) = plan_for(path) else {
            return Ok(());
        };
        let mut p = plan.lock().unwrap();
        if let Some(f) = count(&mut p, &format!("{op:?}"), path) {
            return Err(fail(p, f));
        }
        match op {
            Op::Sync if p.syncs_fail => return Err(fail(p, Fault::Eio)),
            Op::Sync => {
                let l = p.lengths(path);
                l.synced = l.synced.max(l.written);
                let takes = p.sync_takes;
                drop(p);
                std::thread::sleep(takes);
            }
            Op::Remove => {
                p.files.remove(path);
            }
            Op::SyncDir => {}
        }
        Ok(())
    }

    static UNREADABLE: Mutex<Vec<(PathBuf, std::ops::Range<u64>)>> = Mutex::new(Vec::new());

    /// Makes reads of a part of a file fail until all of it is written over in one write, as a disk's bad sector does.
    /// A write to some of it fails too.
    pub fn make_unreadable(path: &Path, range: std::ops::Range<u64>) {
        UNREADABLE.lock().unwrap().push((path.to_path_buf(), range));
    }

    /// Forgets `make_unreadable` for a file, or for all files in a directory.
    pub fn forget_unreadable(path: &Path) {
        UNREADABLE.lock().unwrap().retain(|(p, _)| !p.starts_with(path));
    }

    pub fn read(path: &Path, offset: u64, len: usize) -> io::Result<()> {
        let end = offset + len as u64;
        let bad = UNREADABLE.lock().unwrap();
        match bad.iter().any(|(p, r)| p == path && r.start < end && offset < r.end) {
            true => Err(error(Fault::Eio)),
            false => Ok(()),
        }
    }

    pub fn write(path: &Path, offset: u64, len: usize) -> io::Result<Option<usize>> {
        let end = offset + len as u64;
        UNREADABLE
            .lock()
            .unwrap()
            .retain(|(p, r)| p != path || r.start < offset || end < r.end);
        read(path, offset, len)?;
        let Some(plan) = plan_for(path) else {
            return Ok(None);
        };
        let mut p = plan.lock().unwrap();
        let fault = count(&mut p, "Write", path);
        let n = match fault {
            None => len,
            Some(Fault::Torn) => (next(&mut p.seed) % len.max(1) as u64) as usize,
            Some(f) => return Err(fail(p, f)),
        };
        let l = p.lengths(path);
        l.written = l.written.max(offset + n as u64);
        Ok((n < len || fault.is_some()).then_some(n))
    }

    pub fn rename(from: &Path, to: &Path) -> io::Result<()> {
        forget_unreadable(to);
        let Some(plan) = plan_for(from) else {
            return Ok(());
        };
        let mut p = plan.lock().unwrap();
        if let Some(f) = count(&mut p, "Rename", from) {
            return Err(fail(p, f));
        }
        if let Some(l) = p.files.remove(from) {
            p.files.insert(to.to_path_buf(), l);
        }
        Ok(())
    }

    pub fn set_len(path: &Path, len: u64) -> io::Result<()> {
        UNREADABLE
            .lock()
            .unwrap()
            .retain(|(p, r)| p != path || r.start < len);
        let Some(plan) = plan_for(path) else {
            return Ok(());
        };
        let mut p = plan.lock().unwrap();
        if let Some(f) = count(&mut p, "SetLen", path) {
            return Err(fail(p, f));
        }
        let l = p.lengths(path);
        l.written = len;
        l.synced = l.synced.min(len);
        Ok(())
    }
}
