use std::any::Any;
use std::collections::{BTreeMap, HashMap};
use std::hash::{BuildHasherDefault, Hasher};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use super::block::Block;

type BlockKey = (u64, u64);

/// A value of the cache's user, in place of a block.
pub type AnyValue = Arc<dyn Any + Send + Sync>;

/// Hashes the run and offset of a block's key, which no outside input chooses.
#[derive(Default)]
struct KeyHasher(u64);

impl Hasher for KeyHasher {
    fn finish(&self) -> u64 {
        self.0
    }

    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.write_u64(u64::from(b));
        }
    }

    fn write_u64(&mut self, n: u64) {
        self.0 = (self.0.rotate_left(5) ^ n).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
}

#[derive(Clone, PartialEq, Eq)]
enum Key {
    Block(BlockKey),
    Any(Arc<[u8]>),
}

#[derive(Default)]
struct Inner {
    blocks: HashMap<BlockKey, (Arc<Block>, u64), BuildHasherDefault<KeyHasher>>,
    /// Values keyed by bytes the user chooses, so hashed with a key of the process's own.
    any: HashMap<Arc<[u8]>, (AnyValue, usize, u64)>,
    /// Each entry by the tick it was placed at; an entry used since sits here at an older tick until eviction
    /// reaches it and moves it to its last use.
    by_use: BTreeMap<u64, Key>,
    bytes: usize,
    tick: u64,
}

impl Inner {
    fn used(&self, k: &Key) -> Option<u64> {
        match k {
            Key::Block(b) => self.blocks.get(b).map(|e| e.1),
            Key::Any(a) => self.any.get(a).map(|e| e.2),
        }
    }

    fn remove(&mut self, k: &Key) {
        let freed = match k {
            Key::Block(b) => self.blocks.remove(b).map(|(b, _)| b.size()),
            Key::Any(a) => self.any.remove(a).map(|(_, n, _)| n),
        };
        self.bytes -= freed.unwrap_or(0);
    }

    fn place(&mut self, k: Key, capacity: usize) {
        self.by_use.insert(self.tick, k);
        while self.bytes > capacity {
            let (placed, k) = self.by_use.pop_first().unwrap();
            let Some(used) = self.used(&k) else { continue };
            if used > placed {
                self.by_use.entry(used).or_insert(k);
                continue;
            }
            self.remove(&k);
        }
    }
}

/// The engine's one cache: run blocks and its user's values, bounded together in bytes, the least recently used
/// going first.
pub struct Cache {
    capacity: usize,
    inner: Mutex<Inner>,
    pub hits: AtomicU64,
    pub misses: AtomicU64,
}

impl Cache {
    pub fn new(capacity: usize) -> Cache {
        Cache {
            capacity,
            inner: Mutex::new(Inner::default()),
            hits: AtomicU64::new(0),
            misses: AtomicU64::new(0),
        }
    }

    fn count(&self, hit: bool) {
        let n = if hit { &self.hits } else { &self.misses };
        n.fetch_add(1, Ordering::Relaxed);
    }

    pub fn get(&self, key: BlockKey) -> Option<Arc<Block>> {
        let mut g = self.inner.lock().unwrap();
        let inner = &mut *g;
        inner.tick += 1;
        let tick = inner.tick;
        let found = inner.blocks.get_mut(&key).map(|(block, used)| {
            *used = tick;
            block.clone()
        });
        drop(g);
        self.count(found.is_some());
        found
    }

    pub fn insert(&self, key: BlockKey, block: Arc<Block>) {
        if block.size() > self.capacity {
            return;
        }
        let mut g = self.inner.lock().unwrap();
        let inner = &mut *g;
        inner.tick += 1;
        inner.bytes += block.size();
        if let Some((old, _)) = inner.blocks.insert(key, (block, inner.tick)) {
            inner.bytes -= old.size();
        }
        inner.place(Key::Block(key), self.capacity);
    }

    /// The value [`Cache::insert_any`] last put at `key`, while the cache keeps it. Every keyspace of a pool shares
    /// its cache, and with it these keys.
    pub fn get_any(&self, key: &[u8]) -> Option<AnyValue> {
        let mut g = self.inner.lock().unwrap();
        let inner = &mut *g;
        inner.tick += 1;
        let tick = inner.tick;
        let found = inner.any.get_mut(key).map(|(v, _, used)| {
            *used = tick;
            v.clone()
        });
        drop(g);
        self.count(found.is_some());
        found
    }

