//! A write as the log keeps it: the operation, its inputs resolved against the handle that made it, and what each
//! module function it called gave. The store runs it once, on the stage its commit derives on, to answer and to
//! derive; a replay runs the same code on the state before it, with a [`Run`] that answers from those results
//! alone. So nothing derived is in the log, and a replay derives exactly what the commit did.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::ops::Range as Span;
use std::rc::Rc;
use std::sync::Arc;

use st_core_value::tree::Id;

use super::built::Need;
use super::content::Tree;
use super::cells::{self, Ent};
use super::codec::{Enc, R, W, corrupt, u64_of};
use super::disk::{Keys, Staging};
use super::keys;
use super::state::{self, Ix, Meta, Registry, get_index, put_index};
use super::tx::{Caches, Tx};
use super::watch::Step;
use crate::interface::*;

/// A write, with everything it reads of the handle that made it.
#[derive(Clone, Debug)]
pub enum Op {
    Node {
        parents: Vec<NodeId>,
    },
    Reserve {
        ents: u64,
    },
    Declare {
        c: Name,
        decl: Decl,
    },
    Apply {
        node: NodeId,
        changes: Vec<Change>,
        wanted: Vec<Need>,
    },
    Squash {
        node: NodeId,
        entity: EntityId,
        c: Name,
        from: Position,
        to: Position,
    },
    Purge {
        what: Purge,
        gone: BTreeSet<u64>,
        node: Option<NodeId>,
        scope: Option<Vec<NodeId>>,
    },
    Expire {
        now: Time,
    },
    Prepare {
        cond: Cond,
        order: Vec<Sort>,
    },
    Build {
        steps: usize,
        wanted: Vec<Need>,
    },
    Blob {
        bytes: Vec<u8>,
        until: Time,
    },
    Hold {
        id: u64,
        kind: Name,
        data: Value,
        until: Time,
    },
    Keep {
        what: Kept,
        until: Time,
        comps: Option<Vec<Name>>,
    },
    Released {
        kind: Name,
        hold: HoldId,
    },
    /// Writes only what reads changed of the registry and counters.
    Flush,
}

pub enum Answer {
    Node(NodeId),
    Pos(Position),
    OptPos(Option<Position>),
    Span(Span<Position>),
    OptSpan(Option<Span<Position>>),
    Flag(bool),
    Hash(Hash),
    /// Whether the query's indexes are current, whether it started or dropped any, and what it needs.
    Prepared(bool, bool, Vec<Need>),
    Unit,
}

impl Answer {
    pub fn node(self) -> NodeId {
        match self {
            Answer::Node(n) => n,
            _ => unreachable!("an operation's answer"),
        }
    }
    pub fn pos(self) -> Position {
        match self {
            Answer::Pos(p) => p,
            _ => unreachable!("an operation's answer"),
        }
    }
    pub fn opt_pos(self) -> Option<Position> {
        match self {
            Answer::OptPos(p) => p,
            _ => unreachable!("an operation's answer"),
        }
    }
    pub fn span(self) -> Span<Position> {
        match self {
            Answer::Span(s) => s,
            _ => unreachable!("an operation's answer"),
        }
    }
    pub fn opt_span(self) -> Option<Span<Position>> {
        match self {
            Answer::OptSpan(s) => s,
            _ => unreachable!("an operation's answer"),
        }
    }
    pub fn flag(self) -> bool {
        match self {
            Answer::Flag(b) => b,
            _ => unreachable!("an operation's answer"),
        }
    }
    pub fn hash(self) -> Hash {
        match self {
            Answer::Hash(h) => h,
            _ => unreachable!("an operation's answer"),
        }
    }
}

/// Whether `x` is in the nodes a scope reaches.
fn in_nodes<K: Keys>(tx: &Tx<'_, K>, scope: &Option<Vec<NodeId>>, x: NodeId) -> Result<bool> {
    if !tx.exists(x)? {
        return Ok(false);
    }
    match scope {
        None => Ok(true),
        Some(roots) => {
            for r in roots {
                if tx.is_ancestor(*r, x)? {
                    return Ok(true);
                }
            }
            Ok(false)
        }
    }
}

fn settle<K: Staging>(tx: &mut Tx<'_, K>, dirty: super::cells::Dirty, rewrites: super::cells::Rewrites) -> Result<()> {
    tx.derive(dirty)?;
    tx.rederive(rewrites)
}

fn mark<K: Staging>(tx: &mut Tx<'_, K>, pos: u64, ent: Ent, node: NodeId, e: EntityId) {
    tx.put_enc(keys::log(pos), &ent);
    tx.put(keys::mark(node, pos), &[]);
    tx.put(keys::epos(e, pos), &[]);
}

fn comp_at(b: &[u8]) -> Result<Option<Name>> {
    match b.first() {
        Some(0) => Ok(None),
        Some(1) => {
            let mut at = 1;
            let n = super::codec::get_esc(b, &mut at)?;
            Ok(Some(Name::from(
                std::str::from_utf8(&n).map_err(|_| corrupt("a name"))?,
            )))
        }
        _ => Err(corrupt("a cell's component")),
    }
}

