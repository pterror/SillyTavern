//! Tracks which derived keys reads depended on (`Visited`) and which keys publishes wrote (`Changed`), so a reader
//! can tell whether a write affected anything it read.
//!
//! Recorded ranges: a point get records its key, found or not; a scan records the part of its range it covered (all
//! of it if it returned fewer entries than its limit, else up to its last entry); an estimate records its range.
//! Invariant: a read whose visited ranges contain none of a publish's keys returns the same result after it.

use std::sync::Mutex;

/// Key ranges `[start, end)` a snapshot's reads depended on; `end` None means unbounded.
#[derive(Default)]
pub struct Visited {
    store: u64,
    ranges: Mutex<Ranges>,
}

#[derive(Default)]
struct Ranges {
    list: Vec<(Vec<u8>, Option<Vec<u8>>)>,
    /// Length of `list`'s prefix that is sorted by start, disjoint and non-adjacent.
    normal: usize,
}

fn after(key: &[u8]) -> Vec<u8> {
    let mut k = Vec::with_capacity(key.len() + 1);
    k.extend_from_slice(key);
    k.push(0);
    k
}

impl Ranges {
    fn normalize(&mut self) {
        if self.normal == self.list.len() {
            return;
        }
        let mut list = std::mem::take(&mut self.list);
        list.sort_unstable_by(|a, b| a.0.cmp(&b.0));
        let mut out: Vec<(Vec<u8>, Option<Vec<u8>>)> = Vec::with_capacity(list.len());
        for (start, end) in list {
            if let Some(last) = out.last_mut() {
                let reaches = match &last.1 {
                    None => true,
                    Some(e) => start <= *e,
                };
                if reaches {
                    last.1 = match (last.1.take(), end) {
                        (Some(a), Some(b)) => Some(a.max(b)),
                        _ => None,
                    };
                    continue;
                }
            }
            out.push((start, end));
        }
        self.normal = out.len();
        self.list = out;
    }
}

impl Visited {
    pub(crate) fn new(store: u64) -> Visited {
        Visited {
            store,
            ranges: Mutex::default(),
        }
    }

    fn add(&self, start: Vec<u8>, end: Option<Vec<u8>>) {
        let mut r = self.ranges.lock().unwrap();
        r.list.push((start, end));
    }

    pub fn key(&self, key: &[u8]) {
        self.add(key.to_vec(), Some(after(key)));
    }

    pub fn range(&self, start: &[u8], end: &[u8]) {
        self.add(start.to_vec(), Some(end.to_vec()));
    }

    /// Records a scan of `[start, end)` (`rev`: descending) whose last entry was `last`. `full`: it hit its limit, so
    /// it depended on the range only up to `last`.
    pub fn scanned(&self, start: &[u8], end: &[u8], rev: bool, last: Option<&[u8]>, full: bool) {
        match last {
            Some(last) if full && !rev => self.add(start.to_vec(), Some(after(last))),
            Some(last) if full => self.add(last.to_vec(), Some(end.to_vec())),
            _ => self.range(start, end),
        }
    }

    /// Whether `changed` wrote a key inside a visited range.
    pub fn meets(&self, changed: &Changed) -> bool {
        if changed.store != self.store {
            return false;
        }
        let mut r = self.ranges.lock().unwrap();
        r.normalize();
        if changed.all {
            return !r.list.is_empty();
        }
        let mut at = 0;
        for key in &changed.keys {
            while at < r.list.len() && r.list[at].1.as_ref().is_some_and(|e| e.as_slice() <= key.as_slice()) {
                at += 1;
            }
            let Some((start, _)) = r.list.get(at) else {
                return false;
            };
            if start.as_slice() <= key.as_slice() {
                return true;
            }
        }
        false
    }
}

/// Sorted derived keys written by one publish; `all` if it may have changed any key.
pub struct Changed {
    store: u64,
    /// 1-based sequence number among the changes sent to the store's watchers.
    pub(crate) seq: u64,
    keys: Vec<Vec<u8>>,
    all: bool,
}

impl Changed {
    pub(crate) fn keys(store: u64, mut keys: Vec<Vec<u8>>) -> Changed {
        keys.sort_unstable();
        keys.dedup();
        Changed {
            store,
            seq: 0,
            keys,
            all: false,
        }
    }

    pub(crate) fn all(store: u64) -> Changed {
        Changed {
            store,
            seq: 0,
            keys: Vec::new(),
            all: true,
        }
    }

    /// A change that may be of any key, in this one's place in the sequence.
    pub(crate) fn widened(&self) -> Changed {
        Changed {
            seq: self.seq,
            ..Changed::all(self.store)
        }
    }

    pub fn seq(&self) -> u64 {
        self.seq
    }

    pub fn len(&self) -> usize {
        self.keys.len()
    }

    pub fn is_empty(&self) -> bool {
        self.keys.is_empty() && !self.all
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn changed(keys: &[&[u8]]) -> Changed {
        Changed::keys(1, keys.iter().map(|k| k.to_vec()).collect())
    }

    #[test]
    fn a_point_meets_only_its_key() {
        let v = Visited::new(1);
        v.key(b"b");
        assert!(v.meets(&changed(&[b"b"])));
        assert!(!v.meets(&changed(&[b"a", b"b\0", b"ba", b"c"])));
    }

    #[test]
    fn a_limited_scan_meets_up_to_its_last_entry() {
        let v = Visited::new(1);
        v.scanned(b"b", b"f", false, Some(b"c"), true);
        assert!(v.meets(&changed(&[b"b"])));
        assert!(v.meets(&changed(&[b"c"])));
        assert!(!v.meets(&changed(&[b"a", b"ca", b"d"])));
        let r = Visited::new(1);
        r.scanned(b"b", b"f", true, Some(b"d"), true);
        assert!(r.meets(&changed(&[b"e"])));
        assert!(!r.meets(&changed(&[b"c", b"f"])));
        let short = Visited::new(1);
        short.scanned(b"b", b"f", false, Some(b"c"), false);
        assert!(short.meets(&changed(&[b"e"])));
        assert!(!short.meets(&changed(&[b"f"])));
    }

    #[test]
    fn ranges_merge_and_keep_meeting() {
        let v = Visited::new(1);
        v.range(b"m", b"p");
        v.key(b"a");
        v.range(b"c", b"e");
        v.range(b"d", b"h");
        assert!(v.meets(&changed(&[b"g"])));
        v.key(b"z");
        assert!(v.meets(&changed(&[b"z"])));
        assert!(!v.meets(&changed(&[b"b", b"h", b"q"])));
        assert!(v.meets(&Changed::all(1)));
        assert!(!Visited::new(1).meets(&Changed::all(1)));
    }

    #[test]
    fn another_stores_change_meets_nothing() {
        let v = Visited::new(1);
        v.key(b"a");
        assert!(!v.meets(&Changed::keys(2, vec![b"a".to_vec()])));
    }
}
