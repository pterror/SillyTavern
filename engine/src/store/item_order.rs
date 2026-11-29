//! A counted index over each entity's item lists (`ITEM (entity, list, position)`): an item's rank, the item at a
//! rank, and a list's count, each read in a number of nodes bounded by the key's length. An item is marked VALUED while
//! its value (`library::item_field`) is a non-empty text.
//!
//! A store from before it fills it in steps while it serves (`build_step`), one entity at a time in key order. Writes
//! keep the entities the fill has passed (`built`) and leave the others to it; a read of an entity it hasn't reached
//! builds that entity's lists for itself (`openings::with_built`).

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
    if from == to || !built(view, e)? {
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
    if !built(view, e)? {
        return Ok(());
    }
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

/// The fill's cursor: the key of `ITEM` it goes on from, empty once it is done; none before it starts.
const BUILD_CURSOR: u64 = 414;

/// Whether a fill whose cursor is at `cursor_key` has passed every key under `prefix`: none of them is left to it.
pub(super) fn filled_past(view: &View, cursor_key: &[u8], prefix: &[u8]) -> Result<bool, StoreError> {
    Ok(match view.get(cursor_key)? {
        None => false,
        Some(c) if c.is_empty() => true,
        Some(c) => key::prefix_end(prefix) <= c,
    })
}

/// Where a fill over units `base ++ unit id ++ ...` goes on from `cursor`: the start of the unit the cursor is inside
/// of (a cursor from a fill that stopped within one), else the cursor.
pub(super) fn unit_start(cursor: &[u8], base: &[u8]) -> Vec<u8> {
    let mut at = base.len();
    if cursor.starts_with(base)
        && let Some(u) = get_u64(cursor, &mut at)
    {
        let mut unit = base.to_vec();
        put_u64(&mut unit, u);
        if cursor.len() > unit.len() && cursor.starts_with(&unit) {
            return unit;
        }
    }
    cursor.to_vec()
}

/// Whether entity `e`'s lists are in the index: the fill has passed them, so writes keep them.
pub fn built(view: &View, e: u64) -> Result<bool, StoreError> {
    filled_past(view, &key::of(BUILD_CURSOR), &key::id(key::ITEM, e))
}

pub(super) fn mark_built(out: &mut Out) {
    out.put(key::of(BUILD_CURSOR), Vec::new());
}

/// Entity `e`'s lists put in the index as they are stored, over whatever it held of them. Answers how many items.
pub(super) fn build_entity(w: &mut LayeredWrites, e: u64) -> Result<usize, StoreError> {
    clear_entity(w, e)?;
    let prefix = key::id(key::ITEM, e);
    let bad = || StoreError::Entry("an item key doesn't decode".into());
    let found = w.read_under(&prefix)?;
    for (k, v) in &found {
        let mut at = prefix.len();
        let list = get_u64(k, &mut at).ok_or_else(bad)?;
        let position = get_u64(k, &mut at).ok_or_else(bad)?;
        let item = crate::log::format::get_uvarint(v, &mut 0).map_err(|_| bad())?;
        let valued = w.with_view(|v| has_value(v, e, list, item))?;
        tree::insert_entry(w, &tree_of(e, list), &leaf(position, item), if valued { &[VALUED] } else { &[] })?;
        if valued {
            w.put(valued_key(e, list, item), Vec::new());
        }
    }
    Ok(found.len())
}

/// One step of filling the index from the items already stored: whole entities, until `batch` items are done. Its
/// writes go in one layer, so the step costs O(items log n). Answers whether more remain.
pub fn build_step(view: &View, out: &mut Out, batch: usize) -> Result<bool, StoreError> {
    let cursor_key = key::of(BUILD_CURSOR);
    let items = key::of(key::ITEM);
    let mut start = match view.get(&cursor_key)? {
        Some(c) if c.is_empty() => return Ok(false),
        Some(c) => unit_start(&c, &items),
        None => items.clone(),
    };
    let end = key::prefix_end(&items);
    let mut w = LayeredWrites::new(view);
    let mut done = 0;
    let more = loop {
        let Some((k, _)) = view.scan(&start, &end, 1)?.pop() else {
            break false;
        };
        if done >= batch {
            break true;
        }
        let e = get_u64(&k, &mut items.len()).ok_or_else(|| StoreError::Entry("an item key doesn't decode".into()))?;
        done += build_entity(&mut w, e)?.max(1);
        start = key::prefix_end(&key::id(key::ITEM, e));
    };
    w.finish(out);
    out.put(cursor_key, if more { start } else { Vec::new() });
    Ok(more)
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
