//! Seeded random operations on a store, each checked against the reference: writes of every kind and their
//! refusals, merges, reverts, squashes, purges, declarations, expiry, every read, and watches live and from the
//! past.

use std::collections::BTreeSet;
use std::rc::Rc;

use super::oracle::{O, Oracle};
use super::toys::{Toys, f};
use crate::interface::*;

pub struct Rng(pub u64);

impl Rng {
    pub fn u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    pub fn below(&mut self, n: u64) -> u64 {
        if n == 0 { 0 } else { self.u64() % n }
    }

    pub fn pick<'a, T>(&mut self, xs: &'a [T]) -> &'a T {
        &xs[self.below(xs.len() as u64) as usize]
    }

    pub fn chance(&mut self, pct: u64) -> bool {
        self.below(100) < pct
    }
}

const WORDS: [&str; 5] = ["red", "Blue", "green", "blue sky", "deep red sea"];

fn kind(r: &std::result::Result<impl Sized, Error>) -> String {
    match r {
        Ok(_) => "ok".into(),
        Err(Error::NotFound) => "not found".into(),
        Err(Error::Denied) => "denied".into(),
        Err(Error::Failed(_)) => "failed".into(),
        Err(Error::Conflict) => "conflict".into(),
        Err(Error::Invalid(_)) => "invalid".into(),
        Err(Error::NotCurrent) => "not current".into(),
        Err(Error::Storage(_)) => "storage".into(),
    }
}

fn schema_a(version: u32) -> Decl {
    let k = |p: &str| Key::Path(path(&[p]));
    Decl {
        retention: Retention::Full,
        schema: Some(Schema {
            version,
            reads: (version >= 2).then(|| f("reads")),
            indexes: vec![
                Index::Ordered(k("x")),
                Index::Text(k("t")),
                Index::Relation(k("r")),
                Index::Composite(vec![k("y"), k("x")]),
                Index::Ordered(Key::Computed(f("twice"))),
            ],
        }),
    }
}

fn list_decl() -> Decl {
    Decl {
        retention: Retention::Full,
        schema: Some(Schema {
            version: 1,
            reads: None,
            indexes: vec![Index::List {
                list: path(&["in"]),
                after: path(&["after"]),
            }],
        }),
    }
}

/// A watch the driver keeps, and what its ranges read when it last looked.
struct Watching {
    id: WatchId,
    ranges: Vec<Range>,
    seen: Vec<String>,
    /// For a query range, its rows as the events have told them.
    rows: Vec<Option<BTreeSet<EntityId>>>,
    /// The last position its events were taken through.
    upto: u64,
}

struct Run<'a, S: Store> {
    s: S,
    o: Oracle,
    rng: Rng,
    toys: Rc<Toys>,
    nodes: Vec<NodeId>,
    ents: Vec<EntityId>,
    watches: Vec<Watching>,
    at: &'a str,
    /// Whether a declaration since the last build may have started one.
    declared: bool,
}

