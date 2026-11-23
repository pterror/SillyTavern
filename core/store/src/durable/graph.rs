//! The history graph in the keyspace, split into first-parent paths: a node continues its first parent's path when
//! it is the first child placed after it there, and starts a path of its own otherwise. A node is named on its path
//! by its first-parent depth, so `(path, depth)` keys order a path's nodes from its head down, and a node's
//! first-parent ancestry is the paths it crosses, each up to a depth.
//!
//! Each node keeps one skew-binary jump pointer along its first parents, so the first-parent ancestor at any depth is
//! O(log d) reads. Each merge keeps its sides, the nodes above some of its parents but not all, as one interval of
//! depths per path (the nodes above a node on one path are a prefix of it), and each interval is indexed under the
//! aligned power-of-two blocks it covers, so the merges a node is beside are a read of each block holding its depth.

use std::collections::BTreeMap;

use super::codec::{Dec, Enc, R, Sink, W, prefix_end, u64_of};
use super::disk::{Cacheable, Keys, Staging};
use super::keys;
use super::tx::Tx;
use crate::interface::*;

#[derive(Clone, Debug)]
pub struct GNode {
    pub parents: Vec<NodeId>,
    /// The longest path from a root.
    pub depth: u32,
    /// The path it is on, and its depth along first parents, which names it on that path.
    pub path: u64,
    pub pdepth: u32,
    /// Its skew-binary jump pointer along first parents; a root's is itself.
    pub jump: NodeId,
    /// The nearest merge at or above it on its first-parent chain.
    pub merge: Option<NodeId>,
    /// The position of the record that made it, and that record's length.
    pub made: u64,
    pub made_len: u64,
}

impl GNode {
    fn decode(b: &[u8]) -> Dec<GNode> {
        let mut r = R::new(b);
        let n = r.var()?;
        let parents = (0..n).map(|_| r.var().map(NodeId)).collect::<Dec<_>>()?;
        Ok(GNode {
            parents,
            depth: r.var()? as u32,
            path: r.var()?,
            pdepth: r.var()? as u32,
            jump: NodeId(r.var()?),
            merge: r.opt()?.map(NodeId),
            made: r.var()?,
            made_len: r.var()?,
        })
    }

    pub fn first(&self) -> Option<NodeId> {
        self.parents.first().copied()
    }
}

impl Cacheable for GNode {
    fn heap(&self) -> usize {
        self.parents.capacity() * std::mem::size_of::<NodeId>()
    }
}

impl Enc for GNode {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        w.var(self.parents.len() as u64);
        self.parents.iter().for_each(|p| {
            w.var(p.0);
        });
        w.var(u64::from(self.depth))
            .var(self.path)
            .var(u64::from(self.pdepth))
            .var(self.jump.0)
            .opt(self.merge.map(|m| m.0))
            .var(self.made)
            .var(self.made_len);
    }
}

/// A path: the depth of its head, the head's first parent, the highest level of a merge side's block on it, and the
/// depth from which no node is placed on it again (a purge took the node there away).
#[derive(Clone, Debug, PartialEq)]
pub struct PathRec {
    pub head: u32,
    pub up: Option<NodeId>,
    pub levels: Option<u8>,
    pub sealed: Option<u32>,
}

impl PathRec {
    fn decode(b: &[u8]) -> Dec<PathRec> {
        let mut r = R::new(b);
        Ok(PathRec {
            head: r.var()? as u32,
            up: r.opt()?.map(NodeId),
            levels: r.opt()?.map(|l| l as u8),
            sealed: r.opt()?.map(|s| s as u32),
        })
    }
}

impl Enc for PathRec {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        w.var(u64::from(self.head))
            .opt(self.up.map(|u| u.0))
            .opt(self.levels.map(u64::from))
            .opt(self.sealed.map(u64::from));
    }
}

/// A merge's sides on one path: the depths `from..=to`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Side {
    pub path: u64,
    pub from: u32,
    pub to: u32,
}

struct Sides<'a>(&'a [Side]);

impl Enc for Sides<'_> {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        w.var(self.0.len() as u64);
        for s in self.0 {
            w.var(s.path).var(u64::from(s.from)).var(u64::from(s.to));
        }
    }
}

fn decode_sides(b: &[u8]) -> Dec<Vec<Side>> {
    let mut r = R::new(b);
    let n = r.var()?;
    (0..n)
        .map(|_| {
            Ok(Side {
                path: r.var()?,
                from: r.var()? as u32,
                to: r.var()? as u32,
            })
        })
        .collect()
}

