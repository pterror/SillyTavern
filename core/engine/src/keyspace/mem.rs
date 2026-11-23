
use super::val::Val;

const MIN_CHUNK: usize = 4 << 10;
const MAX_CHUNK: usize = 1 << 20;

/// The most levels a node has: a node rises a level with odds `1/4`, so `log_4(2^32)` levels serve every node a
/// `u32` index names. Odds of 1/4 make a search read as many links as odds of 1/2 do, from 2/3 of the links.
const MAX_HEIGHT: usize = 16;
const NIL: u32 = u32::MAX;

pub struct Readers<'a>(pub &'a [u64]);

impl Readers<'_> {
    fn reads(&self, from: u64, to: u64) -> bool {
        let i = self.0.partition_point(|&r| r < from);
        self.0.get(i).is_some_and(|&r| r < to)
    }
}

struct Bytes {
    ptr: *const u8,
    len: usize,
}

impl Bytes {
    fn get(&self) -> &[u8] {
        // SAFETY: points into a live chunk of the `Mem` that holds this `Bytes`, which never writes it again.
        unsafe { std::slice::from_raw_parts(self.ptr, self.len) }
    }
}

enum Stored {
    Put(Bytes),
    Ranked(u32, Bytes),
    Del,
    Add(i64),
    Max(u64),
    Map(Vec<(u32, u32)>),
    MaxMap(Vec<(u32, u32)>),
    AddMap(Vec<(u32, i64)>),
}

impl Stored {
    fn val(&self) -> Val {
        match self {
            Stored::Put(b) => Val::Put(b.get().to_vec()),
            Stored::Ranked(r, b) => Val::Ranked(*r, b.get().to_vec()),
            Stored::Del => Val::Del,
            Stored::Add(n) => Val::Add(*n),
            Stored::Max(n) => Val::Max(*n),
            Stored::Map(p) => Val::Map(p.clone()),
            Stored::MaxMap(p) => Val::MaxMap(p.clone()),
            Stored::AddMap(p) => Val::AddMap(p.clone()),
        }
    }

    /// The bytes it holds outside the buffer's chunks.
    fn heap(&self) -> usize {
        match self {
            Stored::Map(p) | Stored::MaxMap(p) => p.capacity() * size_of::<(u32, u32)>(),
            Stored::AddMap(p) => p.capacity() * size_of::<(u32, i64)>(),
            _ => 0,
        }
    }

    /// Folds `newer` into it where it can in place; else returns what the two fold to.
    fn fold(&mut self, key: &[u8], newer: Val) -> Option<Val> {
        match (self, newer) {
            (Stored::Add(old), Val::Add(n)) => *old = old.wrapping_add(n),
            (Stored::Max(old), Val::Max(n)) => *old = n.max(*old),
            (Stored::Map(old), Val::Map(n)) => *old = super::val::map_over(&n, std::mem::take(old)),
            (Stored::MaxMap(old), Val::MaxMap(n)) => *old = super::val::map_max(&n, std::mem::take(old)),
            (Stored::AddMap(old), Val::AddMap(n)) => *old = super::val::add_pairs(&n, std::mem::take(old)),
            (old, v) => return Some(v.over(key, &old.val())),
        }
        None
    }
}

/// What a buffer holds for a key, borrowed: bytes (a put's, a ranked put's), a deletion, or an operand that must
/// fold with what is below it.
#[derive(Clone, Copy)]
pub enum Ref<'a> {
    Bytes(&'a [u8]),
    Del,
    Operand,
}

impl Stored {
    fn as_ref(&self) -> Ref<'_> {
        match self {
            Stored::Put(b) | Stored::Ranked(_, b) => Ref::Bytes(b.get()),
            Stored::Del => Ref::Del,
            _ => Ref::Operand,
        }
    }
}

/// A buffer's entries of a range in key order, or from the end, as of a sequence or as they are now.
pub struct Cursor<'a> {
    range: Range<'a>,
    rev: bool,
    seq: Option<u64>,
    head: Option<(&'a [u8], &'a Stored)>,
}

