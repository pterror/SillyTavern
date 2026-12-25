//! Relations between places of a lorebook, from a source to a target.
//!
//! Which relations a source has is the JSON value of its `RELATIONS_FIELD`. The relations of one kind to one target are
//! an ordered list of their sources (`order::List::relations`), which only `relationPlace` rearranges; a new one goes
//! last. Those that aren't in use, because the source or the target is gone, stay in the list without being counted, so
//! they come back where they were.
use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range;

use super::StoreError;
use super::background::Picking;
use super::books::EntryKey;
use super::places::{self, Place, place_in};
use super::chat::opt_id;
use super::chat_query::Js;
use super::commit_checks;
use super::damage::readable;
use super::derive::{Deriver, Loc, Out, View};
use super::kinds::{Head, Owner, dead, id, key, text_value};
use super::order::{self, List, Where};
use super::world_order_tree::{self as tree, CountSlot, LayeredWrites, OrderKey, ReadDerived, Tree};
use crate::keyspace::val::{counter_value, get_u64, max_value, put_u64};
use crate::log::format::{FieldRef, Record, Value};

pub const RELATIONS_OF_ENTRY: u64 = 228;
/// (book, kind, target): the targets with a relation of the kind in use
pub const TARGETS_IN_USE_BY_KIND: u64 = 229;
pub const DELETION_IN_PROGRESS: u64 = 232;
pub const RESTORE_IN_PROGRESS: u64 = 233;
pub const RETAINED_RELATIONS_BY_TARGET: u64 = 234;
pub const KINDS_BEING_MERGED: u64 = 235;
/// (book, kind, target, source)
pub const RETAINED_RELATIONS_BY_KIND: u64 = 236;
pub const RELATIONS_OF_DELETED_ENTRIES_BY_KIND: u64 = 237;
pub const KIND_MERGE_RECORDS_DUE: u64 = 238;

pub const RELATIONS_FIELD: &[u8] = b"\x01relations";
pub const RELATION_KIND_FIELD_PREFIX: &[u8] = b"\x01relationKind:";
pub const RELATION_KIND_MERGE_FIELD_PREFIX: &[u8] = b"\x01relationKindMergingInto:";

pub fn is_relations_field(field: &FieldRef) -> bool {
    matches!(field, FieldRef::Key(stored_key) if stored_key.as_slice() == RELATIONS_FIELD)
}

pub fn relations_field() -> FieldRef {
    FieldRef::Key(RELATIONS_FIELD.to_vec())
}

pub fn relation_kind_field(kind: u64) -> FieldRef {
    let mut stored_key = RELATION_KIND_FIELD_PREFIX.to_vec();
    stored_key.extend_from_slice(kind.to_string().as_bytes());
    FieldRef::Key(stored_key)
}

pub fn relation_kind_merge_field(kind: u64) -> FieldRef {
    let mut stored_key = RELATION_KIND_MERGE_FIELD_PREFIX.to_vec();
    stored_key.extend_from_slice(kind.to_string().as_bytes());
    FieldRef::Key(stored_key)
}

pub fn kind_of_relation_kind_merge_field(field: &FieldRef) -> Option<u64> {
    let FieldRef::Key(field_name) = field else {
        return None;
    };
    whole_id(field_name.strip_prefix(RELATION_KIND_MERGE_FIELD_PREFIX)?)
}

pub fn merge_target_of_text(text: &[u8]) -> Option<u64> {
    whole_id(text)
}

pub fn kind_of_relation_kind_field(field: &FieldRef) -> Option<u64> {
    let FieldRef::Key(field_name) = field else {
        return None;
    };
    let digits = field_name.strip_prefix(RELATION_KIND_FIELD_PREFIX)?;
    whole_id(digits)
}

fn whole_id(digits: &[u8]) -> Option<u64> {
    let canonical = !digits.is_empty()
        && digits.len() <= 16
        && digits.iter().all(u8::is_ascii_digit)
        && digits[0] != b'0';
    canonical
        .then(|| std::str::from_utf8(digits).ok()?.parse::<u64>().ok())
        .flatten()
        .filter(|count| *count <= MAX_SAFE)
}

const MAX_SAFE: u64 = (1 << 53) - 1;

pub fn relation_kind_name(
    view: &View,
    book: u64,
    kind: u64,
) -> Result<Option<Vec<u8>>, StoreError> {
    text_value(view, book, &relation_kind_field(kind))
}

/// Whether the book defines `kind`, even if its name can't be read.
pub fn has_relation_kind(view: &View, book: u64, kind: u64) -> Result<bool, StoreError> {
    Ok(Head::get(view, Owner::Entity(book), &relation_kind_field(kind))?.is_some())
}

