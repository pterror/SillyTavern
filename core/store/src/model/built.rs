//! Indexes the store builds for queries: started by the first query that needs one, read in bounded steps, kept
//! current like declared ones from then on, and dropped when they need more space than the store gives them.

use std::collections::BTreeSet;

use super::core::{Model, View};
use super::index::{Built, CompIndex, OrderRows};
use crate::interface::*;
use crate::rules::{self, Declared};

/// The indexes a query may read: declared, and built and current.
pub struct Decls<'a>(pub &'a Model);

impl Declared for Decls<'_> {
    fn indexes(&self, c: &str) -> Vec<Index> {
        let mut out: Vec<Index> = self
            .0
            .decl(c)
            .and_then(|d| d.schema.as_ref())
            .map_or(vec![], |s| s.indexes.clone());
        if let Some(ci) = self.0.idx.get(c) {
            out.extend(
                ci.rows
                    .iter()
                    .filter(|r| r.built.as_ref().is_some_and(|b| b.current))
                    .map(|r| r.index.clone()),
            );
        }
        out
    }

    fn orders(&self) -> Vec<Vec<Sort>> {
        self.0
            .orders
            .iter()
            .filter(|o| o.built.current)
            .map(|o| o.order.clone())
            .collect()
    }
}

/// Only the declared indexes: what a query would need built if nothing were.
struct Declared0<'a>(&'a Model);

impl Declared for Declared0<'_> {
    fn indexes(&self, c: &str) -> Vec<Index> {
        self.0
            .decl(c)
            .and_then(|d| d.schema.as_ref())
            .map_or(vec![], |s| s.indexes.clone())
    }

    fn orders(&self) -> Vec<Vec<Sort>> {
        vec![]
    }
}

pub type Need = (Option<Name>, Index);

impl Model {
    fn find_built(&self, n: &Need) -> Option<&Built> {
        match n {
            (Some(c), i) => self
                .idx
                .get(c)?
                .rows
                .iter()
                .find(|r| r.built.is_some() && r.index == *i)?
                .built
                .as_ref(),
            (None, Index::Order(o)) => self.orders.iter().find(|r| r.order == *o).map(|r| &r.built),
            _ => None,
        }
    }

    fn built_mut(&mut self, n: &Need) -> Option<&mut Built> {
        match n {
            (Some(c), i) => self
                .idx
                .get_mut(c)?
                .rows
                .iter_mut()
                .find(|r| r.built.is_some() && r.index == *i)?
                .built
                .as_mut(),
            (None, Index::Order(o)) => self.orders.iter_mut().find(|r| r.order == *o).map(|r| &mut r.built),
            _ => None,
        }
    }

    /// Readies what a query needs: marks the built indexes it reads as used, starts building those it lacks, and
    /// says whether all are current.
    pub fn prepare(&mut self, cond: &Cond, order: &[Sort]) -> bool {
        let needs = rules::needs(cond, order, &Declared0(self));
        self.tick += 1;
        let tick = self.tick;
        let mut ready = true;
        for n in &needs {
            match self.built_mut(n) {
                Some(b) => {
                    b.used = tick;
                    b.writes = 0;
                    ready &= b.current;
                }
                None => {
                    self.since += 1;
                    let fresh = Built::new(self.since, tick);
                    match n {
                        (Some(c), i) => {
                            if !self.idx.contains_key(c) {
                                let schema = self.decl(c).and_then(|d| d.schema.clone());
                                self.idx.insert(c.clone(), CompIndex::new(schema.as_ref()));
                            }
                            let mut r = super::index::Rows::new(i.clone());
                            r.built = Some(fresh);
                            self.idx.get_mut(c).unwrap().rows.push(r);
                        }
                        (None, Index::Order(o)) => self.orders.push(OrderRows::new(o.clone(), fresh)),
                        _ => unreachable!("a built index is of a component, or an order"),
                    }
                    ready = false;
                }
            }
        }
        self.wanted = needs;
        self.keep_space();
        ready
    }

