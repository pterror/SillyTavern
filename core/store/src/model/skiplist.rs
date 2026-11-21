//! A counted skip list: a sequence with insert after any element, remove, rank and select in expected O(log n),
//! and no keys between elements, so nothing is ever renumbered.
//!
//! An element's height is fixed from its id alone (`1 + tz(splitmix64(id)) / 2`, at most `LEVELS`), so nothing is
//! rebalanced and the same inserts give the same shape. Each level links to the previous and next element and
//! keeps the span to the next (how many places ahead it is).

const LEVELS: usize = 32;
const HEAD: usize = usize::MAX;

pub type Handle = usize;

#[derive(Clone)]
struct Elem<T> {
    item: T,
    next: Vec<usize>,
    prev: Vec<usize>,
    span: Vec<usize>,
}

#[derive(Clone)]
pub struct SkipList<T> {
    elems: Vec<Option<Elem<T>>>,
    free: Vec<usize>,
    head_next: [usize; LEVELS],
    head_span: [usize; LEVELS],
    len: usize,
}

fn splitmix64(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9e37_79b9_7f4a_7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

fn height(id: u64) -> usize {
    (1 + splitmix64(id).trailing_zeros() as usize / 2).min(LEVELS)
}

impl<T: Clone> SkipList<T> {
    pub fn new() -> Self {
        SkipList {
            elems: Vec::new(),
            free: Vec::new(),
            head_next: [HEAD; LEVELS],
            head_span: [0; LEVELS],
            len: 0,
        }
    }

    pub fn len(&self) -> usize {
        self.len
    }

    pub fn get(&self, h: Handle) -> &T {
        &self.elems[h].as_ref().unwrap().item
    }

    fn e(&self, h: usize) -> &Elem<T> {
        self.elems[h].as_ref().unwrap()
    }

    fn next(&self, at: usize, l: usize) -> usize {
        if at == HEAD {
            self.head_next[l]
        } else {
            self.e(at).next[l]
        }
    }

    fn span(&self, at: usize, l: usize) -> usize {
        if at == HEAD {
            self.head_span[l]
        } else {
            self.e(at).span[l]
        }
    }

    fn set_next(&mut self, at: usize, l: usize, to: usize) {
        if at == HEAD {
            self.head_next[l] = to
        } else {
            self.elems[at].as_mut().unwrap().next[l] = to
        }
    }

    fn set_span(&mut self, at: usize, l: usize, s: usize) {
        if at == HEAD {
            self.head_span[l] = s
        } else {
            self.elems[at].as_mut().unwrap().span[l] = s
        }
    }

    fn set_prev(&mut self, at: usize, l: usize, to: usize) {
        if at != HEAD {
            self.elems[at].as_mut().unwrap().prev[l] = to
        }
    }

    /// The element's place, from 0.
    pub fn rank(&self, h: Handle) -> usize {
        let mut r = 0;
        let mut cur = h;
        loop {
            let l = self.e(cur).next.len() - 1;
            let p = self.e(cur).prev[l];
            r += self.span(p, l);
            if p == HEAD {
                return r - 1;
            }
            cur = p;
        }
    }

    /// The element at place `k`.
    pub fn select(&self, k: usize) -> Option<Handle> {
        if k >= self.len {
            return None;
        }
        let target = k + 1;
        let mut at = HEAD;
        let mut pos = 0;
        for l in (0..LEVELS).rev() {
            while self.next(at, l) != HEAD && pos + self.span(at, l) <= target {
                pos += self.span(at, l);
                at = self.next(at, l);
            }
        }
        Some(at)
    }

    pub fn after(&self, h: Handle) -> Option<Handle> {
        let n = self.e(h).next[0];
        (n != HEAD).then_some(n)
    }

    pub fn first(&self) -> Option<Handle> {
        (self.head_next[0] != HEAD).then_some(self.head_next[0])
    }

    /// For place `pos` (the head is 0, the first element 1): at each level, the last element at or before it and
    /// its place.
    fn path_to(&self, pos: usize) -> ([usize; LEVELS], [usize; LEVELS]) {
        let mut update = [HEAD; LEVELS];
        let mut at_pos = [0; LEVELS];
        let mut at = HEAD;
        let mut p = 0;
        for l in (0..LEVELS).rev() {
            while self.next(at, l) != HEAD && p + self.span(at, l) <= pos {
                p += self.span(at, l);
                at = self.next(at, l);
            }
            update[l] = at;
            at_pos[l] = p;
        }
        (update, at_pos)
    }

    /// Inserts `item` directly after `after` (first when `None`); `id` fixes its height.
    #[allow(clippy::needless_range_loop)]
    pub fn insert_after(&mut self, after: Option<Handle>, id: u64, item: T) -> Handle {
        let pos = after.map_or(0, |a| self.rank(a) + 1);
        let (update, at_pos) = self.path_to(pos);
        let h = height(id);
        let me = Elem {
            item,
            next: vec![HEAD; h],
            prev: vec![HEAD; h],
            span: vec![0; h],
        };
        let slot = match self.free.pop() {
            Some(s) => {
                self.elems[s] = Some(me);
                s
            }
            None => {
                self.elems.push(Some(me));
                self.elems.len() - 1
            }
        };
        let new_pos = pos + 1;
        for l in 0..LEVELS {
            let u = update[l];
            if l < h {
                let nx = self.next(u, l);
                let old_span = self.span(u, l);
                self.set_next(slot, l, nx);
                self.set_prev(nx, l, slot);
                self.set_next(u, l, slot);
                self.set_prev(slot, l, u);
                let before = new_pos - at_pos[l];
                if nx == HEAD {
                    self.set_span(slot, l, 0);
                } else {
                    self.set_span(slot, l, old_span + 1 - before);
                }
                self.set_span(u, l, before);
            } else if self.next(u, l) != HEAD {
                let s = self.span(u, l);
                self.set_span(u, l, s + 1);
            }
        }
        self.len += 1;
        slot
    }

    pub fn push_back(&mut self, id: u64, item: T) -> Handle {
        let last = self.len.checked_sub(1).and_then(|k| self.select(k));
        self.insert_after(last, id, item)
    }

    #[allow(clippy::needless_range_loop)]
    pub fn remove(&mut self, h: Handle) {
        let pos = self.rank(h) + 1;
        let (update, _) = self.path_to(pos - 1);
        let height = self.e(h).next.len();
        for l in 0..LEVELS {
            let u = update[l];
            if l < height {
                let nx = self.e(h).next[l];
                let s = self.e(h).span[l];
                let us = self.span(u, l);
                self.set_next(u, l, nx);
                self.set_prev(nx, l, u);
                self.set_span(u, l, if nx == HEAD { 0 } else { us + s - 1 });
            } else if self.next(u, l) != HEAD {
                let s = self.span(u, l);
                self.set_span(u, l, s - 1);
            }
        }
        self.elems[h] = None;
        self.free.push(h);
        self.len -= 1;
    }

    pub fn iter(&self) -> impl Iterator<Item = Handle> + '_ {
        std::iter::successors(self.first(), |&h| self.after(h))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inserts_removes_ranks_and_selects_agree_with_a_vector() {
        let mut rng = 0x1234_5678_u64;
        let mut next = || {
            rng = splitmix64(rng);
            rng
        };
        let mut s = SkipList::new();
        let mut v: Vec<(u64, Handle)> = Vec::new();
        for id in 0..3000u64 {
            let r = next() % 10;
            if r < 6 || v.is_empty() {
                let at = (next() % (v.len() as u64 + 1)) as usize;
                let after = if at == 0 { None } else { Some(v[at - 1].1) };
                let h = s.insert_after(after, id, id);
                v.insert(at, (id, h));
            } else {
                let at = (next() % v.len() as u64) as usize;
                s.remove(v[at].1);
                v.remove(at);
            }
            assert_eq!(s.len(), v.len());
            if id % 97 == 0 {
                let got: Vec<u64> = s.iter().map(|h| *s.get(h)).collect();
                assert_eq!(got, v.iter().map(|x| x.0).collect::<Vec<_>>());
            }
            if !v.is_empty() {
                let k = (next() % v.len() as u64) as usize;
                assert_eq!(s.rank(v[k].1), k);
                assert_eq!(s.select(k), Some(v[k].1));
            }
        }
    }
}
