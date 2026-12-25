//! Who is or was in a chat, the chats of a character, and starts by what they hold.
//!
//! In a chat are the characters stated to be present at a point of it (`present:<id>` with a value) and those who speak
//! in it. A point where someone new comes in has everyone's set (`WHO`); every message's `DEPTH` entry names the nearest
//! such point at or above it. When that changes above other messages, `sessions::depth_step` goes through them.
//!
//! `LINES` lists what `recent_history` shows of a history, tips and bookmarks, under each character of their chat.
//! `after` keeps it and the rest up to date from what a record's derivation has written.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use super::StoreError;
use super::chat::{self, Speaker};
use super::chat_query::Js;
use super::damage::readable;
use super::derive::{Deriver, Loc, Out, Steps, View};
use super::kinds::{dead, get_vals, id, key, loc_bytes, parse_loc, parse_varints, varints};
use super::library::{self, CHARACTER, counter};
use super::state::{self, Hang};
use super::{bin, hidden_lines, item_order, order, recent_history, sessions, stats};
use crate::keyspace::val::{get_u64, put_u64};
use crate::log::format::{FieldRef, Record, Value};

/// (history, point: 0 for the start, else message + 1) → each character's id * 2, + 1 if only the user played it
pub const WHO: u64 = 111;
/// (character, history) → how many `WHO` there have it
pub const WHO_IN: u64 = 113;
/// (kind, x) → [history, activity, characters as in `WHO`…]: how x is listed in `LINES`
pub const LISTED: u64 = 114;
/// (character, activity, history, kind, x) → [1 if only the user played it]
pub const LINES: u64 = 115;
/// history → hash of what its start holds; absent for an empty one
pub const START_HASH: u64 = 93;
/// (hash, history)
pub const START: u64 = 94;
/// character → location of its `characterErased`
pub const ERASED: u64 = 116;

const TIP: u64 = 0;
const BOOKMARK: u64 = 1;

pub const PRESENT: &[u8] = b"present:";

type Set = BTreeMap<u64, bool>;

fn bad(what: &str) -> StoreError {
    StoreError::Entry(format!("bad {what}"))
}

fn add(set: &mut Set, c: u64, played: bool) {
    let only = set.entry(c).or_insert(played);
    *only &= played;
}

fn codes(set: &Set) -> impl Iterator<Item = u64> + '_ {
    set.iter().map(|(c, played)| c * 2 + u64::from(*played))
}

fn all_varints(b: &[u8]) -> Result<Vec<u64>, StoreError> {
    let mut at = 0;
    let mut out = Vec::new();
    while at < b.len() {
        out.push(crate::log::format::get_uvarint(b, &mut at).map_err(|_| bad("character set"))?);
    }
    Ok(out)
}

fn set_of(codes: &[u64]) -> Set {
    codes.iter().map(|c| (c / 2, c % 2 == 1)).collect()
}

fn set_at(view: &View, tree: u64, point: u64) -> Result<Set, StoreError> {
    Ok(match view.get(&key::ids(WHO, tree, point))? {
        Some(b) => set_of(&all_varints(&b)?),
        None => Set::new(),
    })
}

/// Who is or was in the chat from `at` (None: the start) up, each with whether only the user played it. While
/// `sessions::depths_pending`, this may be from before the change being worked through.
pub fn who(view: &View, tree: u64, at: Option<u64>) -> Result<Set, StoreError> {
    let point = match at {
        Some(m) => sessions::depth_entry(view, m)?.map_or(0, |[_, _, who]| who),
        None => 0,
    };
    set_at(view, tree, point)
}

pub fn present_key(f: &FieldRef) -> Option<u64> {
    match f {
        FieldRef::Key(k) => std::str::from_utf8(k.strip_prefix(PRESENT)?).ok()?.parse().ok(),
        FieldRef::Code(_) => None,
    }
}