impl<K: Keys> Tx<'_, K> {
    pub fn perform(&mut self, op: &Op) -> Result<Answer>
    where
        K: Staging,
    {
        Ok(match op {
            Op::Node { parents } => Answer::Node(op_node(self, parents)?),
            Op::Reserve { ents } => {
                op_reserve(self, *ents)?;
                Answer::Unit
            }
            Op::Declare { c, decl } => Answer::Pos(op_declare(self, c, decl)?),
            Op::Apply { node, changes, wanted } => Answer::Span(op_apply(self, *node, changes, wanted)?),
            Op::Squash {
                node,
                entity,
                c,
                from,
                to,
            } => Answer::OptPos(op_squash(self, *node, *entity, c, *from, *to)?),
            Op::Purge {
                what,
                gone,
                node,
                scope,
            } => Answer::Pos(op_purge(self, what, gone, *node, scope)?),
            Op::Expire { now } => Answer::OptSpan(op_expire(self, *now)?),
            Op::Prepare { cond, order } => {
                let mut wanted = Vec::new();
                let (ready, changed) = self.prepare(cond, order, &mut wanted)?;
                Answer::Prepared(ready, changed, wanted)
            }
            Op::Build { steps, wanted } => Answer::Flag(op_build(self, *steps, wanted)?),
            Op::Blob { bytes, until } => Answer::Hash(op_blob(self, bytes, *until)?),
            Op::Hold { id, kind, data, until } => {
                op_hold(self, *id, kind, data, *until)?;
                Answer::Unit
            }
            Op::Keep { what, until, comps } => {
                self.keep_until(*what, *until, comps)?;
                Answer::Unit
            }
            Op::Released { kind, hold } => {
                op_released(self, kind, *hold)?;
                Answer::Unit
            }
            Op::Flush => Answer::Unit,
        })
    }

    /// Writes the registry entries `ids` and the counters, as the end of every commit does.
    fn finish(&mut self, ids: &BTreeSet<u64>)
    where
        K: Staging,
    {
        for id in ids.iter().chain(&self.reg_dirty.clone()) {
            match self.reg.ix.get(id) {
                Some(x) => {
                    let x = x.clone();
                    self.put_enc(keys::ixmeta(*id), &x);
                }
                None => self.del(keys::ixmeta(*id)),
            }
        }
        let meta = self.meta.clone();
        self.put_enc(keys::meta("meta"), &meta);
    }
}

/// What a write starts from: the counters and registry it reads, and the registry entries reads changed since the
/// last record, which it writes.
pub struct Start {
    pub meta: Meta,
    pub reg: Rc<Registry>,
    pub dirty: BTreeSet<u64>,
    pub config: Config,
}

/// What a write left besides its entries.
pub struct Ran {
    pub answer: Answer,
    pub meta: Meta,
    pub reg: Rc<Registry>,
    pub reg_dirty: BTreeSet<u64>,
    pub cleared_graph: bool,
    pub declared: bool,
    pub emitted: Vec<(WatchId, Event)>,
}

