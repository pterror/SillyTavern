
use super::StoreError;
use super::background::Picking;
use super::chat::{self, message_loc, parent_of, require_message};
use super::order::{self, List};
use super::derive::{Loc, Out, Steps, View};
use super::kinds::{dead, get_vals, id, key, parse_varints, varints};
use super::library::counter;
use crate::keyspace::val::{get_bytes, get_u64, put_bytes, put_u64};
use crate::log::format::Record;

pub const SESSION_PTR: u64 = 120;
pub const SESSIONS_AT: u64 = 121;
pub const SESSION_TREE: u64 = 122;
pub const USER_TREE: u64 = 123;
pub const REMEMBERED_AT: u64 = 124;
pub const USER_TREE_ORDER: u64 = 125;
pub const USER_TREE_LAST: u64 = 126;
pub const SESSION_USERS: u64 = 127;
pub const HISTORY: u64 = 128;
pub const HISTORY_N: u64 = 129;
pub const HISTORY_BY: u64 = 130;
pub const HISTORY_AT: u64 = 131;
pub const RECENT: u64 = 132;
pub const RECENT_AT: u64 = 133;
pub const TREE_ACTIVITY: u64 = 134;
pub const TREE_ACTIVITY_AT: u64 = 135;
pub const FORK_SESSION: u64 = 136;
pub const FORK_USER: u64 = 137;
pub const FORK_ANY: u64 = 138;
pub const CHOSEN: u64 = 139;
/// m → [depth, jump pointer + 1, point whose `who::WHO` set holds here]
pub const DEPTH: u64 = 140;
/// (tree, root) → [next message + 1]: entries below a root to work out again. A root is a message + 1, or 0 for the
/// whole history.
pub const DEPTH_PENDING: u64 = 141;
pub const DEPTH_TREE: u64 = 142;
pub const BRANCH_FROM: u64 = 144;
pub const HISTORY_CUR: u64 = 145;

pub const SESSION_NAMED: u64 = 147;

pub const PTR_IN_TREE: u64 = 149;
pub const REMEMBERED_IN: u64 = 154;



pub const FORK_BASE: u64 = 176;
pub const FORK_REFS: u64 = 178;

pub fn named_key(name: &[u8], s: u64) -> Vec<u8> {
    let mut k = key::of(SESSION_NAMED);
    put_bytes(&mut k, name);
    put_u64(&mut k, s);
    k
}

pub fn by_name(view: &View, name: &[u8]) -> Result<Vec<u64>, StoreError> {
    let mut p = key::of(SESSION_NAMED);
    put_bytes(&mut p, name);
    let mut out = Vec::new();
    for (k, _) in view.scan(&p, &key::prefix_end(&p), 2)? {
        let mut at = p.len();
        out.push(get_u64(&k, &mut at).ok_or_else(|| bad("session name key"))?);
    }
    Ok(out)
}

pub const DEPTH_SLICE: usize = 256;

fn bad(what: &str) -> StoreError {
    StoreError::Entry(format!("bad {what}"))
}

