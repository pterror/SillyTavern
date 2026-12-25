//! Ordered lists: a counted skip list per list in the keyspace (`docs/design/ordered-lists.md`).
//!
//! A node's height is a function of its id, so it never changes and nothing is rebalanced or renumbered. Ranks are
//! 1-based; the head is rank 0. Expected costs: O(1) append; O(log n) insert elsewhere, remove, rank, select.
//!
//! A node is *counted*, or only keeps its place: `count`, `rank`, `at_rank`, `from_rank` and `next_counted` see counted
//! nodes only, everything else sees all of them. Messages are always counted.

use std::collections::BTreeMap;

use super::StoreError;
use super::derive::{Out, View, apply};
use super::kinds::{key, parse_varints, varints};
use crate::keyspace::val::{Val, get_u64, put_u64};

pub const LIST_LINK: u64 = 300;
pub const LIST_HEAD: u64 = 301;
pub const LIST_TAIL: u64 = 302;
pub const LIST_COUNT: u64 = 303;
pub const LIST_GROUPS: u64 = 304;

pub const LEVELS: usize = 32;

/// List identity: fixed-width `(space, id, group)`. A tree's openings form one list per group (`greeting_id + 1`, or
/// 0 if none); a message's replies form one list; a lorebook's relations of one kind to one place form one list.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct List {
    space: u64,
    id: u64,
    group: u64,
}

pub const CHILDREN: u64 = 0;
pub const ROOTS: u64 = 1;
/// The lorebook's id is added.
const RELATIONS: u64 = 2;

impl List {
    pub fn children(parent: u64) -> List {
        List {
            space: CHILDREN,
            id: parent,
            group: 0,
        }
    }

    pub fn roots(tree: u64, group: u64) -> List {
        List {
            space: ROOTS,
            id: tree,
            group,
        }
    }

    /// The places in `book` that have a relation of `kind` to `target`.
    pub fn relations(book: u64, kind: u64, target: u64) -> List {
        List {
            space: RELATIONS + book,
            id: target,
            group: kind,
        }
    }

    pub fn group(self) -> u64 {
        self.group
    }

    pub(super) fn key(self, structure: u64) -> Vec<u8> {
        let mut k = key::of(structure);
        put_u64(&mut k, self.space);
        put_u64(&mut k, self.id);
        put_u64(&mut k, self.group);
        k
    }

    /// Set while the list has a counted node.
    fn groups_key(self) -> Option<Vec<u8>> {
        (self.space != CHILDREN).then(|| self.key(LIST_GROUPS))
    }

    fn link_key(self, x: u64, level: usize) -> Vec<u8> {
        let mut k = self.key(LIST_LINK);
        put_u64(&mut k, x);
        k.push(level as u8);
        k
    }

    fn head_key(self, level: usize) -> Vec<u8> {
        let mut k = self.key(LIST_HEAD);
        k.push(level as u8);
        k
    }

    fn tail_key(self, level: usize) -> Vec<u8> {
        let mut k = self.key(LIST_TAIL);
        k.push(level as u8);
        k
    }

    fn count_key(self) -> Vec<u8> {
        self.key(LIST_COUNT)
    }

    /// `[from, to)` covering node `x`'s link keys at every level.
    pub fn link_range(self, x: u64) -> (Vec<u8>, Vec<u8>) {
        let mut k = self.key(LIST_LINK);
        put_u64(&mut k, x);
        let end = key::prefix_end(&k);
        (k, end)
    }

    /// The list's head, tail and count keys, for deleting a list with no nodes left.
    pub fn parts_keys(self) -> Vec<Vec<u8>> {
        let mut out = vec![self.count_key()];
        for i in 0..LEVELS {
            out.push(self.head_key(i));
            out.push(self.tail_key(i));
        }
        out
    }
}

fn bad(what: &str) -> StoreError {
    StoreError::Entry(format!("ordered list: bad {what}"))
}

fn mix(mut z: u64) -> u64 {
    z = z.wrapping_add(0x9e37_79b9_7f4a_7c15);
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^ (z >> 31)
}

