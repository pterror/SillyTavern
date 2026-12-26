//! Ends: states that nothing follows, and the lists of them.
//!
//! An end's split is the nearest state above it that several follow, or else the start. Ends with the same split are a
//! group, which is listed by its latest. An alternative that nobody answered while another at its place goes on is an end
//! that isn't listed, unless the user wrote it: with long lines, those would be nearly all of the list.
//!
//! `after` keeps the messages' entries up to date from what a record's derivation has written to the lists of replies.
//! Starts that nothing follows have lists of their own: every chat that was only opened has one. `start_changed` keeps
//! them up to date. Those that a bulk load made, and those of a store from before the lists, are put there in background
//! steps (`list_step`); until then reads work them out.
//!
//! States in the bin leave the lists in background steps (`hidden_lines`); reads skip those still there.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use super::StoreError;
use super::background::Picking;
use super::chat;
use super::chat_query::marks_at;
use super::derive::{Out, Steps, View};
use super::kinds::{get_vals, key, varints};
use super::library::{self, counter};
use super::order::{self, List};
use super::state::{self, Wanted};
use super::{bin, drafts, prune, sessions, stats, who};
use crate::keyspace::val::{Val, counter_value, get_u64, put_u64};

/// m → [history, split (`code`), time (`sessions::time_key`), 1 if listed], for each message m that nothing follows
pub const END: u64 = 260;
/// (history, m)
pub const END_IN: u64 = 261;
/// (history, split, time, m): the listed ends of a group
pub const END_ORDER: u64 = 262;
/// (history, split) → [latest time, its message, how many]
pub const END_GROUP: u64 = 263;
/// (history, time, `code`) → [split]: a history's groups by their latest end
pub const GROUP_RECENT: u64 = 264;
/// (time, history, `code`) → [split]: every history's
pub const GROUP_ALL: u64 = 265;
/// (0, history) or (1, m) → how many states right after the start or m are followed by others
pub const GOING_ON: u64 = 266;
/// history → 1 while nothing follows its start
pub const EMPTY: u64 = 267;
/// history → [time, characters as in `who::WHO`…]: how its start is listed, if nothing follows it
pub const START_LISTED: u64 = 278;
/// (time, history): the listed starts
pub const START_ORDER: u64 = 279;
/// (character, time, history) → [1 if the character is there only as played by the user]: the listed starts it is in
pub const START_LINES: u64 = 280;
/// → [history]: the starts from it on aren't in the lists yet; empty once all are. Without it, none are.
pub const STARTS_FROM: u64 = 281;
/// history: a bulk load made it, and its start isn't in the lists yet
pub const START_WAITING: u64 = 282;
/// (history, activity, b): a history's bookmarks, by the log position that last placed each
pub const BOOKMARK_RECENT: u64 = 269;
/// b → [history, activity]
pub const BOOKMARK_ENTRY: u64 = 270;

/// 0 for a history's start, `m + 1` for message m.
pub fn code(m: Option<u64>) -> u64 {
    m.map_or(0, |m| m + 1)
}

pub fn uncode(c: u64) -> Option<u64> {
    c.checked_sub(1)
}

fn bad(what: &str) -> StoreError {
    StoreError::Entry(format!("bad {what}"))
}

fn numbers<const N: usize>(k: &[u8], mut at: usize) -> Result<[u64; N], StoreError> {
    let mut out = [0; N];
    for n in &mut out {
        *n = get_u64(k, &mut at).ok_or_else(|| bad("list key"))?;
    }
    Ok(out)
}

fn key3(structure: u64, a: u64, b: u64, c: u64) -> Vec<u8> {
    let mut k = key::ids(structure, a, b);
    put_u64(&mut k, c);
    k
}

fn order_key(tree: u64, split: u64, time: u64, m: u64) -> Vec<u8> {
    let mut k = key3(END_ORDER, tree, split, time);
    put_u64(&mut k, m);
    k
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

/// Where alternatives are: after a history's start, or after a message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Place {
    Start(u64),
    After(u64),
}

impl Place {
    fn code(self) -> u64 {
        match self {
            Place::Start(_) => 0,
            Place::After(m) => m + 1,
        }
    }

    fn going_on(self) -> Vec<u8> {
        match self {
            Place::Start(t) => key::ids(GOING_ON, 0, t),
            Place::After(m) => key::ids(GOING_ON, 1, m),
        }
    }