impl<'a> Cursor<'a> {
    pub fn key(&self) -> Option<&'a [u8]> {
        self.head.map(|h| h.0)
    }

    pub fn entry(&self) -> Option<(&'a [u8], Ref<'a>)> {
        self.head.map(|(k, v)| (k, v.as_ref()))
    }

    /// The current entry's value, owned.
    pub fn val(&self) -> Option<Val> {
        self.head.map(|h| h.1.val())
    }

    pub fn advance(&mut self) {
        self.head = loop {
            let next = if self.rev { self.range.next_back() } else { self.range.next() };
            let Some((k, slot)) = next else { break None };
            let v = match self.seq {
                Some(s) => match slot.at(s) {
                    Some(v) => v,
                    None => continue,
                },
                None => &slot.val,
            };
            break Some((k, v));
        };
    }
}

struct Slot {
    seq: u64,
    val: Stored,
    older: Vec<(u64, Stored)>,
}

impl Slot {
    fn at(&self, seq: u64) -> Option<&Stored> {
        if self.seq <= seq {
            return Some(&self.val);
        }
        self.older
            .iter()
            .rev()
            .find(|(s, _)| *s <= seq)
            .map(|(_, v)| v)
    }

    /// The bytes it holds outside the buffer's chunks.
    fn heap(&self) -> usize {
        let older = self.older.capacity() * size_of::<(u64, Stored)>();
        self.val.heap() + older + self.older.iter().map(|(_, v)| v.heap()).sum::<usize>()
    }

    /// Drops the older values no reader reads.
    fn prune(&mut self, readers: &Readers) {
        if self.older.is_empty() {
            return;
        }
        let ends: Vec<u64> = self.older.iter().skip(1).map(|x| x.0).chain([self.seq]).collect();
        let mut ends = ends.into_iter();
        self.older.retain(|(s, _)| readers.reads(*s, ends.next().unwrap()));
        if self.older.is_empty() {
            self.older = Vec::new();
        }
    }
}

/// An entry of the buffer's skip list: its key, what it holds, and its links, `height` of them at `links`, the
/// next node at each level.
struct Node {
    key: Bytes,
    slot: Slot,
    links: *mut u8,
    height: u8,
    /// The node before it at the lowest level.
    prev: u32,
}

/// The nodes, by index, in chunks that double from one node up to `PER_CHUNK`, then stay there, so no node moves
/// once placed and the room a buffer holds for nodes it hasn't yet is at most what its nodes take, and at most a
/// chunk.
#[derive(Default)]
struct Nodes {
    chunks: Vec<Vec<Node>>,
    len: u32,
}

impl Nodes {
    /// The most nodes a chunk holds: as many as fit the buffer's smallest chunk of bytes, a power of two.
    const PER_CHUNK: usize = 1 << (MIN_CHUNK / size_of::<Node>()).ilog2();
    const DOUBLING: usize = Nodes::PER_CHUNK.trailing_zeros() as usize;

    /// The chunk holding node `i`, where in it, and how many that chunk holds.
    fn place(i: u32) -> (usize, usize, usize) {
        let j = i as usize + 1;
        if j < Nodes::PER_CHUNK {
            let k = j.ilog2() as usize;
            return (k, j - (1 << k), 1 << k);
        }
        let past = j - Nodes::PER_CHUNK;
        (Nodes::DOUBLING + past / Nodes::PER_CHUNK, past % Nodes::PER_CHUNK, Nodes::PER_CHUNK)
    }

    fn get(&self, i: u32) -> &Node {
        let (k, at, _) = Nodes::place(i);
        &self.chunks[k][at]
    }

    fn get_mut(&mut self, i: u32) -> &mut Node {
        let (k, at, _) = Nodes::place(i);
        &mut self.chunks[k][at]
    }

    /// Places `n`; returns its index and the bytes this allocated.
    fn push(&mut self, n: Node) -> (u32, usize) {
        let i = self.len;
        let (k, _, room) = Nodes::place(i);
        let mut grew = 0;
        if k == self.chunks.len() {
            let cap = self.chunks.capacity();
            self.chunks.push(Vec::with_capacity(room));
            grew = room * size_of::<Node>() + (self.chunks.capacity() - cap) * size_of::<Vec<Node>>();
        }
        self.chunks[k].push(n);
        self.len += 1;
        (i, grew)
    }
}