/// A node has a level above `i` with probability `4^-i`.
pub fn height(x: u64) -> usize {
    (1 + mix(x).trailing_zeros() as usize / 2).min(LEVELS)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum At {
    Head,
    Node(u64),
}

impl At {
    fn height(self) -> usize {
        match self {
            At::Head => LEVELS,
            At::Node(x) => height(x),
        }
    }
}

fn opt(v: u64) -> Option<u64> {
    v.checked_sub(1)
}

fn enc(v: Option<u64>) -> u64 {
    v.map_or(0, |x| x + 1)
}

#[derive(Debug, Clone, Copy)]
struct Link {
    prev: At,
    next: Option<u64>,
    /// Counted nodes after this one, up to and including `next`.
    span: u64,
}

const NO_LINK: Link = Link {
    prev: At::Head,
    next: None,
    span: 0,
};

/// Reads see this operation's own writes; writes are kept in commit order.
pub struct Writes<'v, 'w> {
    view: &'v View<'w>,
    layer: BTreeMap<Vec<u8>, Val>,
    out: Out,
    #[cfg(test)]
    pub reads: std::cell::Cell<u64>,
}

impl<'v, 'w> Writes<'v, 'w> {
    pub fn new(view: &'v View<'w>) -> Self {
        Writes {
            view,
            layer: BTreeMap::new(),
            out: Out::default(),
            #[cfg(test)]
            reads: std::cell::Cell::new(0),
        }
    }

    fn get(&self, k: &[u8]) -> Result<Option<Vec<u8>>, StoreError> {
        #[cfg(test)]
        self.reads.set(self.reads.get() + 1);
        self.view.with_layer(&self.layer).get(k)
    }

    #[cfg(test)]
    pub fn writes(&self) -> usize {
        self.out.entries.len()
    }

    fn put(&mut self, k: Vec<u8>, v: Vec<u8>) {
        apply(&mut self.layer, k.clone(), Val::Put(v.clone()));
        self.out.put(k, v);
    }

    fn del(&mut self, k: Vec<u8>) {
        apply(&mut self.layer, k.clone(), Val::Del);
        self.out.del(k);
    }

    pub fn finish(self, out: &mut Out) {
        out.entries.extend(self.out.entries);
    }
}

pub trait Read {
    fn read(&self, k: &[u8]) -> Result<Option<Vec<u8>>, StoreError>;
}

impl Read for View<'_> {
    fn read(&self, k: &[u8]) -> Result<Option<Vec<u8>>, StoreError> {
        self.get(k)
    }
}

impl Read for Writes<'_, '_> {
    fn read(&self, k: &[u8]) -> Result<Option<Vec<u8>>, StoreError> {
        self.get(k)
    }
}

fn link(r: &impl Read, list: List, at: At, level: usize) -> Result<Option<Link>, StoreError> {
    match at {
        At::Head => Ok(r
            .read(&list.head_key(level))?
            .map(|b| -> Result<Link, StoreError> {
                let [next, span] = parse_varints::<2>(&b).map_err(|_| bad("head"))?;
                Ok(Link {
                    prev: At::Head,
                    next: opt(next),
                    span,
                })
            })
            .transpose()?),
        At::Node(x) => Ok(r
            .read(&list.link_key(x, level))?
            .map(|b| -> Result<Link, StoreError> {
                let [prev, next, span] = parse_varints::<3>(&b).map_err(|_| bad("link"))?;
                Ok(Link {
                    prev: opt(prev).map_or(At::Head, At::Node),
                    next: opt(next),
                    span,
                })
            })
            .transpose()?),
    }
}

/// `at`'s link on a level it must have.
fn link_at(r: &impl Read, list: List, at: At, level: usize) -> Result<Link, StoreError> {
    link(r, list, at, level)?.ok_or_else(|| bad("link"))
}

fn put_link(w: &mut Writes, list: List, at: At, level: usize, l: Link) {
    match at {
        At::Head => w.put(list.head_key(level), varints(&[enc(l.next), l.span])),
        At::Node(x) => {
            let prev = match l.prev {
                At::Head => 0,
                At::Node(p) => p + 1,
            };
            w.put(
                list.link_key(x, level),
                varints(&[prev, enc(l.next), l.span]),
            );
        }
    }
}

/// The last node with this level, and how many counted nodes there are up to and including it.
fn tail(r: &impl Read, list: List, level: usize) -> Result<Option<(u64, u64)>, StoreError> {
    r.read(&list.tail_key(level))?
        .map(|b| {
            parse_varints::<2>(&b)
                .map(|[x, rank]| (x, rank))
                .map_err(|_| bad("tail"))
        })
        .transpose()
}

/// Counted nodes.
pub fn count(r: &impl Read, list: List) -> Result<u64, StoreError> {
    Ok(match r.read(&list.count_key())? {
        Some(b) => parse_varints::<1>(&b).map_err(|_| bad("count"))?[0],
        None => 0,
    })
}

pub fn contains(r: &impl Read, list: List, x: u64) -> Result<bool, StoreError> {
    Ok(r.read(&list.link_key(x, 0))?.is_some())
}

