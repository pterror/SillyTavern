use std::collections::BTreeMap;

use super::StoreError;
use super::derive::{AddMapKind, Out, View, apply};
use super::kinds::key;
use crate::keyspace::Entries;
use crate::keyspace::val::{Val, map_counts, put_u64};

pub const ORDER_TREE_EDGE: u64 = 225;
pub const ORDER_TREE_COUNT: AddMapKind = AddMapKind::new(226);
pub const ORDER_TREE_SLOT_COUNTS: AddMapKind = AddMapKind::new(227);

pub const ORDER_KEY_BYTES: usize = 16;
pub type OrderKey = [u8; ORDER_KEY_BYTES];

fn corrupt(why: &str) -> StoreError {
    StoreError::Entry(format!("counted order tree: {why}"))
}

// No leaf's key may be a prefix of another's: `is_leaf` tells a leaf from a node's prefix by its form alone.
pub struct TreeKind {
    edge: u64,
    count: AddMapKind,
    slot_counts: Option<AddMapKind>,
    is_leaf: fn(&[u8]) -> bool,
}

pub static WORLD_ORDER: TreeKind = TreeKind {
    edge: ORDER_TREE_EDGE,
    count: ORDER_TREE_COUNT,
    slot_counts: Some(ORDER_TREE_SLOT_COUNTS),
    is_leaf: |prefix| prefix.len() == ORDER_KEY_BYTES,
};

// A space must be a prefix-free encoding, so no tree's keys are another tree's.
pub struct Tree {
    kind: &'static TreeKind,
    space: Vec<u8>,
}

impl Tree {
    pub fn new(kind: &'static TreeKind, space: Vec<u8>) -> Tree {
        Tree { kind, space }
    }

    pub fn count_prefix(kind: &'static TreeKind, space: &[u8]) -> Vec<u8> {
        let mut stored_key = kind.count.prefix();
        stored_key.extend_from_slice(space);
        stored_key
    }
}

impl TreeKind {
    pub const fn new(edge: u64, count: AddMapKind, is_leaf: fn(&[u8]) -> bool) -> TreeKind {
        TreeKind {
            edge,
            count,
            slot_counts: None,
            is_leaf,
        }
    }

    pub const fn with_slot_counts(
        edge: u64,
        count: AddMapKind,
        slot_counts: AddMapKind,
        is_leaf: fn(&[u8]) -> bool,
    ) -> TreeKind {
        TreeKind {
            edge,
            count,
            slot_counts: Some(slot_counts),
            is_leaf,
        }
    }

    pub fn structures(&self) -> Vec<u64> {
        let mut out = vec![self.edge, self.count.id()];
        out.extend(self.slot_counts.map(AddMapKind::id));
        out
    }
}

pub fn order_key(order: u64, entity: u64) -> OrderKey {
    let mut entry = [0; ORDER_KEY_BYTES];
    entry[..8].copy_from_slice(&order.to_be_bytes());
    entry[8..].copy_from_slice(&entity.to_be_bytes());
    entry
}

pub fn entity_of_order_key(entry: &OrderKey) -> u64 {
    u64::from_be_bytes(entry[8..].try_into().expect("8 bytes"))
}

pub trait ReadDerived {
    fn read(&self, stored_key: &[u8]) -> Result<Option<Vec<u8>>, StoreError>;
    fn read_under(&self, prefix: &[u8]) -> Result<Entries, StoreError>;
    fn read_first_in(&self, start: &[u8], end: &[u8]) -> Result<Option<(Vec<u8>, Vec<u8>)>, StoreError>;

    fn read_first_under(&self, prefix: &[u8]) -> Result<Option<(Vec<u8>, Vec<u8>)>, StoreError> {
        self.read_first_in(prefix, &key::prefix_end(prefix))
    }
}

