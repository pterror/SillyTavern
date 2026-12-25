//! Message identity, and an index from each list (a parent's replies, or a tree's openings) to its messages by
//! identity.
//!
//! Identity covers: whether the user wrote it, the speaker (by name where that is no character), text, recorded tool calls,
//! its name, picture, tags and favorite mark, and what it holds by key, with a lorebook link compared by the book it
//! resolves to through forwards (`books::resolve`), never by name. Two messages with equal identity are the same message.
//!
//! Each listed message has exactly one entry, `BY_IDENTITY (tree, parent + 1 or 0 at the root, crc32c, length,
//! message)`, pointed to by `ENTRY message`. A message in no list (root of a subtree being deleted) has none. Every
//! record that can change a message's identity or list rewrites the entry in its own derivation (`Indexed`).
use std::collections::{BTreeMap, HashMap};

use super::StoreError;
use super::chat::{self, Speaker, APPEND_FLAGS, APPEND_OWNER, FLAG_EXTRA, FLAG_IS_USER, FLAG_MES};
use super::chat_query::Js;
use super::derive::{Deriver, Layer, Loc, Out, View};
use super::kinds::{self, Owner, bytes, field, id, key, parse_loc, varints};
use super::{books, state};
use crate::keyspace::val::{get_u64, put_u64};
use crate::log::format::{FieldRef, Record, Value};

pub const BY_IDENTITY: u64 = 440;
pub(super) const ENTRY: u64 = 441;

const TOOL_INVOCATIONS: u64 = 83;
/// `META.described` in src/chat-codec.js
const DESCRIBED: u64 = 26;

/// Message fields whose JSON values feed the identity.
const WATCHED: [u64; 7] =
    [chat::MES, chat::IS_USER, chat::NAME, chat::FLAGS, chat::SPEAKER, TOOL_INVOCATIONS, DESCRIBED];

