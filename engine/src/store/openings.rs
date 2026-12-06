//! A tree's openings in card order (`docs/design/ordered-lists.md`, "Openings and card greetings"), answered from
//! counted structures: an opening's number, the opening at a number, and the count, each in a number of node reads
//! bounded by the key length plus one per member card.
//!
//! The openings are laid out as: each member card's greetings in card order (`card`), each greeting after the openings
//! of its group, the current version last, so the opening that stands in for it is in the greeting's place; then group
//! 0; then every other group (a greeting gone from its card, or a card that isn't a member) by group number.
//!
//! Per tree `t`, kept current by every write:
//! - `BY_GROUP (t)`: every opening of a greeting group, `(group, message)`, marked LIVE while its greeting is on its card.
//! - `BY_CARD (t)`: every opening of a greeting that is one of its card's items, `(card, item position, message)`,
//!   marked HELD while it stands in for that greeting.
//! - `STANDIN (t, group)`: the opening that stands in for the group's greeting: the group's last, linked to that
//!   greeting (`extra.greeting_id`) with exactly its text.
//! - `GREETING_TREES (card, greeting, t)`: the trees with openings of a greeting, so a card change reaches them.
//!
//! A store from before them fills them in steps while it serves (`build_step`), one tree at a time in key order. Writes
//! keep the trees the fill has passed (`built`) and leave the others to it; a read of a tree, or of a member card, it
//! hasn't reached builds what it reads for itself (`with_built`).
//!
//! A store whose greeting groups were ordered newest version first, with the opening holding the greeting first, is
//! converted once at open (`order_step`), before it serves.

use super::StoreError;
use super::derive::{AddMapKind, Out, View};
use super::item_order::{self, ALL, WITH_VALUE};
use super::kinds::{self, Owner, bytes, id, key, parse_loc};
use super::library;
use super::order::{self, List};
use super::world_order_tree::{self as tree, CountScope, CountSlot, LayeredWrites, Part, ReadDerived, Tree, TreeKind};
use super::chat;
use crate::keyspace::val::{get_u64, put_u64};
use crate::log::format::FieldRef;

const BY_GROUP_EDGE: u64 = 420;
const BY_GROUP_COUNT: AddMapKind = AddMapKind::new(421);
const BY_GROUP_MARKS: AddMapKind = AddMapKind::new(422);
const BY_CARD_EDGE: u64 = 423;
const BY_CARD_COUNT: AddMapKind = AddMapKind::new(424);
const BY_CARD_MARKS: AddMapKind = AddMapKind::new(425);
const STANDIN: u64 = 426;
const GREETING_TREES: u64 = 427;
const BUILD_CURSOR: u64 = 428;
const ORDER_CURSOR: u64 = 429;

static BY_GROUP: TreeKind =
    TreeKind::with_slot_counts(BY_GROUP_EDGE, BY_GROUP_COUNT, BY_GROUP_MARKS, |prefix| prefix.len() == 16);
static BY_CARD: TreeKind =
    TreeKind::with_slot_counts(BY_CARD_EDGE, BY_CARD_COUNT, BY_CARD_MARKS, |prefix| prefix.len() == 24);

const LIVE: CountSlot = CountSlot::Marked(0);
const HELD: CountSlot = CountSlot::Marked(0);

const GREETINGS: u64 = 0;
const FIRST_MES: u64 = 13;
const FIRST_MES_ITEM: u64 = 21;
const DEFAULT_EPOCH: u64 = 23;
const DEFAULT_POSITION: &[u8] = b"ext:greeting_default_position";
const GREETING_ID: &[u8] = b"greeting_id";

const GROUP_SPAN: u64 = 1 << 32;

fn by_group(t: u64) -> Tree {
    let mut space = Vec::new();
    put_u64(&mut space, t);
    Tree::new(&BY_GROUP, space)
}

fn by_card(t: u64) -> Tree {
    let mut space = Vec::new();
    put_u64(&mut space, t);
    Tree::new(&BY_CARD, space)
}

fn group_leaf(g: u64, m: u64) -> [u8; 16] {
    let mut k = [0; 16];
    k[..8].copy_from_slice(&g.to_be_bytes());
    k[8..].copy_from_slice(&m.to_be_bytes());
    k
}

fn card_leaf(c: u64, position: u64, m: u64) -> [u8; 24] {
    let mut k = [0; 24];
    k[..8].copy_from_slice(&c.to_be_bytes());
    k[8..16].copy_from_slice(&position.to_be_bytes());
    k[16..].copy_from_slice(&m.to_be_bytes());
    k
}

fn bad(what: &str) -> StoreError {
    StoreError::Entry(format!("the openings index: {what}"))
}

/// The card greeting a group of tree `t` holds the openings of, as `(card, greeting id)` (`greetingGroup`).
pub fn greeting_of_group(t: u64, g: u64) -> Option<(u64, u64)> {
    match g {
        0 => None,
        g if g < GROUP_SPAN => Some((t, g - 1)),
        g => (g % GROUP_SPAN).checked_sub(1).map(|i| (g / GROUP_SPAN, i)),
    }
}

pub fn group_of(t: u64, c: u64, i: u64) -> Option<u64> {
    if i + 1 >= GROUP_SPAN {
        return None;
    }
    if c == t {
        Some(i + 1)
    } else {
        c.checked_mul(GROUP_SPAN).map(|base| base + i + 1)
    }
}

/// Where a card greeting is: the card's default, one of its items (at its position), or none of the card's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Gone,
    Default,
    Item(u64),
}

/// A write's values not in the view yet: the record being derived can't be read back.
#[derive(Default, Clone, Copy)]
pub struct Written<'a> {
    pub first_mes: Option<Option<&'a [u8]>>,
    pub default_id: Option<u64>,
    pub item: Option<(u64, Option<&'a [u8]>)>,
}

fn whole_number(json: &[u8]) -> Option<u64> {
    std::str::from_utf8(json).ok()?.parse().ok()
}

fn json_number(view: &View, c: u64, f: &FieldRef) -> Result<Option<u64>, StoreError> {
    Ok(super::history::json_value(view, c, f)?.and_then(|j| whole_number(&j)))
}

