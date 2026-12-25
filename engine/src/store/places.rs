//! Places: an entry (`ENTRY`) being in a lorebook. A place is an entity of its own (`PLACE`, keyed `<book>:<uid>`) whose
//! `PLACE_FIELD` value says which entry it shows and where it stands in the list.
//!
//! A place *counts* while it exists and its entry isn't in the recycle bin. Exactly then it has a `PLACES` row and is in
//! its lorebook's indexes. A place that was taken out, or whose entry is in the bin, has a `history::DELETED` row instead.
use std::collections::BTreeMap;

use super::StoreError;
use super::background::Picking;
use super::bin::is_hidden;
use super::books::{self, BOOK, ENTRY, EntryKey, PLACE, parse_entry_key};
use super::chat_query::Js;
use super::damage::readable;
use super::derive::{Loc, Out, Steps, View};
use super::kinds::{dead, key, loc_bytes, parse_loc, version};
use super::library::entity_info;
use super::relations::Json;
use super::world_order_tree as tree;
use super::{commit_checks, history, relations};
use crate::keyspace::val::{Val, get_u64, put_u64};
use crate::log::format::{FieldRef, get_uvarint, put_uvarint};

/// `(place)` → book, entry, position, display index, key.
pub const PLACES: u64 = 990;
/// `(book, position, place)` → entry, display index, key.
pub const BOOK_ORDER: u64 = 991;
/// `(entry, HOLDER_PLACE, place)` → state, book.
pub const HOLDERS: u64 = 992;
/// `(book)` → the `entityDelete` of a book whose places are still being erased.
pub const BOOKS_ERASING: u64 = 993;

/// Kinds of holder. Characters, presets and points in a history would be further ones.
const HOLDER_PLACE: u64 = 0;

const COUNTS: u64 = 0;
const HIDDEN: u64 = 1;
const TAKEN_OUT: u64 = 2;

pub const PLACE_FIELD: &[u8] = b"\x01place";

const ERASED_AT_ONCE: usize = 64;

pub fn place_field() -> FieldRef {
    FieldRef::Key(PLACE_FIELD.to_vec())
}

pub fn is_place_field(f: &FieldRef) -> bool {
    matches!(f, FieldRef::Key(k) if k == PLACE_FIELD)
}

#[derive(Debug, Clone, PartialEq)]
pub struct Place {
    pub id: u64,
    pub book: u64,
    pub entry: u64,
    pub position: u64,
    pub index: Option<f64>,
    pub key: EntryKey,
}

fn corrupt(what: &str) -> StoreError {
    StoreError::Entry(format!("places: bad {what}"))
}

fn rejected(why: String) -> StoreError {
    StoreError::Rejected(why)
}

pub(super) fn put_shown(out: &mut Vec<u8>, p: &Place) {
    put_uvarint(out, p.entry);
    match p.index {
        Some(x) => {
            out.push(1);
            out.extend_from_slice(&x.to_le_bytes());
        }
        None => out.push(0),
    }
    out.extend_from_slice(&p.key.text());
}

pub(super) fn shown_of(b: &[u8], at: &mut usize) -> Option<(u64, Option<f64>, EntryKey)> {
    let entry = get_uvarint(b, at).ok()?;
    let indexed = *b.get(*at)?;
    *at += 1;
    let index = match indexed {
        0 => None,
        1 => {
            let x = f64::from_le_bytes(b.get(*at..*at + 8)?.try_into().ok()?);
            *at += 8;
            Some(x)
        }
        _ => return None,
    };
    Some((entry, index, EntryKey::parse(&b[*at..])))
}

fn order_key(p: &Place) -> Vec<u8> {
    edge_key(p.book, (p.position, p.id))
}

fn holder_key(entry: u64, place: u64) -> Vec<u8> {
    let mut k = key::ids(HOLDERS, entry, HOLDER_PLACE);
    put_u64(&mut k, place);
    k
}