/// Those `hang` itself brings in.
fn own(view: &View, hang: Hang) -> Result<Set, StoreError> {
    let mut set = Set::new();
    let mut stated = BTreeMap::new();
    for (c, active) in state::changes_at(view, hang)? {
        let l = state::change_loc(view, c)?.ok_or_else(|| bad("state entry"))?;
        let (r, _) = view.record(l.pos)?;
        if let (true, Some(who)) = (active, present_key(super::kinds::field(&r, 6))) {
            stated.insert(who, matches!(r.values[7], Value::Text(_)));
        }
    }
    for (c, _) in stated.into_iter().filter(|(_, present)| *present) {
        add(&mut set, c, false);
    }
    if let Hang::Message(m) = hang {
        let (_, append) = chat::require_message(view, m)?;
        if let Speaker::Character(c) = chat::speaker_of(view, m, &append)? {
            add(&mut set, c, stats::by_user(view, m)?);
        }
    }
    Ok(set)
}

fn put_set(view: &View, out: &mut Out, tree: u64, point: u64, new: Option<&Set>) -> Result<bool, StoreError> {
    let k = key::ids(WHO, tree, point);
    let old = view.get(&k)?;
    let entry = new.map(|s| varints(&codes(s).collect::<Vec<_>>()));
    if old == entry {
        return Ok(false);
    }
    let before = match &old {
        Some(b) => set_of(&all_varints(b)?),
        None => Set::new(),
    };
    let none = Set::new();
    let after = new.unwrap_or(&none);
    for c in after.keys().filter(|c| !before.contains_key(c)) {
        out.add(key::ids(WHO_IN, *c, tree), 1);
    }
    for c in before.keys().filter(|c| !after.contains_key(c)) {
        out.add(key::ids(WHO_IN, *c, tree), -1);
        forget_erased(view, out, *c, tree)?;
    }
    match entry {
        Some(e) => out.put(k, e),
        None => out.del(k),
    }
    Ok(true)
}

/// Histories `c` is or was in, those in the bin or being deleted included.
fn histories_of(view: &View, c: u64) -> Result<Vec<u64>, StoreError> {
    let p = key::id(WHO_IN, c);
    let mut out = Vec::new();
    for (k, v) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        if crate::keyspace::val::counter_value(&v).unwrap_or(0) > 0 {
            out.push(get_u64(&k, &mut p.len()).ok_or_else(|| bad("character history key"))?);
        }
    }
    Ok(out)
}

/// The name of an erased character goes with the last message or start that had it; `tree` is about to have it once
/// less.
fn forget_erased(view: &View, out: &mut Out, c: u64, tree: u64) -> Result<(), StoreError> {
    let Some(b) = view.get(&key::id(ERASED, c))? else {
        return Ok(());
    };
    if counter(view, &key::ids(WHO_IN, c, tree))? > 1 || histories_of(view, c)?.iter().any(|t| *t != tree) {
        return Ok(());
    }
    dead(out, parse_loc(&b)?);
    out.del(key::id(ERASED, c));
    Ok(())
}

/// `m`'s `DEPTH` entry and set, given its parent and whom it brings in.
fn placed(view: &View, tree: u64, m: u64, parent: Option<u64>, own: &Set) -> Result<(Vec<u8>, Option<Set>), StoreError> {
    let [depth, jump, above] = sessions::below(view, parent)?;
    if own.is_empty() {
        return Ok((varints(&[depth, jump, above]), None));
    }
    let base = set_at(view, tree, above)?;
    let mut set = base.clone();
    for (c, played) in own {
        add(&mut set, *c, *played);
    }
    Ok(if set == base {
        (varints(&[depth, jump, above]), None)
    } else {
        (varints(&[depth, jump, m + 1]), Some(set))
    })
}

pub fn appended(view: &View, out: &mut Out, rec: &Record) -> Result<(), StoreError> {
    let (m, tree) = (id(rec, chat::APPEND_ID), id(rec, chat::APPEND_OWNER));
    let mut own = Set::new();
    if let Speaker::Character(c) = chat::speaker_in(rec)? {
        let flag = |shift: u32| id(rec, chat::APPEND_FLAGS) >> shift & 3;
        let by_user = flag(chat::FLAG_IS_USER) == 1 && flag(chat::FLAG_IS_SYSTEM) != 2;
        add(&mut own, c, by_user);
    }
    let (entry, set) = placed(view, tree, m, chat::opt_id(rec, chat::APPEND_PARENT), &own)?;
    out.put(key::id(sessions::DEPTH, m), entry);
    put_set(view, out, tree, m + 1, set.as_ref())?;
    Ok(())
}

