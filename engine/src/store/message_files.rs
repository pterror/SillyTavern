//! The files of messages (attachments, media), so that one that nothing uses any more is found without reading
//! everything. What is in the recycle bin still uses its files.
//!
//! The values of messages name files in whole strings, which are indexed. Anywhere else a path is somewhere in a text,
//! where its end can't be told: `MENTIONS` only knows which texts to look into.

use super::StoreError;
use super::chat;
use super::chat_query::Js;
use super::damage::readable;
use super::derive::{Out, View};
use super::kinds::{self, Cur, Owner, bytes, key, parse_loc};
use super::library::{field_of_key, parse_uvarint, uvarint};
use super::drafts;
use super::prune;
use super::relations::json_strings;
use super::sessions;
use super::state::{self, Hang};
use crate::keyspace::val::{get_bytes, get_u64, put_bytes, put_u64};
use crate::log::format::FieldRef;

/// (history, message, field) → the files named there
const NAMED_IN: u64 = 274;
/// (file, message, field) → history
const NAMED_BY: u64 = 275;
/// A `Text` that had a path of a file in it when it was written. Changing it doesn't take the entry away.
const MENTIONS: u64 = 276;

const PLACES: [&[u8]; 2] = [b"user/images/", b"user/files/"];

const OF_ENTITY: u64 = 0;
const OF_MESSAGE: u64 = 1;
const OF_CHANGE: u64 = 2;

#[derive(Clone, Copy)]
pub enum Text<'a> {
    Entity(u64, &'a FieldRef),
    Message(u64, &'a FieldRef),
    /// The value of a `stateChange`
    Change(u64),
}

impl Text<'_> {
    fn key(self) -> Vec<u8> {
        let (mut k, f) = match self {
            Text::Entity(e, f) => (key::ids(MENTIONS, OF_ENTITY, e), f),
            Text::Message(m, f) => (key::ids(MENTIONS, OF_MESSAGE, m), f),
            Text::Change(c) => return key::ids(MENTIONS, OF_CHANGE, c),
        };
        key::put_field(&mut k, f);
        k
    }
}

fn bad() -> StoreError {
    StoreError::Entry("a file a message names doesn't decode".into())
}

fn percent_decoded(url: &[u8]) -> Vec<u8> {
    let hex = |b: Option<&u8>| b.and_then(|b| (*b as char).to_digit(16));
    let mut out = Vec::with_capacity(url.len());
    let mut at = 0;
    while at < url.len() {
        match (url[at], hex(url.get(at + 1)), hex(url.get(at + 2))) {
            (b'%', Some(high), Some(low)) => {
                out.push((high * 16 + low) as u8);
                at += 3;
            }
            (b, ..) => {
                out.push(b);
                at += 1;
            }
        }
    }
    out
}

/// The path from the user's folder of the file `url` names, if it is one messages can have.
fn file_of(url: &[u8]) -> Option<Vec<u8>> {
    let path = percent_decoded(url.strip_prefix(b"/").unwrap_or(url));
    PLACES.iter().any(|p| path.len() > p.len() && path.starts_with(p)).then_some(path)
}

fn contains(text: &[u8], part: &[u8]) -> bool {
    text.windows(part.len()).any(|w| w == part)
}

fn has_path(text: &[u8]) -> bool {
    PLACES.iter().any(|p| contains(text, p))
}

/// The files `json` names in whole strings, and whether it has a path anywhere else.
fn files_in(json: &[u8]) -> (Vec<Vec<u8>>, bool) {
    // Most values have none, and the escaped "/" that JSON allows isn't what `JSON.stringify` writes.
    if !has_path(json) {
        return (Vec::new(), false);
    }
    let strings = json_strings(json);
    let mut files: Vec<Vec<u8>> = strings.iter().filter_map(|s| file_of(s)).collect();
    files.sort();
    files.dedup();
    (files, strings.iter().any(|s| has_path(s) && file_of(s).is_none()))
}