impl<S: Store> Run<'_, S> {
    fn ctx(&self, what: &str) -> String {
        format!("{} at position {}: {what}", self.at, self.o.last())
    }

    fn node(&mut self) -> NodeId {
        *self.rng.pick(&self.nodes)
    }

    fn entity(&mut self) -> EntityId {
        *self.rng.pick(&self.ents)
    }

    fn value_for(&mut self, c: &str) -> (Path, Func, Value) {
        let n = Value::Num(self.rng.below(7) as f64);
        match c {
            "a" => match self.rng.below(6) {
                0 => (path(&["x"]), f("set"), n),
                1 => (path(&["x"]), f("add"), n),
                2 => (path(&["t"]), f("set"), Value::str(self.rng.pick(&WORDS))),
                3 => {
                    let ids: Vec<Value> = (0..self.rng.below(3)).map(|_| self.entity().value()).collect();
                    (path(&["r"]), f("set"), Value::list(ids))
                }
                4 => (path(&["y"]), f("set"), Value::Num(self.rng.below(3) as f64)),
                _ => (
                    path(&[]),
                    f("set"),
                    Value::map([
                        ("x", n),
                        ("y", Value::Num(self.rng.below(3) as f64)),
                        ("t", Value::str(self.rng.pick(&WORDS))),
                    ]),
                ),
            },
            "l" => {
                let mut m = vec![("in", Value::Num(self.rng.below(2) as f64))];
                if self.rng.chance(75) {
                    m.push(("after", self.entity().value()));
                }
                (path(&[]), f("set"), Value::map(m))
            }
            _ => match self.rng.below(5) {
                0 | 1 => (path(&[]), f("add"), n),
                2 => (path(&[]), f("append"), n),
                3 => (path(&[]), f("pick"), Value::Num(self.rng.below(2) as f64)),
                _ => (path(&[]), f("set"), n),
            },
        }
    }

    fn change(&mut self) -> Change {
        if self.rng.chance(8) {
            return Change::Delete { entity: self.entity() };
        }
        if self.rng.chance(10)
            && let Some(p) = self.revertible()
        {
            return Change::Revert { position: Position(p) };
        }
        let c = *self.rng.pick(&["a", "a", "b", "b", "c", "l", "e"]);
        let (field, mut func, arg) = self.value_for(c);
        if self.rng.chance(2) {
            func = f("fail");
        }
        let expires = (c == "e").then(|| Time(self.o.now.0 + 1 + self.rng.below(20)));
        Change::Write {
            entity: self.entity(),
            component: c.into(),
            field,
            func,
            arg,
            expires,
        }
    }

    fn revertible(&mut self) -> Option<u64> {
        let ps: Vec<u64> = self
            .o
            .log
            .iter()
            .filter(|(_, o)| matches!(o, O::Write { .. } | O::Delete { .. } | O::Revert { .. }))
            .map(|(p, _)| *p)
            .collect();
        (!ps.is_empty()).then(|| *self.rng.pick(&ps))
    }

    fn step(&mut self) {
        match self.rng.below(100) {
            0..=11 => {
                let parents = if self.rng.chance(4) {
                    vec![]
                } else if self.rng.chance(35) && self.nodes.len() > 1 {
                    let a = self.node();
                    let b = self.node();
                    if a == b { vec![a] } else { vec![a, b] }
                } else {
                    vec![self.node()]
                };
                let id = self
                    .s
                    .node(&parents)
                    .unwrap_or_else(|e| panic!("{}: {e:?}", self.ctx("node")));
                self.o.node(self.s.position(), id, &parents);
                self.nodes.push(id);
            }
            12..=15 => {
                let e = self.s.entity().unwrap();
                self.o.next_entity = e.0 + 1;
                self.ents.push(e);
            }
            16..=64 => {
                let node = self.node();
                let changes: Vec<Change> = (0..1 + self.rng.below(3)).map(|_| self.change()).collect();
                let start = Position(self.s.position().0 + 1);
                let got = self.s.apply(node, changes.clone());
                let mut o = self.o.clone();
                let want = o.apply(start, node, &changes);
                assert_eq!(
                    kind(&got),
                    kind(&want),
                    "{}",
                    self.ctx(&format!(
                        "apply at {node:?} of {changes:?}: {got:?} {want:?}\n{}",
                        changes
                            .iter()
                            .find_map(|c| match c {
                                Change::Revert { position } => self.o.bottom(position.0).map(|b| {
                                    let (O::Write { entity, .. } | O::Delete { entity, .. }) = &self.o.log[&b] else {
                                        unreachable!()
                                    };
                                    self.o.trace(*entity)
                                }),
                                _ => None,
                            })
                            .unwrap_or_default()
                    ))
                );
                if let Ok(r) = got {
                    assert_eq!(
                        r,
                        start..Position(start.0 + changes.len() as u64),
                        "{}",
                        self.ctx("positions")
                    );
                    self.o = o;
                }
            }
            65..=68 => self.squash(),
            69 => self.purge(),
            70..=71 => self.declare(),
            72..=73 => {
                let now = Time(self.o.now.0 + self.rng.below(8));
                let first = self.s.position().0 + 1;
                let got = self
                    .s
                    .expire(now)
                    .unwrap_or_else(|e| panic!("{}: {e:?}", self.ctx("expire")));
                let n = self.o.expire(first, now).unwrap();
                assert_eq!(got.map_or(0, |r| r.end.0 - r.start.0), n, "{}", self.ctx("expiries"));
            }
            74..=79 => self.new_watch(),
            _ => {}
        }
    }

    fn squash(&mut self) {
        let cells: BTreeSet<(NodeId, EntityId, Name)> = self
            .o
            .log
            .values()
            .filter_map(|o| match o {
                O::Write { node, entity, comp, .. } => Some((*node, *entity, comp.clone())),
                _ => None,
            })
            .collect();
        let cells: Vec<_> = cells.into_iter().collect();
        if cells.is_empty() {
            return;
        }
        let (node, e, c) = self.rng.pick(&cells).clone();
        let ps: Vec<u64> = self
            .o
            .log
            .iter()
            .filter(|(_, o)| matches!(o, O::Write { node: n, entity, comp, .. } if *n == node && *entity == e && *comp == c))
            .map(|(p, _)| *p)
            .collect();
        let i = self.rng.below(ps.len() as u64) as usize;
        let j = i + self.rng.below((ps.len() - i) as u64) as usize;
        let j = if j == i && j + 1 < ps.len() { j + 1 } else { j };
        let (from, to) = (Position(ps[i]), Position(ps[j]));
        let got = self.s.squash(node, e, &c, from, to);
        let mut o = self.o.clone();
        let want = o.squash(Position(self.s.position().0), node, e, &c, from, to);
        assert_eq!(
            kind(&got),
            kind(&want),
            "{}",
            self.ctx(&format!("squash {node:?} {e:?} {c} {from:?}..={to:?}"))
        );
        if let (Ok(g), Ok(w)) = (&got, &want) {
            assert_eq!(g.is_some(), *w, "{}", self.ctx("whether a squash happened"));
            self.o = o;
        }
    }

    fn purge(&mut self) {
        let what = match self.rng.below(3) {
            0 => match self.revertible() {
                Some(p) => Purge::Change(Position(p)),
                None => return,
            },
            1 => Purge::Entity(self.entity()),
            _ => {
                if self.nodes.len() < 3 {
                    return;
                }
                let n = self.nodes[1 + self.rng.below(self.nodes.len() as u64 - 1) as usize];
                Purge::Node(n)
            }
        };
        let got = self.s.purge(what.clone());
        let mut o = self.o.clone();
        let want = o.purge(Position(self.s.position().0), &what);
        assert_eq!(
            kind(&got),
            kind(&want),
            "{}",
            self.ctx(&format!("purge {what:?}: {got:?} {want:?}"))
        );
        if got.is_ok() {
            self.o = o;
            self.nodes.retain(|n| self.o.nodes.contains_key(n));
            self.watches.retain(|w| {
                w.ranges.iter().all(|r| match r {
                    Range::Component { node, .. }
                    | Range::Entity { node, .. }
                    | Range::Children { node }
                    | Range::Query { node, .. }
                    | Range::List { node, .. } => self.o.nodes.contains_key(node),
                })
            });
        }
    }

    fn declare(&mut self) {
        let (c, d) = match self.rng.below(4) {
            0 => ("a", schema_a(1)),
            1 => ("a", schema_a(2)),
            2 => ("l", list_decl()),
            _ => (
                "c",
                Decl {
                    retention: Retention::Current,
                    schema: None,
                },
            ),
        };
        let got = self.s.declare(c, d.clone());
        self.declared = true;
        let mut o = self.o.clone();
        let want = match &got {
            Ok(p) => o.declare(*p, c, d),
            Err(_) => o.declare(Position(self.o.last() + 1), c, d),
        };
        assert_eq!(kind(&got), kind(&want), "{}", self.ctx(&format!("declare {c}")));
        if got.is_ok() {
            self.o = o;
        }
    }

    fn random_cond(&mut self, depth: u32) -> Cond {
        let x = Field::at("a", &["x"]);
        let n = Value::Num(self.rng.below(7) as f64);
        match self.rng.below(if depth == 0 { 10 } else { 13 }) {
            0 => Cond::Has(self.rng.pick(&["a", "b", "c", "l"]).to_string().into()),
            1 => Cond::Is(self.entity()),
            2 => Cond::Eq(x, n),
            3 => Cond::Cmp(
                x,
                *self.rng.pick(&[Ordering::Lt, Ordering::Le, Ordering::Gt, Ordering::Ge]),
                n,
            ),
            4 => Cond::In(x, vec![n, Value::Num(self.rng.below(7) as f64)]),
            5 => Cond::To(Field::at("a", &["r"]), self.entity()),
            6 => Cond::Words(
                Field::at("a", &["t"]),
                self.rng.pick(&["red", "BLUE", "sea red", ""]).to_string(),
            ),
            7 => Cond::Eq(
                Field {
                    component: "a".into(),
                    key: Key::Computed(f("twice")),
                },
                Value::Num(2.0 * self.rng.below(7) as f64),
            ),
            8 => Cond::Op {
                component: "a".into(),
                func: f("multiple"),
                arg: Value::Num(1.0 + self.rng.below(3) as f64),
            },
            9 => Cond::All(vec![
                Cond::Eq(Field::at("a", &["y"]), Value::Num(self.rng.below(3) as f64)),
                Cond::Cmp(Field::at("a", &["x"]), Ordering::Ge, n),
            ]),
            10 => Cond::All((0..2).map(|_| self.random_cond(depth - 1)).collect()),
            11 => Cond::Any((0..2).map(|_| self.random_cond(depth - 1)).collect()),
            _ => Cond::Not(Box::new(self.random_cond(depth - 1))),
        }
    }

    /// What a range reads, as of `at`, by the reference.
    fn state(&self, r: &Range, at: u64) -> String {
        match r {
            Range::Component {
                node,
                entity,
                component,
            } => format!("{:?}", self.o.read(*node, *entity, component, at + 1, at)),
            Range::Entity { node, entity } => format!("{:?}", self.o.components(*node, *entity, at)),
            Range::Children { node } => format!("{:?}", self.o.children(*node, at)),
            Range::Query { node, cond } => {
                let ms = self.o.members(cond, *node, at).unwrap_or_default();
                let rows: Vec<_> = ms.iter().map(|e| (e, self.o.components(*node, *e, at).ok())).collect();
                format!("{rows:?}")
            }
            Range::List { node, component, list } => format!("{:?}", self.o.list_at(*node, component, list, at)),
        }
    }

    fn new_watch(&mut self) {
        let t = self.s.tracking();
        let n = self.node();
        let e = self.entity();
        let range = match self.rng.below(5) {
            0 => {
                let c = *self.rng.pick(&["a", "b", "c", "l", "e"]);
                let _ = t.get(n, e, c);
                Range::Component {
                    node: n,
                    entity: e,
                    component: c.into(),
                }
            }
            1 => {
                let _ = t.components(n, e);
                Range::Entity { node: n, entity: e }
            }
            2 => {
                let _ = t.children(n, None, 100);
                Range::Children { node: n }
            }
            3 => {
                let cond = self.random_cond(1);
                let _ = t.query(n, &cond, &[], None, 10);
                Range::Query { node: n, cond }
            }
            _ => {
                if self.o.list_paths("l").is_none() {
                    return;
                }
                let k = Value::Num(self.rng.below(2) as f64);
                let _ = t.list(n, "l", &k, 0, 100);
                Range::List {
                    node: n,
                    component: "l".into(),
                    list: k,
                }
            }
        };
        let ranges = t.ranges();
        assert_eq!(ranges, vec![range.clone()], "{}", self.ctx("a tracked read's ranges"));
        let now = self.o.last();
        let since = if self.rng.chance(40) {
            self.rng.below(now + 1)
        } else {
            now
        };
        let id = self.s.watch(ranges.clone(), Position(since)).unwrap();
        let seen = ranges.iter().map(|r| self.state(r, since)).collect();
        let rows = ranges
            .iter()
            .map(|r| match r {
                Range::Query { node, cond } => Some(self.o.members(cond, *node, since).unwrap_or_default()),
                _ => None,
            })
            .collect();
        let mut w = Watching {
            id,
            ranges,
            seen,
            rows,
            upto: since,
        };
        let evs = self.s.events(w.id).unwrap();
        self.check_events(&mut w, evs);
        self.watches.push(w);
    }

    /// Every range whose read changed since it was last looked at has an event, and each event is right.
    fn check_events(&self, w: &mut Watching, evs: Vec<Event>) {
        let now = self.o.last();
        let since = w.upto;
        w.upto = now;
        let mut last = since;
        let mut reread = BTreeSet::new();
        for ev in &evs {
            assert!(
                ev.position.0 > since && ev.position.0 <= now,
                "{}",
                self.ctx(&format!("event out of window {ev:?}"))
            );
            assert!(ev.position.0 >= last, "{}", self.ctx("events in order"));
            last = ev.position.0;
            if reread.contains(&ev.range) {
                continue;
            }
            let Some(rows) = w.rows[ev.range].as_mut() else {
                continue;
            };
            let held = ev.entity.is_some_and(|e| rows.contains(&e));
            let ok = match ev.kind {
                EventKind::Entered => !held && rows.insert(ev.entity.unwrap()),
                EventKind::Left => held && rows.remove(&ev.entity.unwrap()),
                EventKind::Changed => held,
                EventKind::Reset => {
                    let Range::Query { node, cond } = &w.ranges[ev.range] else {
                        unreachable!()
                    };
                    *rows = self.o.members(cond, *node, now).unwrap_or_default();
                    reread.insert(ev.range);
                    true
                }
            };
            assert!(
                ok,
                "{}",
                self.ctx(&format!(
                    "{ev:?} on {:?}, holding {rows:?}, since {since}, all {evs:?}\n{}",
                    w.ranges[ev.range],
                    ev.entity.map(|e| self.o.trace(e)).unwrap_or_default()
                ))
            );
        }
        for (i, r) in w.ranges.iter().enumerate() {
            if let (Range::Query { node, cond }, Some(rows)) = (r, &w.rows[i]) {
                let want = self.o.members(cond, *node, now).unwrap_or_default();
                assert_eq!(
                    *rows,
                    want,
                    "{}",
                    self.ctx(&format!("the rows the events of {r:?} give, since {since}: {evs:?}"))
                );
            }
        }
        for (i, r) in w.ranges.iter().enumerate() {
            let s = self.state(r, now);
            if s != w.seen[i] {
                assert!(
                    evs.iter().any(|e| e.range == i),
                    "{}",
                    self.ctx(&format!(
                        "{r:?} changed from {} to {s} with no event, since {since}: {evs:?}\nthe store reads {}\n{}",
                        w.seen[i],
                        match r {
                            Range::Entity { node, entity } =>
                                format!("{:?} parents {:?}", self.s.components(*node, *entity), self.o.nodes),
                            Range::List { node, component, list } => format!(
                                "{:?}, recently {:?}, nodes {:?}",
                                self.s.list(*node, component, list, 0, 100),
                                self.o.log.range(self.o.last().saturating_sub(2)..).collect::<Vec<_>>(),
                                self.o.nodes
                            ),
                            _ => String::new(),
                        },
                        match r {
                            Range::Entity { entity, .. } | Range::Component { entity, .. } => self.o.trace(*entity),
                            _ => String::new(),
                        }
                    ))
                );
            }
            w.seen[i] = s;
        }
    }

    fn poll(&mut self) {
        let mut ws = std::mem::take(&mut self.watches);
        for w in &mut ws {
            let evs = self.s.events(w.id).unwrap();
            self.check_events(w, evs);
        }
        self.watches = ws;
    }

    /// Builds what the store is building, so reads compared with the reference answer: whether one answers
    /// `NotCurrent` while it builds is the suite's targeted cases' and the stores' differential's to check.
    fn finish_builds(&mut self) {
        if !std::mem::take(&mut self.declared) {
            return;
        }
        let steps = 1 + self.rng.below(8) as usize;
        let mut rounds = 0;
        while self.s.build(steps).unwrap() {
            rounds += 1;
            assert!(rounds < 10_000, "{}", self.ctx("a build ends"));
        }
    }

    fn check_reads(&mut self) {
        self.finish_builds();
        for _ in 0..4 {
            let n = self.node();
            let e = self.entity();
            let c = *self.rng.pick(&["a", "b", "c", "l", "e"]);
            let got = self.s.get(n, e, c);
            let want = self.o.now_read(n, e, c);
            assert_eq!(got, want, "{}", self.ctx(&format!("get {n:?} {e:?} {c}")));
        }
        let n = self.node();
        let e = self.entity();
        let at = self.o.last();
        assert_eq!(
            self.s.components(n, e),
            self.o.components(n, e, at),
            "{}",
            self.ctx(&format!(
                "components of {e:?} at {n:?}\n{}\nthe store's history of a: {:?}",
                self.o.trace(e),
                self.s.history(n, e, "a", None, 50)
            ))
        );
        let c = *self.rng.pick(&["a", "b", "c"]);
        let before = self.rng.chance(30).then(|| Position(self.rng.below(at + 2)));
        let limit = 1 + self.rng.below(6) as usize;
        assert_eq!(
            self.s.history(n, e, c, before, limit),
            self.o.history(n, e, c, before, limit, at),
            "{}",
            self.ctx(&format!("history {n:?} {e:?} {c} before {before:?}"))
        );
        let mut kids = Vec::new();
        let mut after = None;
        loop {
            let page = self.s.children(n, after, 2).unwrap();
            if page.is_empty() {
                break;
            }
            after = page.last().copied();
            kids.extend(page);
        }
        assert_eq!(kids, self.o.children(n, at), "{}", self.ctx("children"));
        let mut ps = self.s.parents(n).unwrap();
        ps.sort();
        let mut want = self.o.nodes[&n].clone();
        want.retain(|p| self.o.nodes.contains_key(p));
        want.sort();
        assert_eq!(ps, want, "{}", self.ctx("parents"));
        self.check_query();
        self.check_list();
    }

    /// Reads through a handle as of a past position, against the reference as of it.
    fn check_past(&mut self) {
        self.finish_builds();
        let now = self.o.last();
        let p = self.rng.below(now + 1);
        let h = self.s.at(Position(p)).unwrap();
        assert_eq!(h.position(), Position(p));
        let made: Vec<NodeId> = self
            .o
            .log
            .iter()
            .filter_map(|(q, o)| match o {
                O::Node { id, .. } if self.o.nodes.contains_key(id) => Some((*q, *id)),
                _ => None,
            })
            .filter(|(q, _)| *q <= p)
            .map(|(_, id)| id)
            .collect();
        if let Some(later) = self.nodes.iter().find(|n| !made.contains(n)) {
            assert_eq!(
                h.get(*later, self.ents[0], "a"),
                Err(Error::NotFound),
                "{}",
                self.ctx("a node made later")
            );
        }
        if made.is_empty() {
            return;
        }
        let at = format!("as of {p}");
        let n = *self.rng.pick(&made);
        let e = self.entity();
        let c = *self.rng.pick(&["a", "b", "c", "l", "e"]);
        assert_eq!(
            h.get(n, e, c),
            self.o.read(n, e, c, p + 1, p),
            "{}",
            self.ctx(&format!("{at}: get {n:?} {e:?} {c}"))
        );
        assert_eq!(
            h.components(n, e),
            self.o.components(n, e, p),
            "{}",
            self.ctx(&format!("{at}: components"))
        );
        assert_eq!(
            h.history(n, e, c, None, 5),
            self.o.history(n, e, c, None, 5, p),
            "{}",
            self.ctx(&format!("{at}: history {n:?} {e:?} {c}"))
        );
        assert_eq!(
            h.children(n, None, 1000).unwrap(),
            self.o.children(n, p),
            "{}",
            self.ctx(&format!("{at}: children"))
        );
        self.page_through(&h, n, p);
        if self.o.list_paths("l").is_some() {
            let k = Value::Num(self.rng.below(2) as f64);
            let want = self.o.list_at(n, "l", &k, p).unwrap();
            assert_eq!(
                h.list(n, "l", &k, 0, 1000).unwrap(),
                want,
                "{}",
                self.ctx(&format!("{at}: list {k:?} at {n:?}"))
            );
            assert_eq!(h.count(n, "l", &k).unwrap(), want.len());
        }
        let write = Change::Write {
            entity: e,
            component: "a".into(),
            field: path(&[]),
            func: f("set"),
            arg: Value::Nil,
            expires: None,
        };
        assert_eq!(
            h.apply(n, vec![write]),
            Err(Error::Denied),
            "{}",
            self.ctx("a past handle can't write")
        );
    }

    fn random_order(&mut self) -> Vec<Sort> {
        let keys = [
            Field::at("a", &["x"]),
            Field::at("a", &["y"]),
            Field::at("a", &["t"]),
            Field {
                component: "a".into(),
                key: Key::Computed(f("twice")),
            },
        ];
        let desc = self.rng.chance(50);
        (0..self.rng.below(3))
            .map(|_| Sort {
                field: self.rng.pick(&keys).clone(),
                desc: if self.rng.chance(80) { desc } else { !desc },
            })
            .collect()
    }

    /// Pages through a query at `n`, as of `at`, against the reference's rows in their order, building what the
    /// store says it must first.
    fn page_through(&mut self, h: &S, n: NodeId, at: u64) {
        let cond = self.random_cond(2);
        let order = self.random_order();
        let limit = 1 + self.rng.below(4) as usize;
        let what = format!("query at {n:?} as of {at}: {cond:?} by {order:?}");
        let want = self.o.ordered(&cond, &order, n, at).unwrap();
        let mut got = Vec::new();
        let mut cursor = None;
        for _ in 0..10_000 {
            let page = match h.query(n, &cond, &order, cursor.as_ref(), limit) {
                Err(Error::NotCurrent) => {
                    let steps = 1 + self.rng.below(8) as usize;
                    let mut rounds = 0;
                    while self.s.build(steps).unwrap() {
                        rounds += 1;
                        assert!(rounds < 10_000, "{}", self.ctx("a build ends"));
                    }
                    continue;
                }
                r => r.unwrap_or_else(|e| panic!("{}: {e:?}", self.ctx(&what))),
            };
            assert!(
                page.rows.len() <= limit,
                "{}",
                self.ctx("a page holds at most its limit")
            );
            if page.next.is_some() {
                assert_eq!(
                    page.rows.len(),
                    limit,
                    "{}",
                    self.ctx(&format!("pages are full: {what}"))
                );
            }
            got.extend(page.rows);
            match page.next {
                Some(c) => cursor = Some(c),
                None => break,
            }
        }
        assert_eq!(got, want, "{}", self.ctx(&what));
    }

    fn check_query(&mut self) {
        let n = self.node();
        let s = self.s.tracking();
        self.page_through(&s, n, self.o.last());
    }

    fn check_list(&mut self) {
        self.finish_builds();
        let n = self.node();
        let k = Value::Num(self.rng.below(2) as f64);
        if self.o.list_paths("l").is_none() {
            assert!(
                matches!(self.s.list(n, "l", &k, 0, 10), Err(Error::Invalid(_))),
                "{}",
                self.ctx("no list index")
            );
            return;
        }
        let want = self.o.list(n, "l", &k).unwrap();
        assert_eq!(
            self.s.count(n, "l", &k).unwrap(),
            want.len(),
            "{}",
            self.ctx(&format!("count of list {k:?} at {n:?}"))
        );
        let from = self.rng.below(want.len() as u64 + 1) as usize;
        let lim = 1 + self.rng.below(5) as usize;
        let page = self.s.list(n, "l", &k, from, lim).unwrap();
        assert_eq!(
            page,
            want.iter().skip(from).take(lim).copied().collect::<Vec<_>>(),
            "{}",
            self.ctx(&format!("list {k:?} at {n:?} from {from}"))
        );
        let e = self.entity();
        assert_eq!(
            self.s.rank(n, "l", &k, e).unwrap(),
            want.iter().position(|x| *x == e),
            "{}",
            self.ctx("rank")
        );
    }
}

