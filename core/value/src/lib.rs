//! What passes between modules: a tree of plain data whose leaves may be references.
//!
//! Subtrees are shared by count, so a value handed from one host part to another, or kept by the kernel while a
//! call is queued, is never copied. A runtime with its own heap builds its own values from this tree directly.

pub mod tree;

use std::collections::BTreeMap;
use std::fmt;
use std::sync::Arc;

#[derive(Clone, PartialEq)]
pub enum Value {
    Nil,
    Bool(bool),
    Num(f64),
    Str(Arc<str>),
    Bytes(Arc<[u8]>),
    List(Arc<[Value]>),
    Map(Arc<BTreeMap<Arc<str>, Value>>),
    Ref(Ref),
}

/// A reference as data: an id in the kernel's table, so holding it is holding the authority it names. A reference
/// is only made through the [`Minter`], which exists once, so no code (a module's or Rust's) can forge one.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Ref(u64);

impl Ref {
    pub fn id(self) -> u64 {
        self.0
    }
}

/// The one capability to make references.
pub struct Minter(());

static TAKEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

impl Minter {
    /// The minter, the first time it is asked for in a process; `None` after. The kernel takes it.
    pub fn take() -> Option<Minter> {
        (!TAKEN.swap(true, std::sync::atomic::Ordering::SeqCst)).then_some(Minter(()))
    }

    pub fn mint(&self, id: u64) -> Ref {
        Ref(id)
    }
}

impl fmt::Debug for Ref {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "ref#{}", self.0)
    }
}

impl fmt::Debug for Value {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Value::Nil => f.write_str("nil"),
            Value::Bool(b) => write!(f, "{b}"),
            Value::Num(n) => write!(f, "{n}"),
            Value::Str(s) => write!(f, "{s:?}"),
            Value::Bytes(b) => write!(f, "bytes{:?}", &b[..]),
            Value::List(l) => f.debug_list().entries(l.iter()).finish(),
            Value::Map(m) => f.debug_map().entries(m.iter()).finish(),
            Value::Ref(r) => write!(f, "{r:?}"),
        }
    }
}

impl Value {
    pub fn str(s: &str) -> Value {
        Value::Str(s.into())
    }

    pub fn list(items: Vec<Value>) -> Value {
        Value::List(items.into())
    }

    pub fn map<'a>(entries: impl IntoIterator<Item = (&'a str, Value)>) -> Value {
        Value::Map(Arc::new(entries.into_iter().map(|(k, v)| (Arc::from(k), v)).collect()))
    }

    pub fn as_num(&self) -> Option<f64> {
        match self {
            Value::Num(n) => Some(*n),
            _ => None,
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Value::Str(s) => Some(s),
            _ => None,
        }
    }

    pub fn as_ref(&self) -> Option<Ref> {
        match self {
            Value::Ref(r) => Some(*r),
            _ => None,
        }
    }

    pub fn get(&self, key: &str) -> Option<&Value> {
        match self {
            Value::Map(m) => m.get(key),
            _ => None,
        }
    }
}

/// How a call fails. The first three are the call's own failures; `Error` is the callee raising.
#[derive(Clone, Debug, PartialEq)]
pub enum Fail {
    /// The callee's instance is no longer there: uninstalled, or failed (out of memory, a runtime fault).
    Gone,
    /// The task doing the work was cancelled, by its caller's cancellation or its budget running out.
    Cancelled,
    /// The reference called through was revoked.
    Revoked,
    Error(Value),
}

impl Fail {
    pub fn msg(m: impl Into<String>) -> Fail {
        Fail::Error(Value::Str(m.into().into()))
    }
}

pub type Outcome = Result<Value, Fail>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_minter_is_handed_out_once() {
        let m = Minter::take().expect("the first ask gets it");
        assert!(Minter::take().is_none());
        assert_eq!(m.mint(7).id(), 7);
    }
}
