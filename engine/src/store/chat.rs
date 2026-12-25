use super::StoreError;
use super::derive::{Deriver, Loc, Out, View};
use super::kinds::{
    Head, Owner, bytes, dead, drop_text_of, field, id, key, loc_bytes, parse_loc, parse_varints,
    varints,
};
use crate::keyspace::val::{get_u64, put_bytes, put_u64};
use crate::log::format::{FieldRef, Record, Value};
use crate::search::{self, Scope};

use super::message_files;
use super::order::{self, List, Where, Writes};
use super::sessions::{self, Chosen, Fork};

pub const MES: u64 = 1;
pub const IS_USER: u64 = 2;
pub const IS_SYSTEM: u64 = 3;
pub const IS_NAME: u64 = 4;
pub const NAME: u64 = 5;
pub const SEND_DATE: u64 = 6;
pub const EXTRA: u64 = 7;
pub const GEN_STARTED: u64 = 8;
pub const GEN_FINISHED: u64 = 9;
pub const SEND_AT: u64 = 20;
pub const GEN_STARTED_AT: u64 = 21;
pub const GEN_FINISHED_AT: u64 = 22;
pub const SEND_DATE_NUM: u64 = 23;
pub const FLAGS: u64 = 16;
pub const GEN_STARTED_NUM: u64 = 24;
pub const GEN_FINISHED_NUM: u64 = 25;

pub const APPEND_ID: usize = 0;
pub const APPEND_PARENT: usize = 1;
pub const APPEND_OWNER: usize = 2;
pub const APPEND_SPEAKER: usize = 3;
pub const APPEND_NAME: usize = 4;
pub const APPEND_TIME: usize = 5;
pub const APPEND_TEXT: usize = 6;
pub const APPEND_FLAGS: usize = 7;
pub const APPEND_SESSION: usize = 8;
pub const APPEND_USER: usize = 9;
pub const APPEND_SEND_KEY: usize = 10;

pub const FLAG_IS_USER: u32 = 0;
pub const FLAG_SEND_DATE: u32 = 2;
pub const FLAG_ORDER: u32 = 4;
pub const FLAG_IS_SYSTEM: u32 = 6;
pub const FLAG_MES: u32 = 8;
pub const FLAG_EXTRA: u32 = 10;
pub const FLAG_NAME: u32 = 12;
pub const FLAG_IS_NAME: u32 = 14;
pub const FLAG_ORIGINAL_AVATAR: u32 = 16;
pub const FLAG_FORCE_AVATAR: u32 = 17;
pub const FLAG_NOBODY: u32 = 18;
pub const FLAG_UNKNOWN: u32 = 19;

/// Field that says who speaks in place of the messageAppend: a character's id, `"nobody"` or `"unknown"`.
pub const SPEAKER: u64 = 18;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Speaker {
    /// May have been deleted since.
    Character(u64),
    Nobody,
    Unknown,
}

impl Speaker {
    pub fn character(self) -> Option<u64> {
        match self {
            Speaker::Character(c) => Some(c),
            Speaker::Nobody | Speaker::Unknown => None,
        }
    }
}

pub fn speaker_in(append: &Record) -> Result<Speaker, StoreError> {
    let has = |bit: u32| id(append, APPEND_FLAGS) >> bit & 1 == 1;
    match (opt_id(append, APPEND_SPEAKER), has(FLAG_NOBODY), has(FLAG_UNKNOWN)) {
        (Some(c), false, false) => Ok(Speaker::Character(c)),
        (None, true, false) => Ok(Speaker::Nobody),
        (None, false, true) => Ok(Speaker::Unknown),
        _ => Err(StoreError::Rejected(
            "a message names its speaker, or says that it has none or that it is unknown".into(),
        )),
    }
}

pub fn parse_speaker(json: &[u8]) -> Option<Speaker> {
    match std::str::from_utf8(json).ok()?.trim_matches('"') {
        "nobody" => Some(Speaker::Nobody),
        "unknown" => Some(Speaker::Unknown),
        s => s.parse().ok().map(Speaker::Character),
    }
}

pub fn speaker_of(view: &View, m: u64, append: &Record) -> Result<Speaker, StoreError> {
    match view.get(&Owner::Message(m).value_key(&FieldRef::Code(SPEAKER)))? {
        Some(b) => parse_speaker(bytes(&view.record(parse_loc(&b)?.pos)?.0, 2))
            .ok_or_else(|| StoreError::Entry(format!("message {m}: bad speaker"))),
        None => speaker_in(append),
    }
}

pub fn text_in_append(flags: u64) -> bool {
    (flags >> FLAG_MES) & 3 == 0
}

fn time_of(rec: &Record) -> i64 {
    time_at(rec, APPEND_TIME)
}

pub(super) fn time_at(rec: &Record, i: usize) -> i64 {
    match rec.values[i] {
        Value::Time(t) => t,
        _ => unreachable!("checked by Record::new"),
    }
}

pub fn opt_id(rec: &Record, i: usize) -> Option<u64> {
    match rec.values[i] {
        Value::Id(v) => Some(v),
        _ => None,
    }
}

pub const MESSAGE_GROUP: u64 = 305;

/// Greeting group of an opening (`openings::group_of`), or 0 if none.
pub fn group_of(view: &View, m: u64) -> Result<u64, StoreError> {
    Ok(match view.get(&key::id(MESSAGE_GROUP, m))? {
        Some(b) => parse_varints::<1>(&b)?[0],
        None => 0,
    })
}

fn set_group(out: &mut Out, m: u64, group: u64) {
    if group == 0 {
        out.del(key::id(MESSAGE_GROUP, m));
    } else {
        out.put(key::id(MESSAGE_GROUP, m), varints(&[group]));
    }
}

pub fn list_of(view: &View, m: u64) -> Result<List, StoreError> {
    let Some((_, parent)) = message_entry(view, m)? else {
        return Err(StoreError::Rejected(format!("no message {m}")));
    };
    Ok(match parent {
        Some(p) => List::children(p),
        None => List::roots(owner_of(view, m)?, group_of(view, m)?),
    })
}

/// The tree `m` is in. A line's messages share it, so when `m`'s own record is damaged it is taken from the nearest
/// readable message above, or else from the nearest in the first line below.
pub fn owner_of(view: &View, m: u64) -> Result<u64, StoreError> {
    let own = |m| {
        super::damage::guarded(view.log, || {
            Ok(id(&require_message(view, m)?.1, APPEND_OWNER))
        })
    };
    let damaged = match own(m) {
        Err(e) if super::damage::is_damage(&e) => e,
        r => return r,
    };
    let above = |m| Ok(message_entry(view, m)?.and_then(|(_, parent)| parent));
    let below = |m| super::order::first(view, List::children(m));
    let ways: [&dyn Fn(u64) -> Result<Option<u64>, StoreError>; 2] = [&above, &below];
    for way in ways {
        let mut cur = way(m)?;
        while let Some(other) = cur {
            match own(other) {
                Err(e) if super::damage::is_damage(&e) => cur = way(other)?,
                r => return r,
            }
        }
    }
    Err(damaged)
}

pub type MessageEntry = (Loc, Option<u64>);

fn message_entry_bytes(at: Loc, parent: Option<u64>) -> Vec<u8> {
    varints(&[at.pos, at.len, parent.map_or(0, |p| p + 1)])
}

fn parse_message_entry(b: &[u8]) -> Result<(Loc, Option<u64>), StoreError> {
    let [pos, len, parent] = parse_varints::<3>(b)?;
    Ok((Loc { pos, len }, parent.checked_sub(1)))
}

pub fn message_entry(view: &View, m: u64) -> Result<Option<(Loc, Option<u64>)>, StoreError> {
    view.get(&key::id(key::MESSAGE, m))?
        .map(|b| parse_message_entry(&b))
        .transpose()
}

pub fn message_entries(view: &View, ids: &[u64]) -> Result<Vec<Option<MessageEntry>>, StoreError> {
    let keys: Vec<Vec<u8>> = ids.iter().map(|m| key::id(key::MESSAGE, *m)).collect();
    view.get_many(&keys)?
        .into_iter()
        .map(|b| b.map(|b| parse_message_entry(&b)).transpose())
        .collect()
}

pub fn path_to(view: &View, at: Option<u64>) -> Result<Vec<u64>, StoreError> {
    let mut above = Vec::new();
    let mut cur = at;
    let pending = match at {
        Some(m) => {
            if message_entry(view, m)?.is_none() {
                return Err(StoreError::Rejected(format!("no message {m}")));
            }
            match super::damage::readable(view.log, || owner_of(view, m))? {
                Some(owner) => super::prune::pending_in(view, owner)?,
                // Then each message is checked.
                None => true,
            }
        }
        None => false,
    };
    while let Some(m) = cur {
        if pending && super::prune::is_root(view, m)? {
            above.clear();
        } else {
            above.push(m);
        }
        let Some((_, parent)) = message_entry(view, m)? else {
            return Err(StoreError::Rejected(format!("no message {m}")));
        };
        cur = parent;
    }
    above.reverse();
    Ok(above)
}

