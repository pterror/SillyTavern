use std::collections::{BTreeMap, BTreeSet};
use std::ops::Bound;

use super::StoreError;
use super::book_stats::{ReadValue, Stat, book_stat, known_value, placed_stat, value};
use super::books::BOOK;
use super::chat_query::Js;
use super::damage::{BatchItem, readable};
use super::derive::{Out, View};
use super::kinds::{key, text_value};
use super::library::{ITEM_BASE, LISTS, counter, entity_info};
use super::places::{Place, counting, place, place_in};
use super::unreadable;
use crate::keyspace::val::{counter_value, get_bytes, get_u64, put_bytes};
use crate::log::format::FieldRef;
use crate::search::query::docs_with_terms;
use crate::search::text::tokens;
use crate::search::Scope;

pub const KEY_FIELD: u32 = 0;
pub const CONTENT_FIELD: u32 = 4;
pub const KEY_ITEMS_BY_TEXT: u64 = 239;
// (b, key text, e) → count (Add) of the entry's key items with exactly that text.
pub const KEY_ENTRIES_BY_TEXT: u64 = 248;
// (b, folded name, e) → the entry's names with that fold (each `put_bytes`); the names found by fold lookup.
pub const NAMES_BY_FOLD: u64 = 249;
// (b, e, name) → (): names checked one by one instead of looked up (patterns, names with a macro).
pub const NAMES_CHECKED_ONE_BY_ONE: u64 = 250;

/// The item list of an entry that holds its keys.
pub const KEYS: u64 = 0;

const CASE_SENSITIVE: u64 = 131;
const MATCH_WHOLE_WORDS: u64 = 132;

pub fn is_book(view: &View, book: u64) -> Result<bool, StoreError> {
    Ok(matches!(entity_info(view, book)?, Some((BOOK, _, _))))
}

pub fn is_key_item(code: u64) -> bool {
    code >= ITEM_BASE && (code - ITEM_BASE) % LISTS == KEYS
}

pub fn key_items_by_text_key(book: u64, key_text: &[u8]) -> Vec<u8> {
    let mut stored_key = key::id(KEY_ITEMS_BY_TEXT, book);
    put_bytes(&mut stored_key, key_text);
    stored_key
}

pub fn key_items_with_text(view: &View, book: u64, key_text: &[u8]) -> Result<u64, StoreError> {
    Ok(counter(view, &key_items_by_text_key(book, key_text))?.max(0) as u64)
}

fn key_entries_by_text_key(book: u64, key_text: &[u8], entry: u64) -> Vec<u8> {
    let mut stored_key = key::id(KEY_ENTRIES_BY_TEXT, book);
    put_bytes(&mut stored_key, key_text);
    crate::keyspace::val::put_u64(&mut stored_key, entry);
    stored_key
}

fn add_to_count(view: &View, out: &mut Out, stored_key: Vec<u8>, change: i64) -> Result<(), StoreError> {
    if counter(view, &stored_key)? + change == 0 {
        out.del(stored_key);
    } else {
        out.add(stored_key, change);
    }
    Ok(())
}

// Updates the world's per-text key item counts and the entry's own (`KEY_ENTRIES_BY_TEXT`).
fn change_key_items(
    view: &View,
    out: &mut Out,
    book: u64,
    entry: u64,
    changes: BTreeMap<Vec<u8>, i64>,
) -> Result<(), StoreError> {
    for (key_text, change) in changes {
        if change == 0 {
            continue;
        }
        add_to_count(view, out, key_items_by_text_key(book, &key_text), change)?;
        add_to_count(view, out, key_entries_by_text_key(book, &key_text, entry), change)?;
    }
    Ok(())
}

pub fn key_items_of(view: &View, entry: u64, read: ReadValue) -> Result<Vec<(u64, Vec<u8>)>, StoreError> {
    let prefix = key::id(key::HEAD, entry);
    let mut items = Vec::new();
    for (head_key, _) in view.scan(&prefix, &key::prefix_end(&prefix), usize::MAX)? {
        let field = super::library::field_after(&head_key, key::HEAD)?;
        let FieldRef::Code(code) = field else {
            continue;
        };
        if is_key_item(code)
            && let Some(key_text) = read(view, entry, &field, false)?
        {
            items.push((code, key_text));
        }
    }
    Ok(items)
}

