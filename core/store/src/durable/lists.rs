//! Ordered lists: a counted skip list per list, kept in the keyspace with every link versioned by the position it
//! was set at, so a list reads as it was placed at any position, by the same O(log n) walks as now.
//!
//! An element's height is fixed from its row alone (as the model's), each level links to the next element with
//! the span to it and back to the previous one. A row is an entity's place at the node that placed it; a read at
//! a node shows, for each entity, its rows there as [`Tx::visible`] picks them. A read checks an entity only where
//! it has a row or a change away from the list's first node (its "base") above the read's node, or its history
//! was rewritten; the rest read as placed.

use std::collections::{HashMap, HashSet};

use super::cells::View;
use super::codec::{Enc, R, Sink, W, corrupt, prefix_end, u64_of, value_bytes};
use super::disk::{Keys, Staging};
use super::keys;
use super::tx::Tx;
use crate::interface::*;
use crate::rules;

const LEVELS: usize = 32;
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
            .var(self.height as u64)
            .var(self.ins)
            .opt(self.rem);
    }

    fn decode(b: &[u8]) -> Result<Item> {
        let mut r = R::new(b);
        Ok(Item {
            list: r.var()?,
            entity: EntityId(r.var()?),
            node: NodeId(r.var()?),
            after: r.opt()?.map(EntityId),
            height: r.var()? as usize,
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

/// A list as read at one node.
pub enum ListRead {
    /// Every visible element, in order.
    Rows(Vec<(EntityId, u64)>),
    /// The elements of the list but those hidden, as of `at`.
    Skip {
        list: u64,
        meta: ListMeta,
        at: u64,
        hidden_set: HashSet<u64>,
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
        self.get(&keys::lid(c, conf.since, &value_bytes(key)))?
            .map(|b| u64_of(&b))
            .transpose()
    }

    fn list_meta(&self, list: u64) -> Result<ListMeta> {
        ListMeta::decode(&self.get(&keys::lmeta(list))?.ok_or_else(|| corrupt("a list's meta"))?)
    }

    pub fn item_node(&self, elem: u64) -> Result<NodeId> {
        Ok(self.item(elem)?.node)
    }

    fn item(&self, elem: u64) -> Result<Item> {
        Item::decode(&self.get(&keys::litem(elem))?.ok_or_else(|| corrupt("a list element"))?)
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

    fn versioned(&self, prefix: Vec<u8>, at: u64) -> Result<Option<Vec<u8>>> {
        let end = if at == u64::MAX {
            prefix_end(&prefix)
        } else {
            let mut e = prefix.clone();
            e.extend_from_slice(&(at + 1).to_be_bytes());
            e
        };
        Ok(self.last_in(&prefix, &end)?.map(|kv| kv.1))
    }

    fn link(&self, elem: u64, l: usize, at: u64) -> Result<(u64, u64)> {
        Ok(match self.versioned(keys::llinks(elem, l), at)? {
            Some(b) => {
                let mut i = 0;
                let n = super::codec::get_u64(&b, &mut i)?;
                (n, super::codec::get_u64(&b, &mut i)?)
            }
            None => (END, 0),
        })
    }

    fn set_link(&mut self, elem: u64, l: usize, next: u64, span: u64)
    where
        K: Staging,
    {
        let mut v = next.to_be_bytes().to_vec();
        v.extend_from_slice(&span.to_be_bytes());
        self.put(keys::llink(elem, l, self.meta.last), &v);
    }

    fn prev(&self, elem: u64, l: usize, at: u64) -> Result<u64> {
        Ok(match self.versioned(keys::lprevs(elem, l), at)? {
            Some(b) => u64_of(&b)?,
            None => END,
        })
    }

    fn set_prev(&mut self, elem: u64, l: usize, to: u64)
    where
        K: Staging,
    {
        if elem != END {
            self.put(keys::lprev(elem, l, self.meta.last), &to.to_be_bytes());
        }
    }

    pub fn list_len(&self, list: u64, at: u64) -> Result<usize> {
        Ok(match self.versioned(keys::llens(list), at)? {
            Some(b) => u64_of(&b)? as usize,
            None => 0,
        })
    }

    fn set_len(&mut self, list: u64, n: usize)
    where
        K: Staging,
    {
        self.put(keys::llen(list, self.meta.last), &(n as u64).to_be_bytes());
    }

    fn elem_height(&self, m: &ListMeta, elem: u64) -> Result<usize> {
        if elem == m.head {
            return Ok(LEVELS);
        }
        Ok(self.item(elem)?.height)
    }

    /// The element's place, from 0.
    pub fn rank(&self, m: &ListMeta, h: u64, at: u64) -> Result<usize> {
        let mut r = 0;
        let mut cur = h;
        loop {
            let l = self.elem_height(m, cur)? - 1;
            let p = self.prev(cur, l, at)?;
            r += self.link(p, l, at)?.1 as usize;
            if p == m.head {
                return Ok(r - 1);
            }
            cur = p;
        }
    }

    /// The element at place `k`.
    pub fn select(&self, list: u64, m: &ListMeta, k: usize, at: u64) -> Result<Option<u64>> {
        if k >= self.list_len(list, at)? {
            return Ok(None);
        }
        let target = (k + 1) as u64;
        let mut cur = m.head;
        let mut pos = 0;
        for l in (0..m.top).rev() {
            loop {
                let (nx, span) = self.link(cur, l, at)?;
                if nx == END || pos + span > target {
                    break;
                }
                pos += span;
                cur = nx;
            }
        }
        Ok(Some(cur))
    }

    pub fn after(&self, h: u64, at: u64) -> Result<Option<u64>> {
        let n = self.link(h, 0, at)?.0;
        Ok((n != END).then_some(n))
    }

    /// For place `pos` (the head is 0, the first element 1): at each level, the last element at or before it and
    /// its place.
    fn path_to(&self, m: &ListMeta, pos: u64, levels: usize) -> Result<(Vec<u64>, Vec<u64>)> {
        let mut update = vec![m.head; levels];
        let mut at_pos = vec![0; levels];
        let mut cur = m.head;
        let mut p = 0;
        for l in (0..levels).rev() {
            loop {
                let (nx, span) = self.link(cur, l, u64::MAX)?;
                if nx == END || p + span > pos {
                    break;
                }
                p += span;
                cur = nx;
            }
            update[l] = cur;
            at_pos[l] = p;
        }
        Ok((update, at_pos))
    }

    /// Puts `item` directly after `after` (first when `None`), now.
    fn insert_after(&mut self, list: u64, m: &mut ListMeta, after: Option<u64>, item: Item) -> Result<u64>
    where
        K: Staging,
    {
        let pos = match after {
            Some(a) => self.rank(m, a, u64::MAX)? as u64 + 1,
            None => 0,
        };
        let h = item.height;
        let levels = m.top.max(h);
        let (update, at_pos) = self.path_to(m, pos, levels)?;
        let slot = self.meta.elems;
        self.meta.elems += 1;
        self.put_enc(keys::litem(slot), &item);
        let new_pos = pos + 1;
        for l in 0..levels {
            let u = update[l];
            let (nx, old_span) = self.link(u, l, u64::MAX)?;
            if l < h {
                let before = new_pos - at_pos[l];
                let span = if nx == END { 0 } else { old_span + 1 - before };
                self.set_link(slot, l, nx, span);
                self.set_prev(nx, l, slot);
                self.set_link(u, l, slot, before);
                self.set_prev(slot, l, u);
            } else if nx != END {
                self.set_link(u, l, nx, old_span + 1);
            }
        }
        let n = self.list_len(list, u64::MAX)?;
        self.set_len(list, n + 1);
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
        let n = self.list_len(list, u64::MAX)?;
        let last = match n.checked_sub(1) {
            Some(k) => self.select(list, m, k, u64::MAX)?,
            None => None,
        };
        self.insert_after(list, m, last, item)
    }

    fn remove_elem(&mut self, list: u64, m: &ListMeta, h: u64) -> Result<()>
    where
        K: Staging,
    {
        let pos = self.rank(m, h, u64::MAX)? as u64 + 1;
        let (update, _) = self.path_to(m, pos - 1, m.top)?;
        let mut item = self.item(h)?;
        for (l, &u) in update.iter().enumerate() {
            let (unx, us) = self.link(u, l, u64::MAX)?;
            if l < item.height {
                let (nx, s) = self.link(h, l, u64::MAX)?;
                self.set_link(u, l, nx, if nx == END { 0 } else { us + s - 1 });
                self.set_prev(nx, l, u);
            } else if unx != END {
                self.set_link(u, l, unx, us - 1);
            }
        }
        let n = self.list_len(list, u64::MAX)?;
        self.set_len(list, n - 1);
        item.rem = Some(self.meta.last);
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
        let mut out = Vec::new();
        for (k, _) in self.all(&keys::lents(list, e))? {
            let elem = u64_of(&k[k.len() - 8..])?;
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
            let mut cands: Vec<(NodeId, u64)> = Vec::new();
            for (elem, item) in self.elems_of(list, e, v.at)? {
                if item.after == a && self.is_ancestor(item.node, n)? {
                    cands.push((item.node, elem));
                }
            }
            let mut tops: Vec<u64> = Vec::new();
            for (x, h) in &cands {
                let mut under = false;
                for (y, _) in &cands {
                    if y != x && self.is_ancestor(*x, *y)? {
                        under = true;
                        break;
                    }
                }
                if !under {
                    tops.push(*h);
                }
            }
            let mut best: Option<(usize, u64)> = None;
            if let [h] = tops[..] {
                best = Some((0, h));
            } else {
                for h in tops {
                    let r = self.rank(&m, h, v.at)?;
                    if best.is_none_or(|b| r < b.0) {
                        best = Some((r, h));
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
        match self.get(&keys::lrows(c, e, x))? {
            Some(b) => decode_rows(&b),
            None => Ok(vec![]),
        }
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
            let pos = self.meta.last;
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
                let item = Item {
                    list,
                    entity: e,
                    node: x,
                    after: a,
                    height: height(e, x),
                    ins: pos,
                    rem: None,
                };
                let mut m = self.list_meta(list)?;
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
            self.tag_entity(e);
        }
        self.mark_branch(c, e)
    }

    /// The first row in `list` of entity `a` as it is at `x`.
    fn anchor_row(&self, conf: &ListConf, c: &str, list: u64, a: EntityId, x: NodeId) -> Result<Option<u64>> {
        let m = self.list_meta(list)?;
        let mut best: Option<(usize, u64)> = None;
        for (l, h) in self.visible(conf, c, a, x, self.now_view())? {
            if l == list {
                let r = self.rank(&m, h, u64::MAX)?;
                if best.is_none_or(|b| r < b.0) {
                    best = Some((r, h));
                }
            }
        }
        Ok(best.map(|b| b.1))
    }

    /// Where the entity left a list's base: each node with a row or a change of it away from the base (or the base
    /// itself, where its history was rewritten), with the position from which reads under it must check its rows.
    fn branch_of(&self, list: u64, e: EntityId) -> Result<Vec<(NodeId, u64)>> {
        let Some(b) = self.get(&keys::lbranch(list, e))? else {
            return Ok(vec![]);
        };
        let mut r = R::new(&b);
        let n = r.var()?;
        (0..n).map(|_| Ok((NodeId(r.var()?), r.var()?))).collect()
    }

    fn set_branch(&mut self, list: u64, e: EntityId, at: &[(NodeId, u64)])
    where
        K: Staging,
    {
        let mut w = W::new();
        w.var(at.len() as u64);
        for (x, p) in at {
            w.var(x.0).var(*p);
        }
        self.put(keys::lbranch(list, e), &w.done());
    }

    /// Records, in each of the entity's lists, the nodes away from the base where it now has rows or changes.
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
        let nodes = self.cell_nodes(e, c)?;
        for list in lists {
            let m = self.list_meta(list)?;
            let mut at = self.branch_of(list, e)?;
            let mut away: Vec<NodeId> = self.elems_of(list, e, u64::MAX)?.iter().map(|(_, i)| i.node).collect();
            away.extend(nodes.iter().copied());
            away.sort();
            away.dedup();
            let before = at.len();
            for x in away {
                if x != m.base && !at.iter().any(|a| a.0 == x) {
                    at.push((x, self.meta.last));
                }
            }
            if at.len() > before {
                self.set_branch(list, e, &at);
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
            let mut at = self.branch_of(list, e)?;
            match at.iter_mut().find(|a| a.0 == base) {
                Some(a) => a.1 = a.1.min(lo),
                None => at.push((base, lo)),
            }
            self.set_branch(list, e, &at);
        }
        Ok(())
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
        let mut hidden_set = HashSet::new();
        for (k, b) in self.all(&keys::lbranches(list))? {
            let mut r = R::new(&b);
            let mut reaches = false;
            for _ in 0..r.var()? {
                let (x, p) = (NodeId(r.var()?), r.var()?);
                if p <= at && self.is_ancestor(x, n)? {
                    reaches = true;
                    break;
                }
            }
            let e = EntityId(u64_of(&k[k.len() - 8..])?);
            if !reaches {
                for (h, item) in self.elems_of(list, e, at)? {
                    if item.node != m.base {
                        hidden_set.insert(h);
                    }
                }
                continue;
            }
            let hs = shown(e)?;
            for (h, _) in self.elems_of(list, e, at)? {
                if !hs.contains(&h) {
                    hidden_set.insert(h);
                }
            }
        }
        for (k, _) in self.all(&keys::lanons(list))? {
            let h = u64_of(&k[k.len() - 8..])?;
            if self.item(h)?.live_at(at) {
                hidden_set.insert(h);
            }
        }
        Ok(Some(ListRead::Skip {
            list,
            meta: m,
            at,
            hidden_set,
        }))
    }

    /// The places in the whole list of the hidden elements, in order.
    fn hidden_ranks(&self, meta: &ListMeta, at: u64, hidden: &HashSet<u64>) -> Result<Vec<usize>> {
        let mut out = Vec::new();
        for h in hidden {
            out.push(self.rank(meta, *h, at)?);
        }
        out.sort();
        Ok(out)
    }

    pub fn list_page(&self, read: &ListRead, from: usize, limit: usize) -> Result<Vec<EntityId>> {
        Ok(match read {
            ListRead::Rows(rows) => rows.iter().skip(from).take(limit).map(|r| r.0).collect(),
            ListRead::Skip {
                list,
                meta,
                at,
                hidden_set,
            } => {
                let hidden = self.hidden_ranks(meta, *at, hidden_set)?;
                let mut g = from;
                for r in &hidden {
                    if *r <= g {
                        g += 1;
                    } else {
                        break;
                    }
                }
                let mut out = Vec::new();
                let mut cur = self.select(*list, meta, g, *at)?;
                while let Some(h) = cur {
                    if out.len() == limit {
                        break;
                    }
                    if !hidden_set.contains(&h) {
                        out.push(self.item(h)?.entity);
                    }
                    cur = self.after(h, *at)?;
                }
                out
            }
        })
    }

    pub fn list_rank(&self, read: &ListRead, e: EntityId) -> Result<Option<usize>> {
        Ok(match read {
            ListRead::Rows(rows) => rows.iter().position(|r| r.0 == e),
            ListRead::Skip {
                list,
                meta,
                at,
                hidden_set,
            } => {
                let hidden = self.hidden_ranks(meta, *at, hidden_set)?;
                let mut best = None;
                for (h, _) in self.elems_of(*list, e, *at)? {
                    if hidden_set.contains(&h) {
                        continue;
                    }
                    let r = self.rank(meta, h, *at)?;
                    let r = r - hidden.partition_point(|x| *x < r);
                    best = Some(best.map_or(r, |b: usize| b.min(r)));
                }
                best
            }
        })
    }

    pub fn list_count(&self, read: &ListRead) -> Result<usize> {
        Ok(match read {
            ListRead::Rows(rows) => rows.len(),
            ListRead::Skip {
                list, at, hidden_set, ..
            } => self.list_len(*list, *at)? - hidden_set.len(),
        })
    }

    /// Takes the entity out of the history of its lists where `gone` says (by component and node): each of its
    /// rows there before now becomes a row of no entity, so nothing of it stays but its place. A row still live goes
    /// on, from now, as a new element at the same place.
    pub fn forget_rows(&mut self, e: EntityId, gone: impl Fn(&Tx<'_, K>, &str, NodeId) -> Result<bool>) -> Result<()>
    where
        K: Staging,
    {
        let pos = self.meta.last;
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