/// A sorted buffer of entries: a skip list whose keys, values and links are in chunks it allocates, and whose
/// nodes are in chunks of their own, so the bytes it counts are the bytes it allocated.
pub struct Mem {
    nodes: Nodes,
    head: [u32; MAX_HEIGHT],
    tail: u32,
    rng: u64,
    chunks: Vec<Vec<u8>>,
    base: *mut u8,
    used: usize,
    cap: usize,
    bytes: usize,
    pub(super) covered: u64,
}

// SAFETY: `base`, each `Bytes` and each node's links point into chunks the `Mem` owns; they are written only
// through `&mut Mem`, and what `&Mem` reads through them is never written again.
unsafe impl Send for Mem {}
unsafe impl Sync for Mem {}

impl Default for Mem {
    fn default() -> Self {
        Mem {
            nodes: Nodes::default(),
            head: [NIL; MAX_HEIGHT],
            tail: NIL,
            // Heights depend on no key and on nothing outside the buffer, so what a buffer allocates is a function of
            // what it was given, the same in every run.
            rng: 0,
            chunks: Vec::new(),
            base: std::ptr::null_mut(),
            used: 0,
            cap: 0,
            bytes: 0,
            covered: 0,
        }
    }
}

/// The nodes of a key range, from either end.
#[derive(Clone)]
struct Range<'a> {
    mem: &'a Mem,
    front: u32,
    back: u32,
}

impl<'a> Iterator for Range<'a> {
    type Item = (&'a [u8], &'a Slot);

    fn next(&mut self) -> Option<Self::Item> {
        if self.front == NIL {
            return None;
        }
        let n = self.mem.nodes.get(self.front);
        if self.front == self.back {
            (self.front, self.back) = (NIL, NIL);
        } else {
            self.front = self.mem.link(self.front, 0);
        }
        Some((n.key.get(), &n.slot))
    }
}

impl DoubleEndedIterator for Range<'_> {
    fn next_back(&mut self) -> Option<Self::Item> {
        if self.back == NIL {
            return None;
        }
        let n = self.mem.nodes.get(self.back);
        if self.front == self.back {
            (self.front, self.back) = (NIL, NIL);
        } else {
            self.back = n.prev;
        }
        Some((n.key.get(), &n.slot))
    }
}

impl Mem {
    fn alloc(&mut self, b: &[u8]) -> Bytes {
        self.alloc_with(b.len(), |to| to.copy_from_slice(b))
    }

    /// Takes `len` bytes of a chunk, written by `fill`.
    fn alloc_with(&mut self, len: usize, fill: impl FnOnce(&mut [u8])) -> Bytes {
        if len == 0 {
            fill(&mut []);
            return Bytes {
                ptr: std::ptr::NonNull::dangling().as_ptr(),
                len: 0,
            };
        }
        if self.used + len > self.cap {
            let held = self.chunks.iter().map(Vec::len).sum::<usize>();
            let size = held.clamp(MIN_CHUNK, MAX_CHUNK).max(len);
            let mut chunk = vec![0u8; size];
            self.base = chunk.as_mut_ptr();
            let cap = self.chunks.capacity();
            self.chunks.push(chunk);
            (self.used, self.cap) = (0, size);
            self.bytes += size + (self.chunks.capacity() - cap) * size_of::<Vec<u8>>();
        }
        // SAFETY: `used + len <= cap` bytes of the chunk at `base`, written nowhere else.
        let ptr = unsafe { self.base.add(self.used) };
        fill(unsafe { std::slice::from_raw_parts_mut(ptr, len) });
        self.used += len;
        Bytes { ptr, len }
    }

    /// The node after `i` at `level`, which `i` has.
    fn link(&self, i: u32, level: usize) -> u32 {
        let n = self.nodes.get(i);
        debug_assert!(level < n.height as usize);
        // SAFETY: `links` holds `height` links in a chunk of this `Mem`.
        unsafe { n.links.add(level * 4).cast::<u32>().read_unaligned() }
    }