/// The last `limit` of `path_to(at)`, in time that doesn't depend on the rest. `at` mustn't be among messages being
/// deleted, which only a walk to the start can tell.
pub fn path_end(view: &View, at: u64, limit: usize) -> Result<Vec<u64>, StoreError> {
    let mut end = Vec::new();
    let mut cur = Some(at);
    while let Some(m) = cur.filter(|_| end.len() < limit) {
        let Some((_, parent)) = message_entry(view, m)? else {
            return Err(StoreError::Rejected(format!("no message {m}")));
        };
        end.push(m);
        cur = parent;
    }
    end.reverse();
    Ok(end)
}

pub fn message_loc(view: &View, m: u64) -> Result<Option<Loc>, StoreError> {
    Ok(message_entry(view, m)?.map(|(l, _)| l))
}

pub const SHAPE: u64 = 171;
pub const SHAPE_ITEMIZED: i64 = 1 << 24;
pub const SHAPE_KEYED: i64 = 1 << 25;
pub const SHAPE_EXTRA: i64 = 1 << 32;

pub fn shape_add(out: &mut Out, m: u64, n: i64) {
    if n != 0 {
        out.add(key::id(SHAPE, m), n);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Shape {
    pub replies: u64,
    pub itemized: bool,
    pub keyed: bool,
    pub extras: u64,
}

fn shape_of(v: i64, replies: u64) -> Shape {
    Shape {
        replies,
        itemized: v & SHAPE_ITEMIZED != 0,
        keyed: v & SHAPE_KEYED != 0,
        extras: (v >> 32) as u64,
    }
}

pub fn shapes(view: &View, ids: &[u64]) -> Result<Vec<Shape>, StoreError> {
    let keys: Vec<Vec<u8>> = ids.iter().map(|m| key::id(SHAPE, *m)).collect();
    view.get_many(&keys)?
        .into_iter()
        .zip(ids)
        .map(|(b, m)| {
            Ok(shape_of(
                match b {
                    Some(b) => crate::keyspace::val::counter_value(&b).ok_or_else(|| {
                        StoreError::Entry("a message's shape doesn't decode".into())
                    })?,
                    None => 0,
                },
                order::count(view, List::children(*m))?,
            ))
        })
        .collect()
}

pub fn own_text_plain(append: Loc, rec: &Record, head_full: Option<(u64, u64)>) -> bool {
    match head_full {
        Some((pos, edits)) => pos == append.pos && edits == 0,
        None => !text_in_append(id(rec, APPEND_FLAGS)),
    }
}

pub fn require_message(view: &View, m: u64) -> Result<(Loc, Record), StoreError> {
    let Some(l) = message_loc(view, m)? else {
        return Err(StoreError::Rejected(format!("no message {m}")));
    };
    Ok((l, view.record(l.pos)?.0))
}

pub fn edit_activity(
    view: &View,
    out: &mut Out,
    m: u64,
    s: Option<u64>,
    u: Option<u64>,
    at: Loc,
) -> Result<(), StoreError> {
    let (_, r) = require_message(view, m)?;
    sessions::check_actor(view, s, u)?;
    super::prune::reject_doomed(view, id(&r, APPEND_OWNER), m)?;
    if let Some(s) = s {
        sessions::activity(view, out, s, id(&r, APPEND_OWNER), at.pos)?;
    }
    Ok(())
}

pub fn parent_of(view: &View, m: u64, append: &Record) -> Result<Option<u64>, StoreError> {
    match view.get(&key::id(key::MESSAGE_PARENT, m))? {
        Some(b) => {
            let (r, _) = view.record(parse_loc(&b)?.pos)?;
            Ok(opt_id(&r, 1))
        }
        None => Ok(opt_id(append, APPEND_PARENT)),
    }
}

pub fn text_watched(f: &FieldRef) -> bool {
    *f == FieldRef::Code(MES)
}

pub fn text_changed(
    view: &View,
    out: &mut Out,
    m: u64,
    f: &FieldRef,
    old: Option<&[u8]>,
    new: Option<&[u8]>,
) -> Result<(), StoreError> {
    if !text_watched(f) {
        return Ok(());
    }
    super::greeting_index::refresh_first_message(view, out, m, Some(new), None, None)?;
    super::openings::message_text_written(view, out, m, new)?;
    if let Some(text) = new {
        message_files::text_written(out, message_files::Text::Message(m, f), text);
    }
    if super::hidden_lines::is_marked(view, m)? {
        return Ok(());
    }
    let (_, rec) = require_message(view, m)?;
    search_text(view, out, id(&rec, APPEND_OWNER), m, old, new)
}

pub(super) fn search_text(
    view: &View,
    out: &mut Out,
    tree: u64,
    m: u64,
    old: Option<&[u8]>,
    new: Option<&[u8]>,
) -> Result<(), StoreError> {
    search::index::update(view, out, Scope::chat(tree), m, 0, &items(old), &items(new))
}

fn items(t: Option<&[u8]>) -> Vec<&[u8]> {
    match t {
        Some(t) if !t.is_empty() => vec![t],
        _ => Vec::new(),
    }
}

pub fn sent_message(view: &View, owner: u64, sk: &[u8]) -> Result<Option<u64>, StoreError> {
    let Some(b) = view.get(&send_key_key(owner, sk))? else {
        return Ok(None);
    };
    let [m] = parse_varints::<1>(&b)?;
    Ok(if super::prune::doomed(view, owner, m)? {
        None
    } else {
        Some(m)
    })
}

pub fn send_key_key(owner: u64, sk: &[u8]) -> Vec<u8> {
    let mut k = key::id(key::SEND_KEY, owner);
    put_bytes(&mut k, sk);
    k
}

pub(super) fn bookmark_entries(out: &mut Out, b: u64, owner: u64, at: u64, put: bool) {
    let a = key::ids(key::BOOKMARKS_AT, at, b);
    let t = key::ids(key::TREE_BOOKMARK, owner, b);
    if put {
        out.put(key::id(key::BOOKMARK_AT, b), varints(&[at]));
        out.put(a, Vec::new());
        out.put(t, Vec::new());
    } else {
        out.del(key::id(key::BOOKMARK_AT, b));
        out.del(a);
        out.del(t);
    }
}

/// `pos`: log position of the record that placed the bookmark.
pub(super) fn bookmark_time_put(
    view: &View,
    out: &mut Out,
    b: u64,
    tree: u64,
    time: i64,
    pos: u64,
) -> Result<(), StoreError> {
    let tk = sessions::time_key(time);
    out.put(key::id(key::BOOKMARK_TIME, b), varints(&[tk]));
    let mut k = key::ids(key::TREE_BOOKMARK_TIME, tree, tk);
    put_u64(&mut k, b);
    out.put(k, Vec::new());
    super::recent_history::bookmark_placed(view, out, b, tree, pos)
}

pub(super) fn bookmark_time_del(
    view: &View,
    out: &mut Out,
    b: u64,
    tree: u64,
) -> Result<(), StoreError> {
    if let Some(v) = view.get(&key::id(key::BOOKMARK_TIME, b))? {
        let [tk] = parse_varints::<1>(&v)?;
        let mut k = key::ids(key::TREE_BOOKMARK_TIME, tree, tk);
        put_u64(&mut k, b);
        out.del(k);
        out.del(key::id(key::BOOKMARK_TIME, b));
    }
    super::recent_history::bookmark_gone(view, out, b)
}

fn bookmark_listed(view: &View, out: &mut Out, b: u64, tree: u64, put: bool) -> Result<(), StoreError> {
    let mut keys = vec![key::ids(key::TREE_BOOKMARK, tree, b)];
    if let Some(v) = view.get(&key::id(key::BOOKMARK_TIME, b))? {
        let [tk] = parse_varints::<1>(&v)?;
        let mut k = key::ids(key::TREE_BOOKMARK_TIME, tree, tk);
        put_u64(&mut k, b);
        keys.push(k);
    }
    if let Some(n) = super::searched::position_name(view, b)? {
        keys.push(bookmark_named_key(tree, &n, b));
    }
    keys.extend(super::recent_history::bookmark_list_key(view, b)?);
    for k in keys {
        if put {
            out.put(k, Vec::new());
        } else {
            out.del(k);
        }
    }
    Ok(())
}

/// Takes a bookmark out of its tree's lists; it stays at its message.
pub(super) fn bookmark_hidden(view: &View, out: &mut Out, b: u64, tree: u64) -> Result<(), StoreError> {
    bookmark_listed(view, out, b, tree, false)
}

pub(super) fn bookmark_shown(view: &View, out: &mut Out, b: u64, tree: u64) -> Result<(), StoreError> {
    if view.get(&key::id(key::POSITION, b))?.is_none() {
        return Ok(());
    }
    bookmark_listed(view, out, b, tree, true)
}

fn reject_hidden_bookmark(view: &View, b: u64) -> Result<(), StoreError> {
    if let Some(m) = bookmark_at(view, b)? {
        super::prune::reject_doomed(view, owner_of(view, m)?, m)?;
    }
    Ok(())
}

pub(super) fn message_time(view: &View, m: u64) -> Result<i64, StoreError> {
    Ok(time_of(&require_message(view, m)?.1))
}

pub(super) fn root_bookmark_entries(out: &mut Out, b: u64, tree: u64, put: bool) {
    let r = key::ids(key::ROOT_BOOKMARKS, tree, b);
    let t = key::ids(key::TREE_BOOKMARK, tree, b);
    if put {
        out.put(key::id(key::BOOKMARK_ROOT, b), varints(&[tree]));
        out.put(r, Vec::new());
        out.put(t, Vec::new());
    } else {
        out.del(key::id(key::BOOKMARK_ROOT, b));
        out.del(r);
        out.del(t);
    }
}

pub fn bookmark_root(view: &View, b: u64) -> Result<Option<u64>, StoreError> {
    view.get(&key::id(key::BOOKMARK_ROOT, b))?
        .map(|v| parse_varints::<1>(&v).map(|[t]| t))
        .transpose()
}

pub fn root_bookmarks(view: &View, tree: u64) -> Result<Vec<u64>, StoreError> {
    let start = key::id(key::ROOT_BOOKMARKS, tree);
    view.scan(&start, &key::prefix_end(&start), usize::MAX)?
        .into_iter()
        .map(|(k, _)| {
            let mut at = start.len();
            get_u64(&k, &mut at)
                .ok_or_else(|| StoreError::Entry("a bookmark key doesn't decode".into()))
        })
        .collect()
}

pub(super) fn bookmark_tree(view: &View, b: u64) -> Result<Option<u64>, StoreError> {
    if let Some(m) = bookmark_at(view, b)? {
        return Ok(Some(id(&require_message(view, m)?.1, APPEND_OWNER)));
    }
    bookmark_root(view, b)
}

pub const BOOKMARK_NAMED: u64 = 148;

pub fn bookmark_named_key(tree: u64, name: &[u8], b: u64) -> Vec<u8> {
    let mut k = key::id(BOOKMARK_NAMED, tree);
    put_bytes(&mut k, name);
    put_u64(&mut k, b);
    k
}

pub fn bookmarks_named(view: &View, tree: u64, name: &[u8]) -> Result<Vec<u64>, StoreError> {
    let mut p = key::id(BOOKMARK_NAMED, tree);
    put_bytes(&mut p, name);
    view.scan(&p, &key::prefix_end(&p), 2)?
        .into_iter()
        .map(|(k, _)| {
            let mut at = p.len();
            get_u64(&k, &mut at)
                .ok_or_else(|| StoreError::Entry("a bookmark name key doesn't decode".into()))
        })
        .collect()
}

pub fn bookmark_at(view: &View, b: u64) -> Result<Option<u64>, StoreError> {
    view.get(&key::id(key::BOOKMARK_AT, b))?
        .map(|v| parse_varints::<1>(&v).map(|[m]| m))
        .transpose()
}

pub fn bookmark_mode(view: &View, b: u64) -> Result<Option<u64>, StoreError> {
    if let Some(v) = view.get(&key::id(key::POSITION_MODE, b))? {
        let (r, _) = view.record(parse_loc(&v)?.pos)?;
        return Ok(Some(id(&r, 1)));
    }
    match view.get(&key::id(key::POSITION, b))? {
        Some(v) => Ok(Some(id(&view.record(parse_loc(&v)?.pos)?.0, 1))),
        None => Ok(None),
    }
}

pub const FOLLOWING: u64 = 1;
pub const PINNED: u64 = 2;

pub fn bookmarks_at(view: &View, m: u64) -> Result<Vec<u64>, StoreError> {
    let start = key::id(key::BOOKMARKS_AT, m);
    let end = key::prefix_end(&start);
    view.scan(&start, &end, usize::MAX)?
        .into_iter()
        .map(|(k, _)| {
            let mut at = start.len();
            get_u64(&k, &mut at)
                .ok_or_else(|| StoreError::Entry("a bookmark key doesn't decode".into()))
        })
        .collect()
}

/// Pinned bookmarks on the path to `at` (inclusive), nearest first, then those at `tree`'s root; id order within a
/// message. Reads `tree`'s bookmarks, not the path.
pub fn pinned_above(view: &View, tree: u64, at: Option<u64>) -> Result<Vec<u64>, StoreError> {
    let all = super::recent_history::bookmarks_of(view, tree)?;
    let above = super::state::on_line(view, tree, at, all.iter().filter_map(|(_, m)| *m))?;
    let mut found: Vec<(usize, u64)> = all
        .into_iter()
        .filter_map(|(b, m)| Some((m.map_or(Some(usize::MAX), |m| above.get(&m).copied())?, b)))
        .collect();
    found.sort_unstable();
    let mut out = Vec::new();
    for (_, b) in found {
        if bookmark_mode(view, b)? == Some(PINNED) {
            out.push(b);
        }
    }
    Ok(out)
}

pub struct MessageAppend;

impl Deriver for MessageAppend {
    fn partition(&self, rec: &Record) -> u64 {
        id(rec, APPEND_OWNER)
    }

    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        speaker_in(rec)?;
        super::greeting_index::appended(out, rec);
        let m = id(rec, APPEND_ID);
        let owner = id(rec, APPEND_OWNER);
        let parent = opt_id(rec, APPEND_PARENT);
        if message_loc(view, m)?.is_some() {
            return Err(StoreError::Rejected(format!("message {m} exists")));
        }
        if let Some(p) = parent {
            let (_, pr) = require_message(view, p)?;
            if id(&pr, APPEND_OWNER) != owner {
                return Err(StoreError::Rejected(format!(
                    "message {p} is not in tree {owner}"
                )));
            }
            super::prune::reject_doomed(view, owner, p)?;
        } else {
            super::library::require_history(view, owner)?;
        }
        if let Value::Bytes(sk) = &rec.values[APPEND_SEND_KEY] {
            if sent_message(view, owner, sk)?.is_some() {
                return Err(StoreError::Rejected(format!(
                    "send key already used in tree {owner}"
                )));
            }
            out.put(send_key_key(owner, sk), varints(&[m]));
        }
        let (s, u) = (opt_id(rec, APPEND_SESSION), id(rec, APPEND_USER));
        sessions::check_actor(view, s, Some(u))?;
        out.put(key::id(key::MESSAGE, m), message_entry_bytes(at, parent));
        out.max(key::of(key::NEXT_MESSAGE), m + 1);
        super::who::appended(view, out, rec)?;
        if let Some(s) = s {
            sessions::moved(
                view,
                out,
                s,
                u,
                owner,
                sessions::Spot::Message(m),
                at,
                false,
                true,
                Some(parent),
            )?;
            let f = match parent {
                Some(p) => Fork::Message(p),
                None => Fork::Root(owner),
            };
            sessions::chosen(view, out, s, u, f, Chosen::Message(m), at, false)?;
        }
        let mut w = Writes::new(view);
        let list = match parent {
            Some(p) => List::children(p),
            None => List::roots(owner, 0),
        };
        order::insert(&mut w, list, m, Where::Last)?;
        w.finish(out);
        if text_in_append(id(rec, APPEND_FLAGS)) {
            let text = bytes(rec, APPEND_TEXT);
            let h = Owner::Message(m);
            out.put(
                h.text_key(&FieldRef::Code(MES)),
                Head::new(at, text.len() as u64).bytes(),
            );
            search::index::update(view, out, Scope::chat(owner), m, 0, &[], &items(Some(text)))?;
            message_files::text_written(out, message_files::Text::Message(m, &FieldRef::Code(MES)), text);
        }
        if let Some(p) = parent {
            for b in bookmarks_at(view, p)? {
                if bookmark_mode(view, b)? == Some(FOLLOWING) {
                    bookmark_entries(out, b, owner, p, false);
                    bookmark_entries(out, b, owner, m, true);
                    bookmark_time_del(view, out, b, owner)?;
                    bookmark_time_put(view, out, b, owner, time_of(rec), at.pos)?;
                }
            }
        } else {
            for b in root_bookmarks(view, owner)? {
                if bookmark_mode(view, b)? == Some(FOLLOWING) {
                    root_bookmark_entries(out, b, owner, false);
                    bookmark_entries(out, b, owner, m, true);
                    bookmark_time_del(view, out, b, owner)?;
                    bookmark_time_put(view, out, b, owner, time_of(rec), at.pos)?;
                }
            }
        }
        Ok(())
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        Ok(message_loc(view, id(rec, APPEND_ID))?.is_some_and(|l| l.pos == pos))
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        let m = id(rec, APPEND_ID);
        let Some((l, parent)) = message_entry(view, m)? else {
            return Ok(());
        };
        if l.pos != from {
            return Ok(());
        }
        out.put(key::id(key::MESSAGE, m), message_entry_bytes(to, parent));
        super::kinds::repoint_text_of(
            Owner::Message(m),
            &FieldRef::Code(MES),
            from,
            Some(to),
            view,
            out,
        )
        .map(drop)
    }
}

pub struct MessageDelete;

impl Deriver for MessageDelete {
    fn prepares(&self) -> bool {
        true
    }

    /// Lines in the bin that were replies to the message become replies to its parent, as the writer does for the others.
    fn expand(&self, rec: Record, view: &View) -> Result<Vec<Record>, StoreError> {
        let m = id(&rec, 0);
        let Some((_, parent)) = message_entry(view, m)? else {
            return Ok(vec![rec]);
        };
        let kind = crate::log::format::kind_by_name("messageParent").expect("messageParent kind");
        let to = parent.map_or(Value::Absent, Value::Id);
        let mut out = Vec::new();
        for h in super::hidden_lines::below(view, m)? {
            let values = vec![Value::Id(h), to.clone(), rec.values[1].clone(), rec.values[2].clone()];
            out.push(Record::new(kind, values).map_err(|e| StoreError::Rejected(e.to_string()))?);
        }
        out.push(rec);
        Ok(out)
    }

    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let m = id(rec, 0);
        let (l, append) = require_message(view, m)?;
        if order::count(view, List::children(m))? > 0 {
            return Err(StoreError::Rejected(format!("message {m} has replies")));
        }
        if !bookmarks_at(view, m)?.is_empty() {
            return Err(StoreError::Rejected(format!("a bookmark is at message {m}")));
        }
        let (s, u) = (opt_id(rec, 1), opt_id(rec, 2));
        sessions::check_actor(view, s, u)?;
        let owner = id(&append, APPEND_OWNER);
        super::prune::reject_doomed(view, owner, m)?;
        dead(out, at);
        sessions::restart_walks(view, out, owner)?;
        if let Some(s) = s {
            sessions::activity(view, out, s, owner, at.pos)?;
        }
        delete_message(view, out, m, (l, append), time_at(rec, 3))
    }

    fn is_live(&self, _: &Record, _: u64, _: &View) -> Result<bool, StoreError> {
        Ok(false)
    }

    fn repoint(&self, _: &Record, _: u64, _: Loc, _: &View, _: &mut Out) -> Result<(), StoreError> {
        Ok(())
    }
}

