//! What points of a history state: changes, each giving one key a value (or none), at a message or at the start.
//!
//! What applies at a point is, for each key, the nearest change above it that isn't reverted; at one point the latest.
//! `BY_KEY` lists a history's changes by key, so reading them costs by the changes to the keys asked for, not by the
//! messages between.

use std::collections::{BTreeMap, HashMap};

use super::StoreError;
use super::chat::{opt_id, require_message};
use super::derive::{Deriver, Loc, Out, View};
use super::kinds::{dead, field, id, key, loc_bytes, parse_loc, parse_varints, varints};
use super::message_files;
use super::sessions;
use crate::keyspace::val::{get_bytes, get_u64, put_bytes, put_u64};
use crate::log::format::{FieldRef, Record, Value};

pub const AUTHOR_USER: u64 = 0;
pub const AUTHOR_SCRIPT: u64 = 1;
pub const AUTHOR_MODEL: u64 = 2;
pub const AUTHOR_RULE: u64 = 3;
pub const AUTHOR_MIGRATION: u64 = 4;
/// Author bit: the change is part of its message.
pub const PRODUCED: u64 = 16;

pub const CHANGE: u64 = 150;
pub const STATE_AT: u64 = 151;
pub const REVERTED_BY: u64 = 152;
pub const NEXT_CHANGE: u64 = 153;
pub const CHAT_BOOK: u64 = 193;
/// (history, key, point, change); point is 0 for the start, else the message + 1
pub const BY_KEY: u64 = 89;

pub const LINK_MARK: u8 = 0x01;

/// The lorebook a change links, whatever its key.
pub fn linked_book(rec: &Record) -> Result<Option<u64>, StoreError> {
    let Value::Text(t) = &rec.values[7] else {
        return Ok(None);
    };
    if !t.starts_with(&[LINK_MARK]) {
        return Ok(None);
    }
    link_target(t).map(Some).ok_or_else(|| {
        StoreError::Rejected(
            "bad lorebook link: expected 0x01, decimal book id, optional space and name"
                .into(),
        )
    })
}

/// Book id of a well-formed lorebook link.
pub fn link_target(value: &[u8]) -> Option<u64> {
    let rest = value.strip_prefix(&[LINK_MARK])?;
    let digits = rest.split(|c| *c == b' ').next().unwrap_or_default();
    let canonical = !digits.is_empty()
        && digits.iter().all(u8::is_ascii_digit)
        && (digits.len() == 1 || digits[0] != b'0');
    canonical
        .then(|| std::str::from_utf8(digits).ok()?.parse::<u64>().ok())
        .flatten()
}

fn chat_book_key(book: u64, c: u64) -> Vec<u8> {
    key::ids(CHAT_BOOK, book, c)
}

