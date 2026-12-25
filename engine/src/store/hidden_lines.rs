//! Messages in the recycle bin: lines (a message and all below it), and whole histories.
//!
//! Hiding a line takes its first message out of its list, and its bookmarks and the tabs in it out of the way, at once.
//! What lists single messages (statistics, search, tips) follows in bounded background steps, which leave a mark on each
//! message they have taken out. Restoring does the reverse, so either can take over where the other has got to.
//! Until the steps are done, `doomed` knows what is hidden from the lines waiting.
//!
//! No record may be refused for how far the steps are: replay starts from where they were at the last flush, and
//! must accept what was accepted once they were done.
//!
//! A hidden line remembers what it stood after, hidden ones included, so lines come back in the order they had,
//! whichever is restored first.

use super::StoreError;
use super::background::Picking;
use super::bin::{self, Thing};
use super::chat::{self, APPEND_OWNER, parent_of, require_message};
use super::derive::{Loc, Out, Steps, View};
use super::kinds::{Owner, get_vals, id, key, varints};
use super::library::counter;
use super::order::{self, List, Where, Writes};
use super::prune;
use super::sessions;
use crate::keyspace::val::{get_u64, put_u64};
use crate::log::format::FieldRef;

/// m → [line (first message + 1, 0 for a whole history), 1 if a leaf, its split's code, its activity]
pub const HIDDEN_MESSAGE: u64 = 46;
/// (split's code, m): the `HIDDEN_MESSAGE`s that are leaves
pub const HIDDEN_LEAF: u64 = 271;
/// first message → [history, greeting group, what it stands after + 1 or 0]
pub const HIDDEN_LINE: u64 = 47;
/// (list, message + 1 or 0 for the front) → the hidden line right after it
pub const HIDDEN_AFTER: u64 = 48;
/// thing → [history, what is being done, message to go on with + 1 or 0 to start from the first, turn]
pub const HIDE_STEP: u64 = 49;
/// (history, thing) → [1 if being restored]
pub const HIDE_IN: u64 = 54;
/// (history, first message): lines in the bin on their own, not with the whole history
pub const HIDDEN_IN: u64 = 62;
/// (first message, bookmark): bookmarks hidden with a line
pub const HIDDEN_BOOKMARK: u64 = 85;

/// Few in tests, so that much happens between two steps of the same work
pub const HIDE_SLICE: usize = if cfg!(test) { 8 } else { 256 };

/// Added to the history's `prune::PRUNE_TREE` counter for each line in the bin, and for the whole history.
const HIDDEN_ONE: i64 = 1 << 32;

fn bad(what: &str) -> StoreError {
    StoreError::Entry(format!("bad {what}"))
}

fn rejected(why: String) -> StoreError {
    StoreError::Rejected(why)
}

/// Lines being deleted in `tree` (low half) and hidden (high half).
fn counts(view: &View, tree: u64) -> Result<(i64, i64), StoreError> {
    let n = counter(view, &key::id(prune::PRUNE_TREE, tree))?;
    Ok((n & (HIDDEN_ONE - 1), n >> 32))
}

pub fn deleting_in(view: &View, tree: u64) -> Result<bool, StoreError> {
    Ok(counts(view, tree)?.0 > 0)
}

/// Whether any message of `tree` may be hidden or being deleted.
pub fn any_in(view: &View, tree: u64) -> Result<bool, StoreError> {
    Ok(counter(view, &key::id(prune::PRUNE_TREE, tree))? != 0)
}

fn code(thing: Thing) -> u64 {
    match thing {
        Thing::Line(m) => m + 1,
        Thing::Entity(_) => 0,
    }
}

fn in_key(tree: u64, thing: Thing) -> Vec<u8> {
    let mut k = key::id(HIDE_IN, tree);
    thing.put(&mut k);
    k
}

fn pending_in(view: &View, tree: u64) -> Result<Vec<(Thing, bool)>, StoreError> {
    let p = key::id(HIDE_IN, tree);
    view.scan(&p, &key::prefix_end(&p), usize::MAX)?
        .into_iter()
        .map(|(k, v)| Ok((Thing::get(&k, &mut p.len())?, super::kinds::parse_varints::<1>(&v)? == [1])))
        .collect()
}

/// Whether anything of `tree` is still being hidden or restored.
pub fn settling(view: &View, tree: u64) -> Result<bool, StoreError> {
    if counts(view, tree)?.1 == 0 {
        return Ok(false);
    }
    let p = key::id(HIDE_IN, tree);
    Ok(!view.scan(&p, &key::prefix_end(&p), 1)?.is_empty())
}