    /// Up to `limit` of the states right after it.
    fn next(self, view: &View, limit: usize) -> Result<Vec<u64>, StoreError> {
        let mut out = Vec::new();
        let mut take = |list| -> Result<(), StoreError> {
            if let Some(f) = order::first(view, list)? {
                out.extend(order::page_from(view, list, f, limit - out.len())?);
            }
            Ok(())
        };
        match self {
            Place::After(m) => take(List::children(m))?,
            Place::Start(t) => {
                for g in order::root_groups(view, t)? {
                    take(List::roots(t, g))?;
                }
            }
        }
        Ok(out)
    }
}

/// Where `m` is listed as an alternative; None if it is gone, or the first of a line that is in the bin or being deleted.
fn place_of(view: &View, m: u64) -> Result<Option<Place>, StoreError> {
    let Some((_, parent)) = chat::message_entry(view, m)? else { return Ok(None) };
    if !order::contains(view, chat::list_of(view, m)?, m)? {
        return Ok(None);
    }
    Ok(Some(match parent {
        Some(p) => Place::After(p),
        None => Place::Start(chat::owner_of(view, m)?),
    }))
}

/// The end `m`'s line comes to without passing alternatives.
fn bottom(view: &View, mut m: u64) -> Result<Option<u64>, StoreError> {
    loop {
        match Place::After(m).next(view, 2)?[..] {
            [] => return Ok(Some(m)),
            [only] => m = only,
            _ => return Ok(None),
        }
    }
}

/// The `code` of the nearest state above `m` that several follow, or of the start.
fn split_above(view: &View, mut m: u64) -> Result<u64, StoreError> {
    while let Some(p) = parent(view, m)? {
        if order::count(view, List::children(p))? > 1 {
            return Ok(p + 1);
        }
        m = p;
    }
    Ok(0)
}

fn end(view: &View, m: u64) -> Result<Option<[u64; 4]>, StoreError> {
    get_vals(view, &key::id(END, m))
}

/// `(history, split, time)` of `m` if it is a listed end.
pub fn listed_end(view: &View, m: u64) -> Result<Option<[u64; 3]>, StoreError> {
    Ok(end(view, m)?.and_then(|[tree, split, time, listed]| (listed == 1).then_some([tree, split, time])))
}

/// Ends of `tree`, listed or not. Those in the bin may be among them for a while.
pub fn ends_in(view: &View, tree: u64) -> Result<Vec<u64>, StoreError> {
    let p = key::id(END_IN, tree);
    view.scan(&p, &key::prefix_end(&p), usize::MAX)?
        .into_iter()
        .map(|(k, _)| numbers::<1>(&k, p.len()).map(|[m]| m))
        .collect()
}

pub fn split_of(view: &View, m: u64) -> Result<Option<Option<u64>>, StoreError> {
    Ok(end(view, m)?.map(|[_, split, ..]| uncode(split)))
}

fn put_group(view: &View, out: &mut Out, tree: u64, split: u64, new: Option<[u64; 3]>) -> Result<(), StoreError> {
    let k = key::ids(END_GROUP, tree, split);
    let old = get_vals::<3>(view, &k)?;
    let latest = |g: Option<[u64; 3]>| g.map(|[time, m, _]| (time, m));
    if latest(old) != latest(new) {
        if let Some((time, m)) = latest(old) {
            out.del(key3(GROUP_RECENT, tree, time, m + 1));
            out.del(key3(GROUP_ALL, time, tree, m + 1));
        }
        if let Some((time, m)) = latest(new) {
            out.put(key3(GROUP_RECENT, tree, time, m + 1), varints(&[split]));
            out.put(key3(GROUP_ALL, time, tree, m + 1), varints(&[split]));
        }
    }
    match new {
        Some(g) => out.put(k, varints(&g)),
        None => out.del(k),
    }
    Ok(())
}

fn unlist(view: &View, out: &mut Out, m: u64, [tree, split, time]: [u64; 3]) -> Result<(), StoreError> {
    out.del(order_key(tree, split, time, m));
    let group = get_vals::<3>(view, &key::ids(END_GROUP, tree, split))?.ok_or_else(|| bad("group of ends"))?;
    let [latest, last, n] = group;
    if n <= 1 {
        return put_group(view, out, tree, split, None);
    }
    let mut next = (latest, last);
    if last == m {
        let p = key::ids(END_ORDER, tree, split);
        for (k, _) in view.scan_vals_rev(&p, &key::prefix_end(&p), 2)? {
            let [t, x] = numbers(&k, p.len())?;
            if x != m {
                next = (t, x);
                break;
            }
        }
    }
    put_group(view, out, tree, split, Some([next.0, next.1, n - 1]))
}

