use std::collections::BTreeSet;

use super::StoreError;
use super::book_stats::{ReadValue, known_value, value};
use super::chat_query::Js;
use super::damage::readable;
use super::derive::{Deriver, Loc, Out, View};
use super::entry_label::{self, COMMENT};
use super::kinds::{bytes, dead, id, key, loc_bytes, text_value};
use super::library::counter;
use super::places::{Place, counting, place};
use super::references::{indexed_names, is_key_item, key_items_of, names_written};
use crate::log::format::{FieldRef, Record, get_uvarint};

// (e) → NAMED | SUGGESTED; no key when neither.
pub const NAMES_STATE_OF_ENTRY: u64 = 242;
// (b, e) → (): the book's offered entries.
pub const SUGGESTED_ENTRIES: u64 = 243;
// (b, e) → mark record's `Loc`, then the names it marked (JSON list).
pub const SUGGESTION_MARKS: u64 = 244;
// (b, part) → count (Add); part is NAMED_COUNT, SUGGESTED_COUNT or MARKS_COUNT.
pub const NAME_SUGGESTION_COUNTS: u64 = 245;
// (b) → MARKING | UNDOING: the running job, present while the book's suggestion field says so.
pub const NAME_SUGGESTION_RUNNING: u64 = 246;

pub const SUGGESTION_FIELD: &[u8] = b"\x01nameSuggestion";

const NAMED: u8 = 1;
const SUGGESTED: u8 = 2;

const NAMED_COUNT: u64 = 0;
const SUGGESTED_COUNT: u64 = 1;
const MARKS_COUNT: u64 = 2;

const MARKING: u8 = 1;
const UNDOING: u8 = 2;

pub fn suggestion_field() -> FieldRef {
    FieldRef::Key(SUGGESTION_FIELD.to_vec())
}

pub fn is_suggestion_field(f: &FieldRef) -> bool {
    matches!(f, FieldRef::Key(k) if k == SUGGESTION_FIELD)
}

fn corrupt(what: &str) -> StoreError {
    StoreError::Entry(format!("bad {what}"))
}

fn state_key(e: u64) -> Vec<u8> {
    key::id(NAMES_STATE_OF_ENTRY, e)
}

fn suggested_key(book: u64, e: u64) -> Vec<u8> {
    key::ids(SUGGESTED_ENTRIES, book, e)
}

fn mark_key(book: u64, e: u64) -> Vec<u8> {
    key::ids(SUGGESTION_MARKS, book, e)
}

fn count_key(book: u64, part: u64) -> Vec<u8> {
    key::ids(NAME_SUGGESTION_COUNTS, book, part)
}

fn running_key(book: u64) -> Vec<u8> {
    key::id(NAME_SUGGESTION_RUNNING, book)
}

pub fn trimmed(text: &[u8]) -> &[u8] {
    match std::str::from_utf8(text) {
        Ok(words) => words.trim().as_bytes(),
        Err(_) => text.trim_ascii(),
    }
}