/// `change` for each of the entry's key items, by text.
fn key_changes(view: &View, entry: u64, read: ReadValue, change: i64) -> Result<BTreeMap<Vec<u8>, i64>, StoreError> {
    let mut changes = BTreeMap::new();
    for (_, key_text) in key_items_of(view, entry, read)? {
        *changes.entry(key_text).or_insert(0) += change;
    }
    Ok(changes)
}

pub fn place_came(view: &View, out: &mut Out, p: &Place) -> Result<(), StoreError> {
    change_key_items(view, out, p.book, p.id, key_changes(view, p.entry, known_value, 1)?)
}

/// `places`: every place of `entry` that counts.
pub fn key_written(
    view: &View,
    out: &mut Out,
    places: &[Place],
    entry: u64,
    f: &FieldRef,
    new: Option<&[u8]>,
) -> Result<(), StoreError> {
    if !matches!(f, FieldRef::Code(c) if is_key_item(*c)) {
        return Ok(());
    }
    let mut changes = BTreeMap::new();
    if let Some(old) = text_value(view, entry, f)? {
        *changes.entry(old).or_insert(0) -= 1;
    }
    if let Some(new) = new {
        *changes.entry(new.to_vec()).or_insert(0) += 1;
    }
    for p in places {
        change_key_items(view, out, p.book, p.id, changes.clone())?;
    }
    Ok(())
}

pub fn place_left(view: &View, out: &mut Out, p: &Place) -> Result<(), StoreError> {
    let changes = match readable(view.log, || key_changes(view, p.entry, value, -1))? {
        Some(changes) => changes,
        None => {
            let prefix = key::id(KEY_ENTRIES_BY_TEXT, p.book);
            let text = |stored_key: &[u8]| {
                let mut at = prefix.len();
                let text = get_bytes(stored_key, &mut at)?;
                (get_u64(stored_key, &mut at)? == p.id).then_some(text)
            };
            let counts = unreadable::collect(view, &prefix, |k, v| Some((text(k)?, -counter_value(v)?)))?;
            counts.into_iter().collect()
        }
    };
    change_key_items(view, out, p.book, p.id, changes)
}

/// The names of a place's entry as they are indexed, for when the entry's values can't be read.
pub fn indexed_names(view: &View, p: &Place) -> Result<BTreeSet<Vec<u8>>, StoreError> {
    let by_fold = key::id(NAMES_BY_FOLD, p.book);
    let folded = unreadable::collect(view, &by_fold, |k, v| {
        let mut at = by_fold.len();
        get_bytes(k, &mut at)?;
        (get_u64(k, &mut at)? == p.id).then(|| {
            let mut at = 0;
            std::iter::from_fn(|| get_bytes(v, &mut at)).collect::<Vec<_>>()
        })
    })?;
    let checked = key::ids(NAMES_CHECKED_ONE_BY_ONE, p.book, p.id);
    let one_by_one = unreadable::collect(view, &checked, |k, _| get_bytes(k, &mut checked.len()))?;
    Ok(folded.into_iter().flatten().chain(one_by_one).collect())
}

/// Labels of up to `limit` other entries in the world with a key exactly `key_text`.
pub fn entries_with_key(
    view: &View,
    book: u64,
    entry: u64,
    key_text: &[u8],
    limit: usize,
) -> Result<Js, StoreError> {
    if !is_book(view, book)? {
        return Ok(Js::Null);
    }
    let mut prefix = key::id(KEY_ENTRIES_BY_TEXT, book);
    put_bytes(&mut prefix, key_text);
    let mut entries = Vec::new();
    let mut more = false;
    for (stored_key, _) in view.scan(&prefix, &key::prefix_end(&prefix), limit + 2)? {
        let other = get_u64(&stored_key, &mut prefix.len())
            .ok_or_else(|| StoreError::Entry("bad KEY_ENTRIES_BY_TEXT key".into()))?;
        if other == entry {
            continue;
        }
        if entries.len() == limit {
            more = true;
            break;
        }
        entries.push(super::entry_label::named(view, &counting(view, other)?)?.js());
    }
    Ok(Js::Obj(vec![("entries", Js::Arr(entries)), ("more", Js::Bool(more))]))
}

