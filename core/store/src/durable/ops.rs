//! A write as the log keeps it: the operation, its inputs resolved against the handle that made it, and what each
//! module function it called gave. The store runs it once, on the stage its commit derives on, to answer and to
//! derive; a replay runs the same code on the state before it, with a [`Run`] that answers from those results
//! alone. So nothing derived is in the log, and a replay derives exactly what the commit did.
//!
//! A write is one commit of a record for each position it takes, so the log is the store's history: what a
//! position did is read back from its record. A commit's records hold frames, each a length and its bytes: the first
//! record starts with a header and the operation, and an apply or an expiry has a frame for each step, in the record
//! of the step's position, and one after the last. A frame holds what the functions run in its stretch of the write
//! gave and the value nodes the keyspace lacks where that stretch starts, so a commit writes each frame as it goes
//! and a replay reads one at a time: a write of any size runs in bounded memory both ways.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::ops::Range as Span;
use std::sync::Arc;

use st_core_value::tree::Id;

use super::built::Need;
use super::cells::{self, Ent};
use super::codec::{Enc, R, W, corrupt, u64_of};
use super::content::Tree;
use super::disk::{Keys, Records, Staging};
use super::keys;
use super::state::{self, Ix, Meta, Registry, get_index, put_index};
use super::tx::{Decoded, Holder, Tx, storage};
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

/// Marks the position `pos`, at which history of the entity's component at `node` was taken away.
fn mark<K: Staging>(tx: &mut Tx<'_, K>, pos: u64, node: NodeId, e: EntityId) {
    tx.put(keys::mark(node, pos), &[]);
    tx.put(keys::epos(e, pos), &[]);
    tx.hold(Holder::Entity(e));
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
    /// Runs `op`; the steps of an apply or an expiry go through `steps`.
    pub fn perform(&mut self, op: &Op, steps: &mut dyn Steps<K>) -> Result<Answer>
    where
        K: Staging,
    {
        let answer = match op {
            Op::Node { parents } => Answer::Node(op_node(self, parents)?),
            Op::Reserve { ents } => {
                op_reserve(self, *ents)?;
                Answer::Unit
            }
            Op::Declare { c, decl } => Answer::Pos(op_declare(self, c, decl)?),
            Op::Apply { node, wanted, .. } => Answer::Span(op_apply(self, *node, steps, wanted)?),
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
            Op::Expire { now } => Answer::OptSpan(op_expire(self, *now, steps)?),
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
        };
        steps.end(self)?;
        Ok(answer)
    }

    /// Writes the registry entries `ids` and the counters, as the end of every commit does.
    pub fn finish(&mut self, ids: &BTreeSet<u64>)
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
    pub reg: Arc<Registry>,
    pub dirty: BTreeSet<u64>,
    pub config: Config,
}

/// What a write left besides its entries.
pub struct Ran {
    pub answer: Answer,
    pub meta: Meta,
    pub reg: Arc<Registry>,
    pub reg_dirty: BTreeSet<u64>,
    pub gone_nodes: Vec<NodeId>,
    pub emitted: Vec<(WatchId, Event)>,
}

impl Ran {
    pub fn of<S: Keys>(answer: Answer, tx: &mut Tx<'_, S>) -> Ran {
        Ran {
            answer,
            meta: tx.meta.clone(),
            reg: tx.reg.clone(),
            reg_dirty: tx.reg_dirty.clone(),
            gone_nodes: std::mem::take(&mut tx.gone_nodes),
            emitted: std::mem::take(&mut tx.emitted),
        }
    }
}

/// What one step of an apply or an expiry did, as its frame keeps it.
#[derive(Clone, Debug, PartialEq)]
pub enum Body {
    Change(NodeId, Change),
    /// The change at `due` expired; history of the entity's component at `node` was taken away.
    Expired {
        node: NodeId,
        entity: EntityId,
        comp: Name,
        due: u64,
    },
}