/// `m` is about to move. The steps restoring a line find its messages by where they are, so if `m` is in one, what is
/// below `m` is restored on its own.
pub fn restore_apart(view: &View, out: &mut Out, tree: u64, m: u64) -> Result<(), StoreError> {
    if !settling(view, tree)? {
        return Ok(());
    }
    let pending = pending_in(view, tree)?;
    if pending.iter().any(|(thing, _)| *thing == Thing::Line(m)) {
        return Ok(());
    }
    for (thing, showing) in pending {
        if let Thing::Line(r) = thing
            && showing
            && prune::under(view, tree, r, m)?
        {
            out.add(key::id(prune::PRUNE_TREE, tree), HIDDEN_ONE);
            return start_steps(view, out, tree, Thing::Line(m), true);
        }
    }
    Ok(())
}

/// Things whose background steps aren't done.
pub fn pending(view: &View) -> Result<Vec<Thing>, StoreError> {
    let p = key::of(HIDE_STEP);
    view.scan(&p, &key::prefix_end(&p), usize::MAX)?
        .into_iter()
        .map(|(k, _)| Thing::get(&k, &mut p.len()))
        .collect()
}

pub fn any_pending(view: &View) -> Result<bool, StoreError> {
    let p = key::of(HIDE_STEP);
    Ok(!view.scan(&p, &key::prefix_end(&p), 1)?.is_empty())
}

fn mark(view: &View, m: u64) -> Result<Option<[u64; 4]>, StoreError> {
    get_vals(view, &key::id(HIDDEN_MESSAGE, m))
}

fn put_mark(view: &View, out: &mut Out, m: u64, new: Option<[u64; 4]>) -> Result<(), StoreError> {
    if let Some([_, 1, split, _]) = mark(view, m)? {
        out.del(key::ids(HIDDEN_LEAF, split, m));
    }
    let k = key::id(HIDDEN_MESSAGE, m);
    let Some(new) = new else {
        out.del(k);
        return Ok(());
    };
    if let [_, 1, split, _] = new {
        out.put(key::ids(HIDDEN_LEAF, split, m), Vec::new());
    }
    out.put(k, varints(&new));
    Ok(())
}

pub fn message_gone(view: &View, out: &mut Out, m: u64) -> Result<(), StoreError> {
    put_mark(view, out, m, None)
}

/// Hidden leaves split at `gone`, which is being deleted, are split at `to` (`recent_history`'s code).
pub fn split_gone(view: &View, out: &mut Out, gone: u64, to: u64) -> Result<(), StoreError> {
    let p = key::id(HIDDEN_LEAF, gone + 1);
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let m = get_u64(&k, &mut p.len()).ok_or_else(|| bad("hidden leaf key"))?;
        if m != gone
            && let Some([line, 1, _, activity]) = mark(view, m)?
        {
            put_mark(view, out, m, Some([line, 1, to, activity]))?;
        }
    }
    Ok(())
}

/// Whether `m` is out of statistics, search and tips.
pub fn is_marked(view: &View, m: u64) -> Result<bool, StoreError> {
    Ok(mark(view, m)?.is_some())
}

/// Whether `m` of `tree` is in the bin.
pub fn is_hidden(view: &View, tree: u64, m: u64) -> Result<bool, StoreError> {
    if counts(view, tree)?.1 == 0 {
        return Ok(false);
    }
    for (thing, showing) in pending_in(view, tree)? {
        let inside = !showing
            && match thing {
                Thing::Entity(_) => true,
                Thing::Line(r) => prune::under(view, tree, r, m)?,
            };
        if inside {
            return Ok(true);
        }
    }
    match mark(view, m)? {
        Some([0, ..]) => bin::is_hidden(view, tree),
        Some([line, ..]) => is_line(view, line - 1),
        None => Ok(false),
    }
}

fn after_key(list: List, after: u64) -> Vec<u8> {
    let mut k = list.key(HIDDEN_AFTER);
    put_u64(&mut k, after);
    k
}

fn hidden_after(view: &View, list: List, after: u64) -> Result<Option<u64>, StoreError> {
    Ok(get_vals::<1>(view, &after_key(list, after))?.map(|[m]| m))
}