    /// Keeps `value` at `key`, weighing `bytes` (what it holds) and the key's own bytes against the capacity it
    /// shares with the blocks. A value heavier than the whole cache isn't kept, and takes what `key` held with it.
    pub fn insert_any(&self, key: Vec<u8>, value: AnyValue, bytes: usize) {
        let weight = bytes.saturating_add(key.len());
        let mut g = self.inner.lock().unwrap();
        let inner = &mut *g;
        let key: Arc<[u8]> = key.into();
        if weight > self.capacity {
            inner.remove(&Key::Any(key));
            return;
        }
        inner.tick += 1;
        inner.bytes += weight;
        if let Some((_, old, _)) = inner.any.insert(key.clone(), (value, weight, inner.tick)) {
            inner.bytes -= old;
        }
        inner.place(Key::Any(key), self.capacity);
    }

    pub fn remove_any(&self, key: &[u8]) {
        let mut g = self.inner.lock().unwrap();
        if let Some((_, n, _)) = g.any.remove(key) {
            g.bytes -= n;
        }
    }

    pub fn bytes(&self) -> usize {
        self.inner.lock().unwrap().bytes
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keyspace::block::{BlockBuilder, KIND_DATA};
    use crate::keyspace::val::Val;

    fn block() -> Arc<Block> {
        let mut b = BlockBuilder::default();
        b.add(b"k", &Val::Put(vec![0; 100]));
        Arc::new(Block::parse(b.finish(KIND_DATA)).unwrap())
    }

    #[test]
    fn the_least_recently_used_block_goes_first_and_the_bytes_stay_in_bounds() {
        let size = block().size();
        let cache = Cache::new(size * 3);
        for i in 0..3 {
            cache.insert((1, i), block());
        }
        assert!(cache.get((1, 0)).is_some());
        cache.insert((1, 3), block());
        assert!(cache.get((1, 1)).is_none());
        assert!(cache.get((1, 0)).is_some());
        cache.insert((1, 2), block());
        assert_eq!(cache.bytes(), size * 3);
        cache.get((1, 0));
        cache.insert((1, 4), block());
        assert!(cache.get((1, 3)).is_none());
        for k in [(1, 2), (1, 4), (1, 0)] {
            assert!(cache.get(k).is_some(), "{k:?}");
        }
        assert_eq!(cache.bytes(), size * 3);
        for i in 5..200 {
            cache.insert((2, i), block());
            cache.get((2, i - 1));
            assert!(cache.get((1, 0)).is_some(), "{i}");
            assert!(cache.bytes() <= size * 3);
        }
    }

    #[test]
    fn values_of_any_type_share_the_bound_and_the_order_of_use_with_blocks() {
        let size = block().size();
        let cache = Cache::new(size * 4);
        cache.insert((1, 0), block());
        cache.insert((1, 1), block());
        let weight = size - 3;
        cache.insert_any(b"one".to_vec(), Arc::new(String::from("one")), weight);
        cache.insert_any(b"two".to_vec(), Arc::new(7u64), weight);
        assert_eq!(cache.bytes(), size * 4);
        let got = cache.get_any(b"one").expect("a value kept");
        assert_eq!(got.downcast_ref::<String>().map(String::as_str), Some("one"));
        assert!(cache.get((1, 0)).is_some());
        cache.insert((1, 2), block());
        assert!(cache.get((1, 1)).is_none(), "the block used least goes first");
        assert!(cache.get_any(b"two").is_some());
        cache.insert_any(b"three".to_vec(), Arc::new(3u8), weight);
        assert!(cache.get_any(b"one").is_none(), "then the value used least");
        assert!(cache.bytes() <= size * 4);
        for i in 0..50 {
            cache.insert((3, i), block());
            assert!(cache.bytes() <= size * 4, "{i}");
        }
        assert!(cache.get_any(b"two").is_none() && cache.get_any(b"three").is_none());

        let cache = Cache::new(size * 4);
        cache.insert_any(b"k".to_vec(), Arc::new(1u8), 10);
        let before = cache.bytes();
        cache.insert_any(b"k".to_vec(), Arc::new(2u8), 20);
        assert_eq!(cache.bytes(), before + 10, "a value put again weighs what the new one holds");
        assert_eq!(cache.get_any(b"k").unwrap().downcast_ref::<u8>(), Some(&2));
        cache.remove_any(b"k");
        assert!(cache.get_any(b"k").is_none());
        assert_eq!(cache.bytes(), before - 11);
        cache.insert_any(b"k".to_vec(), Arc::new(1u8), 10);
        cache.insert_any(b"k".to_vec(), Arc::new(2u8), size * 5);
        assert!(cache.get_any(b"k").is_none(), "a value heavier than the cache takes the old one with it");
        assert_eq!(cache.bytes(), before - 11);
    }
}