impl ReadDerived for View<'_> {
    fn read(&self, stored_key: &[u8]) -> Result<Option<Vec<u8>>, StoreError> {
        self.get(stored_key)
    }

    fn read_under(&self, prefix: &[u8]) -> Result<Entries, StoreError> {
        self.scan(prefix, &key::prefix_end(prefix), usize::MAX)
    }

    fn read_first_in(&self, start: &[u8], end: &[u8]) -> Result<Option<(Vec<u8>, Vec<u8>)>, StoreError> {
        Ok(self.scan(start, end, 1)?.pop())
    }
}

pub struct LayeredWrites<'v, 'w> {
    view: &'v View<'w>,
    written_so_far: BTreeMap<Vec<u8>, Val>,
    out: Out,
}

impl<'v, 'w> LayeredWrites<'v, 'w> {
    pub fn new(view: &'v View<'w>) -> Self {
        LayeredWrites {
            view,
            written_so_far: BTreeMap::new(),
            out: Out::default(),
        }
    }

    fn write_through(&mut self, stored_key: Vec<u8>, value: Val) {
        apply(&mut self.written_so_far, stored_key.clone(), value.clone());
        self.out.push(stored_key, value);
    }

    pub fn put(&mut self, stored_key: Vec<u8>, value: Vec<u8>) {
        self.write_through(stored_key, Val::Put(value));
    }

    pub fn del(&mut self, stored_key: Vec<u8>) {
        self.write_through(stored_key, Val::Del);
    }

    pub fn add(&mut self, stored_key: Vec<u8>, amount: i64) {
        self.write_through(stored_key, Val::Add(amount));
    }

    fn add_at_digit(&mut self, stored_key: Vec<u8>, count_at_digit: u8, amount: i64) {
        if amount != 0 {
            self.write_through(
                stored_key,
                Val::AddMap(vec![(u32::from(count_at_digit), amount)]),
            );
        }
    }

    pub fn with_view<T>(
        &self,
        read: impl FnOnce(&View) -> Result<T, StoreError>,
    ) -> Result<T, StoreError> {
        read(&self.view.with_layer(&self.written_so_far))
    }

    pub fn finish(self, out: &mut Out) {
        out.entries.extend(self.out.entries);
    }
}

impl ReadDerived for LayeredWrites<'_, '_> {
    fn read(&self, stored_key: &[u8]) -> Result<Option<Vec<u8>>, StoreError> {
        self.view.with_layer(&self.written_so_far).get(stored_key)
    }

    fn read_under(&self, prefix: &[u8]) -> Result<Entries, StoreError> {
        let value = self.view.with_layer(&self.written_so_far);
        value.scan(prefix, &key::prefix_end(prefix), usize::MAX)
    }

    fn read_first_in(&self, start: &[u8], end: &[u8]) -> Result<Option<(Vec<u8>, Vec<u8>)>, StoreError> {
        Ok(self.view.with_layer(&self.written_so_far).scan(start, end, 1)?.pop())
    }
}

fn node_key(tree: &Tree, node_prefix: &[u8]) -> Vec<u8> {
    let mut stored_key = tree.space.clone();
    match u8::try_from(node_prefix.len()) {
        Ok(length) if length < u8::MAX => stored_key.push(length),
        _ => {
            stored_key.push(u8::MAX);
            stored_key.extend_from_slice(&(node_prefix.len() as u64).to_be_bytes());
        }
    }
    stored_key.extend_from_slice(node_prefix);
    stored_key
}

fn count_key(tree: &Tree, node_prefix: &[u8]) -> Vec<u8> {
    let mut stored_key = tree.kind.count.prefix();
    stored_key.extend_from_slice(&node_key(tree, node_prefix));
    stored_key
}