pub(super) fn delete_message(
    view: &View,
    out: &mut Out,
    m: u64,
    (l, append): (Loc, Record),
    time: i64,
) -> Result<(), StoreError> {
    let owner = id(&append, APPEND_OWNER);
    let h = Owner::Message(m);
    let tp = key::id(key::MSG_TEXT, m);
    for (tk, _) in view.scan(&tp, &key::prefix_end(&tp), usize::MAX)? {
        let f = super::library::field_after(&tk, key::MSG_TEXT)?;
        drop_text_of(view, out, h, &f)?;
    }
    for s in [key::MSG_VALUE, key::MSG_TIME, ITEMIZED] {
        let p = key::id(s, m);
        for (k, v) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
            dead(out, parse_loc(&v)?);
            out.del(k);
        }
    }
    super::message_files::message_deleted(view, out, m, owner)?;
    let parent = parent_of(view, m, &append)?;
    if let Some(v) = view.get(&key::id(key::MESSAGE_PARENT, m))? {
        dead(out, parse_loc(&v)?);
        out.del(key::id(key::MESSAGE_PARENT, m));
    }
    let list = match parent {
        Some(p) => List::children(p),
        None => List::roots(owner, group_of(view, m)?),
    };
    out.del(key::id(MESSAGE_GROUP, m));
    if order::contains(view, list, m)? {
        super::hidden_lines::leaves_list(view, out, list, m)?;
        let mut w = Writes::new(view);
        order::remove(&mut w, list, m)?;
        w.finish(out);
        if parent.is_none() {
            super::openings::opening_moved(view, out, owner, m, Some(list.group()), None)?;
        }
    }
    versions_rehomed(view, out, m)?;
    if let Value::Bytes(sk) = &append.values[APPEND_SEND_KEY]
        && view.get(&send_key_key(owner, sk))?.as_deref() == Some(&varints(&[m])[..])
    {
        out.del(send_key_key(owner, sk));
    }
    drop_key(view, out, KEYED_MESSAGE, m)?;
    sessions::message_deleted(view, out, m, parent, owner, time)?;
    super::state::hang_deleted(view, out, owner, super::state::Hang::Message(m))?;
    super::drafts::message_deleted(view, out, m)?;
    super::identity::removed(view, out, m)?;
    dead(out, l);
    out.del(key::id(key::MESSAGE, m));
    super::hidden_lines::message_gone(view, out, m)?;
    out.del(key::id(SHAPE, m));
    super::who::message_gone(view, out, owner, m)
}