fn put_holder(out: &mut Out, p: &Place, state: u64) {
    out.put(holder_key(p.entry, p.id), super::kinds::varints(&[state, p.book]));
}

fn put_rows(out: &mut Out, p: &Place) {
    let mut row = Vec::new();
    put_uvarint(&mut row, p.book);
    put_uvarint(&mut row, p.position);
    put_shown(&mut row, p);
    out.put(key::id(PLACES, p.id), row);
    let mut listed = Vec::new();
    put_shown(&mut listed, p);
    out.put(order_key(p), listed);
}

fn del_rows(out: &mut Out, p: &Place) {
    out.del(key::id(PLACES, p.id));
    out.del(order_key(p));
}

fn parse_place(id: u64, b: &[u8]) -> Result<Place, StoreError> {
    let bad = || corrupt("place row");
    let mut at = 0;
    let book = get_uvarint(b, &mut at).map_err(|_| bad())?;
    let position = get_uvarint(b, &mut at).map_err(|_| bad())?;
    let (entry, index, key) = shown_of(b, &mut at).ok_or_else(bad)?;
    Ok(Place { id, book, entry, position, index, key })
}

/// The place, if it counts.
pub fn place(view: &View, id: u64) -> Result<Option<Place>, StoreError> {
    view.get(&key::id(PLACES, id))?.map(|b| parse_place(id, &b)).transpose()
}

/// A place that an index names, so it must count.
pub fn counting(view: &View, id: u64) -> Result<Place, StoreError> {
    place(view, id)?.ok_or_else(|| StoreError::Entry(format!("place {id} is indexed but doesn't count")))
}

pub fn place_in(view: &View, book: u64, id: u64) -> Result<Option<Place>, StoreError> {
    Ok(place(view, id)?.filter(|p| p.book == book))
}

struct Holder {
    place: u64,
    state: u64,
    book: u64,
}

fn holders(view: &View, entry: u64) -> Result<Vec<Holder>, StoreError> {
    let prefix = key::ids(HOLDERS, entry, HOLDER_PLACE);
    let mut out = Vec::new();
    for (k, v) in view.scan(&prefix, &key::prefix_end(&prefix), usize::MAX)? {
        let place = get_u64(&k, &mut prefix.len()).ok_or_else(|| corrupt("holder key"))?;
        let [state, book] = super::kinds::parse_varints::<2>(&v)?;
        out.push(Holder { place, state, book });
    }
    Ok(out)
}

/// Every place showing `entry` that counts.
pub fn places_of(view: &View, entry: u64) -> Result<Vec<Place>, StoreError> {
    let ids: Vec<u64> = holders(view, entry)?
        .iter()
        .filter(|h| h.state == COUNTS)
        .map(|h| h.place)
        .collect();
    let keys: Vec<Vec<u8>> = ids.iter().map(|id| key::id(PLACES, *id)).collect();
    let mut out = Vec::with_capacity(ids.len());
    for (id, b) in ids.into_iter().zip(view.get_many(&keys)?) {
        out.push(parse_place(id, &b.ok_or_else(|| corrupt("holder without its place"))?)?);
    }
    Ok(out)
}

pub fn holder_places(view: &View, entry: u64) -> Result<Vec<u64>, StoreError> {
    Ok(holders(view, entry)?.into_iter().map(|h| h.place).collect())
}

/// Whether `book`, which a place names, exists. If its type can't be read, that a place names it is enough.
fn is_book(view: &View, book: u64) -> Result<bool, StoreError> {
    let info = readable(view.log, || entity_info(view, book))?;
    Ok(info.is_none_or(|info| matches!(info, Some((BOOK, _, _)))))
}

/// Exists and isn't in the recycle bin.
pub fn is_open_book(view: &View, book: u64) -> Result<bool, StoreError> {
    Ok(is_book(view, book)? && !is_hidden(view, book)?)
}