fn slot_counts_prefix(tree: &Tree, node_prefix: &[u8]) -> Option<Vec<u8>> {
    let mut stored_key = tree.kind.slot_counts?.prefix();
    stored_key.extend_from_slice(&node_key(tree, node_prefix));
    Some(stored_key)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CountSlot {
    StrongRelationOfKind(u64),
    DeletedWhileRelationsTargetIt,
    DeletedEntryPlaceholderForKind(u64),
    // The entries a tree's owner marks, by the mark's number.
    Marked(u64),
}

impl CountSlot {
    fn bytes(self) -> Vec<u8> {
        let (tag, kind) = match self {
            CountSlot::StrongRelationOfKind(kind) => (0, kind),
            CountSlot::DeletedWhileRelationsTargetIt => (1, 0),
            CountSlot::DeletedEntryPlaceholderForKind(kind) => (2, kind),
            CountSlot::Marked(mark) => (3, mark),
        };
        let mut out = vec![tag];
        put_u64(&mut out, kind);
        out
    }
}

fn slot_count_key(tree: &Tree, node_prefix: &[u8], slot: CountSlot) -> Result<Vec<u8>, StoreError> {
    let mut stored_key =
        slot_counts_prefix(tree, node_prefix).ok_or_else(|| corrupt("a counted slot on a tree that keeps none"))?;
    stored_key.extend_from_slice(&slot.bytes());
    Ok(stored_key)
}

fn edge_key(tree: &Tree, node_prefix: &[u8], digit: u8) -> Vec<u8> {
    let mut stored_key = key::of(tree.kind.edge);
    stored_key.extend_from_slice(&node_key(tree, node_prefix));
    stored_key.push(digit);
    stored_key
}

fn digit_counts(
    reader: &impl ReadDerived,
    stored_key: &[u8],
) -> Result<Vec<(u8, u64)>, StoreError> {
    let Some(bytes) = reader.read(stored_key)? else {
        return Ok(Vec::new());
    };
    map_counts(&bytes)
        .ok_or_else(|| corrupt("a count map doesn't decode"))?
        .into_iter()
        .map(|(listed_digit, amount)| {
            u8::try_from(listed_digit)
                .map(|digit| (digit, amount))
                .map_err(|_| corrupt("a digit past 255"))
        })
        .collect()
}

fn count_at_digit(counts_by_digit: &[(u8, u64)], digit: u8) -> u64 {
    counts_by_digit
        .iter()
        .find(|(listed_digit, _)| *listed_digit == digit)
        .map_or(0, |(_, amount)| *amount)
}

fn child_edge(
    reader: &impl ReadDerived,
    tree: &Tree,
    node_prefix: &[u8],
    digit: u8,
) -> Result<Option<Vec<u8>>, StoreError> {
    let Some(child) = reader.read(&edge_key(tree, node_prefix, digit))? else {
        return Ok(None);
    };
    if child.len() <= node_prefix.len()
        || child[..node_prefix.len()] != *node_prefix
        || child[node_prefix.len()] != digit
    {
        return Err(corrupt("an edge doesn't extend its node"));
    }
    Ok(Some(child))
}

fn is_leaf(tree: &Tree, prefix: &[u8]) -> bool {
    (tree.kind.is_leaf)(prefix)
}

fn digit_of(entry: &[u8], node_prefix: &[u8]) -> Result<u8, StoreError> {
    entry
        .get(node_prefix.len())
        .copied()
        .ok_or_else(|| corrupt("a leaf's key is a prefix of a node's"))
}

fn shared_prefix_length(one: &[u8], other: &[u8]) -> usize {
    one.iter()
        .zip(other)
        .take_while(|(one_byte, other_byte)| one_byte == other_byte)
        .count()
}

fn add_along_edge(
    writes: &mut LayeredWrites,
    tree: &Tree,
    node_prefix: &[u8],
    digit: u8,
    slots: &[CountSlot],
    amount: i64,
) -> Result<(), StoreError> {
    writes.add_at_digit(count_key(tree, node_prefix), digit, amount);
    for slot in slots {
        writes.add_at_digit(slot_count_key(tree, node_prefix, *slot)?, digit, amount);
    }
    Ok(())
}

fn slot_counts_under_edge(
    reader: &impl ReadDerived,
    tree: &Tree,
    node_prefix: &[u8],
    digit: u8,
) -> Result<Vec<(Vec<u8>, u64)>, StoreError> {
    let Some(prefix) = slot_counts_prefix(tree, node_prefix) else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for (stored_key, value) in reader.read_under(&prefix)? {
        let slot_bytes = stored_key[prefix.len()..].to_vec();
        let slot_counts_by_digit: Vec<(u8, u64)> = map_counts(&value)
            .ok_or_else(|| corrupt("a held map doesn't decode"))?
            .into_iter()
            .filter_map(|(listed_digit, amount)| {
                u8::try_from(listed_digit)
                    .ok()
                    .map(|listed_digit| (listed_digit, amount))
            })
            .collect();
        let amount = count_at_digit(&slot_counts_by_digit, digit);
        if amount > 0 {
            out.push((slot_bytes, amount));
        }
    }
    Ok(out)
}

pub fn insert_entry(
    writes: &mut LayeredWrites,
    tree: &Tree,
    entry: &[u8],
    slots: &[CountSlot],
) -> Result<(), StoreError> {
    if !is_leaf(tree, entry) {
        return Err(corrupt("a key inserted that isn't a leaf's"));
    }
    let mut node_prefix: Vec<u8> = Vec::new();
    loop {
        let digit = digit_of(entry, &node_prefix)?;
        let Some(child) = child_edge(writes, tree, &node_prefix, digit)? else {
            writes.put(edge_key(tree, &node_prefix, digit), entry.to_vec());
            add_along_edge(writes, tree, &node_prefix, digit, slots, 1)?;
            return Ok(());
        };
        let shared = shared_prefix_length(&child, entry);
        if shared == child.len() {
            if is_leaf(tree, &child) {
                return Err(corrupt("an entry inserted twice"));
            }
            add_along_edge(writes, tree, &node_prefix, digit, slots, 1)?;
            node_prefix = child;
            continue;
        }
        let entries_under_edge = count_at_digit(
            &digit_counts(writes, &count_key(tree, &node_prefix))?,
            digit,
        );
        let under_slot_counts = slot_counts_under_edge(writes, tree, &node_prefix, digit)?;
        let split_node = entry[..shared].to_vec();
        writes.put(edge_key(tree, &node_prefix, digit), split_node.clone());
        add_along_edge(writes, tree, &node_prefix, digit, slots, 1)?;
        writes.put(edge_key(tree, &split_node, child[shared]), child.clone());
        writes.add_at_digit(
            count_key(tree, &split_node),
            child[shared],
            entries_under_edge as i64,
        );
        for (slot_bytes, amount) in under_slot_counts {
            let mut split_slot_count_key =
                slot_counts_prefix(tree, &split_node).expect("held counts come from a tree that keeps them");
            split_slot_count_key.extend_from_slice(&slot_bytes);
            writes.add_at_digit(split_slot_count_key, child[shared], amount as i64);
        }
        writes.put(edge_key(tree, &split_node, entry[shared]), entry.to_vec());
        add_along_edge(writes, tree, &split_node, entry[shared], slots, 1)?;
        return Ok(());
    }
}

type PathToEntry = Vec<(Vec<u8>, u8)>;

fn path_to(
    reader: &impl ReadDerived,
    tree: &Tree,
    entry: &[u8],
) -> Result<Option<PathToEntry>, StoreError> {
    let mut path = Vec::new();
    let mut node_prefix: Vec<u8> = Vec::new();
    loop {
        let Some(&digit) = entry.get(node_prefix.len()) else {
            return Ok(None);
        };
        let Some(child) = child_edge(reader, tree, &node_prefix, digit)? else {
            return Ok(None);
        };
        path.push((node_prefix, digit));
        if child.as_slice() == entry {
            return Ok(Some(path));
        }
        if is_leaf(tree, &child) || shared_prefix_length(&child, entry) < child.len() {
            return Ok(None);
        }
        node_prefix = child;
    }
}

pub fn contains_entry(
    reader: &impl ReadDerived,
    tree: &Tree,
    entry: &[u8],
) -> Result<bool, StoreError> {
    Ok(path_to(reader, tree, entry)?.is_some())
}

pub fn remove_entry(
    writes: &mut LayeredWrites,
    tree: &Tree,
    entry: &[u8],
    slots: &[CountSlot],
) -> Result<(), StoreError> {
    let path = path_to(writes, tree, entry)?
        .ok_or_else(|| corrupt("an entry removed that isn't in the tree"))?;
    for (node_prefix, digit) in &path {
        add_along_edge(writes, tree, node_prefix, *digit, slots, -1)?;
    }
    let (last, digit) = path.last().expect("a path has its leaf's edge");
    writes.del(edge_key(tree, last, *digit));
    if last.is_empty() {
        return Ok(());
    }
    let remaining_counts = digit_counts(writes, &count_key(tree, last))?;
    let [(only_digit, _)] = remaining_counts[..] else {
        return Ok(());
    };
    let remaining_child = child_edge(writes, tree, last, only_digit)?
        .ok_or_else(|| corrupt("a counted digit has no edge"))?;
    let (parent_node, parent_digit) = &path[path.len() - 2];
    writes.put(edge_key(tree, parent_node, *parent_digit), remaining_child);
    writes.del(edge_key(tree, last, only_digit));
    writes.del(count_key(tree, last));
    if let Some(prefix) = slot_counts_prefix(tree, last) {
        for (stored_key, _) in writes.read_under(&prefix)? {
            writes.del(stored_key);
        }
    }
    Ok(())
}

pub fn add_slot_count(
    writes: &mut LayeredWrites,
    tree: &Tree,
    entry: &[u8],
    slot: CountSlot,
    amount: i64,
) -> Result<(), StoreError> {
    let path = path_to(writes, tree, entry)?
        .ok_or_else(|| corrupt("a counted slot on an entry that isn't in the tree"))?;
    for (node_prefix, digit) in path {
        writes.add_at_digit(slot_count_key(tree, &node_prefix, slot)?, digit, amount);
    }
    Ok(())
}

#[derive(Debug, Clone, Copy)]
pub enum CountScope {
    Every,
    TopLevel(Option<u64>),
    // The entries with a strong relation of the kind.
    StrongRelationOf(u64),
    Marked(u64),
    Unmarked(u64),
}

fn counts_under(
    reader: &impl ReadDerived,
    tree: &Tree,
    node_prefix: &[u8],
    scope: CountScope,
) -> Result<Vec<(u8, u64)>, StoreError> {
    let slot = match scope {
        CountScope::StrongRelationOf(kind) => Some(CountSlot::StrongRelationOfKind(kind)),
        CountScope::Marked(mark) => Some(CountSlot::Marked(mark)),
        _ => None,
    };
    if let Some(slot) = slot {
        let mut marked = digit_counts(reader, &slot_count_key(tree, node_prefix, slot)?)?;
        marked.retain(|(_, amount)| *amount > 0);
        return Ok(marked);
    }
    let mut counts = digit_counts(reader, &count_key(tree, node_prefix))?;
    if let CountScope::Unmarked(mark) = scope {
        let marked = digit_counts(reader, &slot_count_key(tree, node_prefix, CountSlot::Marked(mark))?)?;
        for (digit, amount) in &mut counts {
            *amount = amount
                .checked_sub(count_at_digit(&marked, *digit))
                .ok_or_else(|| corrupt("more entries marked than in the tree"))?;
        }
        counts.retain(|(_, amount)| *amount > 0);
        return Ok(counts);
    }
    let CountScope::TopLevel(kind) = scope else {
        counts.retain(|(_, amount)| *amount > 0);
        return Ok(counts);
    };
    let counts_in = |slot| -> Result<Vec<(u8, u64)>, StoreError> {
        digit_counts(reader, &slot_count_key(tree, node_prefix, slot)?)
    };
    let deleted = counts_in(CountSlot::DeletedWhileRelationsTargetIt)?;
    let (with_kind, places) = match kind {
        Some(kind) => (
            counts_in(CountSlot::StrongRelationOfKind(kind))?,
            counts_in(CountSlot::DeletedEntryPlaceholderForKind(kind))?,
        ),
        None => (Vec::new(), Vec::new()),
    };
    for (digit, amount) in &mut counts {
        let visible_count = (*amount + count_at_digit(&places, *digit))
            .checked_sub(count_at_digit(&with_kind, *digit) + count_at_digit(&deleted, *digit));
        *amount = visible_count.ok_or_else(|| corrupt("more entries held or deleted than in the tree"))?;
    }
    counts.retain(|(_, amount)| *amount > 0);
    Ok(counts)
}

pub fn count(reader: &impl ReadDerived, tree: &Tree, scope: CountScope) -> Result<u64, StoreError> {
    Ok(counts_under(reader, tree, &[], scope)?
        .iter()
        .map(|(_, amount)| amount)
        .sum())
}

// `entry` need not be in the tree.
pub fn rank(
    reader: &impl ReadDerived,
    tree: &Tree,
    entry: &[u8],
    scope: CountScope,
) -> Result<u64, StoreError> {
    let mut below = 0;
    let mut node_prefix: Vec<u8> = Vec::new();
    loop {
        let counts_here = counts_under(reader, tree, &node_prefix, scope)?;
        let Some(&digit) = entry.get(node_prefix.len()) else {
            return Ok(below);
        };
        below += counts_here
            .iter()
            .filter(|(listed_digit, _)| *listed_digit < digit)
            .map(|(_, amount)| amount)
            .sum::<u64>();
        let Some(child) = child_edge(reader, tree, &node_prefix, digit)? else {
            return Ok(below);
        };
        let shared = shared_prefix_length(&child, entry);
        if shared == child.len() {
            if is_leaf(tree, &child) {
                return Ok(below);
            }
            node_prefix = child;
            continue;
        }
        if shared < entry.len() && child[shared] < entry[shared] {
            below += count_at_digit(&counts_here, digit);
        }
        return Ok(below);
    }
}

pub fn from_rank(
    reader: &impl ReadDerived,
    tree: &Tree,
    scope: CountScope,
    skip: u64,
    amount: usize,
) -> Result<Vec<Vec<u8>>, StoreError> {
    let mut out = Vec::new();
    let mut skip = skip;
    if amount > 0 {
        collect_under(reader, tree, scope, &[], &mut skip, amount, &mut out)?;
    }
    Ok(out)
}

fn collect_under(
    reader: &impl ReadDerived,
    tree: &Tree,
    scope: CountScope,
    node_prefix: &[u8],
    skip: &mut u64,
    amount: usize,
    out: &mut Vec<Vec<u8>>,
) -> Result<(), StoreError> {
    for (digit, entries_under) in counts_under(reader, tree, node_prefix, scope)? {
        if out.len() >= amount {
            return Ok(());
        }
        if *skip >= entries_under {
            *skip -= entries_under;
            continue;
        }
        let child = child_edge(reader, tree, node_prefix, digit)?
            .ok_or_else(|| corrupt("a counted digit has no edge"))?;
        if is_leaf(tree, &child) {
            out.push(child);
        } else {
            collect_under(reader, tree, scope, &child, skip, amount, out)?;
        }
    }
    Ok(())
}

pub fn top_level_count(
    reader: &impl ReadDerived,
    tree: &Tree,
    kind: Option<u64>,
) -> Result<u64, StoreError> {
    count(reader, tree, CountScope::TopLevel(kind))
}

pub fn top_level_rank(
    reader: &impl ReadDerived,
    tree: &Tree,
    entry: &OrderKey,
    kind: Option<u64>,
) -> Result<u64, StoreError> {
    rank(reader, tree, entry, CountScope::TopLevel(kind))
}

pub fn top_level_from_rank(
    reader: &impl ReadDerived,
    tree: &Tree,
    kind: Option<u64>,
    skip: u64,
    amount: usize,
) -> Result<Vec<OrderKey>, StoreError> {
    from_rank(reader, tree, CountScope::TopLevel(kind), skip, amount)?
        .into_iter()
        .map(|leaf| {
            OrderKey::try_from(leaf.as_slice()).map_err(|_| corrupt("a world order leaf isn't 16 bytes"))
        })
        .collect()
}

/// Every entry of a tree gone at once, whatever it holds: its edges and counts.
pub fn remove_all(writes: &mut LayeredWrites, tree: &Tree) -> Result<(), StoreError> {
    let mut prefixes = vec![key::of(tree.kind.edge), tree.kind.count.prefix()];
    prefixes.extend(tree.kind.slot_counts.map(AddMapKind::prefix));
    for mut prefix in prefixes {
        prefix.extend_from_slice(&tree.space);
        for (stored_key, _) in writes.read_under(&prefix)? {
            writes.del(stored_key);
        }
    }
    Ok(())
}

/// One tree read by a descent shared with others (`merged_select`): only its entries under `fixed`, counted in
/// `scope`.
pub struct Part<'a> {
    pub tree: &'a Tree,
    pub scope: CountScope,
    pub fixed: Vec<u8>,
}