/// The frames of a write's steps: at a commit, each written once its step ran; at a replay, each read before its
/// step runs, so the step's functions answer from it.
pub trait Steps<S: Keys> {
    /// Starts the next step, or the stretch after the last: a commit gives the next change it was handed, a replay
    /// the body of the frame it read; `None` after the last step.
    fn before(&mut self, tx: &mut Tx<'_, S>) -> Result<Option<Body>>;
    /// Ends a step: a commit writes its frame.
    fn after(&mut self, tx: &mut Tx<'_, S>, body: &Body) -> Result<()>;
    /// Ends the write: a commit writes the frame of the stretch after the last step.
    fn end(&mut self, tx: &mut Tx<'_, S>) -> Result<()>;
}

/// At a replay, the lengths of the records read to their end that the write hasn't ended yet.
pub type ReplayLens = std::rc::Rc<std::cell::RefCell<std::collections::VecDeque<u64>>>;

/// The store's one derivation: runs the write `op` from `start` on `stage` as the records from `last + 1` on,
/// calling module functions through `run`, the steps of an apply or an expiry through `steps`. A commit runs it
/// with the modules, a replay with what the records kept of them. The write's [`Tx`] is handed back to end it:
/// [`Tx::finish`] and [`Tx::settle`] write what every commit ends with.
#[allow(clippy::too_many_arguments)]
pub fn run_op<'a, S: Staging>(
    stage: &'a mut S,
    start: &Start,
    run: &'a dyn Run,
    decoded: Decoded<'a>,
    live: Vec<(WatchId, super::watch::Watch)>,
    op: &Op,
    last: u64,
    steps: &mut dyn Steps<S>,
    replay_lens: Option<ReplayLens>,
) -> Result<(Answer, Tx<'a, S>)> {
    let mut tx = Tx::new(stage, last, start.meta.clone(), start.reg.clone(), run, start.config, decoded);
    tx.live = live;
    tx.replay_lens = replay_lens;
    let answer = tx.perform(op, steps)?;
    Ok((answer, tx))
}

fn op_node<K: Staging>(tx: &mut Tx<'_, K>, parents: &[NodeId]) -> Result<NodeId> {
    let pos = tx.take_pos()?;
    let id = NodeId(tx.meta.next_node);
    tx.meta.next_node += 1;
    let sides = tx.add_node(id, parents, pos)?;
    tx.hold(Holder::Node(id));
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
    let old = tx.decl(c)?;
    let pos = tx.take_pos()?;
    let comp = keys::compes(c);
    if crate::rules::rebuilds(old.as_ref(), decl) && tx.first_in(&comp, &super::codec::prefix_end(&comp))?.is_some() {
        tx.meta.since += 1;
        let r = state::Rebuild {
            since: tx.meta.since,
            done: None,
            from: tx.reg.rebuilds.get(c).map_or(pos, |w| w.from),
        };
        tx.put_enc(keys::rebuild(c), &r);
        tx.registry().rebuilds.insert(c.clone(), r);
    }
    let listed = |d: Option<&Decl>| {
        d.and_then(|d| d.schema.as_ref())
            .is_some_and(|s| s.indexes.iter().any(|i| matches!(i, Index::List { .. })))
    };
    let relist = tx.reg.rebuilding(c) && (listed(old.as_ref()) || listed(Some(decl)));
    tx.put_enc(keys::decl(c, pos), &state::DeclEntry(decl));
    tx.hold(Holder::Kept);
    Arc::make_mut(tx.registry().decls.entry(c.clone()).or_default()).push((pos, decl.clone()));
    let mut rewrites = Vec::new();
    if decl.retention != Retention::Full {
        let mut cells = Vec::new();
        for (k, _) in tx.all(&keys::compes(c))? {
            let e = EntityId(u64_of(&k[k.len() - 8..])?);
            for x in tx.sum(e)?.nodes(c) {
                cells.push((e, *x));
            }
        }
        let mut plans = Vec::new();
        for (e, x) in &cells {
            plans.push((*e, *x, tx.current_plan(*e, c, *x)?));
        }
        for (e, x, plan) in plans {
            if let Some(lo) = tx.apply_current(e, c, x, plan)? {
                rewrites.push((e, Some(c.clone()), lo));
            }
        }
    }
    tx.reindex(c)?;
    tx.rederive(rewrites)?;
    if relist {
        for (x, e) in tx.cells_of(c)? {
            let vals = tx.row_values(e, c, x)?;
            tx.derive_list(e, c, x, &vals)?;
        }
    }
    tx.report(&step, probes, pos)?;
    tx.collect()?;
    Ok(Position(pos))
}

fn op_apply<K: Staging>(
    tx: &mut Tx<'_, K>,
    node: NodeId,
    steps: &mut dyn Steps<K>,
    wanted: &[Need],
) -> Result<Span<Position>> {
    let start = tx.last + 1;
    while let Some(body) = steps.before(tx)? {
        let Body::Change(at, ch) = &body else {
            return Err(corrupt("an apply's step that is no change"));
        };
        if *at != node {
            return Err(corrupt("an apply's change at another node"));
        }
        let step = tx.step_of(node, ch)?;
        let probes = tx.probe(&step)?;
        let pos = tx.take_pos()?;
        let (dirty, rewrites) = tx.write(pos, node, ch)?;
        settle(tx, dirty, rewrites)?;
        tx.report(&step, probes, pos)?;
        steps.after(tx, &body)?;
    }
    tx.collect()?;
    tx.keep_space(wanted);
    tx.sweep()?;
    Ok(Position(start)..Position(tx.last + 1))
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
        if cells::live(*p, &r.toggles, tx.last) {
            keep = Some((*p, r));
            paths.push(r.path.clone());
        }
    }
    paths.dedup();
    if paths.len() > 1 {
        return Err(Error::invalid("a run squashes when its changes write one field"));
    }
    let fixed = match keep {
        Some((k, r)) => {
            let (whole, ver) = r.result_at(u64::MAX).ok_or_else(|| corrupt("a live change has no result"))?;
            Some((k, r.path.clone(), whole.clone(), ver))
        }
        None => None,
    };
    let keep = keep.map(|k| k.0);
    let step = Step::Touch {
        node: Some(node),
        entity: Some(entity),
        comp: Some(c.clone()),
    };
    let probes = tx.probe(&step)?;
    let drop: BTreeSet<u64> = run.iter().map(|r| r.0).filter(|p| Some(*p) != keep).collect();
    tx.remove_recs(&drop)?;
    if let Some((k, at, whole, ver)) = fixed {
        tx.fix(keys::cell(entity, c, node, k), k, at, whole, ver)?;
    }
    let pos = tx.take_pos()?;
    mark(tx, pos, node, entity);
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
    tx.purging = true;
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
            tx.forget_epos(entity, *p)?;
        }
    }
    if !under.is_empty() {
        for x in &under {
            if let Some((made, len)) = tx.node_record(*x)? {
                tx.release_record(made, len, 0);
            }
        }
        tx.remove_nodes(&under)?;
        tx.gone_nodes.extend(under.iter().copied());
    }
    for e in ents.keys() {
        tx.replay_entity(*e)?;
    }
    let pos = tx.take_pos()?;
    tx.hold(Holder::Kept);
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
        tx.purge_tagged(e.0);
    }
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
    }
    tx.collect()?;
    Ok(Position(pos))
}