/// Whether a lorebook that isn't in the bin holds `entry`.
pub fn is_held(view: &View, entry: u64) -> Result<bool, StoreError> {
    for h in holders(view, entry)? {
        if h.state == COUNTS && is_open_book(view, h.book)? {
            return Ok(true);
        }
    }
    Ok(false)
}

struct Shown {
    entry: u64,
    position: u64,
    index: Option<f64>,
}

/// JS holds positions as doubles.
const MAX_POSITION: u64 = (1 << 53) - 1;

fn parse_shown(json: &[u8]) -> Option<Shown> {
    fn number<T: std::str::FromStr>(n: &[u8]) -> Option<T> {
        std::str::from_utf8(n).ok()?.parse().ok()
    }
    let (mut entry, mut position, mut index) = (None, None, None);
    for (name, value) in relations::json_object(json)? {
        match (name.as_slice(), value) {
            (b"entry", Json::Str(digits)) => entry = Some(relations::entity_id_of(&digits)?),
            (b"position", Json::Num(n)) => position = Some(number::<u64>(&n)?),
            (b"displayIndex", Json::Num(n)) => index = Some(number::<f64>(&n)?),
            _ => return None,
        }
    }
    let position = position.filter(|p| *p <= MAX_POSITION)?;
    index.is_none_or(f64::is_finite).then_some(Shown { entry: entry?, position, index })
}

/// Which entry a place shows with the place value `json`.
pub fn shown_entry(json: &[u8]) -> Option<u64> {
    parse_shown(json).map(|s| s.entry)
}

fn place_with(id: u64, k: &[u8], json: &[u8]) -> Result<Place, StoreError> {
    let (book, key) = parse_entry_key(k)?;
    let Shown { entry, position, index } = parse_shown(json)
        .ok_or_else(|| rejected(format!("place {id}: its value must be {{entry, position, displayIndex?}}")))?;
    Ok(Place { id, book, entry, position, index, key })
}

/// The place as its values have it, whether or not it counts.
fn stored_place(view: &View, id: u64, k: &[u8]) -> Result<Place, StoreError> {
    let json = history::json_value(view, id, &place_field())?
        .ok_or_else(|| rejected(format!("place {id} has no place value")))?;
    place_with(id, k, &json)
}

fn reject_unusable_entry(view: &View, p: &Place) -> Result<(), StoreError> {
    if !matches!(entity_info(view, p.entry)?, Some((ENTRY, _, _))) {
        return Err(rejected(format!("place {}: no entry {}", p.id, p.entry)));
    }
    if is_hidden(view, p.entry)? {
        return Err(rejected(format!("place {}: entry {} is in the recycle bin", p.id, p.entry)));
    }
    if holders(view, p.entry)?.iter().any(|h| h.state == COUNTS && h.book == p.book && h.place != p.id) {
        return Err(rejected(format!("entry {} is already in lorebook {}", p.entry, p.book)));
    }
    Ok(())
}

/// A place entity was created or restored. Its values are in `view`, their stats in `out`.
pub fn created(view: &View, out: &mut Out, id: u64, k: &[u8]) -> Result<(), StoreError> {
    let layer = layer_of(out);
    let view = &view.with_layer(&layer);
    let p = stored_place(view, id, k)?;
    if !is_open_book(view, p.book)? {
        return Err(rejected(format!("no lorebook {}", p.book)));
    }
    reject_unusable_entry(view, &p)?;
    if let EntryKey::Int(n) = p.key {
        books::take_free(view, out, p.book, n)?;
    }
    came(view, out, &p)
}

fn came(view: &View, out: &mut Out, p: &Place) -> Result<(), StoreError> {
    put_rows(out, p);
    put_holder(out, p, COUNTS);
    super::searched::place_came(view, out, p)?;
    super::book_stats::place_came(view, out, p)
}

fn left(view: &View, out: &mut Out, p: &Place, erased: bool) -> Result<(), StoreError> {
    super::searched::place_left(view, out, p)?;
    super::book_stats::place_left(view, out, p, erased)?;
    del_rows(out, p);
    Ok(())
}

