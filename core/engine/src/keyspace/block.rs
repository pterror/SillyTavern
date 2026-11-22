use super::cache::Shared;

use super::val::Val;
use crate::varint::{get_uvarint, put_uvarint};

pub const RESTART: usize = 16;
pub const KIND_DATA: u8 = 0;
pub const KIND_INDEX: u8 = 1;
pub const KIND_META: u8 = 2;
/// A block of no entries whose body is a run's prefix filter.
pub const KIND_FILTER: u8 = 3;
/// A block's restart count and kind, after its entries.
pub const TAIL: usize = 4 + 1;

#[derive(Default)]
pub struct BlockBuilder {
    buf: Vec<u8>,
    restarts: Vec<u32>,
    last: Vec<u8>,
    n: usize,
}

impl BlockBuilder {
    pub fn len(&self) -> usize {
        self.n
    }

    pub fn is_empty(&self) -> bool {
        self.n == 0
    }

    pub fn size(&self) -> usize {
        self.buf.len() + self.restarts.len() * 4 + TAIL
    }

    pub fn last_key(&self) -> &[u8] {
        &self.last
    }

    pub fn add(&mut self, key: &[u8], val: &Val) {
        debug_assert!(self.n == 0 || key > self.last.as_slice());
        let shared = if self.n.is_multiple_of(RESTART) {
            self.restarts.push(self.buf.len() as u32);
            0
        } else {
            key.iter()
                .zip(&self.last)
                .take_while(|(a, b)| a == b)
                .count()
        };
        put_uvarint(&mut self.buf, shared as u64);
        put_uvarint(&mut self.buf, (key.len() - shared) as u64);
        self.buf.extend_from_slice(&key[shared..]);
        val.encode(&mut self.buf);
        self.last.clear();
        self.last.extend_from_slice(key);
        self.n += 1;
    }

    pub fn finish(&mut self, kind: u8) -> Vec<u8> {
        let mut out = std::mem::take(&mut self.buf);
        for r in self.restarts.drain(..) {
            out.extend_from_slice(&r.to_le_bytes());
        }
        out.extend_from_slice(&(self.n.div_ceil(RESTART) as u32).to_le_bytes());
        out.push(kind);
        self.n = 0;
        out
    }
}

pub struct Block {
    bytes: Vec<u8>,
    entries_end: usize,
    restarts: usize,
    pub kind: u8,
}

impl Block {
    pub fn parse(bytes: Vec<u8>) -> Result<Block, String> {
        let len = bytes.len();
        if len < TAIL {
            return Err("block shorter than its tail".into());
        }
        let kind = bytes[len - 1];
        let restarts = u32::from_le_bytes(bytes[len - 5..len - 1].try_into().unwrap()) as usize;
        let entries_end = (len - TAIL)
            .checked_sub(restarts.checked_mul(4).ok_or("restart count overflows")?)
            .ok_or("restart count larger than the block")?;
        let block = Block {
            bytes,
            entries_end,
            restarts,
            kind,
        };
        for i in 0..restarts {
            if block.restart(i) >= entries_end {
                return Err("restart offset outside the entries".into());
            }
        }
        Ok(block)
    }

    pub fn size(&self) -> usize {
        self.bytes.len()
    }

    /// The bytes of heap it owns.
    pub fn heap(&self) -> usize {
        self.bytes.capacity()
    }

    /// What the block holds before its restarts: its entries, or a filter block's filter.
    pub fn body(&self) -> &[u8] {
        &self.bytes[..self.entries_end]
    }

    /// A block of no entries holding `body`.
    pub fn unit(mut body: Vec<u8>, kind: u8) -> Vec<u8> {
        body.extend_from_slice(&0u32.to_le_bytes());
        body.push(kind);
        body
    }

    fn restart(&self, i: usize) -> usize {
        let at = self.entries_end + i * 4;
        u32::from_le_bytes(self.bytes[at..at + 4].try_into().unwrap()) as usize
    }

    fn decode(&self, at: usize, key: &mut Vec<u8>) -> Result<(usize, usize), String> {
        let buf = &self.bytes[..self.entries_end];
        let mut p = at;
        let bad = || "entry doesn't decode".to_string();
        let shared = get_uvarint(buf, &mut p).map_err(|_| bad())? as usize;
        let unshared = get_uvarint(buf, &mut p).map_err(|_| bad())? as usize;
        if shared > key.len() {
            return Err(bad());
        }
        let suffix = buf
            .get(p..p.checked_add(unshared).ok_or_else(bad)?)
            .ok_or_else(bad)?;
        key.truncate(shared);
        key.extend_from_slice(suffix);
        p += unshared;
        let val_at = p;
        let tag = get_uvarint(buf, &mut p).map_err(|_| bad())?;
        let len = usize::try_from(tag >> 3).map_err(|_| bad())?;
        p = p
            .checked_add(len)
            .filter(|&e| e <= buf.len())
            .ok_or_else(bad)?;
        Ok((val_at, p))
    }