fn op_expire<K: Staging>(tx: &mut Tx<'_, K>, now: Time, steps: &mut dyn Steps<K>) -> Result<Option<Span<Position>>> {
    let old = tx.meta.now;
    tx.meta.now = old.max(now);
    let to = keys::K::t(keys::EXPIRING).u(tx.meta.now.0 + 1).k();
    let mut due: Vec<u64> = Vec::new();
    for (k, _) in tx.scan(&[keys::EXPIRING], &to, usize::MAX, false)? {
        due.push(u64_of(&k[9..17])?);
    }
    due.sort();
    let start = tx.last + 1;
    for p in due {
        let Some(r) = tx.rec(p)? else { continue };
        let comp = r.comp.clone().ok_or_else(|| corrupt("an expiring delete"))?;
        let body = Body::Expired {
            node: r.node,
            entity: r.entity,
            comp: comp.clone(),
            due: p,
        };
        if let Some(read) = steps.before(tx)?
            && read != body
        {
            return Err(corrupt("an expiry's step is not the one due"));
        }
        let step = Step::Touch {
            node: Some(r.node),
            entity: Some(r.entity),
            comp: Some(comp.clone()),
        };
        let probes = tx.probe(&step)?;
        tx.remove_recs(&[p].into())?;
        let pos = tx.take_pos()?;
        mark(tx, pos, r.node, r.entity);
        settle(
            tx,
            vec![(r.entity, Some(comp.clone()), r.node)],
            vec![(r.entity, Some(comp), p)],
        )?;
        tx.report(&step, probes, pos)?;
        steps.after(tx, &body)?;
    }
    if steps.before(tx)?.is_some() {
        return Err(corrupt("an expiry's record runs on past its steps"));
    }
    let now = tx.meta.now;
    tx.passed(old, now)?;
    tx.collect()?;
    Ok((tx.last >= start).then(|| Position(start)..Position(tx.last + 1)))
}

fn op_build<K: Staging>(tx: &mut Tx<'_, K>, steps: usize, wanted: &[Need]) -> Result<bool> {
    let more = tx.build(steps, wanted)?;
    tx.sweep()?;
    tx.collect()?;
    Ok(more)
}

fn op_blob<K: Staging>(tx: &mut Tx<'_, K>, bytes: &[u8], until: Time) -> Result<Hash> {
    let h = tx.put_blob(crate::rules::hash(bytes), until)?;
    tx.collect()?;
    Ok(h)
}