fn is_character(view: &View, c: u64) -> Result<bool, StoreError> {
    Ok(matches!(library::entity_info(view, c)?, Some((library::CHARACTER, _, _))))
}

fn text_is_set(view: &View, c: u64, f: &FieldRef) -> Result<bool, StoreError> {
    Ok(kinds::text_size(view, Owner::Entity(c), f)?.is_some_and(|n| n > 0))
}

fn default_id(view: &View, c: u64, w: &Written) -> Result<u64, StoreError> {
    match w.default_id {
        Some(d) => Ok(d),
        None => Ok(json_number(view, c, &FieldRef::Code(FIRST_MES_ITEM))?.unwrap_or(0)),
    }
}

fn first_mes_set(view: &View, c: u64, w: &Written) -> Result<bool, StoreError> {
    match w.first_mes {
        Some(t) => Ok(t.is_some_and(|t| !t.is_empty())),
        None => text_is_set(view, c, &FieldRef::Code(FIRST_MES)),
    }
}

pub fn kind_of(view: &View, c: u64, i: u64, w: &Written) -> Result<Kind, StoreError> {
    if !is_character(view, c)? {
        return Ok(Kind::Gone);
    }
    if first_mes_set(view, c, w)? && default_id(view, c, w)? == i {
        return Ok(Kind::Default);
    }
    let Some(position) = item_order::position_of(view, c, GREETINGS, i)? else {
        return Ok(Kind::Gone);
    };
    let valued = match w.item {
        Some((item, t)) if item == i => t.is_some_and(|t| !t.is_empty()),
        _ => text_is_set(view, c, &library::item_field(GREETINGS, i))?,
    };
    Ok(if valued { Kind::Item(position) } else { Kind::Gone })
}

fn greeting_text(view: &View, c: u64, i: u64, kind: Kind, w: &Written) -> Result<Option<Vec<u8>>, StoreError> {
    match kind {
        Kind::Gone => Ok(None),
        Kind::Default => match w.first_mes {
            Some(t) => Ok(t.map(<[u8]>::to_vec)),
            None => kinds::text_value(view, c, &FieldRef::Code(FIRST_MES)),
        },
        Kind::Item(_) => match w.item {
            Some((item, t)) if item == i => Ok(t.map(<[u8]>::to_vec)),
            _ => kinds::text_value(view, c, &library::item_field(GREETINGS, i)),
        },
    }
}

pub fn text_of(view: &View, c: u64, i: u64, kind: Kind) -> Result<Option<Vec<u8>>, StoreError> {
    greeting_text(view, c, i, kind, &Written::default())
}

/// A card's greetings in order (`greetingModelOf`, those with text): its items with text by position, its default
/// among them after the first `default_at` items (of all items, as `ext:greeting_default_position` counts them).
#[derive(Debug, Clone, Copy)]
pub struct Card {
    pub id: u64,
    items: u64,
    valued: u64,
    pub default: Option<u64>,
    default_at: u64,
    default_rank: u64,
    pub epoch: u64,
}

impl Card {
    pub fn greetings(&self) -> u64 {
        self.valued + u64::from(self.default.is_some())
    }
}

pub fn card(view: &View, c: u64) -> Result<Card, StoreError> {
    let empty = Card { id: c, items: 0, valued: 0, default: None, default_at: 0, default_rank: 0, epoch: 0 };
    if !is_character(view, c)? {
        return Ok(empty);
    }
    let items = item_order::count(view, c, GREETINGS, ALL)?;
    let valued = item_order::count(view, c, GREETINGS, WITH_VALUE)?;
    let w = Written::default();
    let default = if first_mes_set(view, c, &w)? { Some(default_id(view, c, &w)?) } else { None };
    let default_at = match json_number(view, c, &FieldRef::Key(DEFAULT_POSITION.to_vec()))? {
        Some(at) if at <= items => at,
        _ => 0,
    };
    let default_rank = if default_at >= items {
        valued
    } else {
        let (position, item) = item_order::select(view, c, GREETINGS, ALL, default_at)?
            .ok_or_else(|| bad("an item rank past the count"))?;
        item_order::rank_before(view, c, GREETINGS, position, item, WITH_VALUE)?
    };
    let epoch = json_number(view, c, &FieldRef::Code(DEFAULT_EPOCH))?.unwrap_or(0);
    Ok(Card { id: c, items, valued, default, default_at, default_rank, epoch })
}

/// The greeting at a 0-based place among the card's, with where it is.
pub fn greeting_at(view: &View, card: &Card, r: u64) -> Result<Option<(u64, Kind)>, StoreError> {
    if let Some(d) = card.default {
        if r == card.default_rank {
            return Ok(Some((d, Kind::Default)));
        }
    }
    let e = if card.default.is_some() && r > card.default_rank { r - 1 } else { r };
    Ok(item_order::select(view, card.id, GREETINGS, WITH_VALUE, e)?.map(|(position, item)| (item, Kind::Item(position))))
}

/// Whether the default comes before the item at `position`.
fn default_before(view: &View, card: &Card, position: u64, item: u64) -> Result<bool, StoreError> {
    Ok(card.default.is_some() && item_order::rank_before(view, card.id, GREETINGS, position, item, ALL)? >= card.default_at)
}

pub fn greeting_rank(view: &View, card: &Card, i: u64, kind: Kind) -> Result<Option<u64>, StoreError> {
    Ok(match kind {
        Kind::Gone => None,
        Kind::Default => Some(card.default_rank),
        Kind::Item(position) => Some(
            item_order::rank_before(view, card.id, GREETINGS, position, i, WITH_VALUE)?
                + u64::from(default_before(view, card, position, i)?),
        ),
    })
}

fn message_link(view: &View, m: u64) -> Result<Option<u64>, StoreError> {
    let Some(b) = view.get(&Owner::Message(m).value_key(&FieldRef::Key(GREETING_ID.to_vec())))? else {
        return Ok(None);
    };
    let (r, _) = view.record(parse_loc(&b)?.pos)?;
    Ok(whole_number(bytes(&r, 2)))
}

