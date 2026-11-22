use std::collections::BTreeMap;

use super::StoreError;
use super::chat::{self, APPEND_OWNER, message_loc, parent_of, require_message};
use super::order::{self, List};
use super::derive::{Layer, Loc, Out, View};
use super::kinds::{bytes, dead, id, key, loc_bytes, parse_loc, parse_varints, varints};
use super::library::counter;
use crate::keyspace::val::{Val, get_bytes, get_u64, put_bytes, put_u64};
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
pub const CONVO_ORDER: u64 = 198;
pub const CONVO_AT: u64 = 199;
pub const FORK_SESSION: u64 = 136;
pub const FORK_USER: u64 = 137;
pub const FORK_ANY: u64 = 138;
pub const CHOSEN: u64 = 139;
pub const DEPTH: u64 = 140;
pub const DEPTH_PENDING: u64 = 141;
pub const DEPTH_TREE: u64 = 142;
pub const DEPTH_CURSOR: u64 = 143;
pub const BRANCH_FROM: u64 = 144;
pub const HISTORY_CUR: u64 = 145;
pub const GREETING_CHOICE: u64 = 146;

pub const SESSION_NAMED: u64 = 147;

pub const PTR_IN_TREE: u64 = 149;
pub const REMEMBERED_IN: u64 = 154;

pub const CURRENT_CHAT: u64 = 175;

pub const CONVO_NAME: u64 = 166;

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
        out.push(get_u64(&k, &mut at).ok_or_else(|| bad("a session name key"))?);
    }
    Ok(out)
}

pub const DEPTH_SLICE: usize = 256;

fn bad(what: &str) -> StoreError {
    StoreError::Entry(format!("{what} doesn't decode"))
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
                return Err(bad("a session's position in a tree"));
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

fn get_vals<const N: usize>(view: &View, k: &[u8]) -> Result<Option<[u64; N]>, StoreError> {
    view.get(k)?.map(|b| parse_varints::<N>(&b)).transpose()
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
        let (_, r) = require_message(view, m)?;
        let tree = id(&r, APPEND_OWNER);
        Ok((
            match parent_of(view, m, &r)? {
                Some(p) => Fork::Message(p),
                None => Fork::Root(tree),
            },
            tree,
        ))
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

pub fn tree_of(view: &View, m: u64) -> Result<u64, StoreError> {
    Ok(id(&require_message(view, m)?.1, APPEND_OWNER))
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
    Ok(get_vals::<2>(view, &key::id(DEPTH, m))?.map(|[d, _]| d))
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
    let Some(l) = message_loc(view, reply)? else {
        return Ok(false);
    };
    if super::prune::is_root(view, reply)? {
        return Ok(false);
    }
    let (r, _) = view.record(l.pos)?;
    Ok(match (f, parent_of(view, reply, &r)?) {
        (Fork::Message(m), Some(p)) => m == p,
        (Fork::Root(t), None) => id(&r, APPEND_OWNER) == t,
        _ => false,
    })
}

pub fn followed(
    view: &View,
    s: Option<u64>,
    u: Option<u64>,
    f: Fork,
) -> Result<Option<u64>, StoreError> {
    let tiers = [
        s.map(|s| fork_key(FORK_SESSION, Some(s), f)),
        u.map(|u| fork_key(FORK_USER, Some(u), f)),
        Some(fork_key(FORK_ANY, None, f)),
    ];
    for k in tiers.into_iter().flatten() {
        if let Some([reply, _, _]) = get_vals::<3>(view, &k)?
            && is_reply_at(view, reply, f)?
        {
            return Ok(Some(reply));
        }
    }
    match f {
        Fork::Message(m) => order::last(view, List::children(m)),
        Fork::Root(t) => last_root(view, t, None),
    }
}

/// The last opening of a tree, other than `but`: the last of its highest greeting group. A tree's openings are kept
/// in groups; with no one's choice to follow, this is the one a tree shows.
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

/// The last opening of a tree other than `m`.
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
            let n = get_u64(&k, &mut at).ok_or_else(|| bad("a history key"))?;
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
            let pos = get_u64(&k, &mut at).ok_or_else(|| bad("a recent key"))?;
            Ok((
                pos,
                get_u64(&k, &mut at).ok_or_else(|| bad("a recent key"))?,
            ))
        })
        .collect()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Convo {
    Bookmark(u64),
    Session(u64, u64),
}