/// The place's own value was written, `new` not yet in `view`.
pub fn value_written(view: &View, out: &mut Out, was: &Place, new: Option<&[u8]>) -> Result<(), StoreError> {
    let Some(json) = new else {
        return Err(rejected(format!("place {}: its place value can't be deleted", was.id)));
    };
    let now = place_with(was.id, &books::entry_key(was.book, &was.key), json)?;
    if now == *was {
        return Ok(());
    }
    out.del(order_key(was));
    put_rows(out, &now);
    if now.index != was.index {
        relations::display_index_changed(view, out, was, &now)?;
    }
    if now.entry != was.entry {
        reject_unusable_entry(view, &now)?;
        out.del(holder_key(was.entry, was.id));
        put_holder(out, &now, COUNTS);
        commit_checks::require_held(out, was.entry);
        super::searched::place_indexed(view, out, was, false)?;
        let layer = layer_of(out);
        super::searched::place_indexed(&view.with_layer(&layer), out, &now, true)?;
        super::book_stats::entry_replaced(view, out, was, &now)?;
    }
    Ok(())
}

/// The record's derive output so far, as a layer to read.
pub(super) fn layer_of(out: &Out) -> BTreeMap<Vec<u8>, Val> {
    let mut layer = BTreeMap::new();
    for (k, v) in &out.entries {
        super::derive::apply(&mut layer, k.clone(), v.clone());
    }
    layer
}

/// The place entity is being deleted: taken out of its lorebook, or `erased` for good.
pub fn place_deleted(view: &View, out: &mut Out, id: u64, k: &[u8], erased: bool) -> Result<(), StoreError> {
    let p = match place(view, id)? {
        Some(p) => {
            left(view, out, &p, erased)?;
            p
        }
        None => {
            let gone = history::gone_place(view, parse_entry_key(k)?.0, id)?;
            let p = gone.ok_or_else(|| corrupt("place that neither counts nor is gone"))?;
            if !erased {
                return Err(rejected(format!("place {id}: its entry {} is in the recycle bin", p.entry)));
            }
            history::forget_gone(view, out, p.book, id)?;
            relations::deleted_entry_erased(view, out, p.book, id)?;
            p
        }
    };
    if let EntryKey::Int(n) = p.key {
        books::give_free(view, out, p.book, n)?;
    }
    if erased {
        super::unreadable::erased(out, id);
        out.del(holder_key(p.entry, id));
    } else {
        put_holder(out, &p, TAKEN_OUT);
        history::put_gone(out, &p, false);
    }
    commit_checks::require_held(out, p.entry);
    Ok(())
}

/// A place that was taken out is being erased.
pub fn taken_out_erased(view: &View, out: &mut Out, id: u64, book: u64) -> Result<(), StoreError> {
    super::unreadable::erased(out, id);
    if let Some(p) = history::gone_place(view, book, id)? {
        out.del(holder_key(p.entry, id));
        commit_checks::require_held(out, p.entry);
    }
    history::forget_gone(view, out, book, id)?;
    relations::deleted_entry_erased(view, out, book, id)
}

pub fn touch_place(view: &View, out: &mut Out, p: &Place, at: Loc) -> Result<(), StoreError> {
    version(view, out, p.id, at)?;
    if is_book(view, p.book)? {
        version(view, out, p.book, at)?;
    }
    Ok(())
}

/// An entry went into the recycle bin.
pub fn entry_hidden(view: &View, out: &mut Out, entry: u64, at: Loc) -> Result<(), StoreError> {
    let mut steps = Steps::new(view);
    for p in places_of(view, entry)? {
        steps.run(|view, out| {
            history::put_gone(out, &p, true);
            left(view, out, &p, false)?;
            put_holder(out, &p, HIDDEN);
            touch_place(view, out, &p, at)
        })?;
    }
    steps.finish(out);
    Ok(())
}