    /// The built index still building that was started first.
    fn next_to_build(&self) -> Option<Need> {
        self.oldest_built().map(|b| b.1)
    }

    fn oldest_built(&self) -> Option<(u64, Need)> {
        let mut best: Option<(u64, Need)> = None;
        for (c, ci) in &self.idx {
            for r in &ci.rows {
                if let Some(b) = &r.built
                    && !b.current
                    && best.as_ref().is_none_or(|x| b.since < x.0)
                {
                    best = Some((b.since, (Some(c.clone()), r.index.clone())));
                }
            }
        }
        for o in &self.orders {
            if !o.built.current && best.as_ref().is_none_or(|x| o.built.since < x.0) {
                best = Some((o.built.since, (None, Index::Order(o.order.clone()))));
            }
        }
        best
    }

    /// Reads up to `steps` entities into the indexes being built, and steps over as many for the components being
    /// made again, the oldest of either first; true while any still is.
    pub fn build(&mut self, steps: usize) -> Result<bool> {
        let mut left = steps;
        while left > 0 {
            let built = self.oldest_built();
            let rebuild = self
                .rebuilds
                .iter()
                .min_by_key(|(_, r)| r.since)
                .map(|(c, r)| (r.since, c.clone()));
            if let Some((since, c)) = rebuild
                && built.as_ref().is_none_or(|b| since < b.0)
            {
                let done = self.rebuilds[&c].done;
                let next = match done {
                    Some(d) => self.ents.range(EntityId(d.0 + 1)..).next().copied(),
                    None => self.ents.iter().next().copied(),
                };
                match next {
                    Some(e) => {
                        self.rebuilds.get_mut(&c).unwrap().done = Some(e);
                        left -= 1;
                    }
                    None => {
                        self.rebuilds.remove(&c);
                    }
                }
                continue;
            }
            let Some((_, n)) = built else { break };
            let done = self.find_built(&n).unwrap().done;
            let next = match done {
                Some(d) => self.ents.range(EntityId(d.0 + 1)..).next().copied(),
                None => self.ents.iter().next().copied(),
            };
            match next {
                Some(e) => {
                    self.read_into(&n, e)?;
                    self.built_mut(&n).unwrap().done = Some(e);
                    left -= 1;
                }
                None => {
                    self.built_mut(&n).unwrap().current = true;
                    self.keep_space();
                }
            }
        }
        Ok(self.next_to_build().is_some() || !self.rebuilds.is_empty())
    }

    /// Reads one entity's rows, at every node that holds rows for it, into the index `n`.
    fn read_into(&mut self, n: &Need, e: EntityId) -> Result<()> {
        match n {
            (Some(c), i) => {
                let nodes: BTreeSet<NodeId> = self
                    .change_nodes(e, c)
                    .into_iter()
                    .chain(self.graph.merges().iter().copied())
                    .collect();
                for x in nodes {
                    let mut keys: Vec<Value> = Vec::new();
                    for v in self.row_values(e, c, x)? {
                        for k in rules::index_keys(i, &v, &|f, a| self.call(f, a))? {
                            if !keys.contains(&k) {
                                keys.push(k);
                            }
                        }
                    }
                    let r = self
                        .idx
                        .get_mut(c)
                        .unwrap()
                        .rows
                        .iter_mut()
                        .find(|r| r.built.is_some() && r.index == *i)
                        .unwrap();
                    r.set(e, x, keys);
                }
            }
            (None, Index::Order(o)) => {
                let k = self.orders.iter().position(|r| r.order == *o).unwrap();
                self.order_rows(k, e, None)?;
            }
            _ => unreachable!(),
        }
        Ok(())
    }

    /// The nodes holding rows for any of the entity's components.
    fn entity_nodes(&self, e: EntityId) -> BTreeSet<NodeId> {
        let mut ns: BTreeSet<NodeId> = self.graph.merges().iter().copied().collect();
        for c in self.comps_of.get(&e).into_iter().flatten() {
            ns.extend(self.change_nodes(e, c));
        }
        ns
    }

