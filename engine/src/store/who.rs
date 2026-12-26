//! Who is or was in a state, the ends each character is in, and starts by what they hold.
//!
//! In a state are the characters stated to be present there or above it (`present:<id>` with a value) and those who speak
//! there or above. A state where someone new comes in has everyone's set (`WHO`); every message's `DEPTH` entry names the
//! nearest such state at or above it. When that changes above other messages, `sessions::depth_step` goes through them.
//!
//! `LINES` lists the ends of `ends` under each character in them. `after` keeps it and the rest up to date from what a
//! record's derivation has written.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use super::StoreError;
use super::chat::{self, Speaker};
use super::chat_query::Js;
use super::damage::readable;
use super::derive::{Deriver, Loc, Out, Steps, View};
use super::kinds::{dead, get_vals, id, key, loc_bytes, parse_loc, varints};
use super::library::{self, counter};
use super::state::{self, Hang};
use super::{bin, ends, hidden_lines, item_order, order, sessions, stats};
use crate::keyspace::val::{get_u64, put_u64};
use crate::log::format::{FieldRef, Record, Value};

/// (history, point: 0 for the start, else message + 1) → each character's id * 2, + 1 if only the user played it
pub const WHO: u64 = 111;
/// (character, history) → how many `WHO` there have it
pub const WHO_IN: u64 = 113;
/// m → [history, split, time, characters as in `WHO`…]: how end m is listed in `LINES`
pub const LISTED: u64 = 114;
/// (character, time, history, message + 1): `ends`' cursors
pub const LINES: u64 = 115;
/// (character, history, split) → how many ends of the group are in `LINES`
pub const GROUPED: u64 = 117;
/// m → [time, size, characters as in `WHO`…]: what m counts for in `stats` of each character in it
pub const COUNTED: u64 = 118;
/// history → hash of what its start holds; absent for an empty one
pub const START_HASH: u64 = 93;
/// (hash, history)
pub const START: u64 = 94;
/// character → location of its `characterErased`
pub const ERASED: u64 = 116;

pub const PRESENT: &[u8] = b"present:";

type Set = BTreeMap<u64, bool>;

fn bad(what: &str) -> StoreError {
    StoreError::Entry(format!("bad {what}"))
}

fn add(set: &mut Set, c: u64, played: bool) {
    let only = set.entry(c).or_insert(played);
    *only &= played;
}

pub fn codes(set: &Set) -> impl Iterator<Item = u64> + '_ {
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

/// Where in history `tree` someone new comes in (`ends::code`).
pub fn points(view: &View, tree: u64) -> Result<Vec<u64>, StoreError> {
    let p = key::id(WHO, tree);
    view.scan(&p, &key::prefix_end(&p), usize::MAX)?
        .iter()
        .map(|(k, _)| get_u64(k, &mut p.len()).ok_or_else(|| bad("character set key")))
        .collect()
}

/// Who is or was in the state `at` (None: the start), each with whether only the user played it. While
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