enum Under {
    Node(Vec<u8>),
    Edge(Vec<u8>, u64),
    Nothing,
}

struct Descent<'a, 'p> {
    part: &'p Part<'a>,
    depth: usize,
    under: Under,
}

impl Descent<'_, '_> {
    fn digits(&self, reader: &impl ReadDerived) -> Result<Vec<(u8, u64)>, StoreError> {
        match &self.under {
            Under::Node(node_prefix) => counts_under(reader, self.part.tree, node_prefix, self.part.scope),
            Under::Edge(child, amount) => Ok(vec![(child[self.depth], *amount)]),
            Under::Nothing => Ok(Vec::new()),
        }
    }

    fn step(&mut self, reader: &impl ReadDerived, digit: u8, amount: u64) -> Result<(), StoreError> {
        let next = match std::mem::replace(&mut self.under, Under::Nothing) {
            _ if amount == 0 => Under::Nothing,
            Under::Node(node_prefix) => {
                let child = child_edge(reader, self.part.tree, &node_prefix, digit)?
                    .ok_or_else(|| corrupt("a counted digit has no edge"))?;
                Under::Edge(child, amount)
            }
            under => under,
        };
        self.depth += 1;
        self.under = match next {
            Under::Edge(child, _) if child.len() == self.depth && !is_leaf(self.part.tree, &child) => Under::Node(child),
            under => under,
        };
        Ok(())
    }
}

