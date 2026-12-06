//! A message's identity, and an index from each parent's (or tree root's) list to its messages by identity.
//!
//! A message's identity is what it stores that makes it the message it is: its author (for a user's message the
//! persona it was sent as, for any other the character it is spoken as), its text, the tool calls it records, and the
//! state changes it makes in the order it makes them, a lorebook link among them by the book it reaches through
//! forwards (`books::resolve`), never by a name. Two messages with one identity are the same message.
//!
//! Every message in a list has one entry, `BY_IDENTITY (tree, parent + 1 or 0 at the root, crc32c, length, message)`,
//! and `ENTRY message` names it. A message out of every list (the root of a subtree being deleted) has none. Each
//! record that can change a message's identity or list rewrites its entry in its own derivation (`Indexed`).
use std::collections::{BTreeMap, HashMap};

use super::StoreError;
use super::chat::{self, APPEND_FLAGS, APPEND_OWNER, FLAG_EXTRA, FLAG_IS_USER, FLAG_MES};
use super::chat_query::Js;
use super::derive::{Deriver, Layer, Loc, Out, View};
use super::kinds::{self, Owner, bytes, field, id, key, parse_loc, varints};
use super::{books, order, state};
use crate::keyspace::val::{get_u64, put_u64};
use crate::log::format::{FieldRef, Record, Value};

pub const BY_IDENTITY: u64 = 440;
pub(super) const ENTRY: u64 = 441;
pub(super) const BUILD_CURSOR: u64 = 442;

const PERSONA: u64 = 15;
const SPEAKER: u64 = 18;
const TOOL_INVOCATIONS: u64 = 83;

/// The message fields whose JSON values an identity reads
const WATCHED: [u64; 6] = [chat::MES, chat::IS_USER, PERSONA, chat::FLAGS, SPEAKER, TOOL_INVOCATIONS];

/// What a message stores that its identity reads: the flags and speaker its messageAppend has, its text, the JSON
/// values of the `WATCHED` fields it has, and the changes it makes (`state::produced`)
pub struct Parts {
    pub flags: u64,
    pub speaker: Option<u64>,
    pub text: Option<Vec<u8>>,
    pub values: Vec<(u64, Vec<u8>)>,
    pub produced: Vec<(FieldRef, Option<Vec<u8>>)>,
}

impl Parts {
    fn value(&self, code: u64) -> Option<&[u8]> {
        self.values.iter().find(|(c, _)| *c == code).map(|(_, j)| j.as_slice())
    }
}

pub fn watched(f: &FieldRef) -> bool {
    matches!(f, FieldRef::Code(c) if WATCHED.contains(c))
}

fn json_uint(j: &[u8]) -> Option<u64> {
    std::str::from_utf8(j).ok()?.trim_matches('"').parse().ok()
}

fn part(out: &mut Vec<u8>, b: &[u8]) {
    out.extend(varints(&[b.len() as u64]));
    out.extend_from_slice(b);
}

/// A message's identity, as bytes two messages share exactly when they are the same message. Read as the message
/// decodes (`decodeMessage` in src/chat-codec.js): a user's message is one with `is_user` true; a persona that isn't a
/// string, and a text that is absent or null, read as the empty string; tool calls are read only from an object
/// `extra`, and anything there but an array reads as none.
pub fn identity(view: &View, p: &Parts) -> Result<Vec<u8>, StoreError> {
    let flags = p.value(chat::FLAGS).and_then(json_uint).unwrap_or(p.flags);
    let state_of = |shift: u32| (flags >> shift) & 3;
    let mut out = Vec::new();
    let user = match state_of(FLAG_IS_USER) {
        1 => true,
        3 => p.value(chat::IS_USER) == Some(b"true"),
        _ => false,
    };
    if user {
        out.push(b'u');
        part(&mut out, p.value(PERSONA).filter(|j| j.first() == Some(&b'"')).unwrap_or(b"\"\""));
    } else {
        out.push(b'c');
        let speaker = match p.value(SPEAKER) {
            Some(j) => json_uint(j),
            None => p.speaker,
        };
        match speaker {
            Some(s) => {
                out.push(1);
                put_u64(&mut out, s);
            }
            None => out.push(0),
        }
    }
    match (state_of(FLAG_MES), p.value(chat::MES)) {
        (0, _) => {
            out.push(b't');
            part(&mut out, p.text.as_deref().unwrap_or_default());
        }
        (2, Some(j)) if j != b"null" => {
            out.push(b'j');
            part(&mut out, j);
        }
        _ => {
            out.push(b't');
            part(&mut out, b"");
        }
    }
    let calls = match state_of(FLAG_EXTRA) {
        0 => p.value(TOOL_INVOCATIONS).filter(|j| j.first() == Some(&b'[')),
        _ => None,
    };
    part(&mut out, calls.unwrap_or(b"[]"));
    for (k, value) in &p.produced {
        match k {
            FieldRef::Code(c) => {
                out.push(b'n');
                put_u64(&mut out, *c);
            }
            FieldRef::Key(k) => {
                out.push(b'k');
                part(&mut out, k);
            }
        }
        let link = match (k, value) {
            (FieldRef::Key(k), Some(v)) if k == state::WORLD_INFO => state::link_target(v),
            _ => None,
        };
        match (value, link) {
            (_, Some(book)) => {
                out.push(2);
                put_u64(&mut out, books::resolve(view, book)?);
            }
            (Some(v), None) => {
                out.push(1);
                part(&mut out, v);
            }
            (None, None) => out.push(0),
        }
    }
    Ok(out)
}