pub fn first(r: &impl Read, list: List) -> Result<Option<u64>, StoreError> {
    Ok(link(r, list, At::Head, 0)?.and_then(|l| l.next))
}

pub fn last(r: &impl Read, list: List) -> Result<Option<u64>, StoreError> {
    Ok(tail(r, list, 0)?.map(|(x, _)| x))
}

pub fn next(r: &impl Read, list: List, x: u64) -> Result<Option<u64>, StoreError> {
    Ok(link_at(r, list, At::Node(x), 0)?.next)
}

pub fn prev(r: &impl Read, list: List, x: u64) -> Result<Option<u64>, StoreError> {
    Ok(match link_at(r, list, At::Node(x), 0)?.prev {
        At::Head => None,
        At::Node(p) => Some(p),
    })
}

/// Whether `x`, a node of the list, is counted.
pub fn is_counted(r: &impl Read, list: List, x: u64) -> Result<bool, StoreError> {
    let prev = link_at(r, list, At::Node(x), 0)?.prev;
    Ok(link_at(r, list, prev, 0)?.span == 1)
}

/// Counted nodes up to and including `at`, climbing each node's top level.
fn place_of(r: &impl Read, list: List, mut at: At) -> Result<u64, StoreError> {
    let mut rank = 0;
    while let At::Node(x) = at {
        let top = height(x) - 1;
        let prev = link_at(r, list, at, top)?.prev;
        rank += link_at(r, list, prev, top)?.span;
        at = prev;
    }
    Ok(rank)
}

/// 1-based rank of `x` in its list. If `x` isn't counted, that of the counted node before it, 0 if there is none.
pub fn rank(r: &impl Read, list: List, x: u64) -> Result<u64, StoreError> {
    place_of(r, list, At::Node(x))
}

/// Counted node at 1-based `rank`.
pub fn at_rank(r: &impl Read, list: List, rank: u64) -> Result<Option<u64>, StoreError> {
    if rank == 0 {
        return Ok(None);
    }
    // Above an empty level, all are empty.
    let mut levels = 0;
    while levels < LEVELS && link(r, list, At::Head, levels)?.is_some() {
        levels += 1;
    }
    let mut at = At::Head;
    let mut pos = 0;
    let mut found = None;
    for level in (0..levels).rev() {
        loop {
            let l = link_at(r, list, at, level)?;
            match l.next {
                Some(n) if pos + l.span < rank => {
                    pos += l.span;
                    at = At::Node(n);
                }
                next => {
                    found = next;
                    break;
                }
            }
        }
    }
    Ok(found)
}

/// The counted node after `x`, a node that need not be counted itself.
pub fn next_counted(r: &impl Read, list: List, x: u64) -> Result<Option<u64>, StoreError> {
    let l = link_at(r, list, At::Node(x), 0)?;
    match l.next {
        Some(_) if l.span == 0 => at_rank(r, list, rank(r, list, x)? + 1),
        next => Ok(next),
    }
}

/// Up to `limit` counted nodes in order, starting at 1-based `rank`.
pub fn from_rank(r: &impl Read, list: List, rank: u64, limit: usize) -> Result<Vec<u64>, StoreError> {
    let mut out = Vec::new();
    if limit == 0 {
        return Ok(out);
    }
    let mut cur = at_rank(r, list, rank)?;
    while let Some(x) = cur {
        out.push(x);
        if out.len() == limit {
            break;
        }
        cur = next_counted(r, list, x)?;
    }
    Ok(out)
}

/// Up to `limit` nodes in order, starting with `from`.
pub fn page_from(
    r: &impl Read,
    list: List,
    from: u64,
    limit: usize,
) -> Result<Vec<u64>, StoreError> {
    let mut out = Vec::new();
    let mut cur = Some(from);
    while let Some(x) = cur {
        if out.len() == limit {
            break;
        }
        out.push(x);
        cur = next(r, list, x)?;
    }
    Ok(out)
}

/// Per level: the nearest node at or before `from` with that level, and how many counted nodes come after it, up to and
/// including `from`.
fn predecessors(
    r: &impl Read,
    list: List,
    from: At,
) -> Result<([At; LEVELS], [u64; LEVELS]), StoreError> {
    let mut p = [At::Head; LEVELS];
    let mut d = [0u64; LEVELS];
    let mut cur = from;
    let mut dist = 0;
    for level in 0..LEVELS {
        while cur.height() <= level {
            let top = cur.height() - 1;
            let prev = link_at(r, list, cur, top)?.prev;
            dist += link_at(r, list, prev, top)?.span;
            cur = prev;
        }
        p[level] = cur;
        d[level] = dist;
    }
    Ok((p, d))
}

