//! Counted index over each entity's item lists (`ITEM (entity, list, position)`). Rank, select and count each read
//! O(key length) nodes. An item is marked `VALUED` while its `library::item_field` is non-empty text.

use std::collections::BTreeMap;

use super::StoreError;
use super::derive::{AddMapKind, Out, View};
use super::kinds::{self, Owner, key};
use super::library::{self, ITEM_BASE, LISTS};
use super::world_order_tree::{self as tree, CountScope, CountSlot, LayeredWrites, ReadDerived, Tree, TreeKind};
use crate::keyspace::val::{Val, put_u64};
use crate::log::format::FieldRef;

const ITEM_ORDER_EDGE: u64 = 410;
const ITEM_ORDER_COUNT: AddMapKind = AddMapKind::new(411);
const ITEM_ORDER_MARKS: AddMapKind = AddMapKind::new(412);
const ITEM_VALUED: u64 = 413;

pub static ITEM_ORDER: TreeKind =
    TreeKind::with_slot_counts(ITEM_ORDER_EDGE, ITEM_ORDER_COUNT, ITEM_ORDER_MARKS, |prefix| prefix.len() == 16);

pub const VALUED: CountSlot = CountSlot::Marked(0);
pub const ALL: CountScope = CountScope::Every;
pub const WITH_VALUE: CountScope = CountScope::Marked(0);

pub fn tree_of(e: u64, list: u64) -> Tree {
    let mut space = Vec::new();
    put_u64(&mut space, e);
    put_u64(&mut space, list);
    Tree::new(&ITEM_ORDER, space)
}

pub fn leaf(position: u64, item: u64) -> [u8; 16] {
    let mut k = [0; 16];
    k[..8].copy_from_slice(&position.to_be_bytes());
    k[8..].copy_from_slice(&item.to_be_bytes());
    k
}

pub fn parse_leaf(k: &[u8]) -> Result<(u64, u64), StoreError> {
    let bad = || StoreError::Entry("item order leaf: not 16 bytes".into());
    let position = u64::from_be_bytes(k.get(..8).ok_or_else(bad)?.try_into().map_err(|_| bad())?);
    let item = u64::from_be_bytes(k.get(8..16).ok_or_else(bad)?.try_into().map_err(|_| bad())?);
    Ok((position, item))
}

fn valued_key(e: u64, list: u64, item: u64) -> Vec<u8> {
    let mut k = key::ids(ITEM_VALUED, e, list);
    put_u64(&mut k, item);
    k
}

/// `(list, item)` whose value `f` holds.
pub fn item_of_field(f: &FieldRef) -> Option<(u64, u64)> {
    match f {
        FieldRef::Code(n) if *n >= ITEM_BASE => Some(((n - ITEM_BASE) % LISTS, (n - ITEM_BASE) / LISTS)),
        _ => None,
    }
}

/// `out` so far as a layer: a deriver's own writes aren't in the view it is given.
pub(super) fn written(out: &Out) -> BTreeMap<Vec<u8>, Val> {
    let mut layer = BTreeMap::new();
    for (k, v) in &out.entries {
        super::derive::apply(&mut layer, k.clone(), v.clone());
    }
    layer
}

fn has_value(view: &View, e: u64, list: u64, item: u64) -> Result<bool, StoreError> {
    Ok(kinds::text_size(view, Owner::Entity(e), &library::item_field(list, item))?.is_some_and(|n| n > 0))
}

/// An item was placed, moved or removed; `from`/`to` are its old and new positions.
pub fn placed(
    view: &View,
    out: &mut Out,
    e: u64,
    list: u64,
    item: u64,
    from: Option<u64>,
    to: Option<u64>,
) -> Result<(), StoreError> {
    if from == to {
        return Ok(());
    }
    let layer = written(out);
    let v = view.with_layer(&layer);
    let t = tree_of(e, list);
    let mut w = LayeredWrites::new(&v);
    let marked = w.read(&valued_key(e, list, item))?.is_some();
    if let Some(p) = from {
        let k = leaf(p, item);
        if tree::contains_entry(&w, &t, &k)? {
            tree::remove_entry(&mut w, &t, &k, if marked { &[VALUED] } else { &[] })?;
        }
    }
    match to {
        Some(p) => {
            let k = leaf(p, item);
            let valued = has_value(&v, e, list, item)?;
            if !tree::contains_entry(&w, &t, &k)? {
                tree::insert_entry(&mut w, &t, &k, if valued { &[VALUED] } else { &[] })?;
            }
            if valued {
                w.put(valued_key(e, list, item), Vec::new());
            } else {
                w.del(valued_key(e, list, item));
            }
        }
        None => w.del(valued_key(e, list, item)),
    }
    w.finish(out);
    Ok(())
}

