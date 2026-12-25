//! Recent history: a tree's tips (where its conversation lines end), across all tabs.
//!
//! A tip is a message a tab is at, or a leaf. A leaf is where a tab moved away from, except when the move went
//! further below it, another tab is still there, or it is a non-user alternative of the message the move split off
//! at. A message a tab is at is never a leaf. A leaf's split is the closest common ancestor of the move's source and
//! destination (None: the tree's root), computed once when the move is recorded. Leaves with the same split form a
//! group.
//!
//! An activity is the log position of the moving record, so later activities are greater.

use std::collections::{BTreeMap, HashSet};

use super::StoreError;
use super::chat;
use super::derive::{Out, Steps, View};
use super::kinds::{get_vals, key, parse_varints, varints};
use super::sessions;
use crate::keyspace::val::{get_u64, put_u64};

/// (session, tree) → [position (`code`), activity]
pub const LEAF_AT: u64 = 260;
/// (m, session): tabs at message m
pub const LEAF_AT_BY: u64 = 261;
/// m → [tree, split (`code`), activity], for each leaf m
pub const LEAF: u64 = 262;
/// (tree, split, activity, m): leaves of a group
pub const LEAF_ORDER: u64 = 263;
/// m → [activity]: message tabs are at, with the latest of their activities
pub const AT_ENTRY: u64 = 264;
/// (tree, split) → [latest leaf activity, leaf count]
pub const LEAF_GROUP: u64 = 265;
/// (tree, activity, kind, x): a tree's entries; x is a group's split or the message tabs are at
pub const LEAF_RECENT: u64 = 267;
/// (activity, tree, kind, x): every tree's entries
pub const LEAF_ALL: u64 = 268;
/// (tree, activity, b): a tree's bookmarks, by the activity that last placed each
pub const BOOKMARK_RECENT: u64 = 269;
/// b → [tree, activity]
pub const BOOKMARK_ENTRY: u64 = 270;

/// Kind order at equal activity. Lists read latest first, so a tab's message (`AT`) reads before a group.
const GROUP: u64 = 0;
const AT: u64 = 1;
/// Reads before both at equal activity; bookmarks come from their own index, merged by activity.
const BOOKMARK: u64 = 2;

/// Encodes a position or split: 0 for the tree's root, `m + 1` for message m.
fn code(m: Option<u64>) -> u64 {
    m.map_or(0, |m| m + 1)
}

fn uncode(c: u64) -> Option<u64> {
    c.checked_sub(1)
}

fn bad(what: &str) -> StoreError {
    StoreError::Entry(format!("bad {what}"))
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

fn parent(view: &View, m: u64) -> Result<Option<u64>, StoreError> {
    Ok(chat::message_entry(view, m)?.and_then(|(_, p)| p))
}

/// Closest common ancestor of `a` and `b` (a message is its own ancestor); None if they share none. Uses jump
/// pointers (O(log depth)) when the tree's depths are current, else walks parents.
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

/// None if a needed depth or parent is missing.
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

/// `(position, activity)` of session `s` in `tree`.
fn at_of(view: &View, s: u64, tree: u64) -> Result<Option<(Option<u64>, u64)>, StoreError> {
    Ok(get_vals::<2>(view, &key::ids(LEAF_AT, s, tree))?.map(|[p, pos]| (uncode(p), pos)))
}

fn tabs_at(view: &View, m: u64) -> Result<Vec<u64>, StoreError> {
    let p = key::id(LEAF_AT_BY, m);
    view.scan(&p, &key::prefix_end(&p), usize::MAX)?
        .into_iter()
        .map(|(k, _)| {
            let mut at = p.len();
            get_u64(&k, &mut at).ok_or_else(|| bad("tab index key"))
        })
        .collect()
}

/// Sets m's `AT_ENTRY` to the latest activity of the tabs at it, or removes it if none are. In the bin it has none:
/// `tip_shown` sets it.
fn refresh_at_entry(view: &View, out: &mut Out, tree: u64, m: u64) -> Result<(), StoreError> {
    let mut latest = None;
    for s in tabs_at(view, m)? {
        if let Some((_, pos)) = at_of(view, s, tree)? {
            latest = latest.max(Some(pos));
        }
    }
    if latest.is_some() && super::hidden_lines::is_marked(view, m)? && super::hidden_lines::is_hidden(view, tree, m)? {
        latest = None;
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
        get_vals::<2>(view, &group_key(tree, split))?.ok_or_else(|| bad("leaf group"))?;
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
            let tp = get_u64(&k, &mut at).ok_or_else(|| bad("leaf order key"))?;
            if get_u64(&k, &mut at).ok_or_else(|| bad("leaf order key"))? != m {
                next = tp;
                break;
            }
        }
    }
    out.put(group_key(tree, split), varints(&[next, n - 1]));
    regroup_entry(out, tree, split, latest, next);
    Ok(())
}