/// A message's values a write is changing, not in the view yet.
#[derive(Default, Clone, Copy)]
struct MessageWritten<'a> {
    m: u64,
    text: Option<Option<&'a [u8]>>,
    link: Option<Option<u64>>,
}

/// Whether opening `m` holds group `g`'s greeting, `kind` where that greeting is: is linked to it with exactly its
/// text, as the view (and the writes given) leave them.
fn holds_with(
    view: &View,
    t: u64,
    g: u64,
    kind: Kind,
    m: u64,
    card_written: &Written,
    message_written: &MessageWritten,
) -> Result<bool, StoreError> {
    let Some((c, i)) = greeting_of_group(t, g) else {
        return Ok(false);
    };
    if kind == Kind::Gone {
        return Ok(false);
    }
    let mine = message_written.m == m;
    let link = match message_written.link {
        Some(link) if mine => link,
        _ => message_link(view, m)?,
    };
    if link != Some(i) {
        return Ok(false);
    }
    let Some(greeting) = greeting_text(view, c, i, kind, card_written)? else {
        return Ok(false);
    };
    let text = match message_written.text {
        Some(text) if mine => text.map(<[u8]>::to_vec),
        _ => kinds::text_value_of(view, Owner::Message(m), &FieldRef::Code(chat::MES))?,
    };
    Ok(text.as_deref() == Some(&greeting[..]))
}

/// Whether opening `m` of tree `t` holds group `g`'s greeting as the view leaves them.
pub fn holds(view: &View, t: u64, g: u64, m: u64) -> Result<bool, StoreError> {
    let kind = match greeting_of_group(t, g) {
        Some((c, i)) => kind_of(view, c, i, &Written::default())?,
        None => return Ok(false),
    };
    holds_with(view, t, g, kind, m, &Written::default(), &MessageWritten::default())
}

/// The opening that stands in for group `g`'s greeting, as the view (and the writes given) leave it: the group's
/// last, when it holds the greeting.
fn stand_in(
    view: &View,
    t: u64,
    g: u64,
    kind: Kind,
    card_written: &Written,
    message_written: &MessageWritten,
) -> Result<Option<u64>, StoreError> {
    let Some(last) = order::last(view, List::roots(t, g))? else {
        return Ok(None);
    };
    Ok(holds_with(view, t, g, kind, last, card_written, message_written)?.then_some(last))
}

fn standin_key(t: u64, g: u64) -> Vec<u8> {
    key::ids(STANDIN, t, g)
}

pub fn standin(view: &impl ReadDerived, t: u64, g: u64) -> Result<Option<u64>, StoreError> {
    view.read(&standin_key(t, g))?
        .map(|b| kinds::parse_varints::<1>(&b).map(|[m]| m))
        .transpose()
}

fn greeting_trees_key(c: u64, i: u64, t: u64) -> Vec<u8> {
    let mut k = key::ids(GREETING_TREES, c, i);
    put_u64(&mut k, t);
    k
}

/// Sets which opening stands in for group `g`'s greeting, its openings being in `BY_CARD` when `kind` is an item.
fn set_standin(w: &mut LayeredWrites, t: u64, g: u64, kind: Kind, now: Option<u64>) -> Result<(), StoreError> {
    let was = standin(w, t, g)?;
    if was == now {
        return Ok(());
    }
    if let (Kind::Item(position), Some((c, _))) = (kind, greeting_of_group(t, g)) {
        for (m, by) in [(was, -1), (now, 1)] {
            if let Some(m) = m {
                let k = card_leaf(c, position, m);
                if tree::contains_entry(w, &by_card(t), &k)? {
                    tree::add_slot_count(w, &by_card(t), &k, HELD, by)?;
                }
            }
        }
    }
    match now {
        Some(m) => w.put(standin_key(t, g), kinds::varints(&[m])),
        None => w.del(standin_key(t, g)),
    }
    Ok(())
}

fn refresh(
    w: &mut LayeredWrites,
    t: u64,
    g: u64,
    kind: Kind,
    card_written: &Written,
    message_written: &MessageWritten,
) -> Result<(), StoreError> {
    let now = w.with_view(|v| stand_in(v, t, g, kind, card_written, message_written))?;
    set_standin(w, t, g, kind, now)
}

fn current_kind(w: &LayeredWrites, t: u64, g: u64) -> Result<Kind, StoreError> {
    match greeting_of_group(t, g) {
        Some((c, i)) => w.with_view(|v| kind_of(v, c, i, &Written::default())),
        None => Ok(Kind::Gone),
    }
}

fn add_opening(w: &mut LayeredWrites, t: u64, g: u64, m: u64, kind: Kind) -> Result<(), StoreError> {
    let Some((c, i)) = greeting_of_group(t, g) else {
        return Ok(());
    };
    let k = group_leaf(g, m);
    if !tree::contains_entry(w, &by_group(t), &k)? {
        tree::insert_entry(w, &by_group(t), &k, if kind == Kind::Gone { &[] } else { &[LIVE] })?;
    }
    if let Kind::Item(position) = kind {
        let k = card_leaf(c, position, m);
        if !tree::contains_entry(w, &by_card(t), &k)? {
            tree::insert_entry(w, &by_card(t), &k, &[])?;
        }
    }
    w.put(greeting_trees_key(c, i, t), Vec::new());
    Ok(())
}

fn remove_opening(w: &mut LayeredWrites, t: u64, g: u64, m: u64, kind: Kind) -> Result<(), StoreError> {
    let Some((c, i)) = greeting_of_group(t, g) else {
        return Ok(());
    };
    let held = standin(w, t, g)? == Some(m);
    let k = group_leaf(g, m);
    if tree::contains_entry(w, &by_group(t), &k)? {
        tree::remove_entry(w, &by_group(t), &k, if kind == Kind::Gone { &[] } else { &[LIVE] })?;
    }
    if let Kind::Item(position) = kind {
        let k = card_leaf(c, position, m);
        if tree::contains_entry(w, &by_card(t), &k)? {
            tree::remove_entry(w, &by_card(t), &k, if held { &[HELD] } else { &[] })?;
        }
    }
    if held {
        w.del(standin_key(t, g));
    }
    if w.with_view(|v| order::count(v, List::roots(t, g)))? == 0 {
        w.del(greeting_trees_key(c, i, t));
    }
    Ok(())
}