fn unlink(out: &mut Out, hang_value: &[u8], c: u64) -> Result<(), StoreError> {
    if !hang_value.is_empty() {
        out.del(chat_book_key(super::library::parse_uvarint(hang_value)?, c));
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Hang {
    /// A history's start
    Tree(u64),
    Message(u64),
}

impl Hang {
    fn point(self) -> u64 {
        match self {
            Hang::Tree(_) => 0,
            Hang::Message(m) => m + 1,
        }
    }

    pub(super) fn of(rec: &Record) -> Hang {
        match rec.values[1] {
            Value::Sel(1, m) => Hang::Message(m),
            Value::Sel(_, t) => Hang::Tree(t),
            _ => unreachable!("checked by Record::new"),
        }
    }

    fn which(self) -> u64 {
        match self {
            Hang::Tree(_) => 0,
            Hang::Message(_) => 1,
        }
    }

    fn id(self) -> u64 {
        match self {
            Hang::Tree(t) | Hang::Message(t) => t,
        }
    }

    fn prefix(self) -> Vec<u8> {
        let mut k = key::of(STATE_AT);
        match self {
            Hang::Tree(t) => {
                put_u64(&mut k, 0);
                put_u64(&mut k, t);
            }
            Hang::Message(m) => {
                put_u64(&mut k, 1);
                put_u64(&mut k, m);
            }
        }
        k
    }

    fn key(self, c: u64) -> Vec<u8> {
        let mut k = self.prefix();
        put_u64(&mut k, c);
        k
    }
}

fn put_field(k: &mut Vec<u8>, f: &FieldRef) {
    match f {
        FieldRef::Code(c) => {
            k.push(1);
            put_u64(k, *c);
        }
        FieldRef::Key(b) => {
            k.push(2);
            put_bytes(k, b);
        }
    }
}

fn get_field(k: &[u8], at: &mut usize) -> Option<FieldRef> {
    *at += 1;
    match k.get(*at - 1)? {
        1 => get_u64(k, at).map(FieldRef::Code),
        2 => get_bytes(k, at).map(FieldRef::Key),
        _ => None,
    }
}

fn of_key(tree: u64, f: &FieldRef) -> Vec<u8> {
    let mut k = key::id(BY_KEY, tree);
    put_field(&mut k, f);
    k
}

fn by_key(tree: u64, f: &FieldRef, hang: Hang, c: u64) -> Vec<u8> {
    let mut k = of_key(tree, f);
    put_u64(&mut k, hang.point());
    put_u64(&mut k, c);
    k
}

/// `(history, key, point)` of a `BY_KEY` entry, and its change.
pub(super) fn parse_by_key(k: &[u8]) -> Result<(u64, FieldRef, Hang, u64), StoreError> {
    let mut at = key::of(BY_KEY).len();
    let mut read = || -> Option<_> {
        let tree = get_u64(k, &mut at)?;
        let f = get_field(k, &mut at)?;
        let point = get_u64(k, &mut at)?;
        let hang = point.checked_sub(1).map_or(Hang::Tree(tree), Hang::Message);
        Some((tree, f, hang, get_u64(k, &mut at)?))
    };
    read().ok_or_else(|| StoreError::Entry("a state key doesn't decode".into()))
}

/// The value `rec` sets; None if it sets none.
pub fn value_text(rec: &Record) -> Option<&[u8]> {
    match rec.values.get(VALUE) {
        Some(Value::Text(t)) if rec.kind.name == "stateChange" => Some(t),
        _ => None,
    }
}

pub fn change_loc(view: &View, c: u64) -> Result<Option<Loc>, StoreError> {
    view.get_numbered(&key::id(CHANGE, c), c, &key::of(NEXT_CHANGE))?
        .map(|b| parse_loc(&b))
        .transpose()
}

fn live_change(view: &View, c: u64, pos: u64) -> Result<bool, StoreError> {
    Ok(change_loc(view, c)?.is_some_and(|l| l.pos == pos))
}

fn repoint_change(
    view: &View,
    out: &mut Out,
    c: u64,
    from: u64,
    to: Loc,
) -> Result<(), StoreError> {
    if live_change(view, c, from)? {
        out.put(key::id(CHANGE, c), loc_bytes(to));
    }
    Ok(())
}

fn check_author(author: u64, bits: u64) -> Result<(), StoreError> {
    if author & !bits > AUTHOR_MIGRATION {
        return Err(StoreError::Rejected(format!("no author kind {author}")));
    }
    Ok(())
}

fn new_id(view: &View, c: u64) -> Result<(), StoreError> {
    if change_loc(view, c)?.is_some() {
        return Err(StoreError::Rejected(format!("change {c} exists")));
    }
    Ok(())
}

pub struct StateChange;

impl Deriver for StateChange {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let c = id(rec, 0);
        new_id(view, c)?;
        let author = id(rec, 3);
        check_author(author, PRODUCED)?;
        let hang = Hang::of(rec);
        if author & PRODUCED != 0 && matches!(hang, Hang::Tree(_)) {
            return Err(StoreError::Rejected(
                "a produced change can't hang on a history's start".into(),
            ));
        }
        let tree = match hang {
            Hang::Message(m) => {
                let (_, r) = require_message(view, m)?;
                let owner = super::kinds::id(&r, super::chat::APPEND_OWNER);
                super::prune::reject_doomed(view, owner, m)?;
                super::chat::shape_add(out, m, super::chat::SHAPE_EXTRA);
                owner
            }
            Hang::Tree(t) => {
                super::library::require_history(view, t)?;
                t
            }
        };
        sessions::check_actor(view, opt_id(rec, 8), opt_id(rec, 9))?;
        out.put(key::id(CHANGE, c), loc_bytes(at));
        out.put(by_key(tree, field(rec, 6), hang, c), Vec::new());
        match linked_book(rec)? {
            Some(b) => {
                if !view.is_bulk() && !super::books::is_linkable(view, b)? {
                    return Err(StoreError::Rejected(format!("no book {b}")));
                }
                out.put(hang.key(c), super::library::uvarint(b));
                out.put(chat_book_key(b, c), varints(&[tree, hang.which(), hang.id()]));
            }
            None => out.put(hang.key(c), Vec::new()),
        }
        if let Some(value) = value_text(rec) {
            message_files::text_written(out, message_files::Text::Change(c), value);
        }
        out.max(key::of(NEXT_CHANGE), c + 1);
        Ok(())
    }

    fn partition(&self, rec: &Record) -> u64 {
        id(rec, 0)
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        live_change(view, id(rec, 0), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        repoint_change(view, out, id(rec, 0), from, to)
    }
}

pub struct StateRevert;

impl Deriver for StateRevert {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (c, target) = (id(rec, 0), id(rec, 1));
        new_id(view, c)?;
        check_author(id(rec, 3), 0)?;
        let is_state = match change_loc(view, target)? {
            Some(l) => matches!(
                view.record(l.pos)?.0.kind.name,
                "stateChange" | "stateCleared" | "stateRevert"
            ),
            None => false,
        };
        if !is_state {
            return Err(StoreError::Rejected(format!("no change {target}")));
        }
        sessions::check_actor(view, opt_id(rec, 5), opt_id(rec, 6))?;
        out.put(key::id(CHANGE, c), loc_bytes(at));
        out.put(key::ids(REVERTED_BY, target, c), Vec::new());
        out.max(key::of(NEXT_CHANGE), c + 1);
        Ok(())
    }

    fn partition(&self, rec: &Record) -> u64 {
        id(rec, 0)
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        live_change(view, id(rec, 0), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        repoint_change(view, out, id(rec, 0), from, to)
    }
}

const COPIED: [usize; 8] = [1, 2, 3, 4, 5, 6, 8, 9];
const VALUE: usize = 7;

fn changed_record(view: &View, c: u64) -> Result<(Loc, Record), StoreError> {
    let no_value = || StoreError::Rejected(format!("change {c} holds no value to unset"));
    let l = change_loc(view, c)?.ok_or_else(no_value)?;
    let (r, _) = view.record(l.pos)?;
    if r.kind.name != "stateChange" || !matches!(r.values[VALUE], Value::Text(_)) {
        return Err(no_value());
    }
    Ok((l, r))
}

pub struct StateUnset;

impl Deriver for StateUnset {
    fn prepares(&self) -> bool {
        true
    }

    fn prepare(&self, rec: Record, view: &View) -> Result<Record, StoreError> {
        let c = id(&rec, 0);
        let (_, was) = changed_record(view, c)?;
        let mut values = was.values.clone();
        values[VALUE] = Value::Absent;
        if !matches!(rec.values[1], Value::Absent) && rec.values[1] != was.values[1] {
            return Err(StoreError::Rejected(format!(
                "change {c} hangs elsewhere"
            )));
        }
        Record::new(
            crate::log::format::kind_by_name("stateCleared").expect("stateCleared kind"),
            values,
        )
        .map_err(|e| StoreError::Rejected(e.to_string()))
    }

    fn derive(&self, _: &Record, _: Loc, _: &View, _: &mut Out) -> Result<(), StoreError> {
        Err(StoreError::Rejected(
            "stateUnset is logged as stateCleared".into(),
        ))
    }

    fn is_live(&self, _: &Record, _: u64, _: &View) -> Result<bool, StoreError> {
        Ok(false)
    }

    fn repoint(&self, _: &Record, _: u64, _: Loc, _: &View, _: &mut Out) -> Result<(), StoreError> {
        Ok(())
    }
}

pub struct StateCleared;

impl Deriver for StateCleared {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let c = id(rec, 0);
        let (l, was) = changed_record(view, c)?;
        if COPIED.iter().any(|i| rec.values[*i] != was.values[*i])
            || !matches!(rec.values[VALUE], Value::Absent)
        {
            return Err(StoreError::Rejected(format!(
                "stateCleared must be change {c} unchanged except for its value"
            )));
        }
        dead(out, l);
        out.put(key::id(CHANGE, c), loc_bytes(at));
        let hang = Hang::of(rec);
        // Written again for `lines::after`, which watches it.
        out.put(by_key(tree_at(view, hang)?, field(rec, 6), hang, c), Vec::new());
        if let Some(b) = linked_book(&was)? {
            out.put(hang.key(c), Vec::new());
            out.del(chat_book_key(b, c));
        }
        Ok(())
    }

    fn partition(&self, rec: &Record) -> u64 {
        id(rec, 0)
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        live_change(view, id(rec, 0), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        repoint_change(view, out, id(rec, 0), from, to)
    }
}

pub fn chat_links_page(
    view: &View,
    book: u64,
    after: Option<u64>,
    limit: usize,
) -> Result<super::chat_query::Js, StoreError> {
    use super::chat_query::Js;
    let prefix = key::id(CHAT_BOOK, book);
    let start = match after {
        Some(a) => chat_book_key(book, a + 1),
        None => prefix.clone(),
    };
    let found = view.scan(&start, &key::prefix_end(&prefix), limit + 1)?;
    let more = found.len() > limit;
    let mut changes = Vec::new();
    for (k, v) in found.into_iter().take(limit) {
        let mut at = prefix.len();
        let c = get_u64(&k, &mut at)
            .ok_or_else(|| StoreError::Entry("bad chat link key".into()))?;
        let [tree, which, hang] = parse_varints::<3>(&v)?;
        if super::bin::is_hidden(view, tree)? || (which == 1 && super::prune::doomed(view, tree, hang)?) {
            continue;
        }
        changes.push(Js::Obj(vec![
            ("id", Js::Big(c)),
            ("tree", Js::Big(tree)),
            ("message", if which == 1 { Js::Big(hang) } else { Js::Null }),
        ]));
    }
    Ok(Js::Obj(vec![
        ("changes", Js::Arr(changes)),
        ("more", Js::Bool(more)),
    ]))
}

/// Messages whose changes link `book` directly (not via a forwarded book).
pub fn linking_messages(view: &View, book: u64) -> Result<Vec<u64>, StoreError> {
    let prefix = key::id(CHAT_BOOK, book);
    let mut out = Vec::new();
    for (_, v) in view.scan(&prefix, &key::prefix_end(&prefix), usize::MAX)? {
        let [_, which, hang] = parse_varints::<3>(&v)?;
        if which == 1 && !out.contains(&hang) {
            out.push(hang);
        }
    }
    Ok(out)
}

/// Whether a stateChange (or the stateCleared it became) is produced by its message, i.e. part of the message.
pub fn is_produced(rec: &Record) -> bool {
    id(rec, 3) & PRODUCED != 0
}

/// `(key, value)` of each change message `m` produces (`is_produced`), in order; value None once unset.
pub fn produced(view: &View, m: u64) -> Result<Vec<(FieldRef, Option<Vec<u8>>)>, StoreError> {
    let mut out = Vec::new();
    for (c, _) in changes_at(view, Hang::Message(m))? {
        let l = change_loc(view, c)?
            .ok_or_else(|| StoreError::Entry(format!("change {c} has no record")))?;
        let (r, _) = view.record(l.pos)?;
        if !is_produced(&r) {
            continue;
        }
        let value = match &r.values[VALUE] {
            Value::Text(t) => Some(t.clone()),
            _ => None,
        };
        out.push((field(&r, 6).clone(), value));
    }
    Ok(out)
}

/// `(key, value)` of each change that applies at message `m`, in order; value None once unset.
pub fn holding(view: &View, m: u64) -> Result<Vec<(FieldRef, Option<Vec<u8>>)>, StoreError> {
    let mut out = Vec::new();
    for (c, active) in changes_at(view, Hang::Message(m))? {
        if !active {
            continue;
        }
        let l = change_loc(view, c)?.ok_or_else(|| StoreError::Entry(format!("change {c} has no record")))?;
        let (r, _) = view.record(l.pos)?;
        if !matches!(r.kind.name, "stateChange" | "stateCleared") {
            continue;
        }
        let value = match &r.values[VALUE] {
            Value::Text(t) => Some(t.clone()),
            _ => None,
        };
        out.push((field(&r, 6).clone(), value));
    }
    Ok(out)
}

fn tree_at(view: &View, hang: Hang) -> Result<u64, StoreError> {
    match hang {
        Hang::Tree(t) => Ok(t),
        Hang::Message(m) => super::chat::owner_of(view, m),
    }
}

/// Everything stated at `hang` in history `tree` goes.
pub fn hang_deleted(view: &View, out: &mut Out, tree: u64, hang: Hang) -> Result<(), StoreError> {
    let p = hang.prefix();
    for (k, v) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let mut at = p.len();
        let c = get_u64(&k, &mut at)
            .ok_or_else(|| StoreError::Entry("bad state key".into()))?;
        unlink(out, &v, c)?;
        if let Some(l) = change_loc(view, c)? {
            out.del(by_key(tree, field(&view.record(l.pos)?.0, 6), hang, c));
        }
        change_deleted(view, out, c)?;
        out.del(k);
    }
    Ok(())
}

fn change_deleted(view: &View, out: &mut Out, c: u64) -> Result<(), StoreError> {
    message_files::change_deleted(view, out, c)?;
    if let Some(l) = change_loc(view, c)? {
        dead(out, l);
    }
    out.del(key::id(CHANGE, c));
    let p = key::id(REVERTED_BY, c);
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let mut at = p.len();
        let r = get_u64(&k, &mut at)
            .ok_or_else(|| StoreError::Entry("bad revert key".into()))?;
        change_deleted(view, out, r)?;
        out.del(k);
    }
    Ok(())
}