fn is_at_or_below(view: &View, a: u64, m: u64) -> Result<bool, StoreError> {
    let mut cur = Some(a);
    let mut steps = 0u64;
    while let Some(c) = cur {
        if c == m {
            return Ok(true);
        }
        let (_, r) = require_message(view, c)?;
        cur = parent_of(view, c, &r)?;
        steps += 1;
        if steps > 1 << 32 {
            return Err(StoreError::Entry(
                "message ancestry has a cycle".into(),
            ));
        }
    }
    Ok(false)
}

pub struct MessageParent;

impl Deriver for MessageParent {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let m = id(rec, 0);
        let new = opt_id(rec, 1);
        let (s, u) = (opt_id(rec, 2), opt_id(rec, 3));
        sessions::check_actor(view, s, u)?;
        let (_, append) = require_message(view, m)?;
        let owner = id(&append, APPEND_OWNER);
        let hidden = super::hidden_lines::is_line(view, m)?;
        if !hidden {
            super::prune::reject_doomed(view, owner, m)?;
        }
        if let Some(p) = new {
            super::prune::reject_doomed(view, owner, p)?;
            let (_, pr) = require_message(view, p)?;
            if id(&pr, APPEND_OWNER) != owner {
                return Err(StoreError::Rejected(format!(
                    "message {p} is not in message {m}'s tree"
                )));
            }
            if is_at_or_below(view, p, m)? {
                return Err(StoreError::Rejected(format!(
                    "message {p} is {m} or below it"
                )));
            }
        }
        if !super::hidden_lines::is_marked(view, m)? {
            super::greeting_index::refresh_first_message(view, out, m, None, None, Some(new))?;
        }
        let k = key::id(key::MESSAGE_PARENT, m);
        if let Some(v) = view.get(&k)? {
            dead(out, parse_loc(&v)?);
        }
        out.put(k, loc_bytes(at));
        let (l, _) = message_entry(view, m)?.expect("required above");
        out.put(key::id(key::MESSAGE, m), message_entry_bytes(l, new));
        if hidden {
            super::hidden_lines::moved(view, out, m, parent_of(view, m, &append)?, new)?;
            sessions::restart_walks(view, out, owner)?;
            return sessions::walk_from(view, out, owner, Some(m));
        }
        let mut w = Writes::new(view);
        let from = list_of(view, m)?;
        super::hidden_lines::leaves_list(view, out, from, m)?;
        order::remove(&mut w, from, m)?;
        let to = match new {
            Some(p) => List::children(p),
            None => List::roots(owner, 0),
        };
        order::insert(&mut w, to, m, Where::Last)?;
        w.finish(out);
        super::hidden_lines::restore_apart(view, out, owner, m)?;
        set_group(out, m, 0);
        let was_root = parent_of(view, m, &append)?.is_none();
        super::openings::opening_moved(view, out, owner, m, was_root.then(|| from.group()), new.is_none().then_some(0))?;
        sessions::restart_walks(view, out, owner)?;
        sessions::walk_from(view, out, owner, Some(m))?;
        if let Some(s) = s {
            sessions::activity(view, out, s, owner, at.pos)?;
        }
        Ok(())
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        live_at(view, &key::id(key::MESSAGE_PARENT, id(rec, 0)), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        repoint_at(
            view,
            out,
            &key::id(key::MESSAGE_PARENT, id(rec, 0)),
            from,
            to,
        )
    }
}

