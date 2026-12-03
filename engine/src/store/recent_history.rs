//! Recent history: the tips of a tree, the messages where its lines of conversation end, from every tab. A tip is a
//! message where a tab is, or a leaf: where a tab's move left from, unless the move went on below it, another tab is
//! still there, or it is an alternative of the message the move split off at that the user didn't write. A leaf's split
//! is the closest common ancestor of where that move left and where it went (none: the tree's root), worked out once,
//! when the move is recorded. A tree's leaves with one split are a group. A message where a tab is is no leaf.
//!
//! Activities are log positions of the records that moved, so later is greater.

use std::collections::{BTreeMap, HashSet};

use super::StoreError;
use super::chat;
use super::derive::{Layer, Out, View};
use super::kinds::{key, parse_varints, varints};
use super::sessions;
use crate::keyspace::val::{Val, get_u64, put_u64};

/// (session, tree) → [where it is (`code`), activity]
pub const LEAF_AT: u64 = 260;
/// (m, session): the tabs at message m
pub const LEAF_AT_BY: u64 = 261;
/// m → [tree, split (`code`), activity]: m is a leaf of its tree
pub const LEAF: u64 = 262;
/// (tree, split, activity, m): a group's leaves
pub const LEAF_ORDER: u64 = 263;
/// m → [activity]: the entry of a message tabs are at, at the latest activity of theirs
pub const AT_ENTRY: u64 = 264;
/// (tree, split) → [the latest activity of its leaves, how many leaves]
pub const LEAF_GROUP: u64 = 265;
/// (tree, activity, kind, x): a tree's entries; x is a group's split, or the message tabs are at
pub const LEAF_RECENT: u64 = 267;
/// (activity, tree, kind, x): every tree's entries
pub const LEAF_ALL: u64 = 268;
/// (tree, activity, b): a tree's bookmarks, by the activity that put each where it is
pub const BOOKMARK_RECENT: u64 = 269;
/// b → [tree, activity]
pub const BOOKMARK_ENTRY: u64 = 270;

const SPACES: std::ops::RangeInclusive<u64> = LEAF_AT..=BOOKMARK_ENTRY;

/// A group sorts after a message tabs are at when both have one activity, so the place a tab is at reads first.
const GROUP: u64 = 0;
const AT: u64 = 1;
/// A bookmark sorts before both in a tree's list: it is listed from an index of its own, merged by activity.
const BOOKMARK: u64 = 2;

/// A place in a tree, or a split: 0 the tree's root, m + 1 message m.
fn code(m: Option<u64>) -> u64 {
    m.map_or(0, |m| m + 1)
}

fn uncode(c: u64) -> Option<u64> {
    c.checked_sub(1)
}

fn bad(what: &str) -> StoreError {
    StoreError::Entry(format!("{what} doesn't decode"))
}

fn get_vals<const N: usize>(view: &View, k: &[u8]) -> Result<Option<[u64; N]>, StoreError> {
    view.get(k)?.map(|b| parse_varints::<N>(&b)).transpose()
}

fn group_key(tree: u64, split: u64) -> Vec<u8> {
    key::ids(LEAF_GROUP, tree, split)
}

fn order_prefix(tree: u64, split: u64) -> Vec<u8> {
    key::ids(LEAF_ORDER, tree, split)
}

fn order_key(tree: u64, split: u64, pos: u64, m: u64) -> Vec<u8> {
    let mut k = order_prefix(tree, split);
    put_u64(&mut k, pos);
    put_u64(&mut k, m);
    k
}

fn recent_key(tree: u64, pos: u64, kind: u64, x: u64) -> Vec<u8> {
    let mut k = key::ids(LEAF_RECENT, tree, pos);
    put_u64(&mut k, kind);
    put_u64(&mut k, x);
    k
}

fn all_key(pos: u64, tree: u64, kind: u64, x: u64) -> Vec<u8> {
    let mut k = key::ids(LEAF_ALL, pos, tree);
    put_u64(&mut k, kind);
    put_u64(&mut k, x);
    k
}

fn entry_put(out: &mut Out, tree: u64, pos: u64, kind: u64, x: u64) {
    out.put(recent_key(tree, pos, kind, x), Vec::new());
    out.put(all_key(pos, tree, kind, x), Vec::new());
}

fn entry_del(out: &mut Out, tree: u64, pos: u64, kind: u64, x: u64) {
    out.del(recent_key(tree, pos, kind, x));
    out.del(all_key(pos, tree, kind, x));
}