    pub fn seek_at_least(&self, target: &[u8], key: &mut Vec<u8>) -> Result<Option<usize>, String> {
        let (mut lo, mut hi) = (0, self.restarts);
        while hi - lo > 1 {
            let mid = (lo + hi) / 2;
            if self.restart_key(mid)? <= target {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let mut at = if self.restarts == 0 {
            self.entries_end
        } else {
            self.restart(lo)
        };
        key.clear();
        while at < self.entries_end {
            let (val_at, next) = self.decode(at, key)?;
            if key.as_slice() >= target {
                return Ok(Some(val_at));
            }
            at = next;
        }
        Ok(None)
    }

    pub fn value(&self, at: usize) -> Result<Val, String> {
        let mut p = at;
        Val::decode(&self.bytes[..self.entries_end], &mut p)
            .ok_or_else(|| "a value doesn't decode".to_string())
    }

    fn restart_key(&self, i: usize) -> Result<&[u8], String> {
        let buf = &self.bytes[..self.entries_end];
        let mut p = self.restart(i);
        let bad = || "entry doesn't decode".to_string();
        if get_uvarint(buf, &mut p).map_err(|_| bad())? != 0 {
            return Err(bad());
        }
        let unshared = get_uvarint(buf, &mut p).map_err(|_| bad())? as usize;
        buf.get(p..p.checked_add(unshared).ok_or_else(bad)?)
            .ok_or_else(bad)
    }

    pub fn put_bytes(&self, at: usize) -> Option<&[u8]> {
        let buf = &self.bytes[..self.entries_end];
        let mut p = at;
        let tag = get_uvarint(buf, &mut p).ok()?;
        if tag & 7 != 0 {
            return None;
        }
        let len = usize::try_from(tag >> 3).ok()?;
        buf.get(p..p.checked_add(len)?)
    }

    fn last_restart_below(&self, target: &[u8]) -> Result<Option<usize>, String> {
        let (mut lo, mut hi) = (0, self.restarts);
        while lo < hi {
            let mid = (lo + hi) / 2;
            if self.restart_key(mid)? < target {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        Ok(lo.checked_sub(1))
    }

    /// Decodes the entries of restart segment `i` into `seg`: their keys one after another, and where each ends
    /// with where its value starts; with `upto`, only as far as the first key at or above it.
    fn segment(&self, i: usize, seg: &mut Segment, upto: Option<&[u8]>) -> Result<(), String> {
        let end = if i + 1 < self.restarts {
            self.restart(i + 1)
        } else {
            self.entries_end
        };
        let mut at = self.restart(i);
        seg.keys.clear();
        seg.ends.clear();
        let first = self.restart_key(i)?.len();
        seg.keys.reserve((end - at) + RESTART * first);
        seg.ends.reserve(RESTART);
        let mut key = std::mem::take(&mut seg.scratch);
        key.clear();
        key.reserve(2 * first);
        while at < end {
            let (val_at, next) = self.decode(at, &mut key)?;
            seg.keys.extend_from_slice(&key);
            seg.ends.push((seg.keys.len(), val_at));
            if upto.is_some_and(|t| key.as_slice() >= t) {
                break;
            }
            at = next;
        }
        seg.scratch = key;
        Ok(())
    }
}

/// One restart segment of a block, decoded.
#[derive(Default)]
struct Segment {
    keys: Vec<u8>,
    ends: Vec<(usize, usize)>,
    scratch: Vec<u8>,
}

/// The segments of a thread's ended reverse cursors, for its next to decode into. It keeps no more than its reads
/// had cursors at once, so a spare and a live cursor together never outnumber them, and only segments a block of
/// their cursor's size could fill: `RESTART` keys no longer than the block, and a key being decoded.
#[derive(Default)]
struct Spare {
    segments: Vec<Segment>,
    live: usize,
    most: usize,
}

thread_local! {
    static SPARE: std::cell::RefCell<Spare> = std::cell::RefCell::new(Spare::default());
}

impl Segment {
    fn spare() -> Segment {
        SPARE
            .try_with(|s| {
                let mut s = s.borrow_mut();
                s.live += 1;
                s.most = s.most.max(s.live);
                s.segments.pop()
            })
            .ok()
            .flatten()
            .unwrap_or_default()
    }

    fn give_back(self, block_size: usize) {
        let fits = self.keys.capacity() <= RESTART * block_size && self.scratch.capacity() <= 2 * block_size;
        let _ = SPARE.try_with(|s| {
            let mut s = s.borrow_mut();
            s.live = s.live.saturating_sub(1);
            if fits && s.segments.len() + s.live < s.most {
                s.segments.push(self);
            }
        });
    }

    fn len(&self) -> usize {
        self.ends.len()
    }

    fn key(&self, i: usize) -> &[u8] {
        let from = if i == 0 { 0 } else { self.ends[i - 1].0 };
        &self.keys[from..self.ends[i].0]
    }

    /// How many of its keys are below `target`.
    fn below(&self, target: &[u8]) -> usize {
        let (mut lo, mut hi) = (0, self.len());
        while lo < hi {
            let mid = (lo + hi) / 2;
            if self.key(mid) < target {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        lo
    }
}

pub struct RevCursor {
    block: Shared<Block>,
    seg: usize,
    entries: Segment,
    at: usize,
    pub valid: bool,
}

impl Drop for RevCursor {
    fn drop(&mut self) {
        std::mem::take(&mut self.entries).give_back(self.block.size());
    }
}

impl RevCursor {
    fn at_segment(block: Shared<Block>, seg: Option<usize>, upto: Option<&[u8]>) -> Result<RevCursor, String> {
        let mut c = RevCursor {
            block,
            seg: 0,
            entries: Segment::spare(),
            at: 0,
            valid: false,
        };
        if let Some(seg) = seg {
            c.block.segment(seg, &mut c.entries, upto)?;
            c.seg = seg;
            c.valid = c.entries.len() > 0;
        }
        Ok(c)
    }

    pub fn last(block: Shared<Block>) -> Result<RevCursor, String> {
        let seg = block.restarts.checked_sub(1);
        let mut c = RevCursor::at_segment(block, seg, None)?;
        c.at = c.entries.len().saturating_sub(1);
        Ok(c)
    }

    pub fn before(block: Shared<Block>, target: &[u8]) -> Result<RevCursor, String> {
        let seg = block.last_restart_below(target)?;
        let mut c = RevCursor::at_segment(block, seg, Some(target))?;
        let n = c.entries.below(target);
        c.at = n.saturating_sub(1);
        c.valid &= n > 0;
        Ok(c)
    }

    pub fn covering(block: Shared<Block>, target: &[u8]) -> Result<RevCursor, String> {
        if block.restarts == 0 {
            return RevCursor::at_segment(block, None, None);
        }
        let seg = block.last_restart_below(target)?.unwrap_or(0);
        let mut c = RevCursor::at_segment(block, Some(seg), Some(target))?;
        let n = c.entries.below(target);
        if n < c.entries.len() {
            c.at = n;
        } else if seg + 1 < c.block.restarts {
            c.seg = seg + 1;
            c.block.segment(c.seg, &mut c.entries, Some(target))?;
            c.at = 0;
            c.valid = c.entries.len() > 0;
        } else {
            c.at = c.entries.len() - 1;
        }
        Ok(c)
    }

    pub fn key(&self) -> &[u8] {
        self.entries.key(self.at)
    }

    pub fn val(&self) -> Result<Val, String> {
        self.block.value(self.entries.ends[self.at].1)
    }

    pub fn put_bytes(&self) -> Option<&[u8]> {
        self.block.put_bytes(self.entries.ends[self.at].1)
    }

    pub fn prev(&mut self) -> Result<(), String> {
        if !self.valid {
            return Ok(());
        }
        if self.at > 0 {
            self.at -= 1;
        } else if self.seg > 0 {
            self.seg -= 1;
            self.block.segment(self.seg, &mut self.entries, None)?;
            self.at = self.entries.len().saturating_sub(1);
            self.valid = self.entries.len() > 0;
        } else {
            self.valid = false;
        }
        Ok(())
    }
}

#[derive(Clone)]
pub struct Cursor {
    block: Shared<Block>,
    next: usize,
    pub key: Vec<u8>,
    val_at: usize,
    pub valid: bool,
}

impl Cursor {
    pub fn first(block: Shared<Block>) -> Result<Cursor, String> {
        let mut c = Cursor {
            key: Vec::with_capacity(match block.restarts {
                0 => 0,
                _ => 2 * block.restart_key(0)?.len(),
            }),
            block,
            next: 0,
            val_at: 0,
            valid: false,
        };
        c.advance()?;
        Ok(c)
    }

    pub fn val(&self) -> Result<Val, String> {
        self.block.value(self.val_at)
    }

    pub fn put_bytes(&self) -> Option<&[u8]> {
        self.block.put_bytes(self.val_at)
    }

    pub fn seek(block: Shared<Block>, target: &[u8]) -> Result<Cursor, String> {
        let (mut lo, mut hi) = (0, block.restarts);
        while hi - lo > 1 {
            let mid = (lo + hi) / 2;
            if block.restart_key(mid)? <= target {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let (start, first) = if block.restarts == 0 {
            (block.entries_end, 0)
        } else {
            (block.restart(lo), block.restart_key(lo)?.len())
        };
        let mut c = Cursor {
            block,
            next: start,
            key: Vec::with_capacity(2 * first),
            val_at: 0,
            valid: false,
        };
        c.advance()?;
        while c.valid && c.key.as_slice() < target {
            c.advance()?;
        }
        Ok(c)
    }

    pub fn reseek(&mut self, target: &[u8]) -> Result<(), String> {
        *self = Cursor::seek(self.block.clone(), target)?;
        Ok(())
    }

    pub fn advance(&mut self) -> Result<(), String> {
        if self.next >= self.block.entries_end {
            self.valid = false;
            return Ok(());
        }
        let (val_at, next) = self.block.decode(self.next, &mut self.key)?;
        (self.val_at, self.next, self.valid) = (val_at, next, true);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(i: u32) -> Vec<u8> {
        format!("key{:06}", i * 2).into_bytes()
    }

    #[test]
    fn seek_finds_every_key_and_every_gap() {
        let mut b = BlockBuilder::default();
        for i in 0..100 {
            b.add(&key(i), &Val::Put(i.to_le_bytes().to_vec()));
        }
        let block = Shared::new(Block::parse(b.finish(KIND_DATA)).unwrap());
        assert_eq!(block.kind, KIND_DATA);
        for i in 0..100 {
            let c = Cursor::seek(block.clone(), &key(i)).unwrap();
            assert!(c.valid && c.key == key(i));
            assert_eq!(c.val().unwrap(), Val::Put(i.to_le_bytes().to_vec()));
            let mut gap = key(i);
            *gap.last_mut().unwrap() -= 1;
            let c = Cursor::seek(block.clone(), &gap).unwrap();
            assert!(c.valid && c.key == key(i));
        }
        assert!(!Cursor::seek(block.clone(), b"zz").unwrap().valid);
        let mut c = Cursor::first(block).unwrap();
        let mut n = 0;
        while c.valid {
            assert_eq!(c.key, key(n));
            n += 1;
            c.advance().unwrap();
        }
        assert_eq!(n, 100);
    }

    #[test]
    fn reverse_cursors_find_every_key_and_every_gap() {
        let mut b = BlockBuilder::default();
        for i in 0..100 {
            b.add(&key(i), &Val::Put(i.to_le_bytes().to_vec()));
        }
        let block = Shared::new(Block::parse(b.finish(KIND_DATA)).unwrap());
        for i in 0..100 {
            let c = RevCursor::before(block.clone(), &key(i)).unwrap();
            if i == 0 {
                assert!(!c.valid);
            } else {
                assert!(c.valid && c.key() == key(i - 1));
                assert_eq!(c.val().unwrap(), Val::Put((i - 1).to_le_bytes().to_vec()));
            }
            let c = RevCursor::covering(block.clone(), &key(i)).unwrap();
            assert!(c.valid && c.key() == key(i));
            let mut gap = key(i);
            *gap.last_mut().unwrap() -= 1;
            let c = RevCursor::covering(block.clone(), &gap).unwrap();
            assert!(c.valid && c.key() == key(i));
            let c = RevCursor::before(block.clone(), &gap).unwrap();
            assert_eq!(c.valid, i > 0);
        }
        assert!(RevCursor::covering(block.clone(), b"zz").unwrap().key() == key(99));
        assert!(RevCursor::before(block.clone(), b"zz").unwrap().key() == key(99));
        let mut c = RevCursor::last(block).unwrap();
        let mut n = 100;
        while c.valid {
            n -= 1;
            assert_eq!(c.key(), key(n));
            c.prev().unwrap();
        }
        assert_eq!(n, 0);
        let empty = Shared::new(Block::parse(BlockBuilder::default().finish(KIND_DATA)).unwrap());
        assert!(!RevCursor::last(empty.clone()).unwrap().valid);
        assert!(!RevCursor::before(empty.clone(), b"a").unwrap().valid);
        assert!(!RevCursor::covering(empty, b"a").unwrap().valid);
    }

    #[test]
    fn an_empty_block_has_no_entries() {
        let empty = Block::parse(BlockBuilder::default().finish(KIND_INDEX)).unwrap();
        assert!(!Cursor::first(Shared::new(empty)).unwrap().valid);
    }
}