/// The store's one derivation: runs the write `op` from `start` on `stage`, as the record at `pos`, calling module
/// functions through `run`. A commit runs it with the modules, a replay with what the record kept of them. Once
/// the write has run, `record` says how long its record is, or that it needn't be written (nothing then goes to
/// the stage), given its answer and whether it wrote an entry.
#[allow(clippy::too_many_arguments)]
pub fn run_write<S: Staging>(
    stage: &mut S,
    start: &Start,
    run: &dyn Run,
    cache: &std::cell::RefCell<Caches>,
    live: Vec<(WatchId, super::watch::Watch)>,
    op: &Op,
    pos: u64,
    record: impl FnOnce(&Answer, bool, &Tx<'_, S>) -> Option<u64>,
) -> Result<Ran> {
    let mut tx = Tx::new(stage, start.meta.clone(), start.reg.clone(), run, start.config, cache);
    tx.live = live;
    let answer = tx.perform(op)?;
    let len = record(&answer, tx.wrote(), &tx);
    let ran = Ran {
        answer,
        meta: tx.meta.clone(),
        reg: tx.reg.clone(),
        reg_dirty: tx.reg_dirty.clone(),
        cleared_graph: tx.cleared_graph,
        declared: tx.declared,
        emitted: std::mem::take(&mut tx.emitted),
    };
    if let Some(len) = len {
        tx.finish(&start.dirty);
        tx.settle(pos, len);
    }
    Ok(ran)
}

fn op_node<K: Staging>(tx: &mut Tx<'_, K>, parents: &[NodeId]) -> Result<NodeId> {
    let pos = tx.take_pos();
    let id = NodeId(tx.meta.next_node);
    tx.meta.next_node += 1;
    let sides = tx.add_node(id, parents, pos)?;
    tx.put_enc(
        keys::log(pos),
        &Ent::Node {
            id,
            parents: parents.to_vec(),
        },
    );
    if parents.len() > 1 {
        let mut dirty = Vec::new();
        for s in sides {
            for (k, _) in tx.all(&keys::nodecells(s))? {
                let prefix = keys::nodecells(s).len();
                let e = EntityId(u64_of(&k[prefix..prefix + 8])?);
                dirty.push((e, comp_at(&k[prefix + 8..])?, id));
            }
        }
        dirty.sort();
        dirty.dedup();
        for (e, c, m) in &dirty {
            tx.put(keys::emerge(*e, c.as_deref(), *m), &[]);
        }
        tx.derive(dirty)?;
    }
    tx.report(&Step::Node(parents.to_vec()), vec![], pos)?;
    Ok(id)
}

fn op_reserve<K: Staging>(tx: &mut Tx<'_, K>, ents: u64) -> Result<()> {
    tx.meta.ents = ents;
    Ok(())
}

fn op_declare<K: Staging>(tx: &mut Tx<'_, K>, c: &Name, decl: &Decl) -> Result<Position> {
    let step = Step::Touch {
        node: None,
        entity: None,
        comp: Some(c.clone()),
    };
    let probes = tx.probe(&step)?;
    let pos = tx.take_pos();
    let full = decl.retention == Retention::Full;
    tx.put_enc(keys::decl(c, pos), &state::DeclEntry(decl));
    tx.put_enc(keys::log(pos), &Ent::Declare(c.clone()));
    tx.declared = true;
    let mut rewrites = Vec::new();
    if !full {
        let mut cells = Vec::new();
        for (k, _) in tx.all(&keys::compes(c))? {
            let e = EntityId(u64_of(&k[k.len() - 8..])?);
            for x in tx.sum(e)?.nodes(c) {
                cells.push((e, *x));
            }
        }
        let mut plans = Vec::new();
        for (e, x) in &cells {
            plans.push((*e, tx.current_plan(*e, c, *x)?));
        }
        for (e, plan) in plans {
            if let Some(lo) = tx.apply_current(c, plan)? {
                rewrites.push((e, Some(c.clone()), lo));
            }
        }
    }
    tx.reindex(c)?;
    tx.rederive(rewrites)?;
    tx.report(&step, probes, pos)?;
    tx.collect()?;
    Ok(Position(pos))
}

fn op_apply<K: Staging>(
    tx: &mut Tx<'_, K>,
    node: NodeId,
    changes: &[Change],
    wanted: &[Need],
) -> Result<Span<Position>> {
    let start = tx.meta.last + 1;
    for ch in changes {
        let step = tx.step_of(node, ch)?;
        let probes = tx.probe(&step)?;
        let pos = tx.take_pos();
        let (dirty, rewrites) = tx.write(pos, node, ch)?;
        settle(tx, dirty, rewrites)?;
        tx.report(&step, probes, pos)?;
    }
    tx.collect()?;
    tx.keep_space(wanted);
    tx.sweep()?;
    Ok(Position(start)..Position(tx.meta.last + 1))
}

fn op_squash<K: Staging>(
    tx: &mut Tx<'_, K>,
    node: NodeId,
    entity: EntityId,
    c: &Name,
    from: Position,
    to: Position,
) -> Result<Option<Position>> {
    let within = |p: &u64| (from.0..=to.0).contains(p);
    if tx.dels_at(entity, node)?.iter().any(|d| within(&d.0)) {
        return Err(Error::invalid("a delete of the entity lies in the run"));
    }
    let run: Vec<(u64, cells::Rec)> = tx
        .writes_at(entity, c, node)?
        .into_iter()
        .filter(|w| within(&w.0))
        .collect();
    if run.len() < 2 {
        return Ok(None);
    }
    let mut keep = None;
    let mut paths: Vec<Path> = Vec::new();
    for (p, r) in &run {
        if tx.is_live(*p)? {
            keep = Some(*p);
            paths.push(r.path.clone());
        }
    }
    paths.dedup();
    if paths.len() > 1 {
        return Err(Error::invalid("a run squashes when its changes write one field"));
    }
    let fixed = match keep {
        Some(k) => {
            let r = tx.rec(k)?.unwrap();
            let (whole, ver) = r.result_at(u64::MAX).unwrap();
            Some((k, r.path.clone(), whole.clone(), ver))
        }
        None => None,
    };
    let step = Step::Touch {
        node: Some(node),
        entity: Some(entity),
        comp: Some(c.clone()),
    };
    let probes = tx.probe(&step)?;
    let drop: BTreeSet<u64> = run.iter().map(|r| r.0).filter(|p| Some(*p) != keep).collect();
    tx.remove_recs(&drop)?;
    if let Some((k, at, whole, ver)) = fixed {
        tx.fix(k, at, whole, ver)?;
    }
    let pos = tx.take_pos();
    mark(
        tx,
        pos,
        Ent::Squash {
            node,
            entity,
            comp: c.clone(),
        },
        node,
        entity,
    );
    settle(
        tx,
        vec![(entity, Some(c.clone()), node)],
        vec![(entity, Some(c.clone()), run[0].0)],
    )?;
    tx.report(&step, probes, pos)?;
    tx.collect()?;
    Ok(Some(Position(pos)))
}

fn op_purge<K: Staging>(
    tx: &mut Tx<'_, K>,
    what: &Purge,
    gone_recs: &BTreeSet<u64>,
    gone_node: Option<NodeId>,
    scope: &Option<Vec<NodeId>>,
) -> Result<Position> {
    let mut gone_recs = gone_recs.clone();
    let scope_nodes = |tx: &Tx<'_, K>, x: NodeId| in_nodes(tx, scope, x);
    let mut markers: BTreeSet<u64> = BTreeSet::new();
    let mut gone_nodes: HashSet<NodeId> = HashSet::new();
    let mut forgotten: HashSet<(EntityId, NodeId)> = HashSet::new();
    let mut ents: BTreeMap<EntityId, u64> = BTreeMap::new();
    if let Purge::Entity(e) = &what {
        for (k, _) in tx.all(&keys::lents_all(*e))? {
            let elem = u64_of(&k[k.len() - 8..])?;
            let node = tx.item_node(elem)?;
            if scope_nodes(tx, node)? {
                forgotten.insert((*e, node));
            }
        }
        for (k, _) in tx.all(&keys::eposes(*e))? {
            let p = u64_of(&k[k.len() - 8..])?;
            if let Some(Ent::Squash { node, .. } | Ent::Expired { node, .. }) = tx.ent(p)?
                && scope_nodes(tx, node)?
            {
                markers.insert(p);
            }
        }
    }
    let mut under = Vec::new();
    if let Some(n) = gone_node {
        under = tx.under(n)?;
        for x in &under {
            gone_nodes.insert(*x);
            for (k, _) in tx.all(&keys::nodecells(*x))? {
                let prefix = keys::nodecells(*x).len();
                let e = EntityId(u64_of(&k[prefix..prefix + 8])?);
                let ps = match comp_at(&k[prefix + 8..])? {
                    Some(c) => tx.writes_at(e, &c, *x)?,
                    None => tx.dels_at(e, *x)?,
                };
                gone_recs.extend(ps.into_iter().map(|w| w.0));
            }
            for (k, _) in tx.all(&keys::marks(*x))? {
                markers.insert(u64_of(&k[k.len() - 8..])?);
            }
            markers.insert(tx.made(*x)?);
        }
    }
    for p in &gone_recs {
        if let Some(r) = tx.rec(*p)? {
            forgotten.insert((r.entity, r.node));
            let lo = ents.entry(r.entity).or_insert(*p);
            *lo = (*lo).min(*p);
        }
    }
    if let Purge::Entity(e) = &what {
        ents.entry(*e).or_insert(u64::MAX);
    }
    let mut held_at: Vec<(NodeId, EntityId)> = Vec::new();
    for x in &under {
        for (k, _) in tx.all(&keys::xcells(*x))? {
            held_at.push((*x, EntityId(u64_of(&k[k.len() - 8..])?)));
        }
    }
    tx.remove_recs(&gone_recs)?;
    for p in &markers {
        if let Some(Ent::Squash { node, entity, .. } | Ent::Expired { node, entity, .. }) = tx.ent(*p)? {
            tx.del(keys::mark(node, *p));
            tx.del(keys::epos(entity, *p));
        }
        tx.del(keys::log(*p));
    }
    if !under.is_empty() {
        tx.remove_nodes(&under)?;
        tx.cleared_graph = true;
    }
    for e in ents.keys() {
        tx.replay_entity(*e)?;
    }
    let pos = tx.take_pos();
    tx.put_enc(keys::log(pos), &Ent::Reset);
    tx.report(&Step::Reset, vec![], pos)?;
    for (x, e) in &held_at {
        for c in tx.comps_of(*e)? {
            tx.derive_cell(*e, &c, *x)?;
        }
        tx.forget_cell(*e, *x)?;
    }
    let mut rewrites = Vec::new();
    for (e, lo) in &ents {
        rewrites.push((*e, None, (*lo).min(pos)));
    }
    tx.rederive(rewrites)?;
    let mut forget: BTreeSet<EntityId> = ents.keys().copied().collect();
    forget.extend(held_at.iter().map(|h| h.1));
    for e in &forget {
        let gone = |tx: &Tx<'_, K>, c: &str, x: NodeId| -> Result<bool> {
            if gone_nodes.contains(&x) {
                return Ok(true);
            }
            if !forgotten.contains(&(*e, x)) {
                return Ok(false);
            }
            Ok(!tx.cell_nodes(*e, c)?.contains(&x))
        };
        tx.forget_rows(*e, gone)?;
    }
    for e in ents.keys() {
        tx.drop_comps(*e)?;
        for (k, v) in tx.all(&keys::recent(*e))? {
            tx.release_record(u64_of(&k[k.len() - 8..])?, u64_of(&v)?)?;
            tx.del(k);
        }
    }
    tx.collect()?;
    Ok(Position(pos))
}