/// Writes made one after another, each reading what the ones before it wrote.
struct Steps<'v, 'a> {
    view: &'v View<'a>,
    local: BTreeMap<Vec<u8>, Val>,
}

impl<'v, 'a> Steps<'v, 'a> {
    fn new(view: &'v View<'a>) -> Self {
        Steps {
            view,
            local: BTreeMap::new(),
        }
    }

    fn run<T>(
        &mut self,
        f: impl FnOnce(&View, &mut Out) -> Result<T, StoreError>,
    ) -> Result<T, StoreError> {
        let mut o = Out::default();
        let r = {
            let mut layers = vec![Layer::Sorted(&self.local)];
            layers.extend(self.view.layers.iter().copied());
            let lv = View {
                layers,
                pending: self.view.pending.clone(),
                staged: self.view.staged,
                bulk: self.view.bulk,
                ks: self.view.ks,
                snap: self.view.snap,
                log: self.view.log,
                memo: self.view.memo,
            };
            f(&lv, &mut o)?
        };
        o.apply(&mut self.local);
        Ok(r)
    }

    fn finish(self, out: &mut Out) {
        out.entries.extend(self.local);
    }
}

fn parent(view: &View, m: u64) -> Result<Option<u64>, StoreError> {
    Ok(chat::message_entry(view, m)?.and_then(|(_, p)| p))
}

/// The closest common ancestor of two messages of a tree, each counting as its own; none when they share no message.
/// With the tree's depths known it climbs jump pointers, a step per halving of the depth; while they are being
/// rewritten it walks parents.
pub fn closest_common(view: &View, tree: u64, a: u64, b: u64) -> Result<Option<u64>, StoreError> {
    if a == b {
        return Ok(Some(a));
    }
    if !sessions::depths_pending(view, tree)?
        && let Some(found) = by_jumps(view, a, b)?
    {
        return Ok(found);
    }
    let mut above = HashSet::new();
    let mut cur = Some(a);
    while let Some(c) = cur {
        above.insert(c);
        cur = parent(view, c)?;
    }
    let mut cur = Some(b);
    while let Some(c) = cur {
        if above.contains(&c) {
            return Ok(Some(c));
        }
        cur = parent(view, c)?;
    }
    Ok(None)
}

/// None when a depth or a parent it needs is missing.
#[allow(clippy::option_option)]
fn by_jumps(view: &View, a: u64, b: u64) -> Result<Option<Option<u64>>, StoreError> {
    let (Some((da, ja)), Some((db, jb))) = (
        sessions::depth_jump(view, a)?,
        sessions::depth_jump(view, b)?,
    ) else {
        return Ok(None);
    };
    let d = da.min(db);
    let mut reads = 0;
    let Some((mut u, mut ju)) = sessions::climb(view, a, da, ja, d, &mut reads)? else {
        return Ok(None);
    };
    let Some((mut v, mut jv)) = sessions::climb(view, b, db, jb, d, &mut reads)? else {
        return Ok(None);
    };
    let mut d = d;
    loop {
        if u == v {
            return Ok(Some(Some(u)));
        }
        if d <= 1 {
            return Ok(Some(None));
        }
        match (ju, jv) {
            (Some(x), Some(y)) if x != y => {
                u = x;
                v = y;
                d = sessions::jump_depth(d);
            }
            _ => {
                let (Some(pu), Some(pv)) = (parent(view, u)?, parent(view, v)?) else {
                    return Ok(None);
                };
                u = pu;
                v = pv;
                d -= 1;
            }
        }
        let (Some((_, nu)), Some((_, nv))) = (
            sessions::depth_jump(view, u)?,
            sessions::depth_jump(view, v)?,
        ) else {
            return Ok(None);
        };
        ju = nu;
        jv = nv;
    }
}

/// Where a tab is in a tree, and the activity it got there at.
fn at_of(view: &View, s: u64, tree: u64) -> Result<Option<(Option<u64>, u64)>, StoreError> {
    Ok(get_vals::<2>(view, &key::ids(LEAF_AT, s, tree))?.map(|[p, pos]| (uncode(p), pos)))
}

fn tabs_at(view: &View, m: u64) -> Result<Vec<u64>, StoreError> {
    let p = key::id(LEAF_AT_BY, m);
    view.scan(&p, &key::prefix_end(&p), usize::MAX)?
        .into_iter()
        .map(|(k, _)| {
            let mut at = p.len();
            get_u64(&k, &mut at).ok_or_else(|| bad("a tab index key"))
        })
        .collect()
}

