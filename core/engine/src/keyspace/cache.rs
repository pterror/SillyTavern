//! The engine's one cache: run blocks, log blocks and its user's values, bounded together in bytes of heap, the
//! least recently used going first.
//!
//! What it charges is what it allocated: for an entry, the box its value is shared in (`Layout::for_value`), the
//! heap the value owns (given exactly by whoever makes it) and the key's bytes; for itself, its slots and buckets
//! as allocated (`capacity` times the element's size, as `Vec` allocates). So the bound holds in memory.

use std::alloc::Layout;
use std::any::{Any, TypeId};
use std::hash::{BuildHasher, RandomState};
use std::ops::Deref;
use std::ptr::NonNull;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering, fence};

/// A run's uid, or a log file's number with [`LOG`] set, and a block's offset in it.
pub type BlockKey = (u64, u64);

/// Set in the first part of a log block's key, which run uids never reach.
pub const LOG: u64 = 1 << 63;

/// A value shared by count in one allocation, its box, whose size is `Layout::for_value` of it.
pub struct Shared<T: ?Sized> {
    ptr: NonNull<SharedBox<T>>,
}

struct SharedBox<T: ?Sized> {
    count: AtomicUsize,
    value: T,
}

// SAFETY: a `Shared` hands out only `&T` and drops `T` once, on the thread that drops the last count, as `Arc` does.
unsafe impl<T: ?Sized + Send + Sync> Send for Shared<T> {}
// SAFETY: as above.
unsafe impl<T: ?Sized + Send + Sync> Sync for Shared<T> {}

impl<T> Shared<T> {
    pub fn new(value: T) -> Shared<T> {
        let b = Box::new(SharedBox {
            count: AtomicUsize::new(1),
            value,
        });
        Shared {
            ptr: NonNull::from(Box::leak(b)),
        }
    }
}

impl<T: Any + Send + Sync> Shared<T> {
    fn erase(self) -> Shared<dyn Any + Send + Sync> {
        let ptr: *mut SharedBox<dyn Any + Send + Sync> = self.ptr.as_ptr();
        std::mem::forget(self);
        // SAFETY: `ptr` is the box `self` held, unsized in place.
        Shared {
            ptr: unsafe { NonNull::new_unchecked(ptr) },
        }
    }
}

impl Shared<dyn Any + Send + Sync> {
    fn downcast<T: Any>(&self) -> Option<Shared<T>> {
        let v: &(dyn Any + Send + Sync) = &self.inner().value;
        if v.type_id() != TypeId::of::<T>() {
            return None;
        }
        self.inner().count.fetch_add(1, Ordering::Relaxed);
        Some(Shared { ptr: self.ptr.cast() })
    }
}

impl<T: ?Sized> Shared<T> {
    fn inner(&self) -> &SharedBox<T> {
        // SAFETY: the box lives while any count does, and this is one.
        unsafe { self.ptr.as_ref() }
    }

    /// The bytes its box takes.
    pub fn box_bytes(this: &Self) -> usize {
        Layout::for_value(this.inner()).size()
    }
}

impl<T: ?Sized> Clone for Shared<T> {
    fn clone(&self) -> Self {
        self.inner().count.fetch_add(1, Ordering::Relaxed);
        Shared { ptr: self.ptr }
    }
}

impl<T: ?Sized> Drop for Shared<T> {
    fn drop(&mut self) {
        if self.inner().count.fetch_sub(1, Ordering::Release) != 1 {
            return;
        }
        fence(Ordering::Acquire);
        // SAFETY: this was the last count, so nothing else reaches the box, which `Box::leak` made.
        drop(unsafe { Box::from_raw(self.ptr.as_ptr()) });
    }
}

impl<T: ?Sized> Deref for Shared<T> {
    type Target = T;

    fn deref(&self) -> &T {
        &self.inner().value
    }
}

impl<T: ?Sized + std::fmt::Debug> std::fmt::Debug for Shared<T> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        (**self).fmt(f)
    }
}

enum Key {
    Block(BlockKey),
    User(Box<[u8]>),
}