fn op_expire<K: Staging>(tx: &mut Tx<'_, K>, now: Time) -> Result<Option<Span<Position>>> {
    let old = tx.meta.now;
    tx.meta.now = old.max(now);
    let to = keys::K::t(keys::EXPIRING).u(tx.meta.now.0 + 1).k();
    let mut due: Vec<u64> = Vec::new();
    for (k, _) in tx.scan(&[keys::EXPIRING], &to, usize::MAX, false)? {
        due.push(u64_of(&k[9..17])?);
    }
    due.sort();
    let start = tx.meta.last + 1;
    for p in due {
        let Some(r) = tx.rec(p)? else { continue };
        let comp = r.comp.clone().unwrap();
        let step = Step::Touch {
            node: Some(r.node),
            entity: Some(r.entity),
            comp: Some(comp.clone()),
        };
        let probes = tx.probe(&step)?;
        tx.remove_recs(&[p].into())?;
        let pos = tx.take_pos();
        mark(
            tx,
            pos,
            Ent::Expired {
                node: r.node,
                entity: r.entity,
                comp: comp.clone(),
            },
            r.node,
            r.entity,
        );
        settle(
            tx,
            vec![(r.entity, Some(comp.clone()), r.node)],
            vec![(r.entity, Some(comp), p)],
        )?;
        tx.report(&step, probes, pos)?;
    }
    let now = tx.meta.now;
    tx.passed(old, now)?;
    tx.collect()?;
    Ok((tx.meta.last >= start).then(|| Position(start)..Position(tx.meta.last + 1)))
}