/// Puts the entry of message m at the latest activity of the tabs at it, or takes it away when none is.
fn refresh_at_entry(view: &View, out: &mut Out, tree: u64, m: u64) -> Result<(), StoreError> {
    let mut latest = None;
    for s in tabs_at(view, m)? {
        if let Some((_, pos)) = at_of(view, s, tree)? {
            latest = latest.max(Some(pos));
        }
    }
    let k = key::id(AT_ENTRY, m);
    let old = get_vals::<1>(view, &k)?.map(|[p]| p);
    if old == latest {
        return Ok(());
    }
    if let Some(p) = old {
        entry_del(out, tree, p, AT, m);
    }
    match latest {
        Some(p) => {
            out.put(k, varints(&[p]));
            entry_put(out, tree, p, AT, m);
        }
        None => out.del(k),
    }
    Ok(())
}

fn set_at(
    steps: &mut Steps,
    s: u64,
    tree: u64,
    to: Option<u64>,
    pos: u64,
) -> Result<(), StoreError> {
    let old = steps.run(|v, o| {
        let old = at_of(v, s, tree)?.and_then(|(m, _)| m);
        if let Some(m) = old {
            o.del(key::ids(LEAF_AT_BY, m, s));
        }
        o.put(key::ids(LEAF_AT, s, tree), varints(&[code(to), pos]));
        if let Some(m) = to {
            o.put(key::ids(LEAF_AT_BY, m, s), Vec::new());
        }
        Ok(old)
    })?;
    for m in [old, to].into_iter().flatten() {
        steps.run(|v, o| refresh_at_entry(v, o, tree, m))?;
    }
    Ok(())
}

fn regroup_entry(out: &mut Out, tree: u64, split: u64, from: u64, to: u64) {
    if from != to {
        entry_del(out, tree, from, GROUP, split);
        entry_put(out, tree, to, GROUP, split);
    }
}

fn drop_leaf(view: &View, out: &mut Out, m: u64) -> Result<(), StoreError> {
    let Some([tree, split, pos]) = get_vals::<3>(view, &key::id(LEAF, m))? else {
        return Ok(());
    };
    out.del(key::id(LEAF, m));
    out.del(order_key(tree, split, pos, m));
    let [latest, n] =
        get_vals::<2>(view, &group_key(tree, split))?.ok_or_else(|| bad("a leaf's group"))?;
    if n <= 1 {
        out.del(group_key(tree, split));
        entry_del(out, tree, latest, GROUP, split);
        return Ok(());
    }
    let mut next = latest;
    if pos == latest {
        let p = order_prefix(tree, split);
        for (k, _) in view.scan_vals_rev(&p, &key::prefix_end(&p), 2)? {
            let mut at = p.len();
            let tp = get_u64(&k, &mut at).ok_or_else(|| bad("a leaf order key"))?;
            if get_u64(&k, &mut at).ok_or_else(|| bad("a leaf order key"))? != m {
                next = tp;
                break;
            }
        }
    }
    out.put(group_key(tree, split), varints(&[next, n - 1]));
    regroup_entry(out, tree, split, latest, next);
    Ok(())
}

/// `m` is no leaf yet.
fn add_leaf(
    view: &View,
    out: &mut Out,
    tree: u64,
    m: u64,
    split: u64,
    pos: u64,
) -> Result<(), StoreError> {
    out.put(key::id(LEAF, m), varints(&[tree, split, pos]));
    out.put(order_key(tree, split, pos, m), Vec::new());
    match get_vals::<2>(view, &group_key(tree, split))? {
        Some([latest, n]) => {
            let next = latest.max(pos);
            out.put(group_key(tree, split), varints(&[next, n + 1]));
            regroup_entry(out, tree, split, latest, next);
        }
        None => {
            out.put(group_key(tree, split), varints(&[pos, 1]));
            entry_put(out, tree, pos, GROUP, split);
        }
    }
    Ok(())
}