impl Convo {
    pub(super) fn parts(self) -> (u64, u64, u64) {
        match self {
            Convo::Bookmark(b) => (0, b, 0),
            Convo::Session(s, t) => (1, s, t),
        }
    }
}

fn convo_at_key(c: Convo) -> Vec<u8> {
    let (w, a, b) = c.parts();
    let mut k = key::ids(CONVO_AT, w, a);
    put_u64(&mut k, b);
    k
}

fn convo_order_key(pos: u64, c: Convo) -> Vec<u8> {
    let (w, a, b) = c.parts();
    let mut k = key::ids(CONVO_ORDER, pos, w);
    put_u64(&mut k, a);
    put_u64(&mut k, b);
    k
}

pub fn convo_active(view: &View, out: &mut Out, c: Convo, pos: u64) -> Result<(), StoreError> {
    let at = convo_at_key(c);
    if let Some([old]) = get_vals::<1>(view, &at)? {
        out.del(convo_order_key(old, c));
    }
    out.put(convo_order_key(pos, c), Vec::new());
    out.put(at, varints(&[pos]));
    Ok(())
}

pub fn convo_deleted(view: &View, out: &mut Out, c: Convo) -> Result<(), StoreError> {
    super::recent_history::chat_deleted(view, out, c)?;
    let at = convo_at_key(c);
    if let Some([old]) = get_vals::<1>(view, &at)? {
        out.del(convo_order_key(old, c));
        out.del(at);
    }
    Ok(())
}