fn op_build<K: Staging>(tx: &mut Tx<'_, K>, steps: usize, wanted: &[Need]) -> Result<bool> {
    let more = tx.build(steps, wanted)?;
    tx.sweep()?;
    Ok(more)
}

fn op_blob<K: Staging>(tx: &mut Tx<'_, K>, bytes: &[u8], until: Time) -> Result<Hash> {
    let h = tx.put_blob(bytes, until)?;
    tx.collect()?;
    Ok(h)
}

fn op_hold<K: Staging>(tx: &mut Tx<'_, K>, id: u64, kind: &str, data: &Value, until: Time) -> Result<()> {
    if id >= tx.meta.holds {
        tx.meta.holds = id + super::RESERVE;
    }
    tx.new_hold(HoldId(id), kind, data.clone(), until)?;
    tx.collect()
}

fn op_released<K: Staging>(tx: &mut Tx<'_, K>, kind: &str, hold: HoldId) -> Result<()> {
    if tx.remove_hold(kind, hold)? {
        Ok(())
    } else {
        Err(Error::NotFound)
    }
}

// ---------------------------------------------------------------- what functions gave

/// A call's key: its function, and the root content id of each argument's value tree.
fn fact_key(func: &Func, args: &[Value], cache: &std::cell::RefCell<Caches>) -> [u8; 32] {
    let mut h = blake3::Hasher::new();
    h.update(&(func.0.len() as u64).to_be_bytes());
    h.update(&func.0);
    for a in args {
        h.update(&Tree::of(a, cache).id());
    }
    *h.finalize().as_bytes()
}

/// Runs functions through `inner`, keeping what each call gave as a tree, whose nodes the record holds only where
/// the keyspace before it lacks them.
pub struct Recording<'a> {
    pub inner: &'a dyn Run,
    pub cache: &'a std::cell::RefCell<Caches>,
    pub facts: std::cell::RefCell<BTreeMap<[u8; 32], Tree>>,
}

impl Run for Recording<'_> {
    fn run(&self, func: &Func, args: &[Value]) -> Outcome {
        let out = self.inner.run(func, args)?;
        let key = fact_key(func, args, self.cache);
        self.facts.borrow_mut().insert(key, Tree::of(&out, self.cache));
        Ok(out)
    }
}

/// Answers each call from what the commit kept of it.
struct Facts<'a>(HashMap<[u8; 32], Value>, &'a std::cell::RefCell<Caches>);

impl Run for Facts<'_> {
    fn run(&self, func: &Func, args: &[Value]) -> Outcome {
        self.0
            .get(&fact_key(func, args, self.1))
            .cloned()
            .ok_or_else(|| Fail::msg(format!("a store record lacks what {func:?} gave")))
    }
}

// ---------------------------------------------------------------- records

const VERSION: u8 = 4;

fn put_names(w: &mut W, ns: &Option<Vec<Name>>) {
    match ns {
        None => {
            w.byte(0);
        }
        Some(ns) => {
            w.byte(1).var(ns.len() as u64);
            ns.iter().for_each(|n| {
                w.name(n);
            });
        }
    }
}

fn get_names(r: &mut R) -> Result<Option<Vec<Name>>> {
    Ok(match r.byte()? {
        0 => None,
        _ => {
            let n = r.var()?;
            Some((0..n).map(|_| r.name()).collect::<Result<_>>()?)
        }
    })
}