pub const PLACE_AFTER: usize = 1;
pub const PLACE_FIRST: usize = 2;
pub const PLACE_GROUP: usize = 3;
pub const PLACE_FROM: usize = 6;

/// Origin of a message version placed by `messagePlace`'s `from`: `VERSION_OF (m) = origin` and
/// `VERSIONS (origin, m)`. Deleting a message rehomes its versions to its own origin, or to none.
pub const VERSION_OF: u64 = 308;
pub const VERSIONS: u64 = 309;

fn versions_of(view: &View, o: u64) -> Result<Vec<u64>, StoreError> {
    let p = key::id(VERSIONS, o);
    view.scan(&p, &key::prefix_end(&p), usize::MAX)?
        .into_iter()
        .map(|(k, _)| get_u64(&k, &mut p.len()).ok_or_else(|| StoreError::Entry("a version key doesn't decode".into())))
        .collect()
}

fn before(w: &Writes, list: List, x: u64) -> Result<Where, StoreError> {
    Ok(match order::prev(w, list, x)? {
        Some(p) => Where::After(p),
        None => Where::First,
    })
}

/// Place for version `m` of `o` in `o`'s list `list` (as of `w`): after `o` and all of `o`'s transitive versions still
/// in the list. O(log n) per such version.
fn version_place(w: &Writes, view: &View, list: List, o: u64, m: u64) -> Result<Where, StoreError> {
    let mut end = (order::rank(w, list, o)?, o);
    let mut seen = std::collections::HashSet::from([o, m]);
    let mut stack = vec![o];
    while let Some(x) = stack.pop() {
        for v in versions_of(view, x)? {
            if !seen.insert(v) {
                continue;
            }
            if order::contains(w, list, v)? {
                let r = order::rank(w, list, v)?;
                if r > end.0 {
                    end = (r, v);
                }
            }
            stack.push(v);
        }
    }
    Ok(Where::After(end.1))
}

/// Keeps the opening that holds the greeting (the current version) last in greeting group `list`, as of
/// `w`: placing another opening `m` after it puts `m` directly before it instead.
fn current_stays_last(w: &Writes, view: &View, list: List, m: u64, to: Where) -> Result<Where, StoreError> {
    let Some(last) = order::last(w, list)? else {
        return Ok(to);
    };
    let after_last = match to {
        Where::Last => true,
        Where::After(a) => a == last,
        Where::First => false,
    };
    let g = list.group();
    if after_last && !super::openings::holds(view, g, m)? && super::openings::holds(view, g, last)? {
        return before(w, list, last);
    }
    Ok(to)
}

/// On deleting `m`: its versions become versions of `m`'s origin, or of none.
fn versions_rehomed(view: &View, out: &mut Out, m: u64) -> Result<(), StoreError> {
    let origin = match view.get(&key::id(VERSION_OF, m))? {
        Some(b) => Some(parse_varints::<1>(&b)?[0]),
        None => None,
    };
    for v in versions_of(view, m)? {
        out.del(key::ids(VERSIONS, m, v));
        match origin {
            Some(o) => {
                out.put(key::id(VERSION_OF, v), varints(&[o]));
                out.put(key::ids(VERSIONS, o, v), Vec::new());
            }
            None => out.del(key::id(VERSION_OF, v)),
        }
    }
    if let Some(o) = origin {
        out.del(key::ids(VERSIONS, o, m));
        out.del(key::id(VERSION_OF, m));
    }
    Ok(())
}

pub struct MessagePlace;

impl Deriver for MessagePlace {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let m = id(rec, 0);
        let (s, u) = (opt_id(rec, 4), opt_id(rec, 5));
        sessions::check_actor(view, s, u)?;
        let (_, append) = require_message(view, m)?;
        let owner = id(&append, APPEND_OWNER);
        super::prune::reject_doomed(view, owner, m)?;
        let group = match rec.values[PLACE_GROUP] {
            Value::UInt(g) => Some(g),
            _ => None,
        };
        let origin = opt_id(rec, PLACE_FROM);
        let to = match (opt_id(rec, PLACE_AFTER), &rec.values[PLACE_FIRST], origin) {
            (Some(a), _, _) if a == m => {
                return Err(StoreError::Rejected(format!("message {m} can't go after itself")));
            }
            (_, _, Some(o)) if o == m => {
                return Err(StoreError::Rejected(format!("message {m} can't be made from itself")));
            }
            (None, Value::Bit(false), Some(o)) if group.is_none() => {
                if view.get(&key::id(VERSION_OF, m))?.is_some() {
                    return Err(StoreError::Rejected(format!("message {m} already has an origin")));
                }
                Where::After(o)
            }
            (_, _, Some(_)) => {
                return Err(StoreError::Rejected("a version can only go after its origin".into()));
            }
            (Some(a), Value::Bit(false), None) => Where::After(a),
            (None, Value::Bit(true), None) => Where::First,
            (None, _, None) => Where::Last,
            (Some(_), _, None) => {
                return Err(StoreError::Rejected("place is first or after a message, not both".into()));
            }
        };
        let from = list_of(view, m)?;
        let parent = parent_of(view, m, &append)?;
        let into = match (parent, to, group) {
            (Some(_), _, Some(_)) => {
                return Err(StoreError::Rejected(format!("message {m} is a reply; replies have no greeting group")));
            }
            (Some(_), Where::After(a), None) if origin == Some(a) => {
                if list_of(view, a)? != from {
                    return Err(StoreError::Rejected(format!("message {a} isn't an alternative of message {m}")));
                }
                from
            }
            (Some(_), _, None) => from,
            (None, Where::After(a), g) => {
                let theirs = list_of(view, a)?;
                if theirs.group() != g.unwrap_or(theirs.group()) || theirs != List::roots(owner, theirs.group()) {
                    return Err(StoreError::Rejected(format!("message {a} isn't an opening of that group")));
                }
                theirs
            }
            (None, _, Some(g)) => List::roots(owner, g),
            (None, _, None) => from,
        };
        sessions::restart_walks(view, out, owner)?;
        let mut w = Writes::new(view);
        super::hidden_lines::leaves_list(view, out, from, m)?;
        order::remove(&mut w, from, m)?;
        let mut to = match (to, origin) {
            (Where::After(o), Some(_)) => version_place(&w, view, into, o, m)?,
            (to, _) => to,
        };
        if parent.is_none() && into.group() != 0 {
            to = current_stays_last(&w, view, into, m, to)?;
        }
        order::insert(&mut w, into, m, to)?;
        w.finish(out);
        if let Some(o) = origin {
            out.put(key::id(VERSION_OF, m), varints(&[o]));
            out.put(key::ids(VERSIONS, o, m), Vec::new());
        }
        set_group(out, m, into.group());
        if parent_of(view, m, &append)?.is_none() {
            super::openings::opening_moved(view, out, owner, m, Some(from.group()), Some(into.group()))?;
        }
        dead(out, at);
        if let Some(s) = s {
            sessions::activity(view, out, s, owner, at.pos)?;
        }
        Ok(())
    }

    fn is_live(&self, _: &Record, _: u64, _: &View) -> Result<bool, StoreError> {
        Ok(false)
    }

    fn repoint(&self, _: &Record, _: u64, _: Loc, _: &View, _: &mut Out) -> Result<(), StoreError> {
        Ok(())
    }
}

fn live_at(view: &View, k: &[u8], pos: u64) -> Result<bool, StoreError> {
    Ok(view
        .get(k)?
        .map(|b| parse_loc(&b))
        .transpose()?
        .is_some_and(|l| l.pos == pos))
}

fn repoint_at(view: &View, out: &mut Out, k: &[u8], from: u64, to: Loc) -> Result<(), StoreError> {
    if live_at(view, k, from)? {
        out.put(k.to_vec(), loc_bytes(to));
    }
    Ok(())
}

pub fn msg_time_key(m: u64, f: &FieldRef) -> Vec<u8> {
    key::field(key::MSG_TIME, m, f)
}

pub struct MessageTime;

impl Deriver for MessageTime {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (m, f) = (id(rec, 0), field(rec, 1));
        edit_activity(view, out, m, opt_id(rec, 3), opt_id(rec, 4), at)?;
        let h = Owner::Message(m);
        drop_text_of(view, out, h, f)?;
        super::library::drop_json_of(view, out, h, f)?;
        let k = msg_time_key(m, f);
        match view.get(&k)? {
            Some(v) => dead(out, parse_loc(&v)?),
            None => shape_add(out, m, SHAPE_EXTRA),
        }
        out.put(k, loc_bytes(at));
        Ok(())
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        live_at(view, &msg_time_key(id(rec, 0), field(rec, 1)), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        repoint_at(
            view,
            out,
            &msg_time_key(id(rec, 0), field(rec, 1)),
            from,
            to,
        )
    }
}