/// The entries of several trees laid out in one order by the `width` bytes after each one's `fixed`: the bytes of the
/// entries the `skip`-th one is among, and how many of those come before it. Reads one node per tree for each byte it
/// descends, so its cost is the key's length, not the number of entries. None when there are no more than `skip`.
pub fn merged_select(
    reader: &impl ReadDerived,
    parts: &[Part],
    width: usize,
    skip: u64,
) -> Result<Option<(Vec<u8>, u64)>, StoreError> {
    let mut descents = Vec::with_capacity(parts.len());
    for part in parts {
        let mut descent = Descent { part, depth: 0, under: Under::Node(Vec::new()) };
        for &digit in &part.fixed {
            let amount = count_at_digit(&descent.digits(reader)?, digit);
            descent.step(reader, digit, amount)?;
        }
        descents.push(descent);
    }
    let mut skip = skip;
    let mut bytes = Vec::with_capacity(width);
    for _ in 0..width {
        let per_part = descents
            .iter()
            .map(|d| d.digits(reader))
            .collect::<Result<Vec<_>, _>>()?;
        let mut digits: Vec<u8> = per_part.iter().flatten().map(|(digit, _)| *digit).collect();
        digits.sort_unstable();
        digits.dedup();
        let mut chosen = None;
        for digit in digits {
            let total: u64 = per_part.iter().map(|counts| count_at_digit(counts, digit)).sum();
            if skip < total {
                chosen = Some(digit);
                break;
            }
            skip -= total;
        }
        let Some(digit) = chosen else {
            return Ok(None);
        };
        for (descent, counts) in descents.iter_mut().zip(&per_part) {
            descent.step(reader, digit, count_at_digit(counts, digit))?;
        }
        bytes.push(digit);
    }
    Ok(Some((bytes, skip)))
}
