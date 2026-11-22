//! Ordered lists: a counted skip list per list, kept in the keyspace. Each link is kept as it is now (`LNEXT`,
//! `LPNOW`, `LLNOW`), read by one point read, and from every position it was set at (`LLINK`, `LPREV`, `LLEN`), so a
//! list reads as it was placed at any position, by the same O(log n) walks.
//!
//! An element's height is fixed from its row alone (as the model's); each level links to the next element with
//! the span to it and the base elements in that span (those placed at the list's first node, its "base"), and back
//! to the previous one, each with the other element's height. A row is an entity's place at the node that placed
//! it; a read at a node shows, for each entity, its rows there as [`Tx::visible`] picks them. A read under the base
//! counts base elements, and checks only the entities marked (`LBRANCH`, by node) at a node above the read's: an
//! entity with a row or a change away from the base there, or whose history was rewritten. The rest read as
//! placed, base rows shown and other rows not, so a page costs a walk to its start and its entries, whatever the
//! list holds away from the base.

use std::collections::{HashMap, HashSet};

use super::cells::View;
use super::codec::{Enc, R, Sink, W, corrupt, prefix_end, u64_of, value_bytes};
use super::disk::{Keys, Staging};
use super::keys;
use super::tx::Tx;
use crate::interface::*;
use crate::rules;

/// The most levels an element has. A level is kept with probability 1/4 of the one below (two trailing zero bits of
/// an element's hash each), so 32 levels keep walks logarithmic for lists of up to 4^32 elements, more than ids
/// can name.
const LEVELS: usize = 32;
/// The element no element is: the link of the last.
const END: u64 = 0;

#[derive(Clone, Debug)]
pub struct ListMeta {
    pub comp: Name,
    pub key: Value,
    pub base: NodeId,
    pub head: u64,
    /// The greatest height an element has had: levels above it are empty at every position.
    pub top: usize,
}

#[derive(Clone, Debug)]
pub struct Item {
    pub list: u64,
    /// `EntityId(0)` once a purge took the entity away.
    pub entity: EntityId,
    pub node: NodeId,
    pub after: Option<EntityId>,
    pub height: usize,
    pub ins: u64,
    pub rem: Option<u64>,
    /// Whether it was placed at the list's base; base counts count it by this for as long as it is in the list.
    pub base: bool,
}

/// A link from an element at one level: the next element and its height, the places to it, and the base
/// elements among them (it included).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Link {
    next: u64,
    height: usize,
    span: u64,
    bspan: u64,
}

impl Link {
    fn encode(&self) -> Vec<u8> {
        let mut w = W::new();
        w.var(self.next).byte(self.height as u8).var(self.span).var(self.bspan);
        w.done()
    }

    fn decode(b: &[u8]) -> Result<Link> {
        let mut r = R::new(b);
        Ok(Link {
            next: r.var()?,
            height: r.byte()? as usize,
            span: r.var()?,
            bspan: r.var()?,
        })
    }
}

fn encode_prev(prev: u64, height: usize) -> Vec<u8> {
    let mut w = W::new();
    w.var(prev).byte(height as u8);
    w.done()
}

fn decode_prev(b: &[u8]) -> Result<(u64, usize)> {
    let mut r = R::new(b);
    Ok((r.var()?, r.byte()? as usize))
}

fn encode_len(all: u64, base: u64) -> Vec<u8> {
    let mut w = W::new();
    w.var(all).var(base);
    w.done()
}

fn decode_len(b: &[u8]) -> Result<(u64, u64)> {
    let mut r = R::new(b);
    Ok((r.var()?, r.var()?))
}

impl Item {
    fn live_at(&self, at: u64) -> bool {
        self.ins <= at && self.rem.is_none_or(|r| r > at)
    }

    fn write<S: Sink>(&self, w: &mut W<S>) {
        w.var(self.list)
            .var(self.entity.0)
            .var(self.node.0)
            .opt(self.after.map(|a| a.0))
            .var(self.height as u64 * 2 + self.base as u64)
            .var(self.ins)
            .opt(self.rem);
    }

    fn decode(b: &[u8]) -> Result<Item> {
        let mut r = R::new(b);
        let (list, entity, node, after) = (r.var()?, EntityId(r.var()?), NodeId(r.var()?), r.opt()?.map(EntityId));
        let hb = r.var()?;
        Ok(Item {
            list,
            entity,
            node,
            after,
            height: (hb / 2) as usize,
            base: hb % 2 == 1,
            ins: r.var()?,
            rem: r.opt()?,
        })
    }
}

impl ListMeta {
    fn write<S: Sink>(&self, w: &mut W<S>) {
        w.name(&self.comp)
            .value(&self.key)
            .var(self.base.0)
            .var(self.head)
            .var(self.top as u64);
    }

