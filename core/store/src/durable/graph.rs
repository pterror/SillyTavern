//! The history graph in the keyspace: each node with its parents, its depths, jump pointers along its first
//! parents (the 2^k-th first-parent ancestor) and the nearest merge at or above it on that chain, so ancestry costs
//! O(log d) per merge it passes. Each merge keeps its sides: the nodes above some of its parents but not all.

use std::collections::HashSet;
use std::sync::Arc;

use super::codec::{Dec, Enc, R, Sink, W, u64_of};
use super::disk::{Keys, Staging};
use super::keys;
use super::tx::Tx;
use crate::interface::*;

#[derive(Clone, Debug)]
pub struct GNode {
    pub parents: Vec<NodeId>,
    /// The longest path from a root.
    pub depth: u32,
    pub fdepth: u32,
    pub jumps: Vec<NodeId>,
    pub merge: Option<NodeId>,
    /// The position of the record that made it, and that record's length.
    pub made: u64,
    pub made_len: u64,
}

impl GNode {
    fn write<S: Sink>(&self, w: &mut W<S>) {
        w.var(self.parents.len() as u64);
        self.parents.iter().for_each(|p| {
            w.var(p.0);
        });
        w.var(u64::from(self.depth)).var(u64::from(self.fdepth));
        w.var(self.jumps.len() as u64);
        self.jumps.iter().for_each(|p| {
            w.var(p.0);
        });
        w.opt(self.merge.map(|m| m.0)).var(self.made).var(self.made_len);
    }

    fn decode(b: &[u8]) -> Dec<GNode> {
        let mut r = R::new(b);
        let n = r.var()?;
        let parents = (0..n).map(|_| r.var().map(NodeId)).collect::<Dec<_>>()?;
        let depth = r.var()? as u32;
        let fdepth = r.var()? as u32;
        let n = r.var()?;
        let jumps = (0..n).map(|_| r.var().map(NodeId)).collect::<Dec<_>>()?;
        Ok(GNode {
            parents,
            depth,
            fdepth,
            jumps,
            merge: r.opt()?.map(NodeId),
            made: r.var()?,
            made_len: r.var()?,
        })
    }

    /// The bytes it holds in memory.
    pub fn held_bytes(&self) -> usize {
        std::mem::size_of::<GNode>() + (self.parents.len() + self.jumps.len()) * std::mem::size_of::<NodeId>()
    }
}

impl Enc for GNode {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        self.write(w);
    }
}

/// A merge's sides, as its entry keeps them.
struct Nodes<'a>(&'a [NodeId]);

impl Enc for Nodes<'_> {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        w.var(self.0.len() as u64);
        for n in self.0 {
            w.var(n.0);
        }
    }
}

