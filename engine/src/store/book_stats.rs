//! Bytes and hashes of what lorebooks and entries hold, and the hooks that keep a lorebook's indexes to its values.
//!
//! `STAT_ENTRY` is of the values of one entity: an entry, or a place (its relations). `STAT_BOOK` is of the lorebook's own
//! values and, for each of its places that count, the place's and its entry's.
use std::collections::BTreeMap;

use super::StoreError;
use super::books::{BOOK, ENTRY, PLACE};
use super::damage::readable;
use super::derive::{Out, View};
use super::entry_label::CONTENT;
use super::kinds::key;
use super::library::{counter, entity_info};
use super::places::{self, Place};
use super::{commit_checks, name_suggestion, references, relations, sorts, world_bulk};
use crate::keyspace::val::Val;
use crate::log::format::{FieldRef, get_uvarint, put_uvarint};

/// `(entity, field, is it JSON)` → the value's bytes and hash, then what `along` keeps of it.
pub const STAT_FIELD: u64 = 219;
pub const STAT_ENTRY: u64 = 220;
pub const STAT_BOOK: u64 = 221;

const BYTES: u64 = 0;
const HASH: u64 = 1;
const ENTRIES: u64 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Stat {
    pub bytes: i64,
    pub hash: i64,
}

impl Stat {
    fn plus(self, other: Stat) -> Stat {
        Stat {
            bytes: self.bytes + other.bytes,
            hash: self.hash.wrapping_add(other.hash),
        }
    }

    fn minus(self, other: Stat) -> Stat {
        Stat {
            bytes: self.bytes - other.bytes,
            hash: self.hash.wrapping_sub(other.hash),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct BookStat {
    pub bytes: i64,
    pub hash: i64,
    pub entries: i64,
}

pub fn field_hash(f: &FieldRef, json: bool, v: &[u8]) -> i64 {
    let mut b = Vec::with_capacity(v.len() + 16);
    match f {
        FieldRef::Code(c) => {
            b.push(1);
            b.extend_from_slice(&c.to_le_bytes());
        }
        FieldRef::Key(k) => {
            b.push(2);
            put_uvarint(&mut b, k.len() as u64);
            b.extend_from_slice(k);
        }
    }
    b.push(if json { 4 } else { 3 });
    b.extend_from_slice(v);
    let hi = crc32c::crc32c_append(0x9e37_79b9, &b);
    let lo = crc32c::crc32c_append(0x85eb_ca6b, &b);
    (u64::from(hi) << 32 | u64::from(lo)) as i64
}

fn slot_key(e: u64, f: &FieldRef, json: bool) -> Vec<u8> {
    let mut k = key::field(STAT_FIELD, e, f);
    k.push(u8::from(json));
    k
}

fn field_stat(view: &View, e: u64, f: &FieldRef, json: bool) -> Result<Stat, StoreError> {
    let Some(b) = view.get(&slot_key(e, f, json))? else {
        return Ok(Stat::default());
    };
    parse_field_stat(&b).map(|(stat, _)| stat)
}

fn parse_field_stat(b: &[u8]) -> Result<(Stat, &[u8]), StoreError> {
    let mut at = 0;
    let bad = || StoreError::Entry("a field stat doesn't decode".into());
    let bytes = get_uvarint(b, &mut at).map_err(|_| bad())?;
    let hash = get_uvarint(b, &mut at).map_err(|_| bad())?;
    let stat = Stat {
        bytes: bytes as i64,
        hash: hash as i64,
    };
    Ok((stat, &b[at..]))
}

const LONGEST_ALONG: usize = 1024;

/// What the row of an entry's value has of the value, so that matching reads neither the log nor the entry's text: a value
/// of up to `LONGEST_ALONG` bytes, and of the text the lines at its start that begin with `@@`, which are conditions.
fn along<'a>(f: &FieldRef, v: &'a [u8]) -> &'a [u8] {
    if *f != FieldRef::Code(CONTENT) {
        return if v.len() <= LONGEST_ALONG { v } else { &[] };
    }
    let lines = v.split_inclusive(|b| *b == b'\n').take_while(|line| line.starts_with(b"@@"));
    &v[..lines.map(<[u8]>::len).sum()]
}

/// Reads an entity's value of a field, its JSON or else its text.
pub type ReadValue = fn(&View, u64, &FieldRef, bool) -> Result<Option<Vec<u8>>, StoreError>;

pub fn value(view: &View, e: u64, f: &FieldRef, json: bool) -> Result<Option<Vec<u8>>, StoreError> {
    if json { super::history::json_value(view, e, f) } else { super::kinds::text_value(view, e, f) }
}

/// `value` of an entry. If the log can't give it, it is what `along` kept, and none if that wasn't all of it.
pub fn known_value(view: &View, entry: u64, f: &FieldRef, json: bool) -> Result<Option<Vec<u8>>, StoreError> {
    if let Some(v) = readable(view.log, || value(view, entry, f, json))? {
        return Ok(v);
    }
    let Some(b) = view.get(&slot_key(entry, f, json))? else {
        return Ok(None);
    };
    let (stat, kept) = parse_field_stat(&b)?;
    Ok((kept.len() as i64 == stat.bytes).then(|| kept.to_vec()))
}

pub struct ToMatch {
    /// The values but the text: field, whether it is JSON, bytes unless they are only in the log.
    pub values: Vec<(FieldRef, bool, Option<Vec<u8>>)>,
    /// The lines at the start of the text that begin with `@@`; empty if there are none.
    pub decorators: Vec<u8>,
}

pub fn values_to_match(view: &View, entry: u64) -> Result<ToMatch, StoreError> {
    let p = key::id(STAT_FIELD, entry);
    let mut out = ToMatch { values: Vec::new(), decorators: Vec::new() };
    for (k, b) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let f = super::library::field_after(&k, STAT_FIELD)?;
        let (stat, value) = parse_field_stat(&b)?;
        let json = k.last() == Some(&1);
        if f == FieldRef::Code(CONTENT) {
            if !json {
                out.decorators = value.to_vec();
            }
            continue;
        }
        let value = (stat.bytes as usize <= LONGEST_ALONG).then(|| value.to_vec());
        out.values.push((f, json, value));
    }
    Ok(out)
}