impl Key {
    fn heap(&self) -> usize {
        match self {
            Key::Block(_) => 0,
            Key::User(k) => k.len(),
        }
    }
}

const NONE: u32 = u32::MAX;

struct Slot {
    key: Key,
    value: Option<Shared<dyn Any + Send + Sync>>,
    /// What it is charged: its value's box and heap, and its key's bytes.
    weight: usize,
    hash: u64,
    /// The slots used just before (`newer`) and after it; the next slot in its bucket, or in the free list.
    newer: u32,
    older: u32,
    chain: u32,
}

#[derive(Default)]
struct Inner {
    slots: Vec<Slot>,
    buckets: Vec<u32>,
    free: Option<u32>,
    newest: Option<u32>,
    oldest: Option<u32>,
    live: usize,
    /// The weights of the live slots, summed.
    held: usize,
}

impl Inner {
    fn bytes(&self) -> usize {
        self.held + self.slots.capacity() * size_of::<Slot>() + self.buckets.capacity() * size_of::<u32>()
    }

    fn bucket(&self, hash: u64) -> usize {
        (hash as usize) & (self.buckets.len() - 1)
    }

    fn find(&self, hash: u64, key: &KeyRef) -> Option<u32> {
        if self.buckets.is_empty() {
            return None;
        }
        let mut at = self.buckets[self.bucket(hash)];
        while at != NONE {
            let s = &self.slots[at as usize];
            if s.hash == hash && key.is(&s.key) {
                return Some(at);
            }
            at = s.chain;
        }
        None
    }

    fn unlink_use(&mut self, i: u32) {
        let (newer, older) = (self.slots[i as usize].newer, self.slots[i as usize].older);
        match newer {
            NONE => self.newest = (older != NONE).then_some(older),
            n => self.slots[n as usize].older = older,
        }
        match older {
            NONE => self.oldest = (newer != NONE).then_some(newer),
            o => self.slots[o as usize].newer = newer,
        }
    }

    fn link_newest(&mut self, i: u32) {
        let old = self.newest.unwrap_or(NONE);
        let s = &mut self.slots[i as usize];
        (s.newer, s.older) = (NONE, old);
        if old != NONE {
            self.slots[old as usize].newer = i;
        }
        self.newest = Some(i);
        if self.oldest.is_none() {
            self.oldest = Some(i);
        }
    }

    fn used(&mut self, i: u32) {
        if self.newest != Some(i) {
            self.unlink_use(i);
            self.link_newest(i);
        }
    }

    /// Takes the slot `i` out, dropping its value.
    fn remove(&mut self, i: u32) {
        self.unlink_use(i);
        let b = self.bucket(self.slots[i as usize].hash);
        let mut at = self.buckets[b];
        if at == i {
            self.buckets[b] = self.slots[i as usize].chain;
        } else {
            while self.slots[at as usize].chain != i {
                at = self.slots[at as usize].chain;
            }
            self.slots[at as usize].chain = self.slots[i as usize].chain;
        }
        let s = &mut self.slots[i as usize];
        self.held -= s.weight;
        s.weight = 0;
        s.value = None;
        s.key = Key::Block((0, 0));
        s.chain = self.free.unwrap_or(NONE);
        self.free = Some(i);
        self.live -= 1;
    }

    /// A slot for a new entry: a free one, or one more, the slots doubling when full.
    fn take_slot(&mut self) -> Option<u32> {
        if let Some(i) = self.free {
            let next = self.slots[i as usize].chain;
            self.free = (next != NONE).then_some(next);
            return Some(i);
        }
        if self.slots.len() >= NONE as usize {
            return None;
        }
        if self.slots.len() == self.slots.capacity() {
            self.slots.reserve_exact(self.slots.capacity().max(16));
        }
        self.slots.push(Slot {
            key: Key::Block((0, 0)),
            value: None,
            weight: 0,
            hash: 0,
            newer: NONE,
            older: NONE,
            chain: NONE,
        });
        Some((self.slots.len() - 1) as u32)
    }