/// Up to `limit` key texts in the world starting with `typed`, in byte order, each with its key count. `put_bytes`
/// escapes each byte independently, so escaped `typed` minus its terminator prefixes every text starting with it.
pub fn key_suggestions(view: &View, book: u64, typed: &[u8], limit: usize) -> Result<Js, StoreError> {
    if !is_book(view, book)? {
        return Ok(Js::Null);
    }
    let head = key::id(KEY_ITEMS_BY_TEXT, book);
    let mut prefix = head.clone();
    put_bytes(&mut prefix, typed);
    prefix.truncate(prefix.len() - 2);
    let mut suggestions = Vec::new();
    for (stored_key, value) in view.scan(&prefix, &key::prefix_end(&prefix), limit)? {
        let count = counter_value(&value).ok_or_else(|| StoreError::Entry("bad counter".into()))?;
        let mut at = head.len();
        let text = get_bytes(&stored_key, &mut at).ok_or_else(|| StoreError::Entry("bad KEY_ITEMS_BY_TEXT key".into()))?;
        suggestions.push(Js::Obj(vec![("text", Js::Text(text)), ("keys", Js::Num(count as f64))]));
    }
    Ok(Js::Arr(suggestions))
}

/// White space as JavaScript's `String.prototype.trim` defines it.
fn js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n'
            | '\u{b}'
            | '\u{c}'
            | '\r'
            | ' '
            | '\u{a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

/// Lowercases each character independently and maps `ς` to `σ`. Whole-text lowercasing is per character except for
/// capital sigma, which becomes `σ` or `ς` by context; folding both to `σ` guarantees that a text containing a name
/// (as written or lowercased, as the matcher compares) has a fold containing the name's fold.
pub fn names_fold(text: &str) -> String {
    let mut folded = String::with_capacity(text.len());
    for c in text.chars() {
        for lower in c.to_lowercase() {
            folded.push(if lower == 'ς' { 'σ' } else { lower });
        }
    }
    folded
}

/// Whether the matcher would treat `name` as a regex. Some of these fail to parse and are matched as text.
fn pattern_shaped(name: &str) -> bool {
    let text = name.as_bytes();
    text.len() > 2
        && text[0] == b'/'
        && text[1..].iter().rposition(|&c| c == b'/').is_some_and(|i| {
            i > 0 && text[2 + i..].iter().all(|c| b"gimsuy".contains(c))
        })
}

enum NameLookup {
    Folded(Vec<u8>),
    OneByOne,
    Never,
}

/// The matcher trims names and never matches an empty one; names with a macro or a pattern can't be looked up.
fn name_lookup(name: &[u8]) -> NameLookup {
    if name.windows(2).any(|w| w == b"{{") {
        return NameLookup::OneByOne;
    }
    let Ok(text) = std::str::from_utf8(name) else {
        return NameLookup::OneByOne;
    };
    let trimmed = text.trim_matches(js_space);
    if trimmed.is_empty() {
        NameLookup::Never
    } else if pattern_shaped(trimmed) {
        NameLookup::OneByOne
    } else {
        NameLookup::Folded(names_fold(trimmed).into_bytes())
    }
}

type NamesIndexed = (BTreeMap<Vec<u8>, BTreeSet<Vec<u8>>>, BTreeSet<Vec<u8>>);

fn names_indexed(names: &BTreeSet<Vec<u8>>) -> NamesIndexed {
    let (mut folded, mut one_by_one) = (BTreeMap::new(), BTreeSet::new());
    for name in names {
        match name_lookup(name) {
            NameLookup::Folded(fold) => {
                folded.entry(fold).or_insert_with(BTreeSet::new).insert(name.clone());
            }
            NameLookup::OneByOne => {
                one_by_one.insert(name.clone());
            }
            NameLookup::Never => {}
        }
    }
    (folded, one_by_one)
}

fn names_by_fold_key(book: u64, fold: &[u8], entry: u64) -> Vec<u8> {
    let mut stored_key = key::id(NAMES_BY_FOLD, book);
    put_bytes(&mut stored_key, fold);
    crate::keyspace::val::put_u64(&mut stored_key, entry);
    stored_key
}