    fn decode(b: &[u8]) -> Result<ListMeta> {
        let mut r = R::new(b);
        Ok(ListMeta {
            comp: r.name()?,
            key: r.value()?,
            base: NodeId(r.var()?),
            head: r.var()?,
            top: r.var()? as usize,
        })
    }
}

fn splitmix64(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9e37_79b9_7f4a_7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

fn height(e: EntityId, x: NodeId) -> usize {
    let id = e.0.wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ x.0;
    (1 + splitmix64(id).trailing_zeros() as usize / 2).min(LEVELS)
}

/// A component's list index: the paths of a value's list and of the entity it goes after, and the position of the
/// declaration that made it so (a list index made again starts its lists anew).
#[derive(Clone, Debug, PartialEq)]
pub struct ListConf {
    pub list: Path,
    pub after: Path,
    pub since: u64,
}

/// A row of an entity in a cell: its list, the entity it goes after, and its element.
type CellRow = (u64, Option<EntityId>, u64);

/// An entity's rows in a cell, as their entry keeps them.
struct Rows<'a>(&'a [CellRow]);

impl Enc for Rows<'_> {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        w.var(self.0.len() as u64);
        for (l, a, h) in self.0 {
            w.var(*l).opt(a.map(|a| a.0)).var(*h);
        }
    }
}

impl Enc for Item {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        self.write(w);
    }
}

impl Enc for ListMeta {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        self.write(w);
    }
}

fn decode_rows(b: &[u8]) -> Result<Vec<CellRow>> {
    let mut r = R::new(b);
    let n = r.var()?;
    (0..n)
        .map(|_| Ok((r.var()?, r.opt()?.map(EntityId), r.var()?)))
        .collect()
}

/// An element a read under the base places otherwise than its base count does: a base element it hides, or
/// another it shows; with its place in the whole list (from 1) and the base elements before it.
#[derive(Clone, Copy, Debug)]
pub struct Special {
    place: u64,
    base_before: u64,
    elem: u64,
    shown: bool,
}

/// A list as read at one node.
pub enum ListRead {
    /// Every visible element, in order.
    Rows(Vec<(EntityId, u64)>),
    /// The base elements but those of `specials` hidden, and the other elements of `specials` shown, as of `at`.
    Skip {
        list: u64,
        meta: ListMeta,
        at: u64,
        /// In list order.
        specials: Vec<Special>,
        /// The visible elements of the entities the read checks, and of the rest their base elements.
        checked: HashMap<EntityId, Vec<u64>>,
    },
}

