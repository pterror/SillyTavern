//! Watches. A live watch has, for each step, the ranges the step reaches read before it and after it, so it sees
//! what a rewrite of history takes away. A watch from a past position first catches up from the log, each entry
//! compared, for the ranges it reaches, as of the positions before and after it.

use super::cells::{Ent, View};
use super::codec::u64_of;
use super::disk::Keys;
use super::keys;
use super::tx::Tx;
use crate::interface::*;
use crate::rules;

#[derive(Clone)]
pub struct Watch {
    pub ranges: Vec<Range>,
    pub scope: Scope,
    /// The last position its events are taken through.
    pub upto: u64,
    pub pending: Vec<Event>,
}

/// What a log entry may have changed: where, for which entity and component (`None`: every one), and whether to
/// report it even when the reads around it are equal (a squash or an expiry takes away values a watcher may have
/// read).
struct Touch {
    node: Option<NodeId>,
    entity: Option<EntityId>,
    comp: Option<Name>,
    always: bool,
}

impl<K: Keys> Tx<'_, K> {
    fn touch(&self, ent: &Ent) -> Result<Option<Touch>> {
        Ok(Some(match ent {
            Ent::Rec { entity, comp, node } => Touch {
                node: Some(*node),
                entity: Some(*entity),
                comp: comp.clone(),
                always: false,
            },
            Ent::Revert { target, .. } => {
                let Some(b) = self.bottom(*target)? else {
                    return Ok(None);
                };
                let Some(r) = self.rec(b)? else { return Ok(None) };
                Touch {
                    node: Some(r.node),
                    entity: Some(r.entity),
                    comp: r.comp.clone(),
                    always: false,
                }
            }
            Ent::Squash { node, entity, comp } | Ent::Expired { node, entity, comp } => Touch {
                node: Some(*node),
                entity: Some(*entity),
                comp: Some(comp.clone()),
                always: true,
            },
            Ent::Declare(c) => Touch {
                node: None,
                entity: None,
                comp: Some(c.clone()),
                always: false,
            },
            Ent::Node { .. } | Ent::Reset => return Ok(None),
        }))
    }

    fn reaches(&self, t: &Touch, n: NodeId) -> Result<bool> {
        match t.node {
            None => Ok(true),
            Some(x) => self.is_ancestor(x, n),
        }
    }

    /// What changed in the watch's ranges after `w.upto`, from the log.
    pub fn catch_up(&self, w: &Watch) -> Result<Vec<Event>> {
        let mut out = Vec::new();
        let mut failed = None;
        let last = self.last;
        self.visit_records(w.upto, |p, rec| {
            if p > last {
                return false;
            }
            let step = super::ops::read_at(rec)
                .and_then(|at| self.ent_of(p, &at))
                .and_then(|ent| match ent {
                    Some(ent) => self.catch_up_entry(w, p, &ent, &mut out),
                    None => Ok(()),
                });
            match step {
                Ok(()) => true,
                Err(e) => {
                    failed = Some(e);
                    false
                }
            }
        })?;
        failed.map_or(Ok(out), Err)
    }

    fn catch_up_entry(&self, w: &Watch, p: u64, ent: &Ent, out: &mut Vec<Event>) -> Result<()> {
        let before = View { upto: p, at: p - 1 };
        let after = View::asof(p);
        let pos = Position(p);
        if let Ent::Reset = ent {
            for i in 0..w.ranges.len() {
                out.push(Event {
                    position: pos,
                    range: i,
                    entity: None,
                    kind: EventKind::Reset,
                });
            }
            return Ok(());
        }
        if let Ent::Node { parents, .. } = ent {
            for (i, r) in w.ranges.iter().enumerate() {
                if matches!(r, Range::Children { node } if parents.contains(node)) {
                    out.push(Event {
                        position: pos,
                        range: i,
                        entity: None,
                        kind: EventKind::Changed,
                    });
                }
            }
            return Ok(());
        }
        let Some(t) = self.touch(ent)? else { return Ok(()) };
        let comp_ok = |c: &str| t.comp.as_deref().is_none_or(|tc| tc == c);
        for (i, r) in w.ranges.iter().enumerate() {
            let ev = |entity, kind| Event {
                position: pos,
                range: i,
                entity,
                kind,
            };
            match r {
                Range::Component {
                    node,
                    entity,
                    component,
                } => {
                    if t.entity.is_none_or(|e| e == *entity) && comp_ok(component) && self.reaches(&t, *node)? {
                        let a = self.scoped_read(&w.scope, *node, *entity, component, before)?;
                        let b = self.scoped_read(&w.scope, *node, *entity, component, after)?;
                        if a != b || (t.always && rules::covers(&w.scope.components, component)) {
                            out.push(ev(Some(*entity), EventKind::Changed));
                        }
                    }
                }
                Range::Entity { node, entity } => {
                    if t.entity.is_none_or(|e| e == *entity) && self.reaches(&t, *node)? {
                        let a = self.scoped_components(&w.scope, *node, *entity, before)?;
                        let b = self.scoped_components(&w.scope, *node, *entity, after)?;
                        if a != b || t.always {
                            out.push(ev(Some(*entity), EventKind::Changed));
                        }
                    }
                }
                Range::Query { node, cond } => {
                    if !self.reaches(&t, *node)? {
                        continue;
                    }
                    let es: Vec<EntityId> = match (t.entity, &t.comp) {
                        (Some(e), _) => vec![e],
                        (None, Some(c)) => self
                            .all(&keys::compes(c))?
                            .into_iter()
                            .map(|(k, _)| u64_of(&k[k.len() - 8..]).map(EntityId))
                            .collect::<Result<_>>()?,
                        (None, None) => vec![],
                    };
                    for e in es {
                        let was = self.member(cond, *node, e, &w.scope, before)?;
                        let is = self.member(cond, *node, e, &w.scope, after)?;
                        let kind = match (was, is) {
                            (false, true) => EventKind::Entered,
                            (true, false) => EventKind::Left,
                            (true, true) => {
                                let a = self.scoped_components(&w.scope, *node, e, before)?;
                                let b = self.scoped_components(&w.scope, *node, e, after)?;
                                if a == b && !t.always {
                                    continue;
                                }
                                EventKind::Changed
                            }
                            (false, false) => continue,
                        };
                        out.push(ev(Some(e), kind));
                    }
                }
                Range::List { node, component, .. } => {
                    if comp_ok(component) && self.reaches(&t, *node)? {
                        out.push(ev(t.entity, EventKind::Changed));
                    }
                }
                Range::Children { .. } => {}
            }
        }
        Ok(())
    }
}