fn ptr(m: Option<u64>) -> u64 {
    m.map_or(0, |m| m + 1)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Spot {
    Message(u64),
    Root(i64),
}

impl Spot {
    pub fn message(self) -> Option<u64> {
        match self {
            Spot::Message(m) => Some(m),
            Spot::Root(_) => None,
        }
    }

    pub fn of(m: Option<u64>, time: i64) -> Spot {
        m.map_or(Spot::Root(time), Spot::Message)
    }
}

pub fn time_key(t: i64) -> u64 {
    (t + (1 << 53)) as u64
}

fn session_tree_bytes(p: Spot) -> Vec<u8> {
    match p {
        Spot::Message(m) => varints(&[m + 1]),
        Spot::Root(t) => varints(&[0, time_key(t)]),
    }
}

pub(super) fn parse_session_tree(b: &[u8]) -> Result<TreePosition, StoreError> {
    match parse_varints::<1>(b) {
        Ok([p]) if p > 0 => Ok((unptr(p), None)),
        _ => {
            let [p, tk] = parse_varints::<2>(b)?;
            if p != 0 {
                return Err(bad("session tree position"));
            }
            Ok((None, Some(tk)))
        }
    }
}

fn unptr(p: u64) -> Option<u64> {
    p.checked_sub(1)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target {
    Message(u64),
    Root(u64),
}

impl Target {
    fn code(self) -> u64 {
        match self {
            Target::Message(m) => m << 1,
            Target::Root(t) => (t << 1) | 1,
        }
    }

    pub(super) fn of(code: u64) -> Target {
        if code & 1 == 0 {
            Target::Message(code >> 1)
        } else {
            Target::Root(code >> 1)
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Fork {
    Message(u64),
    Root(u64),
}

impl Fork {
    fn put(self, k: &mut Vec<u8>) {
        match self {
            Fork::Message(m) => {
                put_u64(k, 0);
                put_u64(k, m);
            }
            Fork::Root(t) => {
                put_u64(k, 1);
                put_u64(k, t);
            }
        }
    }


    pub fn of(view: &View, m: u64) -> Result<(Fork, u64), StoreError> {
        let tree = super::chat::owner_of(view, m)?;
        let parent = super::chat::message_entry(view, m)?.and_then(|(_, parent)| parent);
        Ok((parent.map_or(Fork::Root(tree), Fork::Message), tree))
    }
}

pub fn fork_key(structure: u64, who: Option<u64>, f: Fork) -> Vec<u8> {
    let mut k = match who {
        Some(w) => key::id(structure, w),
        None => key::of(structure),
    };
    f.put(&mut k);
    k
}

/// What a fork selection names: a reply, or at a tree's root a card greeting not stored as an opening (`index` as
/// `openings::choice_holds` reads it).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Chosen {
    Message(u64),
    Greeting { card: u64, index: u64 },
}

/// A fork selection entry: `[reply, owner pos + 1, owner len]`, or `[card, index, owner pos + 1, owner len]` for a
/// greeting; owner pos + 1 is 0 when no record owns it.
fn selection_bytes(c: Chosen, rp: u64, rl: u64) -> Vec<u8> {
    match c {
        Chosen::Message(m) => varints(&[m, rp, rl]),
        Chosen::Greeting { card, index } => varints(&[card, index, rp, rl]),
    }
}

fn parse_selection(b: &[u8]) -> Result<(Chosen, u64, u64), StoreError> {
    if let Ok([m, rp, rl]) = parse_varints::<3>(b) {
        return Ok((Chosen::Message(m), rp, rl));
    }
    let [card, index, rp, rl] = parse_varints::<4>(b)?;
    Ok((Chosen::Greeting { card, index }, rp, rl))
}

pub fn selection(view: &View, k: &[u8]) -> Result<Option<(Chosen, u64, u64)>, StoreError> {
    view.get(k)?.map(|b| parse_selection(&b)).transpose()
}

pub fn tree_of(view: &View, m: u64) -> Result<u64, StoreError> {
    super::chat::owner_of(view, m)
}

pub fn session_pointer(view: &View, s: u64) -> Result<Option<(u64, Option<u64>)>, StoreError> {
    Ok(get_vals::<2>(view, &key::id(SESSION_PTR, s))?.map(|[t, p]| (t, unptr(p))))
}

pub fn session_in_tree(view: &View, s: u64, tree: u64) -> Result<Option<Option<u64>>, StoreError> {
    Ok(session_tree_entry(view, s, tree)?.map(|(m, _)| m))
}

pub type TreePosition = (Option<u64>, Option<u64>);

pub fn session_tree_entry(
    view: &View,
    s: u64,
    tree: u64,
) -> Result<Option<TreePosition>, StoreError> {
    view.get(&key::ids(SESSION_TREE, s, tree))?
        .map(|b| parse_session_tree(&b))
        .transpose()
}

pub fn user_in_tree(
    view: &View,
    u: u64,
    tree: u64,
) -> Result<Option<(u64, Option<u64>)>, StoreError> {
    Ok(get_vals::<2>(view, &key::ids(USER_TREE, u, tree))?.map(|[s, p]| (s, unptr(p))))
}

pub fn depth(view: &View, m: u64) -> Result<Option<u64>, StoreError> {
    Ok(depth_entry(view, m)?.map(|[d, _, _]| d))
}

pub fn depths_of(view: &View, ms: &[u64]) -> Result<Vec<Option<u64>>, StoreError> {
    let keys: Vec<Vec<u8>> = ms.iter().map(|m| key::id(DEPTH, *m)).collect();
    view.get_many(&keys)?
        .iter()
        .map(|b| b.as_deref().map(|b| parse_varints::<3>(b).map(|[d, _, _]| d)).transpose())
        .collect()
}

pub fn depth_entry(view: &View, m: u64) -> Result<Option<[u64; 3]>, StoreError> {
    get_vals(view, &key::id(DEPTH, m))
}

pub fn depths_pending(view: &View, tree: u64) -> Result<bool, StoreError> {
    Ok(counter(view, &key::id(DEPTH_TREE, tree))? > 0)
}

pub fn message_count(view: &View, tree: u64, at: Option<u64>) -> Result<(u64, bool), StoreError> {
    let n = match at {
        Some(m) => depth(view, m)?.unwrap_or(0),
        None => 0,
    };
    Ok((n, depths_pending(view, tree)?))
}

fn is_reply_at(view: &View, reply: u64, f: Fork) -> Result<bool, StoreError> {
    let Some((_, parent)) = chat::message_entry(view, reply)? else {
        return Ok(false);
    };
    match (f, parent) {
        (Fork::Message(m), Some(p)) if m == p => order::contains(view, List::children(p), reply),
        (Fork::Root(t), None) => order::contains(view, List::roots(t, chat::group_of(view, reply)?), reply),
        _ => Ok(false),
    }
}

/// The session's, else the user's, else anyone's selection at `f` that still holds: a reply still at `f`, or a card
/// greeting still on its card under the same default. None if none holds.
pub fn selected(view: &View, s: Option<u64>, u: Option<u64>, f: Fork) -> Result<Option<Chosen>, StoreError> {
    let tiers = [
        s.map(|s| fork_key(FORK_SESSION, Some(s), f)),
        u.map(|u| fork_key(FORK_USER, Some(u), f)),
        Some(fork_key(FORK_ANY, None, f)),
    ];
    for k in tiers.into_iter().flatten() {
        let holds = match selection(view, &k)? {
            Some((c @ Chosen::Message(reply), _, _)) => is_reply_at(view, reply, f)?.then_some(c),
            Some((c @ Chosen::Greeting { card, index }, _, _)) => {
                super::openings::choice_holds(view, card, index)?.then_some(c)
            }
            None => None,
        };
        if holds.is_some() {
            return Ok(holds);
        }
    }
    Ok(None)
}

/// The reply shown at `f`: the selected one, else the newest. None when a card greeting is selected at the root,
/// since the line then starts at a greeting not stored.
pub fn followed(
    view: &View,
    s: Option<u64>,
    u: Option<u64>,
    f: Fork,
) -> Result<Option<u64>, StoreError> {
    match selected(view, s, u, f)? {
        Some(Chosen::Message(reply)) => return Ok(Some(reply)),
        Some(Chosen::Greeting { .. }) => return Ok(None),
        None => {}
    }
    match f {
        Fork::Message(m) => order::last(view, List::children(m)),
        Fork::Root(t) => last_root(view, t, None),
    }
}

/// Last opening of the highest greeting group, skipping `but`. This is the opening a tree shows when no session
/// choice applies.
fn last_root(view: &View, tree: u64, but: Option<u64>) -> Result<Option<u64>, StoreError> {
    for g in order::last_root_groups(view, tree, 2)? {
        let list = List::roots(tree, g);
        match order::last(view, list)? {
            Some(last) if Some(last) == but => {
                if let Some(p) = order::prev(view, list, last)? {
                    return Ok(Some(p));
                }
            }
            Some(last) => return Ok(Some(last)),
            None => {}
        }
    }
    Ok(None)
}

pub fn newest_root_but(view: &View, tree: u64, m: u64) -> Result<Option<u64>, StoreError> {
    last_root(view, tree, Some(m))
}

pub fn path_below(
    view: &View,
    s: Option<u64>,
    u: Option<u64>,
    tree: u64,
    from: Option<u64>,
) -> Result<Vec<u64>, StoreError> {
    let mut out = Vec::new();
    let mut f = match from {
        Some(m) => Fork::Message(m),
        None => Fork::Root(tree),
    };
    while let Some(next) = followed(view, s, u, f)? {
        out.push(next);
        f = Fork::Message(next);
    }
    Ok(out)
}

pub fn landing(
    view: &View,
    s: Option<u64>,
    u: Option<u64>,
    tree: u64,
) -> Result<Option<u64>, StoreError> {
    if let Some(s) = s
        && let Some(p) = session_in_tree(view, s, tree)?
    {
        return Ok(p);
    }
    if let Some(u) = u
        && let Some((_, p)) = user_in_tree(view, u, tree)?
    {
        return Ok(p);
    }
    Ok(path_below(view, s, u, tree, None)?.last().copied())
}

pub fn fork_base(view: &View, s: u64) -> Result<Option<(u64, u64)>, StoreError> {
    Ok(get_vals::<4>(view, &key::id(FORK_BASE, s))?.map(|[p, l, _, _]| (p, l)))
}

fn segments(view: &View, s: u64) -> Result<Vec<(u64, u64, Option<u64>)>, StoreError> {
    let mut out = Vec::new();
    let (mut cur, mut hi) = (s, None::<u64>);
    loop {
        let base = fork_base(view, cur)?;
        let lo = base.map_or(0, |(_, l)| l);
        if hi.is_none_or(|h| lo < h) {
            out.push((cur, lo, hi));
        }
        match base {
            Some((p, l)) => {
                hi = Some(hi.map_or(l, |h| h.min(l)));
                cur = p;
            }
            None => return Ok(out),
        }
    }
}

fn entry_key(view: &View, s: u64, n: u64) -> Result<Vec<u8>, StoreError> {
    let mut cur = s;
    while let Some((p, l)) = fork_base(view, cur)? {
        if n > l {
            break;
        }
        cur = p;
    }
    Ok(key::ids(HISTORY, cur, n))
}

fn entry_range(o: u64, from: u64, hi: Option<u64>) -> (Vec<u8>, Vec<u8>) {
    let end = match hi {
        Some(h) => key::ids(HISTORY, o, h + 1),
        None => key::prefix_end(&key::id(HISTORY, o)),
    };
    (key::ids(HISTORY, o, from), end)
}

pub fn history(
    view: &View,
    s: u64,
    from: u64,
    limit: usize,
) -> Result<Vec<(u64, Target, bool)>, StoreError> {
    let mut out = Vec::new();
    for (o, lo, hi) in segments(view, s)?.into_iter().rev() {
        if out.len() >= limit {
            break;
        }
        let (start, end) = entry_range(o, from.max(lo + 1), hi);
        if start >= end {
            continue;
        }
        let p = key::id(HISTORY, o);
        for (k, v) in view.scan(&start, &end, limit - out.len())? {
            let mut at = p.len();
            let n = get_u64(&k, &mut at).ok_or_else(|| bad("history key"))?;
            let [t, deleted, _, _] = parse_varints::<4>(&v)?;
            out.push((n, Target::of(t), deleted == 1));
        }
    }
    Ok(out)
}

pub fn history_len(view: &View, s: u64) -> Result<u64, StoreError> {
    Ok(get_vals::<1>(view, &key::id(HISTORY_N, s))?.map_or(0, |[n]| n))
}

pub fn recent(
    view: &View,
    before: Option<u64>,
    limit: usize,
) -> Result<Vec<(u64, u64)>, StoreError> {
    let p = key::of(RECENT);
    let end = match before {
        Some(b) => key::id(RECENT, b),
        None => key::prefix_end(&p),
    };
    view.scan_vals_rev(&p, &end, limit)?
        .into_iter()
        .map(|(k, _)| {
            let mut at = p.len();
            let pos = get_u64(&k, &mut at).ok_or_else(|| bad("recent key"))?;
            Ok((
                pos,
                get_u64(&k, &mut at).ok_or_else(|| bad("recent key"))?,
            ))
        })
        .collect()
}

pub fn in_tree(
    view: &View,
    tree: u64,
    before: Option<u64>,
    limit: usize,
) -> Result<Vec<(u64, u64)>, StoreError> {
    let p = key::id(TREE_ACTIVITY, tree);
    let end = match before {
        Some(b) => key::ids(TREE_ACTIVITY, tree, b),
        None => key::prefix_end(&p),
    };
    view.scan_vals_rev(&p, &end, limit)?
        .into_iter()
        .map(|(k, _)| {
            let mut at = p.len();
            let pos = get_u64(&k, &mut at).ok_or_else(|| bad("activity key"))?;
            Ok((
                pos,
                get_u64(&k, &mut at).ok_or_else(|| bad("activity key"))?,
            ))
        })
        .collect()
}

pub fn branches_from(view: &View, m: u64) -> Result<Vec<u64>, StoreError> {
    let p = key::id(BRANCH_FROM, m);
    view.scan(&p, &key::prefix_end(&p), usize::MAX)?
        .into_iter()
        .map(|(k, _)| {
            let mut at = p.len();
            get_u64(&k, &mut at).ok_or_else(|| bad("branch key"))
        })
        .collect()
}

pub const NO_SESSION: u64 = u64::MAX;

pub(super) fn set_session_tree(
    view: &View,
    out: &mut Out,
    s: u64,
    tree: u64,
    p: Spot,
) -> Result<(), StoreError> {
    if let Some(Some(old)) = session_in_tree(view, s, tree)? {
        out.del(remembered_key(old, 0, s, tree));
    }
    out.put(key::ids(SESSION_TREE, s, tree), session_tree_bytes(p));
    if let Spot::Message(m) = p {
        out.put(remembered_key(m, 0, s, tree), Vec::new());
    }
    out.put(remembered_in_key(tree, 0, s), Vec::new());
    Ok(())
}

pub(super) fn set_user_tree(
    view: &View,
    out: &mut Out,
    u: u64,
    tree: u64,
    s: u64,
    p: Option<u64>,
) -> Result<(), StoreError> {
    if let Some((_, Some(old))) = user_in_tree(view, u, tree)? {
        out.del(remembered_key(old, 1, u, tree));
    }
    out.put(key::ids(USER_TREE, u, tree), varints(&[s, ptr(p)]));
    if let Some(m) = p {
        out.put(remembered_key(m, 1, u, tree), Vec::new());
    }
    out.put(remembered_in_key(tree, 1, u), Vec::new());
    Ok(())
}

fn remembered_in_key(tree: u64, which: u64, a: u64) -> Vec<u8> {
    let mut k = key::ids(REMEMBERED_IN, tree, which);
    put_u64(&mut k, a);
    k
}

pub fn pointers_in(view: &View, tree: u64) -> Result<Vec<u64>, StoreError> {
    let p = key::id(PTR_IN_TREE, tree);
    view.scan(&p, &key::prefix_end(&p), usize::MAX)?
        .into_iter()
        .map(|(k, _)| {
            let mut at = p.len();
            get_u64(&k, &mut at).ok_or_else(|| bad("pointer index key"))
        })
        .collect()
}

pub fn remembered_in(view: &View, tree: u64) -> Result<Vec<(u64, u64)>, StoreError> {
    let p = key::id(REMEMBERED_IN, tree);
    view.scan(&p, &key::prefix_end(&p), usize::MAX)?
        .into_iter()
        .map(|(k, _)| {
            let mut at = p.len();
            let which = get_u64(&k, &mut at).ok_or_else(|| bad("remembered index key"))?;
            Ok((
                which,
                get_u64(&k, &mut at).ok_or_else(|| bad("remembered index key"))?,
            ))
        })
        .collect()
}

fn remembered_key(m: u64, which: u64, a: u64, b: u64) -> Vec<u8> {
    let mut k = key::ids(REMEMBERED_AT, m, which);
    put_u64(&mut k, a);
    put_u64(&mut k, b);
    k
}

pub(super) fn set_pointer(
    view: &View,
    out: &mut Out,
    s: u64,
    tree: u64,
    p: Option<u64>,
) -> Result<(), StoreError> {
    pointer_gone(view, out, s)?;
    out.put(key::id(SESSION_PTR, s), varints(&[tree, ptr(p)]));
    out.put(key::ids(PTR_IN_TREE, tree, s), Vec::new());
    if let Some(m) = p {
        out.put(key::ids(SESSIONS_AT, m, s), Vec::new());
    }
    Ok(())
}

fn pointer_gone(view: &View, out: &mut Out, s: u64) -> Result<(), StoreError> {
    if let Some((tree, at)) = session_pointer(view, s)? {
        out.del(key::id(SESSION_PTR, s));
        out.del(key::ids(PTR_IN_TREE, tree, s));
        if let Some(m) = at {
            out.del(key::ids(SESSIONS_AT, m, s));
        }
    }
    Ok(())
}

/// History `tree` is being really deleted; what tabs are and were at in it is at its start by now.
pub fn history_deleted(view: &View, out: &mut Out, tree: u64) -> Result<(), StoreError> {
    for s in pointers_in(view, tree)? {
        pointer_gone(view, out, s)?;
    }
    for (which, a) in remembered_in(view, tree)? {
        out.del(remembered_in_key(tree, which, a));
        if which == 0 {
            out.del(key::ids(SESSION_TREE, a, tree));
            super::recent_history::history_deleted(out, tree, a);
        } else {
            out.del(key::ids(USER_TREE, a, tree));
        }
    }
    let p = key::id(TREE_ACTIVITY, tree);
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let mut at = p.len();
        get_u64(&k, &mut at).ok_or_else(|| bad("activity key"))?;
        let s = get_u64(&k, &mut at).ok_or_else(|| bad("activity key"))?;
        out.del(key::ids(TREE_ACTIVITY_AT, s, tree));
        out.del(k);
    }
    Ok(())
}

pub fn activity(view: &View, out: &mut Out, s: u64, tree: u64, pos: u64) -> Result<(), StoreError> {
    let at = key::ids(TREE_ACTIVITY_AT, s, tree);
    if let Some([old]) = get_vals::<1>(view, &at)? {
        out.del(activity_key(tree, old, s));
    }
    out.put(activity_key(tree, pos, s), Vec::new());
    out.put(at, varints(&[pos]));
    Ok(())
}

fn activity_key(tree: u64, pos: u64, s: u64) -> Vec<u8> {
    let mut k = key::ids(TREE_ACTIVITY, tree, pos);
    put_u64(&mut k, s);
    k
}

pub fn check_actor(view: &View, s: Option<u64>, u: Option<u64>) -> Result<(), StoreError> {
    if let Some(s) = s
        && !chat::is_session(view, s)?
    {
        return Err(StoreError::Rejected(format!("no session {s}")));
    }
    if let Some(u) = u
        && view.get(&chat::key_of_key(chat::KEYED_USER, u))?.is_none()
    {
        return Err(StoreError::Rejected(format!("no user {u}")));
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn moved(
    view: &View,
    out: &mut Out,
    s: u64,
    u: u64,
    tree: u64,
    spot: Spot,
    at: Loc,
    owned: bool,
    meaningful: bool,
    appended: Option<Option<u64>>,
) -> Result<(), StoreError> {
    let target = spot.message();
    pointer_moved(view, out, s, u, tree, spot, at, meaningful, appended)?;
    step_added(view, out, s, tree, target, at, owned)
}

/// Appends to `s`'s history of positions and puts its cursor there.
pub fn step_added(
    view: &View,
    out: &mut Out,
    s: u64,
    tree: u64,
    target: Option<u64>,
    at: Loc,
    owned: bool,
) -> Result<(), StoreError> {
    let n = get_vals::<1>(view, &key::id(HISTORY_N, s))?.map_or(1, |[n]| n + 1);
    out.put(key::id(HISTORY_N, s), varints(&[n]));
    let (rp, rl) = if owned { (at.pos + 1, at.len) } else { (0, 0) };
    let code = match target {
        Some(m) => Target::Message(m),
        None => Target::Root(tree),
    }
    .code();
    out.put(key::ids(HISTORY, s, n), varints(&[code, 0, rp, rl]));
    if let Some(m) = target {
        let mut hb = key::ids(HISTORY_BY, m, s);
        put_u64(&mut hb, n);
        out.put(hb, Vec::new());
    }
    if owned {
        out.put(key::id(HISTORY_AT, at.pos), varints(&[s, n]));
    }
    set_cursor_entry(view, out, s, n, None)
}

fn set_cursor_entry(
    view: &View,
    out: &mut Out,
    s: u64,
    n: u64,
    step: Option<Loc>,
) -> Result<(), StoreError> {
    let k = key::id(HISTORY_CUR, s);
    if let Some([_, rp, rl]) = get_vals::<3>(view, &k)?
        && rp > 0
    {
        dead(
            out,
            Loc {
                pos: rp - 1,
                len: rl,
            },
        );
    }
    let (rp, rl) = step.map_or((0, 0), |l| (l.pos + 1, l.len));
    out.put(k, varints(&[n, rp, rl]));
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn pointer_moved(
    view: &View,
    out: &mut Out,
    s: u64,
    u: u64,
    tree: u64,
    spot: Spot,
    at: Loc,
    meaningful: bool,
    appended: Option<Option<u64>>,
) -> Result<(), StoreError> {
    let entering = session_pointer(view, s)?.map(|(t, _)| t) != Some(tree);
    super::recent_history::moved(view, out, s, tree, spot.message(), appended, at.pos)?;
    at_spot(view, out, s, u, tree, spot, at)?;
    if meaningful || !entering {
        activity(view, out, s, tree, at.pos)?;
    }
    Ok(())
}

/// `s` is at `spot` of `tree`, wherever it was; its history of positions is at entry `step`.
#[allow(clippy::too_many_arguments)]
pub fn placed(
    view: &View,
    out: &mut Out,
    s: u64,
    u: u64,
    tree: u64,
    spot: Spot,
    at: Loc,
    step: Option<u64>,
) -> Result<(), StoreError> {
    super::recent_history::placed(view, out, s, tree, spot.message(), at.pos)?;
    at_spot(view, out, s, u, tree, spot, at)?;
    if let Some(n) = step {
        if n == 0 || n > history_len(view, s)? {
            return Err(StoreError::Rejected(format!("session {s} has no history entry {n}")));
        }
        set_cursor_entry(view, out, s, n, None)?;
    }
    activity(view, out, s, tree, at.pos)
}

fn at_spot(view: &View, out: &mut Out, s: u64, u: u64, tree: u64, spot: Spot, at: Loc) -> Result<(), StoreError> {
    let target = spot.message();
    set_pointer(view, out, s, tree, target)?;
    if let Some([old]) = get_vals::<1>(view, &key::id(RECENT_AT, s))? {
        out.del(key::ids(RECENT, old, s));
    }
    out.put(key::ids(RECENT, at.pos, s), Vec::new());
    out.put(key::id(RECENT_AT, s), varints(&[at.pos]));
    set_session_tree(view, out, s, tree, spot)?;
    set_user_tree(view, out, u, tree, s, target)?;
    let mut last = key::ids(USER_TREE_LAST, u, tree);
    put_u64(&mut last, s);
    if let Some([old]) = get_vals::<1>(view, &last)? {
        out.del(user_tree_order_key(u, tree, old, s));
    }
    out.put(user_tree_order_key(u, tree, at.pos, s), Vec::new());
    out.put(last, varints(&[at.pos]));
    let mut su = key::ids(SESSION_USERS, s, u);
    put_u64(&mut su, tree);
    out.put(su, Vec::new());
    Ok(())
}

fn user_tree_order_key(u: u64, tree: u64, pos: u64, s: u64) -> Vec<u8> {
    let mut k = key::ids(USER_TREE_ORDER, u, tree);
    put_u64(&mut k, pos);
    put_u64(&mut k, s);
    k
}

#[allow(clippy::too_many_arguments)]
pub fn chosen(
    view: &View,
    out: &mut Out,
    s: u64,
    u: u64,
    f: Fork,
    c: Chosen,
    at: Loc,
    owned: bool,
) -> Result<(), StoreError> {
    let keys = [
        fork_key(FORK_SESSION, Some(s), f),
        fork_key(FORK_USER, Some(u), f),
        fork_key(FORK_ANY, None, f),
    ];
    let (rp, rl) = if owned { (at.pos + 1, at.len) } else { (0, 0) };
    let mut replaced = Vec::new();
    for k in &keys {
        if let Some((old, op, ol)) = selection(view, k)? {
            if let Chosen::Message(old) = old {
                out.del(chosen_key(old, k));
            }
            if op > 0 {
                replaced.push(Loc {
                    pos: op - 1,
                    len: ol,
                });
            }
        }
        out.put(k.clone(), selection_bytes(c, rp, rl));
        if let Chosen::Message(reply) = c {
            out.put(chosen_key(reply, k), Vec::new());
        }
    }
    for l in replaced {
        if !still_chosen(view, l, &keys)? {
            dead(out, l);
        }
    }
    Ok(())
}

pub fn cursor(view: &View, s: u64) -> Result<Option<u64>, StoreError> {
    Ok(get_vals::<3>(view, &key::id(HISTORY_CUR, s))?.map(|[n, _, _]| n))
}

pub fn step_target(view: &View, s: u64, back: bool) -> Result<Option<(u64, Target)>, StoreError> {
    let Some(c) = cursor(view, s)? else {
        return Ok(None);
    };
    if back {
        nearest_back(view, s, c, None)
    } else {
        nearest_forward(view, s, c)
    }
}

/// `binned`: a history in the bin whose messages count as there.
fn nearest_back(view: &View, s: u64, below: u64, binned: Option<u64>) -> Result<Option<(u64, Target)>, StoreError> {
    for (o, lo, hi) in segments(view, s)? {
        let end = hi.map_or(below, |h| (h + 1).min(below));
        if end <= lo + 1 {
            continue;
        }
        if let Some(found) = live_in(view, o, lo + 1, end, true, binned)? {
            return Ok(Some(found));
        }
    }
    Ok(None)
}

fn nearest_forward(view: &View, s: u64, above: u64) -> Result<Option<(u64, Target)>, StoreError> {
    for (o, lo, hi) in segments(view, s)?.into_iter().rev() {
        let from = (lo + 1).max(above + 1);
        let end = match hi {
            Some(h) if from > h => continue,
            Some(h) => h + 1,
            None => u64::MAX,
        };
        if let Some(found) = live_in(view, o, from, end, false, None)? {
            return Ok(Some(found));
        }
    }
    Ok(None)
}

fn live_in(
    view: &View,
    o: u64,
    from: u64,
    end: u64,
    back: bool,
    binned: Option<u64>,
) -> Result<Option<(u64, Target)>, StoreError> {
    const WINDOW: usize = 64;
    let p = key::id(HISTORY, o);
    let end_key = |e: u64| {
        if e == u64::MAX {
            key::prefix_end(&p)
        } else {
            key::ids(HISTORY, o, e)
        }
    };
    let (mut lo, mut hi) = (from, end);
    while lo < hi {
        let entries: Vec<(Vec<u8>, Vec<u8>)> = if back {
            view.scan_vals_rev(&key::ids(HISTORY, o, lo), &end_key(hi), WINDOW)?
                .into_iter()
                .map(|(k, v)| {
                    let b = v.into_bytes(&k);
                    (k, b)
                })
                .collect()
        } else {
            view.scan(&key::ids(HISTORY, o, lo), &end_key(hi), WINDOW)?
        };
        let full = entries.len() == WINDOW;
        for (k, v) in entries {
            let mut at = p.len();
            let n = get_u64(&k, &mut at).ok_or_else(|| bad("history key"))?;
            let [t, deleted, _, _] = parse_varints::<4>(&v)?;
            if deleted == 0 && !target_doomed(view, Target::of(t), binned)? {
                return Ok(Some((n, Target::of(t))));
            }
            if back {
                hi = n;
            } else {
                lo = n + 1;
            }
        }
        if !full {
            break;
        }
    }
    Ok(None)
}

fn target_doomed(view: &View, t: Target, binned: Option<u64>) -> Result<bool, StoreError> {
    match t {
        Target::Message(m) => {
            let tree = tree_of(view, m)?;
            if binned == Some(tree) {
                super::prune::line_doomed(view, tree, m)
            } else {
                super::prune::doomed(view, tree, m)
            }
        }
        Target::Root(t) if binned == Some(t) => Ok(false),
        Target::Root(t) => Ok(super::library::entity_info(view, t)?.is_none() || super::bin::is_hidden(view, t)?),
    }
}

/// The history that entry `n` of `s` is in, if that is in the bin.
fn binned_history(view: &View, s: u64, n: u64) -> Result<Option<u64>, StoreError> {
    let Some([t, 0, _, _]) = get_vals::<4>(view, &entry_key(view, s, n)?)? else {
        return Ok(None);
    };
    let tree = match Target::of(t) {
        Target::Message(m) => tree_of(view, m)?,
        Target::Root(tree) => tree,
    };
    Ok(super::bin::is_hidden(view, tree)?.then_some(tree))
}

pub fn stepped(
    view: &View,
    out: &mut Out,
    s: u64,
    u: u64,
    n: u64,
    at: Loc,
    time: i64,
) -> Result<(), StoreError> {
    let Some([t, deleted, _, _]) = get_vals::<4>(view, &entry_key(view, s, n)?)? else {
        return Err(StoreError::Rejected(format!(
            "session {s} has no history entry {n}"
        )));
    };
    if deleted == 1 {
        return Err(StoreError::Rejected(format!(
            "history entry {n} of session {s} is gone"
        )));
    }
    let (tree, target) = match Target::of(t) {
        Target::Message(m) => (tree_of(view, m)?, Some(m)),
        Target::Root(tree) => (tree, None),
    };
    if let Some(m) = target {
        super::prune::reject_doomed(view, tree, m)?;
    }
    pointer_moved(view, out, s, u, tree, Spot::of(target, time), at, false, None)?;
    set_cursor_entry(view, out, s, n, Some(at))
}

#[allow(clippy::too_many_arguments)]
pub fn forked(
    view: &View,
    out: &mut Out,
    s: u64,
    from: u64,
    u: u64,
    len: u64,
    c: u64,
    at: Loc,
    time: i64,
) -> Result<(), StoreError> {
    check_actor(view, Some(s), Some(u))?;
    if s == from || !chat::is_session(view, from)? {
        return Err(StoreError::Rejected(format!("no session {from} to fork")));
    }
    if view.get(&key::id(HISTORY_N, s))?.is_some()
        || session_pointer(view, s)?.is_some()
        || fork_base(view, s)?.is_some()
    {
        return Err(StoreError::Rejected(format!("session {s} isn't new")));
    }
    if c == 0 || c > len || len > history_len(view, from)? {
        return Err(StoreError::Rejected(format!(
            "session {from} has no history entry {c} of {len}"
        )));
    }
    out.put(key::id(FORK_BASE, s), varints(&[from, len, at.pos, at.len]));
    out.put(fork_ref_key(from, len, s), Vec::new());
    out.put(key::id(HISTORY_N, s), varints(&[len]));
    // Tabs stay in a history that goes to the bin, so a fork of one is in it too.
    let Some((n, t)) = nearest_back(view, from, c + 1, binned_history(view, from, c)?)? else {
        out.put(key::id(HISTORY_CUR, s), varints(&[c, 0, 0]));
        return Ok(());
    };
    let (tree, spot) = match t {
        Target::Message(m) => (tree_of(view, m)?, Spot::Message(m)),
        Target::Root(tree) => (tree, Spot::Root(time)),
    };
    pointer_moved(view, out, s, u, tree, spot, at, false, None)?;
    out.put(key::id(HISTORY_CUR, s), varints(&[n, 0, 0]));
    Ok(())
}

fn fork_ref_key(from: u64, len: u64, s: u64) -> Vec<u8> {
    let mut k = key::ids(FORK_REFS, from, len);
    put_u64(&mut k, s);
    k
}

pub fn fork_live(view: &View, s: u64, pos: u64) -> Result<bool, StoreError> {
    Ok(get_vals::<4>(view, &key::id(FORK_BASE, s))?.is_some_and(|[_, _, rp, _]| rp == pos))
}

pub fn fork_repoint(
    view: &View,
    out: &mut Out,
    s: u64,
    from: u64,
    to: Loc,
) -> Result<(), StoreError> {
    let k = key::id(FORK_BASE, s);
    if let Some([p, l, rp, _]) = get_vals::<4>(view, &k)?
        && rp == from
    {
        out.put(k, varints(&[p, l, to.pos, to.len]));
    }
    Ok(())
}

fn referenced(view: &View, s: u64, except: Option<u64>) -> Result<Option<u64>, StoreError> {
    let p = key::id(FORK_REFS, s);
    for (k, _) in view.scan_vals_rev(&p, &key::prefix_end(&p), 2)? {
        let mut at = p.len();
        let l = get_u64(&k, &mut at).ok_or_else(|| bad("fork reference key"))?;
        let f = get_u64(&k, &mut at).ok_or_else(|| bad("fork reference key"))?;
        if Some(f) != except {
            return Ok(Some(l));
        }
    }
    Ok(None)
}

fn drop_entries(view: &View, out: &mut Out, s: u64, keep: u64) -> Result<(), StoreError> {
    let (start, end) = entry_range(s, keep + 1, None);
    let hp = key::id(HISTORY, s);
    for (k, v) in view.scan(&start, &end, usize::MAX)? {
        let mut at = hp.len();
        let n = get_u64(&k, &mut at).ok_or_else(|| bad("history key"))?;
        let [t, deleted, rp, rl] = parse_varints::<4>(&v)?;
        if let (0, Target::Message(m)) = (deleted, Target::of(t)) {
            let mut hb = key::ids(HISTORY_BY, m, s);
            put_u64(&mut hb, n);
            out.del(hb);
        }
        if rp > 0 {
            dead(
                out,
                Loc {
                    pos: rp - 1,
                    len: rl,
                },
            );
            out.del(key::id(HISTORY_AT, rp - 1));
        }
        out.del(k);
    }
    Ok(())
}

fn release_base(view: &View, out: &mut Out, s: u64) -> Result<(), StoreError> {
    let Some([p, l, rp, rl]) = get_vals::<4>(view, &key::id(FORK_BASE, s))? else {
        return Ok(());
    };
    out.del(key::id(FORK_BASE, s));
    out.del(fork_ref_key(p, l, s));
    dead(out, Loc { pos: rp, len: rl });
    if chat::is_session(view, p)? {
        return Ok(());
    }
    let keep = referenced(view, p, Some(s))?;
    drop_entries(view, out, p, keep.unwrap_or(0))?;
    if keep.is_none() {
        release_base(view, out, p)?;
    }
    Ok(())
}

pub fn step_live(view: &View, s: u64, pos: u64) -> Result<bool, StoreError> {
    Ok(get_vals::<3>(view, &key::id(HISTORY_CUR, s))?.is_some_and(|[_, rp, _]| rp == pos + 1))
}

pub fn step_repoint(
    view: &View,
    out: &mut Out,
    s: u64,
    from: u64,
    to: Loc,
) -> Result<(), StoreError> {
    let k = key::id(HISTORY_CUR, s);
    if let Some([n, rp, _]) = get_vals::<3>(view, &k)?
        && rp == from + 1
    {
        out.put(k, varints(&[n, to.pos + 1, to.len]));
    }
    Ok(())
}

fn chosen_key(reply: u64, k: &[u8]) -> Vec<u8> {
    let mut c = key::id(CHOSEN, reply);
    put_bytes(&mut c, k);
    c
}

fn still_chosen(view: &View, l: Loc, deleted: &[Vec<u8>]) -> Result<bool, StoreError> {
    for k in selection_keys(&view.record(l.pos)?.0, view)? {
        if deleted.contains(&k) {
            continue;
        }
        if selection(view, &k)?.is_some_and(|(_, p, _)| p == l.pos + 1) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// The tiers a selection record writes: a `forkSelection`'s at its fork, a `greetingChoice`'s at its history's start.
fn selection_keys(rec: &Record, view: &View) -> Result<[Vec<u8>; 3], StoreError> {
    let (f, s, u) = if rec.kind.name == "forkSelection" {
        let f = match rec.values[0] {
            crate::log::format::Value::Id(m) => Fork::Message(m),
            _ => Fork::Root(tree_of(view, id(rec, 1))?),
        };
        (f, id(rec, 2), id(rec, 3))
    } else {
        (Fork::Root(id(rec, 2)), id(rec, 0), id(rec, 1))
    };
    Ok([
        fork_key(FORK_SESSION, Some(s), f),
        fork_key(FORK_USER, Some(u), f),
        fork_key(FORK_ANY, None, f),
    ])
}

/// A `forkSelection` names a message that must still exist for its tiers to be readable.
fn selection_gone(view: &View, rec: &Record) -> Result<bool, StoreError> {
    Ok(rec.kind.name == "forkSelection" && message_loc(view, id(rec, 1))?.is_none())
}

pub fn selection_live(view: &View, rec: &Record, pos: u64) -> Result<bool, StoreError> {
    if selection_gone(view, rec)? {
        return Ok(false);
    }
    for k in selection_keys(rec, view)? {
        if selection(view, &k)?.is_some_and(|(_, p, _)| p == pos + 1) {
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn selection_repoint(
    view: &View,
    out: &mut Out,
    rec: &Record,
    from: u64,
    to: Loc,
) -> Result<(), StoreError> {
    if selection_gone(view, rec)? {
        return Ok(());
    }
    for k in selection_keys(rec, view)? {
        if let Some((c, p, _)) = selection(view, &k)?
            && p == from + 1
        {
            out.put(k, selection_bytes(c, to.pos + 1, to.len));
        }
    }
    Ok(())
}

pub fn history_entry(view: &View, pos: u64) -> Result<Option<Vec<u8>>, StoreError> {
    Ok(get_vals::<2>(view, &key::id(HISTORY_AT, pos))?.map(|[s, n]| key::ids(HISTORY, s, n)))
}

pub fn history_repoint(view: &View, out: &mut Out, from: u64, to: Loc) -> Result<(), StoreError> {
    let Some([s, n]) = get_vals::<2>(view, &key::id(HISTORY_AT, from))? else {
        return Ok(());
    };
    let k = key::ids(HISTORY, s, n);
    if let Some([t, deleted, _, _]) = get_vals::<4>(view, &k)? {
        out.put(k, varints(&[t, deleted, to.pos + 1, to.len]));
    }
    out.del(key::id(HISTORY_AT, from));
    out.put(key::id(HISTORY_AT, to.pos), varints(&[s, n]));
    Ok(())
}

pub fn message_deleted(
    view: &View,
    out: &mut Out,
    m: u64,
    parent: Option<u64>,
    tree: u64,
    time: i64,
) -> Result<(), StoreError> {
    // The message a line being deleted was below may be gone before it.
    let parent = match parent {
        Some(p) => message_loc(view, p)?.map(|_| p),
        None => None,
    };
    let to = match parent {
        Some(p) => Some(p),
        None => newest_root_but(view, tree, m)?,
    };
    super::recent_history::message_deleted(view, out, tree, m, parent, to)?;
    let sp = key::id(SESSIONS_AT, m);
    for (k, _) in view.scan(&sp, &key::prefix_end(&sp), usize::MAX)? {
        let mut at = sp.len();
        let s = get_u64(&k, &mut at).ok_or_else(|| bad("pointer index key"))?;
        set_pointer(view, out, s, tree, to)?;
    }
    let rp = key::id(REMEMBERED_AT, m);
    for (k, _) in view.scan(&rp, &key::prefix_end(&rp), usize::MAX)? {
        let mut at = rp.len();
        let which = get_u64(&k, &mut at).ok_or_else(|| bad("remembered key"))?;
        let a = get_u64(&k, &mut at).ok_or_else(|| bad("remembered key"))?;
        let t = get_u64(&k, &mut at).ok_or_else(|| bad("remembered key"))?;
        if which == 0 {
            set_session_tree(view, out, a, t, Spot::of(to, time))?;
        } else if let Some((s, _)) = user_in_tree(view, a, t)? {
            set_user_tree(view, out, a, t, s, to)?;
        }
    }
    let hp = key::id(HISTORY_BY, m);
    for (k, _) in view.scan(&hp, &key::prefix_end(&hp), usize::MAX)? {
        let mut at = hp.len();
        let s = get_u64(&k, &mut at).ok_or_else(|| bad("history index key"))?;
        let n = get_u64(&k, &mut at).ok_or_else(|| bad("history index key"))?;
        let hk = key::ids(HISTORY, s, n);
        if let Some([t, _, rp, rl]) = get_vals::<4>(view, &hk)? {
            out.put(hk, varints(&[t, 1, rp, rl]));
        }
        out.del(k);
    }
    let cp = key::id(CHOSEN, m);
    let mut owned = Vec::new();
    for (k, _) in view.scan(&cp, &key::prefix_end(&cp), usize::MAX)? {
        let mut at = cp.len();
        let ck = get_bytes(&k, &mut at).ok_or_else(|| bad("choice index key"))?;
        if let Some([_, p, l]) = get_vals::<3>(view, &ck)?
            && p > 0
        {
            owned.push(Loc { pos: p - 1, len: l });
        }
        out.del(ck);
        out.del(k);
    }
    owned.sort_by_key(|l| l.pos);
    owned.dedup();
    for l in owned {
        dead(out, l);
    }
    let bp = key::id(BRANCH_FROM, m);
    for (k, _) in view.scan(&bp, &key::prefix_end(&bp), usize::MAX)? {
        out.del(k);
    }
    Ok(())
}

pub fn session_deleted(view: &View, out: &mut Out, s: u64) -> Result<(), StoreError> {
    chat::tombstone_key(view, out, chat::KEYED_SESSION, s)?;
    super::recent_history::session_deleted(view, out, s)?;
    let fp = key::id(FORK_SESSION, s);
    let mut deleted = Vec::new();
    let mut owned = Vec::new();
    for (k, v) in view.scan(&fp, &key::prefix_end(&fp), usize::MAX)? {
        let (c, p, l) = parse_selection(&v)?;
        if let Chosen::Message(reply) = c {
            out.del(chosen_key(reply, &k));
        }
        if p > 0 {
            owned.push(Loc { pos: p - 1, len: l });
        }
        out.del(k.clone());
        deleted.push(k);
    }
    owned.sort_by_key(|l| l.pos);
    owned.dedup();
    for l in owned {
        if !still_chosen(view, l, &deleted)? {
            dead(out, l);
        }
    }
    pointer_gone(view, out, s)?;
    let keep = referenced(view, s, None)?;
    drop_entries(view, out, s, keep.unwrap_or(0))?;
    if keep.is_none() {
        release_base(view, out, s)?;
    }
    out.del(key::id(HISTORY_N, s));
    if let Some([_, rp, rl]) = get_vals::<3>(view, &key::id(HISTORY_CUR, s))?
        && rp > 0
    {
        dead(
            out,
            Loc {
                pos: rp - 1,
                len: rl,
            },
        );
    }
    out.del(key::id(HISTORY_CUR, s));
    if let Some([pos]) = get_vals::<1>(view, &key::id(RECENT_AT, s))? {
        out.del(key::ids(RECENT, pos, s));
        out.del(key::id(RECENT_AT, s));
    }
    let tp = key::id(SESSION_TREE, s);
    for (k, v) in view.scan(&tp, &key::prefix_end(&tp), usize::MAX)? {
        let mut at = tp.len();
        let t = get_u64(&k, &mut at).ok_or_else(|| bad("session tree key"))?;
        if let (Some(m), _) = parse_session_tree(&v)? {
            out.del(remembered_key(m, 0, s, t));
        }
        out.del(remembered_in_key(t, 0, s));
        out.del(k);
    }
    let ap = key::id(TREE_ACTIVITY_AT, s);
    for (k, v) in view.scan(&ap, &key::prefix_end(&ap), usize::MAX)? {
        let mut at = ap.len();
        let t = get_u64(&k, &mut at).ok_or_else(|| bad("activity key"))?;
        let [pos] = parse_varints::<1>(&v)?;
        out.del(activity_key(t, pos, s));
        out.del(k);
    }
    let up = key::id(SESSION_USERS, s);
    for (k, _) in view.scan(&up, &key::prefix_end(&up), usize::MAX)? {
        let mut at = up.len();
        let u = get_u64(&k, &mut at).ok_or_else(|| bad("session user key"))?;
        let t = get_u64(&k, &mut at).ok_or_else(|| bad("session user key"))?;
        out.del(k);
        let mut last = key::ids(USER_TREE_LAST, u, t);
        put_u64(&mut last, s);
        if let Some([pos]) = get_vals::<1>(view, &last)? {
            out.del(user_tree_order_key(u, t, pos, s));
        }
        out.del(last);
        if user_in_tree(view, u, t)?.is_some_and(|(us, _)| us == s) {
            let op = key::ids(USER_TREE_ORDER, u, t);
            let mut next = None;
            for (ok, _) in view.scan_vals_rev(&op, &key::prefix_end(&op), 2)? {
                let mut at = op.len();
                get_u64(&ok, &mut at).ok_or_else(|| bad("user tree key"))?;
                let o = get_u64(&ok, &mut at).ok_or_else(|| bad("user tree key"))?;
                if o != s {
                    next = Some(o);
                    break;
                }
            }
            match next {
                Some(o) => {
                    let p = session_in_tree(view, o, t)?.flatten();
                    set_user_tree(view, out, u, t, o, p)?;
                }
                None => {
                    if let Some((_, Some(m))) = user_in_tree(view, u, t)? {
                        out.del(remembered_key(m, 1, u, t));
                    }
                    out.del(remembered_in_key(t, 1, u));
                    out.del(key::ids(USER_TREE, u, t));
                }
            }
        }
    }
    Ok(())
}

pub fn jump_depth(d: u64) -> u64 {
    let mut m = d;
    let mut last = 0;
    while m > 0 {
        let k = 64 - (m + 1).leading_zeros() - 1;
        last = (1u64 << k) - 1;
        m -= last;
    }
    d - last
}

pub fn depth_jump(view: &View, m: u64) -> Result<Option<(u64, Option<u64>)>, StoreError> {
    Ok(depth_entry(view, m)?.map(|[d, j, _]| (d, unptr(j))))
}

/// The `DEPTH` entry of a message below `parent` that brings nobody in.
pub fn below(view: &View, parent: Option<u64>) -> Result<[u64; 3], StoreError> {
    let Some(p) = parent else {
        return Ok([1, 0, 0]);
    };
    let [dp, jp, who] = depth_entry(view, p)?.unwrap_or([0, 0, 0]);
    let d = dp + 1;
    let jd = jump_depth(d);
    let jump = if jd == 0 {
        None
    } else if jd == dp {
        Some(p)
    } else {
        // Missing where a walk above hasn't come to yet; it works out this entry again.
        match unptr(jp) {
            Some(jp) => depth_jump(view, jp)?.and_then(|(_, j)| j),
            None => None,
        }
    };
    Ok([d, ptr(jump), who])
}

pub fn climb(
    view: &View,
    mut v: u64,
    mut dv: u64,
    mut jv: Option<u64>,
    to: u64,
    reads: &mut u64,
) -> Result<Option<(u64, Option<u64>)>, StoreError> {
    while dv > to {
        let jd = jump_depth(dv);
        v = match jv {
            Some(j) if jd >= to => {
                dv = jd;
                j
            }
            _ => {
                *reads += 1;
                let Some((_, Some(parent))) = chat::message_entry(view, v)? else {
                    return Ok(None);
                };
                dv -= 1;
                parent
            }
        };
        *reads += 1;
        jv = match depth_jump(view, v)? {
            Some((_, j)) => j,
            None => return Ok(None),
        };
    }
    Ok(Some((v, jv)))
}

pub fn ancestor_or_self(
    view: &View,
    m: u64,
    p: u64,
    reads: &mut u64,
) -> Result<Option<bool>, StoreError> {
    *reads += 2;
    let (Some((dm, _)), Some((dv, jv))) = (depth_jump(view, m)?, depth_jump(view, p)?) else {
        return Ok(None);
    };
    if dm > dv {
        return Ok(Some(false));
    }
    Ok(climb(view, p, dv, jv, dm, reads)?.map(|(v, _)| v == m))
}

/// Has `depth_step` work out the entries of `root` (None: the whole history) and all below it again.
pub fn walk_from(view: &View, out: &mut Out, tree: u64, root: Option<u64>) -> Result<(), StoreError> {
    let pk = key::ids(DEPTH_PENDING, tree, ptr(root));
    if view.get(&pk)?.is_none() {
        out.add(key::id(DEPTH_TREE, tree), 1);
    }
    out.put(pk, varints(&[ptr(root)]));
    Ok(())
}

/// Messages of `tree` are about to change places: walks under way start over, since theirs may be among them.
pub fn restart_walks(view: &View, out: &mut Out, tree: u64) -> Result<(), StoreError> {
    super::hidden_lines::restart_steps(view, out, tree)?;
    if !depths_pending(view, tree)? {
        return Ok(());
    }
    let p = key::id(DEPTH_PENDING, tree);
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let root = get_u64(&k, &mut p.len()).ok_or_else(|| bad("depth pending key"))?;
        out.put(k, varints(&[root]));
    }
    Ok(())
}

fn after_subtree(view: &View, m: u64, root: u64) -> Result<Option<u64>, StoreError> {
    let mut x = m;
    loop {
        if x == root {
            return Ok(None);
        }
        let (_, r) = require_message(view, x)?;
        let p = parent_of(view, x, &r)?;
        if let Some(n) = order::next(view, chat::list_of(view, x)?, x)? {
            return Ok(Some(n));
        }
        match p {
            Some(p) => x = p,
            None => return Ok(None),
        }
    }
}

pub(super) fn walk_next(view: &View, m: u64, root: u64) -> Result<Option<u64>, StoreError> {
    if let Some(c) = order::first(view, List::children(m))? {
        return Ok(Some(c));
    }
    after_subtree(view, m, root)
}

pub fn depth_step(view: &View, out: &mut Out, picking: &mut Picking) -> Result<bool, StoreError> {
    let tree_of = |k: &[u8]| get_u64(k, &mut key::of(DEPTH_PENDING).len());
    let waits = |k: &[u8], _: &[u8]| tree_of(k).is_some_and(|tree| picking.is_tree_held(DEPTH_PENDING, tree));
    let Some((pk, v)) = picking.first(view, DEPTH_PENDING, waits)? else {
        return Ok(false);
    };
    let of = tree_of(&pk);
    picking.pick(&pk, of, of.map_or("counting depths".into(), |tree| format!("counting the depths of chat {tree}")));
    let mut at = key::of(DEPTH_PENDING).len();
    let mut part = || get_u64(&pk, &mut at).ok_or_else(|| bad("depth pending key"));
    let (tree, root) = (part()?, unptr(part()?));
    let mut steps = Steps::new(view);
    let mut next = unptr(parse_varints::<1>(&v)?[0]);
    if let Some(n) = next
        && message_loc(view, n)?.is_none()
    {
        next = match root {
            Some(r) => message_loc(view, r)?.map(|_| r),
            None => None,
        };
    }
    if next.is_none() && root.is_none() {
        // Those whose parent the walk comes to are found there too, but openings in the bin have none.
        for h in super::hidden_lines::lines_in(view, tree)? {
            steps.run(|v, o| walk_from(v, o, tree, Some(h)))?;
        }
        next = super::hidden_lines::next_opening(view, tree, None)?;
    }
    for _ in 0..DEPTH_SLICE {
        let Some(n) = next else { break };
        steps.run(|v, o| super::who::refresh(v, o, tree, n))?;
        super::who::relist_at(&mut steps, n)?;
        next = steps.run(|v, o| {
            for h in super::hidden_lines::below(v, n)? {
                walk_from(v, o, tree, Some(h))?;
            }
            match root {
                Some(r) => walk_next(v, n, r),
                None => super::hidden_lines::next_in_history(v, tree, n),
            }
        })?;
    }
    steps.run(|_, o| {
        match next {
            Some(n) => o.put(pk, varints(&[n + 1])),
            None => {
                o.del(pk);
                o.add(key::id(DEPTH_TREE, tree), -1);
            }
        }
        Ok(())
    })?;
    steps.finish(out);
    Ok(true)
}

pub fn any_pending(view: &View) -> Result<bool, StoreError> {
    let pp = key::of(DEPTH_PENDING);
    Ok(!view.scan(&pp, &key::prefix_end(&pp), 1)?.is_empty())
}

pub fn branch_created(out: &mut Out, m: u64, b: u64) {
    out.put(key::ids(BRANCH_FROM, m, b), Vec::new());
    chat::shape_add(out, m, chat::SHAPE_EXTRA);
}

pub fn branch_deleted(out: &mut Out, m: u64, b: u64) {
    out.del(key::ids(BRANCH_FROM, m, b));
    chat::shape_add(out, m, -chat::SHAPE_EXTRA);
}