fn put_nodes(w: &mut W, ns: &[NodeId]) {
    w.var(ns.len() as u64);
    ns.iter().for_each(|n| {
        w.var(n.0);
    });
}

fn get_nodes(r: &mut R) -> Result<Vec<NodeId>> {
    let n = r.var()?;
    (0..n).map(|_| r.var().map(NodeId)).collect()
}

fn put_needs(w: &mut W, ns: &[Need]) {
    w.var(ns.len() as u64);
    for (c, i) in ns {
        put_names(w, &c.clone().map(|c| vec![c]));
        put_index(w, i);
    }
}

fn get_needs(r: &mut R) -> Result<Vec<Need>> {
    let n = r.var()?;
    (0..n)
        .map(|_| {
            let c = get_names(r)?.and_then(|v| v.into_iter().next());
            Ok((c, get_index(r)?))
        })
        .collect()
}

fn put_change(w: &mut W, c: &Change, tree: &mut dyn FnMut(&Value) -> Result<Vec<u8>>) -> Result<()> {
    match c {
        Change::Write {
            entity,
            component,
            field,
            func,
            arg,
            expires,
        } => {
            w.byte(0)
                .var(entity.0)
                .name(component)
                .path(field)
                .bytes(&func.0)
                .bytes(&tree(arg)?)
                .opt(expires.map(|t| t.0));
        }
        Change::Delete { entity } => {
            w.byte(1).var(entity.0);
        }
        Change::Revert { position } => {
            w.byte(2).var(position.0);
        }
    }
    Ok(())
}

fn get_change(r: &mut R, load: &dyn Fn(&[u8]) -> Result<Value>) -> Result<Change> {
    Ok(match r.byte()? {
        0 => {
            let entity = EntityId(r.var()?);
            let component = r.name()?;
            let field = r.path()?;
            let func = Func(r.bytes()?.into());
            let arg = load(r.bytes()?)?;
            Change::Write {
                entity,
                component,
                field,
                func,
                arg,
                expires: r.opt()?.map(Time),
            }
        }
        1 => Change::Delete {
            entity: EntityId(r.var()?),
        },
        2 => Change::Revert {
            position: Position(r.var()?),
        },
        _ => return Err(corrupt("a change")),
    })
}

fn put_cond(w: &mut W, c: &Cond) {
    match c {
        Cond::Has(n) => {
            w.byte(0).name(n);
        }
        Cond::Is(e) => {
            w.byte(1).var(e.0);
        }
        Cond::Eq(f, v) => {
            w.byte(2);
            state::put_field(w, f);
            w.value(v);
        }
        Cond::Cmp(f, o, v) => {
            w.byte(3);
            state::put_field(w, f);
            w.byte(match o {
                Ordering::Lt => 0,
                Ordering::Le => 1,
                Ordering::Gt => 2,
                Ordering::Ge => 3,
            })
            .value(v);
        }
        Cond::In(f, vs) => {
            w.byte(4);
            state::put_field(w, f);
            w.var(vs.len() as u64);
            vs.iter().for_each(|v| {
                w.value(v);
            });
        }
        Cond::To(f, e) => {
            w.byte(5);
            state::put_field(w, f);
            w.var(e.0);
        }
        Cond::Words(f, t) => {
            w.byte(6);
            state::put_field(w, f);
            w.name(t);
        }
        Cond::All(cs) | Cond::Any(cs) => {
            w.byte(if matches!(c, Cond::All(_)) { 7 } else { 8 })
                .var(cs.len() as u64);
            cs.iter().for_each(|c| put_cond(w, c));
        }
        Cond::Not(c) => {
            w.byte(9);
            put_cond(w, c);
        }
        Cond::Op { component, func, arg } => {
            w.byte(10).name(component).bytes(&func.0).value(arg);
        }
    }
}

fn get_cond(r: &mut R) -> Result<Cond> {
    Ok(match r.byte()? {
        0 => Cond::Has(r.name()?),
        1 => Cond::Is(EntityId(r.var()?)),
        2 => {
            let f = state::get_field(r)?;
            Cond::Eq(f, r.value()?)
        }
        3 => {
            let f = state::get_field(r)?;
            let o = match r.byte()? {
                0 => Ordering::Lt,
                1 => Ordering::Le,
                2 => Ordering::Gt,
                _ => Ordering::Ge,
            };
            Cond::Cmp(f, o, r.value()?)
        }
        4 => {
            let f = state::get_field(r)?;
            let n = r.var()?;
            Cond::In(f, (0..n).map(|_| r.value()).collect::<Result<_>>()?)
        }
        5 => {
            let f = state::get_field(r)?;
            Cond::To(f, EntityId(r.var()?))
        }
        6 => {
            let f = state::get_field(r)?;
            Cond::Words(f, r.name()?.to_string())
        }
        t @ (7 | 8) => {
            let n = r.var()?;
            let cs = (0..n).map(|_| get_cond(r)).collect::<Result<_>>()?;
            if t == 7 { Cond::All(cs) } else { Cond::Any(cs) }
        }
        9 => Cond::Not(Box::new(get_cond(r)?)),
        10 => {
            let component = r.name()?;
            let func = Func(r.bytes()?.into());
            Cond::Op {
                component,
                func,
                arg: r.value()?,
            }
        }
        _ => return Err(corrupt("a condition")),
    })
}