/// Works out `m`'s entry again from its parent's. Returns whether it changed.
pub fn refresh(view: &View, out: &mut Out, tree: u64, m: u64) -> Result<bool, StoreError> {
    let (_, parent) = chat::message_entry(view, m)?.ok_or_else(|| bad("message"))?;
    let (entry, set) = placed(view, tree, m, parent, &own(view, Hang::Message(m))?)?;
    let k = key::id(sessions::DEPTH, m);
    let moved = view.get(&k)?.as_deref() != Some(&entry[..]);
    if moved {
        out.put(k, entry);
    }
    Ok(put_set(view, out, tree, m + 1, set.as_ref())? || moved)
}

pub fn message_gone(view: &View, out: &mut Out, tree: u64, m: u64) -> Result<(), StoreError> {
    out.del(key::id(sessions::DEPTH, m));
    put_set(view, out, tree, m + 1, None).map(drop)
}

fn line_key((c, activity, tree, kind, x): (u64, u64, u64, u64, u64)) -> Vec<u8> {
    let mut k = key::ids(LINES, c, activity);
    for v in [tree, kind, x] {
        put_u64(&mut k, v);
    }
    k
}

/// `(history, activity, where)` of a tip or bookmark if `recent_history` lists it.
fn listed(view: &View, kind: u64, x: u64) -> Result<Option<(u64, u64, Option<u64>)>, StoreError> {
    if kind == TIP {
        return Ok(recent_history::tip_of(view, x)?.map(|(tree, activity)| (tree, activity, Some(x))));
    }
    Ok(recent_history::listed_bookmark(view, x)?.map(|(tree, activity, at)| (tree, activity, at)))
}

fn relist(view: &View, out: &mut Out, kind: u64, x: u64) -> Result<(), StoreError> {
    let mut row = Vec::new();
    if let Some((tree, activity, at)) = listed(view, kind, x)? {
        let set = who(view, tree, at)?;
        if !set.is_empty() {
            row = vec![tree, activity];
            row.extend(codes(&set));
        }
    }
    let k = key::ids(LISTED, kind, x);
    let old = match view.get(&k)? {
        Some(b) => all_varints(&b)?,
        None => Vec::new(),
    };
    if old == row {
        return Ok(());
    }
    let keys = |row: &[u64]| -> Vec<(Vec<u8>, u64)> {
        let [tree, activity, codes @ ..] = row else { return Vec::new() };
        codes.iter().map(|c| (line_key((c / 2, *activity, *tree, kind, x)), c % 2)).collect()
    };
    for (k, _) in keys(&old) {
        out.del(k);
    }
    for (k, played) in keys(&row) {
        out.put(k, varints(&[played]));
    }
    if row.is_empty() {
        out.del(k);
    } else {
        out.put(k, varints(&row));
    }
    Ok(())
}

/// Lists the tip and bookmarks at `m` again.
pub fn relist_at(steps: &mut Steps, m: u64) -> Result<(), StoreError> {
    steps.run(|v, o| relist(v, o, TIP, m))?;
    for b in steps.run(|v, _| chat::bookmarks_at(v, m))? {
        steps.run(|v, o| relist(v, o, BOOKMARK, b))?;
    }
    Ok(())
}

fn message_changed(steps: &mut Steps, m: u64) -> Result<(), StoreError> {
    let Some(tree) = steps.run(|v, _| match chat::message_entry(v, m)? {
        Some(_) => chat::owner_of(v, m).map(Some),
        None => Ok(None),
    })?
    else {
        return Ok(());
    };
    if !steps.run(|v, o| refresh(v, o, tree, m))? {
        return Ok(());
    }
    relist_at(steps, m)?;
    steps.run(|v, o| {
        let below = order::count(v, order::List::children(m))? > 0 || !hidden_lines::below(v, m)?.is_empty();
        if below { sessions::walk_from(v, o, tree, Some(m)) } else { Ok(()) }
    })
}