/// A tree the fill hasn't reached still drops `GREETING_TREES` for a group it empties: the fill writes only those of
/// the groups it finds.
fn forget_if_emptied(w: &mut LayeredWrites, t: u64, from: Option<u64>) -> Result<(), StoreError> {
    let Some(g) = from.filter(|g| *g != 0) else {
        return Ok(());
    };
    let Some((c, i)) = greeting_of_group(t, g) else {
        return Ok(());
    };
    if w.with_view(|v| order::count(v, List::roots(t, g)))? == 0 {
        w.del(greeting_trees_key(c, i, t));
    }
    Ok(())
}

fn layered<T>(
    view: &View,
    out: &mut Out,
    f: impl FnOnce(&mut LayeredWrites) -> Result<T, StoreError>,
) -> Result<T, StoreError> {
    let layer = item_order::written(out);
    let v = view.with_layer(&layer);
    let mut w = LayeredWrites::new(&v);
    let r = f(&mut w)?;
    w.finish(out);
    Ok(r)
}

/// An opening of tree `t` moved between greeting groups: `from` the group it was in, `to` the one it is in; None when it
/// wasn't, or isn't, one of the tree's openings. Called once the move is in `out`.
pub fn opening_moved(
    view: &View,
    out: &mut Out,
    t: u64,
    m: u64,
    from: Option<u64>,
    to: Option<u64>,
) -> Result<(), StoreError> {
    if from.is_none_or(|g| g == 0) && to.is_none_or(|g| g == 0) {
        return Ok(());
    }
    if !built(view, t)? {
        return layered(view, out, |w| forget_if_emptied(w, t, from));
    }
    layered(view, out, |w| {
        let none = MessageWritten::default();
        if from == to {
            let g = from.expect("checked above");
            let kind = current_kind(w, t, g)?;
            return refresh(w, t, g, kind, &Written::default(), &none);
        }
        if let Some(g) = from.filter(|g| *g != 0) {
            let kind = current_kind(w, t, g)?;
            remove_opening(w, t, g, m, kind)?;
            refresh(w, t, g, kind, &Written::default(), &none)?;
        }
        if let Some(g) = to.filter(|g| *g != 0) {
            let kind = current_kind(w, t, g)?;
            add_opening(w, t, g, m, kind)?;
            refresh(w, t, g, kind, &Written::default(), &none)?;
        }
        Ok(())
    })
}

fn message_written(view: &View, out: &mut Out, written: MessageWritten) -> Result<(), StoreError> {
    let m = written.m;
    let Some((l, _)) = chat::message_entry(view, m)? else {
        return Ok(());
    };
    let (rec, _) = view.record(l.pos)?;
    if chat::parent_of(view, m, &rec)?.is_some() {
        return Ok(());
    }
    let t = id(&rec, chat::APPEND_OWNER);
    if !built(view, t)? {
        return Ok(());
    }
    let g = chat::group_of(view, m)?;
    if g == 0 || order::last(view, List::roots(t, g))? != Some(m) {
        return Ok(());
    }
    layered(view, out, |w| {
        let kind = current_kind(w, t, g)?;
        refresh(w, t, g, kind, &Written::default(), &written)
    })
}

/// A message's text written: `now` what it is to be.
pub fn message_text_written(view: &View, out: &mut Out, m: u64, now: Option<&[u8]>) -> Result<(), StoreError> {
    message_written(view, out, MessageWritten { m, text: Some(now), link: None })
}

/// A message's JSON value written: `now` what it is to be.
pub fn message_value_written(
    view: &View,
    out: &mut Out,
    m: u64,
    f: &FieldRef,
    now: Option<&[u8]>,
) -> Result<(), StoreError> {
    if *f != FieldRef::Key(GREETING_ID.to_vec()) {
        return Ok(());
    }
    message_written(view, out, MessageWritten { m, text: None, link: Some(now.and_then(whole_number)) })
}

/// Greeting `i` of card `c` changed from `was` to where `card_written` leaves it: each tree with openings of it
/// follows. Costs O(log n) for each of those openings.
fn greeting_changed(view: &View, out: &mut Out, c: u64, i: u64, was: Kind, card_written: &Written) -> Result<(), StoreError> {
    layered(view, out, |w| {
        let now = w.with_view(|v| kind_of(v, c, i, card_written))?;
        let prefix = key::ids(GREETING_TREES, c, i);
        for (k, _) in w.read_under(&prefix)? {
            let t = get_u64(&k, &mut prefix.len()).ok_or_else(|| bad("a greeting's tree key"))?;
            if !w.with_view(|v| built(v, t))? {
                continue;
            }
            let Some(g) = group_of(t, c, i) else {
                continue;
            };
            if was != now {
                let held = standin(w, t, g)?;
                let openings = w.with_view(|v| order::all(v, List::roots(t, g)))?;
                for m in openings {
                    let leaf = group_leaf(g, m);
                    if (was == Kind::Gone) != (now == Kind::Gone) && tree::contains_entry(w, &by_group(t), &leaf)? {
                        tree::add_slot_count(w, &by_group(t), &leaf, LIVE, if now == Kind::Gone { -1 } else { 1 })?;
                    }
                    if let Kind::Item(position) = was {
                        let leaf = card_leaf(c, position, m);
                        if tree::contains_entry(w, &by_card(t), &leaf)? {
                            tree::remove_entry(w, &by_card(t), &leaf, if held == Some(m) { &[HELD] } else { &[] })?;
                        }
                    }
                    if let Kind::Item(position) = now {
                        let leaf = card_leaf(c, position, m);
                        if !tree::contains_entry(w, &by_card(t), &leaf)? {
                            tree::insert_entry(w, &by_card(t), &leaf, &[])?;
                        }
                    }
                }
                w.del(standin_key(t, g));
            }
            refresh(w, t, g, now, card_written, &MessageWritten::default())?;
        }
        Ok(())
    })
}