/// What a step may change, known before it runs.
pub enum Step {
    Touch {
        node: Option<NodeId>,
        entity: Option<EntityId>,
        comp: Option<Name>,
    },
    Node(Vec<NodeId>),
    Reset,
}

/// What a range reads: for a query, whether the entity is a row and its components; for an entity, its
/// components; for a component, its value.
type Read = (bool, Vec<(Name, Got)>, Got);

/// A range's read before a step, for one entity of a query.
pub struct Probe {
    watch: usize,
    range: usize,
    entity: Option<EntityId>,
    before: Result<Read>,
}

impl<K: Keys> Tx<'_, K> {
    /// The touch of a change about to be applied.
    pub fn step_of(&self, node: NodeId, ch: &Change) -> Result<Step> {
        Ok(match ch {
            Change::Write { entity, component, .. } => Step::Touch {
                node: Some(node),
                entity: Some(*entity),
                comp: Some(component.clone()),
            },
            Change::Delete { entity } => Step::Touch {
                node: Some(node),
                entity: Some(*entity),
                comp: None,
            },
            Change::Revert { position } => match self.bottom(position.0)? {
                Some(b) => match self.rec(b)? {
                    Some(r) => Step::Touch {
                        node: Some(r.node),
                        entity: Some(r.entity),
                        comp: r.comp,
                    },
                    None => Step::Node(vec![]),
                },
                None => Step::Node(vec![]),
            },
        })
    }

    fn read_state(&self, w: &Watch, r: &Range, entity: Option<EntityId>) -> Result<Read> {
        let v = self.now_view();
        Ok(match r {
            Range::Component {
                node,
                entity,
                component,
            } => {
                if !self.exists(*node)? {
                    return Ok((false, vec![], Got::Absent));
                }
                (false, vec![], self.scoped_read(&w.scope, *node, *entity, component, v)?)
            }
            Range::Entity { node, entity } => {
                if !self.exists(*node)? {
                    return Ok((false, vec![], Got::Absent));
                }
                (false, self.scoped_components(&w.scope, *node, *entity, v)?, Got::Absent)
            }
            Range::Query { node, cond } => {
                let e = entity.unwrap();
                if !self.exists(*node)? {
                    return Ok((false, vec![], Got::Absent));
                }
                let m = self.member(cond, *node, e, &w.scope, v)?;
                let cs = if m {
                    self.scoped_components(&w.scope, *node, e, v)?
                } else {
                    vec![]
                };
                (m, cs, Got::Absent)
            }
            Range::List { .. } | Range::Children { .. } => (false, vec![], Got::Absent),
        })
    }

    /// Reads, before a step, every live watch range the step reaches.
    pub fn probe(&self, step: &Step) -> Result<Vec<Probe>> {
        let Step::Touch { node, entity, comp, .. } = step else {
            return Ok(vec![]);
        };
        let t = Touch {
            node: *node,
            entity: *entity,
            comp: comp.clone(),
            always: false,
        };
        let comp_ok = |c: &str| t.comp.as_deref().is_none_or(|tc| tc == c);
        let mut out = Vec::new();
        for (wi, (_, w)) in self.live.iter().enumerate() {
            for (ri, r) in w.ranges.iter().enumerate() {
                let reached = match r {
                    Range::Component {
                        node,
                        entity,
                        component,
                    } => t.entity.is_none_or(|e| e == *entity) && comp_ok(component) && self.reaches(&t, *node)?,
                    Range::Entity { node, entity } => {
                        t.entity.is_none_or(|e| e == *entity) && self.reaches(&t, *node)?
                    }
                    Range::Query { node, .. } | Range::List { node, .. } => self.reaches(&t, *node)?,
                    Range::Children { .. } => false,
                };
                if !reached {
                    continue;
                }
                match r {
                    Range::Query { .. } => {
                        let es: Vec<EntityId> = match (t.entity, &t.comp) {
                            (Some(e), _) => vec![e],
                            (None, Some(c)) => self
                                .all(&keys::compes(c))?
                                .into_iter()
                                .map(|(k, _)| u64_of(&k[k.len() - 8..]).map(EntityId))
                                .collect::<Result<_>>()?,
                            (None, None) => vec![],
                        };
                        for e in es {
                            out.push(Probe {
                                watch: wi,
                                range: ri,
                                entity: Some(e),
                                before: self.read_state(w, r, Some(e)),
                            });
                        }
                    }
                    Range::List { component, .. } => {
                        if comp_ok(component) {
                            out.push(Probe {
                                watch: wi,
                                range: ri,
                                entity: t.entity,
                                before: Ok((false, vec![], Got::Absent)),
                            });
                        }
                    }
                    _ => out.push(Probe {
                        watch: wi,
                        range: ri,
                        entity: t.entity,
                        before: self.read_state(w, r, None),
                    }),
                }
            }
        }
        Ok(out)
    }

    /// The events of the step just taken at `pos`, from what its probes read before it.
    pub fn report(&mut self, step: &Step, probes: Vec<Probe>, pos: u64) -> Result<()> {
        let position = Position(pos);
        let mut out: Vec<(WatchId, Event)> = Vec::new();
        match step {
            Step::Reset => {
                for (id, w) in &self.live {
                    for i in 0..w.ranges.len() {
                        out.push((
                            *id,
                            Event {
                                position,
                                range: i,
                                entity: None,
                                kind: EventKind::Reset,
                            },
                        ));
                    }
                }
            }
            Step::Node(parents) => {
                for (id, w) in &self.live {
                    for (i, r) in w.ranges.iter().enumerate() {
                        if matches!(r, Range::Children { node } if parents.contains(node)) {
                            out.push((
                                *id,
                                Event {
                                    position,
                                    range: i,
                                    entity: None,
                                    kind: EventKind::Changed,
                                },
                            ));
                        }
                    }
                }
            }
            Step::Touch { .. } => {
                for p in probes {
                    let (id, w) = &self.live[p.watch];
                    let r = &w.ranges[p.range];
                    let ev = |entity, kind| {
                        (
                            *id,
                            Event {
                                position,
                                range: p.range,
                                entity,
                                kind,
                            },
                        )
                    };
                    match r {
                        Range::List { .. } => out.push(ev(p.entity, EventKind::Changed)),
                        Range::Query { .. } => {
                            let after = self.read_state(w, r, p.entity);
                            let kind = match (&p.before, &after) {
                                (Ok((false, _, _)), Ok((true, _, _))) => EventKind::Entered,
                                (Ok((true, _, _)), Ok((false, _, _))) => EventKind::Left,
                                (Ok((true, a, _)), Ok((true, b, _))) if a == b => continue,
                                (Ok((true, _, _)), Ok((true, _, _))) => EventKind::Changed,
                                (Ok((false, _, _)), Ok((false, _, _))) => continue,
                                (a, b) if a == b => continue,
                                _ => EventKind::Changed,
                            };
                            out.push(ev(p.entity, kind));
                        }
                        _ => {
                            let after = self.read_state(w, r, None);
                            if after != p.before {
                                out.push(ev(p.entity, EventKind::Changed));
                            }
                        }
                    }
                }
            }
        }
        self.emitted.extend(out);
        Ok(())
    }
}