/// In a bulk load, a history is in another partition.
fn exists(view: &View, tree: u64) -> Result<bool, StoreError> {
    Ok(view.is_bulk() || library::entity_info(view, tree)?.is_some())
}

fn start_changed(steps: &mut Steps, tree: u64) -> Result<(), StoreError> {
    if !steps.run(|v, _| exists(v, tree))? {
        return steps.run(|v, o| put_set(v, o, tree, 0, None).map(drop));
    }
    let changed = steps.run(|v, o| {
        let set = own(v, Hang::Tree(tree))?;
        put_set(v, o, tree, 0, Some(&set).filter(|s| !s.is_empty()))
    })?;
    if !changed {
        return Ok(());
    }
    for b in steps.run(|v, _| chat::root_bookmarks(v, tree))? {
        steps.run(|v, o| relist(v, o, BOOKMARK, b))?;
    }
    steps.run(|v, o| sessions::walk_from(v, o, tree, None))
}

fn hash(f: &FieldRef, json: &[u8]) -> u64 {
    let mut b = match f {
        FieldRef::Code(c) => format!("{c}").into_bytes(),
        FieldRef::Key(k) => k.clone(),
    };
    b.push(0);
    let name = crc32c::crc32c(&b);
    let value = crc32c::crc32c_append(name, json);
    (u64::from(name) << 32 | u64::from(value)).wrapping_mul(0x9e37_79b9_7f4a_7c15)
}

fn start_hash(view: &View, tree: u64) -> Result<u64, StoreError> {
    Ok(get_vals::<1>(view, &key::id(START_HASH, tree))?.map_or(0, |[h]| h))
}

fn put_start(view: &View, out: &mut Out, tree: u64, hash: u64) -> Result<(), StoreError> {
    out.del(key::ids(START, start_hash(view, tree)?, tree));
    out.put(key::ids(START, hash, tree), Vec::new());
    if hash == 0 {
        out.del(key::id(START_HASH, tree));
    } else {
        out.put(key::id(START_HASH, tree), varints(&[hash]));
    }
    Ok(())
}

pub fn history_created(out: &mut Out, tree: u64) {
    out.put(key::ids(START, 0, tree), Vec::new());
}

pub fn history_deleted(view: &View, out: &mut Out, tree: u64) -> Result<(), StoreError> {
    out.del(key::ids(START, start_hash(view, tree)?, tree));
    out.del(key::id(START_HASH, tree));
    Ok(())
}

/// Whether history `tree` has a name, a picture, tags or the favorite mark.
fn described(view: &View, tree: u64) -> Result<bool, StoreError> {
    let p = key::id(key::HEAD, tree);
    Ok(!view.scan(&p, &key::prefix_end(&p), 1)?.is_empty()
        || library::fav_of(view, tree)?
        || !library::tags_of(view, tree)?.is_empty())
}

/// Whether erasing history `tree` loses nothing but what its start holds: nobody wrote in it, not even a draft, no tab
/// is there, and nothing describes it. False for one in the bin or that isn't there.
pub fn unused(view: &View, tree: u64) -> Result<bool, StoreError> {
    Ok(library::entity_info(view, tree)?.is_some_and(|(kind, ..)| kind == library::HISTORY)
        && !bin::is_hidden(view, tree)?
        && order::root_groups(view, tree)?.is_empty()
        && hidden_lines::lines_in(view, tree)?.is_empty()
        && chat::root_bookmarks(view, tree)?.is_empty()
        && sessions::pointers_in(view, tree)?.is_empty()
        && !super::drafts::any_at_start(view, tree)?
        && !described(view, tree)?)
}