fn one_by_one_key(book: u64, entry: u64, name: &[u8]) -> Vec<u8> {
    let mut stored_key = key::ids(NAMES_CHECKED_ONE_BY_ONE, book, entry);
    put_bytes(&mut stored_key, name);
    stored_key
}

/// Every change to an entry's names goes through here (from `name_suggestion`).
pub fn names_written(out: &mut Out, book: u64, entry: u64, old: &BTreeSet<Vec<u8>>, new: &BTreeSet<Vec<u8>>) {
    if old == new {
        return;
    }
    let ((old_folded, old_one), (new_folded, new_one)) = (names_indexed(old), names_indexed(new));
    for fold in old_folded.keys().chain(new_folded.keys()).collect::<BTreeSet<_>>() {
        match (old_folded.get(fold), new_folded.get(fold)) {
            (was, Some(now)) if was != Some(now) => {
                let mut value = Vec::new();
                for name in now {
                    put_bytes(&mut value, name);
                }
                out.put(names_by_fold_key(book, fold, entry), value);
            }
            (Some(_), None) => out.del(names_by_fold_key(book, fold, entry)),
            _ => {}
        }
    }
    for name in old_one.difference(&new_one) {
        out.del(one_by_one_key(book, entry, name));
    }
    for name in new_one.difference(&old_one) {
        out.put(one_by_one_key(book, entry, name), Vec::new());
    }
}

fn corrupt_names(what: &str) -> StoreError {
    StoreError::Entry(format!("names index: bad {what}"))
}

fn flag_of(view: &View, entry: u64, code: u64) -> Result<Option<bool>, StoreError> {
    Ok(match super::history::json_value(view, entry, &FieldRef::Code(code))?.as_deref() {
        Some(b"true") => Some(true),
        Some(b"false") => Some(false),
        _ => None,
    })
}

#[derive(Clone, Copy)]
struct Flags {
    case_sensitive: Option<bool>,
    match_whole_words: Option<bool>,
}

struct Candidate {
    names: BTreeSet<Vec<u8>>,
    flags: Flags,
}

/// Fold → the entries with names of that fold, and those names.
type NamesByFold = BTreeMap<Vec<u8>, Vec<(u64, Vec<Vec<u8>>)>>;

fn names_of_row(value: &[u8]) -> Result<Vec<Vec<u8>>, StoreError> {
    let mut names = Vec::new();
    let mut at = 0;
    while at < value.len() {
        names.push(get_bytes(value, &mut at).ok_or_else(|| corrupt_names("name"))?);
    }
    Ok(names)
}

/// All names of the book in the index; None if they are more than `most` rows.
fn all_names(view: &View, book: u64, most: usize) -> Result<Option<NamesByFold>, StoreError> {
    let prefix = key::id(NAMES_BY_FOLD, book);
    let rows = view.scan(&prefix, &key::prefix_end(&prefix), most + 1)?;
    if rows.len() > most {
        return Ok(None);
    }
    let mut all = NamesByFold::new();
    for (stored_key, value) in &rows {
        let mut at = prefix.len();
        let fold = get_bytes(stored_key, &mut at).ok_or_else(|| corrupt_names("name fold"))?;
        let entry = get_u64(stored_key, &mut at).ok_or_else(|| corrupt_names("name entry"))?;
        all.entry(fold).or_default().push((entry, names_of_row(value)?));
    }
    Ok(Some(all))
}

/// `reads` and `candidates` are of one text, the rest serves several.
struct LinkLookup<'a, 'b> {
    view: &'a View<'b>,
    book: u64,
    entry: u64,
    /// None: too many to read at once, so they are looked up in the index.
    all_names: Option<NamesByFold>,
    flags: BTreeMap<u64, Flags>,
    reads: usize,
    max_reads: usize,
    candidates: BTreeMap<u64, Candidate>,
}

impl LinkLookup<'_, '_> {
    fn spend(&mut self, reads: usize) -> bool {
        if self.reads + reads > self.max_reads {
            return false;
        }
        self.reads += reads;
        true
    }