fn op_hold<K: Staging>(tx: &mut Tx<'_, K>, id: u64, kind: &str, data: &Value, until: Time) -> Result<()> {
    if id >= tx.meta.holds {
        tx.meta.holds = id + 1;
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
fn fact_key(func: &Func, args: &[Value], decoded: Decoded) -> [u8; 32] {
    let mut h = blake3::Hasher::new();
    h.update(&(func.0.len() as u64).to_be_bytes());
    h.update(&func.0);
    for a in args {
        h.update(&Tree::of(a, decoded).id());
    }
    *h.finalize().as_bytes()
}

/// Runs functions through `inner`, keeping what each call gave as a tree, whose nodes the record holds only where
/// the keyspace before it lacks them.
pub struct Recording<'a> {
    pub inner: &'a dyn Run,
    pub decoded: Decoded<'a>,
    pub facts: std::cell::RefCell<BTreeMap<[u8; 32], Tree>>,
}

impl Run for Recording<'_> {
    fn run(&self, func: &Func, args: &[Value]) -> Outcome {
        let out = self.inner.run(func, args)?;
        let key = fact_key(func, args, self.decoded);
        self.facts.borrow_mut().insert(key, Tree::of(&out, self.decoded));
        Ok(out)
    }
}

/// Answers each call from what the frame of the record being derived kept of it.
struct Facts<'a>(std::cell::RefCell<HashMap<[u8; 32], Value>>, Decoded<'a>);

impl Run for Facts<'_> {
    fn run(&self, func: &Func, args: &[Value]) -> Outcome {
        self.0
            .borrow()
            .get(&fact_key(func, args, self.1))
            .cloned()
            .ok_or_else(|| Fail::msg(format!("a store record lacks what {func:?} gave")))
    }
}

// ---------------------------------------------------------------- records

/// The version of the records' format.
const VERSION: u8 = 7;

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

fn put_op(w: &mut W, op: &Op) {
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
}

/// An operation as its frame keeps it; for an apply, how many frames of changes follow.
fn get_op(r: &mut R) -> Result<(Op, Option<u64>)> {
    let op = match r.byte()? {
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
            return Ok((
                Op::Apply {
                    node,
                    changes: Vec::new(),
                    wanted: get_needs(r)?,
                },
                Some(n),
            ));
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
    };
    Ok((op, None))
}

/// The first byte of a record: whether it starts its commit (its header and operation follow) or holds a later step
/// of it.
pub const FIRST: u8 = 1;
pub const STEP: u8 = 0;

/// What the body of a step's frame starts with: the frame after the last step, a change, or an expiry.
const END: u8 = 0;
const CHANGE: u8 = 1;
const EXPIRED: u8 = 2;

/// A frame of a record: its length, then its bytes.
fn frame<S: Staging>(stage: &mut S, bytes: &[u8]) {
    let mut len = W::new();
    len.var(bytes.len() as u64);
    stage.record(&len.0);
    stage.record(bytes);
}

/// Reads the next frame of a record; `None` at its end.
fn read_frame(record: &mut dyn std::io::Read) -> Result<Option<Vec<u8>>> {
    let bad = |e: std::io::Error| corrupt(&format!("a store record doesn't read: {e}"));
    let (mut len, mut shift) = (0u64, 0);
    loop {
        let mut b = [0u8];
        if record.read(&mut b).map_err(bad)? == 0 {
            return if shift == 0 {
                Ok(None)
            } else {
                Err(corrupt("a frame's length is cut short"))
            };
        }
        len |= u64::from(b[0] & 0x7f) << shift;
        if b[0] & 0x80 == 0 {
            break;
        }
        shift += 7;
        if shift > 63 {
            return Err(corrupt("a frame's length"));
        }
    }
    let mut out = vec![0; usize::try_from(len).map_err(|_| corrupt("a frame's length"))?];
    record.read_exact(&mut out).map_err(bad)?;
    Ok(Some(out))
}

/// A commit's first record begins with its header: the counters and registry entries the write starts from where
/// reads changed them since the last commit, and the store's space bound.
pub fn header<S: Staging>(stage: &mut S, meta: &Meta, dirty: &[(u64, Option<Ix>)], index_space: u64) {
    stage.record(&[FIRST]);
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
    frame(stage, &w.done());
}