fn add(out: &mut Out, structure: u64, id: u64, d: Stat) {
    if d.bytes != 0 {
        out.add(key::ids(structure, id, BYTES), d.bytes);
    }
    if d.hash != 0 {
        out.add(key::ids(structure, id, HASH), d.hash);
    }
}

pub fn tracked(view: &View, e: u64) -> Result<bool, StoreError> {
    Ok(matches!(entity_info(view, e)?, Some((BOOK | ENTRY | PLACE, _, _))))
}

/// `new` isn't in `view` yet.
pub fn value_changed(
    view: &View,
    out: &mut Out,
    e: u64,
    f: &FieldRef,
    json: bool,
    new: Option<&[u8]>,
) -> Result<(), StoreError> {
    match entity_info(view, e)? {
        Some((ENTRY, _, _)) => {
            let places = places::places_of(view, e)?;
            if !json {
                references::key_written(view, out, &places, e, f, new)?;
            }
            name_suggestion::entry_value_written(view, out, &places, e, f, json, new)?;
            for p in &places {
                sorts::entry_value_written(view, out, p, f, json, new)?;
            }
            let d = stat_written(view, out, (e, ENTRY), f, json, new)?;
            add(out, STAT_ENTRY, e, d);
            for p in &places {
                add(out, STAT_BOOK, p.book, d);
            }
            Ok(())
        }
        Some((PLACE, _, _)) => place_value_changed(view, out, e, f, json, new),
        Some((BOOK, _, _)) => book_value_changed(view, out, e, f, json, new),
        _ => Ok(()),
    }
}

fn place_value_changed(
    view: &View,
    out: &mut Out,
    id: u64,
    f: &FieldRef,
    json: bool,
    new: Option<&[u8]>,
) -> Result<(), StoreError> {
    let Some(p) = places::place(view, id)? else {
        return Err(StoreError::Rejected(format!("place {id}: its entry is in the recycle bin")));
    };
    if places::is_place_field(f) {
        // A text in its stead is refused by the same reading as no value.
        return places::value_written(view, out, &p, new.filter(|_| json));
    }
    if json && relations::is_relations_field(f) {
        relations::relations_written(view, out, &p, &new.map(relations::parse_relations_field).unwrap_or_default())?;
    }
    let d = stat_written(view, out, (id, PLACE), f, json, new)?;
    add(out, STAT_ENTRY, id, d);
    add(out, STAT_BOOK, p.book, d);
    Ok(())
}