    fn candidate(&mut self, other: u64, names: impl IntoIterator<Item = Vec<u8>>) -> Result<bool, StoreError> {
        if other == self.entry {
            return Ok(true);
        }
        if !self.candidates.contains_key(&other) {
            if !self.spend(3) {
                return Ok(false);
            }
            let flags = match self.flags.get(&other) {
                Some(flags) => *flags,
                None => {
                    let shown = counting(self.view, other)?.entry;
                    let flags = Flags {
                        case_sensitive: flag_of(self.view, shown, CASE_SENSITIVE)?,
                        match_whole_words: flag_of(self.view, shown, MATCH_WHOLE_WORDS)?,
                    };
                    self.flags.insert(other, flags);
                    flags
                }
            };
            self.candidates.insert(other, Candidate { names: BTreeSet::new(), flags });
        }
        if let Some(found) = self.candidates.get_mut(&other) {
            found.names.extend(names);
        }
        Ok(true)
    }

    /// Whether the book has any name in the index. Lets a world with none (e.g. an imported book before its offer)
    /// cost one read per text instead of one per character.
    fn has_names_by_fold(&self) -> Result<bool, StoreError> {
        if let Some(all) = &self.all_names {
            return Ok(!all.is_empty());
        }
        let book_prefix = key::id(NAMES_BY_FOLD, self.book);
        Ok(!self.view.scan(&book_prefix, &key::prefix_end(&book_prefix), 1)?.is_empty())
    }

    /// Greatest name fold ≤ `q`.
    fn name_at_most(&self, q: &[u8]) -> Result<Option<Vec<u8>>, StoreError> {
        if let Some(all) = &self.all_names {
            let below = (Bound::Unbounded, Bound::Included(q));
            return Ok(all.range::<[u8], _>(below).next_back().map(|(fold, _)| fold.clone()));
        }
        let book_prefix = key::id(NAMES_BY_FOLD, self.book);
        let mut end = book_prefix.clone();
        put_bytes(&mut end, q);
        let end = key::prefix_end(&end);
        let found = self.view.scan_vals_rev(&book_prefix, &end, 1)?;
        let Some((stored_key, _)) = found.first() else {
            return Ok(None);
        };
        let mut at = book_prefix.len();
        Ok(Some(get_bytes(stored_key, &mut at).ok_or_else(|| corrupt_names("name fold"))?))
    }

    /// Visits every entry with a name of this fold; false if the read budget ran out.
    fn entries_named(&mut self, fold: &[u8]) -> Result<bool, StoreError> {
        if let Some(all) = &self.all_names {
            for (other, names) in all.get(fold).cloned().unwrap_or_default() {
                if !self.spend(1) || !self.candidate(other, names)? {
                    return Ok(false);
                }
            }
            return Ok(true);
        }
        let mut prefix = key::id(NAMES_BY_FOLD, self.book);
        put_bytes(&mut prefix, fold);
        let mut after = prefix.clone();
        loop {
            let page = self.view.scan(&after, &key::prefix_end(&prefix), 64)?;
            for (stored_key, value) in &page {
                if !self.spend(1) {
                    return Ok(false);
                }
                let other = get_u64(stored_key, &mut prefix.len()).ok_or_else(|| corrupt_names("name entry"))?;
                if !self.candidate(other, names_of_row(value)?)? {
                    return Ok(false);
                }
            }
            let Some((last, _)) = page.last().filter(|_| page.len() == 64) else {
                return Ok(true);
            };
            after = last.clone();
            after.push(0);
        }
    }

    /// Visits every name fold that is a prefix of `q`, longest first. Each seek finds the greatest fold ≤ `q[..k]`.
    /// If it is a prefix of `q`, it is visited and the next seek is below it; otherwise no fold between it and
    /// `q[..k]` shares more of `q`, so the next seek is at their common prefix.
    fn names_starting(&mut self, q: &[u8], listed: &mut BTreeSet<Vec<u8>>) -> Result<bool, StoreError> {
        let mut k = q.len();
        while k > 0 {
            if !self.spend(1) {
                return Ok(false);
            }
            let Some(fold) = self.name_at_most(&q[..k])? else {
                return Ok(true);
            };
            let shared = fold.iter().zip(&q[..k]).take_while(|(a, b)| a == b).count();
            if shared < fold.len() {
                k = shared;
                continue;
            }
            if listed.insert(fold.clone()) && !self.entries_named(&fold)? {
                return Ok(false);
            }
            k = fold.len() - 1;
        }
        Ok(true)
    }