/// A frame of what functions gave since the last frame, what `body` adds (the operation, or a step), and the
/// nodes below their values the keyspace lacked where the stretch began: as `present` says.
fn facts_frame<S: Staging>(
    tx: &mut Tx<'_, S>,
    facts: &BTreeMap<[u8; 32], Tree>,
    present: &dyn Fn(&Tx<'_, S>, &Id) -> Result<bool>,
    body: impl FnOnce(&Tx<'_, S>, &mut W, &mut dyn FnMut(&Value) -> Result<Vec<u8>>) -> Result<()>,
) -> Result<()> {
    let mut nodes = BTreeMap::new();
    let mut roots: Vec<Vec<u8>> = Vec::new();
    let mut root_at: HashMap<Vec<u8>, u64> = HashMap::new();
    let mut named = |enc: Vec<u8>| {
        let i = *root_at.entry(enc.clone()).or_insert_with(|| {
            roots.push(enc);
            roots.len() as u64 - 1
        });
        let mut b = W::new();
        b.var(i);
        b.0
    };
    let mut w = W::new();
    w.var(facts.len() as u64);
    for (k, v) in facts {
        w.0.extend_from_slice(k);
        w.bytes(&named(tx.portable_tree(v, &mut nodes, &|id| present(tx, id))?));
    }
    body(tx, &mut w, &mut |v| {
        Ok(named(tx.portable_tree(&Tree::of(v, tx.decoded()), &mut nodes, &|id| present(tx, id))?))
    })?;
    let mut f = W::new();
    f.var(nodes.len() as u64);
    for enc in nodes.values() {
        f.bytes(enc);
    }
    f.var(roots.len() as u64);
    for enc in &roots {
        f.bytes(enc);
    }
    f.0.extend_from_slice(&w.0);
    let f = f.done();
    frame(tx.base_mut(), &f);
    Ok(())
}

/// The frame of an operation without steps, written once it ran: what each function gave and the operation, with
/// the nodes below their values the keyspace before the write lacks.
pub fn op_frame<S: Staging>(tx: &mut Tx<'_, S>, facts: &BTreeMap<[u8; 32], Tree>, op: &Op) -> Result<()> {
    facts_frame(tx, facts, &|tx, id| tx.stored_before(id), |_, w, _| {
        put_op(w, op);
        Ok(())
    })
}

/// Whether an operation runs in steps, each with a frame and a position of its own: an apply's changes, an
/// expiry's expired changes.
pub fn stepped(op: &Op) -> bool {
    matches!(op, Op::Apply { .. } | Op::Expire { .. })
}

/// The frame of a stepped operation before its steps: the operation without its changes.
pub fn stepped_frame<S: Staging>(stage: &mut S, op: &Op) -> Result<()> {
    let mut w = W::new();
    w.var(0).var(0).var(0);
    put_op(&mut w, op);
    frame(stage, &w.done());
    Ok(())
}

fn put_body(w: &mut W, body: Option<&Body>, tree: &mut dyn FnMut(&Value) -> Result<Vec<u8>>) -> Result<()> {
    match body {
        None => {
            w.byte(END);
        }
        Some(Body::Change(node, ch)) => {
            w.byte(CHANGE).var(node.0);
            put_change(w, ch, tree)?;
        }
        Some(Body::Expired {
            node,
            entity,
            comp,
            due,
        }) => {
            w.byte(EXPIRED).var(node.0).var(entity.0).name(comp).var(*due);
        }
    }
    Ok(())
}

fn get_body(r: &mut R, load: &dyn Fn(&[u8]) -> Result<Value>) -> Result<Option<Body>> {
    Ok(match r.byte()? {
        END => None,
        CHANGE => {
            let node = NodeId(r.var()?);
            Some(Body::Change(node, get_change(r, load)?))
        }
        EXPIRED => {
            let node = NodeId(r.var()?);
            let entity = EntityId(r.var()?);
            let comp = r.name()?;
            Some(Body::Expired {
                node,
                entity,
                comp,
                due: r.var()?,
            })
        }
        _ => return Err(corrupt("a step")),
    })
}

/// The steps of a write at its commit: an apply's changes as the handle gave them, an expiry's as it finds them due;
/// each one's frame, of what functions gave while it ran and the nodes the keyspace lacked as it started, written
/// once it ran, and after the last a frame of what came after it.
pub struct Listed<'c> {
    pub node: NodeId,
    pub changes: &'c [Change],
    pub at: usize,
    pub rec: &'c Recording<'c>,
}

impl<S: Staging> Steps<S> for Listed<'_> {
    fn before(&mut self, tx: &mut Tx<'_, S>) -> Result<Option<Body>> {
        tx.touched = Some(HashMap::new());
        let ch = self.changes.get(self.at).cloned();
        self.at += ch.is_some() as usize;
        Ok(ch.map(|c| Body::Change(self.node, c)))
    }

    fn after(&mut self, tx: &mut Tx<'_, S>, body: &Body) -> Result<()> {
        self.frame(tx, Some(body))
    }

    fn end(&mut self, tx: &mut Tx<'_, S>) -> Result<()> {
        self.frame(tx, None)
    }
}