/// `appended`: when `to` is a message the move's record appends, its parent, as the view doesn't hold it yet.
fn move_tab(
    steps: &mut Steps,
    s: u64,
    tree: u64,
    to: Option<u64>,
    appended: Option<Option<u64>>,
    pos: u64,
) -> Result<(), StoreError> {
    let from = steps.run(|v, _| at_of(v, s, tree))?;
    if let Some((Some(a), _)) = from
        && Some(a) != to
    {
        let ends = steps.run(|v, _| {
            if tabs_at(v, a)?.iter().any(|t| *t != s) {
                return Ok(None);
            }
            let split = match (to, appended) {
                (None, _) | (Some(_), Some(None)) => None,
                (Some(_), Some(Some(p))) => closest_common(v, tree, a, p)?,
                (Some(b), None) => closest_common(v, tree, a, b)?,
            };
            let ends = split != Some(a)
                && (parent(v, a)? != split || super::stats::by_user(v, a)?);
            Ok(ends.then_some(split))
        })?;
        if let Some(split) = ends {
            steps.run(|v, o| drop_leaf(v, o, a))?;
            steps.run(|v, o| add_leaf(v, o, tree, a, code(split), pos))?;
        }
    }
    if let Some(b) = to {
        steps.run(|v, o| drop_leaf(v, o, b))?;
    }
    set_at(steps, s, tree, to, pos)
}

/// A tab's move in a tree, to a message or to the tree's root, by the record at log position `pos`; `appended` as
/// for `move_tab`.
pub fn moved(
    view: &View,
    out: &mut Out,
    s: u64,
    tree: u64,
    to: Option<u64>,
    appended: Option<Option<u64>>,
    pos: u64,
) -> Result<(), StoreError> {
    let mut steps = Steps::new(view);
    move_tab(&mut steps, s, tree, to, appended, pos)?;
    steps.finish(out);
    Ok(())
}

/// Message `m` of `tree` is deleted; a tab at it is at `to` now, keeping its activity, and a group split off at it is
/// split off at `parent`, the message its replies were moved under.
pub fn message_deleted(
    view: &View,
    out: &mut Out,
    tree: u64,
    m: u64,
    parent: Option<u64>,
    to: Option<u64>,
) -> Result<(), StoreError> {
    let mut steps = Steps::new(view);
    steps.run(|v, o| drop_leaf(v, o, m))?;
    for s in tabs_at(view, m)? {
        let Some((_, pos)) = steps.run(|v, _| at_of(v, s, tree))? else {
            continue;
        };
        if let Some(t) = to {
            steps.run(|v, o| drop_leaf(v, o, t))?;
        }
        set_at(&mut steps, s, tree, to, pos)?;
    }
    let p = order_prefix(tree, code(Some(m)));
    let leaves = steps.run(|v, _| {
        v.scan(&p, &key::prefix_end(&p), usize::MAX)?
            .into_iter()
            .map(|(k, _)| {
                let mut at = p.len();
                let pos = get_u64(&k, &mut at).ok_or_else(|| bad("a leaf order key"))?;
                Ok((
                    pos,
                    get_u64(&k, &mut at).ok_or_else(|| bad("a leaf order key"))?,
                ))
            })
            .collect::<Result<Vec<_>, StoreError>>()
    })?;
    for (pos, t) in leaves {
        steps.run(|v, o| drop_leaf(v, o, t))?;
        steps.run(|v, o| add_leaf(v, o, tree, t, code(parent), pos))?;
    }
    steps.finish(out);
    Ok(())
}

/// A tab is gone. Where it was stays a tip: a leaf split off at the message above it, unless another tab is there.
pub fn session_deleted(view: &View, out: &mut Out, s: u64) -> Result<(), StoreError> {
    let p = key::id(LEAF_AT, s);
    let mut steps = Steps::new(view);
    for (k, v) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let mut at = p.len();
        let tree = get_u64(&k, &mut at).ok_or_else(|| bad("a recent history key"))?;
        let [c, pos] = parse_varints::<2>(&v)?;
        steps.run(|_, o| {
            o.del(k.clone());
            if let Some(m) = uncode(c) {
                o.del(key::ids(LEAF_AT_BY, m, s));
            }
            Ok(())
        })?;
        let Some(m) = uncode(c) else {
            continue;
        };
        steps.run(|v, o| refresh_at_entry(v, o, tree, m))?;
        let alone = steps.run(|v, _| Ok(tabs_at(v, m)?.is_empty()))?;
        if alone {
            let split = steps.run(|v, _| parent(v, m))?;
            steps.run(|v, o| add_leaf(v, o, tree, m, code(split), pos))?;
        }
    }
    steps.finish(out);
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Entry {
    /// A message tabs are at, at the latest activity of theirs.
    At { tree: u64, at: u64, activity: u64 },
    /// A group: its latest leaf, the activity it got that at, and how many leaves it has.
    Group {
        tree: u64,
        split: Option<u64>,
        latest: u64,
        activity: u64,
        leaves: u64,
    },
}