fn line_entry(view: &View, m: u64) -> Result<Option<[u64; 3]>, StoreError> {
    get_vals(view, &key::id(HIDDEN_LINE, m))
}

/// Whether `m` is the first message of a line that is in the bin on its own.
pub fn is_line(view: &View, m: u64) -> Result<bool, StoreError> {
    Ok(line_entry(view, m)?.is_some())
}

/// The last of the hidden lines standing right after `after`, or `after` itself.
fn chain_end(view: &View, list: List, mut after: u64) -> Result<u64, StoreError> {
    while let Some(h) = hidden_after(view, list, after)? {
        after = h + 1;
    }
    Ok(after)
}

fn put_after(out: &mut Out, list: List, after: u64, h: u64, tree: u64) {
    out.put(after_key(list, after), varints(&[h]));
    out.put(key::id(HIDDEN_LINE, h), varints(&[tree, list.group(), after]));
}

/// `x` is about to leave `list` for good: hidden lines standing after it stand after what is before it.
pub fn leaves_list(view: &View, out: &mut Out, list: List, x: u64) -> Result<(), StoreError> {
    let Some(h) = hidden_after(view, list, x + 1)? else {
        return Ok(());
    };
    out.del(after_key(list, x + 1));
    let before = match line_entry(view, x)? {
        Some([_, _, after]) => after,
        None => chain_end(view, list, order::prev(view, list, x)?.map_or(0, |p| p + 1))?,
    };
    let [tree, ..] = line_entry(view, h)?.ok_or_else(|| bad("hidden line"))?;
    put_after(out, list, before, h, tree);
    Ok(())
}

/// Hidden lines whose parent is `m`.
pub fn below(view: &View, m: u64) -> Result<Vec<u64>, StoreError> {
    let p = List::children(m).key(HIDDEN_AFTER);
    view.scan(&p, &key::prefix_end(&p), usize::MAX)?
        .into_iter()
        .map(|(_, v)| super::kinds::parse_varints::<1>(&v).map(|[h]| h))
        .collect()
}

pub fn lines_in(view: &View, tree: u64) -> Result<Vec<u64>, StoreError> {
    let p = key::id(HIDDEN_IN, tree);
    view.scan(&p, &key::prefix_end(&p), usize::MAX)?
        .into_iter()
        .map(|(k, _)| get_u64(&k, &mut p.len()).ok_or_else(|| bad("hidden line key")))
        .collect()
}

/// Refuses to delete what is below `m` while lines deleted from inside it are in the bin on their own.
pub fn reject_lines_inside(view: &View, tree: u64, m: u64) -> Result<(), StoreError> {
    if counts(view, tree)?.1 == 0 {
        return Ok(());
    }
    for r in lines_in(view, tree)? {
        if r != m && prune::under(view, tree, m, r)? {
            return Err(rejected(format!(
                "message {r}, deleted earlier from inside message {m}'s line, is still in the bin"
            )));
        }
    }
    Ok(())
}

pub fn openings(view: &View, tree: u64) -> Result<Vec<u64>, StoreError> {
    let mut out = Vec::new();
    for g in order::root_groups(view, tree)? {
        out.extend(order::all(view, List::roots(tree, g))?);
    }
    Ok(out)
}

const HIDE: u64 = 0;
const SHOW: u64 = 1;
/// In the bin again before restoring it was done. That is finished first, so that hiding starts from messages that are
/// counted and listed.
const SHOW_THEN_HIDE: u64 = 2;

struct Waiting {
    what: u64,
    /// Lower for what was hidden earlier
    turn: u64,
    thing: Thing,
    tree: u64,
    /// The message to go on with + 1, or 0 to start from the first
    next: u64,
}

impl Waiting {
    fn parse(k: &[u8], v: &[u8]) -> Result<Waiting, StoreError> {
        let [tree, what, next, turn] = super::kinds::parse_varints::<4>(v)?;
        Ok(Waiting { what, turn, thing: Thing::get(k, &mut key::of(HIDE_STEP).len())?, tree, next })
    }
}

fn waiting(view: &View) -> Result<Vec<Waiting>, StoreError> {
    let p = key::of(HIDE_STEP);
    view.scan(&p, &key::prefix_end(&p), usize::MAX)?.iter().map(|(k, v)| Waiting::parse(k, v)).collect()
}