fn book_value_changed(
    view: &View,
    out: &mut Out,
    book: u64,
    f: &FieldRef,
    json: bool,
    new: Option<&[u8]>,
) -> Result<(), StoreError> {
    if name_suggestion::is_suggestion_field(f) {
        name_suggestion::suggestion_field_written(out, book, json, new);
    } else if let Some(job) = world_bulk::job_of_field(f) {
        world_bulk::job_field_written(out, book, job, json, new);
    } else if let Some(kind) = relations::kind_of_relation_kind_field(f) {
        out.put(commit_checks::relation_kind_check_key(book, kind), Vec::new());
        let mut writes = super::world_order_tree::LayeredWrites::new(view);
        relations::refresh_kind_merge_state(&mut writes, book, kind, Some(new.is_some() && !json), None)?;
        writes.finish(out);
    } else if let Some(kind) = relations::kind_of_relation_kind_merge_field(f) {
        let into = new.and_then(relations::merge_target_of_text).filter(|_| !json);
        for checked in [Some(kind), into].into_iter().flatten() {
            out.put(commit_checks::relation_kind_check_key(book, checked), Vec::new());
        }
        let mut writes = super::world_order_tree::LayeredWrites::new(view);
        relations::refresh_kind_merge_state(&mut writes, book, kind, None, Some(into))?;
        writes.finish(out);
    }
    let d = stat_written(view, out, (book, BOOK), f, json, new)?;
    add(out, STAT_BOOK, book, d);
    Ok(())
}

/// Writes the value's own stat and returns what it changes in the sums.
fn stat_written(
    view: &View,
    out: &mut Out,
    (e, kind): (u64, u64),
    f: &FieldRef,
    json: bool,
    new: Option<&[u8]>,
) -> Result<Stat, StoreError> {
    let old = field_stat(view, e, f, json)?;
    let now = match new {
        Some(v) => Stat {
            bytes: v.len() as i64,
            hash: field_hash(f, json, v),
        },
        None => Stat::default(),
    };
    if old != now {
        let k = slot_key(e, f, json);
        if let Some(v) = new {
            let mut b = Vec::new();
            put_uvarint(&mut b, now.bytes as u64);
            put_uvarint(&mut b, now.hash as u64);
            if kind == ENTRY {
                b.extend_from_slice(along(f, v));
            }
            out.put(k, b);
        } else {
            out.del(k);
        }
    }
    Ok(now.minus(old))
}

/// Calls `each` with every value of `e`: its field, whether it is JSON, its bytes.
fn each_value(
    view: &View,
    e: u64,
    mut each: impl FnMut(&FieldRef, bool, &[u8]) -> Result<(), StoreError>,
) -> Result<(), StoreError> {
    let p = key::id(key::HEAD, e);
    for (hk, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let f = super::library::field_after(&hk, key::HEAD)?;
        if let Some(t) = super::kinds::text_value(view, e, &f)? {
            each(&f, false, &t)?;
        }
        if let Some(j) = super::history::json_value(view, e, &f)? {
            each(&f, true, &j)?;
        }
    }
    Ok(())
}

/// An entity was created or restored; its values are in `view`.
pub fn created(view: &View, out: &mut Out, e: u64, kind: u64) -> Result<(), StoreError> {
    match kind {
        BOOK => each_value(view, e, |f, json, v| book_value_changed(view, out, e, f, json, Some(v))),
        ENTRY | PLACE => each_value(view, e, |f, json, v| {
            if places::is_place_field(f) {
                return Ok(());
            }
            let d = stat_written(view, out, (e, kind), f, json, Some(v))?;
            add(out, STAT_ENTRY, e, d);
            Ok(())
        }),
        _ => Ok(()),
    }
}

fn drop_fields(view: &View, out: &mut Out, e: u64) -> Result<(), StoreError> {
    let p = key::id(STAT_FIELD, e);
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        out.del(k);
    }
    Ok(())
}