fn list(view: &View, out: &mut Out, m: u64, [tree, split, time]: [u64; 3]) -> Result<(), StoreError> {
    out.put(order_key(tree, split, time, m), Vec::new());
    let [latest, last, n] = get_vals::<3>(view, &key::ids(END_GROUP, tree, split))?.unwrap_or_default();
    let (latest, last) = if n == 0 { (time, m) } else { (latest, last).max((time, m)) };
    put_group(view, out, tree, split, Some([latest, last, n + 1]))
}

/// What `m`'s entry should be; `split` if that is known.
fn wanted(view: &View, m: u64, split: Option<u64>) -> Result<Option<[u64; 4]>, StoreError> {
    if chat::message_entry(view, m)?.is_none()
        || order::count(view, List::children(m))? > 0
        || super::hidden_lines::is_marked(view, m)?
    {
        return Ok(None);
    }
    let Some(place) = place_of(view, m)? else {
        // Taken out in the background, with what is above it.
        return end(view, m);
    };
    let split = match split {
        Some(s) => s,
        None => split_above(view, m)?,
    };
    let passed_over = place.code() == split && counter(view, &place.going_on())? > 0 && !stats::by_user(view, m)?;
    let time = sessions::time_key(chat::message_time(view, m)?);
    Ok(Some([chat::owner_of(view, m)?, split, time, u64::from(!passed_over)]))
}

fn refresh(steps: &mut Steps, m: u64, split: Option<u64>) -> Result<bool, StoreError> {
    let (old, new) = steps.run(|v, _| Ok((end(v, m)?, wanted(v, m, split)?)))?;
    if old == new {
        return Ok(false);
    }
    if let Some([tree, split, time, 1]) = old {
        steps.run(|v, o| unlist(v, o, m, [tree, split, time]))?;
    }
    steps.run(|v, o| {
        if let Some([tree, ..]) = old {
            o.del(key::id(END, m));
            o.del(key::ids(END_IN, tree, m));
        }
        let Some([tree, split, time, listed]) = new else { return Ok(()) };
        o.put(key::id(END, m), varints(&[tree, split, time, listed]));
        o.put(key::ids(END_IN, tree, m), Vec::new());
        if listed == 1 { list(v, o, m, [tree, split, time]) } else { Ok(()) }
    })?;
    Ok(true)
}

/// What a record or background step has written that ends depend on.
#[derive(Default)]
pub struct Touched {
    places: BTreeSet<Place>,
    links: BTreeSet<(Place, u64, u64)>,
    messages: BTreeSet<u64>,
}

impl Touched {
    pub fn is_empty(&self) -> bool {
        self.places.is_empty() && self.links.is_empty() && self.messages.is_empty()
    }

    /// Histories where what follows the start may have changed
    pub fn starts(&self) -> impl Iterator<Item = &u64> {
        self.places.iter().filter_map(|place| match place {
            Place::Start(tree) => Some(tree),
            Place::After(_) => None,
        })
    }

    /// Whether `m` is an end, or listed, may depend on something else about it than what follows it.
    pub fn message(&mut self, m: u64) {
        self.messages.insert(m);
    }

    pub fn key(&mut self, structure: u64, k: &[u8]) -> Result<(), StoreError> {
        let at = key::of(structure).len();
        match structure {
            super::hidden_lines::HIDDEN_MESSAGE => {
                self.messages.insert(numbers::<1>(k, at)?[0]);
            }
            order::LIST_COUNT => {
                let [space, x] = numbers(k, at)?;
                self.places.extend(place_in(space, x));
            }
            order::LIST_LINK => {
                let [space, x, group, m] = numbers(k, at)?;
                if let (Some(place), Some(0)) = (place_in(space, x), k.last()) {
                    self.links.insert((place, group, m));
                }
            }
            _ => {}
        }
        Ok(())
    }
}

fn place_in(space: u64, x: u64) -> Option<Place> {
    match space {
        order::CHILDREN => Some(Place::After(x)),
        order::ROOTS => Some(Place::Start(x)),
        _ => None,
    }
}