/// Messages of `tree` are about to change places: what is being hidden or restored starts over, as where it has got to
/// may be among them. What is done already is skipped.
pub fn restart_steps(view: &View, out: &mut Out, tree: u64) -> Result<(), StoreError> {
    if !settling(view, tree)? {
        return Ok(());
    }
    for w in waiting(view)? {
        if w.tree == tree && w.next != 0 {
            out.put(w.thing.key(HIDE_STEP), varints(&[tree, w.what, 0, w.turn]));
        }
    }
    Ok(())
}

fn start_steps(view: &View, out: &mut Out, tree: u64, thing: Thing, show: bool) -> Result<(), StoreError> {
    let restoring = match get_vals::<4>(view, &thing.key(HIDE_STEP))? {
        Some([_, SHOW, next, _]) => Some(next),
        _ => None,
    };
    if !show && restoring.is_none() {
        out.add(key::id(prune::PRUNE_TREE, tree), HIDDEN_ONE);
    }
    let (what, next) = match (show, restoring) {
        (true, _) => (SHOW, 0),
        (false, Some(next)) => (SHOW_THEN_HIDE, next),
        (false, None) => (HIDE, 0),
    };
    let turn = waiting(view)?.iter().map(|w| w.turn + 1).max().unwrap_or(0);
    out.put(thing.key(HIDE_STEP), varints(&[tree, what, next, turn]));
    out.put(in_key(tree, thing), varints(&[u64::from(show)]));
    Ok(())
}

fn end_steps(out: &mut Out, tree: u64, thing: Thing, shown: bool) {
    out.del(thing.key(HIDE_STEP));
    out.del(in_key(tree, thing));
    if shown {
        out.add(key::id(prune::PRUNE_TREE, tree), -HIDDEN_ONE);
    }
}

fn parent_now(view: &View, m: u64) -> Result<Option<u64>, StoreError> {
    let (_, append) = require_message(view, m)?;
    parent_of(view, m, &append)
}

/// Lists the tabs in `r`'s line at `to`, and where they were as leaves until the background takes those out. Tabs that
/// move on meanwhile then leave from `to`, however far the background is.
pub fn tabs_leave_line(view: &View, out: &mut Out, tree: u64, r: u64, to: Option<u64>) -> Result<(), StoreError> {
    let mut inside = Vec::new();
    for (s, m) in super::recent_history::tabs_in(view, tree)? {
        if prune::under(view, tree, r, m)? {
            inside.push((s, m));
        }
    }
    super::recent_history::tabs_left(view, out, tree, &inside, to)
}

pub fn hide(view: &View, out: &mut Out, r: u64, session: Option<u64>, at: Loc, time: i64) -> Result<(), StoreError> {
    let (_, append) = require_message(view, r)?;
    let tree = id(&append, APPEND_OWNER);
    prune::reject_doomed(view, tree, r)?;
    let parent = parent_of(view, r, &append)?;
    let to = prune::destination(view, tree, r, parent)?;
    let list = chat::list_of(view, r)?;
    let mut steps = Steps::new(view);
    steps.run(|v, o| sessions::restart_walks(v, o, tree))?;
    steps.run(|v, o| tabs_leave_line(v, o, tree, r, to))?;
    steps.run(|v, o| prune::tabs_leave(v, o, tree, r, to, time))?;
    for (b, _, _) in prune::bookmarks_below(view, tree, r, parent)? {
        steps.run(|v, o| {
            chat::bookmark_hidden(v, o, b, tree)?;
            o.put(key::ids(HIDDEN_BOOKMARK, r, b), Vec::new());
            Ok(())
        })?;
    }
    steps.run(|v, o| {
        let after = chain_end(v, list, order::prev(v, list, r)?.map_or(0, |p| p + 1))?;
        put_after(o, list, after, r, tree);
        let mut w = Writes::new(v);
        order::remove(&mut w, list, r)?;
        w.finish(o);
        super::identity::removed(v, o, r)?;
        if parent.is_none() {
            super::openings::opening_moved(v, o, tree, r, Some(list.group()), None)?;
        }
        o.put(key::ids(HIDDEN_IN, tree, r), Vec::new());
        start_steps(v, o, tree, Thing::Line(r), false)?;
        super::kinds::version(v, o, tree, at)?;
        match session {
            Some(s) => sessions::activity(v, o, s, tree, at.pos),
            None => Ok(()),
        }
    })?;
    steps.finish(out);
    Ok(())
}