enum Written<'a> {
    Title(Option<&'a [u8]>),
    Names(Option<&'a [u8]>),
    Key(u64, Option<&'a [u8]>),
}

#[derive(Clone)]
struct Fields {
    title: Option<Vec<u8>>,
    names: Option<Vec<u8>>,
    keys: Vec<(u64, Vec<u8>)>,
}

fn stored_fields(view: &View, entry: u64, read: ReadValue) -> Result<Fields, StoreError> {
    Ok(Fields {
        title: read(view, entry, &FieldRef::Code(COMMENT), false)?,
        names: read(view, entry, &entry_label::names_field(), true)?,
        keys: key_items_of(view, entry, read)?,
    })
}

fn with_written(mut fields: Fields, written: &Written) -> Fields {
    match written {
        Written::Title(title) => fields.title = title.map(<[u8]>::to_vec),
        Written::Names(names) => fields.names = names.map(<[u8]>::to_vec),
        Written::Key(code, text) => {
            fields.keys.retain(|(item, _)| item != code);
            if let Some(text) = text {
                fields.keys.push((*code, text.to_vec()));
            }
        }
    }
    fields
}

fn marked_strings(names: Option<&[u8]>) -> Option<BTreeSet<Vec<u8>>> {
    match names {
        None => Some(BTreeSet::new()),
        Some(json) => super::relations::json_strings_of_list(json).map(|list| list.into_iter().collect()),
    }
}

/// Keys of the entry that its names field marks.
fn names_of(fields: &Fields) -> BTreeSet<Vec<u8>> {
    let Some(marked) = marked_strings(fields.names.as_deref()) else {
        return BTreeSet::new();
    };
    fields.keys.iter().filter(|(_, key_text)| marked.contains(key_text)).map(|(_, key_text)| key_text.clone()).collect()
}

fn title_keys_not_names<'a>(
    title: Option<&[u8]>,
    marked: &BTreeSet<Vec<u8>>,
    keys: impl Iterator<Item = &'a Vec<u8>>,
) -> Vec<Vec<u8>> {
    let Some(title) = title.map(trimmed).filter(|title| !title.is_empty()) else {
        return Vec::new();
    };
    let mut found: Vec<Vec<u8>> = Vec::new();
    for key_text in keys {
        if trimmed(key_text) == title && !marked.contains(key_text) && !found.contains(key_text) {
            found.push(key_text.clone());
        }
    }
    found
}

fn state_of(fields: &Fields) -> u8 {
    let Some(marked) = marked_strings(fields.names.as_deref()) else {
        return 0;
    };
    let mut state = 0;
    if fields.keys.iter().any(|(_, key_text)| marked.contains(key_text)) {
        state |= NAMED;
    }
    if !title_keys_not_names(fields.title.as_deref(), &marked, fields.keys.iter().map(|(_, k)| k)).is_empty() {
        state |= SUGGESTED;
    }
    state
}

fn set_state(out: &mut Out, book: u64, e: u64, old: u8, new: u8) {
    if old == new {
        return;
    }
    if new == 0 {
        out.del(state_key(e));
    } else {
        out.put(state_key(e), vec![new]);
    }
    if (old ^ new) & NAMED != 0 {
        out.add(count_key(book, NAMED_COUNT), if new & NAMED != 0 { 1 } else { -1 });
    }
    if (old ^ new) & SUGGESTED != 0 {
        if new & SUGGESTED != 0 {
            out.put(suggested_key(book, e), Vec::new());
            out.add(count_key(book, SUGGESTED_COUNT), 1);
        } else {
            out.del(suggested_key(book, e));
            out.add(count_key(book, SUGGESTED_COUNT), -1);
        }
    }
}

struct Mark {
    at: Loc,
    names: Vec<u8>,
}

fn mark_of(view: &View, book: u64, e: u64) -> Result<Option<Mark>, StoreError> {
    let Some(b) = view.get(&mark_key(book, e))? else {
        return Ok(None);
    };
    let mut read_at = 0;
    let pos = get_uvarint(&b, &mut read_at).map_err(|_| corrupt("names offer mark"))?;
    let len = get_uvarint(&b, &mut read_at).map_err(|_| corrupt("names offer mark"))?;
    Ok(Some(Mark {
        at: Loc { pos, len },
        names: b[read_at..].to_vec(),
    }))
}

fn drop_mark(view: &View, out: &mut Out, book: u64, e: u64) -> Result<(), StoreError> {
    if let Some(mark) = mark_of(view, book, e)? {
        dead(out, mark.at);
        out.del(mark_key(book, e));
        out.add(count_key(book, MARKS_COUNT), -1);
    }
    Ok(())
}

/// `places`: every place of `entry` that counts. `new` isn't in the view yet.
pub fn entry_value_written(
    view: &View,
    out: &mut Out,
    places: &[Place],
    entry: u64,
    f: &FieldRef,
    json: bool,
    new: Option<&[u8]>,
) -> Result<(), StoreError> {
    let written = match (f, json) {
        (FieldRef::Code(COMMENT), false) => Written::Title(new),
        (FieldRef::Code(code), false) if is_key_item(*code) => Written::Key(*code, new),
        (FieldRef::Key(k), true) if k == entry_label::NAMES_FIELD => Written::Names(new),
        _ => return Ok(()),
    };
    if places.is_empty() {
        return Ok(());
    }
    let stored = stored_fields(view, entry, value)?;
    let now = with_written(stored.clone(), &written);
    let (old_state, new_state) = (state_of(&stored), state_of(&now));
    let (old_names, new_names) = (names_of(&stored), names_of(&now));
    for p in places {
        if matches!(written, Written::Names(_)) {
            drop_mark(view, out, p.book, p.id)?;
        }
        set_state(out, p.book, p.id, old_state, new_state);
        names_written(out, p.book, p.id, &old_names, &new_names);
    }
    Ok(())
}

pub fn place_came(view: &View, out: &mut Out, p: &Place) -> Result<(), StoreError> {
    let fields = stored_fields(view, p.entry, known_value)?;
    set_state(out, p.book, p.id, 0, state_of(&fields));
    names_written(out, p.book, p.id, &BTreeSet::new(), &names_of(&fields));
    Ok(())
}

pub fn place_left(view: &View, out: &mut Out, p: &Place) -> Result<(), StoreError> {
    let state = view.get(&state_key(p.id))?.and_then(|b| b.first().copied()).unwrap_or(0);
    let names = match readable(view.log, || stored_fields(view, p.entry, value))? {
        Some(fields) => names_of(&fields),
        None => indexed_names(view, p)?,
    };
    set_state(out, p.book, p.id, state, 0);
    names_written(out, p.book, p.id, &names, &BTreeSet::new());
    drop_mark(view, out, p.book, p.id)
}

pub fn suggestion_field_written(out: &mut Out, book: u64, json: bool, new: Option<&[u8]>) {
    let running = match new.filter(|_| !json) {
        Some(b"marking") => Some(MARKING),
        Some(b"undoing") => Some(UNDOING),
        _ => None,
    };
    match running {
        Some(job) => out.put(running_key(book), vec![job]),
        None => out.del(running_key(book)),
    }
}

pub fn book_deleted(out: &mut Out, book: u64) {
    out.del(running_key(book));
    for part in [NAMED_COUNT, SUGGESTED_COUNT, MARKS_COUNT] {
        out.del(count_key(book, part));
    }
}

// Committed after the entry's names, whose write drops any mark. `[]` removes the mark.
pub struct NameSuggestionMark;

impl Deriver for NameSuggestionMark {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (e, names) = (id(rec, 0), bytes(rec, 1));
        let Some(Place { book, .. }) = place(view, e)? else {
            dead(out, at);
            return Ok(());
        };
        let had = mark_of(view, book, e)?;
        if let Some(mark) = &had {
            dead(out, mark.at);
        }
        if super::relations::json_strings_of_list(names).is_none_or(|list| list.is_empty()) {
            dead(out, at);
            if had.is_some() {
                out.del(mark_key(book, e));
                out.add(count_key(book, MARKS_COUNT), -1);
            }
            return Ok(());
        }
        let mut value = loc_bytes(at);
        value.extend_from_slice(names);
        out.put(mark_key(book, e), value);
        if had.is_none() {
            out.add(count_key(book, MARKS_COUNT), 1);
        }
        Ok(())
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        let e = id(rec, 0);
        let Some(Place { book, .. }) = place(view, e)? else {
            return Ok(false);
        };
        Ok(mark_of(view, book, e)?.is_some_and(|mark| mark.at.pos == pos))
    }

    fn repoint(&self, rec: &Record, from: u64, to: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let e = id(rec, 0);
        let Some(Place { book, .. }) = place(view, e)? else {
            return Ok(());
        };
        if let Some(mark) = mark_of(view, book, e)?
            && mark.at.pos == from
        {
            let mut value = loc_bytes(to);
            value.extend_from_slice(&mark.names);
            out.put(mark_key(book, e), value);
        }
        Ok(())
    }
}