/// Runs `steps` random operations from `seed` on a store `open` makes, checking each against the reference.
pub fn run<S: Store>(open: &dyn Fn(Rc<dyn crate::Run>, Config) -> S, seed: u64, steps: u64) {
    let toys = Rc::new(Toys::default());
    let config = if seed.is_multiple_of(3) {
        Config { index_space: 1500 }
    } else {
        Config::default()
    };
    let s = open(toys.clone(), config);
    let mut o = Oracle::new(toys.clone());
    let at = format!("seed {seed}");
    let d = Decl {
        retention: Retention::Expiring,
        schema: None,
    };
    let p = s.declare("e", d.clone()).unwrap();
    o.declare(p, "e", d).unwrap();
    let root = s.node(&[]).unwrap();
    o.node(s.position(), root, &[]);
    let mut ents = Vec::new();
    for _ in 0..4 {
        ents.push(s.entity().unwrap());
    }
    o.next_entity = ents.last().unwrap().0 + 1;
    let mut r = Run {
        s,
        o,
        rng: Rng(seed),
        toys,
        nodes: vec![root],
        ents,
        watches: Vec::new(),
        at: &at,
        declared: false,
    };
    for _ in 0..steps {
        r.step();
        r.poll();
        if r.rng.chance(35) {
            r.check_reads();
        }
        if r.rng.chance(15) {
            r.check_past();
        }
    }
    r.check_reads();
    assert!(r.toys.calls("set") > 0);
}