pub fn show(view: &View, out: &mut Out, r: u64) -> Result<(), StoreError> {
    let [tree, group, after] = line_entry(view, r)?.ok_or_else(|| bad("hidden line"))?;
    let parent = parent_now(view, r)?;
    let outer = match parent {
        Some(p) => prune::doomed(view, tree, p)?,
        None => bin::is_hidden(view, tree)?,
    };
    if outer {
        return Err(rejected(format!(
            "message {r} can't come back before what it was deleted from"
        )));
    }
    let list = match parent {
        Some(p) => List::children(p),
        None => List::roots(tree, group),
    };
    let mut steps = Steps::new(view);
    steps.run(|v, o| {
        sessions::restart_walks(v, o, tree)?;
        o.del(after_key(list, after));
        o.del(key::id(HIDDEN_LINE, r));
        o.del(key::ids(HIDDEN_IN, tree, r));
        Ok(())
    })?;
    steps.run(|v, o| {
        let mut shown = after;
        while let Some(x) = shown.checked_sub(1)
            && let Some([_, _, before]) = line_entry(v, x)?
        {
            shown = before;
        }
        let mut w = Writes::new(v);
        let place = shown.checked_sub(1).map_or(Where::First, Where::After);
        order::insert(&mut w, list, r, place)?;
        w.finish(o);
        Ok(())
    })?;
    steps.run(|v, o| {
        super::identity::listed(v, o, r)?;
        if parent.is_none() {
            super::openings::opening_moved(v, o, tree, r, None, Some(group))?;
        }
        start_steps(v, o, tree, Thing::Line(r), true)
    })?;
    let p = key::id(HIDDEN_BOOKMARK, r);
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let b = get_u64(&k, &mut p.len()).ok_or_else(|| bad("hidden bookmark key"))?;
        steps.run(|v, o| {
            o.del(k);
            chat::bookmark_shown(v, o, b, tree)
        })?;
    }
    steps.finish(out);
    Ok(())
}

/// History `tree` goes to the bin as a whole. Its lists stay as they are, since nothing leads to them.
pub fn hide_all(view: &View, out: &mut Out, tree: u64) -> Result<(), StoreError> {
    start_steps(view, out, tree, Thing::Entity(tree), false)
}

pub fn show_all(view: &View, out: &mut Out, tree: u64) -> Result<(), StoreError> {
    start_steps(view, out, tree, Thing::Entity(tree), true)
}

/// The line below `r` is really being deleted, `r` still in its list unless it is hidden. Returns whether it was hidden.
pub fn line_gone(view: &View, out: &mut Out, r: u64, tree: u64, at: Loc) -> Result<bool, StoreError> {
    reject_lines_inside(view, tree, r)?;
    let thing = Thing::Line(r);
    let list = chat::list_of(view, r)?;
    let hidden = line_entry(view, r)?;
    let showing = match get_vals::<4>(view, &thing.key(HIDE_STEP))? {
        Some([_, what, ..]) => {
            end_steps(out, tree, thing, false);
            what == SHOW
        }
        None => false,
    };
    if hidden.is_some() || showing {
        out.add(key::id(prune::PRUNE_TREE, tree), -HIDDEN_ONE);
    }
    let Some([_, _, after]) = hidden else {
        leaves_list(view, out, list, r)?;
        return Ok(false);
    };
    out.del(after_key(list, after));
    leaves_list(view, out, list, r)?;
    out.del(key::id(HIDDEN_LINE, r));
    out.del(key::ids(HIDDEN_IN, tree, r));
    let p = key::id(HIDDEN_BOOKMARK, r);
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let b = get_u64(&k, &mut p.len()).ok_or_else(|| bad("hidden bookmark key"))?;
        out.del(k);
        if let Some(l) = view.get(&key::id(key::POSITION, b))? {
            chat::bookmark_deleted(view, out, b, super::kinds::parse_loc(&l)?, at)?;
        }
    }
    bin::gone(view, out, thing)?;
    Ok(true)
}

