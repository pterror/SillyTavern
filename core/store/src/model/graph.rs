//! The history graph: nodes with their parents and children, and ancestry by depth jump pointers.
//!
//! Each node keeps jump pointers along its first parents (the 2^k-th first-parent ancestor), its depth along
//! them, and the nearest merge at or above it on that chain. A node is an ancestor of `n` if it is on `n`'s
//! first-parent chain (one jump search) or an ancestor of another parent of a merge on that chain, so ancestry
//! costs O(log d) per merge it passes.

use std::collections::{HashMap, HashSet};

use crate::interface::NodeId;

#[derive(Clone)]
struct GNode {
    parents: Vec<NodeId>,
    children: Vec<NodeId>,
    /// The longest path from a root.
    depth: u32,
    fdepth: u32,
    jumps: Vec<NodeId>,
    merge: Option<NodeId>,
    /// The position it was made at.
    made: u64,
}

#[derive(Clone, Default)]
pub struct Graph {
    nodes: HashMap<NodeId, GNode>,
    merges: Vec<NodeId>,
}

impl Graph {
    pub fn exists(&self, n: NodeId) -> bool {
        self.nodes.contains_key(&n)
    }

    pub fn add(&mut self, id: NodeId, parents: &[NodeId], made: u64) {
        let first = parents.first().map(|p| &self.nodes[p]);
        let depth = parents.iter().map(|p| self.nodes[p].depth + 1).max().unwrap_or(0);
        let fdepth = first.map_or(0, |p| p.fdepth + 1);
        let mut jumps = Vec::new();
        if let Some(&p) = parents.first() {
            jumps.push(p);
            let mut k = 0;
            while let Some(&up) = self.nodes[&jumps[k]].jumps.get(k) {
                jumps.push(up);
                k += 1;
            }
        }
        let merge = if parents.len() > 1 {
            Some(id)
        } else {
            first.and_then(|p| p.merge)
        };
        for p in parents {
            self.nodes.get_mut(p).unwrap().children.push(id);
        }
        if parents.len() > 1 {
            self.merges.push(id);
        }
        self.nodes.insert(
            id,
            GNode {
                parents: parents.to_vec(),
                children: Vec::new(),
                depth,
                fdepth,
                jumps,
                merge,
                made,
            },
        );
    }

    pub fn made(&self, n: NodeId) -> u64 {
        self.nodes[&n].made
    }

    pub fn parents(&self, n: NodeId) -> &[NodeId] {
        &self.nodes[&n].parents
    }

    pub fn children(&self, n: NodeId) -> &[NodeId] {
        &self.nodes[&n].children
    }

    /// Every node with more than one parent, in the order they were made.
    pub fn merges(&self) -> &[NodeId] {
        &self.merges
    }

    pub fn depth(&self, n: NodeId) -> u32 {
        self.nodes[&n].depth
    }

    /// The first-parent ancestor of `n` at first-parent depth `d`.
    fn up_to(&self, mut n: NodeId, d: u32) -> NodeId {
        let mut diff = self.nodes[&n].fdepth - d;
        let mut k = 0;
        while diff > 0 {
            if diff & 1 == 1 {
                n = self.nodes[&n].jumps[k];
            }
            diff >>= 1;
            k += 1;
        }
        n
    }

    /// Whether `a` is `n` or above it.
    pub fn is_ancestor(&self, a: NodeId, n: NodeId) -> bool {
        if !self.exists(a) || !self.exists(n) {
            return false;
        }
        let mut seen = HashSet::new();
        self.above(a, n, &mut seen)
    }

    fn above(&self, a: NodeId, n: NodeId, seen: &mut HashSet<NodeId>) -> bool {
        let an = &self.nodes[&a];
        let mut at = n;
        loop {
            let node = &self.nodes[&at];
            if an.depth > node.depth {
                return false;
            }
            if an.fdepth <= node.fdepth && self.up_to(at, an.fdepth) == a {
                return true;
            }
            let Some(m) = node.merge else { return false };
            for &p in &self.nodes[&m].parents[1..] {
                if seen.insert(p) && self.above(a, p, seen) {
                    return true;
                }
            }
            match self.nodes[&m].parents.first() {
                Some(&p) => at = p,
                None => return false,
            }
        }
    }

    /// `n` and every node under it.
    pub fn under(&self, n: NodeId) -> Vec<NodeId> {
        let mut out = vec![n];
        let mut seen: HashSet<NodeId> = out.iter().copied().collect();
        let mut i = 0;
        while i < out.len() {
            for &c in &self.nodes[&out[i]].children {
                if seen.insert(c) {
                    out.push(c);
                }
            }
            i += 1;
        }
        out
    }

    /// Removes `n` and every node under it.
    pub fn remove_under(&mut self, n: NodeId) -> Vec<NodeId> {
        let gone = self.under(n);
        let set: HashSet<NodeId> = gone.iter().copied().collect();
        for g in &gone {
            let parents = self.nodes[g].parents.clone();
            for p in parents {
                if !set.contains(&p) {
                    self.nodes.get_mut(&p).unwrap().children.retain(|c| !set.contains(c));
                }
            }
        }
        for g in &gone {
            self.nodes.remove(g);
        }
        self.merges.retain(|m| !set.contains(m));
        gone
    }
}
