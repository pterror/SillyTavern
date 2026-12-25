//! Recycle bin: things deleted by the user, hidden until restored or really deleted.
//!
//! A thing is an entity or a line of messages, named by its first message. An item is what the user deleted, with all
//! that went along, named by the thing that was deleted. A hidden thing keeps its records and values, and is in no list,
//! count, search or index; restoring derives those entries from its values again.

use super::StoreError;
use super::chat_query::Js;
use super::derive::{Deriver, Loc, Out, Steps, View};
use super::kinds::{Cur, bytes, dead, id, key, loc_bytes, parse_loc, parse_varints, varints};
use super::library::{self, CHARACTER, counter};
use super::damage::readable;
use super::unreadable::{self, Left};
use super::{books, carriers, chat, hidden_lines, places, searched, sessions, tags};
use crate::keyspace::val::{get_u64, put_u64};
use crate::log::format::{Record, Value, kind_by_name};

/// thing → [item's thing (2), log position and length of its `binned`, approximate bytes]
pub const HIDDEN: u64 = 26;
/// item → [time key, session + 1, user + 1]
pub const BIN_ITEM: u64 = 27;
/// (time key, item): items by when they were deleted
pub const BIN_ORDER: u64 = 28;
/// (item, thing)
pub const BIN_IN: u64 = 29;
/// (tag, entity) → location of the tagAssign, in place of `MEMBER` while the entity is hidden
pub const HIDDEN_MEMBER: u64 = 30;
/// (entity, tag)
pub const HIDDEN_MEMBER_OF: u64 = 31;
/// item → approximate bytes of its things
pub const BIN_BYTES: u64 = 33;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Thing {
    Entity(u64),
    Line(u64),
}

fn bad(what: &str) -> StoreError {
    StoreError::Entry(format!("bad {what}"))
}

fn rejected(why: String) -> StoreError {
    StoreError::Rejected(why)
}

impl Thing {
    fn of(v: &Value) -> Option<Thing> {
        match *v {
            Value::Sel(0, e) => Some(Thing::Entity(e)),
            Value::Sel(1, m) => Some(Thing::Line(m)),
            _ => None,
        }
    }

    fn parts(self) -> [u64; 2] {
        match self {
            Thing::Entity(e) => [0, e],
            Thing::Line(m) => [1, m],
        }
    }

    fn from_parts([space, i]: [u64; 2]) -> Thing {
        if space == 0 { Thing::Entity(i) } else { Thing::Line(i) }
    }

    pub(super) fn put(self, k: &mut Vec<u8>) {
        for v in self.parts() {
            put_u64(k, v);
        }
    }

    pub(super) fn get(k: &[u8], at: &mut usize) -> Result<Thing, StoreError> {
        let mut next = || get_u64(k, at).ok_or_else(|| bad("bin key"));
        Ok(Thing::from_parts([next()?, next()?]))
    }

    pub(super) fn key(self, structure: u64) -> Vec<u8> {
        let mut k = key::of(structure);
        self.put(&mut k);
        k
    }

    fn named(self) -> String {
        match self {
            Thing::Entity(e) => format!("entity {e}"),
            Thing::Line(m) => format!("message {m}"),
        }
    }

    fn js(self, view: &View) -> Result<Js, StoreError> {
        Ok(Js::Obj(match self {
            Thing::Entity(e) => vec![("entity", Js::Big(e))],
            Thing::Line(m) => vec![
                ("message", Js::Big(m)),
                ("history", Js::Big(super::chat::owner_of(view, m)?)),
            ],
        }))
    }
}

fn in_key(item: Thing, thing: Thing) -> Vec<u8> {
    let mut k = item.key(BIN_IN);
    thing.put(&mut k);
    k
}

fn order_key(time: u64, item: Thing) -> Vec<u8> {
    let mut k = key::id(BIN_ORDER, time);
    item.put(&mut k);
    k
}

struct Hidden {
    item: Thing,
    at: Loc,
    bytes: u64,
}

fn hidden(view: &View, thing: Thing) -> Result<Option<Hidden>, StoreError> {
    let Some(b) = view.get(&thing.key(HIDDEN))? else {
        return Ok(None);
    };
    let [space, i, pos, len, bytes] = parse_varints::<5>(&b)?;
    Ok(Some(Hidden {
        item: Thing::from_parts([space, i]),
        at: Loc { pos, len },
        bytes,
    }))
}