/// History `tree` is being really deleted; its openings must be gone.
pub fn start_gone(view: &View, out: &mut Out, tree: u64, at: Loc) -> Result<(), StoreError> {
    if let Some(r) = lines_in(view, tree)?.first() {
        return Err(rejected(format!("message {r} of history {tree} is still in the bin")));
    }
    if !order::root_groups(view, tree)?.is_empty() {
        return Err(rejected(format!("history {tree} still has messages")));
    }
    let thing = Thing::Entity(tree);
    let showing = match get_vals::<4>(view, &thing.key(HIDE_STEP))? {
        Some([_, what, ..]) => {
            end_steps(out, tree, thing, false);
            what == SHOW
        }
        None => false,
    };
    if showing || bin::is_hidden(view, tree)? {
        out.add(key::id(prune::PRUNE_TREE, tree), -HIDDEN_ONE);
    }
    for b in chat::root_bookmarks(view, tree)? {
        if let Some(l) = view.get(&key::id(key::POSITION, b))? {
            chat::bookmark_deleted(view, out, b, super::kinds::parse_loc(&l)?, at)?;
        }
    }
    super::state::hang_deleted(view, out, tree, super::state::Hang::Tree(tree))?;
    sessions::history_deleted(view, out, tree)?;
    super::who::history_deleted(view, out, tree)
}

/// Moves hidden line `h` to `parent` (None: the openings), next to `beside` there if that is in the list, else last.
pub fn moved(view: &View, out: &mut Out, h: u64, beside: Option<u64>, parent: Option<u64>) -> Result<(), StoreError> {
    let [tree, group, after] = line_entry(view, h)?.ok_or_else(|| bad("hidden line"))?;
    let from = match parent_now(view, h)? {
        Some(p) => List::children(p),
        None => List::roots(tree, group),
    };
    let to = match (parent, beside) {
        (Some(p), _) => List::children(p),
        (None, Some(b)) if parent_now(view, b)?.is_none() => chat::list_of(view, b)?,
        (None, _) => List::roots(tree, 0),
    };
    let mut steps = Steps::new(view);
    steps.run(|v, o| leaves_list(v, o, from, h))?;
    steps.run(|v, o| {
        let next = hidden_after(v, from, after)?.filter(|n| *n != h);
        if next.is_none() {
            o.del(after_key(from, after));
        }
        Ok(())
    })?;
    steps.run(|v, o| {
        let beside = match beside {
            Some(b) if order::contains(v, to, b)? => Some(b),
            _ => order::last(v, to)?,
        };
        let end = chain_end(v, to, beside.map_or(0, |b| b + 1))?;
        put_after(o, to, end, h, tree);
        if to.group() == 0 {
            o.del(key::id(chat::MESSAGE_GROUP, h));
        } else {
            o.put(key::id(chat::MESSAGE_GROUP, h), varints(&[to.group()]));
        }
        Ok(())
    })?;
    steps.finish(out);
    Ok(())
}

pub fn next_opening(view: &View, tree: u64, after: Option<u64>) -> Result<Option<u64>, StoreError> {
    let mut group = None;
    if let Some(m) = after {
        let list = chat::list_of(view, m)?;
        if let Some(n) = order::next(view, list, m)? {
            return Ok(Some(n));
        }
        group = Some(list.group());
    }
    match order::root_group_after(view, tree, group)? {
        Some(g) => order::first(view, List::roots(tree, g)),
        None => Ok(None),
    }
}

/// The message after `m`, parents before replies, in the line or history `thing`.
fn next_message(view: &View, tree: u64, thing: Thing, m: u64) -> Result<Option<u64>, StoreError> {
    if let Thing::Line(r) = thing {
        return sessions::walk_next(view, m, r);
    }
    next_in_history(view, tree, m)
}

/// The message after `m` in `tree`, parents before replies.
pub fn next_in_history(view: &View, tree: u64, m: u64) -> Result<Option<u64>, StoreError> {
    if let Some(c) = order::first(view, List::children(m))? {
        return Ok(Some(c));
    }
    let mut x = m;
    while let Some(p) = parent_now(view, x)? {
        if let Some(n) = order::next(view, List::children(p), x)? {
            return Ok(Some(n));
        }
        x = p;
    }
    next_opening(view, tree, Some(x))
}

fn text(view: &View, m: u64) -> Result<Option<Vec<u8>>, StoreError> {
    super::kinds::text_value_of(view, Owner::Message(m), &FieldRef::Code(chat::MES))
}