/// The history whose start holds exactly `wanted` (values as stored); of several, the one last used. Those with a name,
/// picture, tags or favorite mark aren't looked at, since a new chat there would have them too.
pub fn matching_start(view: &View, wanted: &[(FieldRef, Vec<u8>)]) -> Result<Option<u64>, StoreError> {
    let sum = wanted.iter().fold(0u64, |h, (f, json)| h.wrapping_add(hash(f, json)));
    let p = key::id(START, sum);
    let mut best = None;
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let tree = get_u64(&k, &mut p.len()).ok_or_else(|| bad("start key"))?;
        if bin::is_hidden(view, tree)? || described(view, tree)? {
            continue;
        }
        let held = state::state_at(view, tree, None)?;
        let same = held.len() == wanted.len()
            && held.iter().all(|e| wanted.iter().any(|(f, json)| *f == e.key && *json == e.json));
        if same {
            let used = sessions::in_tree(view, tree, None, 1)?.first().map(|(pos, _)| *pos);
            best = best.max(Some((used, tree)));
        }
    }
    Ok(best.map(|(_, tree)| tree))
}

#[derive(Default)]
struct Touched {
    tips: BTreeSet<u64>,
    bookmarks: BTreeSet<u64>,
    messages: BTreeSet<u64>,
    starts: BTreeSet<u64>,
    /// Keys of starts, encoded, whose statement may differ
    stated: Vec<(u64, FieldRef)>,
}

impl Touched {
    fn change(&mut self, tree: u64, f: FieldRef, hang: Hang) {
        let present = present_key(&f).is_some();
        match hang {
            Hang::Message(m) if present => {
                self.messages.insert(m);
            }
            Hang::Message(_) => {}
            Hang::Tree(_) => {
                if present {
                    self.starts.insert(tree);
                }
                if !self.stated.contains(&(tree, f.clone())) {
                    self.stated.push((tree, f));
                }
            }
        }
    }

    fn of(view: &View, out: &Out) -> Result<Touched, StoreError> {
        let mut t = Touched::default();
        for (k, _) in &out.entries {
            let mut at = 0;
            let structure = get_u64(k, &mut at).ok_or_else(|| bad("key"))?;
            match structure {
                recent_history::AT_ENTRY | recent_history::LEAF => {
                    t.tips.insert(get_u64(k, &mut at).ok_or_else(|| bad("tip key"))?);
                }
                recent_history::BOOKMARK_RECENT => {
                    let mut last = || get_u64(k, &mut at).ok_or_else(|| bad("bookmark list key"));
                    last()?;
                    last()?;
                    t.bookmarks.insert(last()?);
                }
                state::BY_KEY => {
                    let (tree, f, hang, _) = state::parse_by_key(k)?;
                    t.change(tree, f, hang);
                }
                state::REVERTED_BY => {
                    let target = get_u64(k, &mut at).ok_or_else(|| bad("revert key"))?;
                    if let Some((tree, f, hang)) = state::reverted(view, target)? {
                        t.change(tree, f, hang);
                    }
                }
                key::MSG_VALUE => {
                    let m = get_u64(k, &mut at).ok_or_else(|| bad("message value key"))?;
                    let f = library::field_after(k, key::MSG_VALUE)?;
                    if matches!(f, FieldRef::Code(chat::SPEAKER | chat::IS_USER | chat::IS_SYSTEM | chat::FLAGS)) {
                        t.messages.insert(m);
                    }
                }
                _ => {}
            }
        }
        Ok(t)
    }

    fn is_empty(&self) -> bool {
        self.tips.is_empty()
            && self.bookmarks.is_empty()
            && self.messages.is_empty()
            && self.starts.is_empty()
            && self.stated.is_empty()
    }
}