/// Message `m` as stored: its tree, its parent, and what its identity reads
fn stored(view: &View, m: u64) -> Result<Option<(u64, Option<u64>, Parts)>, StoreError> {
    let Some((l, parent)) = chat::message_entry(view, m)? else {
        return Ok(None);
    };
    let (rec, _) = view.record(l.pos)?;
    let h = Owner::Message(m);
    let keys: Vec<Vec<u8>> = WATCHED.iter().map(|c| h.value_key(&FieldRef::Code(*c))).collect();
    let mut values = Vec::new();
    for (c, b) in WATCHED.iter().zip(view.get_many(&keys)?) {
        if let Some(b) = b {
            let (r, _) = view.record(parse_loc(&b)?.pos)?;
            values.push((*c, bytes(&r, 2).to_vec()));
        }
    }
    let parts = Parts {
        flags: id(&rec, APPEND_FLAGS),
        speaker: chat::opt_id(&rec, 3),
        text: kinds::text_value_of(view, h, &FieldRef::Code(chat::MES))?,
        values,
        produced: state::produced(view, m)?,
    };
    Ok(Some((id(&rec, APPEND_OWNER), parent, parts)))
}

fn list_prefix(tree: u64, parent: Option<u64>, identity: &[u8]) -> Vec<u8> {
    let mut k = key::ids(BY_IDENTITY, tree, parent.map_or(0, |p| p + 1));
    put_u64(&mut k, u64::from(crc32c::crc32c(identity)));
    put_u64(&mut k, identity.len() as u64);
    k
}

/// The entry message `m` has as stored
fn entry_of(view: &View, m: u64) -> Result<Option<Vec<u8>>, StoreError> {
    let Some((tree, parent, parts)) = stored(view, m)? else {
        return Ok(None);
    };
    let mut k = list_prefix(tree, parent, &identity(view, &parts)?);
    put_u64(&mut k, m);
    Ok(Some(k))
}

fn set_entry(view: &View, out: &mut Out, m: u64, entry: Option<Vec<u8>>) -> Result<(), StoreError> {
    let reverse = key::id(ENTRY, m);
    let old = view.get(&reverse)?;
    if old == entry {
        return Ok(());
    }
    if let Some(o) = old {
        out.del(o);
    }
    match entry {
        Some(e) => {
            out.put(e.clone(), Vec::new());
            out.put(reverse, e);
        }
        None => out.del(reverse),
    }
    Ok(())
}

/// Message `m` leaves its list, or is deleted
pub fn removed(view: &View, out: &mut Out, m: u64) -> Result<(), StoreError> {
    set_entry(view, out, m, None)
}

/// The messages in tree `tree` under `parent` (its openings when none) with this identity
pub fn same(view: &View, tree: u64, parent: Option<u64>, identity: &[u8]) -> Result<Vec<u64>, StoreError> {
    let p = list_prefix(tree, parent, identity);
    let mut found = Vec::new();
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let m = get_u64(&k, &mut p.len()).ok_or_else(|| StoreError::Entry("an identity key doesn't decode".into()))?;
        if let Some((_, _, parts)) = stored(view, m)?
            && self::identity(view, &parts)? == identity
        {
            found.push(m);
        }
    }
    Ok(found)
}

/// A message to find the identity of: a stored one, or one given by its parts, after the changes stored message
/// `changes_of` makes when given (an edit of it)
pub enum Probe {
    Message(u64),
    Content { parts: Parts, changes_of: Option<u64> },
}

/// Each probe's identity; null for a stored message that isn't there
pub fn identities(view: &View, probes: Vec<Probe>) -> Result<Js, StoreError> {
    let mut out = Vec::with_capacity(probes.len());
    for p in probes {
        let parts = match p {
            Probe::Message(m) => stored(view, m)?.map(|(_, _, parts)| parts),
            Probe::Content { mut parts, changes_of } => {
                parts.values.retain(|(c, _)| WATCHED.contains(c));
                if let Some(m) = changes_of {
                    let mut produced = state::produced(view, m)?;
                    produced.append(&mut parts.produced);
                    parts.produced = produced;
                }
                Some(parts)
            }
        };
        out.push(match parts {
            Some(parts) => Js::Bytes(identity(view, &parts)?),
            None => Js::Null,
        });
    }
    Ok(Js::Arr(out))
}