fn tab_comes(steps: &mut Steps, m: u64) -> Result<(), StoreError> {
    steps.run(|v, o| drop_leaf(v, o, m))?;
    steps.run(|v, o| super::hidden_lines::tab_came(v, o, m))
}

/// `m` must not be a leaf yet.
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

/// `appended`: the parent of `to` when the move's record appends `to`, since the view doesn't have it yet.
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
        tab_comes(steps, b)?;
    }
    set_at(steps, s, tree, to, pos)
}

/// Session `s` moved to `to` (None: the tree's root) by the record at log position `pos`; `appended` as in
/// `move_tab`.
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

/// Session `s` is at `to`, wherever it was.
pub fn placed(view: &View, out: &mut Out, s: u64, tree: u64, to: Option<u64>, pos: u64) -> Result<(), StoreError> {
    let mut steps = Steps::new(view);
    if let Some(m) = to {
        tab_comes(&mut steps, m)?;
    }
    set_at(&mut steps, s, tree, to, pos)?;
    steps.finish(out);
    Ok(())
}

/// `m` is a leaf split at `split`, unless a tab is at it.
pub fn leaf_placed(
    view: &View,
    out: &mut Out,
    tree: u64,
    m: u64,
    split: Option<u64>,
    pos: u64,
) -> Result<(), StoreError> {
    if view.get(&key::id(AT_ENTRY, m))?.is_some() {
        return Ok(());
    }
    let mut steps = Steps::new(view);
    steps.run(|v, o| drop_leaf(v, o, m))?;
    steps.run(|v, o| add_leaf(v, o, tree, m, code(split), pos))?;
    steps.finish(out);
    Ok(())
}

/// Message `m` was deleted. Tabs at it move to `to`, keeping their activity; groups split at `m` are re-split at
/// `parent`, where its replies were moved.
pub fn message_deleted(
    view: &View,
    out: &mut Out,
    tree: u64,
    m: u64,
    parent: Option<u64>,
    to: Option<u64>,
) -> Result<(), StoreError> {
    let to = match to {
        Some(t) if super::hidden_lines::is_hidden(view, tree, t)? => None,
        to => to,
    };
    let mut steps = Steps::new(view);
    steps.run(|v, o| drop_leaf(v, o, m))?;
    for s in tabs_at(view, m)? {
        let Some((_, pos)) = steps.run(|v, _| at_of(v, s, tree))? else {
            continue;
        };
        if let Some(t) = to {
            tab_comes(&mut steps, t)?;
        }
        set_at(&mut steps, s, tree, to, pos)?;
    }
    let p = order_prefix(tree, code(Some(m)));
    let leaves = steps.run(|v, _| {
        v.scan(&p, &key::prefix_end(&p), usize::MAX)?
            .into_iter()
            .map(|(k, _)| {
                let mut at = p.len();
                let pos = get_u64(&k, &mut at).ok_or_else(|| bad("leaf order key"))?;
                Ok((
                    pos,
                    get_u64(&k, &mut at).ok_or_else(|| bad("leaf order key"))?,
                ))
            })
            .collect::<Result<Vec<_>, StoreError>>()
    })?;
    for (pos, t) in leaves {
        steps.run(|v, o| drop_leaf(v, o, t))?;
        steps.run(|v, o| add_leaf(v, o, tree, t, code(parent), pos))?;
    }
    steps.run(|v, o| super::hidden_lines::split_gone(v, o, m, code(parent)))?;
    steps.finish(out);
    Ok(())
}

