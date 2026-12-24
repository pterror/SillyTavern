//! Locks and panics: what stays usable after a thread panicked.

use std::any::Any;
use std::sync::{Mutex, MutexGuard};

/// Locks `m` even if a thread panicked while holding it. For code that must run after a panic: drops and closing.
pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn panic_message(panic: &(dyn Any + Send)) -> String {
    if let Some(s) = panic.downcast_ref::<&str>() {
        s.to_string()
    } else if let Some(s) = panic.downcast_ref::<String>() {
        s.clone()
    } else {
        "unknown panic".into()
    }
}