fn entry_of(
    view: &View,
    tree: u64,
    activity: u64,
    kind: u64,
    x: u64,
) -> Result<Option<Entry>, StoreError> {
    if kind == AT {
        return Ok(Some(Entry::At {
            tree,
            at: x,
            activity,
        }));
    }
    let Some([_, leaves]) = get_vals::<2>(view, &group_key(tree, x))? else {
        return Ok(None);
    };
    let p = order_prefix(tree, x);
    let Some((k, _)) = view
        .scan_vals_rev(&p, &key::prefix_end(&p), 1)?
        .into_iter()
        .next()
    else {
        return Ok(None);
    };
    let mut at = p.len();
    let activity = get_u64(&k, &mut at).ok_or_else(|| bad("a leaf order key"))?;
    let latest = get_u64(&k, &mut at).ok_or_else(|| bad("a leaf order key"))?;
    Ok(Some(Entry::Group {
        tree,
        split: uncode(x),
        latest,
        activity,
        leaves,
    }))
}

/// A page of entries, the latest activity first: one tree's, or with `tree` none every tree's. Each comes with the
/// cursor to read the entries after it from (`before`).
pub fn entries(
    view: &View,
    tree: Option<u64>,
    before: Option<&[u8]>,
    limit: usize,
) -> Result<Vec<(Vec<u8>, Entry)>, StoreError> {
    let p = match tree {
        Some(t) => key::id(LEAF_RECENT, t),
        None => key::of(LEAF_ALL),
    };
    let end = match before {
        Some(b) if b.starts_with(&p) && b.len() > p.len() => b.to_vec(),
        Some(_) => {
            return Err(StoreError::Rejected(
                "a recent history cursor of another list".into(),
            ));
        }
        None => key::prefix_end(&p),
    };
    let mut out = Vec::new();
    for (k, _) in view.scan_vals_rev(&p, &end, limit)? {
        let mut at = p.len();
        let mut next = || get_u64(&k, &mut at).ok_or_else(|| bad("a recent history key"));
        let (t, activity) = match tree {
            Some(t) => (t, next()?),
            None => {
                let activity = next()?;
                (next()?, activity)
            }
        };
        let (kind, x) = (next()?, next()?);
        if let Some(e) = entry_of(view, t, activity, kind, x)? {
            out.push((k, e));
        }
    }
    Ok(out)
}

/// A page of a group's leaves, the latest activity first, each with its activity and the cursor to read the leaves after
/// it from.
pub fn group_leaves(
    view: &View,
    tree: u64,
    split: Option<u64>,
    before: Option<&[u8]>,
    limit: usize,
) -> Result<Vec<(Vec<u8>, u64, u64)>, StoreError> {
    let p = order_prefix(tree, code(split));
    let end = match before {
        Some(b) if b.starts_with(&p) && b.len() > p.len() => b.to_vec(),
        Some(_) => return Err(StoreError::Rejected("a leaf cursor of another group".into())),
        None => key::prefix_end(&p),
    };
    view.scan_vals_rev(&p, &end, limit)?
        .into_iter()
        .map(|(k, _)| {
            let mut at = p.len();
            let pos = get_u64(&k, &mut at).ok_or_else(|| bad("a leaf order key"))?;
            let m = get_u64(&k, &mut at).ok_or_else(|| bad("a leaf order key"))?;
            Ok((k, m, pos))
        })
        .collect()
}

fn bookmark_key(tree: u64, pos: u64, b: u64) -> Vec<u8> {
    let mut k = key::ids(BOOKMARK_RECENT, tree, pos);
    put_u64(&mut k, b);
    k
}

/// Bookmark `b` of `tree` is put where it is by the record at log position `pos`.
pub fn bookmark_placed(view: &View, out: &mut Out, b: u64, tree: u64, pos: u64) -> Result<(), StoreError> {
    bookmark_gone(view, out, b)?;
    out.put(key::id(BOOKMARK_ENTRY, b), varints(&[tree, pos]));
    out.put(bookmark_key(tree, pos, b), Vec::new());
    Ok(())
}