/// Brings the entries up to date after the change from `before` to what `steps` sees. Returns the messages whose own
/// entry has changed.
pub fn after(before: &View, steps: &mut Steps, touched: &Touched) -> Result<Vec<u64>, StoreError> {
    let (mut added, mut candidates) = (Vec::new(), BTreeSet::new());
    let mut look: BTreeMap<u64, Option<u64>> = touched.messages.iter().map(|m| (*m, None)).collect();
    let mut removed = 0;
    for (place, group, m) in &touched.links {
        let list = match place {
            Place::After(p) => List::children(*p),
            Place::Start(t) => List::roots(*t, *group),
        };
        let was = order::contains(before, list, *m)?;
        let is = steps.run(|v, _| order::contains(v, list, *m))?;
        if was != is {
            candidates.insert(*m);
            if is {
                added.push((*place, *m));
            } else {
                removed += 1;
                look.insert(*m, None);
            }
        }
    }
    for place in &touched.places {
        let was = place.next(before, 2)?;
        let is = steps.run(|v, _| place.next(v, 2))?;
        match place {
            Place::After(p) => {
                if was.is_empty() != is.is_empty() {
                    candidates.insert(*p);
                }
                look.entry(*p).or_default();
                // Whether these two are the ends' split depends on whether there are others.
                let (known, one) = match (&was[..], &is[..]) {
                    ([old], [_, _]) => (Some(p + 1), *old),
                    ([], [_]) => continue,
                    (_, [only]) => (None, *only),
                    _ => continue,
                };
                if let Some(e) = steps.run(|v, _| match place_of(v, one)? {
                    Some(at) if at == *place => bottom(v, one),
                    _ => Ok(None),
                })? {
                    look.insert(e, known);
                }
            }
            Place::Start(t) => {
                if was.is_empty() != is.is_empty() {
                    let by = if is.is_empty() { 1 } else { -1 };
                    steps.run(|_, o| {
                        o.add(key::id(EMPTY, *t), by);
                        Ok(())
                    })?;
                }
            }
        }
    }
    let alone = added.len() == 1 && removed == 0;
    for (place, m) in added {
        let Some(e) = steps.run(|v, _| bottom(v, m))? else { continue };
        let several = steps.run(|v, _| Ok(place.next(v, 2)?.len() > 1))?;
        let split = match place {
            Place::Start(_) => Some(0),
            Place::After(p) if several => Some(p + 1),
            // It goes on from what was an end, and splits off where that did.
            Place::After(p) if alone => end(before, p)?.map(|[_, split, ..]| split),
            Place::After(_) => None,
        };
        look.insert(e, split);
    }
    let goes_on = |v: &View, m: u64| -> Result<Option<Place>, StoreError> {
        Ok(match order::count(v, List::children(m))? {
            0 => None,
            _ => place_of(v, m)?,
        })
    };
    let mut by: BTreeMap<Place, i64> = BTreeMap::new();
    for m in candidates {
        let (was, is) = (goes_on(before, m)?, steps.run(|v, _| goes_on(v, m))?);
        if was != is {
            *by.entry(was.or(is).expect("they differ")).or_default() += if was.is_some() { -1 } else { 1 };
            if let (Some(_), Some(is)) = (was, is) {
                *by.entry(is).or_default() += 1;
            }
        }
    }
    for (place, by) in by.into_iter().filter(|(_, by)| *by != 0) {
        let was = counter(before, &place.going_on())?;
        steps.run(|_, o| {
            o.add(place.going_on(), by);
            Ok(())
        })?;
        if (was > 0) != (was + by > 0) {
            for m in steps.run(|v, _| place.next(v, usize::MAX))? {
                if steps.run(|v, _| Ok(end(v, m)?.is_some()))? {
                    look.entry(m).or_default();
                }
            }
        }
    }
    let mut changed = Vec::new();
    for (m, split) in look {
        if refresh(steps, m, split)? {
            changed.push(m);
        }
    }
    Ok(changed)
}

pub fn history_created(out: &mut Out, tree: u64) {
    out.add(key::id(EMPTY, tree), 1);
}

/// History `tree`, with nothing left after its start, is being really deleted.
pub fn history_deleted(out: &mut Out, tree: u64) {
    out.add(key::id(EMPTY, tree), -1);
}

/// When `tree`'s start, which nothing follows, was last changed; None if it isn't listed: it holds only people, and
/// nothing else is known of it. What is typed there counts, but not when.
fn start_time(view: &View, tree: u64) -> Result<Option<u64>, StoreError> {
    let Some((library::HISTORY, _, added)) = library::entity_info(view, tree)? else {
        return Ok(None);
    };
    if bin::is_hidden(view, tree)? {
        return Ok(None);
    }
    let mut kept = who::described(view, tree)?
        || drafts::any_at_start(view, tree)?
        || !chat::root_bookmarks(view, tree)?.is_empty();
    let mut time = added as i64;
    for s in state::stated(view, tree, None, &Wanted::All, false)? {
        let l = state::change_loc(view, s.change)?.ok_or_else(|| bad("state entry"))?;
        time = time.max(chat::time_at(&view.record(l.pos)?.0, 2));
        kept |= s.json.is_some() && who::present_key(&s.key).is_none();
    }
    Ok(kept.then(|| sessions::time_key(time)))
}