fn hidden_bytes(h: &Hidden) -> Vec<u8> {
    let [space, i] = h.item.parts();
    varints(&[space, i, h.at.pos, h.at.len, h.bytes])
}

/// Whether entity `e` is in the bin.
pub fn is_hidden(view: &View, e: u64) -> Result<bool, StoreError> {
    Ok(view.get(&Thing::Entity(e).key(HIDDEN))?.is_some())
}

pub fn item_of(view: &View, thing: Thing) -> Result<Option<Thing>, StoreError> {
    Ok(hidden(view, thing)?.map(|h| h.item))
}

pub fn add_bytes(out: &mut Out, item: Thing, n: i64) {
    if n != 0 {
        out.add(item.key(BIN_BYTES), n);
    }
}

fn things_of(view: &View, item: Thing) -> Result<Vec<Thing>, StoreError> {
    let p = item.key(BIN_IN);
    view.scan(&p, &key::prefix_end(&p), usize::MAX)?
        .into_iter()
        .map(|(k, _)| Thing::get(&k, &mut p.len()))
        .collect()
}

/// Takes `e` out of the indexes only its type has. The entity's own values are still readable.
fn type_hidden(view: &View, out: &mut Out, e: u64, kind: u64, at: Loc) -> Result<(), StoreError> {
    match kind {
        books::ENTRY => places::entry_hidden(view, out, e, at),
        library::HISTORY => hidden_lines::hide_all(view, out, e),
        _ => Ok(()),
    }
}

/// Puts `e` back into them from its values as they are now.
fn type_shown(view: &View, out: &mut Out, e: u64, kind: u64, at: Loc) -> Result<(), StoreError> {
    match kind {
        books::ENTRY => places::entry_shown(view, out, e, at),
        library::HISTORY => hidden_lines::show_all(view, out, e),
        _ => Ok(()),
    }
}

/// Approximate bytes beyond the entity's own values. A history's messages are added by the background as it hides them.
fn type_bytes(view: &View, e: u64, kind: u64) -> Result<u64, StoreError> {
    match kind {
        books::BOOK => Ok(super::book_stats::book_stat(view, e)?.bytes.max(0) as u64),
        _ => Ok(0),
    }
}

fn value_bytes(view: &View, e: u64) -> Result<u64, StoreError> {
    let p = key::id(key::HEAD, e);
    let mut n = 0;
    for (_, v) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        n += match Cur::parse(&v)? {
            Cur::Text(h) | Cur::Json(h) => h.size(),
            Cur::Whole(l) => l.len,
        };
    }
    Ok(n)
}

fn hash_keys(view: &View, e: u64) -> Result<Vec<Vec<u8>>, StoreError> {
    let p = key::id(key::HASH, e);
    let mut out = Vec::new();
    for (_, v) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let (r, _) = view.record(parse_loc(&v)?.pos)?;
        if let Value::Bytes(h) = &r.values[2] {
            let mut k = library::hash_index_prefix(id(&r, 1), h);
            put_u64(&mut k, e);
            out.push(k);
        }
    }
    Ok(out)
}