pub fn bookmark_gone(view: &View, out: &mut Out, b: u64) -> Result<(), StoreError> {
    if let Some([tree, pos]) = get_vals::<2>(view, &key::id(BOOKMARK_ENTRY, b))? {
        out.del(key::id(BOOKMARK_ENTRY, b));
        out.del(bookmark_key(tree, pos, b));
    }
    Ok(())
}

/// What a tree's list shows: a tip, or a bookmark at a message no tip shows (at none: the tree's root).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Listed {
    Tip(Entry),
    Bookmark {
        bookmark: u64,
        at: Option<u64>,
        activity: u64,
    },
}

/// Where a listed row is in its list's order: (activity, kind, its message, split or bookmark); later is greater.
pub type ListKey = (u64, u64, u64);

impl Listed {
    pub fn key(&self) -> ListKey {
        match *self {
            Listed::Tip(Entry::At { at, activity, .. }) => (activity, AT, at),
            Listed::Tip(Entry::Group { split, activity, .. }) => (activity, GROUP, code(split)),
            Listed::Bookmark {
                bookmark, activity, ..
            } => (activity, BOOKMARK, bookmark),
        }
    }

    /// The message the row shows.
    pub fn at(&self) -> Option<u64> {
        match *self {
            Listed::Tip(Entry::At { at, .. }) => Some(at),
            Listed::Tip(Entry::Group { latest, .. }) => Some(latest),
            Listed::Bookmark { at, .. } => at,
        }
    }
}

/// Whether message m is a tip: tabs are at it, or it is a leaf.
pub fn is_tip(view: &View, m: u64) -> Result<bool, StoreError> {
    Ok(view.get(&key::id(AT_ENTRY, m))?.is_some() || view.get(&key::id(LEAF, m))?.is_some())
}

/// Whether a tip shows message m: tabs are at it, or it is the latest leaf of its group.
fn tip_shows(view: &View, m: u64) -> Result<bool, StoreError> {
    if view.get(&key::id(AT_ENTRY, m))?.is_some() {
        return Ok(true);
    }
    let Some([tree, split, _]) = get_vals::<3>(view, &key::id(LEAF, m))? else {
        return Ok(false);
    };
    let p = order_prefix(tree, split);
    let Some((k, _)) = view
        .scan_vals_rev(&p, &key::prefix_end(&p), 1)?
        .into_iter()
        .next()
    else {
        return Ok(false);
    };
    let mut at = p.len();
    get_u64(&k, &mut at).ok_or_else(|| bad("a leaf order key"))?;
    Ok(get_u64(&k, &mut at).ok_or_else(|| bad("a leaf order key"))? == m)
}

/// Up to `limit` rows of a tree's list, its tips and the bookmarks at messages no tip shows, the latest activity
/// first, after the row at `after`. Bookmarks-only queries read every bookmark from its own index.
pub fn listed(
    view: &View,
    tree: u64,
    after: Option<ListKey>,
    limit: usize,
    bookmarks_only: bool,
) -> Result<Vec<Listed>, StoreError> {
    const BATCH: usize = 64;
    let tp = key::id(LEAF_RECENT, tree);
    let bp = key::id(BOOKMARK_RECENT, tree);
    let (mut tip_end, mut bookmark_end) = match after {
        None => (key::prefix_end(&tp), key::prefix_end(&bp)),
        Some((a, BOOKMARK, b)) => (recent_key(tree, a, BOOKMARK, 0), bookmark_key(tree, a, b)),
        Some((a, kind, x)) => (recent_key(tree, a, kind, x), key::ids(BOOKMARK_RECENT, tree, a)),
    };
    let (mut tips, mut bookmarks) = (
        std::collections::VecDeque::new(),
        std::collections::VecDeque::new(),
    );
    let (mut tips_done, mut bookmarks_done) = (bookmarks_only, false);
    let mut out = Vec::new();
    while out.len() < limit {
        if tips.is_empty() && !tips_done {
            let batch = view.scan_vals_rev(&tp, &tip_end, BATCH)?;
            tips_done = batch.len() < BATCH;
            for (k, _) in batch {
                let mut at = tp.len();
                let mut next = || get_u64(&k, &mut at).ok_or_else(|| bad("a recent history key"));
                let (activity, kind, x) = (next()?, next()?, next()?);
                if let Some(e) = entry_of(view, tree, activity, kind, x)? {
                    tips.push_back(Listed::Tip(e));
                }
                tip_end = k;
            }
            continue;
        }
        if bookmarks.is_empty() && !bookmarks_done {
            let batch = view.scan_vals_rev(&bp, &bookmark_end, BATCH)?;
            bookmarks_done = batch.len() < BATCH;
            for (k, _) in batch {
                let mut at = bp.len();
                let mut next = || get_u64(&k, &mut at).ok_or_else(|| bad("a bookmark list key"));
                let (activity, b) = (next()?, next()?);
                bookmarks.push_back(Listed::Bookmark {
                    bookmark: b,
                    at: chat::bookmark_at(view, b)?,
                    activity,
                });
                bookmark_end = k;
            }
            continue;
        }
        let take_tip = match (tips.front(), bookmarks.front()) {
            (None, None) => break,
            (Some(_), None) => true,
            (None, Some(_)) => false,
            (Some(t), Some(b)) => t.key() > b.key(),
        };
        let row = if take_tip { tips.pop_front() } else { bookmarks.pop_front() };
        let Some(row) = row else { break };
        if !bookmarks_only
            && let Listed::Bookmark { at: Some(m), .. } = row
            && tip_shows(view, m)?
        {
            continue;
        }
        out.push(row);
    }
    Ok(out)
}