/// The first history whose start `list_step` hasn't come to; None once it is through.
fn starts_from(view: &View) -> Result<Option<u64>, StoreError> {
    match view.get(&key::of(STARTS_FROM))? {
        None => Ok(Some(0)),
        Some(b) if b.is_empty() => Ok(None),
        Some(b) => super::kinds::parse_varints::<1>(&b).map(|[tree]| Some(tree)),
    }
}

/// Of the next `limit` entries of `EMPTY` from history `from` on, the histories whose start nothing follows, and where to
/// go on from; None: there are no more.
fn empty_from(view: &View, from: u64, limit: usize) -> Result<(Vec<u64>, Option<u64>), StoreError> {
    let p = key::of(EMPTY);
    let found = view.scan(&key::id(EMPTY, from), &key::prefix_end(&p), limit)?;
    let next = match found.last() {
        Some((k, _)) if found.len() == limit => Some(numbers::<1>(k, p.len())?[0] + 1),
        _ => None,
    };
    let mut trees = Vec::new();
    for (k, v) in found {
        if counter_value(&v).unwrap_or(0) > 0 {
            trees.push(numbers::<1>(&k, p.len())?[0]);
        }
    }
    Ok((trees, next))
}

/// Histories whose start may belong in the lists but isn't there yet.
fn unlisted(view: &View) -> Result<BTreeSet<u64>, StoreError> {
    let mut trees = BTreeSet::new();
    if let Some(from) = starts_from(view)? {
        trees.extend(empty_from(view, from, usize::MAX)?.0);
    }
    let p = key::of(START_WAITING);
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        trees.insert(numbers::<1>(&k, p.len())?[0]);
    }
    Ok(trees)
}

/// What the start of `tree` is listed by may have changed.
pub fn start_changed(view: &View, out: &mut Out, tree: u64) -> Result<(), StoreError> {
    let waiting = key::id(START_WAITING, tree);
    if view.is_bulk() {
        // Some of what it is listed by is in other partitions.
        out.put(waiting, Vec::new());
        return Ok(());
    }
    if view.get(&waiting)?.is_some() {
        return Ok(());
    }
    if view.get(&key::of(STARTS_FROM))?.is_none() && empty_from(view, 0, 2)?.0 == [tree] {
        out.put(key::of(STARTS_FROM), Vec::new());
    } else if starts_from(view)?.is_some_and(|from| tree >= from) {
        return Ok(());
    }
    list_start(view, out, tree)
}

fn list_start(view: &View, out: &mut Out, tree: u64) -> Result<(), StoreError> {
    let k = key::id(START_LISTED, tree);
    let old = who::row_of(view, &k)?;
    let mut row = Vec::new();
    if counter(view, &key::id(EMPTY, tree))? > 0
        && let Some(time) = start_time(view, tree)?
    {
        row.push(time);
        row.extend(who::codes(&who::who(view, tree, None)?));
    }
    if old == row {
        return Ok(());
    }
    if let [time, codes @ ..] = &old[..] {
        out.del(key::ids(START_ORDER, *time, tree));
        for c in codes {
            out.del(key3(START_LINES, c / 2, *time, tree));
        }
    }
    if let [time, codes @ ..] = &row[..] {
        out.put(key::ids(START_ORDER, *time, tree), Vec::new());
        for c in codes {
            out.put(key3(START_LINES, c / 2, *time, tree), varints(&[c % 2]));
        }
    }
    who::put_row(out, k, &row);
    Ok(())
}

/// Starts to list in a step.
const LIST_SLICE: usize = 256;

pub fn list_step(view: &View, out: &mut Out, picking: &mut Picking) -> Result<bool, StoreError> {
    if let Some(from) = starts_from(view)? {
        let (trees, next) = empty_from(view, from, LIST_SLICE)?;
        // The first history of a store without any writes that itself.
        if from > 0 || next.is_some() || !trees.is_empty() {
            for tree in trees {
                list_start(view, out, tree)?;
                let waiting = key::id(START_WAITING, tree);
                if view.get(&waiting)?.is_some() {
                    out.del(waiting);
                }
            }
            out.put(
                key::of(STARTS_FROM),
                next.map_or_else(Vec::new, |tree| varints(&[tree])),
            );
            return Ok(true);
        }
    }
    let waiting = picking.next(view, START_WAITING, LIST_SLICE, |_, _| false)?;
    let any = !waiting.is_empty();
    for (k, _) in waiting {
        picking.pick(&k, None, "listing starts".into());
        let [tree] = numbers(&k, key::of(START_WAITING).len())?;
        picking.pick(&k, None, format!("listing the start of chat {tree}"));
        list_start(view, out, tree)?;
        out.del(k);
    }
    Ok(any)
}