/// Session `s` was deleted. Its position stays a tip: a leaf split at its parent, unless another tab is there.
pub fn session_deleted(view: &View, out: &mut Out, s: u64) -> Result<(), StoreError> {
    let p = key::id(LEAF_AT, s);
    let mut steps = Steps::new(view);
    for (k, v) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let mut at = p.len();
        let tree = get_u64(&k, &mut at).ok_or_else(|| bad("recent history key"))?;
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
            steps.run(|v, o| {
                let split = code(parent(v, m)?);
                if super::hidden_lines::tab_gone(v, o, m, split, pos)? {
                    return Ok(());
                }
                add_leaf(v, o, tree, m, split, pos)
            })?;
        }
    }
    steps.finish(out);
    Ok(())
}

/// The tabs of `left` (each with the message of `tree` it is at) go to `to`, since those messages go to the bin. They keep
/// their activity, and where they were stay tips.
pub fn tabs_left(view: &View, out: &mut Out, tree: u64, left: &[(u64, u64)], to: Option<u64>) -> Result<(), StoreError> {
    let mut steps = Steps::new(view);
    let mut tips: BTreeMap<u64, u64> = BTreeMap::new();
    if let Some(t) = to.filter(|_| !left.is_empty()) {
        tab_comes(&mut steps, t)?;
    }
    for (s, m) in left {
        let Some((_, pos)) = steps.run(|v, _| at_of(v, *s, tree))? else { continue };
        let latest = tips.entry(*m).or_insert(pos);
        *latest = pos.max(*latest);
        set_at(&mut steps, *s, tree, to, pos)?;
    }
    for (m, pos) in tips {
        steps.run(|v, o| {
            let split = code(parent(v, m)?);
            if super::hidden_lines::tab_gone(v, o, m, split, pos)? {
                return Ok(());
            }
            add_leaf(v, o, tree, m, split, pos)
        })?;
    }
    steps.finish(out);
    Ok(())
}

/// Tabs of `tree` and the messages they are at.
pub fn tabs_in(view: &View, tree: u64) -> Result<Vec<(u64, u64)>, StoreError> {
    let mut out = Vec::new();
    for (which, s) in sessions::remembered_in(view, tree)? {
        if which == 0
            && let Some((Some(m), _)) = at_of(view, s, tree)?
        {
            out.push((s, m));
        }
    }
    Ok(out)
}

/// Message `m` is in the bin: it is no longer listed. Tabs in a whole history that goes there stay where they are. Returns
/// the split (`code`) and activity to give `tip_shown` if it was a leaf.
pub fn tip_hidden(view: &View, out: &mut Out, tree: u64, m: u64) -> Result<Option<(u64, u64)>, StoreError> {
    if let Some([pos]) = get_vals::<1>(view, &key::id(AT_ENTRY, m))? {
        out.del(key::id(AT_ENTRY, m));
        entry_del(out, tree, pos, AT, m);
    }
    let leaf = get_vals::<3>(view, &key::id(LEAF, m))?.map(|[_, split, pos]| (split, pos));
    drop_leaf(view, out, m)?;
    Ok(leaf)
}

/// Message `m` is back from the bin, where it was `leaf` (`tip_hidden`).
pub fn tip_shown(
    view: &View,
    out: &mut Out,
    tree: u64,
    m: u64,
    leaf: Option<(u64, u64)>,
) -> Result<(), StoreError> {
    refresh_at_entry(view, out, tree, m)?;
    let Some((split, pos)) = leaf else {
        return Ok(());
    };
    if !tabs_at(view, m)?.is_empty() || view.get(&key::id(LEAF, m))?.is_some() {
        return Ok(());
    }
    add_leaf(view, out, tree, m, split, pos)
}