    fn checked_one_by_one(&mut self) -> Result<bool, StoreError> {
        let prefix = key::id(NAMES_CHECKED_ONE_BY_ONE, self.book);
        let mut after = prefix.clone();
        loop {
            let page = self.view.scan(&after, &key::prefix_end(&prefix), 64)?;
            for (stored_key, _) in &page {
                if !self.spend(1) {
                    return Ok(false);
                }
                let mut at = prefix.len();
                let other = get_u64(stored_key, &mut at).ok_or_else(|| corrupt_names("name entry"))?;
                let name = get_bytes(stored_key, &mut at).ok_or_else(|| corrupt_names("name"))?;
                if !self.candidate(other, [name])? {
                    return Ok(false);
                }
            }
            let Some((last, _)) = page.last().filter(|_| page.len() == 64) else {
                return Ok(true);
            };
            after = last.clone();
            after.push(0);
        }
    }

    fn of_text(&mut self, folded: &str) -> Result<Js, StoreError> {
        self.reads = 0;
        let mut listed = BTreeSet::new();
        let mut complete = self.spend(1);
        if complete && self.has_names_by_fold()? {
            for (at, c) in folded.char_indices() {
                if !js_space(c) && !self.names_starting(&folded.as_bytes()[at..], &mut listed)? {
                    complete = false;
                    break;
                }
            }
        }
        complete = complete && self.checked_one_by_one()?;
        let flag = |set: Option<bool>| set.map_or(Js::Null, Js::Bool);
        let candidates = std::mem::take(&mut self.candidates)
            .into_iter()
            .map(|(other, found)| {
                Js::Obj(vec![
                    ("entry", Js::Big(other)),
                    ("names", Js::Arr(found.names.into_iter().map(Js::Text).collect())),
                    ("caseSensitive", flag(found.flags.case_sensitive)),
                    ("matchWholeWords", flag(found.flags.match_whole_words)),
                ])
            })
            .collect();
        Ok(Js::Obj(vec![
            ("candidates", Js::Arr(candidates)),
            ("complete", Js::Bool(complete)),
            ("reads", Js::Num(self.reads as f64)),
        ]))
    }
}

/// Per text, the entries whose names may occur in it, with those names and matching flags, for the matcher to confirm:
/// names found in the text's fold, then the one-by-one names, within `max_reads` reads a text. `complete` is false if
/// the budget ran out; candidates found so far are kept.
pub fn link_candidates(
    view: &View,
    book: u64,
    entry: u64,
    texts: &[String],
    max_reads: usize,
) -> Result<Js, StoreError> {
    if !is_book(view, book)? {
        return Ok(Js::Null);
    }
    let folded: Vec<String> = texts.iter().map(|text| names_fold(text)).collect();
    // Looking them up takes at least one seek per character.
    let characters = folded.iter().map(String::len).sum();
    let mut lookup = LinkLookup {
        view,
        book,
        entry,
        all_names: all_names(view, book, characters)?,
        flags: BTreeMap::new(),
        reads: 0,
        max_reads,
        candidates: BTreeMap::new(),
    };
    Ok(Js::Arr(folded.iter().map(|text| lookup.of_text(text)).collect::<Result<_, _>>()?))
}

fn sigma_variants(term: String, out: &mut BTreeSet<(String, bool)>, as_prefix: bool) {
    if let Some(stem) = term.strip_suffix('σ') {
        out.insert((format!("{stem}ς"), as_prefix));
    } else if let Some(stem) = term.strip_suffix('ς') {
        out.insert((format!("{stem}σ"), as_prefix));
    }
    out.insert((term, as_prefix));
}

pub fn mention_terms(name: &[u8]) -> Option<Vec<(String, bool)>> {
    let toks = tokens(name);
    if toks.len() < 3 {
        return None;
    }
    let mut terms = BTreeSet::new();
    sigma_variants(toks[1].clone(), &mut terms, false);
    Some(terms.into_iter().collect())
}