#[cfg(test)]
pub fn any_to_list(view: &View) -> Result<bool, StoreError> {
    Ok(!unlisted(view)?.is_empty())
}

/// What a list of ends covers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    All,
    History(u64),
    /// Those that go through a message right after a history's start: (history, message)
    Line(u64, u64),
    /// Those a character is or was in
    Character(u64),
}

/// Place in a list: (time, history, `code`). Lists go from the greatest down.
pub type Cursor = [u64; 3];

/// A group in a list, by its latest end.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    pub history: u64,
    /// None: the start
    pub at: Option<u64>,
    pub split: Option<u64>,
    /// Ends in the group, of those the list covers
    pub count: u64,
    /// Whether the character the list is for is there only as played by the user
    pub played: bool,
    pub cursor: Cursor,
}

impl Row {
    pub fn time(&self) -> i64 {
        self.cursor[0] as i64 - (1 << 53)
    }
}

/// Up to `limit` listed starts after `after`, latest first.
fn listed_starts(
    view: &View,
    scope: Scope,
    after: Option<Cursor>,
    limit: usize,
) -> Result<Vec<Row>, StoreError> {
    let p = match scope {
        Scope::All => key::of(START_ORDER),
        Scope::Character(c) => key::id(START_LINES, c),
        Scope::History(_) | Scope::Line(..) => return Ok(Vec::new()),
    };
    let to = after.map_or_else(
        || key::prefix_end(&p),
        |[time, tree, code]| {
            let mut k = p.clone();
            put_u64(&mut k, time);
            put_u64(&mut k, tree);
            if code == 0 { k } else { key::prefix_end(&k) }
        },
    );
    let mut out = Vec::new();
    for (k, v) in view.scan_vals_rev(&p, &to, limit)? {
        let [time, tree] = numbers(&k, p.len())?;
        let played = matches!(scope, Scope::Character(_)) && v == Val::Put(varints(&[1]));
        out.push(Row {
            history: tree,
            at: None,
            split: None,
            count: 1,
            played,
            cursor: [time, tree, 0],
        });
    }
    Ok(out)
}

/// The starts that `listed_starts` doesn't have, the latest last. Of a line, its end if that splits off at the start.
fn start_rows(view: &View, scope: Scope) -> Result<Vec<Row>, StoreError> {
    let trees = match scope {
        Scope::Line(tree, first) => {
            // The group that splits off at the start is of other lines too, but for this.
            let e = match bottom(view, first)? {
                Some(e) if !prune::doomed(view, tree, e)? => e,
                _ => return Ok(Vec::new()),
            };
            return Ok(listed_end(view, e)?
                .filter(|[_, split, _]| *split == 0)
                .map(|[_, _, time]| Row {
                    history: tree,
                    at: Some(e),
                    split: None,
                    count: 1,
                    played: false,
                    cursor: [time, tree, e + 1],
                })
                .into_iter()
                .collect());
        }
        Scope::History(tree) => vec![tree],
        Scope::All | Scope::Character(_) => unlisted(view)?.into_iter().collect(),
    };
    let mut out = Vec::new();
    for tree in trees {
        if counter(view, &key::id(EMPTY, tree))? <= 0 {
            continue;
        }
        let played = match scope {
            Scope::Character(c) => match who::who(view, tree, None)?.get(&c) {
                Some(played) => *played,
                None => continue,
            },
            _ => false,
        };
        if let Some(time) = start_time(view, tree)? {
            out.push(Row { history: tree, at: None, split: None, count: 1, played, cursor: [time, tree, 0] });
        }
    }
    out.sort_unstable_by_key(|r| r.cursor);
    Ok(out)
}

/// The latest end of a group that isn't on its way out, of those with `character` in them.
fn latest(view: &View, tree: u64, split: u64, character: Option<u64>) -> Result<Option<u64>, StoreError> {
    let page = group(view, tree, uncode(split), character, None, 1)?;
    Ok(page.first().map(|e| e.at))
}

fn prefix(scope: Scope) -> Vec<u8> {
    match scope {
        Scope::All => key::of(GROUP_ALL),
        Scope::History(tree) | Scope::Line(tree, _) => key::id(GROUP_RECENT, tree),
        Scope::Character(c) => key::id(who::LINES, c),
    }
}

fn cursor_key(scope: Scope, [time, tree, code]: Cursor) -> Vec<u8> {
    let mut k = prefix(scope);
    put_u64(&mut k, time);
    if matches!(scope, Scope::All | Scope::Character(_)) {
        put_u64(&mut k, tree);
    }
    put_u64(&mut k, code);
    k
}