pub fn present_field(c: u64) -> FieldRef {
    FieldRef::Key([PRESENT, c.to_string().as_bytes()].concat())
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
pub fn histories_of(view: &View, c: u64) -> Result<Vec<u64>, StoreError> {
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

fn key3(structure: u64, a: u64, b: u64, c: u64) -> Vec<u8> {
    let mut k = key::ids(structure, a, b);
    put_u64(&mut k, c);
    k
}

pub fn row_of(view: &View, k: &[u8]) -> Result<Vec<u64>, StoreError> {
    view.get(k)?.map_or(Ok(Vec::new()), |b| all_varints(&b))
}

pub fn put_row(out: &mut Out, k: Vec<u8>, row: &[u64]) {
    if row.is_empty() {
        out.del(k);
    } else {
        out.put(k, varints(row));
    }
}

fn relist(view: &View, out: &mut Out, m: u64) -> Result<(), StoreError> {
    let mut row = Vec::new();
    if let Some(end) = ends::listed_end(view, m)? {
        let set = who(view, end[0], Some(m))?;
        if !set.is_empty() {
            row = end.to_vec();
            row.extend(codes(&set));
        }
    }
    let k = key::id(LISTED, m);
    let old = row_of(view, &k)?;
    if old == row {
        return Ok(());
    }
    if let [tree, split, time, codes @ ..] = &old[..] {
        for c in codes.iter().map(|c| c / 2) {
            let mut line = key3(LINES, c, *time, *tree);
            put_u64(&mut line, m + 1);
            out.del(line);
            out.add(key3(GROUPED, c, *tree, *split), -1);
        }
    }
    if let [tree, split, time, codes @ ..] = &row[..] {
        for c in codes.iter().map(|c| c / 2) {
            let mut line = key3(LINES, c, *time, *tree);
            put_u64(&mut line, m + 1);
            out.put(line, Vec::new());
            out.add(key3(GROUPED, c, *tree, *split), 1);
        }
    }
    put_row(out, k, &row);
    Ok(())
}

/// How many listed ends that split off at `split` (`ends::code`) have `c` in them.
pub fn ends_with(view: &View, c: u64, tree: u64, split: u64) -> Result<u64, StoreError> {
    Ok(counter(view, &key3(GROUPED, c, tree, split))?.max(0) as u64)
}

/// Whether listed end `m` has `c` in it, and then whether that is only as played by the user.
pub fn character_at(view: &View, c: u64, m: u64) -> Result<Option<bool>, StoreError> {
    let row = row_of(view, &key::id(LISTED, m))?;
    Ok(row.iter().skip(3).find(|code| **code / 2 == c).map(|code| code % 2 == 1))
}

/// Counts `m` for the characters in it. Its size is worked out again only if `resized`.
fn recount(view: &View, out: &mut Out, m: u64, resized: bool) -> Result<(), StoreError> {
    let k = key::id(COUNTED, m);
    let old = row_of(view, &k)?;
    let mut row = Vec::new();
    if chat::message_entry(view, m)?.is_some() && !hidden_lines::is_marked(view, m)? {
        let set = who(view, chat::owner_of(view, m)?, Some(m))?;
        if !set.is_empty() {
            let size = match old.get(1) {
                Some(size) if !resized => *size,
                _ => stats::size(view, m)? as u64,
            };
            row = vec![sessions::time_key(chat::message_time(view, m)?), size];
            row.extend(codes(&set));
        }
    }
    if old == row {
        return Ok(());
    }
    let counts = |row: &[u64]| -> BTreeMap<u64, stats::Counted> {
        let [time, size, codes @ ..] = row else { return BTreeMap::new() };
        codes.iter().map(|c| (c / 2, stats::Counted { time: *time as i64 - (1 << 53), size: *size as i64 })).collect()
    };
    let (was, is) = (counts(&old), counts(&row));
    for c in was.keys().chain(is.keys().filter(|c| !was.contains_key(c))) {
        stats::counted(view, out, *c, m, was.get(c), is.get(c))?;
    }
    put_row(out, k, &row);
    Ok(())
}

/// Who is in `m` may have changed.
pub fn set_changed(steps: &mut Steps, m: u64) -> Result<(), StoreError> {
    steps.run(|v, o| relist(v, o, m))?;
    steps.run(|v, o| recount(v, o, m, false))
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
    set_changed(steps, m)?;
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
    steps.run(|v, o| {
        let below = !order::root_groups(v, tree)?.is_empty()
            || !hidden_lines::lines_in(v, tree)?.is_empty();
        if below {
            sessions::walk_from(v, o, tree, None)
        } else {
            Ok(())
        }
    })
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
    ends::history_created(out, tree);
}

pub fn history_deleted(view: &View, out: &mut Out, tree: u64) -> Result<(), StoreError> {
    out.del(key::ids(START, start_hash(view, tree)?, tree));
    out.del(key::id(START_HASH, tree));
    ends::history_deleted(out, tree);
    Ok(())
}

/// Whether the start of history `tree` has a name, a picture, tags or the favorite mark.
pub fn described(view: &View, tree: u64) -> Result<bool, StoreError> {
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

/// The histories whose start holds exactly `wanted` (values as stored), the last used first: those with a name, picture,
/// tags or favorite mark, or else those without any.
pub fn matching_starts(view: &View, wanted: &[(FieldRef, Vec<u8>)], with: bool) -> Result<Vec<u64>, StoreError> {
    let sum = wanted.iter().fold(0u64, |h, (f, json)| h.wrapping_add(hash(f, json)));
    let p = key::id(START, sum);
    let mut found = Vec::new();
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let tree = get_u64(&k, &mut p.len()).ok_or_else(|| bad("start key"))?;
        if bin::is_hidden(view, tree)? || described(view, tree)? != with {
            continue;
        }
        let held = state::state_at(view, tree, None)?;
        let same = held.len() == wanted.len()
            && held.iter().all(|e| wanted.iter().any(|(f, json)| *f == e.key && *json == e.json));
        if same {
            let used = sessions::in_tree(view, tree, None, 1)?.first().map(|(pos, _)| *pos);
            found.push((used, tree));
        }
    }
    found.sort_unstable_by(|a, b| b.cmp(a));
    Ok(found.into_iter().map(|(_, tree)| tree).collect())
}

#[derive(Default)]
struct Touched {
    ends: ends::Touched,
    /// Messages that came, went or have another size
    resized: BTreeSet<u64>,
    messages: BTreeSet<u64>,
    starts: BTreeSet<u64>,
    /// Keys of starts, encoded, whose statement may differ
    stated: Vec<(u64, FieldRef)>,
    /// Histories whose start may be listed otherwise in `ends`; other entities may be among them
    listed: BTreeSet<u64>,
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
                self.listed.insert(tree);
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
            t.ends.key(structure, k)?;
            if matches!(structure, key::MESSAGE | key::MSG_TEXT | key::MSG_VALUE | hidden_lines::HIDDEN_MESSAGE) {
                t.resized.insert(get_u64(k, &mut at.clone()).ok_or_else(|| bad("message key"))?);
            }
            match structure {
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
                        t.ends.message(m);
                    }
                }
                ends::EMPTY => {
                    t.listed
                        .insert(get_u64(k, &mut at).ok_or_else(|| bad("history key"))?);
                }
                // A bulk load has other entities' too, and the starts it made wait to be listed.
                key::ENTITY | key::HEAD | key::FAV | key::MEMBER_OF | key::ROOT_BOOKMARKS
                    if !view.is_bulk() =>
                {
                    t.listed
                        .insert(get_u64(k, &mut at).ok_or_else(|| bad("entity key"))?);
                }
                bin::HIDDEN => {
                    if let bin::Thing::Entity(e) = bin::Thing::get(k, &mut at)? {
                        t.listed.insert(e);
                    }
                }
                super::drafts::DRAFT => t.listed.extend(super::drafts::start_of(k)?),
                _ => {}
            }
        }
        Ok(t)
    }

    fn is_empty(&self) -> bool {
        self.ends.is_empty()
            && self.resized.is_empty()
            && self.messages.is_empty()
            && self.starts.is_empty()
            && self.stated.is_empty()
            && self.listed.is_empty()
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
    for m in ends::after(view, &mut steps, &touched.ends)? {
        steps.run(|v, o| relist(v, o, m))?;
    }
    for m in &touched.resized {
        steps.run(|v, o| recount(v, o, *m, true))?;
    }
    for tree in touched.listed.iter().chain(touched.ends.starts()) {
        steps.run(|v, o| ends::start_changed(v, o, *tree))?;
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