fn put_op(w: &mut W, op: &Op, tree: &mut dyn FnMut(&Value) -> Result<Vec<u8>>) -> Result<()> {
    match op {
        Op::Node { parents } => {
            w.byte(0);
            put_nodes(w, parents);
        }
        Op::Reserve { ents } => {
            w.byte(1).var(*ents);
        }
        Op::Declare { c, decl } => {
            w.byte(2).name(c).bytes(&state::DeclEntry(decl).to_vec());
        }
        Op::Apply { node, changes, wanted } => {
            w.byte(3).var(node.0).var(changes.len() as u64);
            for c in changes {
                put_change(w, c, tree)?;
            }
            put_needs(w, wanted);
        }
        Op::Squash {
            node,
            entity,
            c,
            from,
            to,
        } => {
            w.byte(4).var(node.0).var(entity.0).name(c).var(from.0).var(to.0);
        }
        Op::Purge {
            what,
            gone,
            node,
            scope,
        } => {
            w.byte(5);
            match what {
                Purge::Change(p) => w.byte(0).var(p.0),
                Purge::Entity(e) => w.byte(1).var(e.0),
                Purge::Node(n) => w.byte(2).var(n.0),
            };
            w.var(gone.len() as u64);
            gone.iter().for_each(|p| {
                w.var(*p);
            });
            w.opt(node.map(|n| n.0));
            match scope {
                None => {
                    w.byte(0);
                }
                Some(ns) => {
                    w.byte(1);
                    put_nodes(w, ns);
                }
            }
        }
        Op::Expire { now } => {
            w.byte(6).var(now.0);
        }
        Op::Prepare { cond, order } => {
            w.byte(7);
            put_cond(w, cond);
            put_index(w, &Index::Order(order.clone()));
        }
        Op::Build { steps, wanted } => {
            w.byte(8).var(*steps as u64);
            put_needs(w, wanted);
        }
        Op::Blob { bytes, until } => {
            w.byte(9).bytes(bytes).var(until.0);
        }
        Op::Hold { id, kind, data, until } => {
            w.byte(10).var(*id).name(kind).value(data).var(until.0);
        }
        Op::Keep { what, until, comps } => {
            w.byte(11);
            match what {
                Kept::Blob(h) => w.byte(0).bytes(&h.0),
                Kept::Hold(h) => w.byte(1).var(h.0),
            };
            w.var(until.0);
            put_names(w, comps);
        }
        Op::Released { kind, hold } => {
            w.byte(12).name(kind).var(hold.0);
        }
        Op::Flush => {
            w.byte(13);
        }
    }
    Ok(())
}

fn get_op(r: &mut R, load: &dyn Fn(&[u8]) -> Result<Value>) -> Result<Op> {
    Ok(match r.byte()? {
        0 => Op::Node { parents: get_nodes(r)? },
        1 => Op::Reserve { ents: r.var()? },
        2 => {
            let c = r.name()?;
            Op::Declare {
                c,
                decl: state::decode_decl(r.bytes()?)?,
            }
        }
        3 => {
            let node = NodeId(r.var()?);
            let n = r.var()?;
            let changes = (0..n).map(|_| get_change(r, load)).collect::<Result<_>>()?;
            Op::Apply {
                node,
                changes,
                wanted: get_needs(r)?,
            }
        }
        4 => {
            let node = NodeId(r.var()?);
            let entity = EntityId(r.var()?);
            let c = r.name()?;
            let from = Position(r.var()?);
            Op::Squash {
                node,
                entity,
                c,
                from,
                to: Position(r.var()?),
            }
        }
        5 => {
            let what = match r.byte()? {
                0 => Purge::Change(Position(r.var()?)),
                1 => Purge::Entity(EntityId(r.var()?)),
                _ => Purge::Node(NodeId(r.var()?)),
            };
            let n = r.var()?;
            let gone = (0..n).map(|_| r.var()).collect::<Result<_>>()?;
            let node = r.opt()?.map(NodeId);
            let scope = match r.byte()? {
                0 => None,
                _ => Some(get_nodes(r)?),
            };
            Op::Purge {
                what,
                gone,
                node,
                scope,
            }
        }
        6 => Op::Expire { now: Time(r.var()?) },
        7 => {
            let cond = get_cond(r)?;
            let Index::Order(order) = get_index(r)? else {
                return Err(corrupt("an order"));
            };
            Op::Prepare { cond, order }
        }
        8 => {
            let steps = r.var()? as usize;
            Op::Build {
                steps,
                wanted: get_needs(r)?,
            }
        }
        9 => {
            let bytes = r.bytes()?.to_vec();
            Op::Blob {
                bytes,
                until: Time(r.var()?),
            }
        }
        10 => {
            let id = r.var()?;
            let kind = r.name()?;
            let data = r.value()?;
            Op::Hold {
                id,
                kind,
                data,
                until: Time(r.var()?),
            }
        }
        11 => {
            let what = match r.byte()? {
                0 => Kept::Blob(Hash(r.bytes()?.try_into().map_err(|_| corrupt("a hash"))?)),
                _ => Kept::Hold(HoldId(r.var()?)),
            };
            let until = Time(r.var()?);
            Op::Keep {
                what,
                until,
                comps: get_names(r)?,
            }
        }
        12 => {
            let kind = r.name()?;
            Op::Released {
                kind,
                hold: HoldId(r.var()?),
            }
        }
        13 => Op::Flush,
        _ => return Err(corrupt("an operation")),
    })
}