/// The row that `cursor` stands for in the index of `scope`, if that has one there.
fn row_at(view: &View, scope: Scope, cursor: Cursor) -> Result<Option<Row>, StoreError> {
    let [_, tree, code] = cursor;
    let m = uncode(code).ok_or_else(|| bad("list key"))?;
    let mut row = Row { history: tree, at: Some(m), split: None, count: 0, played: false, cursor };
    if let Scope::Character(c) = scope {
        let Some([_, split, _]) = listed_end(view, m)? else { return Ok(None) };
        if latest(view, tree, split, Some(c))? != Some(m) {
            return Ok(None);
        }
        row.split = uncode(split);
        row.count = who::ends_with(view, c, tree, split)?;
        row.played = who::character_at(view, c, m)? == Some(true);
        return Ok(Some(row));
    }
    let k = cursor_key(scope, cursor);
    let [split] = get_vals::<1>(view, &k)?.ok_or_else(|| bad("list key"))?;
    if let Scope::Line(_, first) = scope {
        match uncode(split) {
            Some(s) if prune::under(view, tree, first, s)? => {}
            _ => return Ok(None),
        }
    }
    let Some(at) = latest(view, tree, split, None)? else { return Ok(None) };
    row.at = Some(at);
    row.split = uncode(split);
    row.count = get_vals::<3>(view, &key::ids(END_GROUP, tree, split))?.map_or(0, |[_, _, n]| n);
    Ok(Some(row))
}

/// Up to `limit` listed or bookmarked ends of `tree` after `after`, each a row of its own, the last written first.
pub fn each(view: &View, tree: u64, after: Option<Cursor>, limit: usize) -> Result<Vec<Row>, StoreError> {
    let p = key::id(END_IN, tree);
    let mut to = match after {
        Some([.., 0]) => return Ok(Vec::new()),
        Some([.., code]) => key::ids(END_IN, tree, code - 1),
        None => key::prefix_end(&p),
    };
    let mut out = Vec::new();
    loop {
        let batch = view.scan_vals_rev(&p, &to, limit.min(64))?;
        let Some((last, _)) = batch.last() else { break };
        to.clone_from(last);
        for (k, _) in batch {
            let [m] = numbers(&k, p.len())?;
            let Some([_, split, time, listed]) = end(view, m)? else { continue };
            if listed == 0 && marks_at(view, tree, Some(m))?.is_empty() || prune::doomed(view, tree, m)? {
                continue;
            }
            let count = match listed {
                0 => 1,
                _ => get_vals::<3>(view, &key::ids(END_GROUP, tree, split))?.map_or(1, |[_, _, n]| n),
            };
            out.push(Row {
                history: tree,
                at: Some(m),
                split: uncode(split),
                count,
                played: false,
                cursor: [time, tree, code(Some(m))],
            });
            if out.len() == limit {
                return Ok(out);
            }
        }
    }
    out.extend(start_rows(view, Scope::History(tree))?);
    Ok(out)
}

/// Up to `limit` rows after `after`, latest first.
pub fn rows(view: &View, scope: Scope, after: Option<Cursor>, limit: usize) -> Result<Vec<Row>, StoreError> {
    const BATCH: usize = 64;
    let mut starts = start_rows(view, scope)?;
    starts.retain(|r| after.is_none_or(|a| r.cursor < a));
    starts.extend(listed_starts(view, scope, after, limit)?);
    starts.sort_unstable_by_key(|r| r.cursor);
    let p = prefix(scope);
    let mut to = after.map_or_else(|| key::prefix_end(&p), |a| cursor_key(scope, a));
    let mut out = Vec::new();
    loop {
        let batch = view.scan_vals_rev(&p, &to, BATCH)?;
        for (k, _) in &batch {
            let cursor = match scope {
                Scope::All | Scope::Character(_) => numbers::<3>(k, p.len())?,
                Scope::History(tree) | Scope::Line(tree, _) => {
                    let [time, code] = numbers(k, p.len())?;
                    [time, tree, code]
                }
            };
            while out.len() < limit
                && let Some(s) = starts.pop_if(|s| s.cursor > cursor)
            {
                out.push(s);
            }
            if out.len() == limit {
                return Ok(out);
            }
            out.extend(row_at(view, scope, cursor)?);
        }
        match batch.last() {
            Some((k, _)) if batch.len() == BATCH => to.clone_from(k),
            _ => break,
        }
    }
    starts.reverse();
    out.extend(starts);
    out.truncate(limit);
    Ok(out)
}