fn hide_entity(view: &View, out: &mut Out, e: u64, at: Loc) -> Result<u64, StoreError> {
    let Some((kind, k, _)) = library::entity_info(view, e)? else {
        return Err(rejected(format!("no entity {e}")));
    };
    if !matches!(kind, CHARACTER | library::HISTORY | books::BOOK | books::ENTRY) {
        return Err(rejected(format!("entity {e} is of type {kind}, which doesn't go to the bin")));
    }
    let bytes = value_bytes(view, e)? + type_bytes(view, e, kind)?;
    let mut left = Left::default();
    let (state, searched_for) = unreadable::state(view, e)?;
    let mut steps = Steps::new(view);
    steps.run(|v, o| {
        left.words = searched::hidden(v, o, e, kind, &k)?;
        tags::entity_deleted(v, o, e)?;
        let hashes = match readable(v.log, || hash_keys(v, e))? {
            Some(keys) => keys,
            None => {
                left.entries = unreadable::hash_entries(v, e)?;
                left.entries.iter().map(|(k, _)| k.clone()).collect()
            }
        };
        for hk in hashes {
            o.del(hk);
        }
        o.del(library::entity_key_key(kind, &k));
        super::kinds::version_deleted(v, o, e, kind, &k, at)
    })?;
    if let Some(st) = &state {
        steps.run(|v, o| library::reposition(v, o, e, Some(st), None))?;
    }
    if searched_for {
        left.place = state;
    }
    for tag in library::tags_of(view, e)? {
        steps.run(|v, o| carriers::changed(v, o, tag, e, -1))?;
        steps.run(|v, o| {
            tags::carriers_changed(v, o, tag, -1)?;
            let mk = key::ids(key::MEMBER, tag, e);
            let host = v.get(&mk)?.ok_or_else(|| bad("tag assignment"))?;
            o.put(key::ids(HIDDEN_MEMBER, tag, e), loc_bytes(library::parse_host(&host)?.0));
            o.put(key::ids(HIDDEN_MEMBER_OF, e, tag), Vec::new());
            o.del(mk);
            super::kinds::uncount_member(o, e, tag);
            Ok(())
        })?;
    }
    if kind == books::BOOK {
        steps.run(|v, o| {
            left.entries.extend(books::unlisted(v, o, e)?);
            Ok(())
        })?;
    }
    if kind == CHARACTER {
        steps.run(|v, o| {
            if readable(v.log, || books::linker_deleted(v, o, e))?.is_none() {
                let links = unreadable::linked_entries(v, e)?;
                books::unlinked(o, e, links.iter().map(|(k, _)| k.clone()));
                left.entries.extend(links);
            }
            Ok(())
        })?;
    }
    steps.run(|v, o| type_hidden(v, o, e, kind, at))?;
    steps.run(|_, o| {
        left.save(o, e);
        Ok(())
    })?;
    steps.finish(out);
    Ok(bytes)
}

/// Tags a hidden entity carries, as assigned (merges not followed).
pub fn hidden_tags(view: &View, e: u64) -> Result<Vec<u64>, StoreError> {
    let p = key::id(HIDDEN_MEMBER_OF, e);
    view.scan(&p, &key::prefix_end(&p), usize::MAX)?
        .into_iter()
        .map(|(k, _)| get_u64(&k, &mut p.len()).ok_or_else(|| bad("hidden tag key")))
        .collect()
}

pub fn carried_hidden(view: &View, tag: u64) -> Result<bool, StoreError> {
    let p = key::id(HIDDEN_MEMBER, tag);
    Ok(!view.scan(&p, &key::prefix_end(&p), 1)?.is_empty())
}

fn drop_hidden_tag(out: &mut Out, e: u64, tag: u64) {
    out.del(key::ids(HIDDEN_MEMBER, tag, e));
    out.del(key::ids(HIDDEN_MEMBER_OF, e, tag));
}

/// `tagAssign` on a hidden entity: kept aside until the entity is back.
pub fn assign_hidden(view: &View, out: &mut Out, e: u64, tag: u64, at: Option<Loc>) -> Result<(), StoreError> {
    if let Some(b) = view.get(&key::ids(HIDDEN_MEMBER, tag, e))? {
        dead(out, parse_loc(&b)?);
        drop_hidden_tag(out, e, tag);
    }
    if let Some(at) = at {
        out.put(key::ids(HIDDEN_MEMBER, tag, e), loc_bytes(at));
        out.put(key::ids(HIDDEN_MEMBER_OF, e, tag), Vec::new());
    }
    Ok(())
}