/// Brings this module's entries up to date with what `out` holds, derived from `rec` or by a background step.
pub fn after(view: &View, rec: Option<(&Record, Loc)>, out: &mut Out) -> Result<(), StoreError> {
    let touched = Touched::of(view, out)?;
    if touched.is_empty() {
        return Ok(());
    }
    let written = item_order::written(out);
    let pending = rec.map(|(r, at)| HashMap::from([(at.pos, (r.clone(), at.len))])).unwrap_or_default();
    let mut now = view.with_layer(&written);
    now.pending.insert(0, &pending);
    let mut steps = Steps::new(&now);
    for (tree, f) in &touched.stated {
        let part = |v: &View| -> Result<u64, StoreError> {
            let s = state::stated_at(v, *tree, f, Hang::Tree(*tree))?;
            Ok(s.and_then(|s| s.json).map_or(0, |json| hash(f, &json)))
        };
        let was = part(view)?;
        steps.run(|v, o| {
            let is = part(v)?;
            if was != is && exists(v, *tree)? {
                put_start(v, o, *tree, start_hash(v, *tree)?.wrapping_sub(was).wrapping_add(is))?;
            }
            Ok(())
        })?;
    }
    for m in &touched.messages {
        message_changed(&mut steps, *m)?;
    }
    for t in &touched.starts {
        start_changed(&mut steps, *t)?;
    }
    for m in &touched.tips {
        steps.run(|v, o| relist(v, o, TIP, *m))?;
    }
    for b in &touched.bookmarks {
        steps.run(|v, o| relist(v, o, BOOKMARK, *b))?;
    }
    let mut own = Out::default();
    steps.finish(&mut own);
    out.entries.extend(own.entries);
    Ok(())
}

pub fn derive(d: &dyn Deriver, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
    d.derive(rec, at, view, out)?;
    after(view, Some((rec, at)), out)
}

/// Whether deriving `rec` can leave work for `sessions::depth_step`.
pub fn may_walk(rec: &Record) -> bool {
    match rec.kind.name {
        "messageParent" | "messageDelete" | "stateRevert" | "stateUnset" => true,
        "stateChange" => present_key(super::kinds::field(rec, 6)).is_some(),
        "jsonValue" | "valueDelete" => {
            matches!(rec.values[0], Value::Sel(1, _))
                && matches!(
                    super::kinds::field(rec, 1),
                    FieldRef::Code(chat::SPEAKER | chat::IS_USER | chat::IS_SYSTEM | chat::FLAGS)
                )
        }
        _ => false,
    }
}

/// Where a chat of a character ends: a tip, or a bookmark (`at` None: at the start) where there is no tip.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    pub history: u64,
    pub at: Option<u64>,
    pub bookmark: Option<u64>,
    pub activity: u64,
    /// Whether the character is only there as played by the user
    pub played: bool,
    pub cursor: Vec<u8>,
}

/// The chats `c` is or was in, latest activity first. `before`: the `cursor` of the last one seen.
pub fn lines(view: &View, c: u64, before: Option<&[u8]>, limit: usize) -> Result<Vec<Line>, StoreError> {
    const BATCH: usize = 64;
    let p = key::id(LINES, c);
    let mut end = match before {
        Some(b) if b.starts_with(&p) && b.len() > p.len() => b.to_vec(),
        Some(_) => return Err(StoreError::Rejected("a cursor of another list".into())),
        None => key::prefix_end(&p),
    };
    let mut out = Vec::new();
    while out.len() < limit {
        let rows = view.scan_vals_rev(&p, &end, BATCH.max(limit - out.len()))?;
        let Some((last, _)) = rows.last() else { break };
        end = last.clone();
        for (k, v) in rows {
            let mut at = p.len();
            let mut next = || get_u64(&k, &mut at).ok_or_else(|| bad("character chat key"));
            let (activity, history, kind, x) = (next()?, next()?, next()?, next()?);
            let place = if kind == TIP { Some(x) } else { chat::bookmark_at(view, x)? };
            let shown = match place {
                Some(m) => {
                    (kind == TIP || !recent_history::is_tip(view, m)?) && !super::prune::doomed(view, history, m)?
                }
                None => !bin::is_hidden(view, history)?,
            };
            if !shown {
                continue;
            }
            let [played] = parse_varints::<1>(&v.into_bytes(&k))?;
            out.push(Line {
                history,
                at: place,
                bookmark: (kind == BOOKMARK).then_some(x),
                activity,
                played: played == 1,
                cursor: k,
            });
            if out.len() == limit {
                break;
            }
        }
    }
    Ok(out)
}