pub fn drop_time(view: &View, out: &mut Out, m: u64, f: &FieldRef) -> Result<(), StoreError> {
    let k = msg_time_key(m, f);
    if let Some(v) = view.get(&k)? {
        dead(out, parse_loc(&v)?);
        out.del(k);
        shape_add(out, m, -SHAPE_EXTRA);
    }
    Ok(())
}

pub const KEYED_MESSAGE: u8 = 0;
pub const KEYED_SESSION: u8 = 1;
pub const KEYED_USER: u8 = 2;

pub fn key_map_key(space: u8, k: &[u8]) -> Vec<u8> {
    let mut out = key::id(key::KEY_MAP, u64::from(space));
    put_bytes(&mut out, k);
    out
}

pub fn key_of_key(space: u8, i: u64) -> Vec<u8> {
    key::ids(key::KEY_OF, u64::from(space), i)
}

pub fn id_by_key(view: &View, space: u8, k: &[u8]) -> Result<Option<u64>, StoreError> {
    Ok(match key_state(view, space, k)? {
        KeyState::Live(i) => Some(i),
        _ => None,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyState {
    Live(u64),
    Deleted,
    None,
}

pub fn key_state(view: &View, space: u8, k: &[u8]) -> Result<KeyState, StoreError> {
    let Some(v) = view.get(&key_map_key(space, k))? else {
        return Ok(KeyState::None);
    };
    let mut at = 0;
    let i = crate::log::format::get_uvarint(&v, &mut at)
        .map_err(|_| StoreError::Entry("a key entry doesn't decode".into()))?;
    Ok(if at == v.len() {
        KeyState::Live(i)
    } else {
        KeyState::Deleted
    })
}

pub fn key_by_id(view: &View, space: u8, i: u64) -> Result<Option<Vec<u8>>, StoreError> {
    match view.get(&key_of_key(space, i))? {
        Some(v) => Ok(Some(bytes(&view.record(parse_loc(&v)?.pos)?.0, 1).to_vec())),
        None => Ok(None),
    }
}

pub(super) fn tombstone_key(
    view: &View,
    out: &mut Out,
    space: u8,
    i: u64,
) -> Result<(), StoreError> {
    let k = key_of_key(space, i);
    let Some(v) = view.get(&k)? else {
        return Ok(());
    };
    let l = parse_loc(&v)?;
    let (r, _) = view.record(l.pos)?;
    out.put(key_map_key(space, bytes(&r, 1)), varints(&[i, 1]));
    out.del(k);
    dead(out, l);
    Ok(())
}

pub(super) fn drop_key(view: &View, out: &mut Out, space: u8, i: u64) -> Result<(), StoreError> {
    let k = key_of_key(space, i);
    let Some(v) = view.get(&k)? else {
        return Ok(());
    };
    let l = parse_loc(&v)?;
    let (r, _) = view.record(l.pos)?;
    out.del(key_map_key(space, bytes(&r, 1)));
    out.del(k);
    dead(out, l);
    if space == KEYED_MESSAGE {
        shape_add(out, i, -SHAPE_KEYED);
    }
    Ok(())
}

fn keyed(rec: &Record) -> (u8, u64) {
    match rec.values[0] {
        Value::Sel(s, i) => (s, i),
        _ => unreachable!("checked by Record::new"),
    }
}

pub struct KeyMap;

impl Deriver for KeyMap {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (space, i) = keyed(rec);
        let k = bytes(rec, 1);
        if id_by_key(view, space, k)?.is_some() {
            return Err(StoreError::Rejected("key already maps to an id".into()));
        }
        if view.get(&key_of_key(space, i))?.is_some() {
            return Err(StoreError::Rejected(format!("id {i} has a key already")));
        }
        if space == KEYED_SESSION && view.get(&key::id(key::POSITION, i))?.is_some() {
            return Err(StoreError::Rejected(format!("position {i} is a bookmark")));
        }
        out.put(key_map_key(space, k), varints(&[i]));
        out.put(key_of_key(space, i), loc_bytes(at));
        if space == KEYED_MESSAGE {
            shape_add(out, i, SHAPE_KEYED);
        }
        let next = match space {
            KEYED_MESSAGE => key::NEXT_MESSAGE,
            KEYED_SESSION => key::NEXT_POSITION,
            _ => key::NEXT_USER,
        };
        out.max(key::of(next), i + 1);
        Ok(())
    }

    fn partition(&self, rec: &Record) -> u64 {
        keyed(rec).1
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        let (space, i) = keyed(rec);
        live_at(view, &key_of_key(space, i), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        let (space, i) = keyed(rec);
        repoint_at(view, out, &key_of_key(space, i), from, to)
    }
}

pub fn is_session(view: &View, p: u64) -> Result<bool, StoreError> {
    Ok(view.get(&key_of_key(KEYED_SESSION, p))?.is_some())
}

fn check_mode(mode: u64) -> Result<(), StoreError> {
    if mode == FOLLOWING || mode == PINNED {
        Ok(())
    } else {
        Err(StoreError::Rejected(format!("no bookmark mode {mode}")))
    }
}

pub struct PositionCreate;

impl Deriver for PositionCreate {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (b, mode, ptr) = (id(rec, 0), id(rec, 1), id(rec, 4));
        check_mode(mode)?;
        if view.get(&key::id(key::POSITION, b))?.is_some() || is_session(view, b)? {
            return Err(StoreError::Rejected(format!("position {b} exists")));
        }
        let (_, m) = require_message(view, ptr)?;
        let (s, u) = (id(rec, 2), id(rec, 3));
        sessions::check_actor(view, Some(s), Some(u))?;
        let tree = id(&m, APPEND_OWNER);
        super::prune::reject_doomed(view, tree, ptr)?;
        out.put(key::id(key::POSITION, b), loc_bytes(at));
        out.max(key::of(key::NEXT_POSITION), b + 1);
        bookmark_entries(out, b, tree, ptr, true);
        bookmark_time_put(view, out, b, tree, time_of(&m), at.pos)?;
        sessions::branch_created(out, ptr, b);
        super::kinds::version(view, out, tree, at)?;
        sessions::activity(view, out, s, tree, at.pos)
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        live_at(view, &key::id(key::POSITION, id(rec, 0)), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        repoint_at(view, out, &key::id(key::POSITION, id(rec, 0)), from, to)
    }
}

pub struct PositionRoot;

impl Deriver for PositionRoot {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (b, mode, tree) = (id(rec, 0), id(rec, 1), id(rec, 4));
        check_mode(mode)?;
        if view.get(&key::id(key::POSITION, b))?.is_some() || is_session(view, b)? {
            return Err(StoreError::Rejected(format!("position {b} exists")));
        }
        let (s, u) = (id(rec, 2), id(rec, 3));
        sessions::check_actor(view, Some(s), Some(u))?;
        out.put(key::id(key::POSITION, b), loc_bytes(at));
        out.max(key::of(key::NEXT_POSITION), b + 1);
        root_bookmark_entries(out, b, tree, true);
        bookmark_time_put(view, out, b, tree, time_at(rec, 5), at.pos)?;
        super::kinds::version(view, out, tree, at)?;
        sessions::activity(view, out, s, tree, at.pos)
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        live_at(view, &key::id(key::POSITION, id(rec, 0)), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        repoint_at(view, out, &key::id(key::POSITION, id(rec, 0)), from, to)
    }
}

pub struct PositionName;

impl Deriver for PositionName {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let p = id(rec, 0);
        if view.get(&key::id(key::POSITION, p))?.is_none() && !is_session(view, p)? {
            return Err(StoreError::Rejected(format!("no position {p}")));
        }
        reject_hidden_bookmark(view, p)?;
        let k = key::id(key::POSITION_NAME, p);
        if is_session(view, p)? {
            let name = match &rec.values[1] {
                Value::Text(t) => Some(t.as_slice()),
                _ => None,
            };
            let old = super::searched::position_name(view, p)?;
            super::searched::session_named(view, out, p, old.as_deref(), name)?;
            if let Some(o) = &old {
                out.del(sessions::named_key(o, p));
            }
            if let Some(n) = name {
                out.put(sessions::named_key(n, p), Vec::new());
            }
        } else if let Some(tree) = bookmark_tree(view, p)? {
            let name = match &rec.values[1] {
                Value::Text(t) => Some(t.as_slice()),
                _ => None,
            };
            if let Some(o) = super::searched::position_name(view, p)? {
                out.del(bookmark_named_key(tree, &o, p));
            }
            if let Some(n) = name {
                out.put(bookmark_named_key(tree, n, p), Vec::new());
            }
            super::kinds::version(view, out, tree, at)?;
        }
        if let Some(v) = view.get(&k)? {
            dead(out, parse_loc(&v)?);
        }
        if rec.values[1] == Value::Absent {
            dead(out, at);
            out.del(k);
        } else {
            out.put(k, loc_bytes(at));
        }
        Ok(())
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        live_at(view, &key::id(key::POSITION_NAME, id(rec, 0)), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        repoint_at(
            view,
            out,
            &key::id(key::POSITION_NAME, id(rec, 0)),
            from,
            to,
        )
    }
}

pub struct PositionMode;

impl Deriver for PositionMode {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (b, mode) = (id(rec, 0), id(rec, 1));
        check_mode(mode)?;
        if view.get(&key::id(key::POSITION, b))?.is_none() {
            return Err(StoreError::Rejected(format!("no bookmark {b}")));
        }
        let k = key::id(key::POSITION_MODE, b);
        if let Some(v) = view.get(&k)? {
            dead(out, parse_loc(&v)?);
        }
        out.put(k, loc_bytes(at));
        Ok(())
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        live_at(view, &key::id(key::POSITION_MODE, id(rec, 0)), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        repoint_at(
            view,
            out,
            &key::id(key::POSITION_MODE, id(rec, 0)),
            from,
            to,
        )
    }
}

pub struct PositionMove;

impl Deriver for PositionMove {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (b, target) = (id(rec, 0), opt_id(rec, 2));
        if view.get(&key::id(key::POSITION, b))?.is_none() {
            return Err(StoreError::Rejected(format!("no bookmark {b}")));
        }
        reject_hidden_bookmark(view, b)?;
        let Some(tree) = bookmark_tree(view, b)? else {
            return Err(StoreError::Rejected(format!("bookmark {b} has no tree")));
        };
        if let Some(m) = target {
            if sessions::tree_of(view, m)? != tree {
                return Err(StoreError::Rejected(format!(
                    "message {m} isn't in tree {tree}"
                )));
            }
            super::prune::reject_doomed(view, tree, m)?;
        }
        match bookmark_at(view, b)? {
            Some(m) => bookmark_entries(out, b, tree, m, false),
            None => root_bookmark_entries(out, b, tree, false),
        }
        bookmark_time_del(view, out, b, tree)?;
        match target {
            Some(m) => {
                bookmark_entries(out, b, tree, m, true);
                bookmark_time_put(view, out, b, tree, message_time(view, m)?, at.pos)?;
            }
            None => {
                root_bookmark_entries(out, b, tree, true);
                bookmark_time_put(view, out, b, tree, time_at(rec, 1), at.pos)?;
            }
        }
        let k = key::id(key::POSITION_MOVE, b);
        if let Some(v) = view.get(&k)? {
            dead(out, parse_loc(&v)?);
        }
        out.put(k, loc_bytes(at));
        Ok(())
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        live_at(view, &key::id(key::POSITION_MOVE, id(rec, 0)), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        repoint_at(
            view,
            out,
            &key::id(key::POSITION_MOVE, id(rec, 0)),
            from,
            to,
        )
    }
}

pub struct PositionDelete;

impl Deriver for PositionDelete {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let b = id(rec, 0);
        let Some(v) = view.get(&key::id(key::POSITION, b))? else {
            if !is_session(view, b)? {
                return Err(StoreError::Rejected(format!("no position {b}")));
            }
            dead(out, at);
            let old = super::searched::position_name(view, b)?;
            super::searched::session_named(view, out, b, old.as_deref(), None)?;
            if let Some(o) = &old {
                out.del(sessions::named_key(o, b));
            }
            if let Some(n) = view.get(&key::id(key::POSITION_NAME, b))? {
                dead(out, parse_loc(&n)?);
                out.del(key::id(key::POSITION_NAME, b));
            }
            return sessions::session_deleted(view, out, b);
        };
        dead(out, at);
        bookmark_deleted(view, out, b, parse_loc(&v)?, at)
    }

    fn is_live(&self, _: &Record, _: u64, _: &View) -> Result<bool, StoreError> {
        Ok(false)
    }

    fn repoint(&self, _: &Record, _: u64, _: Loc, _: &View, _: &mut Out) -> Result<(), StoreError> {
        Ok(())
    }
}

pub(super) fn bookmark_deleted(
    view: &View,
    out: &mut Out,
    b: u64,
    cl: Loc,
    at: Loc,
) -> Result<(), StoreError> {
    let (create, _) = view.record(cl.pos)?;
    if create.kind.name == "positionCreate" {
        let created_at = id(&create, 4);
        if message_loc(view, created_at)?.is_some() {
            sessions::branch_deleted(out, created_at, b);
        }
    }
    dead(out, cl);
    out.del(key::id(key::POSITION, b));
    for s in [key::POSITION_NAME, key::POSITION_MODE, key::POSITION_MOVE] {
        if let Some(v) = view.get(&key::id(s, b))? {
            dead(out, parse_loc(&v)?);
            out.del(key::id(s, b));
        }
    }
    if let Some(m) = bookmark_at(view, b)? {
        let (_, r) = require_message(view, m)?;
        let tree = id(&r, APPEND_OWNER);
        if let Some(n) = super::searched::position_name(view, b)? {
            out.del(bookmark_named_key(tree, &n, b));
        }
        bookmark_entries(out, b, tree, m, false);
        bookmark_time_del(view, out, b, tree)?;
        super::kinds::version(view, out, tree, at)?;
    } else if let Some(tree) = bookmark_root(view, b)? {
        if let Some(n) = super::searched::position_name(view, b)? {
            out.del(bookmark_named_key(tree, &n, b));
        }
        root_bookmark_entries(out, b, tree, false);
        bookmark_time_del(view, out, b, tree)?;
        super::kinds::version(view, out, tree, at)?;
    }
    Ok(())
}

pub struct PointerMove;

impl Deriver for PointerMove {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (s, u, target) = (id(rec, 0), id(rec, 1), id(rec, 2));
        sessions::check_actor(view, Some(s), Some(u))?;
        let (_, r) = require_message(view, target)?;
        super::prune::reject_doomed(view, id(&r, APPEND_OWNER), target)?;
        sessions::moved(
            view,
            out,
            s,
            u,
            id(&r, APPEND_OWNER),
            sessions::Spot::Message(target),
            at,
            true,
            false,
            None,
        )
    }

    fn is_live(&self, _: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        Ok(sessions::history_entry(view, pos)?.is_some())
    }

    fn repoint(
        &self,
        _: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        sessions::history_repoint(view, out, from, to)
    }
}

fn message_in(view: &View, tree: u64, m: Option<u64>) -> Result<(), StoreError> {
    super::library::require_history(view, tree)?;
    if let Some(m) = m {
        if sessions::tree_of(view, m)? != tree {
            return Err(StoreError::Rejected(format!("message {m} isn't in tree {tree}")));
        }
        super::prune::reject_doomed(view, tree, m)?;
    }
    Ok(())
}

/// A tab's position in a history, as it was when the store was converted: without a step in its history of positions,
/// and without making a leaf of where it was. `step` is the entry of that history it is at.
pub struct SessionPlace;

impl Deriver for SessionPlace {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (s, u, tree, m) = (id(rec, 0), id(rec, 1), id(rec, 2), opt_id(rec, 3));
        sessions::check_actor(view, Some(s), Some(u))?;
        message_in(view, tree, m)?;
        let spot = m.map_or(sessions::Spot::Root(time_at(rec, 4)), sessions::Spot::Message);
        let step = match rec.values[5] {
            Value::UInt(n) => Some(n),
            _ => None,
        };
        dead(out, at);
        sessions::placed(view, out, s, u, tree, spot, at, step)
    }

    fn is_live(&self, _: &Record, _: u64, _: &View) -> Result<bool, StoreError> {
        Ok(false)
    }

    fn repoint(&self, _: &Record, _: u64, _: Loc, _: &View, _: &mut Out) -> Result<(), StoreError> {
        Ok(())
    }
}