/// The build state: [VERSION] when built, [VERSION, phase, cursor...] while building.
pub const BUILT: u64 = 271;
/// What the indexes are built by; a store built by another is built again.
const VERSION: u8 = 1;
/// Indexes of an earlier version's chats (a session's current chat, its conversation's name, the conversations'
/// order and the chats by name), emptied by the build.
const RETIRED: [u64; 5] = [166, 167, 175, 198, 199];

const CLEAR: u8 = 0;
const REPLAY: u8 = 1;
const SETTLE: u8 = 2;
const MARKS: u8 = 3;
const RETIRE: u8 = 4;

fn state(phase: u8, k: &[u8]) -> Vec<u8> {
    let mut s = vec![phase];
    s.extend_from_slice(k);
    s
}

/// The first key after `k`.
fn after(k: &[u8]) -> Vec<u8> {
    let mut a = k.to_vec();
    a.push(0);
    a
}

/// One step of building recent history, resumable: run at open until it is built by this version. Writes alongside it
/// keep it as they go, so it runs before requests.
pub fn build_step(view: &View, out: &mut Out, batch: usize) -> Result<bool, StoreError> {
    let k = key::of(BUILT);
    let from = match view.get(&k)? {
        Some(v) if v.first() == Some(&VERSION) && v.len() == 1 => return Ok(false),
        Some(v) if v.first() == Some(&VERSION) => Some(v[1..].to_vec()),
        _ => None,
    };
    let next = build_from(view, out, from.as_deref(), batch)?;
    let mut state = vec![VERSION];
    let more = next.is_some();
    state.extend(next.unwrap_or_default());
    out.put(k, state);
    Ok(more)
}