impl Listed<'_> {
    /// Writes the frame of the stretch since the last, holding `body`.
    fn frame<S: Staging>(&self, tx: &mut Tx<'_, S>, body: Option<&Body>) -> Result<()> {
        let touched = tx.touched.take().unwrap_or_default();
        let facts = std::mem::take(&mut *self.rec.facts.borrow_mut());
        facts_frame(
            tx,
            &facts,
            &|tx, id| match touched.get(id) {
                Some(was) => Ok(*was),
                None => tx.stored(id),
            },
            |_, w, tree| put_body(w, body, tree),
        )
    }
}

/// No steps: what a write that isn't stepped runs with.
pub struct NoSteps;

impl<S: Keys> Steps<S> for NoSteps {
    fn before(&mut self, _: &mut Tx<'_, S>) -> Result<Option<Body>> {
        Ok(None)
    }
    fn after(&mut self, _: &mut Tx<'_, S>, _: &Body) -> Result<()> {
        Ok(())
    }
    fn end(&mut self, _: &mut Tx<'_, S>) -> Result<()> {
        Ok(())
    }
}

/// A frame's own value nodes, by id.
type Nodes = HashMap<Id, Arc<[u8]>>;

/// A frame's value roots, each once, which its facts and its step name by their index.
type Roots<'f> = Vec<&'f [u8]>;

/// The root a frame's value names: `b` holds its index.
fn root<'f>(roots: &Roots<'f>, b: &[u8]) -> Result<&'f [u8]> {
    let i = R::new(b).var()?;
    usize::try_from(i).ok().and_then(|i| roots.get(i).copied()).ok_or_else(|| corrupt("a frame's value"))
}

/// Reads a frame's nodes and roots.
fn read_trees<'f>(f: &'f [u8]) -> Result<(R<'f>, Nodes, Roots<'f>)> {
    let mut r = R::new(f);
    let mut nodes = Nodes::new();
    for _ in 0..r.var()? {
        let enc = r.bytes()?;
        nodes.insert(st_core_value::tree::id(enc), enc.into());
    }
    let mut roots = Roots::new();
    for _ in 0..r.var()? {
        roots.push(r.bytes()?);
    }
    Ok((r, nodes, roots))
}

/// Reads a frame's nodes, roots and what its functions gave, giving those to `facts`; returns the frame's reader
/// past them.
fn read_facts<'f, S: Keys>(tx: &Tx<'_, S>, f: &'f [u8], facts: &Facts) -> Result<(R<'f>, Nodes, Roots<'f>)> {
    let (mut r, nodes, roots) = read_trees(f)?;
    let mut got = HashMap::new();
    for _ in 0..r.var()? {
        let k = fact_id(&mut r)?;
        got.insert(k, tx.load_enc(root(&roots, r.bytes()?)?, Some(&nodes))?);
    }
    *facts.0.borrow_mut() = got;
    Ok((r, nodes, roots))
}

fn fact_id(r: &mut R) -> Result<[u8; 32]> {
    let k: [u8; 32] =
        r.b.get(r.at..r.at + 32)
            .ok_or_else(|| corrupt("a fact"))?
            .try_into()
            .unwrap();
    r.at += 32;
    Ok(k)
}

/// Passes over a frame's facts, to what it adds, with its nodes and roots.
fn past_facts(f: &[u8]) -> Result<(R<'_>, Nodes, Roots<'_>)> {
    let (mut r, nodes, roots) = read_trees(f)?;
    for _ in 0..r.var()? {
        fact_id(&mut r)?;
        r.bytes()?;
    }
    Ok((r, nodes, roots))
}

/// A commit's records, read as one stream of frames: each record's first byte checked and its length counted.
struct CommitReader<'r> {
    records: &'r mut dyn Records,
    first: u64,
    /// How many records it began, and how much of the last it read.
    count: u64,
    len: u64,
    /// The lengths of the records it read to their end that the write hasn't ended yet.
    ended: std::rc::Rc<std::cell::RefCell<std::collections::VecDeque<u64>>>,
    done: bool,
}