/// The next entry of a tab's history of positions, without moving the tab.
pub struct SessionStep;

impl Deriver for SessionStep {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (s, tree, m) = (id(rec, 0), id(rec, 1), opt_id(rec, 2));
        sessions::check_actor(view, Some(s), None)?;
        message_in(view, tree, m)?;
        sessions::step_added(view, out, s, tree, m, at, true)
    }

    fn is_live(&self, _: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        Ok(sessions::history_entry(view, pos)?.is_some())
    }

    fn repoint(&self, _: &Record, from: u64, to: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        sessions::history_repoint(view, out, from, to)
    }
}

/// `message` is where a tab once left, for the place where it split off at `split` (none: at the start). See
/// `recent_history`.
pub struct Leaf;

impl Deriver for Leaf {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (m, split) = (id(rec, 0), opt_id(rec, 1));
        let tree = sessions::tree_of(view, m)?;
        message_in(view, tree, Some(m))?;
        message_in(view, tree, split)?;
        dead(out, at);
        super::recent_history::leaf_placed(view, out, tree, m, split, at.pos)
    }

    fn is_live(&self, _: &Record, _: u64, _: &View) -> Result<bool, StoreError> {
        Ok(false)
    }

    fn repoint(&self, _: &Record, _: u64, _: Loc, _: &View, _: &mut Out) -> Result<(), StoreError> {
        Ok(())
    }
}