    /// Doubles the buckets once the live slots outnumber them, so a bucket holds one slot on average.
    fn grow_buckets(&mut self) {
        if self.live < self.buckets.len() {
            return;
        }
        let n = (self.buckets.len() * 2).max(16);
        let mut b = Vec::with_capacity(n);
        b.resize(n, NONE);
        self.buckets = b;
        let mut at = self.newest.unwrap_or(NONE);
        while at != NONE {
            let k = self.bucket(self.slots[at as usize].hash);
            self.slots[at as usize].chain = self.buckets[k];
            self.buckets[k] = at;
            at = self.slots[at as usize].older;
        }
    }

    fn put(&mut self, hash: u64, key: Key, value: Shared<dyn Any + Send + Sync>, weight: usize, capacity: usize) {
        let Some(i) = self.take_slot() else { return };
        {
            let s = &mut self.slots[i as usize];
            (s.key, s.value, s.weight, s.hash) = (key, Some(value), weight, hash);
        }
        self.live += 1;
        self.held += weight;
        self.grow_buckets();
        let b = self.bucket(hash);
        self.slots[i as usize].chain = self.buckets[b];
        self.buckets[b] = i;
        self.link_newest(i);
        while self.bytes() > capacity {
            match self.oldest {
                Some(o) => self.remove(o),
                None => break,
            }
        }
    }
}

/// A key as a lookup gives it, borrowed.
enum KeyRef<'a> {
    Block(BlockKey),
    User(&'a [u8]),
}

impl KeyRef<'_> {
    fn is(&self, k: &Key) -> bool {
        match (self, k) {
            (KeyRef::Block(a), Key::Block(b)) => a == b,
            (KeyRef::User(a), Key::User(b)) => *a == &b[..],
            _ => false,
        }
    }
}

/// The engine's one cache; see the module's description.
pub struct Cache {
    capacity: usize,
    inner: Mutex<Inner>,
    /// Hashes the keys the user chooses with a key of the process's own.
    hasher: RandomState,
    pub hits: AtomicU64,
    pub misses: AtomicU64,
}

impl Cache {
    pub fn new(capacity: usize) -> Cache {
        Cache {
            capacity,
            inner: Mutex::new(Inner::default()),
            hasher: RandomState::new(),
            hits: AtomicU64::new(0),
            misses: AtomicU64::new(0),
        }
    }

    fn hash(&self, key: &KeyRef) -> u64 {
        match key {
            KeyRef::Block((a, b)) => {
                let h = (a.rotate_left(29) ^ b).wrapping_mul(0x9e37_79b9_7f4a_7c15);
                h ^ (h >> 31)
            }
            KeyRef::User(k) => self.hasher.hash_one(k),
        }
    }

    fn lookup<T: Any>(&self, key: KeyRef) -> Option<Shared<T>> {
        let hash = self.hash(&key);
        let mut g = self.inner.lock().unwrap();
        let found = g.find(hash, &key).and_then(|i| {
            g.used(i);
            g.slots[i as usize].value.as_ref().and_then(|v| v.downcast::<T>())
        });
        drop(g);
        let n = if found.is_some() { &self.hits } else { &self.misses };
        n.fetch_add(1, Ordering::Relaxed);
        found
    }

    fn keep<T: Any + Send + Sync>(&self, key: KeyRef, value: Shared<T>, heap: usize) {
        let hash = self.hash(&key);
        let weight = Shared::box_bytes(&value) + heap + match key {
            KeyRef::Block(_) => 0,
            KeyRef::User(k) => k.len(),
        };
        let mut g = self.inner.lock().unwrap();
        if let Some(i) = g.find(hash, &key) {
            g.remove(i);
        }
        if weight > self.capacity {
            return;
        }
        let key = match key {
            KeyRef::Block(b) => Key::Block(b),
            KeyRef::User(k) => Key::User(k.into()),
        };
        debug_assert_eq!(key.heap() + Shared::box_bytes(&value) + heap, weight);
        g.put(hash, key, value.erase(), weight, self.capacity);
    }

    /// The value kept at a block's key, when it is a `T`.
    pub fn get_at<T: Any>(&self, key: BlockKey) -> Option<Shared<T>> {
        self.lookup(KeyRef::Block(key))
    }

