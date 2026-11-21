//! A component's indexes. Every row belongs to the node whose own change gave it: a row is `(key, entity, node)`,
//! kept once for the node that wrote it however many branches lie under it. A read at `n` keeps the rows whose
//! node is at or above `n` (by the graph's jump pointers) and then checks the entity there, so a branch costs
//! nothing until it changes something indexed, and a read pays only for the rows of other branches in its range.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Bound;

use super::skiplist::{Handle, SkipList};
use crate::interface::*;
use crate::rules::{self, KeyOrd};

#[derive(Clone, Default)]
pub struct CompIndex {
    /// The nodes where the entity's own value of the component is present.
    pub presence: BTreeMap<EntityId, BTreeSet<NodeId>>,
    pub rows: Vec<Rows>,
    pub list: Option<Lists>,
}

#[derive(Clone)]
pub struct Rows {
    pub index: Index,
    keys: BTreeSet<(KeyOrd, EntityId, NodeId)>,
    back: HashMap<(EntityId, NodeId), Vec<KeyOrd>>,
}

impl Rows {
    pub fn new(index: Index) -> Rows {
        Rows {
            index,
            keys: BTreeSet::new(),
            back: HashMap::new(),
        }
    }

    fn set(&mut self, e: EntityId, x: NodeId, keys: Vec<Value>) {
        for k in self.back.remove(&(e, x)).unwrap_or_default() {
            self.keys.remove(&(k, e, x));
        }
        if keys.is_empty() {
            return;
        }
        let keys: Vec<KeyOrd> = keys.into_iter().map(KeyOrd).collect();
        for k in &keys {
            self.keys.insert((k.clone(), e, x));
        }
        self.back.insert((e, x), keys);
    }

    /// The rows from `from` while `go` holds, ascending.
    pub fn scan<'a>(
        &'a self,
        from: Bound<&Value>,
        go: impl Fn(&Value) -> bool + 'a,
    ) -> impl Iterator<Item = (EntityId, NodeId)> + 'a {
        let lo = match from {
            Bound::Included(v) => Bound::Included((KeyOrd(v.clone()), EntityId(0), NodeId(0))),
            Bound::Excluded(v) => Bound::Excluded((KeyOrd(v.clone()), EntityId(u64::MAX), NodeId(u64::MAX))),
            Bound::Unbounded => Bound::Unbounded,
        };
        self.keys
            .range((lo, Bound::Unbounded))
            .take_while(move |(k, _, _)| go(&k.0))
            .map(|(_, e, x)| (*e, *x))
    }

    /// The rows below `to` back to where `go` stops holding, descending.
    pub fn scan_down<'a>(
        &'a self,
        to: Bound<&Value>,
        go: impl Fn(&Value) -> bool + 'a,
    ) -> impl Iterator<Item = (EntityId, NodeId)> + 'a {
        let hi = match to {
            Bound::Included(v) => Bound::Included((KeyOrd(v.clone()), EntityId(u64::MAX), NodeId(u64::MAX))),
            Bound::Excluded(v) => Bound::Excluded((KeyOrd(v.clone()), EntityId(0), NodeId(0))),
            Bound::Unbounded => Bound::Unbounded,
        };
        self.keys
            .range((Bound::Unbounded, hi))
            .rev()
            .take_while(move |(k, _, _)| go(&k.0))
            .map(|(_, e, x)| (*e, *x))
    }
}

impl CompIndex {
    pub fn new(schema: Option<&Schema>) -> CompIndex {
        let mut c = CompIndex::default();
        for i in schema.map(|s| &s.indexes[..]).unwrap_or(&[]) {
            match i {
                Index::List { list, after } => c.list = Some(Lists::new(list.clone(), after.clone())),
                i => c.rows.push(Rows::new(i.clone())),
            }
        }
        c
    }