/// `HIDDEN` is already gone in `view`.
fn show_entity(view: &View, out: &mut Out, e: u64, at: Loc) -> Result<(), StoreError> {
    let Some((kind, k, _)) = library::entity_info(view, e)? else {
        return Err(rejected(format!("no entity {e}")));
    };
    let kk = library::entity_key_key(kind, &k);
    if view.get(&kk)?.is_some() {
        return Err(rejected(format!(
            "entity {e} can't come back: another entity of type {kind} has its key now"
        )));
    }
    let mut steps = Steps::new(view);
    let left = Left::of(view, e)?;
    steps.run(|v, o| {
        o.put(kk, library::uvarint(e));
        for hk in readable(v.log, || hash_keys(v, e))?.unwrap_or_default() {
            o.put(hk, Vec::new());
        }
        if kind == CHARACTER {
            readable(v.log, || books::linker_shown(v, o, e))?;
        }
        if kind == books::BOOK && readable(v.log, || books::listed(v, o, e))?.is_none() && left.entries.is_empty() {
            return Err(rejected(format!("lorebook {e} can't come back: it was damaged while it was in the bin")));
        }
        for (k, v) in &left.entries {
            o.put(k.clone(), v.clone());
        }
        Ok(())
    })?;
    for tag in hidden_tags(view, e)? {
        let l = steps.run(|v, o| {
            let b = v.get(&key::ids(HIDDEN_MEMBER, tag, e))?.ok_or_else(|| bad("hidden tag"))?;
            drop_hidden_tag(o, e, tag);
            parse_loc(&b)
        })?;
        let now = library::resolve_tag(view, tag)?;
        steps.run(|v, o| match now {
            Some(t) if v.get(&key::ids(key::MEMBER, t, e))?.is_none() => {
                tags::carriers_changed(v, o, t, 1)?;
                carriers::changed(v, o, t, e, 1)?;
                super::kinds::assign(o, e, t, l, false, None);
                Ok(())
            }
            _ => {
                dead(o, l);
                Ok(())
            }
        })?;
    }
    steps.run(|v, o| type_shown(v, o, e, kind, at))?;
    steps.run(|v, o| match unreadable::state_again(v, e, left.place.clone())? {
        Some(st) => library::reposition(v, o, e, None, Some(&st)),
        None => Ok(()),
    })?;
    steps.run(|v, o| {
        searched::shown(v, o, e, kind, &k)?;
        left.over(o, e);
        if !library::tags_of(v, e)?.is_empty() {
            tags::entity_touched(v, o, e, at)?;
        }
        super::kinds::version(v, o, e, at)
    })?;
    steps.finish(out);
    Ok(())
}

struct Binned;

const WITH: usize = 1;
const TIME: usize = 2;
const SESSION: usize = 3;
const USER: usize = 4;

/// `rec` after what lets it read the types and keys of `things`.
fn after_told_again(rec: Record, things: &[Thing], view: &View) -> Result<Vec<Record>, StoreError> {
    let mut out = Vec::new();
    for thing in things {
        if let Thing::Entity(e) = thing {
            out.extend(unreadable::told_again(view, *e)?);
        }
    }
    out.push(rec);
    Ok(out)
}

impl Deriver for Binned {
    fn prepares(&self) -> bool {
        true
    }

    fn expand(&self, rec: Record, view: &View) -> Result<Vec<Record>, StoreError> {
        let thing = Thing::of(&rec.values[0]).expect("checked by Record::new");
        after_told_again(rec, &[thing], view)
    }

    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let thing = Thing::of(&rec.values[0]).expect("checked by Record::new");
        let (s, u) = (chat::opt_id(rec, SESSION), chat::opt_id(rec, USER));
        sessions::check_actor(view, s, u)?;
        if hidden(view, thing)?.is_some() {
            return Err(rejected(format!("{} is in the bin already", thing.named())));
        }
        let item = Thing::of(&rec.values[WITH]).unwrap_or(thing);
        let time = chat::time_at(rec, TIME);
        if item == thing {
            let tk = sessions::time_key(time);
            let plus = |v: Option<u64>| v.map_or(0, |v| v + 1);
            out.put(item.key(BIN_ITEM), varints(&[tk, plus(s), plus(u)]));
            out.put(order_key(tk, item), Vec::new());
        } else if view.get(&item.key(BIN_ITEM))?.is_none() {
            return Err(rejected(format!("{} is no item in the bin", item.named())));
        }
        let bytes = match thing {
            Thing::Entity(e) => hide_entity(view, out, e, at)?,
            Thing::Line(m) => {
                hidden_lines::hide(view, out, m, s, at, time)?;
                0
            }
        };
        add_bytes(out, item, bytes as i64);
        out.put(in_key(item, thing), Vec::new());
        out.put(thing.key(HIDDEN), hidden_bytes(&Hidden { item, at, bytes }));
        Ok(())
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        let thing = Thing::of(&rec.values[0]).expect("checked by Record::new");
        Ok(hidden(view, thing)?.is_some_and(|h| h.at.pos == pos))
    }

    fn repoint(&self, rec: &Record, from: u64, to: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let thing = Thing::of(&rec.values[0]).expect("checked by Record::new");
        if let Some(h) = hidden(view, thing)?
            && h.at.pos == from
        {
            out.put(thing.key(HIDDEN), hidden_bytes(&Hidden { at: to, ..h }));
        }
        Ok(())
    }
}