/// An entity field's text was written; `now` is whether it is non-empty. Updates the `VALUED` mark of an item field.
pub fn value_written(view: &View, out: &mut Out, e: u64, f: &FieldRef, now: bool) -> Result<(), StoreError> {
    let Some((list, item)) = item_of_field(f) else {
        return Ok(());
    };
    let layer = written(out);
    let v = view.with_layer(&layer);
    let marked = v.get(&valued_key(e, list, item))?.is_some();
    if marked == now {
        return Ok(());
    }
    let Some(position) = position_of(&v, e, list, item)? else {
        return Ok(());
    };
    let t = tree_of(e, list);
    let mut w = LayeredWrites::new(&v);
    let k = leaf(position, item);
    if tree::contains_entry(&w, &t, &k)? {
        tree::add_slot_count(&mut w, &t, &k, VALUED, if now { 1 } else { -1 })?;
        if now {
            w.put(valued_key(e, list, item), Vec::new());
        } else {
            w.del(valued_key(e, list, item));
        }
    }
    w.finish(out);
    Ok(())
}

/// Drops every list index of entity `e`.
pub fn entity_gone(view: &View, out: &mut Out, e: u64) -> Result<(), StoreError> {
    let layer = written(out);
    let v = view.with_layer(&layer);
    let mut w = LayeredWrites::new(&v);
    clear_entity(&mut w, e)?;
    w.finish(out);
    Ok(())
}

fn clear_entity(w: &mut LayeredWrites, e: u64) -> Result<(), StoreError> {
    let mut space = Vec::new();
    put_u64(&mut space, e);
    for mut prefix in [key::of(ITEM_ORDER_EDGE), ITEM_ORDER_COUNT.prefix(), ITEM_ORDER_MARKS.prefix()] {
        prefix.extend_from_slice(&space);
        for (k, _) in w.read_under(&prefix)? {
            w.del(k);
        }
    }
    for (k, _) in w.read_under(&key::id(ITEM_VALUED, e))? {
        w.del(k);
    }
    Ok(())
}

pub fn position_of(view: &View, e: u64, list: u64, item: u64) -> Result<Option<u64>, StoreError> {
    let mut k = key::ids(key::ITEM_AT, e, list);
    put_u64(&mut k, item);
    view.get(&k)?
        .map(|b| library::parse_position(&b).map(|(p, _)| p))
        .transpose()
}

pub fn item_at_position(view: &View, e: u64, list: u64, position: u64) -> Result<Option<u64>, StoreError> {
    let mut k = key::ids(key::ITEM, e, list);
    put_u64(&mut k, position);
    view.get(&k)?
        .map(|b| crate::log::format::get_uvarint(&b, &mut 0).map_err(|_| StoreError::Entry("bad item key".into())))
        .transpose()
}

pub fn count(view: &View, e: u64, list: u64, scope: CountScope) -> Result<u64, StoreError> {
    tree::count(view, &tree_of(e, list), scope)
}

/// Count of the list's items in `scope` before `(position, item)`; `item` 0 means the position itself.
pub fn rank_before(
    view: &View,
    e: u64,
    list: u64,
    position: u64,
    item: u64,
    scope: CountScope,
) -> Result<u64, StoreError> {
    tree::rank(view, &tree_of(e, list), &leaf(position, item), scope)
}

/// `(position, item)` at 0-based `rank` among the list's items in `scope`.
pub fn select(view: &View, e: u64, list: u64, scope: CountScope, rank: u64) -> Result<Option<(u64, u64)>, StoreError> {
    tree::from_rank(view, &tree_of(e, list), scope, rank, 1)?
        .first()
        .map(|k| parse_leaf(k))
        .transpose()
}
/// Every `(position, item)` of a list in order. Test-only: reads the whole list.
#[cfg(test)]
pub fn all(view: &View, e: u64, list: u64) -> Result<Vec<(u64, u64)>, StoreError> {
    let n = count(view, e, list, ALL)?;
    tree::from_rank(view, &tree_of(e, list), ALL, 0, n as usize)?
        .iter()
        .map(|k| parse_leaf(k))
        .collect()
}