/// The rows of a history that is gone, of tabs that were at its start.
pub fn history_deleted(out: &mut Out, tree: u64, s: u64) {
    out.del(key::ids(LEAF_AT, s, tree));
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Entry {
    /// A message tabs are at, with their latest activity.
    At { tree: u64, at: u64, activity: u64 },
    /// A group: its latest leaf, that leaf's activity, and the leaf count.
    Group {
        tree: u64,
        split: Option<u64>,
        latest: u64,
        activity: u64,
        leaves: u64,
    },
}

impl Entry {
    fn at(self) -> u64 {
        match self {
            Entry::At { at, .. } => at,
            Entry::Group { latest, .. } => latest,
        }
    }
}

/// Whether `m` is in the bin but may still be listed, since the background hasn't got to it.
fn fading(view: &View, tree: u64, m: Option<u64>) -> Result<bool, StoreError> {
    match m {
        Some(m) if super::hidden_lines::settling(view, tree)? => super::hidden_lines::is_hidden(view, tree, m),
        _ => Ok(false),
    }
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
    let activity = get_u64(&k, &mut at).ok_or_else(|| bad("leaf order key"))?;
    let latest = get_u64(&k, &mut at).ok_or_else(|| bad("leaf order key"))?;
    Ok(Some(Entry::Group {
        tree,
        split: uncode(x),
        latest,
        activity,
        leaves,
    }))
}

/// A page of entries, latest activity first, for `tree` (None: all trees). Each entry comes with its cursor, to pass
/// as `before` for the next page.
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
                "recent history cursor from another list".into(),
            ));
        }
        None => key::prefix_end(&p),
    };
    let mut out = Vec::new();
    for (k, _) in view.scan_vals_rev(&p, &end, limit)? {
        let mut at = p.len();
        let mut next = || get_u64(&k, &mut at).ok_or_else(|| bad("recent history key"));
        let (t, activity) = match tree {
            Some(t) => (t, next()?),
            None => {
                let activity = next()?;
                (next()?, activity)
            }
        };
        let (kind, x) = (next()?, next()?);
        if let Some(e) = entry_of(view, t, activity, kind, x)?
            && !fading(view, t, Some(e.at()))?
        {
            out.push((k, e));
        }
    }
    Ok(out)
}

/// A page of a group's leaves, latest activity first, each with its activity and cursor for the next page.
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
            let pos = get_u64(&k, &mut at).ok_or_else(|| bad("leaf order key"))?;
            let m = get_u64(&k, &mut at).ok_or_else(|| bad("leaf order key"))?;
            Ok((k, m, pos))
        })
        .collect()
}

fn bookmark_key(tree: u64, pos: u64, b: u64) -> Vec<u8> {
    let mut k = key::ids(BOOKMARK_RECENT, tree, pos);
    put_u64(&mut k, b);
    k
}

/// Bookmark `b` of `tree` was placed by the record at log position `pos`.
pub fn bookmark_placed(view: &View, out: &mut Out, b: u64, tree: u64, pos: u64) -> Result<(), StoreError> {
    bookmark_gone(view, out, b)?;
    out.put(key::id(BOOKMARK_ENTRY, b), varints(&[tree, pos]));
    out.put(bookmark_key(tree, pos, b), Vec::new());
    Ok(())
}

pub fn bookmark_list_key(view: &View, b: u64) -> Result<Option<Vec<u8>>, StoreError> {
    Ok(get_vals::<2>(view, &key::id(BOOKMARK_ENTRY, b))?.map(|[tree, pos]| bookmark_key(tree, pos, b)))
}

pub fn bookmark_gone(view: &View, out: &mut Out, b: u64) -> Result<(), StoreError> {
    if let Some([tree, pos]) = get_vals::<2>(view, &key::id(BOOKMARK_ENTRY, b))? {
        out.del(key::id(BOOKMARK_ENTRY, b));
        out.del(bookmark_key(tree, pos, b));
    }
    Ok(())
}