pub fn conversations(
    view: &View,
    before: Option<u64>,
    limit: usize,
) -> Result<Vec<(u64, Convo)>, StoreError> {
    let p = key::of(CONVO_ORDER);
    let end = match before {
        Some(b) => key::id(CONVO_ORDER, b),
        None => key::prefix_end(&p),
    };
    view.scan_vals_rev(&p, &end, limit)?
        .into_iter()
        .map(|(k, _)| {
            let mut at = p.len();
            let mut next = || get_u64(&k, &mut at).ok_or_else(|| bad("a conversation key"));
            let (pos, w, a, b) = (next()?, next()?, next()?, next()?);
            Ok((
                pos,
                if w == 0 {
                    Convo::Bookmark(a)
                } else {
                    Convo::Session(a, b)
                },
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
            let pos = get_u64(&k, &mut at).ok_or_else(|| bad("an activity key"))?;
            Ok((
                pos,
                get_u64(&k, &mut at).ok_or_else(|| bad("an activity key"))?,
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
            get_u64(&k, &mut at).ok_or_else(|| bad("a branch key"))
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
    set_remembered_in(out, tree, 0, s, p.message().is_some());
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
    set_remembered_in(out, tree, 1, u, p.is_some());
    Ok(())
}

fn remembered_in_key(tree: u64, which: u64, a: u64) -> Vec<u8> {
    let mut k = key::ids(REMEMBERED_IN, tree, which);
    put_u64(&mut k, a);
    k
}

fn set_remembered_in(out: &mut Out, tree: u64, which: u64, a: u64, at_message: bool) {
    let k = remembered_in_key(tree, which, a);
    if at_message {
        out.put(k, Vec::new());
    } else {
        out.del(k);
    }
}

pub fn pointers_in(view: &View, tree: u64) -> Result<Vec<u64>, StoreError> {
    let p = key::id(PTR_IN_TREE, tree);
    view.scan(&p, &key::prefix_end(&p), usize::MAX)?
        .into_iter()
        .map(|(k, _)| {
            let mut at = p.len();
            get_u64(&k, &mut at).ok_or_else(|| bad("a pointer index key"))
        })
        .collect()
}

pub fn remembered_in(view: &View, tree: u64) -> Result<Vec<(u64, u64)>, StoreError> {
    let p = key::id(REMEMBERED_IN, tree);
    view.scan(&p, &key::prefix_end(&p), usize::MAX)?
        .into_iter()
        .map(|(k, _)| {
            let mut at = p.len();
            let which = get_u64(&k, &mut at).ok_or_else(|| bad("a remembered index key"))?;
            Ok((
                which,
                get_u64(&k, &mut at).ok_or_else(|| bad("a remembered index key"))?,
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
    if let Some((old_tree, Some(old))) = session_pointer(view, s)? {
        out.del(key::ids(SESSIONS_AT, old, s));
        out.del(key::ids(PTR_IN_TREE, old_tree, s));
    }
    out.put(key::id(SESSION_PTR, s), varints(&[tree, ptr(p)]));
    if let Some(m) = p {
        out.put(key::ids(SESSIONS_AT, m, s), Vec::new());
        out.put(key::ids(PTR_IN_TREE, tree, s), Vec::new());
    }
    Ok(())
}

pub fn activity(view: &View, out: &mut Out, s: u64, tree: u64, pos: u64) -> Result<(), StoreError> {
    let there = session_in_tree(view, s, tree)?.is_some();
    activity_in(view, out, s, tree, pos, there)
}

fn activity_in(
    view: &View,
    out: &mut Out,
    s: u64,
    tree: u64,
    pos: u64,
    there: bool,
) -> Result<(), StoreError> {
    let at = key::ids(TREE_ACTIVITY_AT, s, tree);
    if let Some([old]) = get_vals::<1>(view, &at)? {
        out.del(activity_key(tree, old, s));
    }
    out.put(activity_key(tree, pos, s), Vec::new());
    out.put(at, varints(&[pos]));
    if !there {
        return Ok(());
    }
    let c = match current_chat(view, s, tree)? {
        Some(b) => Convo::Bookmark(b),
        None => Convo::Session(s, tree),
    };
    convo_active(view, out, c, pos)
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
    let target = spot.message();
    let entering = session_pointer(view, s)?.map(|(t, _)| t) != Some(tree);
    super::recent_history::moved(view, out, s, tree, target, appended, at.pos)?;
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
    if meaningful || !entering {
        activity_in(view, out, s, tree, at.pos, true)?;
    }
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
    reply: u64,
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
        if let Some([old, op, ol]) = get_vals::<3>(view, k)? {
            out.del(chosen_key(old, k));
            if op > 0 {
                replaced.push(Loc {
                    pos: op - 1,
                    len: ol,
                });
            }
        }
        out.put(k.clone(), varints(&[reply, rp, rl]));
        out.put(chosen_key(reply, k), Vec::new());
    }
    for l in replaced {
        if !still_chosen(view, l, &keys)? {
            dead(out, l);
        }
    }
    if let Fork::Root(tree) = f {
        clear_greeting_choice(view, out, s, tree)?;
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
        nearest_back(view, s, c)
    } else {
        nearest_forward(view, s, c)
    }
}

fn nearest_back(view: &View, s: u64, below: u64) -> Result<Option<(u64, Target)>, StoreError> {
    for (o, lo, hi) in segments(view, s)? {
        let end = hi.map_or(below, |h| (h + 1).min(below));
        if end <= lo + 1 {
            continue;
        }
        if let Some(found) = live_in(view, o, lo + 1, end, true)? {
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
        if let Some(found) = live_in(view, o, from, end, false)? {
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
            let n = get_u64(&k, &mut at).ok_or_else(|| bad("a history key"))?;
            let [t, deleted, _, _] = parse_varints::<4>(&v)?;
            if deleted == 0 && !target_doomed(view, Target::of(t))? {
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

fn target_doomed(view: &View, t: Target) -> Result<bool, StoreError> {
    match t {
        Target::Message(m) => super::prune::doomed(view, tree_of(view, m)?, m),
        Target::Root(_) => Ok(false),
    }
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
    let Some((n, t)) = nearest_back(view, from, c + 1)? else {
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
        let l = get_u64(&k, &mut at).ok_or_else(|| bad("a fork reference key"))?;
        let f = get_u64(&k, &mut at).ok_or_else(|| bad("a fork reference key"))?;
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
        let n = get_u64(&k, &mut at).ok_or_else(|| bad("a history key"))?;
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

pub fn current_chat(view: &View, s: u64, tree: u64) -> Result<Option<u64>, StoreError> {
    match get_vals::<3>(view, &key::ids(CURRENT_CHAT, s, tree))? {
        Some([b, _, _]) if chat::bookmark_tree(view, b)? == Some(tree) => Ok(Some(b)),
        _ => Ok(None),
    }
}

pub fn current_chats(
    view: &View,
    s: u64,
    after: Option<u64>,
    limit: usize,
) -> Result<Vec<(u64, Option<u64>)>, StoreError> {
    let p = key::id(CURRENT_CHAT, s);
    let start = after.map_or_else(|| p.clone(), |t| key::ids(CURRENT_CHAT, s, t + 1));
    let mut out = Vec::new();
    for (k, _) in view.scan(&start, &key::prefix_end(&p), limit)? {
        let mut at = p.len();
        let tree = get_u64(&k, &mut at).ok_or_else(|| bad("a current chat key"))?;
        out.push((tree, current_chat(view, s, tree)?));
    }
    Ok(out)
}

pub fn current_chat_set(
    view: &View,
    out: &mut Out,
    s: u64,
    tree: u64,
    b: Option<u64>,
    at: Loc,
) -> Result<(), StoreError> {
    let k = key::ids(CURRENT_CHAT, s, tree);
    if let Some([_, rp, rl]) = get_vals::<3>(view, &k)? {
        dead(out, Loc { pos: rp, len: rl });
    }
    match b {
        Some(b) => {
            convo_deleted(view, out, Convo::Session(s, tree))?;
            convo_name_deleted(view, out, s, tree)?;
            out.put(k, varints(&[b, at.pos, at.len]));
        }
        None => {
            dead(out, at);
            out.del(k);
        }
    }
    Ok(())
}

pub fn current_chat_live(view: &View, s: u64, tree: u64, pos: u64) -> Result<bool, StoreError> {
    Ok(get_vals::<3>(view, &key::ids(CURRENT_CHAT, s, tree))?.is_some_and(|[_, rp, _]| rp == pos))
}

pub fn current_chat_repoint(
    view: &View,
    out: &mut Out,
    s: u64,
    tree: u64,
    from: u64,
    to: Loc,
) -> Result<(), StoreError> {
    let k = key::ids(CURRENT_CHAT, s, tree);
    if let Some([b, rp, _]) = get_vals::<3>(view, &k)?
        && rp == from
    {
        out.put(k, varints(&[b, to.pos, to.len]));
    }
    Ok(())
}

pub fn convo_name_key(s: u64, tree: u64) -> Vec<u8> {
    key::ids(CONVO_NAME, s, tree)
}

pub fn convo_name(view: &View, s: u64, tree: u64) -> Result<Option<Vec<u8>>, StoreError> {
    let Some(v) = view.get(&convo_name_key(s, tree))? else {
        return Ok(None);
    };
    let (rec, _) = view.record(parse_loc(&v)?.pos)?;
    Ok(Some(bytes(&rec, 3).to_vec()))
}

pub fn convo_name_set(
    view: &View,
    out: &mut Out,
    s: u64,
    tree: u64,
    name: &[u8],
    at: Loc,
) -> Result<(), StoreError> {
    let k = convo_name_key(s, tree);
    if let Some(v) = view.get(&k)? {
        let old = parse_loc(&v)?;
        let (rec, _) = view.record(old.pos)?;
        out.del(chat::chat_named_key(bytes(&rec, 3), tree, 1, s));
        dead(out, old);
    }
    out.put(chat::chat_named_key(name, tree, 1, s), Vec::new());
    out.put(k, loc_bytes(at));
    Ok(())
}

fn convo_name_deleted(view: &View, out: &mut Out, s: u64, tree: u64) -> Result<(), StoreError> {
    let k = convo_name_key(s, tree);
    if let Some(v) = view.get(&k)? {
        let l = parse_loc(&v)?;
        let (rec, _) = view.record(l.pos)?;
        out.del(chat::chat_named_key(bytes(&rec, 3), tree, 1, s));
        dead(out, l);
        out.del(k);
    }
    Ok(())
}

fn convo_names_deleted(view: &View, out: &mut Out, s: u64) -> Result<(), StoreError> {
    let p = key::id(CONVO_NAME, s);
    for (k, v) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let mut at = p.len();
        let tree = get_u64(&k, &mut at).ok_or_else(|| bad("a conversation name key"))?;
        let l = parse_loc(&v)?;
        let (rec, _) = view.record(l.pos)?;
        out.del(chat::chat_named_key(bytes(&rec, 3), tree, 1, s));
        dead(out, l);
        out.del(k);
    }
    Ok(())
}

/// A session's choice of the opening a tree shows: a card greeting of the tree's own character (`card` none), or of
/// the character `card` (a member of a group's tree). A session has one choice in a tree: each replaces the one before.
fn greeting_choice_key(s: u64, tree: u64, card: Option<u64>) -> Vec<u8> {
    let mut k = key::ids(GREETING_CHOICE, s, tree);
    if let Some(c) = card {
        crate::keyspace::val::put_u64(&mut k, c);
    }
    k
}

pub fn greeting_choice(
    view: &View,
    s: u64,
    tree: u64,
    card: Option<u64>,
) -> Result<Option<u64>, StoreError> {
    Ok(get_vals::<3>(view, &greeting_choice_key(s, tree, card))?.map(|[i, _, _]| i))
}

pub fn greeting_chosen(
    view: &View,
    out: &mut Out,
    s: u64,
    tree: u64,
    card: Option<u64>,
    index: u64,
    at: Loc,
) -> Result<(), StoreError> {
    let k = greeting_choice_key(s, tree, card);
    let p = key::ids(GREETING_CHOICE, s, tree);
    for (had, v) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let [_, rp, rl] = parse_varints::<3>(&v)?;
        dead(out, Loc { pos: rp, len: rl });
        if had != k {
            out.del(had);
        }
    }
    out.put(k, varints(&[index, at.pos, at.len]));
    activity(view, out, s, tree, at.pos)
}

/// The session's choice in a tree: its character (none for the tree's own) and its index. A store from before a choice
/// replaced the others can hold one per member; the latest is the choice.
pub fn greeting_chosen_in(
    view: &View,
    s: u64,
    tree: u64,
) -> Result<Option<(Option<u64>, u64)>, StoreError> {
    let p = key::ids(GREETING_CHOICE, s, tree);
    let mut latest: Option<(u64, Option<u64>, u64)> = None;
    for (k, v) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let [index, rp, _] = parse_varints::<3>(&v)?;
        let card = if k.len() == p.len() {
            None
        } else {
            let mut at = p.len();
            Some(
                crate::keyspace::val::get_u64(&k, &mut at)
                    .ok_or_else(|| bad("an opening choice's card"))?,
            )
        };
        if latest.is_none_or(|(pos, _, _)| rp > pos) {
            latest = Some((rp, card, index));
        }
    }
    Ok(latest.map(|(_, card, index)| (card, index)))
}

/// Every opening choice the session made in the tree: the tree's own and each member's
fn clear_greeting_choice(view: &View, out: &mut Out, s: u64, tree: u64) -> Result<(), StoreError> {
    let p = key::ids(GREETING_CHOICE, s, tree);
    for (k, v) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let [_, rp, rl] = parse_varints::<3>(&v)?;
        dead(out, Loc { pos: rp, len: rl });
        out.del(k);
    }
    Ok(())
}

pub fn greeting_choice_live(
    view: &View,
    s: u64,
    tree: u64,
    card: Option<u64>,
    pos: u64,
) -> Result<bool, StoreError> {
    Ok(get_vals::<3>(view, &greeting_choice_key(s, tree, card))?.is_some_and(|[_, rp, _]| rp == pos))
}

pub fn greeting_choice_repoint(
    view: &View,
    out: &mut Out,
    s: u64,
    tree: u64,
    card: Option<u64>,
    from: u64,
    to: Loc,
) -> Result<(), StoreError> {
    let k = greeting_choice_key(s, tree, card);
    if let Some([i, rp, _]) = get_vals::<3>(view, &k)?
        && rp == from
    {
        out.put(k, varints(&[i, to.pos, to.len]));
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
        if get_vals::<3>(view, &k)?.is_some_and(|[_, p, _]| p == l.pos + 1) {
            return Ok(true);
        }
    }
    Ok(false)
}

fn selection_keys(rec: &Record, view: &View) -> Result<[Vec<u8>; 3], StoreError> {
    let reply = id(rec, 1);
    let f = match rec.values[0] {
        crate::log::format::Value::Id(m) => Fork::Message(m),
        _ => Fork::Root(tree_of(view, reply)?),
    };
    Ok([
        fork_key(FORK_SESSION, Some(id(rec, 2)), f),
        fork_key(FORK_USER, Some(id(rec, 3)), f),
        fork_key(FORK_ANY, None, f),
    ])
}

pub fn selection_live(view: &View, rec: &Record, pos: u64) -> Result<bool, StoreError> {
    if message_loc(view, id(rec, 1))?.is_none() {
        return Ok(false);
    }
    for k in selection_keys(rec, view)? {
        if get_vals::<3>(view, &k)?.is_some_and(|[_, p, _]| p == pos + 1) {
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
    if message_loc(view, id(rec, 1))?.is_none() {
        return Ok(());
    }
    for k in selection_keys(rec, view)? {
        if let Some([reply, p, _]) = get_vals::<3>(view, &k)?
            && p == from + 1
        {
            out.put(k, varints(&[reply, to.pos + 1, to.len]));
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
    let to = match parent {
        Some(p) => Some(p),
        None => newest_root_but(view, tree, m)?,
    };
    super::recent_history::message_deleted(view, out, m, parent, to)?;
    let sp = key::id(SESSIONS_AT, m);
    for (k, _) in view.scan(&sp, &key::prefix_end(&sp), usize::MAX)? {
        let mut at = sp.len();
        let s = get_u64(&k, &mut at).ok_or_else(|| bad("a pointer index key"))?;
        set_pointer(view, out, s, tree, to)?;
    }
    let rp = key::id(REMEMBERED_AT, m);
    for (k, _) in view.scan(&rp, &key::prefix_end(&rp), usize::MAX)? {
        let mut at = rp.len();
        let which = get_u64(&k, &mut at).ok_or_else(|| bad("a remembered key"))?;
        let a = get_u64(&k, &mut at).ok_or_else(|| bad("a remembered key"))?;
        let t = get_u64(&k, &mut at).ok_or_else(|| bad("a remembered key"))?;
        if which == 0 {
            set_session_tree(view, out, a, t, Spot::of(to, time))?;
        } else if let Some((s, _)) = user_in_tree(view, a, t)? {
            set_user_tree(view, out, a, t, s, to)?;
        }
    }
    let hp = key::id(HISTORY_BY, m);
    for (k, _) in view.scan(&hp, &key::prefix_end(&hp), usize::MAX)? {
        let mut at = hp.len();
        let s = get_u64(&k, &mut at).ok_or_else(|| bad("a history index key"))?;
        let n = get_u64(&k, &mut at).ok_or_else(|| bad("a history index key"))?;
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
        let ck = get_bytes(&k, &mut at).ok_or_else(|| bad("a choice index key"))?;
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
    out.del(key::id(DEPTH, m));
    let bp = key::id(BRANCH_FROM, m);
    for (k, _) in view.scan(&bp, &key::prefix_end(&bp), usize::MAX)? {
        out.del(k);
    }
    let dp = key::id(DEPTH_CURSOR, m);
    for (k, _) in view.scan(&dp, &key::prefix_end(&dp), usize::MAX)? {
        let mut at = dp.len();
        let mv = get_u64(&k, &mut at).ok_or_else(|| bad("a depth cursor key"))?;
        out.del(k);
        let pk = key::id(DEPTH_PENDING, mv);
        if let Some([t, root, _]) = get_vals::<3>(view, &pk)? {
            let next = if m == root {
                None
            } else {
                after_subtree(view, m, root)?
            };
            set_cursor(out, mv, t, root, next);
        }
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
        let [reply, p, l] = parse_varints::<3>(&v)?;
        out.del(chosen_key(reply, &k));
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
    if let Some((t, Some(m))) = session_pointer(view, s)? {
        out.del(key::ids(SESSIONS_AT, m, s));
        out.del(key::ids(PTR_IN_TREE, t, s));
    }
    out.del(key::id(SESSION_PTR, s));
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
    convo_names_deleted(view, out, s)?;
    for space in [GREETING_CHOICE, CURRENT_CHAT] {
        let op = key::id(space, s);
        for (k, v) in view.scan(&op, &key::prefix_end(&op), usize::MAX)? {
            let [_, rp, rl] = parse_varints::<3>(&v)?;
            dead(out, Loc { pos: rp, len: rl });
            out.del(k);
        }
    }
    if let Some([pos]) = get_vals::<1>(view, &key::id(RECENT_AT, s))? {
        out.del(key::ids(RECENT, pos, s));
        out.del(key::id(RECENT_AT, s));
    }
    let tp = key::id(SESSION_TREE, s);
    for (k, v) in view.scan(&tp, &key::prefix_end(&tp), usize::MAX)? {
        let mut at = tp.len();
        let t = get_u64(&k, &mut at).ok_or_else(|| bad("a session tree key"))?;
        if let (Some(m), _) = parse_session_tree(&v)? {
            out.del(remembered_key(m, 0, s, t));
            out.del(remembered_in_key(t, 0, s));
        }
        out.del(k);
    }
    let cp = key::ids(CONVO_AT, 1, s);
    for (k, v) in view.scan(&cp, &key::prefix_end(&cp), usize::MAX)? {
        let mut at = cp.len();
        let t = get_u64(&k, &mut at).ok_or_else(|| bad("a conversation key"))?;
        let [pos] = parse_varints::<1>(&v)?;
        out.del(convo_order_key(pos, Convo::Session(s, t)));
        out.del(k);
    }
    let ap = key::id(TREE_ACTIVITY_AT, s);
    for (k, v) in view.scan(&ap, &key::prefix_end(&ap), usize::MAX)? {
        let mut at = ap.len();
        let t = get_u64(&k, &mut at).ok_or_else(|| bad("an activity key"))?;
        let [pos] = parse_varints::<1>(&v)?;
        out.del(activity_key(t, pos, s));
        out.del(k);
    }
    let up = key::id(SESSION_USERS, s);
    for (k, _) in view.scan(&up, &key::prefix_end(&up), usize::MAX)? {
        let mut at = up.len();
        let u = get_u64(&k, &mut at).ok_or_else(|| bad("a session user key"))?;
        let t = get_u64(&k, &mut at).ok_or_else(|| bad("a session user key"))?;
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
                get_u64(&ok, &mut at).ok_or_else(|| bad("a user tree key"))?;
                let o = get_u64(&ok, &mut at).ok_or_else(|| bad("a user tree key"))?;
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
                        out.del(remembered_in_key(t, 1, u));
                    }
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
    Ok(get_vals::<2>(view, &key::id(DEPTH, m))?.map(|[d, j]| (d, unptr(j))))
}

fn depth_entry(view: &View, parent: Option<u64>) -> Result<Vec<u8>, StoreError> {
    let Some(p) = parent else {
        return Ok(varints(&[1, 0]));
    };
    let (dp, jp) = depth_jump(view, p)?.unwrap_or((0, None));
    let d = dp + 1;
    let jd = jump_depth(d);
    let jump = if jd == 0 {
        None
    } else if jd == dp {
        Some(p)
    } else {
        let jp = jp.ok_or_else(|| bad("a jump pointer"))?;
        depth_jump(view, jp)?.and_then(|(_, j)| j)
    };
    Ok(varints(&[d, ptr(jump)]))
}

pub fn appended(view: &View, out: &mut Out, m: u64, parent: Option<u64>) -> Result<(), StoreError> {
    out.put(key::id(DEPTH, m), depth_entry(view, parent)?);
    Ok(())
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

fn set_cursor(out: &mut Out, mv: u64, tree: u64, root: u64, next: Option<u64>) {
    let pk = key::id(DEPTH_PENDING, mv);
    match next {
        Some(n) => {
            out.put(pk, varints(&[tree, root, n + 1]));
            out.put(key::ids(DEPTH_CURSOR, n, mv), Vec::new());
        }
        None => {
            out.del(pk);
            out.add(key::id(DEPTH_TREE, tree), -1);
        }
    }
}

pub fn reparented(
    view: &View,
    out: &mut Out,
    m: u64,
    tree: u64,
    pos: u64,
) -> Result<(), StoreError> {
    let dp = key::id(DEPTH_CURSOR, m);
    for (k, _) in view.scan(&dp, &key::prefix_end(&dp), usize::MAX)? {
        let mut at = dp.len();
        let mv = get_u64(&k, &mut at).ok_or_else(|| bad("a depth cursor key"))?;
        out.del(k);
        if let Some([t, root, _]) = get_vals::<3>(view, &key::id(DEPTH_PENDING, mv))? {
            let next = if m == root {
                None
            } else {
                after_subtree(view, m, root)?
            };
            set_cursor(out, mv, t, root, next);
        }
    }
    out.add(key::id(DEPTH_TREE, tree), 1);
    out.put(key::id(DEPTH_PENDING, pos), varints(&[tree, m, m + 1]));
    out.put(key::ids(DEPTH_CURSOR, m, pos), Vec::new());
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

fn walk_next(view: &View, m: u64, root: u64) -> Result<Option<u64>, StoreError> {
    if let Some(c) = order::first(view, List::children(m))? {
        return Ok(Some(c));
    }
    after_subtree(view, m, root)
}

pub fn depth_step(view: &View, out: &mut Out) -> Result<bool, StoreError> {
    let pp = key::of(DEPTH_PENDING);
    let Some((pk, v)) = view.scan(&pp, &key::prefix_end(&pp), 1)?.into_iter().next() else {
        return Ok(false);
    };
    let mut at = pp.len();
    let mv = get_u64(&pk, &mut at).ok_or_else(|| bad("a depth pending key"))?;
    let [tree, root, cur] = parse_varints::<3>(&v)?;
    let mut local: BTreeMap<Vec<u8>, Val> = BTreeMap::new();
    let mut next = unptr(cur);
    if let Some(n) = next {
        local.insert(key::ids(DEPTH_CURSOR, n, mv), Val::Del);
    }
    for _ in 0..DEPTH_SLICE {
        let Some(n) = next else { break };
        let mut layers = vec![Layer::Sorted(&local)];
        layers.extend(view.layers.iter().copied());
        let lv = View {
            layers,
            pending: view.pending.clone(),
            staged: view.staged,
            bulk: view.bulk,
            ks: view.ks,
            snap: view.snap,
            log: view.log,
            memo: view.memo,
        };
        let mut o = Out::default();
        if message_loc(&lv, n)?.is_none() {
            next = None;
        } else {
            let (_, r) = require_message(&lv, n)?;
            let entry = depth_entry(&lv, parent_of(&lv, n, &r)?)?;
            if lv.get(&key::id(DEPTH, n))?.as_deref() != Some(entry.as_slice()) {
                o.put(key::id(DEPTH, n), entry);
            }
            next = walk_next(&lv, n, root)?;
        }
        drop(lv);
        o.apply(&mut local);
    }
    let mut o = Out::default();
    set_cursor(&mut o, mv, tree, root, next);
    o.apply(&mut local);
    out.entries.extend(local);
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