/// An entry came back from the recycle bin.
pub fn entry_shown(view: &View, out: &mut Out, entry: u64, at: Loc) -> Result<(), StoreError> {
    commit_checks::require_held(out, entry);
    let mut steps = Steps::new(view);
    for h in holders(view, entry)?.into_iter().filter(|h| h.state == HIDDEN) {
        if !is_book(view, h.book)? {
            continue;
        }
        let p = history::gone_place(view, h.book, h.place)?.ok_or_else(|| corrupt("holder without its place"))?;
        steps.run(|view, out| history::forget_gone(view, out, p.book, p.id))?;
        steps.run(|view, out| {
            came(view, out, &p)?;
            touch_place(view, out, &p, at)
        })?;
    }
    steps.finish(out);
    Ok(())
}

/// A lorebook was deleted for good; `erase_step` erases its places. Whether there are any.
pub fn book_erased(view: &View, out: &mut Out, book: u64, at: Loc) -> Result<bool, StoreError> {
    if next_of_book(view, book, 1)?.is_empty() {
        return Ok(false);
    }
    out.put(key::id(BOOKS_ERASING, book), loc_bytes(at));
    Ok(true)
}

#[cfg(test)]
pub fn any_erasing(view: &View) -> Result<bool, StoreError> {
    let marks = key::of(BOOKS_ERASING);
    Ok(!view.scan(&marks, &key::prefix_end(&marks), 1)?.is_empty())
}

pub fn is_erasing_at(view: &View, book: u64, pos: u64) -> Result<bool, StoreError> {
    Ok(match view.get(&key::id(BOOKS_ERASING, book))? {
        Some(b) => parse_loc(&b)?.pos == pos,
        None => false,
    })
}

pub fn repoint_erasing(view: &View, out: &mut Out, book: u64, from: u64, to: Loc) -> Result<(), StoreError> {
    if is_erasing_at(view, book, from)? {
        out.put(key::id(BOOKS_ERASING, book), loc_bytes(to));
    }
    Ok(())
}

/// Up to `limit` places of `book`: those that count, else those taken out or hidden.
fn next_of_book(view: &View, book: u64, limit: usize) -> Result<Vec<u64>, StoreError> {
    let (listed, _) = listed_after(view, book, None, limit)?;
    if listed.is_empty() {
        return history::gone_places(view, book, limit);
    }
    Ok(listed.into_iter().map(|p| p.id).collect())
}

/// Erases some places of a lorebook deleted for good, and the entries that nothing holds without them. Whether there
/// was anything to do. Run only when no purge is pending but ones that failed: the `entityDelete` must stay in the log
/// until the histories erased for it are gone, and the last step lets go of it.
pub fn erase_step(view: &View, out: &mut Out, picking: &mut Picking) -> Result<bool, StoreError> {
    let waits = |_: &[u8], v: &[u8]| {
        parse_loc(v).is_ok_and(|at| history::failed_purge_of(view, picking, at.pos).unwrap_or(true))
    };
    let Some((k, v)) = picking.first(view, BOOKS_ERASING, waits)? else {
        return Ok(false);
    };
    picking.pick(&k, None, "erasing a lorebook".into());
    let book = get_u64(&k, &mut key::of(BOOKS_ERASING).len()).ok_or_else(|| corrupt("erasing key"))?;
    picking.pick(&k, None, format!("erasing lorebook {book}"));
    let at = parse_loc(&v)?;
    // The record is accounted dead once, at the end.
    let none = Loc { pos: at.pos, len: 0 };
    let found = next_of_book(view, book, ERASED_AT_ONCE)?;
    // An earlier erasing of the same history failed, and one record can't stand for both.
    let check = |e: u64| match picking.is_held(&key::id(history::PURGE, e)) {
        true => Err(StoreError::Entry(format!("erasing the history of {e}, which is part of it, failed"))),
        false => Ok(()),
    };
    let mut steps = Steps::new(view);
    for &id in &found {
        check(id)?;
        let found = place(view, id)?.map_or_else(|| history::gone_place(view, book, id), |p| Ok(Some(p)))?;
        let p = found.ok_or_else(|| corrupt("place that neither counts nor is gone"))?;
        steps.run(|view, out| history::erase_known(view, out, id, (PLACE, &books::entry_key(book, &p.key)), none))?;
        let entry = p.entry;
        steps.run(|view, out| {
            if holders(view, entry)?.is_empty() && !is_hidden(view, entry)? {
                check(entry)?;
                history::erase_known(view, out, entry, (ENTRY, entry.to_string().as_bytes()), none)?;
            }
            Ok(())
        })?;
    }
    steps.finish(out);
    if found.is_empty() {
        out.del(k);
        dead(out, at);
        super::book_stats::book_gone(out, book);
        books::drop_free(view, out, book)?;
    }
    Ok(true)
}