pub struct PointerRoot;

impl Deriver for PointerRoot {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (s, u, tree) = (id(rec, 0), id(rec, 1), id(rec, 2));
        sessions::check_actor(view, Some(s), Some(u))?;
        let spot = sessions::Spot::Root(time_at(rec, 3));
        sessions::moved(view, out, s, u, tree, spot, at, true, false, None)
    }

    fn is_live(&self, _: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        Ok(sessions::history_entry(view, pos)?.is_some())
    }

    fn repoint(
        &self,
        _: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        sessions::history_repoint(view, out, from, to)
    }
}

pub struct UserPosition;

impl Deriver for UserPosition {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (u, tree, m) = (id(rec, 0), id(rec, 1), opt_id(rec, 2));
        sessions::check_actor(view, None, Some(u))?;
        if let Some(m) = m {
            if sessions::tree_of(view, m)? != tree {
                return Err(StoreError::Rejected(format!(
                    "message {m} isn't in tree {tree}"
                )));
            }
            super::prune::reject_doomed(view, tree, m)?;
        }
        dead(out, at);
        sessions::set_user_tree(view, out, u, tree, sessions::NO_SESSION, m)
    }

    fn is_live(&self, _: &Record, _: u64, _: &View) -> Result<bool, StoreError> {
        Ok(false)
    }

    fn repoint(&self, _: &Record, _: u64, _: Loc, _: &View, _: &mut Out) -> Result<(), StoreError> {
        Ok(())
    }
}

/// Deriver for retired record kinds: old logs may still hold them (dead); new ones are rejected.
pub struct HistoryStep;

impl Deriver for HistoryStep {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (s, u, n) = (id(rec, 0), id(rec, 1), id(rec, 2));
        sessions::check_actor(view, Some(s), Some(u))?;
        sessions::stepped(view, out, s, u, n, at, time_at(rec, 3))
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        sessions::step_live(view, id(rec, 0), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        sessions::step_repoint(view, out, id(rec, 0), from, to)
    }
}

pub struct SessionFork;

impl Deriver for SessionFork {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (s, from, u, len, c) = (id(rec, 0), id(rec, 1), id(rec, 2), id(rec, 3), id(rec, 4));
        sessions::forked(view, out, s, from, u, len, c, at, time_at(rec, 5))
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        sessions::fork_live(view, id(rec, 0), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        sessions::fork_repoint(view, out, id(rec, 0), from, to)
    }
}

/// A fork selection at a history's start naming a card greeting not stored as an opening.
pub struct GreetingChoice;

impl Deriver for GreetingChoice {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (s, u, tree) = (id(rec, 0), id(rec, 1), id(rec, 2));
        let (card, index) = (id(rec, 3), id(rec, 4));
        sessions::check_actor(view, Some(s), Some(u))?;
        super::library::require_history(view, tree)?;
        let chosen = Chosen::Greeting { card, index };
        sessions::chosen(view, out, s, u, Fork::Root(tree), chosen, at, true)?;
        sessions::activity(view, out, s, tree, at.pos)
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        sessions::selection_live(view, rec, pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        sessions::selection_repoint(view, out, rec, from, to)
    }
}

pub struct ForkSelection;

impl Deriver for ForkSelection {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (reply, s, u) = (id(rec, 1), id(rec, 2), id(rec, 3));
        sessions::check_actor(view, Some(s), Some(u))?;
        let (f, tree) = Fork::of(view, reply)?;
        super::prune::reject_doomed(view, tree, reply)?;
        let named = match opt_id(rec, 0) {
            Some(m) => Fork::Message(m),
            None => Fork::Root(tree),
        };
        if named != f {
            return Err(StoreError::Rejected(format!(
                "message {reply} isn't a reply at that fork"
            )));
        }
        sessions::chosen(view, out, s, u, f, Chosen::Message(reply), at, true)?;
        sessions::activity(view, out, s, tree, at.pos)
    }

    fn partition(&self, rec: &Record) -> u64 {
        id(rec, 1)
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        sessions::selection_live(view, rec, pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        sessions::selection_repoint(view, out, rec, from, to)
    }
}

pub const ITEMIZED: u64 = 170;

pub fn itemization(view: &View, m: u64) -> Result<Option<(bool, Vec<u8>)>, StoreError> {
    match view.get(&key::id(ITEMIZED, m))? {
        Some(b) => {
            let (r, _) = view.record(parse_loc(&b)?.pos)?;
            Ok(Some((
                r.values[1] == Value::Bit(true),
                bytes(&r, 2).to_vec(),
            )))
        }
        None => Ok(None),
    }
}

pub struct Itemization;

impl Deriver for Itemization {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let m = id(rec, 0);
        let (_, r) = require_message(view, m)?;
        let has = rec.values[2] != Value::Absent;
        if has {
            super::prune::reject_doomed(view, id(&r, APPEND_OWNER), m)?;
        }
        let k = key::id(ITEMIZED, m);
        let had = match view.get(&k)? {
            Some(b) => {
                dead(out, parse_loc(&b)?);
                true
            }
            None => false,
        };
        if has {
            out.put(k, loc_bytes(at));
        } else {
            dead(out, at);
            out.del(k);
        }
        shape_add(out, m, (i64::from(has) - i64::from(had)) * SHAPE_ITEMIZED);
        Ok(())
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        live_at(view, &key::id(ITEMIZED, id(rec, 0)), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        repoint_at(view, out, &key::id(ITEMIZED, id(rec, 0)), from, to)
    }
}

pub fn deriver(kind: &str) -> Option<&'static dyn Deriver> {
    Some(match kind {
        "itemization" => &Itemization,
        "pointerMove" => &PointerMove,
        "pointerRoot" => &PointerRoot,
        "sessionPlace" => &SessionPlace,
        "sessionStep" => &SessionStep,
        "leaf" => &Leaf,
        "historyStep" => &HistoryStep,
        "sessionFork" => &SessionFork,
        "userPosition" => &UserPosition,
        "greetingChoice" => &GreetingChoice,
        "forkSelection" => &ForkSelection,
        "messageAppend" => &MessageAppend,
        "messageDelete" => &MessageDelete,
        "messageParent" => &MessageParent,
        "messagePlace" => &MessagePlace,
        "messageTime" => &MessageTime,
        "keyMap" => &KeyMap,
        "positionCreate" => &PositionCreate,
        "positionRoot" => &PositionRoot,
        "positionName" => &PositionName,
        "positionMode" => &PositionMode,
        "positionMove" => &PositionMove,
        "positionDelete" => &PositionDelete,
        "subtreeDelete" => &super::prune::SubtreeDelete,
        _ => return None,
    })
}

#[cfg(test)]
pub fn shape_scanned(v: &View, m: u64) -> Result<Shape, StoreError> {
    let count = |p: Vec<u8>| -> Result<usize, StoreError> {
        Ok(v.scan(&p, &key::prefix_end(&p), usize::MAX)?.len())
    };
    let mut extras = 0;
    let tp = key::id(key::MSG_TEXT, m);
    let mut mes_head = None;
    for (k, b) in v.scan(&tp, &key::prefix_end(&tp), usize::MAX)? {
        if super::library::field_after(&k, key::MSG_TEXT)? == FieldRef::Code(MES) {
            let [pos, _, _, edits, _] = parse_varints::<5>(&b)?;
            mes_head = Some((pos, edits));
        } else {
            extras += 1;
        }
    }
    let (l, rec) = require_message(v, m)?;
    if !own_text_plain(l, &rec, mes_head) {
        extras += 1;
    }
    extras += count(key::id(key::MSG_VALUE, m))?;
    extras += count(key::id(key::MSG_TIME, m))?;
    extras += count(key::id(sessions::BRANCH_FROM, m))?;
    extras += count(key::ids(super::state::STATE_AT, 1, m))?;
    Ok(Shape {
        replies: order::count(v, List::children(m))?,
        itemized: v.get(&key::id(ITEMIZED, m))?.is_some(),
        keyed: v.get(&key_of_key(KEYED_MESSAGE, m))?.is_some(),
        extras: extras as u64,
    })
}