/// The histories, and the lines of others by their first message.
pub type SoleChats = (Vec<u64>, Vec<u64>);

/// What goes with each of `characters` when they are deleted in this order: what no character is in but it, those only
/// the user played, and those deleted already or before it.
pub fn sole_chats(view: &View, characters: &[u64]) -> Result<Vec<SoleChats>, StoreError> {
    let mut gone = BTreeSet::new();
    let mut taken = BTreeSet::new();
    let mut out = Vec::new();
    for c in characters {
        let goes = match gone.contains(c) {
            true => SoleChats::default(),
            false => sole_chats_after(view, *c, &gone, &taken)?,
        };
        gone.insert(*c);
        taken.extend(goes.0.iter().copied());
        out.push(goes);
    }
    Ok(out)
}

fn sole_chats_after(view: &View, c: u64, gone: &BTreeSet<u64>, taken: &BTreeSet<u64>) -> Result<SoleChats, StoreError> {
    let (mut histories, mut firsts) = (Vec::new(), Vec::new());
    let mut others: HashMap<u64, bool> = gone.iter().map(|o| (*o, false)).collect();
    for tree in histories_of(view, c)? {
        if taken.contains(&tree) || bin::is_hidden(view, tree)? {
            continue;
        }
        let (mut goes, mut stays) = (BTreeSet::new(), BTreeSet::new());
        // None where the last of its characters has already gone.
        let mut keeps = |set: &Set| -> Result<Option<bool>, StoreError> {
            let mut gone = false;
            for o in set.iter().filter(|(_, played)| !**played).map(|(o, _)| *o) {
                gone = true;
                if o == c {
                    continue;
                }
                let there = match others.get(&o) {
                    Some(there) => *there,
                    None => {
                        let there = matches!(library::entity_info(view, o)?, Some((CHARACTER, _, _)))
                            && !bin::is_hidden(view, o)?;
                        others.insert(o, there);
                        there
                    }
                };
                if there {
                    return Ok(Some(true));
                }
            }
            Ok(match gone {
                true if set.get(&c) != Some(&false) => None,
                gone => Some(!gone),
            })
        };
        let ends = recent_history::ends(view, tree)?;
        if ends.is_empty() {
            // Nothing tells its lines apart, so it goes only if all of them would.
            let p = key::id(WHO, tree);
            let mut kept = false;
            for (_, v) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
                kept = kept || keeps(&set_of(&all_varints(&v)?))? == Some(true);
            }
            if !kept {
                histories.push(tree);
            }
            continue;
        }
        for at in ends {
            if let Some(m) = at
                && super::prune::doomed(view, tree, m)?
            {
                continue;
            }
            match keeps(&who(view, tree, at)?)? {
                Some(true) => stays.insert(at),
                Some(false) => goes.insert(at),
                None => false,
            };
        }
        if goes.is_empty() {
            continue;
        }
        if stays.is_empty() {
            histories.push(tree);
            continue;
        }
        let mut first = BTreeSet::new();
        for m in goes.into_iter().flatten() {
            if let Some(f) = first_apart(view, tree, m, stays.iter().flatten())? {
                first.insert(f);
            }
        }
        firsts.extend(first);
    }
    Ok((histories, firsts))
}

/// The highest message at or above `m` that none of `others` is at or below.
fn first_apart<'a>(
    view: &View,
    tree: u64,
    m: u64,
    others: impl Iterator<Item = &'a u64>,
) -> Result<Option<u64>, StoreError> {
    let mut shared = None;
    for o in others {
        let common = recent_history::closest_common(view, tree, m, *o)?;
        if common == Some(m) {
            return Ok(None);
        }
        if let Some(x) = common {
            let deeper = match shared {
                Some(s) => super::prune::under(view, tree, s, x)?,
                None => true,
            };
            if deeper {
                shared = Some(x);
            }
        }
    }
    let mut cur = m;
    loop {
        let parent = chat::message_entry(view, cur)?.and_then(|(_, p)| p);
        if parent == shared || parent.is_none() {
            return Ok(Some(cur));
        }
        cur = parent.expect("checked above");
    }
}

