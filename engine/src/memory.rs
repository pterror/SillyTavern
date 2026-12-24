use std::alloc::{GlobalAlloc, Layout};
use std::sync::atomic::{AtomicIsize, Ordering};

pub struct Resident {
    system: sysinfo::System,
    pid: Option<sysinfo::Pid>,
    last: Option<usize>,
}

impl Resident {
    pub fn new() -> Resident {
        Resident {
            system: sysinfo::System::new(),
            pid: sysinfo::get_current_pid().ok(),
            last: None,
        }
    }

    pub fn read(&mut self) -> Option<usize> {
        if let Some(pid) = self.pid {
            self.system.refresh_processes_specifics(
                sysinfo::ProcessesToUpdate::Some(&[pid]),
                false,
                sysinfo::ProcessRefreshKind::nothing().with_memory(),
            );
            if let Some(bytes) = self
                .system
                .process(pid)
                .map(|p| p.memory())
                .filter(|&b| b > 0)
            {
                self.last = Some(usize::try_from(bytes).unwrap_or(usize::MAX));
            }
        }
        self.last
    }
}

impl Default for Resident {
    fn default() -> Resident {
        Resident::new()
    }
}

unsafe extern "C" {
    fn mi_option_set(option: std::ffi::c_int, value: std::ffi::c_long);
    #[cfg(test)]
    fn mi_option_get(option: std::ffi::c_int) -> std::ffi::c_long;
}

/// `mi_option_purge_delay` in mimalloc.h.
const PURGE_DELAY: std::ffi::c_int = 15;

/// Has the allocator give freed memory back to the system after 10 ms, not a second. That takes 20 to 30 MB off a load
/// of saves and reads and slows neither (measured).
pub fn return_freed_soon() {
    static SET: std::sync::Once = std::sync::Once::new();
    // SAFETY: mimalloc is linked in as the global allocator, and the option exists.
    SET.call_once(|| unsafe { mi_option_set(PURGE_DELAY, 10) });
}

#[test]
fn freed_memory_is_returned_soon() {
    return_freed_soon();
    assert_eq!(unsafe { mi_option_get(PURGE_DELAY) }, 10);
}

const STRIPES: usize = 64;

#[repr(align(128))]
struct Stripe(AtomicIsize);

static COUNTS: [Stripe; STRIPES] = [const { Stripe(AtomicIsize::new(0)) }; STRIPES];

fn stripe() -> &'static AtomicIsize {
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    thread_local! {
        static AT: std::cell::Cell<usize> = const { std::cell::Cell::new(STRIPES) };
    }
    let at = AT
        .try_with(|a| {
            if a.get() == STRIPES {
                a.set(NEXT.fetch_add(1, Ordering::Relaxed) % STRIPES);
            }
            a.get()
        })
        .unwrap_or(0);
    &COUNTS[at].0
}

pub fn committed() -> usize {
    let sum: isize = COUNTS.iter().map(|s| s.0.load(Ordering::Relaxed)).sum();
    sum.max(0) as usize
}

pub struct Counting<A>(pub A);

// SAFETY: every call is forwarded unchanged to the inner allocator; only the counters are updated.
unsafe impl<A: GlobalAlloc> GlobalAlloc for Counting<A> {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let p = unsafe { self.0.alloc(layout) };
        if !p.is_null() {
            stripe().fetch_add(layout.size() as isize, Ordering::Relaxed);
        }
        p
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        let p = unsafe { self.0.alloc_zeroed(layout) };
        if !p.is_null() {
            stripe().fetch_add(layout.size() as isize, Ordering::Relaxed);
        }
        p
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { self.0.dealloc(ptr, layout) };
        stripe().fetch_sub(layout.size() as isize, Ordering::Relaxed);
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let p = unsafe { self.0.realloc(ptr, layout, new_size) };
        if !p.is_null() {
            stripe().fetch_add(
                new_size as isize - layout.size() as isize,
                Ordering::Relaxed,
            );
        }
        p
    }
}