pub fn entity_deleted(view: &View, out: &mut Out, e: u64, kind: u64) -> Result<(), StoreError> {
    match kind {
        ENTRY | PLACE => {
            out.del(key::ids(STAT_ENTRY, e, BYTES));
            out.del(key::ids(STAT_ENTRY, e, HASH));
            drop_fields(view, out, e)
        }
        BOOK => {
            world_bulk::book_deleted(view, out, e)?;
            book_gone(out, e);
            drop_fields(view, out, e)
        }
        _ => Ok(()),
    }
}

/// Also called when a deleted lorebook's last place is erased, since erasing them counts down.
pub fn book_gone(out: &mut Out, book: u64) {
    for part in [BYTES, HASH, ENTRIES] {
        out.del(key::ids(STAT_BOOK, book, part));
    }
    name_suggestion::book_deleted(out, book);
}

/// The place's and its entry's own stats are in `view`.
pub fn place_came(view: &View, out: &mut Out, p: &Place) -> Result<(), StoreError> {
    let mut layer: BTreeMap<Vec<u8>, Val> = BTreeMap::new();
    let mut came = Out::default();
    relations::place_came(view, &mut came, p)?;
    out.entries.extend(came.entries.iter().cloned());
    came.apply(&mut layer);
    let now = match readable(view.log, || relations::stored_relations_field(view, p.id))? {
        Some(json) => json.as_deref().map(relations::parse_relations_field).unwrap_or_default(),
        None => relations::relations_of_entry(view, p.id)?,
    };
    relations::relations_written(&view.with_layer(&layer), out, p, &now)?;
    entry_indexed(view, out, p)?;
    out.add(key::ids(STAT_BOOK, p.book, ENTRIES), 1);
    add(out, STAT_BOOK, p.book, placed_stat(view, p)?);
    Ok(())
}

pub fn place_left(view: &View, out: &mut Out, p: &Place, erased: bool) -> Result<(), StoreError> {
    relations::place_left(view, out, p, erased)?;
    entry_unindexed(view, out, p)?;
    out.add(key::ids(STAT_BOOK, p.book, ENTRIES), -1);
    add(out, STAT_BOOK, p.book, Stat::default().minus(placed_stat(view, p)?));
    Ok(())
}

/// The same place shows another entry.
pub fn entry_replaced(view: &View, out: &mut Out, was: &Place, now: &Place) -> Result<(), StoreError> {
    let mut layer = BTreeMap::new();
    let mut left = Out::default();
    entry_unindexed(view, &mut left, was)?;
    out.entries.extend(left.entries.iter().cloned());
    left.apply(&mut layer);
    let mut came = Out::default();
    entry_indexed(&view.with_layer(&layer), &mut came, now)?;
    out.entries.extend(came.entries);
    add(out, STAT_BOOK, now.book, entry_stat(view, now.entry)?.minus(entry_stat(view, was.entry)?));
    Ok(())
}

fn entry_indexed(view: &View, out: &mut Out, p: &Place) -> Result<(), StoreError> {
    references::place_came(view, out, p)?;
    name_suggestion::place_came(view, out, p)?;
    sorts::place_came(view, out, p)
}

fn entry_unindexed(view: &View, out: &mut Out, p: &Place) -> Result<(), StoreError> {
    references::place_left(view, out, p)?;
    name_suggestion::place_left(view, out, p)?;
    sorts::place_left(view, out, p)
}

/// Of one entity's own values.
pub fn entry_stat(view: &View, e: u64) -> Result<Stat, StoreError> {
    Ok(Stat {
        bytes: counter(view, &key::ids(STAT_ENTRY, e, BYTES))?,
        hash: counter(view, &key::ids(STAT_ENTRY, e, HASH))?,
    })
}

/// What a place adds to its lorebook: its own values and its entry's.
pub fn placed_stat(view: &View, p: &Place) -> Result<Stat, StoreError> {
    Ok(entry_stat(view, p.id)?.plus(entry_stat(view, p.entry)?))
}

pub fn book_stat(view: &View, book: u64) -> Result<BookStat, StoreError> {
    Ok(BookStat {
        bytes: counter(view, &key::ids(STAT_BOOK, book, BYTES))?,
        hash: counter(view, &key::ids(STAT_BOOK, book, HASH))?,
        entries: counter(view, &key::ids(STAT_BOOK, book, ENTRIES))?,
    })
}