fn in_key(owner: u64, m: u64, f: &FieldRef) -> Vec<u8> {
    let mut k = key::ids(NAMED_IN, owner, m);
    key::put_field(&mut k, f);
    k
}

fn by_prefix(file: &[u8]) -> Vec<u8> {
    let mut k = key::of(NAMED_BY);
    put_bytes(&mut k, file);
    k
}

fn by_key(file: &[u8], m: u64, f: &FieldRef) -> Vec<u8> {
    let mut k = by_prefix(file);
    put_u64(&mut k, m);
    key::put_field(&mut k, f);
    k
}

fn parse(b: &[u8]) -> Result<Vec<Vec<u8>>, StoreError> {
    let mut at = 0;
    let mut files = Vec::new();
    while at < b.len() {
        files.push(get_bytes(b, &mut at).ok_or_else(bad)?);
    }
    Ok(files)
}

pub fn text_written(out: &mut Out, at: Text, text: &[u8]) {
    if has_path(text) {
        out.put(at.key(), Vec::new());
    }
}

fn mentions_gone(view: &View, out: &mut Out, prefix: &[u8]) -> Result<(), StoreError> {
    for (k, _) in view.scan(prefix, &key::prefix_end(prefix), usize::MAX)? {
        out.del(k);
    }
    Ok(())
}

pub fn entity_deleted(view: &View, out: &mut Out, e: u64) -> Result<(), StoreError> {
    mentions_gone(view, out, &key::ids(MENTIONS, OF_ENTITY, e))
}

pub fn change_deleted(view: &View, out: &mut Out, c: u64) -> Result<(), StoreError> {
    mentions_gone(view, out, &Text::Change(c).key())
}

/// Message `m` gets value `json` in field `f`, or none. Call before the view has it.
pub fn value_written(view: &View, out: &mut Out, m: u64, f: &FieldRef, had: bool, json: Option<&[u8]>) -> Result<(), StoreError> {
    let (files, elsewhere) = json.map(files_in).unwrap_or_default();
    if elsewhere {
        out.put(Text::Message(m, f).key(), Vec::new());
    }
    if !had && files.is_empty() {
        return Ok(());
    }
    let owner = sessions::tree_of(view, m)?;
    let k = in_key(owner, m, f);
    if had && let Some(b) = view.get(&k)? {
        for file in parse(&b)? {
            out.del(by_key(&file, m, f));
        }
        out.del(k.clone());
    }
    if !files.is_empty() {
        let mut named = Vec::new();
        for file in &files {
            put_bytes(&mut named, file);
            out.put(by_key(file, m, f), uvarint(owner));
        }
        out.put(k, named);
    }
    Ok(())
}

pub fn message_deleted(view: &View, out: &mut Out, m: u64, owner: u64) -> Result<(), StoreError> {
    let p = key::ids(NAMED_IN, owner, m);
    for (k, v) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        for file in parse(&v)? {
            let mut by = by_prefix(&file);
            put_u64(&mut by, m);
            by.extend_from_slice(&k[p.len()..]);
            out.del(by);
        }
        out.del(k);
    }
    mentions_gone(view, out, &key::ids(MENTIONS, OF_MESSAGE, m))
}

/// The files that messages of `histories` name, and those of the lines that start with `messages`.
pub fn named(view: &View, histories: &[u64], messages: &[u64]) -> Result<Js, StoreError> {
    let mut files = std::collections::BTreeSet::new();
    let mut within = |owner: u64, line: Option<u64>| -> Result<(), StoreError> {
        let p = key::id(NAMED_IN, owner);
        for (k, v) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
            let m = get_u64(&k, &mut p.len()).ok_or_else(bad)?;
            if line.map_or(Ok(true), |line| prune::under(view, owner, line, m))? {
                files.extend(parse(&v)?);
            }
        }
        Ok(())
    };
    for h in histories {
        within(*h, None)?;
    }
    for m in messages {
        if chat::message_loc(view, *m)?.is_some() {
            within(sessions::tree_of(view, *m)?, Some(*m))?;
        }
    }
    Ok(Js::Arr(files.into_iter().map(Js::Text).collect()))
}

