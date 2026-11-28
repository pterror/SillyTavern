//! What a change was computed from. A writer that computes a change from a value it read names that value's version
//! as the change's basis; the commit is applied only while each basis is still the version of what it names, and
//! answers `StoreError::Conflict` otherwise, writing nothing, for the writer to compute the change again from the
//! value as it is. An edit (an offset into bytes) means nothing against bytes it wasn't computed from, so each
//! `textEdit`, `histEdit` and `draftEdit` must name its basis.
//!
//! A version is a log position that changes whenever the value does and is never taken again, so two states never
//! share one. A cleaning that moves a value's records gives the same value a new version.

use super::StoreError;
use super::chat::message_loc;
use super::derive::View;
use super::kinds::{Head, Owner, field, key, parse_loc, parse_pos};
use crate::log::format::{FieldRef, Record, Space, Ty, Value};

/// What a basis is the version of
#[derive(Debug, Clone, PartialEq)]
pub enum Based {
    /// An entity: all its values, places and parts. Its version is the position of its newest change, 0 for one with
    /// none, as entity reads give it.
    Entity(u64),
    /// One field of a message
    MessageField(u64, FieldRef),
    /// The draft kept after an owner
    Draft(super::drafts::Owner),
}

/// A change's basis: the version of what it changes as the writer read it, `None` when it was absent
#[derive(Debug, Clone, PartialEq)]
pub struct Basis {
    pub of: Based,
    pub version: Option<u64>,
}

/// A basis that is no longer the version of what it names, and that version
#[derive(Debug, Clone, PartialEq)]
pub struct Stale {
    pub basis: Basis,
    pub now: Option<u64>,
}

impl std::fmt::Display for Stale {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "{:?} was computed from version {:?}, and is at {:?}",
            self.basis.of, self.basis.version, self.now
        )
    }
}

const EDITS: [&str; 3] = ["textEdit", "histEdit", "draftEdit"];

impl Based {
    /// What a basis given with `rec` is the version of; `None` for a kind that changes no value a basis can name
    pub fn of(rec: &Record) -> Result<Option<Based>, StoreError> {
        if matches!(rec.kind.name, "draftValue" | "draftEdit") {
            return super::drafts::Owner::of(rec).map(|o| Some(Based::Draft(o)));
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

/// The version of a text head: the position of the record that last made its value
pub(super) fn head_version(view: &View, edit_key: impl FnOnce(u64) -> Vec<u8>, head: &Head) -> Result<u64, StoreError> {
    if head.edits() == 0 {
        return Ok(head.full.pos);
    }
    let b = view
        .get(&edit_key(head.edits()))?
        .ok_or_else(|| StoreError::Entry("a text head names an edit that isn't there".into()))?;
    Ok(parse_loc(&b)?.pos)
}

/// The version of a message's field as it is: `None` when the message or the field isn't there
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

/// The version of what `of` names, as it is in `view`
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

/// Refuses `records` when an edit among them names no basis, and answers a conflict when a basis is no longer the
/// version of what it names. `view` is the store as the commit finds it, before any of its own records.
pub fn check(view: &View, records: &[Record], bases: &[Basis]) -> Result<(), StoreError> {
    for rec in records {
        if !EDITS.contains(&rec.kind.name) {
            continue;
        }
        let of = Based::of(rec)?.expect("an edit changes a value a basis names");
        if !bases.iter().any(|b| b.of == of) {
            return Err(StoreError::Rejected(format!(
                "a {} of {of:?} names no basis: an edit applies only to the value it was computed from",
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

/// The bases of `records`' edits as `view` has their versions: a test's edits computed from the store as it is
#[cfg(test)]
pub fn current(view: &View, records: &[Record]) -> Result<Vec<Basis>, StoreError> {
    let mut out = Vec::new();
    for rec in records.iter().filter(|r| EDITS.contains(&r.kind.name)) {
        let of = Based::of(rec)?.expect("an edit changes a value a basis names");
        out.push(Basis { version: version(view, &of)?, of });
    }
    Ok(out)
}
