//! Watches. A live watch compares what its ranges read before and after each step that takes a position, so it
//! sees what a rewrite of history takes away. A watch from a past position first catches up from the log, each
//! entry compared as of the positions before and after it.

use std::collections::{BTreeMap, BTreeSet};

use super::core::{Ent, Model, View, Watch};
use crate::interface::*;
use crate::rules;

/// What one range reads now; `Gone` where its node is, `Failed` where the read fails.
#[derive(Clone, PartialEq)]
pub enum State {
    Gone,
    Failed(Error),
    Got(Got),
    Comps(Vec<(Name, Got)>),
    Kids(Vec<NodeId>),
    Rows(BTreeMap<EntityId, Vec<(Name, Got)>>),
    List(Vec<EntityId>),
}

/// Every watch's ranges as they read before a step.
pub type Snap = Vec<(WatchId, Vec<State>)>;

/// What a log entry may have changed: where, for which entity and component (`None`: every one), and whether to
/// report it even when the reads around it are equal (a squash or an expiry takes away values a watcher may have
/// read).
struct Touch {
    node: Option<NodeId>,
    entity: Option<EntityId>,
    comp: Option<Name>,
    always: bool,
}

impl Model {
    fn touch(&self, ent: &Ent) -> Option<Touch> {
        Some(match ent {
            Ent::Rec(r) => Touch {
                node: Some(r.node),
                entity: Some(r.entity),
                comp: r.comp.clone(),
                always: false,
            },
            Ent::Revert { target, .. } => {
                let b = self.rec(self.bottom(*target)?)?;
                Touch {
                    node: Some(b.node),
                    entity: Some(b.entity),
                    comp: b.comp.clone(),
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
            Ent::Node { .. } | Ent::Reset => return None,
        })
    }

    fn reaches(&self, t: &Touch, n: NodeId) -> bool {
        t.node.is_none_or(|x| self.graph.is_ancestor(x, n))
    }

    pub fn scoped_read(&self, s: &Scope, n: NodeId, e: EntityId, c: &str, v: View) -> Result<Got> {
        if !rules::covers(&s.components, c) || !self.entity_in(s, n, e, v)? {
            return Ok(Got::Absent);
        }
        self.read(n, e, c, v)
    }

    fn scoped_components(&self, s: &Scope, n: NodeId, e: EntityId, v: View) -> Result<Vec<(Name, Got)>> {
        if !self.entity_in(s, n, e, v)? {
            return Ok(vec![]);
        }
        self.components(n, e, s, v)
    }

    fn state(&self, s: &Scope, r: &Range) -> State {
        self.try_state(s, r).unwrap_or_else(State::Failed)
    }

    fn try_state(&self, s: &Scope, r: &Range) -> Result<State> {
        let v = self.now_view();
        let node = match r {
            Range::Component { node, .. }
            | Range::Entity { node, .. }
            | Range::Children { node }
            | Range::Query { node, .. }
            | Range::List { node, .. } => *node,
        };
        if !self.graph.exists(node) {
            return Ok(State::Gone);
        }
        Ok(match r {
            Range::Component {
                node,
                entity,
                component,
            } => State::Got(self.scoped_read(s, *node, *entity, component, v)?),
            Range::Entity { node, entity } => State::Comps(self.scoped_components(s, *node, *entity, v)?),
            Range::Children { node } => State::Kids(self.graph.children(*node).to_vec()),
            Range::Query { node, cond } => {
                let mut rows = BTreeMap::new();
                for e in &self.ents {
                    if self.member(cond, *node, *e, s, v)? {
                        rows.insert(*e, self.scoped_components(s, *node, *e, v)?);
                    }
                }
                State::Rows(rows)
            }
            Range::List { node, component, list } => State::List(super::list_all(self, s, *node, component, list)?),
        })
    }

    pub fn snap(&self) -> Snap {
        self.watches
            .iter()
            .map(|(id, w)| (*id, w.ranges.iter().map(|r| self.state(&w.scope, r)).collect()))
            .collect()
    }

    /// Adds to each watch what the step at `pos` changed of what `before` read.
    pub fn emit(&mut self, before: Snap, pos: u64) {
        let position = Position(pos);
        for (id, states) in before {
            let w = self.watches[&id].clone();
            let mut out = Vec::new();
            for (i, (r, was)) in w.ranges.iter().zip(states).enumerate() {
                let is = self.state(&w.scope, r);
                if is == was {
                    continue;
                }
                let ev = |entity, kind| Event {
                    position,
                    range: i,
                    entity,
                    kind,
                };
                match (&was, &is) {
                    (State::Rows(a), State::Rows(b)) => {
                        let es: BTreeSet<&EntityId> = a.keys().chain(b.keys()).collect();
                        for e in es {
                            let kind = match (a.get(e), b.get(e)) {
                                (None, Some(_)) => EventKind::Entered,
                                (Some(_), None) => EventKind::Left,
                                (Some(x), Some(y)) if x != y => EventKind::Changed,
                                _ => continue,
                            };
                            out.push(ev(Some(*e), kind));
                        }
                    }
                    _ => {
                        let entity = match r {
                            Range::Component { entity, .. } | Range::Entity { entity, .. } => Some(*entity),
                            _ => None,
                        };
                        out.push(ev(entity, EventKind::Changed));
                    }
                }
            }
            let w = self.watches.get_mut(&id).unwrap();
            w.pending.extend(out);
            w.upto = pos;
        }
    }

    /// Every watch is told history was purged at `pos`.
    pub fn reset(&mut self, pos: u64) {
        for w in self.watches.values_mut() {
            for i in 0..w.ranges.len() {
                w.pending.push(Event {
                    position: Position(pos),
                    range: i,
                    entity: None,
                    kind: EventKind::Reset,
                });
            }
            w.upto = pos;
        }
    }

    /// What changed in the watch's ranges after `w.upto`, from the log.
    pub fn catch_up(&self, w: &Watch) -> Result<Vec<Event>> {
        let mut out = Vec::new();
        for (&p, ent) in self.log.range(w.upto + 1..).take_while(|(p, _)| **p <= self.last) {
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
                continue;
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
                continue;
            }
            let Some(t) = self.touch(ent) else { continue };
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
                        if self.reaches(&t, *node) && t.entity.is_none_or(|e| e == *entity) && comp_ok(component) {
                            let a = self.scoped_read(&w.scope, *node, *entity, component, before)?;
                            let b = self.scoped_read(&w.scope, *node, *entity, component, after)?;
                            if a != b || (t.always && rules::covers(&w.scope.components, component)) {
                                out.push(ev(Some(*entity), EventKind::Changed));
                            }
                        }
                    }
                    Range::Entity { node, entity } => {
                        if self.reaches(&t, *node) && t.entity.is_none_or(|e| e == *entity) {
                            let a = self.scoped_components(&w.scope, *node, *entity, before)?;
                            let b = self.scoped_components(&w.scope, *node, *entity, after)?;
                            if a != b || t.always {
                                out.push(ev(Some(*entity), EventKind::Changed));
                            }
                        }
                    }
                    Range::Query { node, cond } => {
                        if !self.reaches(&t, *node) {
                            continue;
                        }
                        let es: Vec<EntityId> = match t.entity {
                            Some(e) => vec![e],
                            None => self.ents.iter().copied().collect(),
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
                        if self.reaches(&t, *node) && comp_ok(component) {
                            out.push(ev(t.entity, EventKind::Changed));
                        }
                    }
                    Range::Children { .. } => {}
                }
            }
        }
        Ok(out)
    }
}