/// Item `i` of entity `e`'s greeting list placed, moved or taken out (`was` where it was), once that is in `out`.
pub fn item_placed(view: &View, out: &mut Out, e: u64, list: u64, i: u64, was: Kind) -> Result<(), StoreError> {
    if list != GREETINGS || !is_character(view, e)? {
        return Ok(());
    }
    greeting_changed(view, out, e, i, was, &Written::default())
}

pub fn kind_before(view: &View, e: u64, list: u64, i: u64) -> Result<Kind, StoreError> {
    if list != GREETINGS {
        return Ok(Kind::Gone);
    }
    kind_of(view, e, i, &Written::default())
}

/// An entity's text written, before the view has it: `now` what it is to be.
pub fn card_text_written(view: &View, out: &mut Out, e: u64, f: &FieldRef, now: Option<&[u8]>) -> Result<(), StoreError> {
    let FieldRef::Code(n) = f else {
        return Ok(());
    };
    let (i, written) = if *n == FIRST_MES {
        (default_id(view, e, &Written::default())?, Written { first_mes: Some(now), ..Written::default() })
    } else {
        match item_order::item_of_field(f) {
            Some((GREETINGS, item)) => (item, Written { item: Some((item, now)), ..Written::default() }),
            _ => return Ok(()),
        }
    };
    if !is_character(view, e)? {
        return Ok(());
    }
    let was = kind_of(view, e, i, &Written::default())?;
    greeting_changed(view, out, e, i, was, &written)
}

/// An entity's JSON value written, before the view has it: `now` what it is to be.
pub fn card_value_written(view: &View, out: &mut Out, e: u64, f: &FieldRef, now: Option<&[u8]>) -> Result<(), StoreError> {
    if *f != FieldRef::Code(FIRST_MES_ITEM) || !is_character(view, e)? {
        return Ok(());
    }
    let none = Written::default();
    let old = default_id(view, e, &none)?;
    let new = now.and_then(whole_number).unwrap_or(0);
    if old == new {
        return Ok(());
    }
    let written = Written { default_id: Some(new), ..none };
    for i in [old, new] {
        let was = kind_of(view, e, i, &none)?;
        let mut step = Out::default();
        greeting_changed(&view.with_layer(&item_order::written(out)), &mut step, e, i, was, &written)?;
        out.entries.extend(step.entries);
    }
    Ok(())
}

/// A card entity about to go: each tree with openings of its greetings keeps them as openings of no card greeting.
pub fn card_gone(view: &View, out: &mut Out, c: u64) -> Result<(), StoreError> {
    let prefix = key::id(GREETING_TREES, c);
    let mut greetings = Vec::new();
    for (k, _) in view.scan(&prefix, &key::prefix_end(&prefix), usize::MAX)? {
        let i = get_u64(&k, &mut prefix.len()).ok_or_else(|| bad("a greeting's tree key"))?;
        if greetings.last() != Some(&i) {
            greetings.push(i);
        }
    }
    for i in greetings {
        let was = kind_of(view, c, i, &Written::default())?;
        let layer = item_order::written(out);
        let lv = view.with_layer(&layer);
        let mut step = Out::default();
        let gone = Written { first_mes: Some(None), item: Some((i, None)), ..Written::default() };
        greeting_changed(&lv, &mut step, c, i, was, &gone)?;
        drop(lv);
        out.entries.extend(step.entries);
    }
    Ok(())
}

/// Builds tree `t`'s structures for group `g` from its list, by the rule the writes keep. Answers how many openings.
fn build_group(w: &mut LayeredWrites, t: u64, g: u64) -> Result<usize, StoreError> {
    let kind = current_kind(w, t, g)?;
    let openings = w.with_view(|v| order::all(v, List::roots(t, g)))?;
    for &m in &openings {
        add_opening(w, t, g, m, kind)?;
    }
    refresh(w, t, g, kind, &Written::default(), &MessageWritten::default())?;
    Ok(openings.len())
}

fn clear_tree(w: &mut LayeredWrites, t: u64) -> Result<(), StoreError> {
    tree::remove_all(w, &by_group(t))?;
    tree::remove_all(w, &by_card(t))?;
    for (k, _) in w.read_under(&key::id(STANDIN, t))? {
        w.del(k);
    }
    Ok(())
}

fn root_groups() -> Vec<u8> {
    let mut groups = key::of(order::LIST_GROUPS);
    put_u64(&mut groups, order::ROOTS);
    groups
}

fn tree_groups(t: u64) -> Vec<u8> {
    let mut k = root_groups();
    put_u64(&mut k, t);
    k
}

/// Whether tree `t`'s structures are built: the fill has passed it, so writes keep them.
pub fn built(view: &View, t: u64) -> Result<bool, StoreError> {
    item_order::filled_past(view, &key::of(BUILD_CURSOR), &tree_groups(t))
}

/// Marks a store that holds nothing yet as filled: every write keeps these structures and the item index from its first.
pub fn mark_built(out: &mut Out) {
    item_order::mark_built(out);
    out.put(key::of(BUILD_CURSOR), Vec::new());
    out.put(key::of(ORDER_CURSOR), Vec::new());
}

/// One step of converting greeting groups from newest version first, with the opening that holds the greeting first:
/// whole trees, until `batch` groups and openings are done. Answers whether more remain.
pub fn order_step(view: &View, out: &mut Out, batch: usize) -> Result<bool, StoreError> {
    let cursor_key = key::of(ORDER_CURSOR);
    let groups = root_groups();
    let mut start = match view.get(&cursor_key)? {
        Some(c) if c.is_empty() => return Ok(false),
        Some(c) => c,
        None => groups.clone(),
    };
    let end = key::prefix_end(&groups);
    let mut done = 0;
    let more = loop {
        let Some((k, _)) = view.scan(&start, &end, 1)?.pop() else {
            break false;
        };
        if done >= batch {
            break true;
        }
        let t = get_u64(&k, &mut groups.len()).ok_or_else(|| bad("a group key"))?;
        done += order_tree(view, out, t)?;
        start = key::prefix_end(&tree_groups(t));
    };
    out.put(cursor_key, if more { start } else { Vec::new() });
    Ok(more)
}