/// Whether message `m` of history `owner` is being deleted for good.
fn leaving(view: &View, owner: u64, m: u64) -> Result<bool, StoreError> {
    for r in prune::roots(view, owner)? {
        if prune::under(view, owner, r, m)? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn named_by_value(view: &View, file: &[u8]) -> Result<bool, StoreError> {
    let p = by_prefix(file);
    for (k, v) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let m = get_u64(&k, &mut p.len()).ok_or_else(bad)?;
        if !leaving(view, parse_uvarint(&v)?, m)? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// What the text at `k` in `MENTIONS` is now; None if it is gone or being deleted for good.
fn text_now(view: &View, k: &[u8]) -> Result<Option<Vec<u8>>, StoreError> {
    let mut at = key::of(MENTIONS).len();
    let kind = get_u64(k, &mut at).ok_or_else(bad)?;
    let id = get_u64(k, &mut at.clone()).ok_or_else(bad)?;
    match kind {
        OF_ENTITY => {
            let f = field_of_key(k, at)?;
            match Cur::get(view, id, &f)? {
                Some(Cur::Text(_)) => kinds::text_value(view, id, &f),
                Some(_) => super::history::json_value(view, id, &f),
                None => Ok(None),
            }
        }
        OF_MESSAGE if leaving(view, sessions::tree_of(view, id)?, id)? => Ok(None),
        OF_MESSAGE => {
            let (h, f) = (Owner::Message(id), field_of_key(k, at)?);
            match view.get(&h.value_key(&f))? {
                Some(l) => Ok(Some(bytes(&view.record(parse_loc(&l)?.pos)?.0, 2).to_vec())),
                None => kinds::text_value_of(view, h, &f),
            }
        }
        _ => {
            let Some(l) = state::change_loc(view, id)? else {
                return Ok(None);
            };
            let (r, _) = view.record(l.pos)?;
            match Hang::of(&r) {
                Hang::Message(m) if leaving(view, sessions::tree_of(view, m)?, m)? => Ok(None),
                _ => Ok(state::value_text(&r).map(<[u8]>::to_vec)),
            }
        }
    }
}

fn draft_now(view: &View, o: drafts::Owner) -> Result<Option<Vec<u8>>, StoreError> {
    match o {
        drafts::Owner::Message(m) if leaving(view, sessions::tree_of(view, m)?, m)? => Ok(None),
        _ => drafts::draft(view, o),
    }
}

/// Moves those of `open` that `text` names to `still`; all of them if it is damaged, since it may name any.
fn look_into(
    view: &View,
    text: impl FnOnce() -> Result<Option<Vec<u8>>, StoreError>,
    still: &mut Vec<Vec<u8>>,
    open: &mut Vec<Vec<u8>>,
) -> Result<(), StoreError> {
    match readable(view.log, text)? {
        None => still.append(open),
        Some(None) => {}
        Some(Some(text)) => {
            let decoded = percent_decoded(&text);
            still.extend(open.extract_if(.., |file| contains(&text, file) || contains(&decoded, file)));
        }
    }
    Ok(())
}

/// Those of `files` that something names which isn't being deleted for good. Drafts aren't in `MENTIONS`, since there
/// are few of them.
pub fn still_named(view: &View, files: &[Vec<u8>]) -> Result<Js, StoreError> {
    let (mut still, mut open) = (Vec::new(), Vec::new());
    for file in files {
        if named_by_value(view, file)? {
            still.push(file.clone());
        } else {
            open.push(file.clone());
        }
    }
    if !open.is_empty() {
        let p = key::of(MENTIONS);
        for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
            look_into(view, || text_now(view, &k), &mut still, &mut open)?;
            if open.is_empty() {
                break;
            }
        }
    }
    if !open.is_empty() {
        for o in drafts::owners(view)? {
            look_into(view, || draft_now(view, o), &mut still, &mut open)?;
        }
    }
    Ok(Js::Arr(files.iter().filter(|f| still.contains(f)).cloned().map(Js::Text).collect()))
}
