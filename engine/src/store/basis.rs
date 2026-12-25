//! Optimistic concurrency for commits. With each change a writer sends a `Basis`: the version of the value it computed
//! the change from. `check` applies the commit only if every basis is still current; otherwise it returns
//! `StoreError::Conflict` and writes nothing, and the writer recomputes. `textEdit`, `histEdit` and `draftEdit` must
//! carry a basis, since a byte offset is meaningless against bytes it wasn't computed from.
//!
//! A version is a log position: it changes whenever the value does and is never reused. Cleaning that moves a value's
//! records gives it a new version.

use super::StoreError;
use super::chat::message_loc;
use super::derive::View;
use super::kinds::{Head, Owner, field, key, parse_loc, parse_pos};
use crate::log::format::{FieldRef, Record, Space, Ty, Value};

#[derive(Debug, Clone, PartialEq)]
pub enum Based {
    /// Covers all of the entity's values, places and parts. Version: position of its newest change, 0 if none (as
    /// entity reads report it).
    Entity(u64),
    MessageField(u64, FieldRef),
    Draft(super::drafts::Owner),
}

/// `version` is what the writer read; `None` if the value was absent.
#[derive(Debug, Clone, PartialEq)]
pub struct Basis {
    pub of: Based,
    pub version: Option<u64>,
}

/// A basis that is no longer current; `now` is the current version.
#[derive(Debug, Clone, PartialEq)]
pub struct Stale {
    pub basis: Basis,
    pub now: Option<u64>,
}

impl std::fmt::Display for Stale {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "{:?}: basis version {:?}, current {:?}",
            self.basis.of, self.basis.version, self.now
        )
    }
}

const EDITS: [&str; 3] = ["textEdit", "histEdit", "draftEdit"];

impl Based {
    /// `None` for a record kind that changes nothing a basis can name.
    pub fn of(rec: &Record) -> Result<Option<Based>, StoreError> {
        if matches!(rec.kind.name, "draftValue" | "draftEdit") {
            return super::drafts::Owner::of(rec).map(|o| Some(Based::Draft(o)));
        }
        if rec.kind.name == "entryCopy" {
            return Ok(Some(Based::Entity(super::kinds::id(rec, 1))));
        }
        let Some(first) = rec.kind.slots.first() else {
            return Ok(None);
        };
        let field_at_1 = rec.kind.slots.get(1).is_some_and(|s| s.ty == Ty::Field);
        Ok(match (first.ty, &rec.values[0]) {
            (Ty::Id(Space::Entity), Value::Id(e)) => Some(Based::Entity(*e)),
            (Ty::Sel(_), Value::Sel(_, _)) if first.name == "entity" => match Owner::of(rec, 0) {
                Owner::Entity(e) => Some(Based::Entity(e)),
                Owner::Message(m) if field_at_1 => Some(Based::MessageField(m, field(rec, 1).clone())),
                Owner::Message(_) => None,
            },
            (Ty::Id(Space::Message), Value::Id(m)) if field_at_1 => {
                Some(Based::MessageField(*m, field(rec, 1).clone()))
            }
            _ => None,
        })
    }
}

/// Position of the record that last set the head's value.
pub(super) fn head_version(view: &View, edit_key: impl FnOnce(u64) -> Vec<u8>, head: &Head) -> Result<u64, StoreError> {
    if head.edits() == 0 {
        return Ok(head.full.pos);
    }
    let b = view
        .get(&edit_key(head.edits()))?
        .ok_or_else(|| StoreError::Entry("text head names a missing edit".into()))?;
    Ok(parse_loc(&b)?.pos)
}

/// `None` if the message or the field is missing.
pub fn message_field_version(view: &View, m: u64, f: &FieldRef) -> Result<Option<u64>, StoreError> {
    if message_loc(view, m)?.is_none() {
        return Ok(None);
    }
    let h = Owner::Message(m);
    if let Some(head) = Head::get(view, h, f)? {
        return head_version(view, |n| h.edit_key(f, n), &head).map(Some);
    }
    for structure in [key::MSG_VALUE, key::MSG_TIME] {
        if let Some(b) = view.get(&key::field(structure, m, f))? {
            return Ok(Some(parse_loc(&b)?.pos));
        }
    }
    Ok(None)
}

pub fn version(view: &View, of: &Based) -> Result<Option<u64>, StoreError> {
    match of {
        Based::Entity(e) => match view.get(&key::id(key::VERSION, *e))? {
            Some(b) => parse_pos(&b).map(Some),
            None => Ok(super::library::entity_info(view, *e)?.map(|_| 0)),
        },
        Based::MessageField(m, f) => message_field_version(view, *m, f),
        Based::Draft(o) => super::drafts::version(view, *o),
    }
}

/// Rejects an edit in `records` that has no basis; returns `Conflict` for a stale basis. `view` must not yet include
/// the commit's own records.
pub fn check(view: &View, records: &[Record], bases: &[Basis]) -> Result<(), StoreError> {
    for rec in records {
        if !EDITS.contains(&rec.kind.name) {
            continue;
        }
        let of = Based::of(rec)?.expect("edit kinds have a basis target");
        if !bases.iter().any(|b| b.of == of) {
            return Err(StoreError::Rejected(format!(
                "{} of {of:?} names no basis",
                rec.kind.name
            )));
        }
    }
    for b in bases {
        let now = version(view, &b.of)?;
        if now != b.version {
            return Err(StoreError::Conflict(Stale {
                basis: b.clone(),
                now,
            }));
        }
    }
    Ok(())
}

/// Bases for `records`' edits at their current versions in `view`.
#[cfg(any(test, feature = "measure"))]
pub fn current(view: &View, records: &[Record]) -> Result<Vec<Basis>, StoreError> {
    let mut out = Vec::new();
    for rec in records.iter().filter(|r| EDITS.contains(&r.kind.name)) {
        let of = Based::of(rec)?.expect("edit kinds have a basis target");
        out.push(Basis { version: version(view, &of)?, of });
    }
    Ok(out)
}