fn running(view: &View, book: u64) -> Result<Option<u8>, StoreError> {
    Ok(view.get(&running_key(book))?.and_then(|b| b.first().copied()))
}

fn first_of(view: &View, structure: u64, book: u64, limit: usize) -> Result<Vec<u64>, StoreError> {
    let prefix = key::id(structure, book);
    let mut found = Vec::new();
    for (stored_key, _) in view.scan(&prefix, &key::prefix_end(&prefix), limit)? {
        let mut read_at = prefix.len();
        found.push(
            crate::keyspace::val::get_u64(&stored_key, &mut read_at)
                .ok_or_else(|| corrupt("names offer key"))?,
        );
    }
    Ok(found)
}

fn texts(list: impl IntoIterator<Item = Vec<u8>>) -> Js {
    Js::Arr(list.into_iter().map(Js::Text).collect())
}

pub fn read_suggestion(view: &View, book: u64) -> Result<Js, StoreError> {
    let state = text_value(view, book, &suggestion_field())?;
    let example = match first_of(view, SUGGESTED_ENTRIES, book, 1)?.first() {
        Some(&e) => entry_label::named(view, &counting(view, e)?)?.js(),
        None => Js::Null,
    };
    Ok(Js::Obj(vec![
        ("state", state.map_or(Js::Null, Js::Text)),
        ("namedEntries", Js::Num(counter(view, &count_key(book, NAMED_COUNT))? as f64)),
        ("suggestedEntries", Js::Num(counter(view, &count_key(book, SUGGESTED_COUNT))? as f64)),
        ("marks", Js::Num(counter(view, &count_key(book, MARKS_COUNT))? as f64)),
        ("example", example),
    ]))
}