/// Puts each greeting group of tree `t` in the order its openings were made, oldest first, with the one that holds the
/// greeting last, and keeps the tree's structures if they are built. Answers how many groups and openings it read.
fn order_tree(view: &View, out: &mut Out, t: u64) -> Result<usize, StoreError> {
    let prefix = tree_groups(t);
    let mut groups = Vec::new();
    for (k, _) in view.scan(&prefix, &key::prefix_end(&prefix), usize::MAX)? {
        let g = get_u64(&k, &mut prefix.len()).ok_or_else(|| bad("a group key"))?;
        if g != 0 {
            groups.push(g);
        }
    }
    let mut w = order::Writes::new(view);
    let mut done = 1;
    for &g in &groups {
        let list = List::roots(t, g);
        let now = order::all(view, list)?;
        done += now.len() + 1;
        let mut made = Vec::with_capacity(now.len());
        for &m in &now {
            made.push((chat::message_time(view, m)?, m));
        }
        made.sort_unstable();
        let mut wanted: Vec<u64> = made.into_iter().map(|(_, m)| m).collect();
        let mut holder = None;
        for (at, &m) in wanted.iter().enumerate() {
            if holds(view, t, g, m)? {
                holder = Some(at);
                break;
            }
        }
        if let Some(at) = holder {
            let m = wanted.remove(at);
            wanted.push(m);
        }
        if wanted != now {
            for &m in &now {
                order::remove(&mut w, list, m)?;
            }
            for &m in &wanted {
                order::insert(&mut w, list, m, order::Where::Last)?;
            }
        }
    }
    w.finish(out);
    if built(view, t)? {
        layered(view, out, |w| {
            for &g in &groups {
                let kind = current_kind(w, t, g)?;
                refresh(w, t, g, kind, &Written::default(), &MessageWritten::default())?;
            }
            Ok(())
        })?;
    }
    Ok(done)
}

/// Tree `t`'s structures rebuilt whole from its lists, by the rule the writes keep. Answers how many groups and
/// openings it read.
fn build_tree(w: &mut LayeredWrites, t: u64) -> Result<usize, StoreError> {
    clear_tree(w, t)?;
    let prefix = tree_groups(t);
    let mut done = 0;
    for (k, _) in w.read_under(&prefix)? {
        let g = get_u64(&k, &mut prefix.len()).ok_or_else(|| bad("a group key"))?;
        if g != 0 {
            done += build_group(w, t, g)?;
        }
        done += 1;
    }
    Ok(done)
}

/// Runs `read` over `view` as it would be with tree `t` and its member `cards` built: the tree's structures and the
/// cards' item index, made here for those the fill hasn't reached. Costs what building them costs, once the fill has
/// passed them nothing.
pub fn with_built<T>(view: &View, t: u64, cards: &[u64], read: impl FnOnce(&View) -> Result<T, StoreError>) -> Result<T, StoreError> {
    let mut out = Out::default();
    {
        let mut w = LayeredWrites::new(view);
        let mut seen = std::collections::HashSet::new();
        for &c in cards {
            if seen.insert(c) && !item_order::built(view, c)? {
                item_order::build_entity(&mut w, c)?;
            }
        }
        if !built(view, t)? {
            build_tree(&mut w, t)?;
        }
        w.finish(&mut out);
    }
    if out.entries.is_empty() {
        return read(view);
    }
    let layer = item_order::written(&out);
    read(&view.with_layer(&layer))
}

/// One step of filling the item index (`item_order::build_step`), then these structures, from what is stored: whole
/// trees, until `batch` groups and openings are done. Its writes go in one layer, so the step costs O(n log n) for the
/// n it reads. Answers whether more remain.
pub fn build_step(view: &View, out: &mut Out, batch: usize) -> Result<bool, StoreError> {
    if item_order::build_step(view, out, batch)? {
        return Ok(true);
    }
    let cursor_key = key::of(BUILD_CURSOR);
    let groups = root_groups();
    let mut start = match view.get(&cursor_key)? {
        Some(c) if c.is_empty() => return Ok(false),
        Some(c) => item_order::unit_start(&c, &groups),
        None => groups.clone(),
    };
    let end = key::prefix_end(&groups);
    let mut w = LayeredWrites::new(view);
    let mut done = 0;
    let more = loop {
        let Some((k, _)) = view.scan(&start, &end, 1)?.pop() else {
            break false;
        };
        if done >= batch {
            break true;
        }
        let t = get_u64(&k, &mut groups.len()).ok_or_else(|| bad("a group key"))?;
        done += build_tree(&mut w, t)?;
        start = key::prefix_end(&tree_groups(t));
    };
    w.finish(out);
    out.put(cursor_key, if more { start } else { Vec::new() });
    Ok(more)
}

/// One member card's openings: its greetings in card order, each with its group's openings after it.
struct Block {
    card: Card,
    first: bool,
    len: u64,
    default: Option<DefaultGroup>,
}

#[derive(Clone, Copy)]
struct DefaultGroup {
    count: u64,
    held: bool,
    start: u64,
}

impl DefaultGroup {
    fn size(&self) -> u64 {
        1 + self.count - u64::from(self.held)
    }
}

/// How many of tree `t`'s openings of card `c`'s items come before `(c, position)`, and how many of those stand in.
fn by_card_before(view: &View, t: u64, c: u64, position: u64) -> Result<(u64, u64), StoreError> {
    let tr = by_card(t);
    let from = card_leaf(c, 0, 0);
    let to = card_leaf(c, position, 0);
    let all = tree::rank(view, &tr, &to, CountScope::Every)? - tree::rank(view, &tr, &from, CountScope::Every)?;
    let held = tree::rank(view, &tr, &to, CountScope::Marked(0))? - tree::rank(view, &tr, &from, CountScope::Marked(0))?;
    Ok((all, held))
}

fn by_card_of(view: &View, t: u64, c: u64) -> Result<(u64, u64), StoreError> {
    let tr = by_card(t);
    let from = card_leaf(c, 0, 0);
    let rank = |scope| -> Result<u64, StoreError> {
        let below = tree::rank(view, &tr, &from, scope)?;
        let upto = match c.checked_add(1) {
            Some(next) => tree::rank(view, &tr, &card_leaf(next, 0, 0), scope)?,
            None => tree::count(view, &tr, scope)?,
        };
        Ok(upto - below)
    };
    Ok((rank(CountScope::Every)?, rank(CountScope::Marked(0))?))
}