impl<'r> CommitReader<'r> {
    fn open(records: &'r mut dyn Records) -> Result<CommitReader<'r>> {
        let first = records
            .next_record()
            .map_err(storage)?
            .ok_or_else(|| corrupt("a commit of no records"))?;
        let mut rd = CommitReader {
            records,
            first,
            count: 1,
            len: 0,
            ended: Default::default(),
            done: false,
        };
        if rd.byte()? != Some(FIRST) {
            return Err(corrupt("a commit that doesn't start with its header"));
        }
        Ok(rd)
    }

    fn byte(&mut self) -> Result<Option<u8>> {
        let mut b = [0u8];
        let n = self
            .records
            .read(&mut b)
            .map_err(|e| corrupt(&format!("a store record doesn't read: {e}")))?;
        self.len += n as u64;
        Ok((n == 1).then_some(b[0]))
    }

    /// The next frame of the commit, from the next record once one ends; `None` after the last.
    fn frame(&mut self) -> Result<Option<Vec<u8>>> {
        if self.done {
            return Ok(None);
        }
        loop {
            if let Some(f) = read_frame(&mut Counting(self))? {
                return Ok(Some(f));
            }
            match self.records.next_record().map_err(storage)? {
                None => {
                    self.done = true;
                    return Ok(None);
                }
                Some(p) if p == self.first + self.count => {
                    self.ended.borrow_mut().push_back(std::mem::take(&mut self.len));
                    self.count += 1;
                    if self.byte()? != Some(STEP) {
                        return Err(corrupt("a commit's later record that doesn't hold a step"));
                    }
                }
                Some(_) => return Err(corrupt("a commit's records out of order")),
            }
        }
    }
}

/// The current record of a [`CommitReader`], counting what it reads.
struct Counting<'a, 'r>(&'a mut CommitReader<'r>);

impl std::io::Read for Counting<'_, '_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.0.records.read(buf)?;
        self.0.len += n as u64;
        Ok(n)
    }
}

/// A write's steps at a replay: its records' frames, each read and its functions' results given to the run before
/// its step runs.
struct Framed<'a, 'r, 'f> {
    reader: &'a mut CommitReader<'r>,
    facts: &'f Facts<'f>,
}

impl<S: Keys> Steps<S> for Framed<'_, '_, '_> {
    fn before(&mut self, tx: &mut Tx<'_, S>) -> Result<Option<Body>> {
        let f = self
            .reader
            .frame()?
            .ok_or_else(|| corrupt("a stepped record ends before its last frame"))?;
        let (mut r, nodes, roots) = read_facts(tx, &f, self.facts)?;
        let body = get_body(&mut r, &|b| tx.load_enc(root(&roots, b)?, Some(&nodes)))?;
        if !r.end() {
            return Err(corrupt("a step's frame runs on"));
        }
        Ok(body)
    }

    fn after(&mut self, _: &mut Tx<'_, S>, _: &Body) -> Result<()> {
        Ok(())
    }

    fn end(&mut self, _: &mut Tx<'_, S>) -> Result<()> {
        Ok(())
    }
}

/// Derives commits as a replay reads them, one after another, carrying the registry of indexes from each to the
/// next with the changes each commit's header names, so no commit reads the registry from the keyspace but the
/// first.
#[derive(Default)]
pub struct Replay {
    /// The registry after the last commit derived, and the position the next one starts at.
    carried: Option<(u64, Arc<Registry>)>,
}

impl Replay {
    /// Derives the commit whose records `records` reads, over the keyspace before it, writing what it makes into
    /// `stage`: [`run_op`], its module functions answered from what the records kept.
    pub fn derive<S: Staging>(&mut self, records: &mut dyn Records, stage: &mut S) -> std::result::Result<(), String> {
        self.derive_in(records, stage).map_err(|e| {
            self.carried = None;
            format!("a store commit doesn't derive: {e:?}")
        })
    }