impl<K: Keys> Tx<'_, K> {
    pub fn list_conf(&self, c: &str) -> Result<Option<ListConf>> {
        let decls = self.decls(c)?;
        let find = |d: &Decl| {
            d.schema.as_ref().and_then(|s| {
                s.indexes.iter().find_map(|i| match i {
                    Index::List { list, after } => Some((list.clone(), after.clone())),
                    _ => None,
                })
            })
        };
        let Some((last_pos, last)) = decls.last() else {
            return Ok(None);
        };
        let Some(now) = find(last) else { return Ok(None) };
        let mut since = *last_pos;
        for (p, d) in decls.iter().rev().skip(1) {
            if find(d).as_ref() != Some(&now) {
                break;
            }
            since = *p;
        }
        Ok(Some(ListConf {
            list: now.0,
            after: now.1,
            since,
        }))
    }

    fn list_id(&self, c: &str, conf: &ListConf, key: &Value) -> Result<Option<u64>> {
        self.get_with(&keys::lid(c, conf.since, &value_bytes(key)), |b| b.map(u64_of).transpose())?
    }

    fn list_meta(&self, list: u64) -> Result<ListMeta> {
        self.get_with(&keys::lmeta(list), |b| b.map(ListMeta::decode).transpose())??
            .ok_or_else(|| corrupt("a list's meta"))
    }

    pub fn item_node(&self, elem: u64) -> Result<NodeId> {
        Ok(self.item(elem)?.node)
    }

    fn item(&self, elem: u64) -> Result<Item> {
        self.get_with(&keys::litem(elem), |b| b.map(Item::decode).transpose())??
            .ok_or_else(|| corrupt("a list element"))
    }

    fn new_list(&mut self, c: &str, conf: &ListConf, key: &Value, base: NodeId) -> u64
    where
        K: Staging,
    {
        let id = self.meta.lists;
        self.meta.lists += 1;
        let head = self.meta.elems;
        self.meta.elems += 1;
        self.put(keys::lid(c, conf.since, &value_bytes(key)), &id.to_be_bytes());
        let meta = ListMeta {
            comp: c.into(),
            key: key.clone(),
            base,
            head,
            top: 0,
        };
        self.put_enc(keys::lmeta(id), &meta);
        id
    }

    /// What `now` held as of `at`: the first of what writes replaced under `history` after `at` (none where it
    /// didn't exist yet), or what it holds now.
    fn versioned<T>(
        &self,
        now: &[u8],
        history: Vec<u8>,
        at: u64,
        decode: impl Fn(&[u8]) -> Result<T>,
    ) -> Result<Option<T>> {
        if !self.now(at) {
            let mut start = history.clone();
            start.extend_from_slice(&(at + 1).to_be_bytes());
            let mut was: Option<Vec<u8>> = None;
            self.visit(&start, &prefix_end(&history), false, |_, v| {
                was = Some(v.to_vec());
                false
            })?;
            if let Some(v) = was {
                return if v.is_empty() { Ok(None) } else { decode(&v).map(Some) };
            }
        }
        self.get_with(now, |b| b.map(&decode).transpose())?
    }

    /// Whether `at` reads the list as it is now.
    fn now(&self, at: u64) -> bool {
        at >= self.last
    }

    /// Sets `now` to `new`, keeping what it held (`old`) under `history` as what it held until this position, the
    /// first time this position replaces it; where it held nothing, `absent` keeps that it didn't exist yet.
    fn replace(&mut self, now: Vec<u8>, history: Vec<u8>, new: &[u8], old: Option<Vec<u8>>, absent: bool)
    where
        K: Staging,
    {
        if self.first_set_now(&now) {
            match old {
                Some(o) => self.put(history, &o),
                None if absent => self.put(history, &[]),
                None => {}
            }
        }
        self.put(now, new);
    }

    fn link(&self, elem: u64, l: usize, at: u64) -> Result<Link> {
        Ok(self
            .versioned(&keys::lnext(elem, l), keys::llinks(elem, l), at, Link::decode)?
            .unwrap_or_default())
    }

    /// The link now where one was set.
    fn link_now(&self, elem: u64, l: usize) -> Result<Option<Link>> {
        self.get_with(&keys::lnext(elem, l), |b| b.map(Link::decode).transpose())?
    }

    /// Sets the element's link at `l`, which was `old` (`None` for a new element's, or the head's never set).
    fn set_link(&mut self, m: &ListMeta, elem: u64, l: usize, link: Link, old: Option<Link>)
    where
        K: Staging,
    {
        let until = keys::llink(elem, l, self.last);
        self.replace(keys::lnext(elem, l), until, &link.encode(), old.map(|o| o.encode()), elem == m.head);
    }

    fn prev(&self, elem: u64, l: usize, at: u64) -> Result<(u64, usize)> {
        Ok(self
            .versioned(&keys::lpnow(elem, l), keys::lprevs(elem, l), at, decode_prev)?
            .unwrap_or((END, 0)))
    }

    /// Sets what comes before the element at `l`, which was `old` (`None` for a new element).
    fn set_prev(&mut self, elem: u64, l: usize, to: (u64, usize), old: Option<(u64, usize)>)
    where
        K: Staging,
    {
        if elem != END {
            let until = keys::lprev(elem, l, self.last);
            let was = old.map(|o| encode_prev(o.0, o.1));
            self.replace(keys::lpnow(elem, l), until, &encode_prev(to.0, to.1), was, false);
        }
    }

    /// How many elements the list holds as of `at`, and how many of them are base elements.
    fn lens(&self, list: u64, at: u64) -> Result<(u64, u64)> {
        Ok(self
            .versioned(&keys::llnow(list), keys::llens(list), at, decode_len)?
            .unwrap_or((0, 0)))
    }

    /// Adds to the list's lengths now.
    fn add_lens(&mut self, list: u64, all: i64, base: i64) -> Result<()>
    where
        K: Staging,
    {
        let old = self.get_with(&keys::llnow(list), |b| b.map(decode_len).transpose())??;
        let (n, b) = old.unwrap_or((0, 0));
        let new = encode_len(n.wrapping_add_signed(all), b.wrapping_add_signed(base));
        let until = keys::llen(list, self.last);
        self.replace(keys::llnow(list), until, &new, old.map(|o| encode_len(o.0, o.1)), true);
        Ok(())
    }

    /// The element's place (the head is 0, the first element 1), and the base elements up to it, it included.
    fn place(&self, m: &ListMeta, h: u64, height: usize, at: u64) -> Result<(u64, u64)> {
        let (mut place, mut base) = (0, 0);
        let (mut cur, mut ch) = (h, height);
        while cur != m.head {
            let l = ch - 1;
            let (p, ph) = self.prev(cur, l, at)?;
            if p == END {
                return Err(corrupt("a list element has no element before it"));
            }
            let link = self.link(p, l, at)?;
            place += link.span;
            base += link.bspan;
            (cur, ch) = (p, ph);
        }
        Ok((place, base))
    }

    /// The element at place `k` from 0, counting every element, or base elements only.
    fn select(&self, list: u64, m: &ListMeta, k: u64, base: bool, at: u64) -> Result<Option<(u64, u64)>> {
        let (all, bases) = self.lens(list, at)?;
        if k >= if base { bases } else { all } {
            return Ok(None);
        }
        let target = k + 1;
        let (mut cur, mut pos, mut place) = (m.head, 0, 0);
        for l in (0..m.top).rev() {
            loop {
                let link = self.link(cur, l, at)?;
                let step = if base { link.bspan } else { link.span };
                if link.next == END || pos + step >= target {
                    break;
                }
                pos += step;
                place += link.span;
                cur = link.next;
            }
        }
        let link = self.link(cur, 0, at)?;
        Ok(Some((link.next, place + link.span)))
    }

    pub fn after(&self, h: u64, at: u64) -> Result<Option<u64>> {
        let n = self.link(h, 0, at)?.next;
        Ok((n != END).then_some(n))
    }

    /// The first base element after the element `h` at place `place`, with its place.
    fn next_base(&self, h: u64, place: u64, at: u64) -> Result<Option<(u64, u64)>> {
        let (mut cur, mut place, mut l) = (h, place, 0);
        loop {
            let link = self.link(cur, l, at)?;
            if link.next == END || link.bspan > 0 {
                if l == 0 {
                    return Ok((link.next != END).then_some((link.next, place + link.span)));
                }
                l -= 1;
                continue;
            }
            place += link.span;
            cur = link.next;
            l = (l + 1).min(link.height - 1);
        }
    }

    /// For an element going directly after `after` (the head when `None`): at each level below `levels`, the
    /// last element at or before it there, with its height, its place and the base elements up to it.
    fn path_after(&self, m: &ListMeta, after: Option<u64>, levels: usize) -> Result<Vec<(u64, usize, u64, u64)>> {
        let (start, sh) = match after {
            None => (m.head, LEVELS),
            Some(a) => (a, self.item(a)?.height),
        };
        let mut path = Vec::with_capacity(levels);
        let (mut cur, mut ch, mut back, mut bback) = (start, sh, 0, 0);
        let mut l = 0;
        loop {
            while cur != m.head && ch <= l {
                let (p, ph) = self.prev(cur, l - 1, u64::MAX)?;
                if p == END {
                    return Err(corrupt("a list element has no element before it"));
                }
                let link = self.link(p, l - 1, u64::MAX)?;
                back += link.span;
                bback += link.bspan;
                (cur, ch) = (p, ph);
            }
            if l < levels {
                path.push((cur, ch, back, bback));
            }
            if cur == m.head && l + 1 >= levels {
                break;
            }
            l += 1;
        }
        Ok(path
            .into_iter()
            .map(|(u, uh, b, bb)| (u, uh, back - b, bback - bb))
            .collect())
    }

    /// Puts `item` directly after `after` (first when `None`), now.
    fn insert_after(&mut self, list: u64, m: &mut ListMeta, after: Option<u64>, item: Item) -> Result<u64>
    where
        K: Staging,
    {
        let h = item.height;
        let is_base = item.base as u64;
        let levels = m.top.max(h);
        let path = self.path_after(m, after, levels)?;
        let (place, base) = (path[0].2 + 1, path[0].3 + is_base);
        let slot = self.meta.elems;
        self.meta.elems += 1;
        self.put_enc(keys::litem(slot), &item);
        for (l, &(u, uh, up, ub)) in path.iter().enumerate() {
            let was = self.link_now(u, l)?;
            let old = was.unwrap_or_default();
            if l < h {
                let mine = if old.next == END {
                    Link::default()
                } else {
                    Link {
                        next: old.next,
                        height: old.height,
                        span: up + old.span + 1 - place,
                        bspan: ub + old.bspan + is_base - base,
                    }
                };
                self.set_link(m, slot, l, mine, None);
                self.set_prev(old.next, l, (slot, h), Some((u, uh)));
                let to_new = Link {
                    next: slot,
                    height: h,
                    span: place - up,
                    bspan: base - ub,
                };
                self.set_link(m, u, l, to_new, was);
                self.set_prev(slot, l, (u, uh), None);
            } else if old.next != END {
                let wider = Link {
                    span: old.span + 1,
                    bspan: old.bspan + is_base,
                    ..old
                };
                self.set_link(m, u, l, wider, was);
            }
        }
        self.add_lens(list, 1, is_base as i64)?;
        if h > m.top {
            m.top = h;
            self.put_enc(keys::lmeta(list), m);
        }
        Ok(slot)
    }

    fn push_back(&mut self, list: u64, m: &mut ListMeta, item: Item) -> Result<u64>
    where
        K: Staging,
    {
        let n = self.lens(list, u64::MAX)?.0;
        let last = match n.checked_sub(1) {
            Some(k) => self.select(list, m, k, false, u64::MAX)?.map(|s| s.0),
            None => None,
        };
        self.insert_after(list, m, last, item)
    }

    fn remove_elem(&mut self, list: u64, m: &ListMeta, h: u64) -> Result<()>
    where
        K: Staging,
    {
        let mut item = self.item(h)?;
        let is_base = item.base as u64;
        let mut cur = (h, item.height);
        for l in 0..m.top {
            while cur.0 != m.head && cur.1 <= l {
                cur = self.prev(cur.0, l - 1, u64::MAX)?;
            }
            if l < item.height {
                let (u, uh) = self.prev(h, l, u64::MAX)?;
                let was = self.link_now(u, l)?;
                let ul = was.unwrap_or_default();
                let hl = self.link(h, l, u64::MAX)?;
                let joined = if hl.next == END {
                    Link::default()
                } else {
                    Link {
                        next: hl.next,
                        height: hl.height,
                        span: ul.span + hl.span - 1,
                        bspan: ul.bspan + hl.bspan - is_base,
                    }
                };
                self.set_link(m, u, l, joined, was);
                self.set_prev(hl.next, l, (u, uh), Some((h, item.height)));
                cur = (u, uh);
            } else {
                let was = self.link_now(cur.0, l)?;
                let ul = was.unwrap_or_default();
                if ul.next != END {
                    let narrower = Link {
                        span: ul.span - 1,
                        bspan: ul.bspan - is_base,
                        ..ul
                    };
                    self.set_link(m, cur.0, l, narrower, was);
                }
            }
        }
        self.add_lens(list, -1, -(is_base as i64))?;
        item.rem = Some(self.last);
        self.put_enc(keys::litem(h), &item);
        Ok(())
    }

    /// Where the entity is placed in the lists of `c` at `n`: each distinct (list, after) its sides give.
    pub fn places(
        &self,
        conf: &ListConf,
        e: EntityId,
        c: &str,
        n: NodeId,
        v: View,
    ) -> Result<Vec<(Value, Option<EntityId>)>> {
        let mut out: Vec<(Value, Option<EntityId>)> = Vec::new();
        for s in self.value(n, e, c, v)?.variants() {
            if let Some((k, a)) = rules::place(&conf.list, &conf.after, &s) {
                let same = out.iter().any(|(ok, oa)| rules::key_cmp(ok, &k).is_eq() && *oa == a);
                if !same {
                    out.push((k, a));
                }
            }
        }
        Ok(out)
    }

    /// The elements of the entity in `list` live as of `at`.
    fn elems_of(&self, list: u64, e: EntityId, at: u64) -> Result<Vec<(u64, Item)>> {
        let mut elems = Vec::new();
        let prefix = keys::lents(list, e);
        self.visit(&prefix, &prefix_end(&prefix), false, |k, _| {
            elems.push(u64_of(&k[k.len() - 8..]));
            true
        })?;
        let mut out = Vec::new();
        for elem in elems {
            let elem = elem?;
            let item = self.item(elem)?;
            if item.live_at(at) {
                out.push((elem, item));
            }
        }
        Ok(out)
    }

    /// The rows of the entity in the lists of `c` it is in at `n` as of `v`: for each place it has there, of its
    /// rows with that place at or above `n`, those no other such row is under, the first.
    pub fn visible(&self, conf: &ListConf, c: &str, e: EntityId, n: NodeId, v: View) -> Result<Vec<(u64, u64)>> {
        let mut out = Vec::new();
        for (k, a) in self.places(conf, e, c, n, v)? {
            let Some(list) = self.list_id(c, conf, &k)? else {
                continue;
            };
            let m = self.list_meta(list)?;
            let mut cands: Vec<(NodeId, u64, usize)> = Vec::new();
            for (elem, item) in self.elems_of(list, e, v.at)? {
                if item.after == a && self.is_ancestor(item.node, n)? {
                    cands.push((item.node, elem, item.height));
                }
            }
            let mut tops: Vec<(u64, usize)> = Vec::new();
            for (x, h, height) in &cands {
                let mut under = false;
                for (y, _, _) in &cands {
                    if y != x && self.is_ancestor(*x, *y)? {
                        under = true;
                        break;
                    }
                }
                if !under {
                    tops.push((*h, *height));
                }
            }
            let mut best: Option<(u64, u64)> = None;
            if let [(h, _)] = tops[..] {
                best = Some((0, h));
            } else {
                for (h, height) in tops {
                    let p = self.place(&m, h, height, v.at)?.0;
                    if best.is_none_or(|b| p < b.0) {
                        best = Some((p, h));
                    }
                }
            }
            if let Some((_, h)) = best {
                out.push((list, h));
            }
        }
        Ok(out)
    }

    /// The nodes where the entity has rows in the lists of `c` now.
    pub fn list_row_nodes(&self, c: &str, e: EntityId) -> Result<Vec<NodeId>> {
        self.all(&keys::lrows_of(c, e))?
            .into_iter()
            .map(|(k, _)| u64_of(&k[k.len() - 8..]).map(NodeId))
            .collect()
    }

    fn cell_rows(&self, c: &str, e: EntityId, x: NodeId) -> Result<Vec<CellRow>> {
        self.get_with(&keys::lrows(c, e, x), |b| b.map(decode_rows).transpose())?
            .map(Option::unwrap_or_default)
    }

    /// Places the entity's rows at `x` where its values there put them; a row whose place is unchanged keeps it.
    pub fn derive_list(&mut self, e: EntityId, c: &str, x: NodeId, vals: &[Value]) -> Result<()>
    where
        K: Staging,
    {
        let Some(conf) = self.list_conf(c)? else { return Ok(()) };
        let mut places: Vec<(Value, Option<EntityId>)> = Vec::new();
        for v in vals {
            if let Some((k, a)) = rules::place(&conf.list, &conf.after, v)
                && !places.iter().any(|(pk, pa)| rules::key_cmp(pk, &k).is_eq() && *pa == a)
            {
                places.push((k, a));
            }
        }
        let old = self.cell_rows(c, e, x)?;
        let mut old_places = Vec::new();
        for (list, a, _) in &old {
            old_places.push((self.list_meta(*list)?.key, *a));
        }
        let same = old_places.len() == places.len()
            && old_places
                .iter()
                .zip(&places)
                .all(|((ok, oa), (k, a))| rules::key_cmp(ok, k).is_eq() && oa == a);
        if !same {
            let pos = self.last;
            for (list, _, h) in &old {
                let m = self.list_meta(*list)?;
                self.remove_elem(*list, &m, *h)?;
                if self.elems_of(*list, e, u64::MAX)?.is_empty() {
                    self.del(keys::lof(c, e, *list));
                }
            }
            let mut rows: Vec<CellRow> = Vec::new();
            for (k, a) in places {
                let list = match self.list_id(c, &conf, &k)? {
                    Some(l) => l,
                    None => self.new_list(c, &conf, &k, x),
                };
                let anchor = match a {
                    Some(a) => self.anchor_row(&conf, c, list, a, x)?,
                    None => None,
                };
                let at_end = a.is_some() && anchor.is_none();
                let mut m = self.list_meta(list)?;
                let item = Item {
                    list,
                    entity: e,
                    node: x,
                    after: a,
                    height: height(e, x),
                    ins: pos,
                    rem: None,
                    base: x == m.base,
                };
                let h = if at_end {
                    self.push_back(list, &mut m, item)?
                } else {
                    self.insert_after(list, &mut m, anchor, item)?
                };
                self.put(keys::lent(list, e, h), &[]);
                self.put(keys::lof(c, e, list), &[]);
                rows.push((list, a, h));
            }
            if rows.is_empty() {
                self.del(keys::lrows(c, e, x));
            } else {
                self.put_enc(keys::lrows(c, e, x), &Rows(&rows));
            }
        }
        self.mark_branch(c, e)
    }

    /// The first row in `list` of entity `a` as it is at `x`.
    fn anchor_row(&self, conf: &ListConf, c: &str, list: u64, a: EntityId, x: NodeId) -> Result<Option<u64>> {
        let m = self.list_meta(list)?;
        let shown: Vec<u64> = self
            .visible(conf, c, a, x, self.now_view())?
            .into_iter()
            .filter(|r| r.0 == list)
            .map(|r| r.1)
            .collect();
        if let [h] = shown[..] {
            return Ok(Some(h));
        }
        let mut best: Option<(u64, u64)> = None;
        for h in shown {
            let p = self.place(&m, h, self.item(h)?.height, u64::MAX)?.0;
            if best.is_none_or(|b| p < b.0) {
                best = Some((p, h));
            }
        }
        Ok(best.map(|b| b.1))
    }

    /// Marks `e` at `x` in `list` from `from`, keeping an earlier mark.
    fn mark(&mut self, list: u64, x: NodeId, e: EntityId, from: u64) -> Result<()>
    where
        K: Staging,
    {
        let key = keys::lbranch(list, x, e);
        let had = self.get_with(&key, |b| b.map(u64_of).transpose())??;
        if had.is_none_or(|p| from < p) {
            self.put(key, &from.to_be_bytes());
            self.put(keys::lbnode(list, x), &[]);
        }
        Ok(())
    }

    /// Marks, in each of the entity's lists, the nodes away from the base where it now has rows or changes.
    fn mark_branch(&mut self, c: &str, e: EntityId) -> Result<()>
    where
        K: Staging,
    {
        let lists: Vec<u64> = self
            .all(&keys::lofs(c, e))?
            .into_iter()
            .map(|(k, _)| u64_of(&k[k.len() - 8..]))
            .collect::<Result<_>>()?;
        if lists.is_empty() {
            return Ok(());
        }
        let mut away = self.cell_nodes(e, c)?;
        away.extend(self.list_row_nodes(c, e)?);
        away.sort();
        away.dedup();
        for list in lists {
            let base = self.list_meta(list)?.base;
            for &x in &away {
                if x != base {
                    self.mark(list, x, e, self.last)?;
                }
            }
        }
        Ok(())
    }

    /// Marks the entity in every list it has had a row in to be checked by reads as of `lo` and after: what its
    /// history held from there was taken away, so its rows there may no longer be its places.
    pub fn check_from(&mut self, e: EntityId, lo: u64) -> Result<()>
    where
        K: Staging,
    {
        let mut lists = std::collections::BTreeSet::new();
        for (k, _) in self.all(&keys::lents_all(e))? {
            lists.insert(u64_of(&k[9..17])?);
        }
        for list in lists {
            let base = self.list_meta(list)?.base;
            self.mark(list, base, e, lo)?;
        }
        Ok(())
    }

    /// The entities a read at `n` as of `at` checks in `list`: those marked at a node at or above `n` by then.
    fn checked(&self, list: u64, n: NodeId, at: u64) -> Result<Vec<EntityId>> {
        let mut nodes = Vec::new();
        let prefix = keys::lbnodes(list);
        self.visit(&prefix, &prefix_end(&prefix), false, |k, _| {
            nodes.push(u64_of(&k[k.len() - 8..]).map(NodeId));
            true
        })?;
        let mut out = Vec::new();
        for x in nodes {
            let x = x?;
            if !self.is_ancestor(x, n)? {
                continue;
            }
            let prefix = keys::lbranches(list, x);
            let mut bad = None;
            self.visit(&prefix, &prefix_end(&prefix), false, |k, v| {
                match (u64_of(&k[k.len() - 8..]), u64_of(v)) {
                    (Ok(e), Ok(p)) => {
                        if p <= at {
                            out.push(EntityId(e));
                        }
                    }
                    (Err(e), _) | (_, Err(e)) => bad = Some(e),
                }
                bad.is_none()
            })?;
            if let Some(e) = bad {
                return Err(e);
            }
        }
        out.sort();
        out.dedup();
        Ok(out)
    }

    /// List `key` of `c` at `n` as `scope` reads it as of `at`.
    pub fn list_read(&self, scope: &Scope, c: &str, key: &Value, n: NodeId, at: u64) -> Result<Option<ListRead>> {
        let Some(conf) = self.list_conf(c)? else {
            return Err(Error::invalid("the component has no list index"));
        };
        let Some(list) = self.list_id(c, &conf, key)? else {
            return Ok(None);
        };
        let m = self.list_meta(list)?;
        let v = View::asof(at);
        let shown = |e: EntityId| -> Result<HashSet<u64>> {
            Ok(self
                .visible(&conf, c, e, n, v)?
                .into_iter()
                .filter(|r| r.0 == list)
                .map(|r| r.1)
                .collect())
        };
        if scope.entities.is_some() || !self.is_ancestor(m.base, n)? {
            let mut seen: HashMap<EntityId, HashSet<u64>> = HashMap::new();
            let mut rows = Vec::new();
            let mut cur = self.after(m.head, at)?;
            while let Some(h) = cur {
                let e = self.item(h)?.entity;
                if e.0 != 0 {
                    if let std::collections::hash_map::Entry::Vacant(slot) = seen.entry(e) {
                        slot.insert(if self.entity_in(scope, n, e, v)? {
                            shown(e)?
                        } else {
                            HashSet::new()
                        });
                    }
                    if seen[&e].contains(&h) {
                        rows.push((e, h));
                    }
                }
                cur = self.after(h, at)?;
            }
            return Ok(Some(ListRead::Rows(rows)));
        }
        let mut specials = Vec::new();
        let mut checked = HashMap::new();
        let mut special = |tx: &Self, elem: u64, item: &Item, shows: bool| -> Result<()> {
            let (place, upto) = tx.place(&m, elem, item.height, at)?;
            specials.push(Special {
                place,
                base_before: upto - item.base as u64,
                elem,
                shown: shows,
            });
            Ok(())
        };
        for e in self.checked(list, n, at)? {
            let hs = shown(e)?;
            for (h, item) in self.elems_of(list, e, at)? {
                match (hs.contains(&h), item.base) {
                    (true, false) => special(self, h, &item, true)?,
                    (false, true) => special(self, h, &item, false)?,
                    _ => {}
                }
            }
            checked.insert(e, hs.into_iter().collect());
        }
        if !self.now(at) {
            for (k, _) in self.all(&keys::lanons(list))? {
                let h = u64_of(&k[k.len() - 8..])?;
                let item = self.item(h)?;
                if item.base && item.live_at(at) {
                    special(self, h, &item, false)?;
                }
            }
        }
        specials.sort_by_key(|s| s.place);
        Ok(Some(ListRead::Skip {
            list,
            meta: m,
            at,
            specials,
            checked,
        }))
    }

    pub fn list_page(&self, read: &ListRead, from: usize, limit: usize) -> Result<Vec<EntityId>> {
        let ListRead::Skip {
            list,
            meta,
            at,
            specials,
            ..
        } = read
        else {
            let ListRead::Rows(rows) = read else { unreachable!() };
            return Ok(rows.iter().skip(from).take(limit).map(|r| r.0).collect());
        };
        let (g, at) = (from as u64, *at);
        let (mut hidden, mut extra) = (0u64, 0u64);
        let mut first: Option<Special> = None;
        for s in specials {
            let before = s.base_before + extra - hidden;
            if g < before {
                break;
            }
            if s.shown {
                if g == before {
                    first = Some(*s);
                    break;
                }
                extra += 1;
            } else {
                hidden += 1;
            }
        }
        let mut base = match first {
            Some(s) => self.next_base(s.elem, s.place, at)?,
            None => self.select(*list, meta, g + hidden - extra, true, at)?,
        };
        let start = match (first, base) {
            (Some(s), _) => s.place,
            (None, Some((_, p))) => p,
            (None, None) => u64::MAX,
        };
        let hidden_set: HashSet<u64> = specials.iter().filter(|s| !s.shown).map(|s| s.elem).collect();
        let mut shown = specials.iter().filter(|s| s.shown && s.place >= start).peekable();
        let mut out = Vec::new();
        while out.len() < limit {
            let next_shown = match (shown.peek(), base) {
                (Some(s), Some((_, p))) => s.place < p,
                (Some(_), None) => true,
                (None, Some(_)) => false,
                (None, None) => break,
            };
            if next_shown {
                let s = shown.next().unwrap();
                out.push(self.item(s.elem)?.entity);
                continue;
            }
            let (h, p) = base.unwrap();
            if !hidden_set.contains(&h) {
                out.push(self.item(h)?.entity);
            }
            base = self.next_base(h, p, at)?;
        }
        Ok(out)
    }

    pub fn list_rank(&self, read: &ListRead, e: EntityId) -> Result<Option<usize>> {
        let ListRead::Skip {
            list,
            meta,
            at,
            specials,
            checked,
        } = read
        else {
            let ListRead::Rows(rows) = read else { unreachable!() };
            return Ok(rows.iter().position(|r| r.0 == e));
        };
        let elems: Vec<(u64, Item)> = match checked.get(&e) {
            Some(hs) => hs.iter().map(|h| Ok((*h, self.item(*h)?))).collect::<Result<_>>()?,
            None => self
                .elems_of(*list, e, *at)?
                .into_iter()
                .filter(|(_, i)| i.base)
                .collect(),
        };
        let mut best: Option<u64> = None;
        for (h, item) in elems {
            let (place, upto) = self.place(meta, h, item.height, *at)?;
            let before = upto - item.base as u64;
            let hidden = specials.iter().filter(|s| !s.shown && s.place < place).count() as u64;
            let extra = specials.iter().filter(|s| s.shown && s.place < place).count() as u64;
            let r = before - hidden + extra;
            best = Some(best.map_or(r, |b| b.min(r)));
        }
        Ok(best.map(|b| b as usize))
    }

    pub fn list_count(&self, read: &ListRead) -> Result<usize> {
        Ok(match read {
            ListRead::Rows(rows) => rows.len(),
            ListRead::Skip {
                list, at, specials, ..
            } => {
                let base = self.lens(*list, *at)?.1;
                let shown = specials.iter().filter(|s| s.shown).count() as u64;
                (base + shown - (specials.len() as u64 - shown)) as usize
            }
        })
    }

    /// Takes the entity out of the history of its lists where `gone` says (by component and node): each of its
    /// rows there before now becomes a row of no entity, so nothing of it stays but its place. A row still live goes
    /// on, from now, as a new element at the same place.
    pub fn forget_rows(&mut self, e: EntityId, gone: impl Fn(&Tx<'_, K>, &str, NodeId) -> Result<bool>) -> Result<()>
    where
        K: Staging,
    {
        let pos = self.last;
        for (k, _) in self.all(&keys::lents_all(e))? {
            let elem = u64_of(&k[k.len() - 8..])?;
            let mut item = self.item(elem)?;
            let mut m = self.list_meta(item.list)?;
            if !gone(self, &m.comp, item.node)? || item.ins >= pos {
                continue;
            }
            if item.rem.is_none() {
                let mut again = item.clone();
                again.ins = pos;
                let list = item.list;
                let h = self.insert_after(list, &mut m, Some(elem), again)?;
                self.remove_elem(list, &m, elem)?;
                item = self.item(elem)?;
                self.put(keys::lent(list, e, h), &[]);
                let comp = m.comp.clone();
                let rows: Vec<CellRow> = self
                    .cell_rows(&comp, e, item.node)?
                    .into_iter()
                    .map(|(l, a, x)| (l, a, if x == elem { h } else { x }))
                    .collect();
                self.put_enc(keys::lrows(&comp, e, item.node), &Rows(&rows));
            }
            self.meta.anon += 1;
            self.put(keys::lanon(item.list, elem), &[]);
            item.entity = EntityId(0);
            item.node = NodeId(self.meta.anon);
            item.after = None;
            self.put_enc(keys::litem(elem), &item);
            self.del(k);
        }
        Ok(())
    }
}