impl<K: Keys> Tx<'_, K> {
    pub fn gnode(&self, n: NodeId) -> Result<Option<Arc<GNode>>> {
        self.cached_node(n, GNode::decode)
    }

    fn gn(&self, n: NodeId) -> Result<Arc<GNode>> {
        self.gnode(n)?
            .ok_or_else(|| super::codec::corrupt("a node the graph names is missing"))
    }

    pub fn exists(&self, n: NodeId) -> Result<bool> {
        Ok(self.gnode(n)?.is_some())
    }


    /// The position and length of the record that made `n`, while it is in the graph.
    pub fn node_record(&self, n: NodeId) -> Result<Option<(u64, u64)>> {
        Ok(self.gnode(n)?.map(|g| (g.made, g.made_len)))
    }

    pub fn parents_of(&self, n: NodeId) -> Result<Vec<NodeId>> {
        Ok(self.gn(n)?.parents.clone())
    }

    pub fn is_merge(&self, n: NodeId) -> Result<bool> {
        Ok(self.gnode(n)?.is_some_and(|g| g.parents.len() > 1))
    }

    pub fn depth(&self, n: NodeId) -> Result<u32> {
        Ok(self.gn(n)?.depth)
    }

    /// The nearest merge at or above `n` on its first-parent chain.
    pub fn merge_of(&self, n: NodeId) -> Result<Option<NodeId>> {
        Ok(self.gn(n)?.merge)
    }

    /// The node's children, in the order they were made.
    pub fn children_of(&self, n: NodeId) -> Result<Vec<NodeId>> {
        self.all(&keys::kids(n))?
            .into_iter()
            .map(|(k, _)| u64_of(&k[k.len() - 8..]).map(NodeId))
            .collect()
    }

    fn up_to(&self, mut n: NodeId, d: u32) -> Result<NodeId> {
        let mut diff = self.gn(n)?.fdepth - d;
        let mut k = 0;
        while diff > 0 {
            if diff & 1 == 1 {
                n = self.gn(n)?.jumps[k];
            }
            diff >>= 1;
            k += 1;
        }
        Ok(n)
    }

    /// Whether `a` is `n` or above it.
    pub fn is_ancestor(&self, a: NodeId, n: NodeId) -> Result<bool> {
        if a == n {
            return self.exists(a);
        }
        let (Some(an), Some(_)) = (self.gnode(a)?, self.gnode(n)?) else {
            return Ok(false);
        };
        let mut seen = HashSet::new();
        self.above(a, &an, n, &mut seen)
    }

    fn above(&self, a: NodeId, an: &GNode, n: NodeId, seen: &mut HashSet<NodeId>) -> Result<bool> {
        let mut at = n;
        loop {
            let node = self.gn(at)?;
            if an.depth > node.depth {
                return Ok(false);
            }
            if an.fdepth <= node.fdepth && self.up_to(at, an.fdepth)? == a {
                return Ok(true);
            }
            let Some(m) = node.merge else { return Ok(false) };
            let mp = self.gn(m)?;
            for &p in &mp.parents[1..] {
                if seen.insert(p) && self.above(a, an, p, seen)? {
                    return Ok(true);
                }
            }
            match mp.parents.first() {
                Some(&p) => at = p,
                None => return Ok(false),
            }
        }
    }

    /// Makes node `id` under `parents` at position `made`, returning a merge's sides.
    pub fn add_node(&mut self, id: NodeId, parents: &[NodeId], made: u64) -> Result<Vec<NodeId>>
    where
        K: Staging,
    {
        let mut depth = 0;
        for p in parents {
            depth = depth.max(self.gn(*p)?.depth + 1);
        }
        let first = match parents.first() {
            Some(p) => Some(self.gn(*p)?),
            None => None,
        };
        let fdepth = first.as_ref().map_or(0, |p| p.fdepth + 1);
        let mut jumps = Vec::new();
        if let Some(&p) = parents.first() {
            jumps.push(p);
            let mut k = 0;
            while let Some(&up) = self.gn(jumps[k])?.jumps.get(k) {
                jumps.push(up);
                k += 1;
            }
        }
        let merge = if parents.len() > 1 {
            Some(id)
        } else {
            first.and_then(|p| p.merge)
        };
        let g = GNode {
            parents: parents.to_vec(),
            depth,
            fdepth,
            jumps,
            merge,
            made,
            made_len: 0,
        };
        self.put_enc(keys::gnode(id), &g);
        for p in parents {
            self.put(keys::kid(*p, id), &[]);
        }
        if parents.len() < 2 {
            return Ok(vec![]);
        }
        let sides = self.sides_of(parents)?;
        for s in &sides {
            self.put(keys::side(*s, id), &[]);
        }
        self.put_enc(keys::merge(id), &Nodes(&sides));
        Ok(sides)
    }

    /// The nodes above some of `parents` but not all of them.
    fn sides_of(&self, parents: &[NodeId]) -> Result<Vec<NodeId>> {
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        let mut todo: Vec<NodeId> = parents.to_vec();
        while let Some(x) = todo.pop() {
            if !seen.insert(x) {
                continue;
            }
            let mut shared = true;
            for p in parents {
                if !self.is_ancestor(x, *p)? {
                    shared = false;
                    break;
                }
            }
            if shared {
                continue;
            }
            out.push(x);
            todo.extend(self.gn(x)?.parents.iter().copied());
        }
        out.sort();
        Ok(out)
    }

    /// The merges where `s` is above some parents but not all.
    pub fn merges_beside(&self, s: NodeId) -> Result<Vec<NodeId>> {
        self.all(&keys::sides(s))?
            .into_iter()
            .map(|(k, _)| u64_of(&k[k.len() - 8..]).map(NodeId))
            .collect()
    }

    /// `n` and every node under it.
    pub fn under(&self, n: NodeId) -> Result<Vec<NodeId>> {
        let mut out = vec![n];
        let mut seen: HashSet<NodeId> = out.iter().copied().collect();
        let mut i = 0;
        while i < out.len() {
            for c in self.children_of(out[i])? {
                if seen.insert(c) {
                    out.push(c);
                }
            }
            i += 1;
        }
        Ok(out)
    }

    /// Gives node `n`, made by the record at `pos` of this write, that record's length; whether `n` is in the graph.
    pub fn node_len(&mut self, n: NodeId, pos: u64, len: u64) -> Result<bool>
    where
        K: Staging,
    {
        match self.gnode(n)? {
            Some(g) if g.made == pos => {
                let mut g = (*g).clone();
                g.made_len = len;
                self.put_enc(keys::gnode(n), &g);
                Ok(true)
            }
            _ => Ok(false),
        }
    }

    /// Removes the nodes `gone` (a node with everything under it) from the graph.
    pub fn remove_nodes(&mut self, gone: &[NodeId]) -> Result<()>
    where
        K: Staging,
    {
        for g in gone {
            let node = self.gn(*g)?;
            for p in &node.parents {
                self.del(keys::kid(*p, *g));
            }
            if node.parents.len() > 1
                && let Some(b) = self.get(&keys::merge(*g))?
            {
                let mut r = R::new(&b);
                for _ in 0..r.var()? {
                    self.del(keys::side(NodeId(r.var()?), *g));
                }
                self.del(keys::merge(*g));
            }
            self.del_prefix(&keys::sides(*g))?;
        }
        for g in gone {
            self.del_prefix(&keys::kids(*g))?;
            self.del(keys::gnode(*g));
        }
        Ok(())
    }
}