/// An end in its group; `cursor` is (time, message).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Member {
    pub at: u64,
    pub played: bool,
    pub cursor: [u64; 2],
}

/// Up to `limit` listed ends that split off at `split` (None: the start), latest first, of those with `character` in them.
pub fn group(
    view: &View,
    tree: u64,
    split: Option<u64>,
    character: Option<u64>,
    after: Option<[u64; 2]>,
    limit: usize,
) -> Result<Vec<Member>, StoreError> {
    let p = key::ids(END_ORDER, tree, code(split));
    let mut to = after.map_or_else(|| key::prefix_end(&p), |[time, m]| order_key(tree, code(split), time, m));
    let mut out = Vec::new();
    while out.len() < limit {
        let batch = view.scan_vals_rev(&p, &to, limit.min(64))?;
        let Some((last, _)) = batch.last() else { break };
        to.clone_from(last);
        for (k, _) in batch {
            let [time, m] = numbers(&k, p.len())?;
            let played = match character {
                Some(c) => match who::character_at(view, c, m)? {
                    Some(played) => played,
                    None => continue,
                },
                None => false,
            };
            if out.len() < limit && !prune::doomed(view, tree, m)? {
                out.push(Member { at: m, played, cursor: [time, m] });
            }
        }
    }
    Ok(out)
}

/// How many lines with a listed end go through `at` (None: the start), besides the one that ends at `end`.
pub fn other_lines(view: &View, tree: u64, at: Option<u64>, end: Option<u64>) -> Result<u64, StoreError> {
    let below = |m| match at {
        Some(at) => prune::under(view, tree, at, m),
        None => Ok(true),
    };
    let own = match end {
        Some(e) => listed_end(view, e)?.is_some_and(|[t, ..]| t == tree) && below(e)?,
        None => false,
    };
    if let Some(at) = at
        && let Some(only) = bottom(view, at)?
    {
        return Ok(u64::from(!own && Some(only) != end && listed_end(view, only)?.is_some()));
    }
    let p = key::id(END_GROUP, tree);
    let mut lines = 0;
    for (k, v) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let [split] = numbers(&k, p.len())?;
        if at.is_none() || matches!(uncode(split), Some(s) if below(s)?) {
            let [_, _, n] = super::kinds::parse_varints::<3>(&v)?;
            lines += n;
        }
    }
    Ok(lines - u64::from(own))
}

/// Bookmark `b` of `tree` was placed by the record at log position `pos`.
pub fn bookmark_placed(view: &View, out: &mut Out, b: u64, tree: u64, pos: u64) -> Result<(), StoreError> {
    bookmark_gone(view, out, b)?;
    out.put(key::id(BOOKMARK_ENTRY, b), varints(&[tree, pos]));
    out.put(key3(BOOKMARK_RECENT, tree, pos, b), Vec::new());
    Ok(())
}

pub fn bookmark_list_key(view: &View, b: u64) -> Result<Option<Vec<u8>>, StoreError> {
    Ok(get_vals::<2>(view, &key::id(BOOKMARK_ENTRY, b))?.map(|[tree, pos]| key3(BOOKMARK_RECENT, tree, pos, b)))
}

pub fn bookmark_gone(view: &View, out: &mut Out, b: u64) -> Result<(), StoreError> {
    if let Some([tree, pos]) = get_vals::<2>(view, &key::id(BOOKMARK_ENTRY, b))? {
        out.del(key::id(BOOKMARK_ENTRY, b));
        out.del(key3(BOOKMARK_RECENT, tree, pos, b));
    }
    Ok(())
}

/// A bookmark in the list of a history's: where it is (None: the start), and its place, (activity, bookmark).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Bookmark {
    pub bookmark: u64,
    pub at: Option<u64>,
    pub cursor: [u64; 2],
}

/// Up to `limit` of `tree`'s bookmarks after `after`, the last placed first.
pub fn bookmarks(
    view: &View,
    tree: u64,
    after: Option<[u64; 2]>,
    limit: usize,
) -> Result<Vec<Bookmark>, StoreError> {
    let p = key::id(BOOKMARK_RECENT, tree);
    let to = after.map_or_else(|| key::prefix_end(&p), |[pos, b]| key3(BOOKMARK_RECENT, tree, pos, b));
    let mut out = Vec::new();
    for (k, _) in view.scan_vals_rev(&p, &to, limit)? {
        let cursor @ [_, b] = numbers(&k, p.len())?;
        out.push(Bookmark { bookmark: b, at: chat::bookmark_at(view, b)?, cursor });
    }
    Ok(out)
}