fn hide_message(steps: &mut Steps, tree: u64, thing: Thing, m: u64, item: Option<Thing>) -> Result<(), StoreError> {
    let line = code(thing);
    if let Some([was, ..]) = steps.run(|v, _| mark(v, m))? {
        if was == line {
            return Ok(());
        }
        // Marked by what it is in, whose restoring doesn't come here since the line is out of its list.
        show_message(steps, tree, m)?;
    }
    let tip = steps.run(|v, o| super::recent_history::tip_hidden(v, o, tree, m))?;
    steps.run(|v, o| {
        let bytes = super::stats::removed(v, o, m)?;
        if let Some(item) = item {
            bin::add_bytes(o, item, bytes);
        }
        let t = text(v, m)?;
        chat::search_text(v, o, tree, m, t.as_deref(), None)?;
        super::greeting_index::remove_first_message(v, o, m)?;
        let entry = tip.map_or([line, 0, 0, 0], |(split, activity)| [line, 1, split, activity]);
        put_mark(v, o, m, Some(entry))
    })
}

fn show_message(steps: &mut Steps, tree: u64, m: u64) -> Result<(), StoreError> {
    let Some([_, tip, split, activity]) = steps.run(|v, _| mark(v, m))? else {
        return Ok(());
    };
    steps.run(|v, o| put_mark(v, o, m, None))?;
    steps.run(|v, o| {
        super::stats::added(v, o, m)?;
        let t = text(v, m)?;
        chat::search_text(v, o, tree, m, None, t.as_deref())?;
        super::greeting_index::refresh_first_message(v, o, m, None, None, None)?;
        super::recent_history::tip_shown(v, o, tree, m, (tip == 1).then_some((split, activity)))
    })
}

/// A tab came to `m`, which may still have to be restored: it isn't a leaf then either.
pub fn tab_came(view: &View, out: &mut Out, m: u64) -> Result<(), StoreError> {
    if let Some([line, 1, ..]) = mark(view, m)? {
        put_mark(view, out, m, Some([line, 0, 0, 0]))?;
    }
    Ok(())
}

/// The last tab at `m` was deleted: if `m` is in the bin, it comes back as a leaf. Returns whether it is.
pub fn tab_gone(view: &View, out: &mut Out, m: u64, split: u64, activity: u64) -> Result<bool, StoreError> {
    let Some([line, ..]) = mark(view, m)? else {
        return Ok(false);
    };
    put_mark(view, out, m, Some([line, 1, split, activity]))?;
    Ok(true)
}

/// One bounded step. What is being restored goes first, so that a step hiding what it is in finds it done; what was
/// hidden first is hidden first.
pub fn step(view: &View, out: &mut Out, picking: &mut Picking) -> Result<bool, StoreError> {
    let p = key::of(HIDE_STEP);
    let mut ready = Vec::new();
    for (k, v) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        if picking.is_held(&k) {
            continue;
        }
        picking.pick(&k, None, "hiding or restoring messages".into());
        let w = Waiting::parse(&k, &v)?;
        if ![prune::PRUNE, HIDE_STEP].iter().any(|of| picking.is_tree_held(*of, w.tree)) {
            ready.push(w);
        }
    }
    let next = ready.into_iter().min_by_key(|w| (w.what == HIDE, w.turn));
    let Some(Waiting { what, turn, thing, tree, next }) = next else {
        return Ok(false);
    };
    let hiding = what == HIDE;
    let doing = if hiding { "hiding" } else { "restoring" };
    let messages = match thing {
        Thing::Line(r) => format!("message {r} and those below it"),
        Thing::Entity(e) => format!("the messages of {e}"),
    };
    picking.pick(&thing.key(HIDE_STEP), Some(tree), format!("{doing} {messages}"));
    let mut steps = Steps::new(view);
    let item = bin::item_of(view, thing)?;
    let mut cur = match (next.checked_sub(1), thing) {
        (Some(m), _) => Some(m),
        (None, Thing::Line(r)) => Some(r),
        (None, Thing::Entity(_)) => next_opening(view, tree, None)?,
    };
    for _ in 0..HIDE_SLICE {
        let Some(m) = cur else { break };
        if hiding {
            hide_message(&mut steps, tree, thing, m, item)?;
        } else {
            show_message(&mut steps, tree, m)?;
        }
        cur = steps.run(|v, _| next_message(v, tree, thing, m))?;
    }
    steps.run(|_, o| {
        match cur {
            Some(m) => o.put(
                thing.key(HIDE_STEP),
                varints(&[tree, what, m + 1, turn]),
            ),
            None if what == SHOW_THEN_HIDE => {
                o.put(thing.key(HIDE_STEP), varints(&[tree, HIDE, 0, turn]));
            }
            None => end_steps(o, tree, thing, !hiding),
        }
        Ok(())
    })?;
    steps.finish(out);
    Ok(true)
}