pub fn active(view: &View, c: u64) -> Result<bool, StoreError> {
    let p = key::id(REVERTED_BY, c);
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let mut at = p.len();
        let r = get_u64(&k, &mut at)
            .ok_or_else(|| StoreError::Entry("bad revert key".into()))?;
        if active(view, r)? {
            return Ok(false);
        }
    }
    Ok(true)
}

#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub key: FieldRef,
    pub json: Vec<u8>,
}

/// What applies at `at` (None: the start) of `tree`, by key.
pub fn state_at(view: &View, tree: u64, at: Option<u64>) -> Result<Vec<Entry>, StoreError> {
    Ok(stated(view, tree, at, &Wanted::All, false)?
        .into_iter()
        .filter_map(|s| Some(Entry { key: s.key, json: s.json? }))
        .collect())
}

#[derive(Debug, Clone)]
pub enum Wanted {
    All,
    /// Keys that are strings starting with these bytes
    Prefix(Vec<u8>),
    Keys(Vec<FieldRef>),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Stated {
    pub key: FieldRef,
    /// None where the change unsets the key
    pub json: Option<Vec<u8>>,
    pub change: u64,
    pub hang: Hang,
}

/// A key with more changes than this in its history is looked for from the point up first: what replies change is found
/// within a few messages.
const FEW: usize = 256;
/// Where in history `tree` keys starting with `prefix` are changed, reverted changes included.
pub fn points(view: &View, tree: u64, prefix: &[u8]) -> Result<Vec<Hang>, StoreError> {
    let mut p = of_key(tree, &FieldRef::Key(prefix.to_vec()));
    p.truncate(p.len() - 2);
    view.scan(&p, &key::prefix_end(&p), usize::MAX)?.iter().map(|(k, _)| Ok(parse_by_key(k)?.2)).collect()
}

/// How far up to look for such a key before reading all its changes.
const NEAR: usize = 1024;

/// The changes above `at` to the keys `wanted`, by key: the one that applies, or with `every` all that aren't reverted,
/// nearest first. They come in the order of the keys, or by `stated_in_order` with the nearest of any key first.
pub fn stated(view: &View, tree: u64, at: Option<u64>, wanted: &Wanted, every: bool) -> Result<Vec<Stated>, StoreError> {
    let at = standing(view, tree, at)?;
    let mut out: BTreeMap<Vec<u8>, Vec<Stated>> = BTreeMap::new();
    let mut found: BTreeMap<Vec<u8>, (FieldRef, Vec<(Hang, u64)>)> = BTreeMap::new();
    let p = key::id(BY_KEY, tree);
    let mut take = |rows: Vec<(Vec<u8>, Vec<u8>)>| -> Result<(), StoreError> {
        for (k, _) in rows {
            let (_, f, hang, c) = parse_by_key(&k)?;
            let name = of_key(tree, &f);
            found.entry(name).or_insert_with(|| (f, Vec::new())).1.push((hang, c));
        }
        Ok(())
    };
    match wanted {
        Wanted::All => take(view.scan(&p, &key::prefix_end(&p), usize::MAX)?)?,
        Wanted::Prefix(prefix) => {
            let mut p = of_key(tree, &FieldRef::Key(prefix.clone()));
            p.truncate(p.len() - 2);
            take(view.scan(&p, &key::prefix_end(&p), usize::MAX)?)?;
        }
        Wanted::Keys(keys) => {
            for f in keys {
                let p = of_key(tree, f);
                let end = key::prefix_end(&p);
                let limit = if every { usize::MAX } else { FEW };
                let mut rows = view.scan(&p, &end, limit)?;
                if rows.len() == limit {
                    if let Some(s) = near(view, tree, at, f)? {
                        out.insert(p, vec![s]);
                        continue;
                    }
                    rows = view.scan(&p, &end, usize::MAX)?;
                }
                take(rows)?;
            }
        }
    }
    let points = found.values().flat_map(|(_, cs)| cs.iter().filter_map(|(h, _)| match h {
        Hang::Message(m) => Some(*m),
        Hang::Tree(_) => None,
    }));
    let above = on_line(view, tree, at, points)?;
    for (name, (f, mut cs)) in found {
        let far = |h: &Hang| match h {
            Hang::Message(m) => above.get(m).copied(),
            Hang::Tree(_) => Some(usize::MAX),
        };
        cs.retain(|(h, _)| far(h).is_some());
        cs.sort_by_key(|(h, c)| (far(h), std::cmp::Reverse(*c)));
        let mut list = Vec::new();
        for (hang, c) in cs {
            if let Some(s) = active_change(view, &f, hang, c)? {
                list.push(s);
                if !every {
                    break;
                }
            }
        }
        out.insert(name, list);
    }
    Ok(out.into_values().flatten().collect())
}

/// `stated`, the nearest first whatever the key, and at one point the last change first.
pub fn stated_in_order(view: &View, tree: u64, at: Option<u64>, wanted: &Wanted, every: bool) -> Result<Vec<Stated>, StoreError> {
    let mut list = stated(view, tree, at, wanted, every)?;
    let points = list.iter().filter_map(|s| match s.hang {
        Hang::Message(m) => Some(m),
        Hang::Tree(_) => None,
    });
    let above = on_line(view, tree, standing(view, tree, at)?, points)?;
    list.sort_by_key(|s| {
        let far = match &s.hang {
            Hang::Message(m) => above.get(m).copied(),
            Hang::Tree(_) => None,
        };
        (far.unwrap_or(usize::MAX), std::cmp::Reverse(s.change))
    });
    Ok(list)
}

/// `at`, or what is left above it if it is being deleted.
fn standing(view: &View, tree: u64, at: Option<u64>) -> Result<Option<u64>, StoreError> {
    let Some(m) = at else { return Ok(None) };
    if super::chat::message_entry(view, m)?.is_none() {
        return Err(StoreError::Rejected(format!("no message {m}")));
    }
    if !super::hidden_lines::deleting_in(view, tree)? {
        return Ok(at);
    }
    Ok(super::chat::path_to(view, at)?.last().copied())
}

/// `(history, key, point)` of change `c`.
///
/// Of a revert, those of the change it is about, through other reverts.
pub(super) fn reverted(view: &View, mut c: u64) -> Result<Option<(u64, FieldRef, Hang)>, StoreError> {
    let rec = loop {
        let Some(l) = change_loc(view, c)? else {
            return Ok(None);
        };
        let (rec, _) = view.record(l.pos)?;
        if rec.kind.name != "stateRevert" {
            break rec;
        }
        c = id(&rec, 1);
    };
    if !matches!(rec.kind.name, "stateChange" | "stateCleared") {
        return Ok(None);
    }
    let hang = Hang::of(&rec);
    if let Hang::Message(m) = hang
        && super::chat::message_entry(view, m)?.is_none()
    {
        return Ok(None);
    }
    Ok(Some((tree_at(view, hang)?, field(&rec, 6).clone(), hang)))
}

fn active_change(view: &View, f: &FieldRef, hang: Hang, c: u64) -> Result<Option<Stated>, StoreError> {
    if !active(view, c)? {
        return Ok(None);
    }
    let l = change_loc(view, c)?.ok_or_else(|| StoreError::Entry(format!("change {c} has no record")))?;
    let json = match &view.record(l.pos)?.0.values[VALUE] {
        Value::Text(t) => Some(t.clone()),
        _ => None,
    };
    Ok(Some(Stated { key: f.clone(), json, change: c, hang }))
}

/// The active change to `f` at `hang` that applies there.
pub(super) fn stated_at(view: &View, tree: u64, f: &FieldRef, hang: Hang) -> Result<Option<Stated>, StoreError> {
    let mut p = of_key(tree, f);
    put_u64(&mut p, hang.point());
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)?.into_iter().rev() {
        if let Some(s) = active_change(view, f, hang, parse_by_key(&k)?.3)? {
            return Ok(Some(s));
        }
    }
    Ok(None)
}