fn not_held_before(view: &View, t: u64, c: u64, position: Option<u64>) -> Result<u64, StoreError> {
    let (all, held) = match position {
        Some(p) => by_card_before(view, t, c, p)?,
        None => by_card_of(view, t, c)?,
    };
    Ok(all - held)
}

fn blocks(view: &View, t: u64, cards: &[u64]) -> Result<Vec<Block>, StoreError> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::with_capacity(cards.len());
    for &c in cards {
        let card = card(view, c)?;
        let first = seen.insert(c);
        if !first {
            out.push(Block { len: card.greetings(), card, first, default: None });
            continue;
        }
        let default = match card.default.and_then(|d| group_of(t, c, d)) {
            Some(group) => {
                let count = order::count(view, List::roots(t, group))?;
                let held = standin(view, t, group)?.is_some();
                let bound = if card.default_at < card.items {
                    Some(item_order::select(view, c, GREETINGS, ALL, card.default_at)?.ok_or_else(|| bad("an item rank"))?.0)
                } else {
                    None
                };
                let start = card.default_rank + not_held_before(view, t, c, bound)?;
                Some(DefaultGroup { count, held, start })
            }
            None => None,
        };
        let (items_all, items_held) = by_card_of(view, t, c)?;
        let len = card.greetings() + items_all - items_held + default.map_or(0, |d| d.count - u64::from(d.held));
        out.push(Block { card, first, len, default });
    }
    Ok(out)
}

/// The key ranges of `BY_GROUP` whose groups are member cards' greetings, sorted: `[from, to)`.
fn member_ranges(t: u64, cards: &[u64]) -> Vec<([u8; 16], Option<[u8; 16]>)> {
    let mut ranges: Vec<_> = cards
        .iter()
        .filter_map(|&c| {
            if c == t {
                Some((group_leaf(1, 0), Some(group_leaf(GROUP_SPAN, 0))))
            } else {
                let from = c.checked_mul(GROUP_SPAN)?;
                Some((group_leaf(from, 0), from.checked_add(GROUP_SPAN).map(|to| group_leaf(to, 0))))
            }
        })
        .collect();
    ranges.sort();
    ranges.dedup();
    ranges
}

/// The other groups' openings: `BY_GROUP` laid out as segments `[from, to)`, each counted in the scope that leaves out
/// member cards' greetings.
fn orphan_segments(t: u64, cards: &[u64]) -> Vec<([u8; 16], Option<[u8; 16]>, CountScope)> {
    let mut out = Vec::new();
    let mut at = [0u8; 16];
    for (from, to) in member_ranges(t, cards) {
        if from > at {
            out.push((at, Some(from), CountScope::Every));
        }
        out.push((from, to, CountScope::Unmarked(0)));
        match to {
            Some(to) => at = to,
            None => return out,
        }
    }
    out.push((at, None, CountScope::Every));
    out
}

fn segment_count(view: &View, t: u64, (from, to, scope): &([u8; 16], Option<[u8; 16]>, CountScope), upto: Option<&[u8; 16]>) -> Result<u64, StoreError> {
    let tr = by_group(t);
    let end = match (to, upto) {
        (Some(to), Some(upto)) => Some(*to.min(upto)),
        (to, upto) => to.or(upto.copied()),
    };
    if end.is_some_and(|end| end <= *from) {
        return Ok(0);
    }
    let below = tree::rank(view, &tr, from, *scope)?;
    let upto = match end {
        Some(end) => tree::rank(view, &tr, &end, *scope)?,
        None => tree::count(view, &tr, *scope)?,
    };
    Ok(upto - below)
}

fn orphans_before(view: &View, t: u64, cards: &[u64], upto: Option<&[u8; 16]>) -> Result<u64, StoreError> {
    let mut n = 0;
    for segment in orphan_segments(t, cards) {
        n += segment_count(view, t, &segment, upto)?;
    }
    Ok(n)
}

/// Tree `t`'s openings with `cards` its member cards in order (a character's tree: the character).
pub struct Openings {
    t: u64,
    cards: Vec<u64>,
    blocks: Vec<Block>,
    in_blocks: u64,
    ungrouped: u64,
    others: u64,
}

/// One of a tree's openings: a card greeting no stored opening stands in for, or a stored opening and, when it stands
/// in for one, its greeting.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Opening {
    Greeting { card: u64, id: u64 },
    Stored { id: u64, holds: Option<(u64, u64)> },
}

impl Openings {
    pub fn of(view: &View, t: u64, cards: &[u64]) -> Result<Openings, StoreError> {
        let blocks = blocks(view, t, cards)?;
        let in_blocks = blocks.iter().map(|b| b.len).sum();
        let ungrouped = order::count(view, List::roots(t, 0))?;
        let others = orphans_before(view, t, cards, None)?;
        Ok(Openings { t, cards: cards.to_vec(), blocks, in_blocks, ungrouped, others })
    }

    pub fn total(&self) -> u64 {
        self.in_blocks + self.ungrouped + self.others
    }

    /// How many of the openings are stored.
    pub fn stored(&self, view: &View) -> Result<u64, StoreError> {
        Ok(self.ungrouped + tree::count(view, &by_group(self.t), CountScope::Every)?)
    }

    pub fn cards(&self) -> impl Iterator<Item = &Card> {
        self.blocks.iter().filter(|b| b.first).map(|b| &b.card)
    }

    fn block_start(&self, c: u64) -> Option<(usize, u64)> {
        let mut start = 0;
        for (j, b) in self.blocks.iter().enumerate() {
            if b.first && b.card.id == c {
                return Some((j, start));
            }
            start += b.len;
        }
        None
    }