    /// Sets the entity's rows in order index `k`, at `only` or at every node that may hold one.
    pub fn order_rows(&mut self, k: usize, e: EntityId, only: Option<NodeId>) -> Result<()> {
        let nodes: Vec<NodeId> = match only {
            Some(x) => vec![x],
            None => self.entity_nodes(e).into_iter().collect(),
        };
        let order = self.orders[k].order.clone();
        for x in nodes {
            let holds = self.graph.exists(x)
                && self
                    .comps_of
                    .get(&e)
                    .into_iter()
                    .flatten()
                    .any(|c| !self.row_values(e, c, x).unwrap_or_default().is_empty());
            let keys = if holds {
                Some(self.order_keys(&order, e, x, self.now_view())?)
            } else {
                None
            };
            self.orders[k].set(e, x, keys);
        }
        Ok(())
    }

    pub fn order_keys(&self, order: &[Sort], e: EntityId, x: NodeId, v: View) -> Result<Vec<Value>> {
        let mut sides = |c: &str| Ok(self.read(x, e, c, v)?.sides());
        rules::sort_keys(order, &mut sides, &|f, a| self.call(f, a))
    }

    /// Reads every order index again from the current values.
    pub fn reorder_all(&mut self) -> Result<()> {
        let ents: Vec<EntityId> = self.ents.iter().copied().collect();
        for k in 0..self.orders.len() {
            self.orders[k].clear();
            let upto = self.orders[k].built.done;
            for e in &ents {
                if self.orders[k].built.current || upto.is_some_and(|d| *e <= d) {
                    self.order_rows(k, *e, None)?;
                }
            }
        }
        Ok(())
    }

    fn space_used(&self) -> u64 {
        let comps: u64 = self
            .idx
            .values()
            .flat_map(|ci| &ci.rows)
            .filter(|r| r.built.is_some())
            .map(|r| r.bytes())
            .sum();
        comps + self.orders.iter().map(|o| o.bytes()).sum::<u64>()
    }

    /// Drops built indexes until they fit the space: longest unused first, weighed by the rows writes changed in
    /// them since; never one the latest query needs.
    pub fn keep_space(&mut self) {
        while self.space_used() > self.config.index_space {
            let tick = self.tick;
            let score = |b: &Built| (tick - b.used + 1).saturating_mul(1 + b.writes);
            let mut worst: Option<(u64, Need)> = None;
            for (c, ci) in &self.idx {
                for r in &ci.rows {
                    let n = (Some(c.clone()), r.index.clone());
                    if let Some(b) = &r.built
                        && !self.wanted.contains(&n)
                        && worst.as_ref().is_none_or(|w| score(b) > w.0)
                    {
                        worst = Some((score(b), n));
                    }
                }
            }
            for o in &self.orders {
                let n = (None, Index::Order(o.order.clone()));
                if !self.wanted.contains(&n) && worst.as_ref().is_none_or(|w| score(&o.built) > w.0) {
                    worst = Some((score(&o.built), n));
                }
            }
            let Some((_, n)) = worst else { return };
            match n {
                (Some(c), i) => self
                    .idx
                    .get_mut(&c)
                    .unwrap()
                    .rows
                    .retain(|r| r.built.is_none() || r.index != i),
                (None, Index::Order(o)) => self.orders.retain(|r| r.order != o),
                _ => unreachable!(),
            }
        }
    }

    pub fn built_list(&self) -> Vec<crate::interface::Built> {
        let mut out = Vec::new();
        for (c, ci) in &self.idx {
            for r in &ci.rows {
                if let Some(b) = &r.built {
                    out.push(crate::interface::Built {
                        component: Some(c.clone()),
                        index: r.index.clone(),
                        bytes: r.bytes(),
                        current: b.current,
                    });
                }
            }
        }
        for o in &self.orders {
            out.push(crate::interface::Built {
                component: None,
                index: Index::Order(o.order.clone()),
                bytes: o.bytes(),
                current: o.built.current,
            });
        }
        out
    }
}