fn near(view: &View, tree: u64, at: Option<u64>, f: &FieldRef) -> Result<Option<Stated>, StoreError> {
    let mut cur = at;
    for _ in 0..NEAR {
        let hang = cur.map_or(Hang::Tree(tree), Hang::Message);
        if let Some(s) = stated_at(view, tree, f, hang)? {
            return Ok(Some(s));
        }
        let Some(m) = cur else { break };
        cur = super::chat::message_entry(view, m)?.and_then(|(_, p)| p);
    }
    Ok(None)
}

/// Which of `points` are `at` or above it, each with how far up it is compared to the others.
pub(super) fn on_line(
    view: &View,
    tree: u64,
    at: Option<u64>,
    points: impl Iterator<Item = u64>,
) -> Result<HashMap<u64, usize>, StoreError> {
    let mut ms: Vec<u64> = points.collect();
    ms.sort_unstable();
    ms.dedup();
    let mut out = HashMap::new();
    let Some(at) = at.filter(|_| !ms.is_empty()) else {
        return Ok(out);
    };
    if sessions::depths_pending(view, tree)? {
        let mut cur = Some(at);
        while let Some(m) = cur {
            if ms.binary_search(&m).is_ok() {
                out.insert(m, out.len());
            }
            cur = super::chat::message_entry(view, m)?.and_then(|(_, p)| p);
        }
        return Ok(out);
    }
    let missing = |m: u64| StoreError::Entry(format!("message {m} has no depth"));
    let mut deep = Vec::with_capacity(ms.len());
    for (m, d) in ms.iter().zip(sessions::depths_of(view, &ms)?) {
        deep.push((d.ok_or_else(|| missing(*m))?, *m));
    }
    deep.sort_unstable_by(|a, b| b.cmp(a));
    let (mut d, mut jump) = sessions::depth_jump(view, at)?.ok_or_else(|| missing(at))?;
    let (mut cur, mut reads) = (at, 0);
    for (depth, m) in deep {
        if depth > d {
            continue;
        }
        (cur, jump) = sessions::climb(view, cur, d, jump, depth, &mut reads)?.ok_or_else(|| missing(m))?;
        d = depth;
        if cur == m {
            out.insert(m, out.len());
        }
    }
    Ok(out)
}

pub fn changes_at(view: &View, hang: Hang) -> Result<Vec<(u64, bool)>, StoreError> {
    let p = hang.prefix();
    let mut out = Vec::new();
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let mut at = p.len();
        let c = get_u64(&k, &mut at)
            .ok_or_else(|| StoreError::Entry("bad state key".into()))?;
        out.push((c, active(view, c)?));
    }
    Ok(out)
}

static STATE_CHANGE: super::identity::Indexed = super::identity::Indexed(&StateChange);
static STATE_REVERT: super::identity::Indexed = super::identity::Indexed(&StateRevert);
static STATE_UNSET: super::identity::Indexed = super::identity::Indexed(&StateUnset);
static STATE_CLEARED: super::identity::Indexed = super::identity::Indexed(&StateCleared);

pub fn deriver(kind: &str) -> Option<&'static dyn Deriver> {
    Some(match kind {
        "stateChange" => &STATE_CHANGE,
        "stateRevert" => &STATE_REVERT,
        "stateUnset" => &STATE_UNSET,
        "stateCleared" => &STATE_CLEARED,
        _ => return None,
    })
}