fn skip_class(chars: &[char], mut at: usize) -> Option<usize> {
    at += 1;
    while at < chars.len() {
        match chars[at] {
            '\\' => at += 2,
            ']' => return Some(at + 1),
            _ => at += 1,
        }
    }
    None
}

fn skip_group(chars: &[char], mut at: usize) -> Option<usize> {
    let mut depth = 0usize;
    while at < chars.len() {
        match chars[at] {
            '\\' => at += 2,
            '[' => at = skip_class(chars, at)?,
            '(' => {
                depth += 1;
                at += 1;
            }
            ')' => {
                depth -= 1;
                at += 1;
                if depth == 0 {
                    return Some(at);
                }
            }
            _ => at += 1,
        }
    }
    None
}

fn skip_to(chars: &[char], at: usize, close: char) -> Option<usize> {
    chars[at..].iter().position(|&c| c == close).map(|i| at + i + 1)
}

fn counted_quantifier(chars: &[char], at: usize) -> Option<usize> {
    let mut i = at + 1;
    let digits = |i: &mut usize| {
        let start = *i;
        while chars.get(*i).is_some_and(char::is_ascii_digit) {
            *i += 1;
        }
        *i > start
    };
    if !digits(&mut i) {
        return None;
    }
    if chars.get(i) == Some(&',') {
        i += 1;
        digits(&mut i);
    }
    (chars.get(i) == Some(&'}')).then_some(i + 1)
}

/// Literal runs that every match of the JavaScript regex `source` contains verbatim; None if it has an alternation
/// outside a group.
pub fn regex_runs(source: &str) -> Option<Vec<Vec<char>>> {
    let chars: Vec<char> = source.chars().collect();
    let mut runs: Vec<Vec<char>> = Vec::new();
    let mut run: Vec<char> = Vec::new();
    let mut literal_last = false;
    let mut at = 0;
    let mut end = |run: &mut Vec<char>| {
        if !run.is_empty() {
            runs.push(std::mem::take(run));
        }
    };
    while at < chars.len() {
        let c = chars[at];
        let quantified = match c {
            '|' | ')' => return None,
            '(' => {
                at = skip_group(&chars, at)?;
                end(&mut run);
                false
            }
            '[' => {
                at = skip_class(&chars, at)?;
                end(&mut run);
                false
            }
            '*' | '?' => {
                if literal_last {
                    run.pop();
                }
                at += 1;
                end(&mut run);
                true
            }
            '+' => {
                at += 1;
                end(&mut run);
                true
            }
            '{' => match counted_quantifier(&chars, at) {
                Some(next) => {
                    if literal_last {
                        run.pop();
                    }
                    at = next;
                    end(&mut run);
                    true
                }
                None => {
                    at += 1;
                    end(&mut run);
                    false
                }
            },
            '.' | '^' | '$' => {
                at += 1;
                end(&mut run);
                false
            }
            '\\' => {
                let escaped = *chars.get(at + 1)?;
                at += 2;
                if escaped.is_ascii_alphanumeric() {
                    end(&mut run);
                    match chars.get(at) {
                        Some('{') => at = skip_to(&chars, at, '}')?,
                        Some('<') if escaped == 'k' => at = skip_to(&chars, at, '>')?,
                        _ => {}
                    }
                    literal_last = false;
                    continue;
                }
                run.push(escaped);
                literal_last = true;
                continue;
            }
            _ => {
                run.push(c);
                at += 1;
                literal_last = true;
                continue;
            }
        };
        literal_last = false;
        if quantified && chars.get(at) == Some(&'?') {
            at += 1;
        }
    }
    end(&mut run);
    Some(runs)
}

/// Under `i` a match may differ in case from the run, so only ASCII words between ASCII separators count; under `u`,
/// also none containing `s`, since U+017F folds to it.
fn bounded_words(run: &[char], ignore_case: bool, unicode: bool) -> Vec<String> {
    let mut out = Vec::new();
    let mut at = 0;
    while at < run.len() {
        if !run[at].is_alphanumeric() {
            at += 1;
            continue;
        }
        let start = at;
        while at < run.len() && run[at].is_alphanumeric() {
            at += 1;
        }
        if start == 0 || at == run.len() {
            continue;
        }
        let word: String = run[start..at].iter().collect();
        if ignore_case
            && (!word.is_ascii()
                || !run[start - 1].is_ascii()
                || !run[at].is_ascii()
                || (unicode && word.to_ascii_lowercase().contains('s')))
        {
            continue;
        }
        out.extend(tokens(word.as_bytes()));
    }
    out
}

