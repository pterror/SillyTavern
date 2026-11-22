//! Indexes the store builds for queries: started by the first query that needs one, read in bounded steps (each
//! a commit of its rows), kept current like declared ones from then on, and dropped when they need more rows than
//! the store gives them. A dropped index leaves the registry at once; its rows are swept in bounded steps.

use std::collections::BTreeSet;

use super::codec::u64_of;
use super::disk::{Keys, Staging};
use super::keys;
use super::query::DeclaredOnly;
use super::state::{BuiltState, Ix, Kind};
use super::tx::Tx;
use crate::interface::*;
use crate::rules;

pub type Need = (Option<Name>, Index);

/// How many entries of dropped indexes one commit sweeps: the bound of one step, so a commit's work for a drop is
/// bounded whatever the index held.
const SWEEP: usize = 512;

impl<K: Keys> Tx<'_, K> {
    fn find_built(&self, n: &Need) -> Option<u64> {
        self.reg.find(Kind::Built, n.0.as_deref(), Some(&n.1))
    }

    /// Readies what a query needs: marks the built indexes it reads as used, starts building those it lacks, and
    /// says whether all are current, and whether it started or dropped any.
    pub fn prepare(&mut self, cond: &Cond, order: &[Sort], wanted: &mut Vec<Need>) -> Result<(bool, bool)>
    where
        K: Staging,
    {
        let needs = rules::needs(cond, order, &DeclaredOnly(self));
        self.meta.tick += 1;
        let tick = self.meta.tick;
        let mut ready = true;
        let mut changed = false;
        for n in &needs {
            match self.find_built(n) {
                Some(id) => {
                    let b = self.registry().ix.get_mut(&id).unwrap().built.as_mut().unwrap();
                    b.used = tick;
                    b.writes = 0;
                    ready &= b.current;
                    self.reg_dirty.insert(id);
                }
                None => {
                    self.meta.since += 1;
                    let built = BuiltState {
                        current: false,
                        done: None,
                        since: self.meta.since,
                        used: tick,
                        writes: 0,
                        bytes: 0,
                    };
                    self.new_ix(Ix {
                        kind: Kind::Built,
                        comp: n.0.clone(),
                        index: Some(n.1.clone()),
                        built: Some(built),
                    });
                    ready = false;
                    changed = true;
                }
            }
        }
        *wanted = needs;
        changed |= self.keep_space(wanted);
        Ok((ready, changed))
    }

    /// The built index still building that was started first.
    fn next_to_build(&self) -> Option<u64> {
        let mut best: Option<(u64, u64)> = None;
        for (id, x) in &self.reg.ix {
            if let Some(b) = &x.built
                && !b.current
                && best.is_none_or(|w| b.since < w.0)
            {
                best = Some((b.since, *id));
            }
        }
        best.map(|b| b.1)
    }

    pub fn building(&self) -> bool {
        self.next_to_build().is_some() || !self.reg.rebuilds.is_empty()
    }

    /// Reads up to `steps` entities into the indexes being built, and makes as many again for the components a
    /// declaration changed, the oldest of either first; true while any still is.
    pub fn build(&mut self, steps: usize, wanted: &[Need]) -> Result<bool>
    where
        K: Staging,
    {
        let mut left = steps;
        while left > 0 {
            let built = self.next_to_build();
            let since = built.and_then(|id| self.built_state(id)).map(|b| b.since);
            let rebuild = self
                .reg
                .rebuilds
                .iter()
                .min_by_key(|(_, r)| r.since)
                .map(|(c, r)| (c.clone(), r.clone()));
            if let Some((c, mut r)) = rebuild
                && since.is_none_or(|s| r.since < s)
            {
                let from = keys::ent(EntityId(r.done.map_or(0, |d| d.0 + 1)));
                match self.first_in(&from, &keys::table(keys::ENT).1)? {
                    Some((k, _)) => {
                        let e = EntityId(u64_of(&k[1..9])?);
                        self.rebuild_entity(&c, &r, e)?;
                        r.done = Some(e);
                        self.put_enc(keys::rebuild(&c), &r);
                        self.registry().rebuilds.insert(c, r);
                        left -= 1;
                    }
                    None => {
                        self.del(keys::rebuild(&c));
                        self.registry().rebuilds.remove(&c);
                    }
                }
                continue;
            }
            let Some(id) = built else { break };
            let done = self.built_state(id).unwrap().done;
            let from = keys::ent(EntityId(done.map_or(0, |d| d.0 + 1)));
            let next = match self.first_in(&from, &keys::table(keys::ENT).1)? {
                Some((k, _)) => Some(EntityId(u64_of(&k[1..9])?)),
                None => None,
            };
            match next {
                Some(e) => {
                    self.read_into(id, e)?;
                    let b = self.registry().ix.get_mut(&id).unwrap().built.as_mut().unwrap();
                    b.done = Some(e);
                    self.reg_dirty.insert(id);
                    left -= 1;
                }
                None => {
                    self.registry().ix.get_mut(&id).unwrap().built.as_mut().unwrap().current = true;
                    self.reg_dirty.insert(id);
                    self.keep_space(wanted);
                }
            }
        }
        Ok(self.building())
    }

    /// Reads one entity's rows, at every node that holds rows for it, into the index `id`.
    fn read_into(&mut self, id: u64, e: EntityId) -> Result<()>
    where
        K: Staging,
    {
        let ix = self.reg.ix[&id].clone();
        match (&ix.comp, ix.index.as_ref().unwrap()) {
            (None, Index::Order(_)) => self.order_rows(id, e, None),
            (Some(c), i) => {
                let pid = self.presence_id(c);
                let mut nodes: BTreeSet<NodeId> = self.row_nodes(pid, e)?.into_iter().collect();
                nodes.extend(self.cell_nodes(e, c)?);
                for x in nodes {
                    let vals = self.row_values(e, c, x)?;
                    let keys = self.keys_for(i, &vals)?;
                    self.set_rows(id, e, x, keys, false)?;
                }
                Ok(())
            }
            _ => Err(super::codec::corrupt("a built index of no component")),
        }
    }

    fn space_used(&self) -> u64 {
        self.reg
            .ix
            .values()
            .filter_map(|x| x.built.as_ref())
            .map(|b| b.bytes)
            .sum()
    }

    /// Drops built indexes until they fit the space: longest unused first, weighed by the rows writes changed in
    /// them since; never one the latest query needs. Says whether it dropped any.
    pub fn keep_space(&mut self, wanted: &[Need]) -> bool
    where
        K: Staging,
    {
        let mut dropped = false;
        while self.space_used() > self.config.index_space {
            let tick = self.meta.tick;
            let score = |b: &BuiltState| (tick - b.used + 1).saturating_mul(1 + b.writes);
            let mut worst: Option<(u64, u64)> = None;
            let comps = self.reg.ix.iter().filter(|(_, x)| x.comp.is_some());
            let orders = self.reg.ix.iter().filter(|(_, x)| x.comp.is_none());
            for (id, x) in comps.chain(orders) {
                let Some(b) = &x.built else { continue };
                let n: Need = (x.comp.clone(), x.index.clone().unwrap());
                if !wanted.contains(&n) && worst.is_none_or(|w| score(b) > w.0) {
                    worst = Some((score(b), *id));
                }
            }
            let Some((_, id)) = worst else { break };
            self.drop_ix(id);
            dropped = true;
        }
        dropped
    }

    /// Deletes up to a bounded number of the rows of dropped indexes.
    pub fn sweep(&mut self) -> Result<()>
    where
        K: Staging,
    {
        let mut left = SWEEP;
        let (s, e) = keys::table(keys::DROPPED);
        for (k, _) in self.scan(&s, &e, 16, false)? {
            let id = u64_of(&k[1..9])?;
            for prefix in [keys::rows(id), keys::backs(id)] {
                let page = self.scan_prefix(&prefix, left, false)?;
                left -= page.len();
                for (rk, _) in page {
                    self.del(rk);
                }
            }
            if left == 0 {
                return Ok(());
            }
            self.del(k);
        }
        Ok(())
    }

    pub fn built_list(&self) -> Vec<Built> {
        let comps = self.reg.ix.values().filter(|x| x.comp.is_some());
        let orders = self.reg.ix.values().filter(|x| x.comp.is_none());
        comps
            .chain(orders)
            .filter_map(|x| {
                x.built.as_ref().map(|b| Built {
                    component: x.comp.clone(),
                    index: x.index.clone().unwrap(),
                    bytes: b.bytes,
                    current: b.current,
                })
            })
            .collect()
    }
}