/// Identity inputs: `flags`, `speaker` and `name` from the messageAppend, the text, JSON values of `WATCHED` fields, and
/// what it holds (`state::holding`); of several with one key, the last counts.
#[derive(Clone)]
pub struct Parts {
    pub flags: u64,
    pub speaker: Speaker,
    pub name: Option<Vec<u8>>,
    pub text: Option<Vec<u8>>,
    pub values: Vec<(u64, Vec<u8>)>,
    pub holding:Vec<(FieldRef, Option<Vec<u8>>)>,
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

/// Identity bytes: equal exactly when two messages are the same message. Must match `decodeMessage` in
/// src/chat-codec.js: a user message has `is_user` true; an absent or null text reads as "";
/// tool calls are read only from an object `extra`, and anything there but an array reads as none.
pub fn identity(view: &View, p: &Parts) -> Result<Vec<u8>, StoreError> {
    let flags = p.value(chat::FLAGS).and_then(json_uint).unwrap_or(p.flags);
    let state_of = |shift: u32| (flags >> shift) & 3;
    let mut out = Vec::new();
    let user = match state_of(FLAG_IS_USER) {
        1 => true,
        3 => p.value(chat::IS_USER) == Some(b"true"),
        _ => false,
    };
    out.push(if user { b'u' } else { b'c' });
    let speaker = match p.value(chat::SPEAKER) {
        Some(j) => chat::parse_speaker(j).unwrap_or(p.speaker),
        None => p.speaker,
    };
    match speaker {
        Speaker::Character(c) => {
            out.push(1);
            put_u64(&mut out, c);
        }
        Speaker::Nobody | Speaker::Unknown => {
            out.push(if speaker == Speaker::Nobody { 0 } else { 2 });
            match (p.value(chat::NAME), &p.name) {
                (Some(j), _) => {
                    out.push(b'j');
                    part(&mut out, j);
                }
                (None, Some(n)) => {
                    out.push(b't');
                    part(&mut out, n);
                }
                (None, None) => out.push(0),
            }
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
    part(&mut out, p.value(DESCRIBED).unwrap_or_default());
    let by_key: BTreeMap<Vec<u8>, &Option<Vec<u8>>> = p
        .holding
        .iter()
        .map(|(k, value)| {
            let mut name = Vec::new();
            match k {
                FieldRef::Code(c) => {
                    name.push(b'n');
                    put_u64(&mut name, *c);
                }
                FieldRef::Key(k) => {
                    name.push(b'k');
                    part(&mut name, k);
                }
            }
            (name, value)
        })
        .collect();
    for (name, value) in by_key {
        out.extend(name);
        let link = value.as_deref().and_then(state::link_target);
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

/// `(tree, parent, identity inputs)` of stored message `m`.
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
        speaker: chat::speaker_in(&rec)?,
        name: match &rec.values[chat::APPEND_NAME] {
            Value::Text(n) => Some(n.clone()),
            _ => None,
        },
        text: kinds::text_value_of(view, h, &FieldRef::Code(chat::MES))?,
        values,
        holding: state::holding(view, m)?,
    };
    Ok(Some((id(&rec, APPEND_OWNER), parent, parts)))
}

fn list_prefix(tree: u64, parent: Option<u64>, identity: &[u8]) -> Vec<u8> {
    let mut k = key::ids(BY_IDENTITY, tree, parent.map_or(0, |p| p + 1));
    put_u64(&mut k, u64::from(crc32c::crc32c(identity)));
    put_u64(&mut k, identity.len() as u64);
    k
}

/// `BY_IDENTITY` key for `m` as currently stored.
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

/// Call when `m` leaves its list or is deleted.
pub fn removed(view: &View, out: &mut Out, m: u64) -> Result<(), StoreError> {
    set_entry(view, out, m, None)
}

/// Call when `m` comes into a list other than by a record `Indexed` wraps.
pub fn listed(view: &View, out: &mut Out, m: u64) -> Result<(), StoreError> {
    set_entry(view, out, m, entry_of(view, m)?)
}

/// Messages in `tree` under `parent` (the openings if `None`) with this identity.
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

/// A stored message, or one given by its parts. `changes_of` is the stored message being edited: what it holds comes
/// before `parts.holding`, and what describes it is kept unless the parts have their own.
#[derive(Clone)]
pub enum Probe {
    Message(u64),
    Content { parts: Parts, changes_of: Option<u64> },
}

/// Each probe's identity; null for a missing stored message.
pub fn identities(view: &View, probes: Vec<Probe>) -> Result<Js, StoreError> {
    let mut out = Vec::with_capacity(probes.len());
    for p in probes {
        let parts = match p {
            Probe::Message(m) => stored(view, m)?.map(|(_, _, parts)| parts),
            Probe::Content { mut parts, changes_of } => {
                parts.values.retain(|(c, _)| WATCHED.contains(c));
                if let Some((_, _, was)) = changes_of.map(|m| stored(view, m)).transpose()?.flatten() {
                    parts.holding.splice(0..0, was.holding);
                    if parts.value(DESCRIBED).is_none() {
                        parts.values.extend(was.values.into_iter().filter(|(c, _)| *c == DESCRIBED));
                    }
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

/// Messages whose identity or list `rec` can change, and whether it places them in a list.
fn touched(rec: &Record, view: &View) -> Result<(Vec<u64>, bool), StoreError> {
    Ok(match rec.kind.name {
        "messageAppend" | "messageParent" => (vec![id(rec, 0)], true),
        "messageTime" if watched(field(rec, 1)) => (vec![id(rec, 0)], false),
        "textValue" | "textEdit" | "jsonValue" | "valueDelete" => match Owner::of(rec, 0) {
            Owner::Message(m) if watched(field(rec, 1)) => (vec![m], false),
            _ => (Vec::new(), false),
        },
        "stateChange" | "stateCleared" => match rec.values[1] {
            Value::Sel(1, m) => (vec![m], false),
            _ => (Vec::new(), false),
        },
        "stateRevert" | "stateUnset" => {
            let of = if rec.kind.name == "stateRevert" { id(rec, 1) } else { id(rec, 0) };
            match state::reverted(view, of)? {
                Some((_, _, state::Hang::Message(m))) => (vec![m], false),
                _ => (Vec::new(), false),
            }
        }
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

/// Wraps a deriver to maintain the identity index: after the inner deriver runs, each message `touched` by the record
/// gets its entry rewritten from the resulting state.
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
            visited: view.visited,
        };
        out.entries.extend(own.entries);
        for m in ms {
            if rec.kind.name == "messageParent" && super::hidden_lines::is_line(&after, m)? {
                continue;
            }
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