fn corrupt(why: &str) -> StoreError {
    StoreError::Entry(format!("relations: {why}"))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Relation {
    pub weak: bool,
    /// Its JSON, with members the engine doesn't know.
    pub item: Vec<u8>,
}

pub type RelationSet = BTreeMap<(u64, u64), Relation>;

pub fn order_tree_space(book: u64) -> Tree {
    let mut space = Vec::new();
    put_u64(&mut space, book);
    Tree::new(&tree::WORLD_ORDER, space)
}

fn targets_in_use_prefix(book: u64, kind: u64) -> Vec<u8> {
    let mut stored_key = key::id(TARGETS_IN_USE_BY_KIND, book);
    put_u64(&mut stored_key, kind);
    stored_key
}

fn target_in_use_key(book: u64, kind: u64, target: u64) -> Vec<u8> {
    let mut stored_key = targets_in_use_prefix(book, kind);
    put_u64(&mut stored_key, target);
    stored_key
}

/// The target after `after` that sources not deleted themselves have a relation of `kind` to, in use or retained.
fn next_target_of_kind(
    reader: &impl ReadDerived,
    book: u64,
    kind: u64,
    after: Option<u64>,
) -> Result<Option<u64>, StoreError> {
    let mut next: Option<u64> = None;
    for prefix in [targets_in_use_prefix(book, kind), retained_by_kind_prefix(book, kind)] {
        let mut from = prefix.clone();
        if let Some(after) = after {
            put_u64(&mut from, after);
            from = key::prefix_end(&from);
        }
        let Some((stored_key, _)) = reader.read_first_in(&from, &key::prefix_end(&prefix))? else {
            continue;
        };
        let target = get_u64(&stored_key, &mut prefix.len()).ok_or_else(|| corrupt("bad target of a kind"))?;
        next = Some(next.map_or(target, |other| other.min(target)));
    }
    Ok(next)
}

pub fn sortable_bits(number: f64) -> u64 {
    let number = if number.is_nan() {
        f64::NAN
    } else if number == 0.0 {
        0.0
    } else {
        number
    };
    let bits = number.to_bits();
    if bits >> 63 == 1 {
        !bits
    } else {
        bits | 1 << 63
    }
}

pub fn world_order_value(index: Option<f64>, own_key: &EntryKey) -> u64 {
    match (index, own_key) {
        (Some(index_value), _) => sortable_bits(index_value),
        (None, EntryKey::Int(number)) => sortable_bits(*number as f64),
        (None, EntryKey::Text(_)) => u64::MAX,
    }
}

pub fn order_key_of(p: &Place) -> OrderKey {
    tree::order_key(world_order_value(p.index, &p.key), p.id)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RelationState {
    InUse,
    RetainedWhileTargetIsDeleted,
    RetainedWhileSourceIsDeleted,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredRelation {
    pub relation: Relation,
    pub state: RelationState,
}

pub type StoredRelationSet = BTreeMap<(u64, u64), StoredRelation>;

pub const RELATION_CHANGES_PER_STEP: usize = 1000;

fn relation_of_entry_key(source: u64, kind: u64, target: u64) -> Vec<u8> {
    let mut stored_key = key::id(RELATIONS_OF_ENTRY, source);
    put_u64(&mut stored_key, kind);
    put_u64(&mut stored_key, target);
    stored_key
}

fn stored_relation_value(stored: &StoredRelation) -> Vec<u8> {
    let state_bits = match stored.state {
        RelationState::InUse => 0,
        RelationState::RetainedWhileTargetIsDeleted => 2,
        RelationState::RetainedWhileSourceIsDeleted => 4,
    };
    let mut value = vec![state_bits | u8::from(stored.relation.weak)];
    value.extend_from_slice(&stored.relation.item);
    value
}

fn stored_relation_of_value(value: &[u8]) -> Result<StoredRelation, StoreError> {
    let bad = || corrupt("bad relation value");
    let (&bits, item) = value.split_first().ok_or_else(bad)?;
    let state = match bits & !1 {
        0 => RelationState::InUse,
        2 => RelationState::RetainedWhileTargetIsDeleted,
        4 => RelationState::RetainedWhileSourceIsDeleted,
        _ => return Err(bad()),
    };
    Ok(StoredRelation {
        relation: Relation {
            weak: bits & 1 == 1,
            item: item.to_vec(),
        },
        state,
    })
}

/// Up to `limit` relations in use to `target`, as kind and source, by kind and in the order of their lists.
fn relations_in_use_targeting(
    view: &View,
    book: u64,
    target: u64,
    limit: usize,
) -> Result<Vec<(u64, u64)>, StoreError> {
    let mut found = Vec::new();
    for kind in order::relation_kinds(view, book, target)? {
        let sources = order::from_rank(view, List::relations(book, kind, target), 1, limit - found.len())?;
        found.extend(sources.into_iter().map(|source| (kind, source)));
        if found.len() == limit {
            break;
        }
    }
    Ok(found)
}

fn counter_at(reader: &impl ReadDerived, stored_key: &[u8]) -> Result<u64, StoreError> {
    match reader.read(stored_key)? {
        Some(stored) => counter_value(&stored)
            .and_then(|count| u64::try_from(count).ok())
            .ok_or_else(|| corrupt("bad relation count")),
        None => Ok(0),
    }
}

fn change_counter(writes: &mut LayeredWrites, stored_key: Vec<u8>, change: i64) -> Result<i64, StoreError> {
    let after = counter_at(writes, &stored_key)? as i64 + change;
    if after == 0 {
        writes.del(stored_key);
    } else {
        writes.add(stored_key, change);
    }
    Ok(after)
}

pub fn count_of_relations_of_kind_targeting(
    reader: &impl order::Read,
    book: u64,
    kind: u64,
    target: u64,
) -> Result<u64, StoreError> {
    order::count(reader, List::relations(book, kind, target))
}

fn first_under(reader: &impl ReadDerived, prefix: &[u8]) -> Result<Option<Vec<u8>>, StoreError> {
    Ok(reader.read_first_under(prefix)?.map(|(stored_key, _)| stored_key))
}

pub fn retained_by_target_prefix(book: u64, target: u64) -> Vec<u8> {
    let mut stored_key = key::id(RETAINED_RELATIONS_BY_TARGET, book);
    put_u64(&mut stored_key, target);
    stored_key
}

fn retained_by_target_key(book: u64, target: u64, source: u64, kind: u64) -> Vec<u8> {
    let mut stored_key = retained_by_target_prefix(book, target);
    put_u64(&mut stored_key, source);
    put_u64(&mut stored_key, kind);
    stored_key
}

pub fn retained_by_kind_prefix(book: u64, kind: u64) -> Vec<u8> {
    let mut stored_key = key::id(RETAINED_RELATIONS_BY_KIND, book);
    put_u64(&mut stored_key, kind);
    stored_key
}

fn retained_of_kind_to_prefix(book: u64, kind: u64, target: u64) -> Vec<u8> {
    let mut stored_key = retained_by_kind_prefix(book, kind);
    put_u64(&mut stored_key, target);
    stored_key
}

fn retained_by_kind_key(book: u64, kind: u64, source: u64, target: u64) -> Vec<u8> {
    let mut stored_key = retained_of_kind_to_prefix(book, kind, target);
    put_u64(&mut stored_key, source);
    stored_key
}

fn relations_of_deleted_entries_count_key(book: u64, kind: u64) -> Vec<u8> {
    let mut stored_key = key::id(RELATIONS_OF_DELETED_ENTRIES_BY_KIND, book);
    put_u64(&mut stored_key, kind);
    stored_key
}

pub fn any_relation_targets(view: &View, book: u64, target: u64) -> Result<bool, StoreError> {
    Ok(!order::relation_kinds(view, book, target)?.is_empty()
        || first_under(view, &retained_by_target_prefix(book, target))?.is_some())
}

pub fn relation_kind_retained(view: &View, book: u64, kind: u64) -> Result<bool, StoreError> {
    Ok(first_under(view, &retained_by_kind_prefix(book, kind))?.is_some()
        || counter_at(view, &relations_of_deleted_entries_count_key(book, kind))? > 0)
}

pub fn relation_kind_in_use(
    reader: &impl ReadDerived,
    book: u64,
    kind: u64,
) -> Result<bool, StoreError> {
    Ok(next_target_of_kind(reader, book, kind, None)?.is_some()
        || counter_at(reader, &relations_of_deleted_entries_count_key(book, kind))? > 0)
}

fn deletion_in_progress_key(entity: u64) -> Vec<u8> {
    key::id(DELETION_IN_PROGRESS, entity)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DeletionInProgress {
    pub book: u64,
    pub order_value: u64,
}

pub fn deletion_in_progress(
    reader: &impl ReadDerived,
    entity: u64,
) -> Result<Option<DeletionInProgress>, StoreError> {
    let Some(stored) = reader.read(&deletion_in_progress_key(entity))? else {
        return Ok(None);
    };
    let mut read_at = 0;
    let bad = || corrupt("bad deletion in progress");
    let book = get_u64(&stored, &mut read_at).ok_or_else(bad)?;
    let order_value = get_u64(&stored, &mut read_at).ok_or_else(bad)?;
    Ok(Some(DeletionInProgress { book, order_value }))
}

fn restore_in_progress_key(entity: u64) -> Vec<u8> {
    key::id(RESTORE_IN_PROGRESS, entity)
}

pub fn is_entry_of(view: &View, book: u64, entity: u64) -> Result<bool, StoreError> {
    Ok(entry_key_in(view, book, entity)?.is_some())
}

pub fn is_deleted_entry_of(view: &View, book: u64, entity: u64) -> Result<bool, StoreError> {
    super::history::is_deleted_entry_of_book(view, book, entity)
}

/// Whether a relation of `book` may name `target`: an entry of it, now or once. Of one erased for good only its id is
/// known, which no other entity gets; a bulk load refuses it, since it doesn't see whether it makes that entity elsewhere.
pub fn may_target(view: &View, book: u64, target: u64) -> Result<bool, StoreError> {
    if is_entry_of(view, book, target)? || is_deleted_entry_of(view, book, target)? {
        return Ok(true);
    }
    if view.is_bulk() {
        return Ok(false);
    }
    let next = view.get(&key::of(key::NEXT_ENTITY))?.and_then(|b| max_value(&b)).unwrap_or(0);
    Ok(target < next && super::library::entity_info(view, target)?.is_none())
}

pub fn stored_relations_of_entry(
    reader: &impl ReadDerived,
    source: u64,
) -> Result<StoredRelationSet, StoreError> {
    let prefix = key::id(RELATIONS_OF_ENTRY, source);
    let mut out = StoredRelationSet::new();
    for (stored_key, value) in reader.read_under(&prefix)? {
        let mut read_at = prefix.len();
        let bad = || corrupt("bad relation key");
        let kind = get_u64(&stored_key, &mut read_at).ok_or_else(bad)?;
        let target = get_u64(&stored_key, &mut read_at).ok_or_else(bad)?;
        out.insert((kind, target), stored_relation_of_value(&value)?);
    }
    Ok(out)
}

pub fn relations_of_entry(reader: &impl ReadDerived, source: u64) -> Result<RelationSet, StoreError> {
    Ok(stored_relations_of_entry(reader, source)?
        .into_iter()
        .map(|(pair, stored)| (pair, stored.relation))
        .collect())
}

fn stored_relation(
    reader: &impl ReadDerived,
    source: u64,
    kind: u64,
    target: u64,
) -> Result<Option<StoredRelation>, StoreError> {
    reader
        .read(&relation_of_entry_key(source, kind, target))?
        .map(|value| stored_relation_of_value(&value))
        .transpose()
}

fn targets_in_use_of_kind_where(
    view: &View,
    source: u64,
    kind: u64,
    keep: impl Fn(&StoredRelation) -> bool,
) -> Result<Vec<u64>, StoreError> {
    let mut prefix = key::id(RELATIONS_OF_ENTRY, source);
    put_u64(&mut prefix, kind);
    let mut out = Vec::new();
    for (stored_key, value) in view.scan(&prefix, &key::prefix_end(&prefix), usize::MAX)? {
        let mut read_at = prefix.len();
        let target = get_u64(&stored_key, &mut read_at)
            .ok_or_else(|| corrupt("bad relation key"))?;
        let stored = stored_relation_of_value(&value)?;
        if stored.state == RelationState::InUse && keep(&stored) {
            out.push(target);
        }
    }
    Ok(out)
}

pub fn strong_targets_in_use_of_kind(view: &View, source: u64, kind: u64) -> Result<Vec<u64>, StoreError> {
    targets_in_use_of_kind_where(view, source, kind, |stored| !stored.relation.weak)
}

pub fn targets_in_use_of_kind(view: &View, source: u64, kind: u64) -> Result<Vec<u64>, StoreError> {
    targets_in_use_of_kind_where(view, source, kind, |_| true)
}

pub fn is_in_use(
    reader: &impl ReadDerived,
    source: u64,
    kind: u64,
    target: u64,
) -> Result<bool, StoreError> {
    Ok(stored_relation(reader, source, kind, target)?.is_some_and(|stored| stored.state == RelationState::InUse))
}

pub fn strong_kinds(set: &RelationSet) -> Vec<u64> {
    let strong: BTreeSet<u64> = set
        .iter()
        .filter(|(_, relation)| !relation.weak)
        .map(|((kind, _), _)| *kind)
        .collect();
    strong.into_iter().collect()
}

pub fn strong_kinds_in_use_of_entry(view: &View, entity: u64) -> Result<BTreeSet<u64>, StoreError> {
    Ok(strong_kinds_in_use(&stored_relations_of_entry(view, entity)?))
}

fn strong_kinds_in_use(set: &StoredRelationSet) -> BTreeSet<u64> {
    set.iter()
        .filter(|(_, stored)| stored.state == RelationState::InUse && !stored.relation.weak)
        .map(|((kind, _), _)| *kind)
        .collect()
}

fn strong_relation_slots(kinds: &BTreeSet<u64>) -> Vec<CountSlot> {
    kinds.iter().map(|kind| CountSlot::StrongRelationOfKind(*kind)).collect()
}

/// `in_use`: whether the relation counts in its list; None if it isn't in there.
fn change_list(
    writes: &mut LayeredWrites,
    book: u64,
    source: u64,
    (kind, target): (u64, u64),
    was_in_use: Option<bool>,
    in_use: Option<bool>,
) -> Result<(), StoreError> {
    if was_in_use == in_use {
        return Ok(());
    }
    let list = List::relations(book, kind, target);
    let (before, after) = writes.run(|view, out| {
        let mut w = order::Writes::new(view);
        let before = order::count(&w, list)?;
        match (was_in_use, in_use) {
            (None, Some(counted)) => order::insert_as(&mut w, list, source, Where::Last, counted)?,
            (Some(_), Some(counted)) => order::set_counted(&mut w, list, source, counted)?,
            (_, None) => order::remove(&mut w, list, source)?,
        }
        let after = order::count(&w, list)?;
        w.finish(out);
        Ok((before, after))
    })?;
    if before == 0 && after > 0 {
        writes.put(target_in_use_key(book, kind, target), Vec::new());
    }
    if before == 0 || after > 0 {
        return Ok(());
    }
    writes.del(target_in_use_key(book, kind, target));
    if let Some(deleting) = deletion_in_progress(writes, target)? {
        let order_key = tree::order_key(deleting.order_value, target);
        let book_tree = order_tree_space(book);
        tree::add_slot_count(
            writes,
            &book_tree,
            &order_key,
            CountSlot::DeletedEntryPlaceholderForKind(kind),
            -1,
        )?;
        if writes.with_view(|view| order::relation_kinds(view, book, target))?.is_empty() {
            tree::remove_entry(
                writes,
                &book_tree,
                &order_key,
                &[CountSlot::DeletedWhileRelationsTargetIt],
            )?;
            writes.del(deletion_in_progress_key(target));
        }
    }
    Ok(())
}

fn put_retained_while_target_is_deleted(writes: &mut LayeredWrites, book: u64, source: u64, kind: u64, target: u64) {
    writes.put(retained_by_target_key(book, target, source, kind), Vec::new());
    writes.put(retained_by_kind_key(book, kind, source, target), Vec::new());
}

fn drop_retained_while_target_is_deleted(writes: &mut LayeredWrites, book: u64, source: u64, kind: u64, target: u64) {
    writes.del(retained_by_target_key(book, target, source, kind));
    writes.del(retained_by_kind_key(book, kind, source, target));
}

fn change_relations_of_deleted_entries(
    writes: &mut LayeredWrites,
    book: u64,
    kind: u64,
    change: i64,
) -> Result<(), StoreError> {
    let left = change_counter(writes, relations_of_deleted_entries_count_key(book, kind), change)?;
    if left == 0 {
        refresh_kind_merge_state(writes, book, kind, None, None)?;
    }
    Ok(())
}

/// The relation of `source` changes from `was` to `now`; None: there is none. A new one goes last in its list, others
/// keep their place.
fn change_stored(
    writes: &mut LayeredWrites,
    book: u64,
    source: u64,
    (kind, target): (u64, u64),
    was: Option<&StoredRelation>,
    now: Option<&StoredRelation>,
) -> Result<(), StoreError> {
    let state = |stored: Option<&StoredRelation>| stored.map(|stored| stored.state);
    let (was_state, now_state) = (state(was), state(now));
    if was_state != now_state {
        match was_state {
            Some(RelationState::RetainedWhileTargetIsDeleted) => {
                drop_retained_while_target_is_deleted(writes, book, source, kind, target)
            }
            Some(RelationState::RetainedWhileSourceIsDeleted) => {
                change_relations_of_deleted_entries(writes, book, kind, -1)?
            }
            Some(RelationState::InUse) | None => {}
        }
        let in_use = |state: Option<RelationState>| state.map(|state| state == RelationState::InUse);
        change_list(writes, book, source, (kind, target), in_use(was_state), in_use(now_state))?;
        match now_state {
            Some(RelationState::RetainedWhileTargetIsDeleted) => {
                put_retained_while_target_is_deleted(writes, book, source, kind, target)
            }
            Some(RelationState::RetainedWhileSourceIsDeleted) => {
                change_relations_of_deleted_entries(writes, book, kind, 1)?
            }
            Some(RelationState::InUse) | None => {}
        }
    }
    let stored_key = relation_of_entry_key(source, kind, target);
    match now {
        Some(now) if was != Some(now) => writes.put(stored_key, stored_relation_value(now)),
        None if was.is_some() => writes.del(stored_key),
        _ => {}
    }
    Ok(())
}

/// Changes the state of a relation whose source is in the lorebook.
fn change_state(
    writes: &mut LayeredWrites,
    book: u64,
    source: u64,
    (kind, target): (u64, u64),
    state: RelationState,
) -> Result<(), StoreError> {
    let source_relations = stored_relations_of_entry(writes, source)?;
    let Some(before) = source_relations.get(&(kind, target)) else {
        return Err(corrupt("indexed relation missing from its source"));
    };
    let after = StoredRelation {
        relation: before.relation.clone(),
        state,
    };
    change_stored(writes, book, source, (kind, target), Some(before), Some(&after))?;
    if let Some(source_place) = writes.with_view(|view| place_in(view, book, source))? {
        let mut after_relations = source_relations.clone();
        after_relations.insert((kind, target), after);
        update_strong_relation_counts(
            writes,
            book,
            &order_key_of(&source_place),
            &strong_kinds_in_use(&source_relations),
            &strong_kinds_in_use(&after_relations),
        )?;
    }
    Ok(())
}

fn update_strong_relation_counts(
    writes: &mut LayeredWrites,
    book: u64,
    order_key: &OrderKey,
    old_kinds: &BTreeSet<u64>,
    new_kinds: &BTreeSet<u64>,
) -> Result<(), StoreError> {
    let book_tree = order_tree_space(book);
    for kind in old_kinds.difference(new_kinds) {
        tree::add_slot_count(writes, &book_tree, order_key, CountSlot::StrongRelationOfKind(*kind), -1)?;
    }
    for kind in new_kinds.difference(old_kinds) {
        tree::add_slot_count(writes, &book_tree, order_key, CountSlot::StrongRelationOfKind(*kind), 1)?;
    }
    Ok(())
}

/// The place has the relations `now`.
pub fn relations_written(view: &View, out: &mut Out, place: &Place, now: &RelationSet) -> Result<(), StoreError> {
    let (book, source) = (place.book, place.id);
    let was = stored_relations_of_entry(view, source)?;
    let mut writes = LayeredWrites::new(view);
    let mut next = StoredRelationSet::new();
    for ((kind, target), relation) in now {
        let state = match was.get(&(*kind, *target)) {
            Some(before) if before.state != RelationState::RetainedWhileSourceIsDeleted => before.state,
            _ if *target == source || writes.with_view(|view| is_entry_of(view, book, *target))? => {
                RelationState::InUse
            }
            _ => RelationState::RetainedWhileTargetIsDeleted,
        };
        next.insert(
            (*kind, *target),
            StoredRelation {
                relation: relation.clone(),
                state,
            },
        );
    }
    if next == was {
        return Ok(());
    }
    for (pair, before) in was.iter().filter(|(pair, _)| !next.contains_key(pair)) {
        change_stored(&mut writes, book, source, *pair, Some(before), None)?;
    }
    for (pair, after) in &next {
        let before = was.get(pair);
        change_stored(&mut writes, book, source, *pair, before, Some(after))?;
        if before.is_none_or(|before| before.state == RelationState::RetainedWhileSourceIsDeleted) {
            commit_checks::require_target(&mut writes, book, pair.1);
            commit_checks::require_relation_kind(&mut writes, book, pair.0);
        }
    }
    update_strong_relation_counts(
        &mut writes,
        book,
        &order_key_of(place),
        &strong_kinds_in_use(&was),
        &strong_kinds_in_use(&next),
    )?;
    writes.finish(out);
    Ok(())
}

fn make_retained_while_target_is_deleted(
    writes: &mut LayeredWrites,
    book: u64,
    target: u64,
    limit: usize,
) -> Result<(Vec<u64>, bool), StoreError> {
    let found = writes.with_view(|view| relations_in_use_targeting(view, book, target, limit + 1))?;
    let more = found.len() > limit;
    let mut changed = Vec::new();
    for (kind, source) in found.into_iter().take(limit) {
        change_state(writes, book, source, (kind, target), RelationState::RetainedWhileTargetIsDeleted)?;
        changed.push(source);
    }
    Ok((changed, more))
}

fn put_back_in_use(
    writes: &mut LayeredWrites,
    book: u64,
    target: u64,
    limit: usize,
) -> Result<(Vec<u64>, bool), StoreError> {
    let prefix = retained_by_target_prefix(book, target);
    let found = writes.with_view(|view| view.scan(&prefix, &key::prefix_end(&prefix), limit + 1))?;
    let more = found.len() > limit;
    let mut changed = Vec::new();
    for (stored_key, _) in found.into_iter().take(limit) {
        let mut read_at = prefix.len();
        let bad = || corrupt("bad kept relation key");
        let source = get_u64(&stored_key, &mut read_at).ok_or_else(bad)?;
        let kind = get_u64(&stored_key, &mut read_at).ok_or_else(bad)?;
        change_state(writes, book, source, (kind, target), RelationState::InUse)?;
        changed.push(source);
    }
    if !more {
        writes.del(restore_in_progress_key(target));
    }
    Ok((changed, more))
}

/// The place's own relations are left for `relations_written`.
pub fn place_came(view: &View, out: &mut Out, place: &Place) -> Result<(), StoreError> {
    let (book, entity) = (place.book, place.id);
    let mut writes = LayeredWrites::new(view);
    let book_tree = order_tree_space(book);
    let order_key = order_key_of(place);
    match deletion_in_progress(view, entity)? {
        Some(deleting) => {
            let placed = tree::order_key(deleting.order_value, entity);
            tree::add_slot_count(
                &mut writes,
                &book_tree,
                &placed,
                CountSlot::DeletedWhileRelationsTargetIt,
                -1,
            )?;
            for kind in order::relation_kinds(view, book, entity)? {
                tree::add_slot_count(
                    &mut writes,
                    &book_tree,
                    &placed,
                    CountSlot::DeletedEntryPlaceholderForKind(kind),
                    -1,
                )?;
            }
            writes.del(deletion_in_progress_key(entity));
            if placed != order_key {
                tree::remove_entry(&mut writes, &book_tree, &placed, &[])?;
                tree::insert_entry(&mut writes, &book_tree, &order_key, &[])?;
            }
        }
        None => tree::insert_entry(&mut writes, &book_tree, &order_key, &[])?,
    }
    let (_, more) = put_back_in_use(&mut writes, book, entity, RELATION_CHANGES_PER_STEP)?;
    if more {
        let mut value = Vec::new();
        put_u64(&mut value, book);
        writes.put(restore_in_progress_key(entity), value);
    }
    writes.finish(out);
    Ok(())
}

/// `erased`: gone for good, so its own relations aren't retained. Those to it are.
pub fn place_left(view: &View, out: &mut Out, place: &Place, erased: bool) -> Result<(), StoreError> {
    let (book, entity) = (place.book, place.id);
    let was = stored_relations_of_entry(view, entity)?;
    let book_tree = order_tree_space(book);
    let order_key = order_key_of(place);
    let mut writes = LayeredWrites::new(view);
    for (pair, stored) in &was {
        let retained = StoredRelation {
            relation: stored.relation.clone(),
            state: RelationState::RetainedWhileSourceIsDeleted,
        };
        change_stored(&mut writes, book, entity, *pair, Some(stored), (!erased).then_some(&retained))?;
    }
    let slots = strong_relation_slots(&strong_kinds_in_use(&was));
    let targeting_kinds = writes.with_view(|view| order::relation_kinds(view, book, entity))?;
    writes.del(restore_in_progress_key(entity));
    if targeting_kinds.is_empty() {
        tree::remove_entry(&mut writes, &book_tree, &order_key, &slots)?;
    } else {
        for slot in slots {
            tree::add_slot_count(&mut writes, &book_tree, &order_key, slot, -1)?;
        }
        tree::add_slot_count(
            &mut writes,
            &book_tree,
            &order_key,
            CountSlot::DeletedWhileRelationsTargetIt,
            1,
        )?;
        for kind in targeting_kinds {
            tree::add_slot_count(
                &mut writes,
                &book_tree,
                &order_key,
                CountSlot::DeletedEntryPlaceholderForKind(kind),
                1,
            )?;
        }
        let mut in_progress = Vec::new();
        put_u64(&mut in_progress, book);
        put_u64(
            &mut in_progress,
            u64::from_be_bytes(order_key[..8].try_into().expect("8 bytes")),
        );
        writes.put(deletion_in_progress_key(entity), in_progress);
        make_retained_while_target_is_deleted(&mut writes, book, entity, RELATION_CHANGES_PER_STEP)?;
    }
    writes.finish(out);
    Ok(())
}

/// An entry that had left `book` is gone for good. Relations to it stay as they are: retained.
pub fn deleted_entry_erased(
    view: &View,
    out: &mut Out,
    book: u64,
    entity: u64,
) -> Result<(), StoreError> {
    let mut writes = LayeredWrites::new(view);
    for (pair, stored) in stored_relations_of_entry(view, entity)? {
        change_stored(&mut writes, book, entity, pair, Some(&stored), None)?;
    }
    writes.finish(out);
    Ok(())
}

pub struct RelationStep {
    pub book: u64,
    pub entry: u64,
    pub changed_sources: Vec<u64>,
    pub more: bool,
}

pub fn relation_step(
    view: &View,
    out: &mut Out,
    limit: usize,
    picking: &mut Picking,
) -> Result<Option<RelationStep>, StoreError> {
    let mut writes = LayeredWrites::new(view);
    let deletion = picking.pick_first(view, DELETION_IN_PROGRESS, "retaining the relations to")?;
    let step = if let Some((entry, _, _)) = deletion {
        let deleting = deletion_in_progress(view, entry)?
            .ok_or_else(|| corrupt("bad deletion in progress"))?;
        let (changed_sources, more) =
            make_retained_while_target_is_deleted(&mut writes, deleting.book, entry, limit)?;
        RelationStep {
            book: deleting.book,
            entry,
            changed_sources,
            more,
        }
    } else if let Some((entry, _, value)) =
        picking.pick_first(view, RESTORE_IN_PROGRESS, "restoring the relations to")?
    {
        let book = get_u64(&value, &mut 0).ok_or_else(|| corrupt("bad restore in progress"))?;
        let (changed_sources, more) = put_back_in_use(&mut writes, book, entry, limit)?;
        RelationStep {
            book,
            entry,
            changed_sources,
            more,
        }
    } else {
        return Ok(None);
    };
    writes.finish(out);
    commit_checks::strip(out);
    Ok(Some(step))
}

fn merge_record_due_key(book: u64, kind: u64) -> Vec<u8> {
    let mut stored_key = key::id(KIND_MERGE_RECORDS_DUE, book);
    put_u64(&mut stored_key, kind);
    stored_key
}

pub fn kind_being_merged_key(book: u64, kind: u64) -> Vec<u8> {
    let mut stored_key = key::id(KINDS_BEING_MERGED, book);
    put_u64(&mut stored_key, kind);
    stored_key
}

pub fn refresh_kind_merge_state(
    writes: &mut LayeredWrites,
    book: u64,
    kind: u64,
    name_present: Option<bool>,
    merged_into: Option<Option<u64>>,
) -> Result<(), StoreError> {
    let name_present = match name_present {
        Some(present) => present,
        None => writes.with_view(|view| has_relation_kind(view, book, kind))?,
    };
    let merged_into = match merged_into {
        Some(into) => into,
        None => writes.with_view(|view| {
            if let Some(into) = readable(view.log, || relation_kind_being_merged_into(view, book, kind))? {
                return Ok(into);
            }
            let stored = view.get(&kind_being_merged_key(book, kind))?;
            // Without the name, only whether the kind is being merged counts.
            Ok(stored.and_then(|b| get_u64(&b, &mut 0)).or((!name_present).then_some(kind)))
        })?,
    };
    let deleted_entries_hold_it = counter_at(writes, &relations_of_deleted_entries_count_key(book, kind))? > 0;
    match (merged_into, name_present) {
        (Some(into), true) => {
            let mut value = Vec::new();
            put_u64(&mut value, into);
            writes.put(kind_being_merged_key(book, kind), value);
            writes.del(merge_record_due_key(book, kind));
        }
        (Some(_), false) => {
            writes.del(kind_being_merged_key(book, kind));
            if deleted_entries_hold_it {
                writes.del(merge_record_due_key(book, kind));
            } else {
                writes.put(merge_record_due_key(book, kind), Vec::new());
            }
        }
        (None, _) => {
            writes.del(kind_being_merged_key(book, kind));
            writes.del(merge_record_due_key(book, kind));
        }
    }
    Ok(())
}

pub fn display_index_changed(
    view: &View,
    out: &mut Out,
    was: &Place,
    now: &Place,
) -> Result<(), StoreError> {
    let (old_order, new_order) = (order_key_of(was), order_key_of(now));
    if old_order == new_order {
        return Ok(());
    }
    let slots = strong_relation_slots(&strong_kinds_in_use(&stored_relations_of_entry(view, now.id)?));
    let book_tree = order_tree_space(now.book);
    let mut writes = LayeredWrites::new(view);
    tree::remove_entry(&mut writes, &book_tree, &old_order, &slots)?;
    tree::insert_entry(&mut writes, &book_tree, &new_order, &slots)?;
    writes.finish(out);
    Ok(())
}

struct Item {
    kind: u64,
    target: u64,
    relation: Relation,
    span: Range<usize>,
}

fn items_of(json: &[u8]) -> Option<Vec<Item>> {
    let mut parser = Parser {
        bytes: json,
        offset: 0,
    };
    parser.space();
    parser.eat(b'[')?;
    let mut items = Vec::new();
    if parser.eat(b']').is_none() {
        loop {
            parser.space();
            let start = parser.offset;
            let item_value = parser.value(1)?;
            items.push(item_of(item_value, start..parser.offset, &json[start..parser.offset])?);
            if parser.eat(b']').is_some() {
                break;
            }
            parser.eat(b',')?;
        }
    }
    parser.space();
    (parser.offset == json.len()).then_some(items)
}

fn item_of(value: Json, span: Range<usize>, raw: &[u8]) -> Option<Item> {
    let Json::Obj(fields) = value else {
        return None;
    };
    let get = |name: &str| {
        fields
            .iter()
            .find(|(field_name, _)| field_name == name.as_bytes())
            .map(|(_, value)| value)
    };
    let kind = match get("kind") {
        Some(Json::Num(number)) => whole_id(number)?,
        _ => return None,
    };
    let target = match get("targetEntry") {
        Some(Json::Str(digits)) => entity_id_of(digits)?,
        _ => return None,
    };
    let weak = match get("weak") {
        None => false,
        Some(Json::Bool(flag)) => *flag,
        Some(_) => return None,
    };
    Some(Item {
        kind,
        target,
        relation: Relation {
            weak,
            item: raw.to_vec(),
        },
        span,
    })
}

pub fn json_strings_of_list(json: &[u8]) -> Option<Vec<Vec<u8>>> {
    let mut parser = Parser {
        bytes: json,
        offset: 0,
    };
    let Json::Arr(items) = parser.value(1)? else {
        return None;
    };
    parser.space();
    if parser.offset != json.len() {
        return None;
    }
    Some(
        items
            .into_iter()
            .filter_map(|item| match item {
                Json::Str(text) => Some(text),
                _ => None,
            })
            .collect(),
    )
}

/// The strings anywhere in `json`, without the names of members; none if it doesn't parse.
pub(super) fn json_strings(json: &[u8]) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    let mut left = Vec::from_iter(Parser { bytes: json, offset: 0 }.value(0));
    while let Some(value) = left.pop() {
        match value {
            Json::Str(text) => out.push(text),
            Json::Arr(items) => left.extend(items),
            Json::Obj(members) => left.extend(members.into_iter().map(|(_, value)| value)),
            Json::Null | Json::Bool(_) | Json::Num(_) => {}
        }
    }
    out
}

pub fn parse_relations_field(json: &[u8]) -> RelationSet {
    let mut set = RelationSet::new();
    for item in items_of(json).unwrap_or_default() {
        set.entry((item.kind, item.target)).or_insert(item.relation);
    }
    set
}

/// The members of a JSON object; None for anything else.
pub(super) fn json_object(json: &[u8]) -> Option<Vec<(Vec<u8>, Json)>> {
    let mut parser = Parser { bytes: json, offset: 0 };
    let parsed = parser.value(0)?;
    parser.space();
    match parsed {
        Json::Obj(members) if parser.offset == json.len() => Some(members),
        _ => None,
    }
}

pub(super) fn entity_id_of(digits: &[u8]) -> Option<u64> {
    let canonical = !digits.is_empty()
        && digits.len() <= 20
        && digits.iter().all(u8::is_ascii_digit)
        && (digits.len() == 1 || digits[0] != b'0');
    canonical
        .then(|| std::str::from_utf8(digits).ok()?.parse::<u64>().ok())
        .flatten()
}

fn json_string(out: &mut Vec<u8>, text: &[u8]) {
    out.push(b'"');
    for &byte in text {
        match byte {
            b'"' => out.extend_from_slice(b"\\\""),
            b'\\' => out.extend_from_slice(b"\\\\"),
            0..0x20 => out.extend_from_slice(format!("\\u{byte:04x}").as_bytes()),
            _ => out.push(byte),
        }
    }
    out.push(b'"');
}

fn item_json(kind: u64, target: u64, weak: bool) -> Vec<u8> {
    let mut json = format!("{{\"kind\":{kind},\"targetEntry\":\"{target}\"").into_bytes();
    if weak {
        json.extend_from_slice(b",\"weak\":true");
    }
    json.push(b'}');
    json
}

#[derive(Default)]
struct ItemChange {
    kind: Option<u64>,
    target: Option<u64>,
    weak: Option<bool>,
    added_fields: Vec<Vec<u8>>,
}

fn target_json(target: u64) -> Vec<u8> {
    format!("\"{target}\"").into_bytes()
}

fn object_fields(object: &[u8]) -> Vec<(Vec<u8>, Range<usize>)> {
    let mut parser = Parser {
        bytes: object,
        offset: 0,
    };
    parser
        .object_fields()
        .expect("parsed relation is an object")
}

fn object_rewritten(object: &[u8], change: &ItemChange) -> Vec<u8> {
    let mut parts: Vec<Vec<u8>> = Vec::new();
    let mut weak_written = false;
    let field = |name: &[u8], value: Vec<u8>| {
        let mut out = Vec::new();
        json_string(&mut out, name);
        out.push(b':');
        out.extend_from_slice(&value);
        out
    };
    for (name, span) in object_fields(object) {
        match name.as_slice() {
            b"kind" if change.kind.is_some() => {
                parts.push(field(&name, change.kind.expect("some").to_string().into_bytes()));
            }
            b"targetEntry" if change.target.is_some() => {
                parts.push(field(&name, target_json(change.target.expect("some"))));
            }
            b"weak" if change.weak == Some(false) => {}
            b"weak" if change.weak == Some(true) => {
                weak_written = true;
                parts.push(field(&name, b"true".to_vec()));
            }
            _ => parts.push(object[span].to_vec()),
        }
    }
    if change.weak == Some(true) && !weak_written {
        parts.push(br#""weak":true"#.to_vec());
    }
    parts.extend(change.added_fields.iter().cloned());
    let mut out = b"{".to_vec();
    out.extend_from_slice(&parts.join(&b","[..]));
    out.push(b'}');
    out
}

fn item_rewritten(field_json: &[u8], item: &Item, change: &ItemChange) -> Vec<u8> {
    object_rewritten(&field_json[item.span.clone()], change)
}

fn rewritten(
    json: &[u8],
    items: &[Item],
    keep: impl Fn(&Item) -> Option<Option<Vec<u8>>>,
    added: &[Vec<u8>],
) -> Vec<u8> {
    let mut parts: Vec<Vec<u8>> = Vec::new();
    for item in items {
        match keep(item) {
            None => {}
            Some(None) => parts.push(json[item.span.clone()].to_vec()),
            Some(Some(replacement)) => parts.push(replacement),
        }
    }
    parts.extend(added.iter().cloned());
    let mut out = b"[".to_vec();
    out.extend_from_slice(&parts.join(&b","[..]));
    out.push(b']');
    out
}

pub fn stored_relations_field(view: &View, entity: u64) -> Result<Option<Vec<u8>>, StoreError> {
    super::history::json_value(view, entity, &relations_field())
}

fn text_js(text: Option<Vec<u8>>) -> Js {
    text.map_or(Js::Null, Js::Text)
}

fn rewrite_js(source: u64, before: Option<Vec<u8>>, json: Vec<u8>) -> Js {
    Js::Obj(vec![
        ("entity", Js::Big(source)),
        ("before", text_js(before)),
        ("json", Js::Text(json)),
    ])
}

pub fn relation_kind_being_merged_into(
    view: &View,
    book: u64,
    kind: u64,
) -> Result<Option<u64>, StoreError> {
    Ok(text_value(view, book, &relation_kind_merge_field(kind))?
        .and_then(|digits| whole_id(&digits)))
}

pub fn resolved_relation_kind(
    view: &View,
    book: u64,
    kind: u64,
) -> Result<u64, StoreError> {
    let mut seen = BTreeSet::new();
    let mut into = kind;
    while relation_kind_name(view, book, into)?.is_none() && seen.insert(into) {
        match relation_kind_being_merged_into(view, book, into)? {
            Some(next) => into = next,
            None => break,
        }
    }
    Ok(into)
}

/// Up to `limit` relations of kind `merged` whose source isn't deleted, as target and source: target by target, each in
/// the order of its list. Whether there are more.
fn relations_of_kind(
    view: &View,
    book: u64,
    kind: u64,
    limit: usize,
) -> Result<(Vec<(u64, u64)>, bool), StoreError> {
    let mut found = Vec::new();
    let mut after = None;
    while let Some(target) = next_target_of_kind(view, book, kind, after)? {
        after = Some(target);
        if found.len() > limit {
            break;
        }
        let list = List::relations(book, kind, target);
        if first_under(view, &retained_of_kind_to_prefix(book, kind, target))?.is_none() {
            let sources = order::from_rank(view, list, 1, limit + 1 - found.len())?;
            found.extend(sources.into_iter().map(|source| (target, source)));
            continue;
        }
        let mut at = order::first(view, list)?;
        while let Some(source) = at.filter(|_| found.len() <= limit) {
            let stored = stored_relation(view, source, kind, target)?;
            if stored.is_some_and(|stored| stored.state != RelationState::RetainedWhileSourceIsDeleted) {
                found.push((target, source));
            }
            at = order::next(view, list, source)?;
        }
    }
    let more = found.len() > limit;
    found.truncate(limit);
    Ok((found, more))
}

/// The writes that turn relations of kind `merged` into ones of `into`, up to `limit` of them. In each list of `into`
/// they go last, in the order they had. `places`: relations to put last in their lists after the rewrites, in turn.
pub fn rewrites_merging_relation_kind(
    view: &View,
    book: u64,
    merged: u64,
    into: u64,
    limit: usize,
) -> Result<Js, StoreError> {
    let (found, more) = relations_of_kind(view, book, merged, limit)?;
    let mut sources: Vec<u64> = Vec::new();
    let mut targets_of: BTreeMap<u64, BTreeSet<u64>> = BTreeMap::new();
    let mut moved_to: BTreeMap<u64, Vec<u64>> = BTreeMap::new();
    for (target, source) in found {
        if !targets_of.contains_key(&source) {
            sources.push(source);
        }
        targets_of.entry(source).or_default().insert(target);
        if stored_relation(view, source, into, target)?.is_none() {
            moved_to.entry(target).or_default().push(source);
        }
    }
    let turn_of: BTreeMap<u64, usize> = sources.iter().enumerate().map(|(turn, source)| (*source, turn)).collect();
    let mut places = Vec::new();
    for (target, in_order) in moved_to {
        if in_order.is_sorted_by_key(|source| turn_of[source]) {
            continue;
        }
        for source in in_order {
            places.push(Js::Obj(vec![
                ("entity", Js::Big(source)),
                ("target", Js::Big(target)),
            ]));
        }
    }
    let mut rewrites = Vec::new();
    for source in sources {
        let Some(before) = stored_relations_field(view, source)? else {
            return Err(corrupt("indexed entry has no relations field"));
        };
        let items = items_of(&before)
            .ok_or_else(|| corrupt("bad indexed relations"))?;
        let json = merged_field(&before, &items, merged, into, &targets_of[&source]);
        rewrites.push(rewrite_js(source, Some(before), json));
    }
    Ok(Js::Obj(vec![
        ("rewrites", Js::Arr(rewrites)),
        ("places", Js::Arr(places)),
        ("more", Js::Bool(more)),
    ]))
}

/// The relations of kind `merged` to `targets` become ones of `into`.
fn merged_field(before: &[u8], items: &[Item], merged: u64, into: u64, targets: &BTreeSet<u64>) -> Vec<u8> {
    let is_merged = |item: &Item| item.kind == merged && targets.contains(&item.target);
    let mut merged_into: BTreeMap<usize, (bool, Vec<Vec<u8>>)> = BTreeMap::new();
    for item in items.iter().filter(|item| is_merged(item)) {
        if let Some(kept) = items
            .iter()
            .find(|kept| kept.kind == into && kept.target == item.target)
        {
            let kept_names: BTreeSet<Vec<u8>> = object_fields(&before[kept.span.clone()])
                .into_iter()
                .map(|(name, _)| name)
                .collect();
            let item_bytes = &before[item.span.clone()];
            let added: Vec<Vec<u8>> = object_fields(item_bytes)
                .into_iter()
                .filter(|(name, _)| !kept_names.contains(name))
                .map(|(_, span)| item_bytes[span].to_vec())
                .collect();
            let entry = merged_into
                .entry(kept.span.start)
                .or_insert((kept.relation.weak, Vec::new()));
            entry.0 = entry.0 && item.relation.weak;
            entry.1.extend(added);
        }
    }
    rewritten(
        before,
        items,
        |item| {
            if is_merged(item) {
                let has_duplicate = items.iter().any(|kept| kept.kind == into && kept.target == item.target);
                return (!has_duplicate).then(|| {
                    Some(item_rewritten(
                        before,
                        item,
                        &ItemChange {
                            kind: Some(into),
                            ..ItemChange::default()
                        },
                    ))
                });
            }
            match merged_into.get(&item.span.start) {
                Some((weak, added_fields)) => Some(Some(item_rewritten(
                    before,
                    item,
                    &ItemChange {
                        weak: Some(*weak),
                        added_fields: added_fields.clone(),
                        ..ItemChange::default()
                    },
                ))),
                None => Some(None),
            }
        },
        &[],
    )
}

pub fn sources_targeting(view: &View, book: u64, targets: &[u64], limit: usize) -> Result<Js, StoreError> {
    let mut sources = BTreeSet::new();
    for target in targets {
        let found = relations_in_use_targeting(view, book, *target, limit)?;
        sources.extend(found.into_iter().map(|(_, source)| source));
    }
    Ok(Js::Arr(sources.into_iter().take(limit).map(Js::Big).collect()))
}

pub fn live_entries_of_world(view: &View, book: u64, entities: &[u64]) -> Result<Js, StoreError> {
    let mut found = Vec::new();
    for entity in entities {
        if is_entry_of(view, book, *entity)? {
            found.push(Js::Big(*entity));
        }
    }
    Ok(Js::Arr(found))
}

pub fn pending_worldbuilding_jobs(view: &View) -> Result<Js, StoreError> {
    let mut relation_steps = Vec::new();
    for structure in [DELETION_IN_PROGRESS, RESTORE_IN_PROGRESS] {
        let prefix = key::of(structure);
        for (_, value) in view.scan(&prefix, &key::prefix_end(&prefix), usize::MAX)? {
            let book = get_u64(&value, &mut 0).ok_or_else(|| corrupt("bad job marker"))?;
            relation_steps.push(Js::Big(book));
        }
    }
    let mut merges = Vec::new();
    let prefix = key::of(KINDS_BEING_MERGED);
    for (stored_key, value) in view.scan(&prefix, &key::prefix_end(&prefix), usize::MAX)? {
        let mut read_at = prefix.len();
        let bad = || corrupt("bad kind being merged");
        let book = get_u64(&stored_key, &mut read_at).ok_or_else(bad)?;
        let merged = get_u64(&stored_key, &mut read_at).ok_or_else(bad)?;
        let into = get_u64(&value, &mut 0).ok_or_else(bad)?;
        merges.push(Js::Obj(vec![
            ("book", Js::Big(book)),
            ("kind", Js::Num(merged as f64)),
            ("into", Js::Num(into as f64)),
        ]));
    }
    let mut records_due = Vec::new();
    let prefix = key::of(KIND_MERGE_RECORDS_DUE);
    for (stored_key, _) in view.scan(&prefix, &key::prefix_end(&prefix), usize::MAX)? {
        let mut read_at = prefix.len();
        let bad = || corrupt("bad pending merge record");
        let book = get_u64(&stored_key, &mut read_at).ok_or_else(bad)?;
        let merged = get_u64(&stored_key, &mut read_at).ok_or_else(bad)?;
        records_due.push(Js::Obj(vec![
            ("book", Js::Big(book)),
            ("kind", Js::Num(merged as f64)),
        ]));
    }
    Ok(Js::Obj(vec![
        ("booksWithRelationSteps", Js::Arr(relation_steps)),
        ("merges", Js::Arr(merges)),
        ("mergeRecordsDue", Js::Arr(records_due)),
        ("nameSuggestions", super::name_suggestion::running_jobs(view)?),
        ("bulkJobs", super::world_bulk::running_jobs(view)?),
    ]))
}

pub fn some_kind_is_being_merged_into(view: &View, book: u64, into: u64) -> Result<bool, StoreError> {
    let prefix = key::id(KINDS_BEING_MERGED, book);
    for (_, value) in view.scan(&prefix, &key::prefix_end(&prefix), usize::MAX)? {
        if get_u64(&value, &mut 0) == Some(into) {
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn relations_retained(view: &View, book: u64, entity: u64) -> Result<Js, StoreError> {
    let Some(before) = super::history::json_value_live_or_deleted(view, entity, &relations_field())? else {
        return Ok(Js::Null);
    };
    let Some(items) = items_of(&before) else {
        return Ok(Js::Null);
    };
    let mut changed = false;
    let mut replacements: BTreeMap<usize, Option<Vec<u8>>> = BTreeMap::new();
    for item in &items {
        let target_exists = entry_key_in(view, book, item.target)?.is_some()
            || is_deleted_entry_of(view, book, item.target)?;
        if !target_exists {
            replacements.insert(item.span.start, None);
            changed = true;
            continue;
        }
        let kind_now = resolved_relation_kind(view, book, item.kind)?;
        if kind_now != item.kind && relation_kind_name(view, book, kind_now)?.is_some() {
            replacements.insert(
                item.span.start,
                Some(item_rewritten(
                    &before,
                    item,
                    &ItemChange {
                        kind: Some(kind_now),
                        ..ItemChange::default()
                    },
                )),
            );
            changed = true;
        }
    }
    if !changed {
        return Ok(Js::Null);
    }
    let json = rewritten(
        &before,
        &items,
        |item| match replacements.get(&item.span.start) {
            None => Some(None),
            Some(None) => None,
            Some(Some(replacement)) => Some(Some(replacement.clone())),
        },
        &[],
    );
    Ok(Js::Obj(vec![
        ("before", Js::Text(before)),
        ("json", Js::Text(json)),
    ]))
}

#[derive(Debug, Clone)]
pub enum RelationChange {
    Add { weak: bool },
    Move { new_target: u64 },
    Remove,
    SetWeak(bool),
}

#[derive(Debug, Clone)]
pub struct RelationEdit {
    pub entry: u64,
    pub kind: u64,
    pub target: u64,
    pub change: RelationChange,
    pub after: Option<u64>,
    pub before: Option<u64>,
}

fn rejection(why: impl Into<String>) -> Js {
    Js::Obj(vec![("rejected", Js::Text(why.into().into_bytes()))])
}

fn entry_key_in(view: &View, book: u64, entity: u64) -> Result<Option<EntryKey>, StoreError> {
    Ok(place_in(view, book, entity)?.map(|p| p.key))
}

/// `over`: the entry's relations as left by an earlier edit in the same write, used instead of the stored field.
/// `before` stays the stored field, so the write's history records the whole change at once.
pub fn relation_edit(
    view: &View,
    book: u64,
    edit: &RelationEdit,
    over: Option<&[u8]>,
) -> Result<Js, StoreError> {
    let Some(_) = entry_key_in(view, book, edit.entry)? else {
        return Ok(rejection("That entry isn't in this world."));
    };
    if relation_kind_name(view, book, edit.kind)?.is_none() {
        return Ok(rejection("This world has no such relation kind."));
    }
    if matches!(edit.change, RelationChange::Add { .. })
        && relation_kind_being_merged_into(view, book, edit.kind)?.is_some()
    {
        return Ok(rejection(
            "This relation kind is being merged into another; pick that one.",
        ));
    }
    let target_is_live = entry_key_in(view, book, edit.target)?.is_some();
    let removing_a_retained_relation = matches!(edit.change, RelationChange::Remove)
        && stored_relation(view, edit.entry, edit.kind, edit.target)?.is_some();
    if !target_is_live && !removing_a_retained_relation {
        return Ok(rejection("The target isn't an entry of this world."));
    }
    let target = edit.target;
    let before = stored_relations_field(view, edit.entry)?;
    if before.is_none() && text_value(view, edit.entry, &relations_field())?.is_some() {
        return Ok(rejection(
            "This entry's relations field holds something else; it isn't changed.",
        ));
    }
    let edited = over.map(<[u8]>::to_vec).or_else(|| before.clone());
    let items = match &edited {
        None => Vec::new(),
        Some(written) => match items_of(written) {
            Some(item) => item,
            None => {
                return Ok(rejection(
                    "This entry's relations field holds something else; it isn't changed.",
                ));
            }
        },
    };
    let pos_of = |kind: u64, target: u64| {
        items
            .iter()
            .find(|item| item.kind == kind && item.target == target)
            .map(|item| item.relation.clone())
    };
    let current = pos_of(edit.kind, target);
    let base = edited.clone().unwrap_or_else(|| b"[]".to_vec());
    let same = |item: &Item| item.kind == edit.kind && item.target == target;
    let json = match &edit.change {
        RelationChange::Add { weak } => {
            if current.is_some() {
                return Ok(rejection("The entry already has that relation."));
            }
            let replacement = item_json(edit.kind, target, *weak);
            rewritten(&base, &items, |_| Some(None), &[replacement])
        }
        RelationChange::Remove => {
            if current.is_none() {
                return Ok(rejection("The entry has no such relation."));
            }
            rewritten(&base, &items, |item| (!same(item)).then_some(None), &[])
        }
        RelationChange::SetWeak(weak) => {
            if current.is_none() {
                return Ok(rejection("The entry has no such relation."));
            }
            let change = ItemChange {
                weak: Some(*weak),
                ..ItemChange::default()
            };
            rewritten(
                &base,
                &items,
                |item| Some(same(item).then(|| item_rewritten(&base, item, &change))),
                &[],
            )
        }
        RelationChange::Move { new_target } => {
            if current.is_none() {
                return Ok(rejection("The entry has no such relation."));
            }
            if entry_key_in(view, book, *new_target)?.is_none() {
                return Ok(rejection("The new target isn't an entry of this world."));
            }
            let new_target_key = *new_target;
            if new_target_key != target && pos_of(edit.kind, new_target_key).is_some() {
                return Ok(rejection("The entry already has that relation."));
            }
            let change = ItemChange {
                target: Some(new_target_key),
                ..ItemChange::default()
            };
            rewritten(
                &base,
                &items,
                |item| Some(same(item).then(|| item_rewritten(&base, item, &change))),
                &[],
            )
        }
    };
    let placed_target = match edit.change {
        RelationChange::Add { .. } => target,
        RelationChange::Move { new_target } => new_target,
        RelationChange::Remove | RelationChange::SetWeak(_) => {
            return Ok(edit_js(before, json, None));
        }
    };
    let stays_in_list = placed_target == target && current.is_some();
    let to = match place_beside(view, List::relations(book, edit.kind, placed_target), edit)? {
        Ok(to) => to,
        Err(why) => return Ok(rejection(why)),
    };
    let place = (to != Where::Last || stays_in_list).then_some((placed_target, to));
    Ok(edit_js(before, json, place))
}

/// `place`: where to put the relation in the list of its target once `json` is written; Null leaves it to the write.
fn edit_js(before: Option<Vec<u8>>, json: Vec<u8>, place: Option<(u64, Where)>) -> Js {
    let place = place.map_or(Js::Null, |(target, to)| {
        Js::Obj(vec![
            ("target", Js::Big(target)),
            ("after", if let Where::After(source) = to { Js::Big(source) } else { Js::Null }),
            ("first", Js::Bool(to == Where::First)),
        ])
    });
    Js::Obj(vec![
        ("before", text_js(before)),
        ("json", Js::Text(json)),
        ("place", place),
    ])
}

/// Where the edited relation goes in `list`, by its neighbors there, or why it can't.
fn place_beside(view: &View, list: List, edit: &RelationEdit) -> Result<Result<Where, String>, StoreError> {
    for neighbor in [edit.after, edit.before].into_iter().flatten() {
        if neighbor == edit.entry {
            return Ok(Err("An entry can't be placed next to itself.".into()));
        }
        if !order::contains(view, list, neighbor)? {
            return Ok(Err(format!("Entry {neighbor} has no relation of this kind to this target.")));
        }
    }
    Ok(Ok(match (edit.after, edit.before) {
        (None, None) => Where::Last,
        (Some(after), None) => Where::After(after),
        (Some(after), Some(before)) => {
            let (low, high) = (order::rank(view, list, after)?, order::rank(view, list, before)?);
            // An uncounted node has the rank of the counted one before it.
            if after == before || low > high || (low == high && order::is_counted(view, list, before)?) {
                return Ok(Err("The entry to go after comes after the one to go before.".into()));
            }
            Where::After(after)
        }
        (None, Some(before)) => {
            let mut previous = order::prev(view, list, before)?;
            if previous == Some(edit.entry) {
                previous = order::prev(view, list, edit.entry)?;
            }
            previous.map_or(Where::First, Where::After)
        }
    }))
}

pub fn relations_of_new_entry(view: &View, book: u64, kind: u64, target: u64) -> Result<Js, StoreError> {
    if relation_kind_name(view, book, kind)?.is_none() {
        return Ok(rejection("This world has no such relation kind."));
    }
    if relation_kind_being_merged_into(view, book, kind)?.is_some() {
        return Ok(rejection(
            "This relation kind is being merged into another; pick that one.",
        ));
    }
    if entry_key_in(view, book, target)?.is_none() {
        return Ok(rejection("The target isn't an entry of this world."));
    }
    let json = rewritten(b"[]", &[], |_| Some(None), &[item_json(kind, target, false)]);
    Ok(Js::Obj(vec![("json", Js::Text(json))]))
}

/// The relations go last in the target's list, in the order of `sources`.
///
/// `replace`: the source's first in-use relation of `kind` (in field order) is retargeted to `target`, keeping its other
/// fields; its other in-use relations of `kind` are removed. Relations kept because their target is being deleted
/// are left as written.
pub fn bulk_relation_rewrites(
    view: &View,
    kind: u64,
    target: u64,
    sources: &[u64],
    replace: bool,
) -> Result<Js, StoreError> {
    let mut rewrites = Vec::new();
    for &source in sources {
        if source == target {
            continue;
        }
        let before = stored_relations_field(view, source)?;
        if before.is_none() && text_value(view, source, &relations_field())?.is_some() {
            continue;
        }
        let items = match &before {
            None => Vec::new(),
            Some(written) => match items_of(written) {
                Some(items) => items,
                None => continue,
            },
        };
        let base = before.clone().unwrap_or_else(|| b"[]".to_vec());
        let has = items.iter().any(|item| item.kind == kind && item.target == target);
        let mut others = Vec::new();
        if replace {
            for item in items.iter().filter(|item| item.kind == kind && item.target != target) {
                if is_in_use(view, source, kind, item.target)? {
                    others.push(item.span.start);
                }
            }
        }
        if has && others.is_empty() {
            continue;
        }
        let retargeted = others.first().copied().filter(|_| !has);
        let change = ItemChange {
            target: Some(target),
            ..ItemChange::default()
        };
        let added: Vec<Vec<u8>> =
            (!has && retargeted.is_none()).then(|| item_json(kind, target, false)).into_iter().collect();
        let json = rewritten(
            &base,
            &items,
            |item| match item.span.start {
                at if Some(at) == retargeted => Some(Some(item_rewritten(&base, item, &change))),
                at if others.contains(&at) => None,
                _ => Some(None),
            },
            &added,
        );
        rewrites.push(rewrite_js(source, before, json));
    }
    Ok(Js::Arr(rewrites))
}

/// Puts a relation last in its list, first, or after that of another source. As with every list, no history keeps it.
pub struct RelationPlace;

impl Deriver for RelationPlace {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let rejected = |why: String| Err(StoreError::Rejected(why));
        let (source, target) = (id(rec, 0), id(rec, 2));
        let Value::UInt(kind) = rec.values[1] else {
            return Err(corrupt("relationPlace without a kind"));
        };
        super::sessions::check_actor(view, opt_id(rec, 5), opt_id(rec, 6))?;
        let to = match (opt_id(rec, 3), &rec.values[4]) {
            (Some(_), Value::Bit(true)) => {
                return rejected("a relation goes first or after another, not both".into());
            }
            (Some(after), _) => Where::After(after),
            (None, Value::Bit(true)) => Where::First,
            (None, _) => Where::Last,
        };
        let Some(place) = places::place(view, source)? else {
            return rejected(format!("{source} isn't a place in a lorebook"));
        };
        let list = List::relations(place.book, kind, target);
        if !order::contains(view, list, source)? {
            return rejected(format!("place {source} has no relation of kind {kind} to {target}"));
        }
        if let Where::After(after) = to {
            if after == source {
                return rejected(format!("a relation of place {source} can't go after itself"));
            }
            if !order::contains(view, list, after)? {
                return rejected(format!("place {after} has no relation of kind {kind} to {target}"));
            }
        }
        let is_there = match to {
            Where::First => order::prev(view, list, source)?.is_none(),
            Where::After(after) => order::prev(view, list, source)? == Some(after),
            Where::Last => order::next(view, list, source)?.is_none(),
        };
        if !is_there {
            let mut w = order::Writes::new(view);
            let counted = order::is_counted(&w, list, source)?;
            order::remove(&mut w, list, source)?;
            order::insert_as(&mut w, list, source, to, counted)?;
            w.finish(out);
            places::touch_place(view, out, &place, at)?;
        }
        dead(out, at);
        Ok(())
    }

    fn is_live(&self, _: &Record, _: u64, _: &View) -> Result<bool, StoreError> {
        Ok(false)
    }

    fn repoint(&self, _: &Record, _: u64, _: Loc, _: &View, _: &mut Out) -> Result<(), StoreError> {
        Ok(())
    }
}

/// The lists of `book` with more than one relation in use, whole, up to `limit` relations a call and at least one list.
/// `after`: the last list of the call before.
pub fn relation_orders(
    view: &View,
    book: u64,
    after: Option<(u64, u64)>,
    limit: usize,
) -> Result<Js, StoreError> {
    let (lists, last) = lists_after(view, book, after, limit)?;
    let next = last.map_or(Js::Null, |(kind, target)| {
        Js::Obj(vec![("kind", Js::Num(kind as f64)), ("target", Js::Big(target))])
    });
    Ok(Js::Obj(vec![("lists", Js::Arr(lists)), ("next", next)]))
}

pub fn all_relation_orders(view: &View, book: u64) -> Result<Js, StoreError> {
    Ok(Js::Arr(lists_after(view, book, None, usize::MAX)?.0))
}

/// The list to go on after, if there may be more.
fn lists_after(
    view: &View,
    book: u64,
    after: Option<(u64, u64)>,
    limit: usize,
) -> Result<(Vec<Js>, Option<(u64, u64)>), StoreError> {
    let prefix = key::id(TARGETS_IN_USE_BY_KIND, book);
    let end = key::prefix_end(&prefix);
    let mut start = match after {
        Some((kind, target)) => key::prefix_end(&target_in_use_key(book, kind, target)),
        None => prefix.clone(),
    };
    let (mut lists, mut read, mut last) = (Vec::new(), 0, None);
    while read < limit {
        let Some((stored_key, _)) = view.scan(&start, &end, 1)?.pop() else {
            last = None;
            break;
        };
        let mut read_at = prefix.len();
        let bad = || corrupt("bad target of a kind");
        let kind = get_u64(&stored_key, &mut read_at).ok_or_else(bad)?;
        let target = get_u64(&stored_key, &mut read_at).ok_or_else(bad)?;
        start = key::prefix_end(&stored_key);
        last = Some((kind, target));
        read += 1;
        let list = List::relations(book, kind, target);
        if order::count(view, list)? < 2 {
            continue;
        }
        let sources = order::from_rank(view, list, 1, usize::MAX)?;
        read += sources.len();
        lists.push(Js::Obj(vec![
            ("kind", Js::Num(kind as f64)),
            ("target", Js::Big(target)),
            ("sources", Js::Arr(sources.into_iter().map(Js::Big).collect())),
        ]));
    }
    Ok((lists, last))
}

pub struct UnreachableLoop {
    pub entry: u64,
    pub kind: u64,
    pub entries: Vec<u64>,
}

pub fn unreachable_among(
    view: &View,
    book: u64,
    changed: &[u64],
    limit: usize,
) -> Result<Vec<UnreachableLoop>, StoreError> {
    let mut known_reached: BTreeSet<(u64, u64)> = BTreeSet::new();
    let mut known_unreachable: BTreeSet<(u64, u64)> = BTreeSet::new();
    let mut visits = 0;
    let mut found_loops = Vec::new();
    for &entry in changed {
        if entry_key_in(view, book, entry)?.is_none() {
            continue;
        }
        for kind in strong_kinds_in_use(&stored_relations_of_entry(view, entry)?) {
            if known_reached.contains(&(kind, entry)) || known_unreachable.contains(&(kind, entry)) {
                continue;
            }
            let mut seen = BTreeSet::from([entry]);
            let mut walked = vec![entry];
            let mut next = 0;
            let mut reached = false;
            while next < walked.len() && !reached {
                let visiting = walked[next];
                next += 1;
                visits += 1;
                if visits > limit {
                    return Ok(found_loops);
                }
                if visiting != entry && known_unreachable.contains(&(kind, visiting)) {
                    continue;
                }
                let targets = strong_targets_in_use_of_kind(view, visiting, kind)?;
                if targets.is_empty() || known_reached.contains(&(kind, visiting)) {
                    reached = true;
                    break;
                }
                for target in targets {
                    if entry_key_in(view, book, target)?.is_none() {
                        if deletion_in_progress(view, target)?.is_some() {
                            reached = true;
                        }
                        continue;
                    }
                    if seen.insert(target) {
                        walked.push(target);
                    }
                }
            }
            if reached {
                known_reached.insert((kind, entry));
            } else {
                known_unreachable.extend(walked.iter().map(|walked_entry| (kind, *walked_entry)));
                found_loops.push(UnreachableLoop {
                    entry,
                    kind,
                    entries: walked,
                });
            }
        }
    }
    Ok(found_loops)
}

#[derive(Debug, Clone, PartialEq)]
pub(super) enum Json {
    Null,
    Bool(bool),
    Num(Vec<u8>),
    Str(Vec<u8>),
    Arr(Vec<Json>),
    Obj(Vec<(Vec<u8>, Json)>),
}

const MAX_DEPTH: usize = 64;

struct Parser<'a> {
    bytes: &'a [u8],
    offset: usize,
}

impl Parser<'_> {
    fn space(&mut self) {
        while matches!(
            self.bytes.get(self.offset),
            Some(b' ' | b'\t' | b'\n' | b'\r')
        ) {
            self.offset += 1;
        }
    }

    fn eat(&mut self, expected: u8) -> Option<()> {
        self.space();
        (self.bytes.get(self.offset) == Some(&expected)).then(|| self.offset += 1)
    }

    fn word(&mut self, word_bytes: &[u8]) -> Option<()> {
        self.bytes[self.offset..]
            .starts_with(word_bytes)
            .then(|| self.offset += word_bytes.len())
    }

    fn object_fields(&mut self) -> Option<Vec<(Vec<u8>, Range<usize>)>> {
        self.eat(b'{')?;
        let mut fields = Vec::new();
        if self.eat(b'}').is_some() {
            return Some(fields);
        }
        loop {
            self.space();
            let start = self.offset;
            let name = self.string()?;
            self.eat(b':')?;
            self.value(1)?;
            fields.push((name, start..self.offset));
            if self.eat(b'}').is_some() {
                return Some(fields);
            }
            self.eat(b',')?;
        }
    }

    fn value(&mut self, depth: usize) -> Option<Json> {
        if depth > MAX_DEPTH {
            return None;
        }
        self.space();
        match *self.bytes.get(self.offset)? {
            b'n' => self.word(b"null").map(|()| Json::Null),
            b't' => self.word(b"true").map(|()| Json::Bool(true)),
            b'f' => self.word(b"false").map(|()| Json::Bool(false)),
            b'"' => self.string().map(Json::Str),
            b'[' => {
                self.offset += 1;
                let mut items = Vec::new();
                if self.eat(b']').is_some() {
                    return Some(Json::Arr(items));
                }
                loop {
                    items.push(self.value(depth + 1)?);
                    if self.eat(b']').is_some() {
                        return Some(Json::Arr(items));
                    }
                    self.eat(b',')?;
                }
            }
            b'{' => {
                self.offset += 1;
                let mut fields = Vec::new();
                if self.eat(b'}').is_some() {
                    return Some(Json::Obj(fields));
                }
                loop {
                    self.space();
                    let field_name = self.string()?;
                    self.eat(b':')?;
                    fields.push((field_name, self.value(depth + 1)?));
                    if self.eat(b'}').is_some() {
                        return Some(Json::Obj(fields));
                    }
                    self.eat(b',')?;
                }
            }
            _ => self.number().map(Json::Num),
        }
    }

    fn number(&mut self) -> Option<Vec<u8>> {
        let start = self.offset;
        if self.bytes.get(self.offset) == Some(&b'-') {
            self.offset += 1;
        }
        let digits = |parser: &mut Self| {
            let digits_start = parser.offset;
            while parser
                .bytes
                .get(parser.offset)
                .is_some_and(u8::is_ascii_digit)
            {
                parser.offset += 1;
            }
            parser.offset > digits_start
        };
        if self.bytes.get(self.offset) == Some(&b'0') {
            self.offset += 1;
        } else if !digits(self) {
            return None;
        }
        if self.bytes.get(self.offset) == Some(&b'.') {
            self.offset += 1;
            if !digits(self) {
                return None;
            }
        }
        if matches!(self.bytes.get(self.offset), Some(b'e' | b'E')) {
            self.offset += 1;
            if matches!(self.bytes.get(self.offset), Some(b'+' | b'-')) {
                self.offset += 1;
            }
            if !digits(self) {
                return None;
            }
        }
        Some(self.bytes[start..self.offset].to_vec())
    }

    fn hex4(&mut self) -> Option<u32> {
        let hex = self.bytes.get(self.offset..self.offset + 4)?;
        self.offset += 4;
        u32::from_str_radix(std::str::from_utf8(hex).ok()?, 16).ok()
    }

    fn string(&mut self) -> Option<Vec<u8>> {
        if self.bytes.get(self.offset) != Some(&b'"') {
            return None;
        }
        self.offset += 1;
        let mut out = Vec::new();
        loop {
            let expected = *self.bytes.get(self.offset)?;
            self.offset += 1;
            match expected {
                b'"' => return std::str::from_utf8(&out).is_ok().then_some(out),
                b'\\' => {
                    let escaped = *self.bytes.get(self.offset)?;
                    self.offset += 1;
                    let character = match escaped {
                        b'"' => '"',
                        b'\\' => '\\',
                        b'/' => '/',
                        b'b' => '\u{8}',
                        b'f' => '\u{c}',
                        b'n' => '\n',
                        b'r' => '\r',
                        b't' => '\t',
                        b'u' => {
                            let high_surrogate = self.hex4()?;
                            let code_point = if (0xd800..0xdc00).contains(&high_surrogate) {
                                self.word(b"\\u")?;
                                let low_surrogate = self.hex4()?;
                                if !(0xdc00..0xe000).contains(&low_surrogate) {
                                    return None;
                                }
                                0x10000
                                    + ((high_surrogate - 0xd800) << 10)
                                    + (low_surrogate - 0xdc00)
                            } else {
                                high_surrogate
                            };
                            char::from_u32(code_point)?
                        }
                        _ => return None,
                    };
                    let mut utf8_buffer = [0; 4];
                    out.extend_from_slice(character.encode_utf8(&mut utf8_buffer).as_bytes());
                }
                0..0x20 => return None,
                _ => out.push(expected),
            }
        }
    }
}