/// Keeps the key and name of a character that messages still name after its entity is gone.
pub struct CharacterErased;

impl Deriver for CharacterErased {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let k = key::id(ERASED, id(rec, 0));
        if let Some(b) = view.get(&k)? {
            dead(out, parse_loc(&b)?);
        }
        out.put(k, loc_bytes(at));
        Ok(())
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        Ok(match view.get(&key::id(ERASED, id(rec, 0)))? {
            Some(b) => parse_loc(&b)?.pos == pos,
            None => false,
        })
    }

    fn repoint(&self, rec: &Record, from: u64, to: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        if self.is_live(rec, from, view)? {
            out.put(key::id(ERASED, id(rec, 0)), loc_bytes(to));
        }
        Ok(())
    }
}

/// The `characterErased` to log with the deletion of character `e` with key `k`, if messages or starts name it. It has no
/// name if that can't be read.
pub fn erased_by_deletion(view: &View, e: u64, k: Vec<u8>) -> Result<Option<Record>, StoreError> {
    if histories_of(view, e)?.is_empty() {
        return Ok(None);
    }
    let name = readable(view.log, || super::kinds::text_value(view, e, &FieldRef::Code(library::NAME)))?.flatten();
    let kind = crate::log::format::kind_by_name("characterErased").expect("characterErased kind");
    let values = vec![Value::Id(e), Value::Text(k), name.map_or(Value::Absent, Value::Text)];
    Record::new(kind, values).map(Some).map_err(|e| StoreError::Rejected(e.to_string()))
}

pub fn erased_js(view: &View, ids: &[u64]) -> Result<Js, StoreError> {
    let mut out = Vec::new();
    for c in ids {
        out.push(match view.get(&key::id(ERASED, *c))? {
            Some(b) => {
                let (r, _) = view.record(parse_loc(&b)?.pos)?;
                let text = |v: &Value| match v {
                    Value::Text(t) => Js::Text(t.clone()),
                    _ => Js::Null,
                };
                Js::Obj(vec![("key", text(&r.values[1])), ("name", text(&r.values[2]))])
            }
            None => Js::Null,
        });
    }
    Ok(Js::Arr(out))
}

pub fn who_js(view: &View, tree: u64, at: Option<u64>) -> Result<Js, StoreError> {
    let list = who(view, tree, at)?
        .into_iter()
        .map(|(c, played)| Js::Obj(vec![("character", Js::Big(c)), ("played", Js::Bool(played))]))
        .collect();
    Ok(Js::Obj(vec![("characters", Js::Arr(list)), ("settled", Js::Bool(!sessions::depths_pending(view, tree)?))]))
}

pub fn lines_js(view: &View, c: u64, before: Option<&[u8]>, limit: usize) -> Result<Js, StoreError> {
    let big = |v: Option<u64>| v.map_or(Js::Null, Js::Big);
    Ok(Js::Arr(
        lines(view, c, before, limit)?
            .into_iter()
            .map(|l| {
                Js::Obj(vec![
                    ("history", Js::Big(l.history)),
                    ("at", big(l.at)),
                    ("bookmark", big(l.bookmark)),
                    ("activity", Js::Big(l.activity)),
                    ("played", Js::Bool(l.played)),
                    ("cursor", Js::Bytes(l.cursor)),
                ])
            })
            .collect(),
    ))
}

pub fn sole_chats_js(view: &View, characters: &[u64]) -> Result<Js, StoreError> {
    let list = |v: Vec<u64>| Js::Arr(v.into_iter().map(Js::Big).collect());
    let chats = sole_chats(view, characters)?.into_iter();
    Ok(Js::Arr(
        chats.map(|(histories, lines)| Js::Obj(vec![("histories", list(histories)), ("lines", list(lines))])).collect(),
    ))
}
