//! A counted index over each entity's item lists (`ITEM (entity, list, position)`): an item's rank, the item at a
//! rank, and a list's count, each read in a number of nodes bounded by the key's length. An item is marked VALUED while
//! its value (`library::item_field`) is a non-empty text.
//!
//! Every write keeps it current; stores from before it fill it once at open (`build_step`). Until then a write that
//! meets an item the index doesn't hold leaves it for the build.

use std::collections::BTreeMap;

use super::StoreError;
use super::derive::{AddMapKind, Out, View};
use super::kinds::{self, Owner, key};
use super::library::{self, ITEM_BASE, LISTS};
use super::world_order_tree::{self as tree, CountScope, CountSlot, LayeredWrites, ReadDerived, Tree, TreeKind};
use crate::keyspace::val::{Val, get_u64, put_u64};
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
    let bad = || StoreError::Entry("an item order leaf isn't 16 bytes".into());
    let position = u64::from_be_bytes(k.get(..8).ok_or_else(bad)?.try_into().map_err(|_| bad())?);
    let item = u64::from_be_bytes(k.get(8..16).ok_or_else(bad)?.try_into().map_err(|_| bad())?);
    Ok((position, item))
}

fn valued_key(e: u64, list: u64, item: u64) -> Vec<u8> {
    let mut k = key::ids(ITEM_VALUED, e, list);
    put_u64(&mut k, item);
    k
}

/// The item a field holds the value of, as `(list, item)`.
pub fn item_of_field(f: &FieldRef) -> Option<(u64, u64)> {
    match f {
        FieldRef::Code(n) if *n >= ITEM_BASE => Some(((n - ITEM_BASE) % LISTS, (n - ITEM_BASE) / LISTS)),
        _ => None,
    }
}

/// What `out` holds so far, to lay over the view: a deriver's own writes aren't in the view it is given.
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

/// An item placed, moved or taken out of its list: `from` the position it had, `to` the one it has.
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

/// An entity field's text written (`now`: whether it is a non-empty text); for an item's field, the item's mark follows.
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

/// An entity gone: every list of its index with it.
pub fn entity_gone(view: &View, out: &mut Out, e: u64) -> Result<(), StoreError> {
    let layer = written(out);
    let v = view.with_layer(&layer);
    let mut w = LayeredWrites::new(&v);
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
    w.finish(out);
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
        .map(|b| crate::log::format::get_uvarint(&b, &mut 0).map_err(|_| StoreError::Entry("an item key".into())))
        .transpose()
}

pub fn count(view: &View, e: u64, list: u64, scope: CountScope) -> Result<u64, StoreError> {
    tree::count(view, &tree_of(e, list), scope)
}

/// How many of the list's items in `scope` come before position `position` (item `item` there, or the place itself
/// when `item` is 0).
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

/// The item at a 0-based rank among the list's items in `scope`, as `(position, item)`.
pub fn select(view: &View, e: u64, list: u64, scope: CountScope, rank: u64) -> Result<Option<(u64, u64)>, StoreError> {
    tree::from_rank(view, &tree_of(e, list), scope, rank, 1)?
        .first()
        .map(|k| parse_leaf(k))
        .transpose()
}

const BUILD_CURSOR: u64 = 414;

/// One step of filling the index from the items already stored. Answers whether more remain.
pub fn build_step(view: &View, out: &mut Out, batch: usize) -> Result<bool, StoreError> {
    let cursor_key = key::of(BUILD_CURSOR);
    let start = view.get(&cursor_key)?.unwrap_or_else(|| key::of(key::ITEM));
    if start.is_empty() {
        return Ok(false);
    }
    let page = view.scan(&start, &key::prefix_end(&key::of(key::ITEM)), batch)?;
    for (k, v) in &page {
        let mut at = key::of(key::ITEM).len();
        let bad = || StoreError::Entry("an item key doesn't decode".into());
        let e = get_u64(k, &mut at).ok_or_else(bad)?;
        let list = get_u64(k, &mut at).ok_or_else(bad)?;
        let position = get_u64(k, &mut at).ok_or_else(bad)?;
        let item = crate::log::format::get_uvarint(v, &mut 0).map_err(|_| bad())?;
        let layer = written(out);
        let lv = view.with_layer(&layer);
        let t = tree_of(e, list);
        if !tree::contains_entry(&lv, &t, &leaf(position, item))? {
            let valued = has_value(&lv, e, list, item)?;
            let mut w = LayeredWrites::new(&lv);
            tree::insert_entry(&mut w, &t, &leaf(position, item), if valued { &[VALUED] } else { &[] })?;
            if valued {
                w.put(valued_key(e, list, item), Vec::new());
            }
            w.finish(out);
        }
    }
    if page.len() == batch {
        let mut next = page.last().expect("a full page").0.clone();
        next.push(0);
        out.put(cursor_key, next);
        Ok(true)
    } else {
        out.put(cursor_key, Vec::new());
        Ok(false)
    }
}

/// Every item of a list in order, as `(position, item)`. For tests: it reads the whole list.
#[cfg(test)]
pub fn all(view: &View, e: u64, list: u64) -> Result<Vec<(u64, u64)>, StoreError> {
    let n = count(view, e, list, ALL)?;
    tree::from_rank(view, &tree_of(e, list), ALL, 0, n as usize)?
        .iter()
        .map(|k| parse_leaf(k))
        .collect()
}