/// The messages whose identity or list record `rec` can change, and whether it places them in a list
fn touched(rec: &Record, view: &View) -> Result<(Vec<u64>, bool), StoreError> {
    Ok(match rec.kind.name {
        "messageAppend" | "messageParent" => (vec![id(rec, 0)], true),
        "messageTime" if watched(field(rec, 1)) => (vec![id(rec, 0)], false),
        "textValue" | "textEdit" | "jsonValue" | "valueDelete" => match Owner::of(rec, 0) {
            Owner::Message(m) if watched(field(rec, 1)) => (vec![m], false),
            _ => (Vec::new(), false),
        },
        "stateChange" | "stateCleared" => match rec.values[1] {
            Value::Sel(1, m) if state::is_produced(rec) => (vec![m], false),
            _ => (Vec::new(), false),
        },
        "bookForward" => {
            let mut ms = Vec::new();
            for b in books::resolving_as(view, id(rec, 0))? {
                for m in state::linking_messages(view, b)? {
                    if !ms.contains(&m) {
                        ms.push(m);
                    }
                }
            }
            (ms, false)
        }
        _ => (Vec::new(), false),
    })
}

/// A deriver whose records keep the identity index: after `0` derives a record, each message it touched (`touched`)
/// has the entry the record leaves it, read with the record and what it derived.
pub struct Indexed(pub &'static dyn Deriver);

impl Deriver for Indexed {
    fn prepare(&self, rec: Record, view: &View) -> Result<Record, StoreError> {
        self.0.prepare(rec, view)
    }

    fn expand(&self, rec: Record, view: &View) -> Result<Vec<Record>, StoreError> {
        self.0.expand(rec, view)
    }

    fn prepares(&self) -> bool {
        self.0.prepares()
    }

    fn partition(&self, rec: &Record) -> u64 {
        self.0.partition(rec)
    }

    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (ms, places) = touched(rec, view)?;
        if ms.is_empty() {
            return self.0.derive(rec, at, view, out);
        }
        let mut own = Out::default();
        self.0.derive(rec, at, view, &mut own)?;
        let mut local = BTreeMap::new();
        for (k, v) in &own.entries {
            super::derive::apply(&mut local, k.clone(), v.clone());
        }
        let pending = HashMap::from([(at.pos, (rec.clone(), at.len))]);
        let mut layers = vec![Layer::Sorted(&local)];
        layers.extend(view.layers.iter().copied());
        let mut pend = vec![&pending];
        pend.extend(view.pending.iter().copied());
        let after = View {
            layers,
            pending: pend,
            staged: view.staged,
            bulk: view.bulk,
            ks: view.ks,
            snap: view.snap,
            log: view.log,
            memo: view.memo,
        };
        out.entries.extend(own.entries);
        for m in ms {
            if places || after.get(&key::id(ENTRY, m))?.is_some() {
                set_entry(&after, out, m, entry_of(&after, m)?)?;
            }
        }
        Ok(())
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        self.0.is_live(rec, pos, view)
    }

    fn repoint(&self, rec: &Record, from: u64, to: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        self.0.repoint(rec, from, to, view, out)
    }
}

/// Builds the index of a store from before it, `batch` messages a step; true while there are more. The cursor it
/// keeps makes the build resumable, and it runs at open, before the store serves.
pub fn build_step(view: &View, out: &mut Out, batch: usize) -> Result<bool, StoreError> {
    let cursor_key = key::of(BUILD_CURSOR);
    let messages = key::of(key::MESSAGE);
    let start = match view.get(&cursor_key)? {
        Some(c) if c == [0] => return Ok(false),
        Some(c) => c,
        None => messages.clone(),
    };
    let page = view.scan(&start, &key::prefix_end(&messages), batch)?;
    for (k, _) in &page {
        let m = get_u64(k, &mut messages.len()).ok_or_else(|| StoreError::Entry("a message key doesn't decode".into()))?;
        let listed = order::contains(view, chat::list_of(view, m)?, m)?;
        set_entry(view, out, m, if listed { entry_of(view, m)? } else { None })?;
    }
    if page.len() == batch {
        let mut next = page.last().expect("a full page").0.clone();
        next.push(0);
        out.put(cursor_key, next);
        Ok(true)
    } else {
        out.put(cursor_key, vec![0]);
        Ok(false)
    }
}