    fn set_link(&mut self, i: u32, level: usize, to: u32) {
        let n = self.nodes.get(i);
        debug_assert!(level < n.height as usize);
        // SAFETY: as in `link`, through `&mut self`, so nothing reads it meanwhile.
        unsafe { n.links.add(level * 4).cast::<u32>().write_unaligned(to) }
    }

    /// The node after `at` (the head when `NIL`) at `level`.
    fn next(&self, at: u32, level: usize) -> u32 {
        if at == NIL { self.head[level] } else { self.link(at, level) }
    }

    fn key_of(&self, i: u32) -> &[u8] {
        self.nodes.get(i).key.get()
    }

    /// The last node of each level with a key below `key` (`NIL` for the head).
    fn below(&self, key: &[u8]) -> [u32; MAX_HEIGHT] {
        let mut preds = [NIL; MAX_HEIGHT];
        let mut at = NIL;
        for level in (0..MAX_HEIGHT).rev() {
            loop {
                let n = self.next(at, level);
                if n == NIL || self.key_of(n) >= key {
                    break;
                }
                at = n;
            }
            preds[level] = at;
        }
        preds
    }

    /// The first node with a key at or above `key`.
    fn at_least(&self, key: &[u8]) -> u32 {
        let mut at = NIL;
        for level in (0..MAX_HEIGHT).rev() {
            loop {
                let n = self.next(at, level);
                if n == NIL || self.key_of(n) >= key {
                    break;
                }
                at = n;
            }
        }
        self.next(at, 0)
    }

    fn find(&self, key: &[u8]) -> Option<u32> {
        let n = self.at_least(key);
        (n != NIL && self.key_of(n) == key).then_some(n)
    }

    fn slot(&self, key: &[u8]) -> Option<&Slot> {
        self.find(key).map(|i| &self.nodes.get(i).slot)
    }

    fn height(&mut self) -> usize {
        self.rng = self.rng.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.rng;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^= z >> 31;
        (1 + z.trailing_zeros() as usize / 2).min(MAX_HEIGHT)
    }

    /// Links a new node for `key`, which the buffer doesn't hold.
    fn add(&mut self, key: Bytes, slot: Slot) {
        let preds = self.below(key.get());
        let height = self.height();
        let links = self.alloc_with(height * 4, |_| {}).ptr as *mut u8;
        let prev = preds[0];
        let heap = slot.heap();
        let (i, grew) = self.nodes.push(Node {
            key,
            slot,
            links,
            height: height as u8,
            prev,
        });
        self.bytes += grew + heap;
        for (level, &p) in preds.iter().enumerate().take(height) {
            let after = self.next(p, level);
            self.set_link(i, level, after);
            if p == NIL {
                self.head[level] = i;
            } else {
                self.set_link(p, level, i);
            }
        }
        match self.link(i, 0) {
            NIL => self.tail = i,
            after => self.nodes.get_mut(after).prev = i,
        }
    }