impl Place {
    pub fn js(&self) -> Vec<(&'static str, Js)> {
        vec![
            ("entry", Js::Big(self.entry)),
            ("key", Js::Text(self.key.text())),
            ("position", Js::Num(self.position as f64)),
            ("displayIndex", self.index.map_or(Js::Null, Js::Num)),
        ]
    }
}

pub fn places_js(view: &View, ids: &[u64]) -> Result<Js, StoreError> {
    let keys: Vec<Vec<u8>> = ids.iter().map(|id| key::id(PLACES, *id)).collect();
    let mut out = Vec::with_capacity(ids.len());
    for (id, b) in ids.iter().zip(view.get_many(&keys)?) {
        out.push(match b {
            Some(b) => {
                let p = parse_place(*id, &b)?;
                let mut o = vec![("place", Js::Big(p.id)), ("book", Js::Big(p.book))];
                o.extend(p.js());
                Js::Obj(o)
            }
            None => Js::Null,
        });
    }
    Ok(Js::Arr(out))
}

/// The lorebooks `entry` is in, those in the recycle bin left out. `but`: a place to leave out.
pub fn books_holding(view: &View, entry: u64, but: Option<u64>) -> Result<Vec<Js>, StoreError> {
    let mut out = Vec::new();
    for h in holders(view, entry)? {
        if h.state != COUNTS || Some(h.place) == but {
            continue;
        }
        if let Some(name) = books::name_of(view, h.book)? {
            out.push(Js::Obj(vec![
                ("place", Js::Big(h.place)),
                ("book", Js::Big(h.book)),
                ("name", Js::Text(name)),
            ]));
        }
    }
    Ok(out)
}

pub fn entry_places(view: &View, entries: &[u64]) -> Result<Js, StoreError> {
    let found = entries.iter().map(|e| books_holding(view, *e, None).map(Js::Arr));
    Ok(Js::Arr(found.collect::<Result<_, _>>()?))
}

/// A page's edge: `(position, place)`.
pub type Edge = (u64, u64);

fn edge_key(book: u64, (position, id): Edge) -> Vec<u8> {
    let mut k = key::ids(BOOK_ORDER, book, position);
    put_u64(&mut k, id);
    k
}

fn listed(book: u64, k: &[u8], v: &[u8]) -> Result<Place, StoreError> {
    let bad = || corrupt("order row");
    let mut at = key::id(BOOK_ORDER, book).len();
    let position = get_u64(k, &mut at).ok_or_else(bad)?;
    let id = get_u64(k, &mut at).ok_or_else(bad)?;
    let (entry, index, key) = shown_of(v, &mut 0).ok_or_else(bad)?;
    Ok(Place { id, book, entry, position, index, key })
}