pub fn regex_mention_terms(source: &[u8], flags: &str) -> Option<Vec<(String, bool)>> {
    let source = std::str::from_utf8(source).ok()?;
    let (ignore_case, unicode) = (flags.contains('i'), flags.contains('u') || flags.contains('v'));
    let word = regex_runs(source)?
        .iter()
        .flat_map(|run| bounded_words(run, ignore_case, unicode))
        .max_by_key(|w| w.chars().count())?;
    let mut terms = BTreeSet::new();
    sigma_variants(word, &mut terms, false);
    Some(terms.into_iter().collect())
}

fn page(docs: (Vec<u64>, bool)) -> Js {
    let (docs, more) = docs;
    Js::Obj(vec![
        ("entries", Js::Arr(docs.into_iter().map(Js::Big).collect())),
        ("more", Js::Bool(more)),
    ])
}

pub struct MentionName {
    pub text: Vec<u8>,
    pub regex_flags: Option<String>,
}

pub fn mention_candidates(
    view: &View,
    book: u64,
    names: &[MentionName],
    mut after: Option<u64>,
    limit: usize,
) -> Result<Js, StoreError> {
    let mut terms = BTreeSet::new();
    for name in names {
        let found = match &name.regex_flags {
            Some(flags) => regex_mention_terms(&name.text, flags),
            None => mention_terms(&name.text),
        };
        let Some(found) = found else {
            return Ok(Js::Null);
        };
        terms.extend(found);
    }
    let terms: Vec<(String, bool)> = terms.into_iter().collect();
    let mask = 1u64 << CONTENT_FIELD;
    let check = unreadable::any_found(view)?;
    loop {
        let (mut docs, more) = docs_with_terms(view, Scope::book(book), &terms, mask, after, limit)?;
        after = docs.last().copied();
        if check {
            let mut counting = Vec::with_capacity(docs.len());
            for doc in docs {
                if place(view, doc)?.is_some() {
                    counting.push(doc);
                }
            }
            docs = counting;
        }
        // The next page starts after the last one given.
        if !docs.is_empty() || !more {
            return Ok(page((docs, more)));
        }
    }
}

pub fn entry_texts(view: &View, book: u64, entries: &[u64]) -> Result<Js, StoreError> {
    let content = FieldRef::Code(super::entry_label::CONTENT);
    let texts = super::damage::each(view.log, entries, &|places| {
        places
            .iter()
            .map(|&place| {
                let Some(p) = place_in(view, book, place)? else { return Ok(Js::Null) };
                Ok(Js::Text(text_value(view, p.entry, &content)?.unwrap_or_default()))
            })
            .collect()
    })?;
    let given = texts.into_iter().map(|text| match text {
        BatchItem::Read(v) | BatchItem::Unverified(v) => Ok(v),
        BatchItem::Damaged { id, file, offset } => {
            let entry = place_in(view, book, id)?.map_or(id, |p| p.entry);
            Ok(super::damage::damaged_js(entry, file, offset))
        }
    });
    Ok(Js::Arr(given.collect::<Result<_, StoreError>>()?))
}

pub fn stats(view: &View, book: u64, entries: &[u64]) -> Result<Js, StoreError> {
    let b = book_stat(view, book)?;
    let mut list = Vec::with_capacity(entries.len());
    for &e in entries {
        let s = match place_in(view, book, e)? {
            Some(p) => placed_stat(view, &p)?,
            None => Stat::default(),
        };
        list.push(Js::Obj(vec![
            ("entry", Js::Big(e)),
            ("bytes", Js::Num(s.bytes as f64)),
            ("hash", Js::Big(s.hash as u64)),
        ]));
    }
    Ok(Js::Obj(vec![
        ("bytes", Js::Num(b.bytes as f64)),
        ("hash", Js::Big(b.hash as u64)),
        ("entries", Js::Num(b.entries as f64)),
        ("of", Js::Arr(list)),
    ]))
}