    /// Sets the rows the entity has at node `x`: one set of keys per side of its value there, in the current
    /// shape (none where `x` holds no rows for it).
    pub fn set_own(
        &mut self,
        e: EntityId,
        x: NodeId,
        vals: &[Value],
        run: &dyn Fn(&Func, &[Value]) -> Result<Value>,
    ) -> Result<()> {
        match vals.first() {
            Some(_) => {
                self.presence.entry(e).or_default().insert(x);
            }
            None => {
                if let Some(s) = self.presence.get_mut(&e) {
                    s.remove(&x);
                    if s.is_empty() {
                        self.presence.remove(&e);
                    }
                }
            }
        }
        for r in &mut self.rows {
            let mut keys: Vec<Value> = Vec::new();
            for v in vals {
                for k in rules::index_keys(&r.index, v, run)? {
                    if !keys.contains(&k) {
                        keys.push(k);
                    }
                }
            }
            r.set(e, x, keys);
        }
        Ok(())
    }
}

/// An entity's row in an ordered list.
#[derive(Clone)]
pub struct RowAt {
    pub key: KeyOrd,
    pub after: Option<EntityId>,
    pub h: Handle,
}

#[derive(Clone)]
pub struct ListState {
    pub skip: SkipList<(EntityId, NodeId)>,
    /// The node of the list's first row: its rows are the base, the others branch rows.
    pub base: NodeId,
    pub by_ent: BTreeMap<EntityId, Vec<(NodeId, Handle)>>,
    /// Entities with a branch row, or with a base row and a change of theirs at another node.
    pub branch: BTreeSet<EntityId>,
}

#[derive(Clone)]
pub struct Lists {
    pub list: Path,
    pub after: Path,
    pub by_key: BTreeMap<KeyOrd, ListState>,
    pub rows_of: HashMap<(EntityId, NodeId), Vec<RowAt>>,
    pub lists_of: HashMap<EntityId, BTreeSet<KeyOrd>>,
}

pub fn row_id(e: EntityId, x: NodeId) -> u64 {
    e.0.wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ x.0
}

impl Lists {
    fn new(list: Path, after: Path) -> Lists {
        Lists {
            list,
            after,
            by_key: BTreeMap::new(),
            rows_of: HashMap::new(),
            lists_of: HashMap::new(),
        }
    }

    /// Removes every row of the entity at `x`.
    pub fn remove(&mut self, e: EntityId, x: NodeId) {
        for r in self.rows_of.remove(&(e, x)).unwrap_or_default() {
            let l = self.by_key.get_mut(&r.key).unwrap();
            l.skip.remove(r.h);
            let mine = l.by_ent.get_mut(&e).unwrap();
            mine.retain(|(_, h)| *h != r.h);
            if mine.is_empty() {
                l.by_ent.remove(&e);
                l.branch.remove(&e);
                let ls = self.lists_of.get_mut(&e).unwrap();
                ls.remove(&r.key);
                if ls.is_empty() {
                    self.lists_of.remove(&e);
                }
            }
        }
    }

    /// Puts the entity's row at `x` in list `key` directly after `after_h` (first when `None`, last when
    /// `at_end`).
    pub fn insert(
        &mut self,
        e: EntityId,
        x: NodeId,
        key: KeyOrd,
        after: Option<EntityId>,
        after_h: Option<Handle>,
        at_end: bool,
    ) {
        let l = self.by_key.entry(key.clone()).or_insert_with(|| ListState {
            skip: SkipList::new(),
            base: x,
            by_ent: BTreeMap::new(),
            branch: BTreeSet::new(),
        });
        let h = if at_end {
            l.skip.push_back(row_id(e, x), (e, x))
        } else {
            l.skip.insert_after(after_h, row_id(e, x), (e, x))
        };
        l.by_ent.entry(e).or_default().push((x, h));
        self.lists_of.entry(e).or_default().insert(key.clone());
        self.rows_of.entry((e, x)).or_default().push(RowAt { key, after, h });
    }
}