    /// Keeps `value` at a block's key; `heap` is the bytes of heap it owns, besides its box.
    pub fn insert_at<T: Any + Send + Sync>(&self, key: BlockKey, value: Shared<T>, heap: usize) {
        self.keep(KeyRef::Block(key), value, heap);
    }

    /// The value kept at `key`, a key the cache's user chose, when it is a `T`. Every keyspace of a pool shares
    /// its cache, and with it these keys.
    pub fn get<T: Any>(&self, key: &[u8]) -> Option<Shared<T>> {
        self.lookup(KeyRef::User(key))
    }

    /// Keeps `value` at `key`; `heap` is the bytes of heap it owns, besides its box. A value heavier than the whole
    /// cache isn't kept, and takes what `key` held with it.
    pub fn insert<T: Any + Send + Sync>(&self, key: &[u8], value: Shared<T>, heap: usize) {
        self.keep(KeyRef::User(key), value, heap);
    }

    pub fn remove(&self, key: &[u8]) {
        let k = KeyRef::User(key);
        let hash = self.hash(&k);
        let mut g = self.inner.lock().unwrap();
        if let Some(i) = g.find(hash, &k) {
            g.remove(i);
        }
    }

    /// The bytes of heap it holds: its entries' and its own.
    pub fn bytes(&self) -> usize {
        self.inner.lock().unwrap().bytes()
    }

    /// How many entries it holds.
    pub fn len(&self) -> usize {
        self.inner.lock().unwrap().live
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_least_recently_used_entry_goes_first_and_the_bytes_stay_in_bounds() {
        let probe = Cache::new(usize::MAX);
        probe.insert_at((1, 0), Shared::new([0u8; 100]), 0);
        let own = probe.bytes() - Shared::box_bytes(&Shared::new([0u8; 100]));
        let one = Shared::box_bytes(&Shared::new([0u8; 100]));
        // Room for three entries beside the cache's own slots and buckets.
        let cache = Cache::new(own + one * 3);
        for i in 0..3 {
            cache.insert_at((1, i), Shared::new([0u8; 100]), 0);
        }
        assert_eq!(cache.len(), 3);
        assert!(cache.get_at::<[u8; 100]>((1, 0)).is_some());
        cache.insert_at((1, 3), Shared::new([0u8; 100]), 0);
        assert!(cache.get_at::<[u8; 100]>((1, 1)).is_none(), "the least recently used went");
        assert!(cache.get_at::<[u8; 100]>((1, 0)).is_some());
        assert!(cache.get_at::<u8>((1, 0)).is_none(), "an entry of another type reads as none");
        for i in 4..200 {
            cache.insert_at((2, i), Shared::new([0u8; 100]), 0);
            assert!(cache.get_at::<[u8; 100]>((1, 0)).is_some(), "{i}");
            assert!(cache.bytes() <= own + one * 3);
        }
    }

    #[test]
    fn the_users_values_share_the_bound_and_a_value_put_again_replaces_the_old() {
        let cache = Cache::new(1 << 20);
        cache.insert(b"k", Shared::new(String::from("one")), 3);
        let before = cache.bytes();
        cache.insert(b"k", Shared::new(String::from("seven")), 5);
        assert_eq!(cache.bytes(), before + 2);
        assert_eq!(cache.get::<String>(b"k").as_deref().map(String::as_str), Some("seven"));
        cache.remove(b"k");
        assert!(cache.get::<String>(b"k").is_none());
        cache.insert(b"k", Shared::new(1u8), 0);
        cache.insert(b"k", Shared::new(2u8), 2 << 20);
        assert!(cache.get::<u8>(b"k").is_none(), "a value heavier than the cache takes the old one with it");
        assert_eq!(cache.len(), 0);
    }

    #[test]
    fn a_value_lives_while_a_reader_holds_it_after_the_cache_let_it_go() {
        let cache = Cache::new(1 << 20);
        cache.insert(b"v", Shared::new(vec![7u8; 10]), 10);
        let held = cache.get::<Vec<u8>>(b"v").unwrap();
        cache.remove(b"v");
        assert_eq!(*held, vec![7u8; 10]);
    }
}