    /// Where card `c`'s greeting `i` is among the openings: its own place, or the place of the opening that stands in
    /// for it; with that opening. None when it isn't one of the member cards' greetings.
    pub fn greeting_start(&self, view: &View, c: u64, i: u64) -> Result<Option<(u64, Option<u64>)>, StoreError> {
        let Some((start, standin)) = self.greeting_block(view, c, i)? else {
            return Ok(None);
        };
        let count = match group_of(self.t, c, i) {
            Some(g) => order::count(view, List::roots(self.t, g))?,
            None => 0,
        };
        Ok(Some((start + count - u64::from(standin.is_some()), standin)))
    }

    /// Where card `c`'s greeting `i` and its group's openings begin among the openings, and the opening that stands in
    /// for the greeting. None when it isn't one of the member cards' greetings.
    fn greeting_block(&self, view: &View, c: u64, i: u64) -> Result<Option<(u64, Option<u64>)>, StoreError> {
        let Some((j, start)) = self.block_start(c) else {
            return Ok(None);
        };
        let block = &self.blocks[j];
        let kind = kind_of(view, c, i, &Written::default())?;
        let offset = match kind {
            Kind::Gone => return Ok(None),
            Kind::Default => match block.default {
                Some(d) => d.start,
                None => return Ok(None),
            },
            Kind::Item(position) => {
                let r = greeting_rank(view, &block.card, i, kind)?.ok_or_else(|| bad("a greeting's rank"))?;
                let before_default = default_before(view, &block.card, position, i)?;
                r + not_held_before(view, self.t, c, Some(position))?
                    + match (before_default, block.default) {
                        (true, Some(d)) => d.count - u64::from(d.held),
                        _ => 0,
                    }
            }
        };
        let standin = match group_of(self.t, c, i) {
            Some(g) => standin(view, self.t, g)?,
            None => None,
        };
        Ok(Some((start + offset, standin)))
    }

    /// A stored opening's 0-based place. None when `m` is none of the tree's openings.
    pub fn place_of(&self, view: &View, m: u64) -> Result<Option<u64>, StoreError> {
        let Some((l, _)) = chat::message_entry(view, m)? else {
            return Ok(None);
        };
        let (rec, _) = view.record(l.pos)?;
        if id(&rec, chat::APPEND_OWNER) != self.t || chat::parent_of(view, m, &rec)?.is_some() {
            return Ok(None);
        }
        let g = chat::group_of(view, m)?;
        let list = List::roots(self.t, g);
        if !order::contains(view, list, m)? {
            return Ok(None);
        }
        let q = order::rank(view, list, m)?;
        if g == 0 {
            return Ok(Some(self.in_blocks + q - 1));
        }
        if let Some((c, i)) = greeting_of_group(self.t, g)
            && let Some((start, _)) = self.greeting_block(view, c, i)?
        {
            return Ok(Some(start + q - 1));
        }
        let before = orphans_before(view, self.t, &self.cards, Some(&group_leaf(g, 0)))?;
        Ok(Some(self.in_blocks + self.ungrouped + before + q - 1))
    }

    /// The opening at 1-based place `q` of group `g`, one that stands in for no greeting.
    fn in_group(&self, view: &View, g: u64, q: u64) -> Result<Option<Opening>, StoreError> {
        Ok(order::at_rank(view, List::roots(self.t, g), q)?.map(|m| Opening::Stored { id: m, holds: None }))
    }

    /// The greeting `(c, i)`'s sub-block at offset `q`: its group's openings, then the greeting in its own place or the
    /// opening that stands in for it, which is the group's last.
    fn in_greeting(&self, view: &View, c: u64, i: u64, q: u64) -> Result<Option<Opening>, StoreError> {
        let g = group_of(self.t, c, i).ok_or_else(|| bad("a greeting with no group"))?;
        let standin = standin(view, self.t, g)?;
        let others = order::count(view, List::roots(self.t, g))? - u64::from(standin.is_some());
        if q < others {
            return self.in_group(view, g, q + 1);
        }
        Ok(Some(match standin {
            Some(m) => Opening::Stored { id: m, holds: Some((c, i)) },
            None => Opening::Greeting { card: c, id: i },
        }))
    }

    pub fn at(&self, view: &View, index: u64) -> Result<Option<Opening>, StoreError> {
        let mut index = index;
        for block in &self.blocks {
            if index >= block.len {
                index -= block.len;
                continue;
            }
            let c = block.card.id;
            if !block.first {
                return Ok(greeting_at(view, &block.card, index)?.map(|(i, _)| Opening::Greeting { card: c, id: i }));
            }
            if let Some(d) = block.default {
                if index >= d.start && index < d.start + d.size() {
                    let i = block.card.default.expect("a default group has a default");
                    return self.in_greeting(view, c, i, index - d.start);
                }
                if index >= d.start + d.size() {
                    index -= d.size();
                }
            }
            let item_tree = item_order::tree_of(c, GREETINGS);
            let by_card = by_card(self.t);
            let parts = [
                Part { tree: &item_tree, scope: WITH_VALUE, fixed: Vec::new() },
                Part { tree: &by_card, scope: CountScope::Unmarked(0), fixed: c.to_be_bytes().to_vec() },
            ];
            let Some((position, q)) = tree::merged_select(view, &parts, 8, index)? else {
                return Err(bad("a card's openings past their count"));
            };
            let position = u64::from_be_bytes(position.try_into().expect("8 bytes"));
            let i = item_order::item_at_position(view, c, GREETINGS, position)?.ok_or_else(|| bad("an item position"))?;
            return self.in_greeting(view, c, i, q);
        }
        if index < self.ungrouped {
            return self.in_group(view, 0, index + 1);
        }
        index -= self.ungrouped;
        let tr = by_group(self.t);
        for segment in orphan_segments(self.t, &self.cards) {
            let n = segment_count(view, self.t, &segment, None)?;
            if index >= n {
                index -= n;
                continue;
            }
            let (from, _, scope) = segment;
            let skip = tree::rank(view, &tr, &from, scope)? + index;
            let leaf = tree::from_rank(view, &tr, scope, skip, 1)?.pop().ok_or_else(|| bad("an orphan rank"))?;
            let g = u64::from_be_bytes(leaf[..8].try_into().expect("16 bytes"));
            let before = segment_count(view, self.t, &segment, Some(&group_leaf(g, 0)))?;
            return self.in_group(view, g, index - before + 1);
        }
        Ok(None)
    }
}