/// The record of a write: the counters and registry entries it starts from where reads changed them since the last
/// commit, the store's space bound, what each function gave, and the operation.
///
/// Values in it (what functions gave, changes' arguments) are root nodes; the nodes below them the keyspace before
/// the write lacks are in it too, so it derives from itself and that keyspace.
pub fn record<S: Staging>(
    tx: &Tx<'_, S>,
    meta: &Meta,
    dirty: &[(u64, Option<Ix>)],
    index_space: u64,
    facts: &BTreeMap<[u8; 32], Tree>,
    op: &Op,
) -> Result<Vec<u8>> {
    let mut nodes = BTreeMap::new();
    let mut body = W::new();
    body.var(facts.len() as u64);
    for (k, v) in facts {
        body.0.extend_from_slice(k);
        body.bytes(&tx.portable_tree(v, &mut nodes)?);
    }
    put_op(&mut body, op, &mut |v| tx.portable(v, &mut nodes))?;
    let mut w = W::new();
    w.byte(VERSION)
        .bytes(&meta.to_vec())
        .var(index_space)
        .var(dirty.len() as u64);
    for (id, ix) in dirty {
        w.var(*id);
        match ix {
            None => w.byte(0),
            Some(x) => w.byte(1).bytes(&x.to_vec()),
        };
    }
    w.var(nodes.len() as u64);
    for enc in nodes.values() {
        w.bytes(enc);
    }
    w.0.extend_from_slice(&body.0);
    Ok(w.done())
}

/// Derives the record at `pos` over the keyspace before it, writing what it makes into `stage`: [`run_write`], its
/// module functions answered from what the record kept.
pub fn derive<S: Staging>(pos: u64, record: &[u8], stage: &mut S) -> std::result::Result<(), String> {
    derive_in(pos, record, stage).map_err(|e| format!("a store record doesn't derive: {e:?}"))
}

fn derive_in<S: Staging>(pos: u64, record: &[u8], stage: &mut S) -> Result<()> {
    let mut r = R::new(record);
    if r.byte()? != VERSION {
        return Err(corrupt("a store record of another version"));
    }
    let meta = Meta::decode(r.bytes()?)?;
    let index_space = r.var()?;
    let mut reg = Registry::read(stage)?;
    let mut ids = BTreeSet::new();
    for _ in 0..r.var()? {
        let id = r.var()?;
        ids.insert(id);
        match r.byte()? {
            0 => {
                reg.ix.remove(&id);
            }
            _ => {
                reg.ix.insert(id, Ix::decode(r.bytes()?)?);
            }
        }
    }
    let mut nodes: HashMap<Id, Arc<[u8]>> = HashMap::new();
    for _ in 0..r.var()? {
        let enc = r.bytes()?;
        nodes.insert(st_core_value::tree::id(enc), enc.into());
    }
    let cache = std::cell::RefCell::new(Caches::default());
    let (facts, op) = {
        let none = Facts(HashMap::new(), &cache);
        let reader = Tx::new(
            &mut *stage,
            meta.clone(),
            Rc::new(Registry::default()),
            &none,
            Config { index_space },
            &cache,
        );
        let load = |enc: &[u8]| reader.load_enc(enc, Some(&nodes));
        let mut facts = HashMap::new();
        for _ in 0..r.var()? {
            let k: [u8; 32] =
                r.b.get(r.at..r.at + 32)
                    .ok_or_else(|| corrupt("a fact"))?
                    .try_into()
                    .unwrap();
            r.at += 32;
            facts.insert(k, load(r.bytes()?)?);
        }
        let op = get_op(&mut r, &load)?;
        (facts, op)
    };
    if !r.end() {
        return Err(corrupt("a store record runs on"));
    }
    let start = Start {
        meta,
        reg: Rc::new(reg),
        dirty: ids,
        config: Config { index_space },
    };
    let len = record.len() as u64;
    run_write(stage, &start, &Facts(facts, &cache), &cache, vec![], &op, pos, |_, _, _| {
        Some(len)
    })?;
    Ok(())
}