    fn derive_in<S: Staging>(&mut self, records: &mut dyn Records, stage: &mut S) -> Result<()> {
        let ids = super::tx::Ids::default();
        let decoded = Decoded { ids: &ids, ns: None };
        let mut rd = CommitReader::open(records)?;
        let head = rd.frame()?.ok_or_else(|| corrupt("an empty store commit"))?;
        let mut r = R::new(&head);
        if r.byte()? != VERSION {
            return Err(corrupt("a store record of another version"));
        }
        let meta = Meta::decode(r.bytes()?)?;
        let index_space = r.var()?;
        let mut reg = match self.carried.take() {
            Some((next, reg)) if next == rd.first => reg,
            _ => Arc::new(Registry::read(stage)?),
        };
        let mut ids = BTreeSet::new();
        for _ in 0..r.var()? {
            let id = r.var()?;
            ids.insert(id);
            match r.byte()? {
                0 => {
                    Arc::make_mut(&mut reg).ix.remove(&id);
                }
                _ => {
                    Arc::make_mut(&mut reg).ix.insert(id, Ix::decode(r.bytes()?)?);
                }
            }
        }
        if !r.end() {
            return Err(corrupt("a store record's header runs on"));
        }
        let facts = Facts(std::cell::RefCell::new(HashMap::new()), decoded);
        let opf = rd.frame()?.ok_or_else(|| corrupt("a store record without its operation"))?;
        let op = {
            let none = Facts(std::cell::RefCell::new(HashMap::new()), decoded);
            let reader = Tx::new(
                &mut *stage,
                rd.first - 1,
                meta.clone(),
                Arc::new(Registry::default()),
                &none,
                Config { index_space },
                decoded,
            );
            let (mut r, ..) = read_facts(&reader, &opf, &facts)?;
            let op = get_op(&mut r)?.0;
            if !r.end() {
                return Err(corrupt("a store record's operation runs on"));
            }
            op
        };
        let start = Start {
            meta,
            reg,
            dirty: ids,
            config: Config { index_space },
        };
        let first = rd.first;
        let ended = rd.ended.clone();
        let mut tx = if stepped(&op) {
            let mut steps = Framed {
                reader: &mut rd,
                facts: &facts,
            };
            run_op(stage, &start, &facts, decoded, vec![], &op, first - 1, &mut steps, Some(ended.clone()))?.1
        } else {
            run_op(stage, &start, &facts, decoded, vec![], &op, first - 1, &mut NoSteps, Some(ended.clone()))?.1
        };
        if rd.frame()?.is_some() {
            return Err(corrupt("a store commit runs on"));
        }
        tx.finish(&start.dirty);
        let reg = tx.reg.clone();
        let next = first + rd.count;
        if tx.record_pos() + 1 != next || !ended.borrow().is_empty() {
            return Err(corrupt("a commit's records are not the positions it took"));
        }
        tx.settle(Some(rd.len))?;
        drop(start);
        self.carried = Some((next, reg));
        Ok(())
    }
}

/// What a record holds at its position, as history reads it back; a change's argument is not loaded.
#[derive(Debug)]
pub enum At {
    Change(NodeId, Change),
    Expired { node: NodeId, entity: EntityId, comp: Name },
    /// An operation that isn't stepped, with the counters it started from.
    Op(Op, Meta),
    /// Nothing: a stepped operation's record that took no step.
    Nothing,
}

/// What the record `rec` holds at its own position.
pub fn read_at(rec: &[u8]) -> Result<At> {
    let (&kind, rest) = rec.split_first().ok_or_else(|| corrupt("an empty record"))?;
    let mut rd = rest;
    if kind == FIRST {
        let head = read_frame(&mut rd)?.ok_or_else(|| corrupt("a record without its header"))?;
        let mut r = R::new(&head);
        if r.byte()? != VERSION {
            return Err(corrupt("a store record of another version"));
        }
        let meta = Meta::decode(r.bytes()?)?;
        let opf = read_frame(&mut rd)?.ok_or_else(|| corrupt("a record without its operation"))?;
        let op = get_op(&mut past_facts(&opf)?.0)?.0;
        if !stepped(&op) {
            return Ok(At::Op(op, meta));
        }
    } else if kind != STEP {
        return Err(corrupt("a record of no kind"));
    }
    let Some(f) = read_frame(&mut rd)? else {
        return Ok(At::Nothing);
    };
    let mut r = past_facts(&f)?.0;
    Ok(match get_body(&mut r, &|_| Ok(Value::Nil))? {
        None => At::Nothing,
        Some(Body::Change(node, ch)) => At::Change(node, ch),
        Some(Body::Expired { node, entity, comp, .. }) => At::Expired { node, entity, comp },
    })
}

/// The function, field and argument of the write the record `rec` holds at its own position, the argument read
/// from the record and the nodes below it the record lacks from the keyspace; `None` when it holds no write.
pub fn write_of<K: Keys>(tx: &Tx<'_, K>, rec: &[u8]) -> Result<Option<(Func, Path, Value)>> {
    let (&kind, rest) = rec.split_first().ok_or_else(|| corrupt("an empty record"))?;
    let mut rd = rest;
    if kind == FIRST {
        read_frame(&mut rd)?.ok_or_else(|| corrupt("a record without its header"))?;
        let opf = read_frame(&mut rd)?.ok_or_else(|| corrupt("a record without its operation"))?;
        if !stepped(&get_op(&mut past_facts(&opf)?.0)?.0) {
            return Ok(None);
        }
    } else if kind != STEP {
        return Err(corrupt("a record of no kind"));
    }
    let Some(f) = read_frame(&mut rd)? else {
        return Ok(None);
    };
    let (mut r, nodes, roots) = past_facts(&f)?;
    Ok(match get_body(&mut r, &|b| tx.load_enc(root(&roots, b)?, Some(&nodes)))? {
        Some(Body::Change(_, Change::Write { func, field, arg, .. })) => Some((func, field, arg)),
        _ => None,
    })
}