pub fn job_chunk(view: &View, book: u64, limit: usize) -> Result<Js, StoreError> {
    let job = running(view, book)?;
    let mut entries = Vec::new();
    let structure = match job {
        Some(MARKING) => SUGGESTED_ENTRIES,
        Some(UNDOING) => SUGGESTION_MARKS,
        _ => {
            return Ok(Js::Obj(vec![("job", Js::Null), ("entries", Js::Arr(entries))]));
        }
    };
    for e in first_of(view, structure, book, limit)? {
        let entry = counting(view, e)?.entry;
        let keys = entry_label::keys_of(view, entry)?;
        let before = super::history::json_value(view, entry, &entry_label::names_field())?;
        let names_now: BTreeSet<Vec<u8>> = entry_label::names_among(view, entry, &keys)?.into_iter().collect();
        let (names, marked) = if job == Some(MARKING) {
            let title = text_value(view, entry, &FieldRef::Code(COMMENT))?;
            let stored = marked_strings(before.as_deref()).unwrap_or_default();
            let marked = title_keys_not_names(title.as_deref(), &stored, keys.iter());
            let mut kept = names_now;
            kept.extend(marked.iter().cloned());
            (kept, marked)
        } else {
            let mark = mark_of(view, book, e)?.ok_or_else(|| corrupt("names offer mark"))?;
            let taken: BTreeSet<Vec<u8>> = super::relations::json_strings_of_list(&mark.names)
                .unwrap_or_default()
                .into_iter()
                .collect();
            let kept = names_now.into_iter().filter(|name| !taken.contains(name)).collect();
            (kept, Vec::new())
        };
        let mut seen = BTreeSet::new();
        let ordered = keys.into_iter().filter(|k| names.contains(k) && seen.insert(k.clone()));
        entries.push(Js::Obj(vec![
            ("entity", Js::Big(e)),
            ("entry", Js::Big(entry)),
            ("before", before.map_or(Js::Null, Js::Text)),
            ("names", texts(ordered)),
            ("marked", texts(marked)),
        ]));
    }
    Ok(Js::Obj(vec![
        ("job", Js::Text(if job == Some(MARKING) { b"marking".to_vec() } else { b"undoing".to_vec() })),
        ("entries", Js::Arr(entries)),
    ]))
}

pub fn running_jobs(view: &View) -> Result<Js, StoreError> {
    let prefix = key::of(NAME_SUGGESTION_RUNNING);
    let mut jobs = Vec::new();
    for (stored_key, value) in view.scan(&prefix, &key::prefix_end(&prefix), usize::MAX)? {
        let mut read_at = prefix.len();
        let book = crate::keyspace::val::get_u64(&stored_key, &mut read_at)
            .ok_or_else(|| corrupt("names offer job marker"))?;
        let job: &[u8] = if value.first() == Some(&MARKING) { b"marking" } else { b"undoing" };
        jobs.push(Js::Obj(vec![("book", Js::Big(book)), ("job", Js::Text(job.to_vec()))]));
    }
    Ok(Js::Arr(jobs))
}