/// The aligned blocks `[k << l, (k + 1) << l)` that cover `from..=to` exactly, as `(l, k)`: at most two of each level.
pub fn blocks(from: u32, to: u32) -> Vec<(u8, u64)> {
    let (mut s, t) = (u64::from(from), u64::from(to));
    let mut out = Vec::new();
    while s <= t {
        let mut l = 0u8;
        while l < 32 && s % (2u64 << l) == 0 && s + (2u64 << l) - 1 <= t {
            l += 1;
        }
        out.push((l, s >> l));
        s += 1u64 << l;
    }
    out
}

/// One stretch of a node's first-parent ancestry: the nodes of `path` from its head down to `cut`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Seg {
    pub path: u64,
    pub cut: u32,
}

impl<K: Keys> Tx<'_, K> {
    pub fn gnode(&self, n: NodeId) -> Result<Option<K::Cached<GNode>>> {
        self.cached_node(n, GNode::decode)
    }

    pub fn gn(&self, n: NodeId) -> Result<K::Cached<GNode>> {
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

    pub fn path_rec(&self, p: u64) -> Result<PathRec> {
        self.get_with(&keys::path(p), |b| b.map(PathRec::decode).transpose())??
            .ok_or_else(|| super::codec::corrupt("a path the graph names is missing"))
    }

    /// The node at `depth` on path `p`, while there is one.
    pub fn node_at(&self, p: u64, depth: u32) -> Result<Option<NodeId>> {
        self.get_with(&keys::pnode(p, depth), |b| b.map(u64_of).transpose())?
            .map(|n| n.map(NodeId))
    }

    /// The node's children, in the order they were made, after `after`, up to `limit`.
    pub fn children_of(&self, n: NodeId, after: Option<NodeId>, limit: usize) -> Result<Vec<NodeId>> {
        let base = keys::kids(n);
        let start = match after {
            Some(a) => keys::K::t(keys::KIDS).u(n.0).u(a.0 + 1).k(),
            None => base.clone(),
        };
        let mut out = Vec::new();
        if limit == 0 {
            return Ok(out);
        }
        let mut bad = None;
        self.visit(&start, &prefix_end(&base), false, |k, _| {
            match u64_of(&k[k.len() - 8..]) {
                Ok(c) => out.push(NodeId(c)),
                Err(e) => bad = Some(e),
            }
            bad.is_none() && out.len() < limit
        })?;
        bad.map_or(Ok(out), Err)
    }

    /// The first-parent ancestor of `n` at first-parent depth `d`, which is at most `n`'s.
    pub fn level_ancestor(&self, mut n: NodeId, d: u32) -> Result<NodeId> {
        loop {
            let g = self.gn(n)?;
            if g.pdepth <= d {
                return Ok(n);
            }
            let j = self.gn(g.jump)?;
            n = if j.pdepth >= d {
                g.jump
            } else {
                g.first().ok_or_else(|| super::codec::corrupt("a node below a root without a parent"))?
            };
        }
    }

    /// The stretches of `n`'s first-parent ancestry, from its own path up to a root's.
    pub fn segments(&self, n: NodeId) -> Result<Segments<'_, '_, K>> {
        let g = self.gn(n)?;
        Ok(Segments {
            tx: self,
            next: Some(Seg {
                path: g.path,
                cut: g.pdepth,
            }),
        })
    }

    /// Whether `a` is `n` or above it.
    pub fn is_ancestor(&self, a: NodeId, n: NodeId) -> Result<bool> {
        let (Some(an), Some(mut xn)) = (self.gnode(a)?, self.gnode(n)?) else {
            return Ok(false);
        };
        if a == n {
            return Ok(true);
        }
        let mut x = n;
        loop {
            if an.depth > xn.depth {
                return Ok(false);
            }
            if an.pdepth <= xn.pdepth && self.level_ancestor(x, an.pdepth)? == a {
                return Ok(true);
            }
            let Some(m) = xn.merge else { return Ok(false) };
            if self.beside(m, an.path, an.pdepth)? {
                return Ok(true);
            }
            x = self
                .gn(m)?
                .first()
                .ok_or_else(|| super::codec::corrupt("a merge without parents"))?;
            xn = self.gn(x)?;
        }
    }

    /// Merge `m`'s sides.
    pub fn sides(&self, m: NodeId) -> Result<Vec<Side>> {
        Ok(self
            .get_with(&keys::merge(m), |b| b.map(decode_sides).transpose())??
            .unwrap_or_default())
    }

    /// Whether the node at `depth` on path `p` is one of merge `m`'s sides.
    fn beside(&self, m: NodeId, p: u64, depth: u32) -> Result<bool> {
        Ok(self
            .sides(m)?
            .iter()
            .any(|s| s.path == p && s.from <= depth && depth <= s.to))
    }

    /// The merges `n` is beside: above some of their parents but not all.
    pub fn merges_beside(&self, n: NodeId) -> Result<Vec<NodeId>> {
        let g = self.gn(n)?;
        let Some(levels) = self.path_rec(g.path)?.levels else {
            return Ok(vec![]);
        };
        let mut out = Vec::new();
        for l in 0..=levels {
            let prefix = keys::sidex_block(g.path, l, u64::from(g.pdepth) >> l);
            let mut bad = None;
            self.visit(&prefix, &prefix_end(&prefix), false, |k, _| {
                match u64_of(&k[k.len() - 8..]) {
                    Ok(m) => out.push(NodeId(m)),
                    Err(e) => bad = Some(e),
                }
                bad.is_none()
            })?;
            if let Some(e) = bad {
                return Err(e);
            }
        }
        out.sort();
        out.dedup();
        Ok(out)
    }

    /// The deepest node of each path `n` has ancestors on, through merges' sides too.
    fn ancestry_reach(&self, n: NodeId) -> Result<BTreeMap<u64, u32>> {
        let mut out: BTreeMap<u64, u32> = BTreeMap::new();
        let add = |out: &mut BTreeMap<u64, u32>, p: u64, d: u32| {
            let at = out.entry(p).or_insert(d);
            *at = (*at).max(d);
        };
        for s in self.segments(n)? {
            let s = s?;
            add(&mut out, s.path, s.cut);
        }
        let mut m = self.gn(n)?.merge;
        while let Some(x) = m {
            for s in self.sides(x)? {
                add(&mut out, s.path, s.to);
            }
            let first = self.gn(x)?.first().ok_or_else(|| super::codec::corrupt("a merge without parents"))?;
            m = self.gn(first)?.merge;
        }
        Ok(out)
    }

    /// The nodes above some of `parents` but not all of them, by path.
    fn sides_of(&self, parents: &[NodeId]) -> Result<Vec<Side>> {
        let reaches: Vec<BTreeMap<u64, u32>> = parents.iter().map(|p| self.ancestry_reach(*p)).collect::<Result<_>>()?;
        let mut paths: Vec<u64> = reaches.iter().flat_map(|r| r.keys().copied()).collect();
        paths.sort();
        paths.dedup();
        let mut out = Vec::new();
        for p in paths {
            let to = reaches.iter().filter_map(|r| r.get(&p)).max().copied().unwrap_or(0);
            let from = match reaches.iter().map(|r| r.get(&p).copied()).collect::<Option<Vec<u32>>>() {
                Some(all) => all.into_iter().min().unwrap_or(0) + 1,
                None => self.path_rec(p)?.head,
            };
            if from <= to {
                out.push(Side { path: p, from, to });
            }
        }
        Ok(out)
    }

    /// `n` and every node under it.
    pub fn under(&self, n: NodeId) -> Result<Vec<NodeId>> {
        let mut out = vec![n];
        let mut seen: std::collections::HashSet<NodeId> = out.iter().copied().collect();
        let mut i = 0;
        while i < out.len() {
            for c in self.children_of(out[i], None, usize::MAX)? {
                if seen.insert(c) {
                    out.push(c);
                }
            }
            i += 1;
        }
        Ok(out)
    }

    /// Makes node `id` under `parents` at position `made`, returning a merge's sides.
    pub fn add_node(&mut self, id: NodeId, parents: &[NodeId], made: u64) -> Result<Vec<Side>>
    where
        K: Staging,
    {
        let mut depth = 0;
        for p in parents {
            depth = depth.max(self.gn(*p)?.depth + 1);
        }
        let first = match parents.first() {
            Some(p) => Some((*p, (*self.gn(*p)?).clone())),
            None => None,
        };
        let (path, pdepth, jump) = match &first {
            None => (None, 0, id),
            Some((p, g)) => {
                let d = g.pdepth + 1;
                let open = self.path_rec(g.path)?.sealed.is_none_or(|s| d < s);
                let continues = open && self.node_at(g.path, d)?.is_none();
                let j = self.gn(g.jump)?;
                let jj = self.gn(j.jump)?;
                let jump = if g.pdepth - j.pdepth == j.pdepth - jj.pdepth {
                    j.jump
                } else {
                    *p
                };
                (continues.then_some(g.path), d, jump)
            }
        };
        let path = match path {
            Some(p) => p,
            None => {
                let p = self.meta.paths;
                self.meta.paths += 1;
                let rec = PathRec {
                    head: pdepth,
                    up: first.as_ref().map(|f| f.0),
                    levels: None,
                    sealed: None,
                };
                self.put_enc(keys::path(p), &rec);
                p
            }
        };
        let merge = if parents.len() > 1 {
            Some(id)
        } else {
            first.as_ref().and_then(|f| f.1.merge)
        };
        let g = GNode {
            parents: parents.to_vec(),
            depth,
            path,
            pdepth,
            jump,
            merge,
            made,
            made_len: 0,
        };
        self.put_enc(keys::gnode(id), &g);
        self.put(keys::pnode(path, pdepth), &id.0.to_be_bytes());
        for p in parents {
            self.put(keys::kid(*p, id), &[]);
        }
        if parents.len() < 2 {
            return Ok(vec![]);
        }
        let sides = self.sides_of(parents)?;
        for s in &sides {
            let mut rec = self.path_rec(s.path)?;
            for (l, k) in blocks(s.from, s.to) {
                self.put(keys::sidex(s.path, l, k, id), &[]);
                rec.levels = Some(rec.levels.map_or(l, |x| x.max(l)));
            }
            self.put_enc(keys::path(s.path), &rec);
        }
        self.put_enc(keys::merge(id), &Sides(&sides));
        Ok(sides)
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

    /// Removes the nodes `gone` (a node with everything under it) from the graph. Nothing is placed again where they
    /// were on a path, so no key naming a node by its path and depth names another.
    pub fn remove_nodes(&mut self, gone: &[NodeId]) -> Result<()>
    where
        K: Staging,
    {
        for g in gone {
            let node = self.gn(*g)?;
            for p in &node.parents {
                self.del(keys::kid(*p, *g));
            }
            if node.parents.len() > 1 {
                for s in self.sides(*g)? {
                    for (l, k) in blocks(s.from, s.to) {
                        self.del(keys::sidex(s.path, l, k, *g));
                    }
                }
                self.del(keys::merge(*g));
            }
        }
        for g in gone {
            let node = (*self.gn(*g)?).clone();
            let rec = self.get_with(&keys::path(node.path), |b| b.map(PathRec::decode).transpose())??;
            if let Some(mut rec) = rec {
                if rec.head == node.pdepth {
                    self.del(keys::path(node.path));
                } else if rec.sealed.is_none_or(|s| node.pdepth < s) {
                    rec.sealed = Some(node.pdepth);
                    self.put_enc(keys::path(node.path), &rec);
                }
            }
            self.del(keys::pnode(node.path, node.pdepth));
            self.del_prefix(&keys::kids(*g))?;
            self.del(keys::gnode(*g));
        }
        Ok(())
    }
}

/// The stretches of a node's first-parent ancestry, nearest first.
pub struct Segments<'t, 'a, K: Keys> {
    tx: &'t Tx<'a, K>,
    next: Option<Seg>,
}

impl<K: Keys> Iterator for Segments<'_, '_, K> {
    type Item = Result<Seg>;

    fn next(&mut self) -> Option<Result<Seg>> {
        let s = self.next.take()?;
        let up = match self.tx.path_rec(s.path) {
            Ok(r) => r.up,
            Err(e) => return Some(Err(e)),
        };
        if let Some(u) = up {
            match self.tx.gn(u) {
                Ok(g) => {
                    self.next = Some(Seg {
                        path: g.path,
                        cut: g.pdepth,
                    })
                }
                Err(e) => return Some(Err(e)),
            }
        }
        Some(Ok(s))
    }
}

#[cfg(test)]
mod tests {
    use super::blocks;

    #[test]
    fn blocks_cover_an_interval_exactly() {
        for from in 0..70u32 {
            for to in from..70 {
                let mut got: Vec<u32> = Vec::new();
                for (l, k) in blocks(from, to) {
                    let s = (k << l) as u32;
                    got.extend(s..s + (1u32 << l));
                }
                got.sort();
                assert_eq!(got, (from..=to).collect::<Vec<_>>());
                assert!(blocks(from, to).len() <= 2 * 7 + 2);
            }
        }
    }
}