    fn range_of<'a>(&'a self, start: &[u8], end: &[u8]) -> Range<'a> {
        let front = self.at_least(start);
        let back = match self.below(end)[0] {
            NIL => NIL,
            b if front == NIL || self.key_of(front) > self.key_of(b) => NIL,
            b => b,
        };
        let front = if back == NIL { NIL } else { front };
        Range { mem: self, front, back }
    }

    fn all(&self) -> Range<'_> {
        let front = self.head[0];
        Range {
            mem: self,
            front,
            back: if front == NIL { NIL } else { self.tail },
        }
    }

    fn store(&mut self, v: Val) -> Stored {
        match v {
            Val::Put(b) => Stored::Put(self.alloc(&b)),
            Val::Ranked(r, b) => Stored::Ranked(r, self.alloc(&b)),
            Val::Del => Stored::Del,
            Val::Add(n) => Stored::Add(n),
            Val::Max(n) => Stored::Max(n),
            Val::Map(p) => Stored::Map(p),
            Val::MaxMap(p) => Stored::MaxMap(p),
            Val::AddMap(p) => Stored::AddMap(p),
            Val::Counts(p) => Stored::Put(self.alloc(&super::val::count_bytes(&p))),
        }
    }

    /// Runs `f` on the slot of node `i`, counting what it changes outside the chunks.
    fn change(&mut self, i: u32, f: impl FnOnce(&mut Slot)) {
        let slot = &mut self.nodes.get_mut(i).slot;
        let before = slot.heap();
        f(slot);
        let after = slot.heap();
        self.bytes = self.bytes + after - before;
    }

    pub(super) fn insert(&mut self, key: &[u8], val: Val, seq: u64, readers: &Readers) -> i64 {
        let before = self.bytes;
        let Some(i) = self.find(key) else {
            let k = self.alloc(key);
            let val = self.store(val);
            self.add(
                k,
                Slot {
                    seq,
                    val,
                    older: Vec::new(),
                },
            );
            return self.bytes as i64 - before as i64;
        };
        let slot = &self.nodes.get(i).slot;
        if readers.reads(slot.seq, seq) {
            let v = val.over(key, &slot.val.val());
            let stored = self.store(v);
            self.change(i, |slot| {
                let old = std::mem::replace(&mut slot.val, stored);
                slot.older.push((slot.seq, old));
                slot.seq = seq;
                slot.prune(readers);
            });
        } else {
            let mut folded = None;
            self.change(i, |slot| {
                slot.seq = seq;
                folded = slot.val.fold(key, val);
            });
            if let Some(v) = folded {
                let stored = self.store(v);
                self.change(i, |slot| slot.val = stored);
            }
            self.change(i, |slot| slot.prune(readers));
        }
        self.bytes as i64 - before as i64
    }

    /// Folds `val` into what `key` holds, for a buffer no snapshot reads.
    pub fn fold_in(&mut self, key: &[u8], val: Val) {
        self.insert(key, val, 1, &Readers(&[]));
    }

    pub fn is_empty(&self) -> bool {
        self.nodes.len == 0
    }

    /// What `key` holds as of `seq` (now when `None`), borrowed.
    pub fn get_ref(&self, key: &[u8], seq: Option<u64>) -> Option<Ref<'_>> {
        let slot = self.slot(key)?;
        match seq {
            Some(s) => slot.at(s).map(Stored::as_ref),
            None => Some(slot.val.as_ref()),
        }
    }

    pub fn cursor<'a>(&'a self, start: &[u8], end: &[u8], rev: bool, seq: Option<u64>) -> Cursor<'a> {
        let mut c = Cursor {
            range: self.range_of(start, end),
            rev,
            seq,
            head: None,
        };
        c.advance();
        c
    }

    /// Sets `key` to `value` in a buffer no snapshot reads, copying the bytes once into its chunks.
    pub fn put_slice(&mut self, key: &[u8], value: &[u8]) {
        self.put_with(key, value.len(), |to| to.copy_from_slice(value));
    }

    /// Sets `key` to `len` bytes `fill` writes where the buffer keeps them, in a buffer no snapshot reads.
    pub fn put_with(&mut self, key: &[u8], len: usize, fill: impl FnOnce(&mut [u8])) {
        let b = self.alloc_with(len, fill);
        match self.find(key) {
            Some(i) => self.change(i, |slot| {
                slot.val = Stored::Put(b);
                slot.seq = 1;
            }),
            None => {
                let k = self.alloc(key);
                self.add(
                    k,
                    Slot {
                        seq: 1,
                        val: Stored::Put(b),
                        older: Vec::new(),
                    },
                );
            }
        }
    }

    pub fn get_at(&self, key: &[u8], seq: u64) -> Option<Val> {
        self.slot(key).and_then(|s| s.at(seq)).map(Stored::val)
    }

    pub(super) fn page_at(
        &self,
        start: &[u8],
        end: &[u8],
        live: usize,
        seq: u64,
    ) -> Vec<(Vec<u8>, Val)> {
        let mut out = Vec::new();
        let mut n = 0;
        for (k, slot) in self.range_of(start, end) {
            if n == live {
                break;
            }
            let Some(v) = slot.at(seq) else { continue };
            let v = v.val();
            if v != Val::Del {
                n += 1;
            }
            out.push((k.to_vec(), v));
        }
        out
    }

    pub(super) fn page_rev(
        &self,
        start: &[u8],
        end: &[u8],
        live: usize,
        seq: Option<u64>,
    ) -> Vec<(Vec<u8>, Val)> {
        let mut out = Vec::new();
        let mut n = 0;
        for (k, slot) in self.range_of(start, end).rev() {
            if n == live {
                break;
            }
            let v = match seq {
                Some(seq) => match slot.at(seq) {
                    Some(v) => v.val(),
                    None => continue,
                },
                None => slot.val.val(),
            };
            if v != Val::Del {
                n += 1;
            }
            out.push((k.to_vec(), v));
        }
        out
    }

    pub fn get(&self, key: &[u8]) -> Option<Val> {
        self.slot(key).map(|s| s.val.val())
    }

    /// The bytes it allocated: its chunks, its nodes, and what values hold outside them.
    pub fn bytes(&self) -> usize {
        self.bytes
    }

    pub fn iter(&self) -> impl Iterator<Item = (&[u8], Val)> {
        self.all().map(|(k, v)| (k, v.val.val()))
    }

    pub fn range<'a>(&'a self, start: &[u8], end: &[u8]) -> impl Iterator<Item = (&'a [u8], Val)> {
        self.range_of(start, end).map(|(k, v)| (k, v.val.val()))
    }

    pub(super) fn count(&self, start: &[u8], end: &[u8], seq: Option<u64>) -> u64 {
        self.range_of(start, end)
            .filter(|(_, slot)| {
                let v = match seq {
                    Some(seq) => slot.at(seq),
                    None => Some(&slot.val),
                };
                v.is_some_and(|v| v.val() != Val::Del)
            })
            .count() as u64
    }

    pub(super) fn count_all(&self, start: &[u8], end: &[u8], seq: Option<u64>) -> usize {
        self.range_of(start, end)
            .filter(|(_, slot)| seq.is_none_or(|seq| slot.at(seq).is_some()))
            .count()
    }

    pub(super) fn page(&self, start: &[u8], end: &[u8], live: usize) -> Vec<(Vec<u8>, Val)> {
        let mut out = Vec::new();
        let mut n = 0;
        for (k, v) in self.range(start, end) {
            if n == live {
                break;
            }
            if v != Val::Del {
                n += 1;
            }
            out.push((k.to_vec(), v));
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keyspace::val::counter_bytes;

    #[test]
    fn entries_fold_as_they_arrive_and_outlive_many_chunks() {
        let mut m = Mem::default();
        for i in 0u32..300_000 {
            let k = (i % 100_000).to_be_bytes();
            m.insert(
                &k,
                Val::Put(vec![i as u8; (i % 40) as usize]),
                1,
                &Readers(&[]),
            );
        }
        m.insert(b"c", Val::Add(2), 1, &Readers(&[]));
        m.insert(b"c", Val::Add(3), 1, &Readers(&[]));
        assert_eq!(m.get(b"c"), Some(Val::Add(5)));
        m.insert(b"c", Val::Put(counter_bytes(10)), 1, &Readers(&[]));
        m.insert(b"c", Val::Add(1), 1, &Readers(&[]));
        assert_eq!(m.get(b"c"), Some(Val::Put(counter_bytes(11))));
        m.insert(b"c", Val::Del, 1, &Readers(&[]));
        assert_eq!(m.get(b"c"), Some(Val::Del));
        for i in 200_000u32..300_000 {
            let k = (i % 100_000).to_be_bytes();
            assert_eq!(m.get(&k), Some(Val::Put(vec![i as u8; (i % 40) as usize])));
        }
        assert!(m.chunks.len() > 5);
        let keys: Vec<Vec<u8>> = m.iter().map(|(k, _)| k.to_vec()).collect();
        assert_eq!(keys.len(), 100_001);
        assert!(keys.windows(2).all(|w| w[0] < w[1]));
        let back: Vec<Vec<u8>> = m.range_of(b"", b"\xff").rev().map(|(k, _)| k.to_vec()).collect();
        assert!(back.iter().rev().eq(keys.iter()));
    }

    #[test]
    fn a_snapshot_reads_the_values_at_its_sequence() {
        let mut m = Mem::default();
        m.insert(b"a", Val::Add(1), 1, &Readers(&[]));
        m.insert(b"m", Val::Map(vec![(1, 5)]), 1, &Readers(&[]));
        m.insert(b"a", Val::Add(10), 2, &Readers(&[1]));
        m.insert(b"m", Val::Map(vec![(2, 6)]), 2, &Readers(&[1]));
        m.insert(b"b", Val::Put(b"x".to_vec()), 2, &Readers(&[1]));
        m.insert(b"a", Val::Add(100), 3, &Readers(&[1]));
        assert_eq!(m.get_at(b"a", 1), Some(Val::Add(1)));
        assert_eq!(m.get_at(b"a", 3), Some(Val::Add(111)));
        assert_eq!(m.get_at(b"m", 1), Some(Val::Map(vec![(1, 5)])));
        assert_eq!(m.get(b"m"), Some(Val::Map(vec![(1, 5), (2, 6)])));
        assert_eq!(m.get_at(b"b", 1), None);
        assert_eq!(
            m.page_at(b"a", b"z", 10, 1)
                .into_iter()
                .map(|(k, _)| k)
                .collect::<Vec<_>>(),
            vec![b"a".to_vec(), b"m".to_vec()]
        );
        m.insert(b"a", Val::Add(1000), 4, &Readers(&[]));
        assert!(m.slot(b"a").unwrap().older.is_empty());
        assert_eq!(m.get(b"a"), Some(Val::Add(1111)));
    }

    #[test]
    fn ranges_hold_the_keys_between_their_ends_from_either_end() {
        let mut m = Mem::default();
        let keys: Vec<Vec<u8>> = (0u32..500).map(|i| (i * 7 % 500 * 2).to_be_bytes().to_vec()).collect();
        for k in &keys {
            m.fold_in(k, Val::Add(1));
        }
        let key = |n: u32| n.to_be_bytes().to_vec();
        for (from, to) in [(0, 1000), (1, 2), (2, 3), (3, 3), (5, 4), (997, 2000), (999, 1000), (1001, 2000)] {
            let want: Vec<Vec<u8>> = (from..to).filter(|n| n % 2 == 0 && *n < 1000).map(key).collect();
            let got: Vec<Vec<u8>> = m.range(&key(from), &key(to)).map(|(k, _)| k.to_vec()).collect();
            assert_eq!(got, want, "{from}..{to}");
            let mut back: Vec<Vec<u8>> = m.range_of(&key(from), &key(to)).rev().map(|(k, _)| k.to_vec()).collect();
            back.reverse();
            assert_eq!(back, want, "{from}..{to} from the end");
            let mut c = m.cursor(&key(from), &key(to), true, None);
            let mut rev = Vec::new();
            while let Some(k) = c.key() {
                rev.push(k.to_vec());
                c.advance();
            }
            rev.reverse();
            assert_eq!(rev, want, "{from}..{to} by a cursor from the end");
        }
    }

    #[test]
    fn the_bytes_counted_are_the_bytes_allocated_and_come_back_as_values_shrink() {
        let mut m = Mem::default();
        let mut grew = 0;
        for i in 0u32..1000 {
            grew += m.insert(&i.to_be_bytes(), Val::Map((0..i % 50).map(|s| (s, 1)).collect()), 1, &Readers(&[]));
        }
        assert_eq!(grew, m.bytes() as i64);
        let chunks: usize = m.chunks.iter().map(Vec::capacity).sum::<usize>()
            + m.chunks.capacity() * size_of::<Vec<u8>>();
        let nodes: usize = m.nodes.chunks.iter().map(|c| c.capacity() * size_of::<Node>()).sum::<usize>()
            + m.nodes.chunks.capacity() * size_of::<Vec<Node>>();
        let heap: usize = m.all().map(|(_, s)| s.heap()).sum();
        assert_eq!(m.bytes(), chunks + nodes + heap);
        let before = m.bytes();
        for i in 0u32..1000 {
            m.insert(&i.to_be_bytes(), Val::Del, 2, &Readers(&[]));
        }
        let heap_after: usize = m.all().map(|(_, s)| s.heap()).sum();
        assert_eq!(heap_after, 0);
        assert_eq!(m.bytes(), before - heap);
    }
}