/// Rank of the node `predecessors` was asked about.
fn rank_of(
    r: &impl Read,
    list: List,
    p: &[At; LEVELS],
    d: &[u64; LEVELS],
) -> Result<u64, StoreError> {
    let top = LEVELS - 1;
    Ok(d[top] + place_of(r, list, p[top])?)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Where {
    First,
    After(u64),
    Last,
}

fn shift_tail(w: &mut Writes, list: List, level: usize, by: i64) -> Result<(), StoreError> {
    let (x, rank) = tail(w, list, level)?.ok_or_else(|| bad("tail"))?;
    w.put(list.tail_key(level), varints(&[x, rank.saturating_add_signed(by)]));
    Ok(())
}

/// Adds `by` to the span each of `p` has on its level, from level `from` up.
fn shift_spans(w: &mut Writes, list: List, p: &[At; LEVELS], from: usize, by: i64) -> Result<(), StoreError> {
    for (level, at) in p.iter().enumerate().skip(from) {
        let Some(mut l) = link(w, list, *at, level)?.filter(|l| l.next.is_some()) else {
            break; // nor does anything follow on the levels above
        };
        l.span = l.span.saturating_add_signed(by);
        put_link(w, list, *at, level, l);
        shift_tail(w, list, level, by)?;
    }
    Ok(())
}

fn change_count(w: &mut Writes, list: List, by: i64) -> Result<(), StoreError> {
    let was = count(w, list)?;
    let now = was.checked_add_signed(by).ok_or_else(|| bad("count"))?;
    if now == 0 {
        w.del(list.count_key());
    } else {
        w.put(list.count_key(), varints(&[now]));
    }
    if let Some(k) = list.groups_key() {
        if was == 0 {
            w.put(k, Vec::new());
        } else if now == 0 {
            w.del(k);
        }
    }
    Ok(())
}

/// Inserts `x`, which must not be in the list yet, and counts it.
pub fn insert(w: &mut Writes, list: List, x: u64, to: Where) -> Result<(), StoreError> {
    insert_as(w, list, x, to, true)
}

pub fn insert_as(w: &mut Writes, list: List, x: u64, to: Where, counted: bool) -> Result<(), StoreError> {
    if contains(w, list, x)? {
        return Err(StoreError::Rejected(format!("{x} already in list")));
    }
    let one = u64::from(counted);
    let h = height(x);
    match to {
        Where::Last => {
            let rank = count(w, list)? + one;
            for level in 0..h {
                let (p, p_rank) = match tail(w, list, level)? {
                    Some((t, tp)) => (At::Node(t), tp),
                    None => (At::Head, 0),
                };
                let mut pl = link(w, list, p, level)?.unwrap_or(NO_LINK);
                pl.next = Some(x);
                pl.span = rank - p_rank;
                put_link(w, list, p, level, pl);
                put_link(w, list, At::Node(x), level, Link { prev: p, ..NO_LINK });
                w.put(list.tail_key(level), varints(&[x, rank]));
            }
        }
        Where::First | Where::After(_) => {
            let from = match to {
                Where::After(a) => {
                    if !contains(w, list, a)? {
                        return Err(StoreError::Rejected(format!("{a} in another list")));
                    }
                    At::Node(a)
                }
                _ => At::Head,
            };
            let (p, d) = predecessors(w, list, from)?;
            let rank = rank_of(w, list, &p, &d)? + one;
            for level in 0..h {
                let mut pl = link(w, list, p[level], level)?.unwrap_or(NO_LINK);
                let mut mine = Link { prev: p[level], ..NO_LINK };
                match pl.next {
                    Some(nx) => {
                        let mut nl = link_at(w, list, At::Node(nx), level)?;
                        nl.prev = At::Node(x);
                        put_link(w, list, At::Node(nx), level, nl);
                        mine.next = Some(nx);
                        mine.span = pl.span - d[level];
                        if counted {
                            shift_tail(w, list, level, 1)?;
                        }
                    }
                    None => w.put(list.tail_key(level), varints(&[x, rank])),
                }
                pl.next = Some(x);
                pl.span = d[level] + one;
                put_link(w, list, p[level], level, pl);
                put_link(w, list, At::Node(x), level, mine);
            }
            if counted {
                shift_spans(w, list, &p, h, 1)?;
            }
        }
    }
    if counted {
        change_count(w, list, 1)?;
    }
    Ok(())
}

pub fn remove(w: &mut Writes, list: List, x: u64) -> Result<(), StoreError> {
    let Some(l0) = link(w, list, At::Node(x), 0)? else {
        return Err(StoreError::Rejected(format!("{x} not in list")));
    };
    let counted = is_counted(w, list, x)?;
    let (p, d) = predecessors(w, list, l0.prev)?;
    let before = rank_of(w, list, &p, &d)?;
    let h = height(x);
    for level in 0..h {
        let mine = link_at(w, list, At::Node(x), level)?;
        let mut pl = link_at(w, list, p[level], level)?;
        match (mine.next, p[level]) {
            (Some(nx), at) => {
                let mut nl = link_at(w, list, At::Node(nx), level)?;
                nl.prev = at;
                put_link(w, list, At::Node(nx), level, nl);
                pl.next = Some(nx);
                pl.span = d[level] + mine.span;
                put_link(w, list, at, level, pl);
                if counted {
                    shift_tail(w, list, level, -1)?;
                }
            }
            (None, At::Head) => {
                w.del(list.head_key(level));
                w.del(list.tail_key(level));
            }
            (None, At::Node(t)) => {
                pl.next = None;
                pl.span = 0;
                put_link(w, list, At::Node(t), level, pl);
                w.put(list.tail_key(level), varints(&[t, before - d[level]]));
            }
        }
        w.del(list.link_key(x, level));
    }
    if counted {
        shift_spans(w, list, &p, h, -1)?;
        change_count(w, list, -1)?;
    }
    Ok(())
}

/// Counts `x`, a node of the list, or no longer does. It keeps its place.
pub fn set_counted(w: &mut Writes, list: List, x: u64, counted: bool) -> Result<(), StoreError> {
    if is_counted(w, list, x)? == counted {
        return Ok(());
    }
    let by = if counted { 1 } else { -1 };
    let before = link_at(w, list, At::Node(x), 0)?.prev;
    let (p, _) = predecessors(w, list, before)?;
    shift_spans(w, list, &p, 0, by)?;
    change_count(w, list, by)
}

/// Every node in order. Conversions and tests only: reads the whole list.
pub fn all(r: &impl Read, list: List) -> Result<Vec<u64>, StoreError> {
    match first(r, list)? {
        Some(f) => page_from(r, list, f, usize::MAX),
        None => Ok(Vec::new()),
    }
}

/// Groups that hold the tree's openings, ascending.
pub fn root_groups(view: &View, tree: u64) -> Result<Vec<u64>, StoreError> {
    groups(view, &groups_prefix(ROOTS, tree))
}

/// Kinds of the counted relations to `target`, ascending.
pub fn relation_kinds(view: &View, book: u64, target: u64) -> Result<Vec<u64>, StoreError> {
    groups(view, &groups_prefix(RELATIONS + book, target))
}

fn groups(view: &View, p: &[u8]) -> Result<Vec<u64>, StoreError> {
    view.scan(p, &key::prefix_end(p), usize::MAX)?
        .into_iter()
        .map(|(k, _)| {
            let mut at = p.len();
            get_u64(&k, &mut at).ok_or_else(|| bad("group key"))
        })
        .collect()
}

/// The lowest group above `group` (None: the lowest of all) that holds openings of the tree.
pub fn root_group_after(view: &View, tree: u64, group: Option<u64>) -> Result<Option<u64>, StoreError> {
    let p = groups_prefix(ROOTS, tree);
    let start = match group {
        Some(g) => {
            let mut k = p.clone();
            put_u64(&mut k, g + 1);
            k
        }
        None => p.clone(),
    };
    view.scan(&start, &key::prefix_end(&p), 1)?
        .into_iter()
        .next()
        .map(|(k, _)| get_u64(&k, &mut p.len()).ok_or_else(|| bad("group key")))
        .transpose()
}

/// Up to `limit` of the highest groups holding the tree's openings, descending.
pub fn last_root_groups(view: &View, tree: u64, limit: usize) -> Result<Vec<u64>, StoreError> {
    let p = groups_prefix(ROOTS, tree);
    view.scan_vals_rev(&p, &key::prefix_end(&p), limit)?
        .into_iter()
        .map(|(k, _)| {
            let mut at = p.len();
            get_u64(&k, &mut at).ok_or_else(|| bad("group key"))
        })
        .collect()
}

fn groups_prefix(space: u64, id: u64) -> Vec<u8> {
    let mut k = key::of(LIST_GROUPS);
    put_u64(&mut k, space);
    put_u64(&mut k, id);
    k
}