/// The steps of the build: it empties the retired indexes and its own, replays every tab's moves in their order, puts
/// each tab where it is in each tree, then lists each bookmark at the latest record that put it where it is; a step
/// does at most `batch` keys, moves or bookmarks. `from`: the state the step before returned; none to start. Returns
/// the state to go on from, none when done.
fn build_from(
    view: &View,
    out: &mut Out,
    from: Option<&[u8]>,
    batch: usize,
) -> Result<Option<Vec<u8>>, StoreError> {
    let (phase, cursor) = match from {
        None => (RETIRE, key::of(RETIRED[0])),
        Some([p, rest @ ..]) if *p <= RETIRE => (*p, rest.to_vec()),
        Some(_) => return Err(bad("a recent history build state")),
    };
    match phase {
        RETIRE => {
            let mut at = 0;
            let space = get_u64(&cursor, &mut at).ok_or_else(|| bad("a build state"))?;
            let found = view.scan(&cursor, &key::prefix_end(&key::of(space)), batch)?;
            let full = found.len() == batch;
            let last = found.last().map(|(k, _)| k.clone());
            for (k, _) in found {
                out.del(k);
            }
            Ok(Some(match (full, last) {
                (true, Some(k)) => state(RETIRE, &after(&k)),
                _ => match RETIRED.iter().position(|s| *s == space).and_then(|i| RETIRED.get(i + 1)) {
                    Some(next) => state(RETIRE, &key::of(*next)),
                    None => state(CLEAR, &key::of(*SPACES.start())),
                },
            }))
        }
        CLEAR => {
            let end = key::of(SPACES.end() + 1);
            let found = view.scan(&cursor, &end, batch)?;
            let full = found.len() == batch;
            let last = found.last().map(|(k, _)| k.clone());
            for (k, _) in found {
                out.del(k);
            }
            Ok(Some(match (full, last) {
                (true, Some(k)) => state(CLEAR, &after(&k)),
                _ => state(REPLAY, &key::of(sessions::HISTORY)),
            }))
        }
        REPLAY => {
            let hp = key::of(sessions::HISTORY);
            let found = view.scan(&cursor, &key::prefix_end(&hp), batch)?;
            let full = found.len() == batch;
            let mut steps = Steps::new(view);
            let mut last = None;
            for (k, v) in found {
                let mut at = hp.len();
                let s = get_u64(&k, &mut at).ok_or_else(|| bad("a history key"))?;
                let [t, deleted, rp, _] = parse_varints::<4>(&v)?;
                last = Some(k);
                if deleted == 1 || !chat::is_session(view, s)? {
                    continue;
                }
                let (tree, to, pos) = match sessions::Target::of(t) {
                    sessions::Target::Message(m) => {
                        let Some(l) = chat::message_loc(view, m)? else {
                            continue;
                        };
                        (
                            sessions::tree_of(view, m)?,
                            Some(m),
                            rp.checked_sub(1).unwrap_or(l.pos),
                        )
                    }
                    sessions::Target::Root(tree) => {
                        let Some(pos) = rp.checked_sub(1) else {
                            continue;
                        };
                        (tree, None, pos)
                    }
                };
                move_tab(&mut steps, s, tree, to, None, pos)?;
            }
            steps.finish(out);
            Ok(Some(match (full, last) {
                (true, Some(k)) => state(REPLAY, &after(&k)),
                _ => state(SETTLE, &key::of(sessions::SESSION_TREE)),
            }))
        }
        SETTLE => {
            let tp = key::of(sessions::SESSION_TREE);
            let found = view.scan(&cursor, &key::prefix_end(&tp), batch)?;
            let full = found.len() == batch;
            let mut steps = Steps::new(view);
            let mut last = None;
            for (k, v) in found {
                let mut at = tp.len();
                let s = get_u64(&k, &mut at).ok_or_else(|| bad("a session tree key"))?;
                let tree = get_u64(&k, &mut at).ok_or_else(|| bad("a session tree key"))?;
                last = Some(k);
                let (Some(m), _) = sessions::parse_session_tree(&v)? else {
                    continue;
                };
                let Some((now, pos)) = steps.run(|v, _| at_of(v, s, tree))? else {
                    continue;
                };
                if now != Some(m) {
                    move_tab(&mut steps, s, tree, Some(m), None, pos)?;
                }
            }
            steps.finish(out);
            Ok(Some(match (full, last) {
                (true, Some(k)) => state(SETTLE, &after(&k)),
                _ => state(MARKS, &key::of(key::TREE_BOOKMARK)),
            }))
        }
        _ => {
            let tp = key::of(key::TREE_BOOKMARK);
            let found = view.scan(&cursor, &key::prefix_end(&tp), batch)?;
            let full = found.len() == batch;
            let mut last = None;
            for (k, _) in found {
                let mut at = tp.len();
                let tree = get_u64(&k, &mut at).ok_or_else(|| bad("a tree bookmark key"))?;
                let b = get_u64(&k, &mut at).ok_or_else(|| bad("a tree bookmark key"))?;
                last = Some(k);
                let mut pos = None;
                for space in [key::POSITION, key::POSITION_MOVE] {
                    if let Some(v) = view.get(&key::id(space, b))? {
                        pos = pos.max(Some(super::kinds::parse_loc(&v)?.pos));
                    }
                }
                if let Some(m) = chat::bookmark_at(view, b)?
                    && let Some(l) = chat::message_loc(view, m)?
                {
                    pos = pos.max(Some(l.pos));
                }
                if let Some(pos) = pos {
                    out.put(key::id(BOOKMARK_ENTRY, b), varints(&[tree, pos]));
                    out.put(bookmark_key(tree, pos, b), Vec::new());
                }
            }
            Ok(match (full, last) {
                (true, Some(k)) => Some(state(MARKS, &after(&k))),
                _ => None,
            })
        }
    }
}