/// A row of a tree's list: a tip, or a bookmark at a message no tip shows (`at` None: the tree's root).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Listed {
    Tip(Entry),
    Bookmark {
        bookmark: u64,
        at: Option<u64>,
        activity: u64,
    },
}

/// Sort key of a row: (activity, kind, message/split/bookmark); later rows are greater.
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

    pub fn at(&self) -> Option<u64> {
        match *self {
            Listed::Tip(Entry::At { at, .. }) => Some(at),
            Listed::Tip(Entry::Group { latest, .. }) => Some(latest),
            Listed::Bookmark { at, .. } => at,
        }
    }
}

/// Whether tabs are at m or m is a leaf.
pub fn is_tip(view: &View, m: u64) -> Result<bool, StoreError> {
    Ok(view.get(&key::id(AT_ENTRY, m))?.is_some() || view.get(&key::id(LEAF, m))?.is_some())
}

/// `(history, activity)` of tip `m`.
pub fn tip_of(view: &View, m: u64) -> Result<Option<(u64, u64)>, StoreError> {
    if let Some([pos]) = get_vals::<1>(view, &key::id(AT_ENTRY, m))? {
        return Ok(Some((chat::owner_of(view, m)?, pos)));
    }
    Ok(get_vals::<3>(view, &key::id(LEAF, m))?.map(|[tree, _, pos]| (tree, pos)))
}

/// `(history, activity, message)` of bookmark `b` (no message: at the start) if it is listed.
pub fn listed_bookmark(view: &View, b: u64) -> Result<Option<(u64, u64, Option<u64>)>, StoreError> {
    match get_vals::<2>(view, &key::id(BOOKMARK_ENTRY, b))? {
        Some([tree, pos]) => Ok(Some((tree, pos, chat::bookmark_at(view, b)?))),
        None => Ok(None),
    }
}

/// `tree`'s bookmarks, each with its message (None: at the start).
pub fn bookmarks_of(view: &View, tree: u64) -> Result<Vec<(u64, Option<u64>)>, StoreError> {
    let p = key::id(BOOKMARK_RECENT, tree);
    let mut out = Vec::new();
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let mut at = p.len();
        get_u64(&k, &mut at).ok_or_else(|| bad("bookmark list key"))?;
        let b = get_u64(&k, &mut at).ok_or_else(|| bad("bookmark list key"))?;
        out.push((b, chat::bookmark_at(view, b)?));
    }
    Ok(out)
}

/// Where `tree`'s tips and bookmarks are (None: the start).
pub fn ends(view: &View, tree: u64) -> Result<std::collections::BTreeSet<Option<u64>>, StoreError> {
    let mut out = std::collections::BTreeSet::new();
    let last = |k: &[u8], mut at: usize, n: usize| -> Result<Vec<u64>, StoreError> {
        (0..n).map(|_| get_u64(k, &mut at).ok_or_else(|| bad("list key"))).collect()
    };
    let p = key::id(LEAF_ORDER, tree);
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        out.insert(Some(last(&k, p.len(), 3)?[2]));
    }
    let p = key::id(LEAF_RECENT, tree);
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        if let [_, AT, m] = last(&k, p.len(), 3)?[..] {
            out.insert(Some(m));
        }
    }
    out.extend(bookmarks_of(view, tree)?.into_iter().map(|(_, m)| m));
    Ok(out)
}

/// Whether tabs are at m or m is its group's latest leaf.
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
    get_u64(&k, &mut at).ok_or_else(|| bad("leaf order key"))?;
    Ok(get_u64(&k, &mut at).ok_or_else(|| bad("leaf order key"))? == m)
}

/// Up to `limit` rows after `after`, latest activity first: tips, plus bookmarks at messages no tip shows.
/// `bookmarks_only` reads every bookmark from its own index.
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
                let mut next = || get_u64(&k, &mut at).ok_or_else(|| bad("recent history key"));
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
                let mut next = || get_u64(&k, &mut at).ok_or_else(|| bad("bookmark list key"));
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
        if fading(view, tree, row.at())? {
            continue;
        }
        out.push(row);
    }
    Ok(out)
}