/// Places of `book` in list order after `after`, and whether there are more.
pub fn listed_after(
    view: &View,
    book: u64,
    after: Option<Edge>,
    limit: usize,
) -> Result<(Vec<Place>, bool), StoreError> {
    let prefix = key::id(BOOK_ORDER, book);
    let start = match after {
        Some(edge) => {
            let mut k = edge_key(book, edge);
            k.push(0);
            k
        }
        None => prefix.clone(),
    };
    let found = view.scan(&start, &key::prefix_end(&prefix), limit.saturating_add(1))?;
    let more = found.len() > limit;
    let places = found
        .iter()
        .take(limit)
        .map(|(k, v)| listed(book, k, v))
        .collect::<Result<_, _>>()?;
    Ok((places, more))
}

/// Every place of `book` in list order.
pub fn all_places(view: &View, book: u64) -> Result<Vec<Place>, StoreError> {
    Ok(listed_after(view, book, None, usize::MAX)?.0)
}

/// Places of `book` before `before`, nearest first, and whether there are more.
fn listed_before(view: &View, book: u64, before: Edge, limit: usize) -> Result<(Vec<Place>, bool), StoreError> {
    let start = key::id(BOOK_ORDER, book);
    let found = view.scan_vals_rev(&start, &edge_key(book, before), limit.saturating_add(1))?;
    let more = found.len() > limit;
    let places = found
        .into_iter()
        .take(limit)
        .map(|(k, v)| {
            let v = v.into_bytes(&k);
            listed(book, &k, &v)
        })
        .collect::<Result<_, _>>()?;
    Ok((places, more))
}

pub fn entries_page(
    view: &View,
    book: u64,
    after: Option<Edge>,
    before: Option<Edge>,
    limit: usize,
) -> Result<Js, StoreError> {
    let (places, more) = match (after, before) {
        (Some(_), Some(_)) => return Err(rejected("entries: `after` and `before` are exclusive".into())),
        (after, None) => listed_after(view, book, after, limit)?,
        (None, Some(before)) => listed_before(view, book, before, limit)?,
    };
    let rows = places
        .iter()
        .map(|p| {
            let mut o = vec![("id", Js::Big(p.id))];
            o.extend(p.js());
            Js::Obj(o)
        })
        .collect();
    Ok(Js::Obj(vec![("entries", Js::Arr(rows)), ("more", Js::Bool(more))]))
}

pub fn last_position(view: &View, book: u64) -> Result<Option<u64>, StoreError> {
    let prefix = key::id(BOOK_ORDER, book);
    let last = view.scan_vals_rev(&prefix, &key::prefix_end(&prefix), 1)?.pop();
    last.map(|(k, _)| get_u64(&k, &mut prefix.len()).ok_or_else(|| corrupt("order key"))).transpose()
}

/// The greatest display index in `book`, uids standing in for missing ones: the end of its order.
pub fn max_index(view: &View, book: u64) -> Result<Option<f64>, StoreError> {
    let order = relations::order_tree_space(book);
    let numbered = tree::top_level_rank(view, &order, &tree::order_key(u64::MAX, 0), None)?;
    let Some(before) = numbered.checked_sub(1) else {
        return Ok(None);
    };
    let last = tree::top_level_from_rank(view, &order, None, before, 1)?;
    Ok(last.first().and_then(super::entry_page::number_of_order_value))
}

/// Bumps the version of what holds the changed entity.
pub fn touched(view: &View, out: &mut Out, kind: u64, e: u64, k: &[u8], at: Loc) -> Result<(), StoreError> {
    let holding = match kind {
        PLACE => vec![parse_entry_key(k)?.0],
        ENTRY => holders(view, e)?.iter().filter(|h| h.state == COUNTS).map(|h| h.book).collect(),
        _ => return Ok(()),
    };
    for book in holding {
        if is_book(view, book)? {
            version(view, out, book, at)?;
        }
    }
    Ok(())
}

pub fn entry_created(out: &mut Out, id: u64, k: &[u8]) -> Result<(), StoreError> {
    if k != id.to_string().as_bytes() {
        return Err(rejected(format!("entry {id}: its key must be its id")));
    }
    commit_checks::require_held(out, id);
    Ok(())
}