fn drop_item(view: &View, out: &mut Out, item: Thing) -> Result<(), StoreError> {
    let b = view.get(&item.key(BIN_ITEM))?.ok_or_else(|| bad("bin item"))?;
    let [tk, _, _] = parse_varints::<3>(&b)?;
    out.del(item.key(BIN_ITEM));
    out.del(order_key(tk, item));
    out.del(item.key(BIN_BYTES));
    Ok(())
}

/// `thing` is being really deleted: it leaves the bin if it is there. Returns whether it was.
pub fn gone(view: &View, out: &mut Out, thing: Thing) -> Result<bool, StoreError> {
    let Some(h) = hidden(view, thing)? else {
        return Ok(false);
    };
    dead(out, h.at);
    out.del(thing.key(HIDDEN));
    out.del(in_key(h.item, thing));
    if let Thing::Entity(e) = thing {
        for tag in hidden_tags(view, e)? {
            assign_hidden(view, out, e, tag, None)?;
        }
    }
    let p = h.item.key(BIN_IN);
    if view.scan(&p, &key::prefix_end(&p), 2)?.len() < 2 {
        drop_item(view, out, h.item)?;
    } else {
        add_bytes(out, h.item, -(h.bytes as i64));
    }
    Ok(true)
}

fn require_item(view: &View, rec: &Record) -> Result<Thing, StoreError> {
    let item = Thing::of(&rec.values[0]).expect("checked by Record::new");
    if view.get(&item.key(BIN_ITEM))?.is_none() {
        return Err(rejected(format!("{} is no item in the bin", item.named())));
    }
    Ok(item)
}

struct BinRestored;

impl Deriver for BinRestored {
    fn prepares(&self) -> bool {
        true
    }

    fn expand(&self, rec: Record, view: &View) -> Result<Vec<Record>, StoreError> {
        let things = things_of(view, require_item(view, &rec)?)?;
        after_told_again(rec, &things, view)
    }

    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let item = require_item(view, rec)?;
        dead(out, at);
        let mut steps = Steps::new(view);
        steps.run(|v, o| drop_item(v, o, item))?;
        for thing in things_of(view, item)? {
            steps.run(|v, o| {
                let h = hidden(v, thing)?.ok_or_else(|| bad("bin entry"))?;
                dead(o, h.at);
                o.del(thing.key(HIDDEN));
                o.del(in_key(item, thing));
                Ok(())
            })?;
            steps.run(|v, o| match thing {
                Thing::Entity(e) => show_entity(v, o, e, at),
                Thing::Line(m) => hidden_lines::show(v, o, m),
            })?;
        }
        steps.finish(out);
        Ok(())
    }

    fn is_live(&self, _: &Record, _: u64, _: &View) -> Result<bool, StoreError> {
        Ok(false)
    }

    fn repoint(&self, _: &Record, _: u64, _: Loc, _: &View, _: &mut Out) -> Result<(), StoreError> {
        Ok(())
    }
}

/// Logged as the deletions it amounts to.
struct BinEmptied;

impl Deriver for BinEmptied {
    fn prepares(&self) -> bool {
        true
    }

    fn expand(&self, rec: Record, view: &View) -> Result<Vec<Record>, StoreError> {
        let item = require_item(view, &rec)?;
        let time = rec.values[1].clone();
        let new = |kind: &str, values: Vec<Value>| {
            Record::new(kind_by_name(kind).expect("a deletion kind"), values)
                .map_err(|e| StoreError::Rejected(e.to_string()))
        };
        let line = |m: u64| new("subtreeDelete", vec![Value::Id(m), Value::Absent, Value::Absent, time.clone()]);
        let mut out = Vec::new();
        let mut entities = Vec::new();
        for thing in things_of(view, item)? {
            match thing {
                Thing::Line(m) => out.push(line(m)?),
                Thing::Entity(e) => {
                    let told = unreadable::told_again(view, e)?;
                    let info = match &told {
                        Some(r) => Some((id(r, 1), bytes(r, 2).to_vec())),
                        None => library::entity_info(view, e)?.map(|(kind, k, _)| (kind, k)),
                    };
                    if matches!(info, Some((library::HISTORY, _))) {
                        for m in hidden_lines::openings(view, e)? {
                            out.push(line(m)?);
                        }
                    }
                    entities.extend(told);
                    if matches!(info, Some((books::ENTRY, _))) {
                        for place in places::holder_places(view, e)? {
                            entities.extend(unreadable::told_again(view, place)?);
                        }
                    }
                    entities.extend(library::deletions(view, e, info)?);
                }
            }
        }
        out.extend(entities);
        Ok(out)
    }

    fn derive(&self, _: &Record, _: Loc, _: &View, _: &mut Out) -> Result<(), StoreError> {
        Err(rejected("binEmptied is logged as the deletions it amounts to".into()))
    }

    fn is_live(&self, _: &Record, _: u64, _: &View) -> Result<bool, StoreError> {
        Ok(false)
    }

    fn repoint(&self, _: &Record, _: u64, _: Loc, _: &View, _: &mut Out) -> Result<(), StoreError> {
        Ok(())
    }
}

/// Items newest first. `after`: the `cursor` of the last one seen.
pub fn page(view: &View, after: Option<&[u8]>, limit: usize) -> Result<Js, StoreError> {
    let p = key::of(BIN_ORDER);
    let end = match after {
        Some(a) if a.starts_with(&p) && a.len() > p.len() => a.to_vec(),
        Some(_) => return Err(rejected("a cursor of another list".into())),
        None => key::prefix_end(&p),
    };
    let unsettled: std::collections::BTreeSet<Thing> = hidden_lines::pending(view)?
        .into_iter()
        .filter_map(|t| item_of(view, t).transpose())
        .collect::<Result<_, _>>()?;
    let mut out = Vec::new();
    for (k, _) in view.scan_vals_rev(&p, &end, limit)? {
        let mut at = p.len();
        let tk = get_u64(&k, &mut at).ok_or_else(|| bad("bin order key"))?;
        let item = Thing::get(&k, &mut at)?;
        let b = view.get(&item.key(BIN_ITEM))?.ok_or_else(|| bad("bin item"))?;
        let [_, s, u] = parse_varints::<3>(&b)?;
        let minus = |v: u64| v.checked_sub(1).map_or(Js::Null, Js::Big);
        let ip = item.key(BIN_IN);
        out.push(Js::Obj(vec![
            ("thing", item.js(view)?),
            ("time", Js::Num((tk as i64 - (1 << 53)) as f64)),
            ("session", minus(s)),
            ("user", minus(u)),
            ("count", Js::Num(view.scan(&ip, &key::prefix_end(&ip), usize::MAX)?.len() as f64)),
            ("bytes", Js::Num(counter(view, &item.key(BIN_BYTES))? as f64)),
            ("settled", Js::Bool(!unsettled.contains(&item))),
            ("cursor", Js::Bytes(k)),
        ]));
    }
    Ok(Js::Arr(out))
}

/// The things of an item other than the one it is named by, in id order. Null if there is no such item.
pub fn contents(view: &View, item: Thing, after: Option<Thing>, limit: usize) -> Result<Js, StoreError> {
    if view.get(&item.key(BIN_ITEM))?.is_none() {
        return Ok(Js::Null);
    }
    let p = item.key(BIN_IN);
    let start = match after {
        Some(a) => {
            let mut k = in_key(item, a);
            k.push(0);
            k
        }
        None => p.clone(),
    };
    let mut out = Vec::new();
    for (k, _) in view.scan(&start, &key::prefix_end(&p), limit.saturating_add(1))? {
        let t = Thing::get(&k, &mut p.len())?;
        if t != item && out.len() < limit {
            out.push(t.js(view)?);
        }
    }
    Ok(Js::Arr(out))
}

pub fn deriver(kind: &str) -> Option<&'static dyn Deriver> {
    Some(match kind {
        "binned" => &Binned,
        "binRestored" => &BinRestored,
        "binEmptied" => &BinEmptied,
        _ => return None,
    })
}
