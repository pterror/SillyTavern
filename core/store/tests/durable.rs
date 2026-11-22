//! The store on the engine across failures: a random workload runs on it and on two models in step (one given
//! every acknowledged operation, one also the operation that failed), with a crash, an I/O error, a full disk or a
//! torn write injected at one I/O operation of the engine's; reopened, the store reads exactly as one of the two,
//! and goes on as it does. Reopening after a close or with the log's tail unflushed derives exactly the entries
//! the commits did.
//!
//! The store gives a position to every write, the models only to what changes history, so the store's positions are
//! compared through which of them holds each of the models' ([`Positions`]).
//!
//! Points are spread over a run's operations (`ST_FAULT_POINTS`, default 24 per kind, every one when it is at least
//! their number; `ST_FAULT_AT` for one; `ST_FAULT_VERBOSE` times each), seeds from `ST_SIM_SEED` or
//! `ST_SIM_BASE`/`ST_SIM_SEEDS`, `ST_FAULT_STEPS` operations a run.

mod common;

use common::Positions;

use std::collections::BTreeSet;
use std::mem::ManuallyDrop;
use std::path::Path;
use std::rc::Rc;

use st_core_engine::faults::{Fault, Faults, catch_crash};
use st_core_store::durable::{DurableStore, Keys, Log};
use st_core_store::model::ModelStore;
use st_core_store::suite::random::Rng;
use st_core_store::suite::toys::{Toys, f};
use st_core_store::*;

type Engine = DurableStore<common::EngineLog>;

fn var(name: &str) -> Option<u64> {
    std::env::var(name).ok().and_then(|s| s.parse().ok())
}

fn seeds(default: u64) -> Vec<u64> {
    if let Some(s) = var("ST_SIM_SEED") {
        return vec![s];
    }
    let base = var("ST_SIM_BASE").unwrap_or(1);
    (base..base + var("ST_SIM_SEEDS").unwrap_or(default)).collect()
}

fn steps() -> u64 {
    var("ST_FAULT_STEPS").unwrap_or(120)
}

fn storage_failed(e: &Error) -> bool {
    matches!(e, Error::Storage(_))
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
                Index::Composite(vec![k("y"), k("x")]),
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

/// An operation of the workload, made from the random numbers alone so it can be made again for each store.
#[derive(Clone, Debug)]
enum Op {
    Node(Vec<NodeId>),
    Entity,
    Apply(NodeId, Vec<Change>),
    Squash(NodeId, EntityId, Name, Position, Position),
    Purge(Purge),
    Declare(&'static str, Decl),
    Expire(Time),
    Query(NodeId, Cond, Vec<Sort>),
    Blob(Vec<u8>, Time),
    Hold(Value, Time),
    Released(HoldId),
}

const KIND: &str = "kept";

/// What the workload knows of the store: its nodes, entities and changes.
#[derive(Clone, Default)]
struct World {
    nodes: Vec<NodeId>,
    ents: Vec<EntityId>,
    writes: Vec<(u64, NodeId, EntityId, Name)>,
    holds: Vec<HoldId>,
    blobs: Vec<Hash>,
    now: u64,
}

fn cond(rng: &mut Rng, w: &World) -> Cond {
    let x = Field::at("a", &["x"]);
    let n = Value::Num(rng.below(5) as f64);
    match rng.below(7) {
        0 => Cond::Has(rng.pick(&["a", "b", "l"]).to_string().into()),
        1 => Cond::Eq(x, n),
        2 => Cond::Cmp(x, Ordering::Ge, n),
        3 => Cond::Words(Field::at("a", &["t"]), "red".into()),
        4 => Cond::Not(Box::new(Cond::Eq(x, n))),
        5 => Cond::Eq(Field::at("b", &[]), n),
        _ => Cond::Is(*rng.pick(&w.ents)),
    }
}

fn change(rng: &mut Rng, w: &World) -> Change {
    let e = *rng.pick(&w.ents);
    if rng.chance(6) {
        return Change::Delete { entity: e };
    }
    if rng.chance(8) && !w.writes.is_empty() {
        return Change::Revert {
            position: Position(rng.pick(&w.writes).0),
        };
    }
    let n = Value::Num(rng.below(5) as f64);
    let c = *rng.pick(&["a", "a", "b", "c", "l", "e"]);
    let (field, func, arg) = match c {
        "a" => match rng.below(3) {
            0 => (path(&["x"]), "add", n),
            1 => (
                path(&["t"]),
                "set",
                Value::str(rng.pick(&["red", "blue sky", "deep red sea"])),
            ),
            _ => (
                path(&[]),
                "set",
                Value::map([
                    ("x", n),
                    ("y", Value::Num(rng.below(2) as f64)),
                    ("t", Value::str("red")),
                ]),
            ),
        },
        "l" => {
            let mut m = vec![("in", Value::Num(rng.below(2) as f64))];
            if rng.chance(70) {
                m.push(("after", rng.pick(&w.ents).value()));
            }
            (path(&[]), "set", Value::map(m))
        }
        "b" if rng.chance(20) && !w.blobs.is_empty() => (path(&[]), "set", rules::blob_value(*rng.pick(&w.blobs))),
        "c" if rng.chance(20) && !w.holds.is_empty() => (path(&[]), "set", rules::hold_value(*rng.pick(&w.holds))),
        _ => (path(&[]), *rng.pick(&["add", "append", "set"]), n),
    };
    Change::Write {
        entity: e,
        component: c.into(),
        field,
        func: f(if rng.chance(3) { "fail" } else { func }),
        arg,
        expires: (c == "e").then(|| Time(w.now + 1 + rng.below(10))),
    }
}

fn op(rng: &mut Rng, w: &World) -> Op {
    match rng.below(100) {
        0..=9 => {
            let a = *rng.pick(&w.nodes);
            let b = *rng.pick(&w.nodes);
            Op::Node(if rng.chance(30) && a != b { vec![a, b] } else { vec![a] })
        }
        10..=14 => Op::Entity,
        15..=69 => Op::Apply(
            *rng.pick(&w.nodes),
            (0..1 + rng.below(3)).map(|_| change(rng, w)).collect(),
        ),
        70..=73 if !w.writes.is_empty() => {
            let (p, n, e, c) = rng.pick(&w.writes).clone();
            let to = w
                .writes
                .iter()
                .filter(|x| x.1 == n && x.2 == e && x.3 == c)
                .map(|x| x.0)
                .max()
                .unwrap();
            Op::Squash(n, e, c, Position(p), Position(to))
        }
        74 => Op::Purge(match rng.below(3) {
            0 if !w.writes.is_empty() => Purge::Change(Position(rng.pick(&w.writes).0)),
            1 if w.nodes.len() > 2 => Purge::Node(w.nodes[1 + rng.below(w.nodes.len() as u64 - 1) as usize]),
            _ => Purge::Entity(*rng.pick(&w.ents)),
        }),
        75..=77 => match rng.below(4) {
            0 => Op::Declare("a", schema_a(1)),
            1 => Op::Declare("a", schema_a(2)),
            2 => Op::Declare("l", list_decl()),
            _ => Op::Declare(
                "c",
                Decl {
                    retention: Retention::Current,
                    schema: None,
                },
            ),
        },
        78..=80 => Op::Expire(Time(w.now + rng.below(6))),
        81..=91 => {
            let order = match rng.below(3) {
                0 => vec![Sort::asc(Field::at("a", &["x"]))],
                1 => vec![Sort::desc(Field::at("a", &["t"]))],
                _ => vec![],
            };
            Op::Query(*rng.pick(&w.nodes), cond(rng, w), order)
        }
        92..=94 => Op::Blob(vec![rng.below(4) as u8; 3], Time(w.now + rng.below(8))),
        95..=97 => Op::Hold(Value::Num(rng.below(9) as f64), Time(w.now + rng.below(8))),
        _ if !w.holds.is_empty() => Op::Released(*rng.pick(&w.holds)),
        _ => Op::Entity,
    }
}

/// `op` with the model's positions it names as the store's.
fn store_op(ps: &Positions, op: &Op) -> Op {
    let p = |x: &Position| Position(ps.exact(x.0));
    match op {
        Op::Apply(n, ch) => Op::Apply(*n, ch.iter().map(|c| ps.change(c)).collect()),
        Op::Squash(n, e, c, a, b) => Op::Squash(*n, *e, c.clone(), p(a), p(b)),
        Op::Purge(Purge::Change(x)) => Op::Purge(Purge::Change(p(x))),
        o => o.clone(),
    }
}

/// How a store's positions read as a model's: the same for a model, through [`Positions`] for the store.
#[derive(Clone, Copy)]
enum As<'a> {
    Model,
    Store(&'a Positions),
}

impl As<'_> {
    fn pos(&self, p: u64) -> u64 {
        match self {
            As::Model => p,
            As::Store(x) => x.to_model(p),
        }
    }

    fn span(&self, s: &std::ops::Range<Position>) -> std::ops::Range<Position> {
        match self {
            As::Model => s.clone(),
            As::Store(x) => x.span(s),
        }
    }

    fn at(&self, m: u64) -> u64 {
        match self {
            As::Model => m,
            As::Store(x) => x.to_store(m),
        }
    }
}

/// A query's rows, all pages, building what it needs first.
fn answer<S: Store>(s: &S, n: NodeId, c: &Cond, order: &[Sort]) -> Result<Vec<EntityId>> {
    let mut out = Vec::new();
    let mut cursor = None;
    for _ in 0..10_000 {
        match s.query(n, c, order, cursor.as_ref(), 3) {
            Err(Error::NotCurrent) => while s.build(50)? {},
            Err(e) => return Err(e),
            Ok(p) => {
                out.extend(p.rows);
                match p.next {
                    Some(c) => cursor = Some(c),
                    None => return Ok(out),
                }
            }
        }
    }
    panic!("a query at {n:?} of {c:?} by {order:?} never answers");
}

/// What an operation gave.
enum Out {
    Text(String),
    Span(std::ops::Range<Position>),
    Pos(Position),
    OptPos(Option<Position>),
    OptSpan(Option<std::ops::Range<Position>>),
}

impl Out {
    /// As text comparable across stores, its positions as `ps` reads them.
    fn show(&self, ps: As) -> String {
        let pos = |p: &Position| Position(ps.pos(p.0));
        match self {
            Out::Text(t) => t.clone(),
            Out::Span(r) => format!("{:?}", ps.span(r)),
            Out::Pos(p) => format!("{:?}", pos(p)),
            Out::OptPos(p) => format!("{:?}", p.as_ref().map(pos)),
            Out::OptSpan(r) => format!("{:?}", r.as_ref().map(|r| ps.span(r))),
        }
    }
}

fn exec<S: Store>(s: &S, op: &Op) -> Result<Out> {
    let text = |t: String| Out::Text(t);
    Ok(match op {
        Op::Node(parents) => text(format!("{:?}", s.node(parents)?)),
        Op::Entity => text(format!("{:?}", s.entity()?)),
        Op::Apply(n, ch) => Out::Span(s.apply(*n, ch.clone())?),
        Op::Squash(n, e, c, a, b) => Out::OptPos(s.squash(*n, *e, c, *a, *b)?),
        Op::Purge(p) => Out::Pos(s.purge(p.clone())?),
        Op::Declare(c, d) => Out::Pos(s.declare(c, d.clone())?),
        Op::Expire(t) => Out::OptSpan(s.expire(*t)?),
        Op::Query(n, c, o) => text(format!("{:?}", answer(s, *n, c, o)?)),
        Op::Blob(b, t) => text(format!("{:?}", s.put_blob(b, *t)?)),
        Op::Hold(d, t) => text(format!("{:?}", s.hold(KIND, d.clone(), *t)?)),
        Op::Released(h) => text(format!("{:?}", s.released(KIND, *h)?)),
    })
}

/// What an operation gave a model, comparable across stores.
fn run(s: &ModelStore, op: &Op) -> Result<String> {
    exec(s, op).map(|o| o.show(As::Model))
}

/// Runs `op`, given with the model's positions, on the store, after a model ran it from `m0` to `m1`: pairs the
/// positions it took on each, and gives what it gave as the model reads it.
fn run_store(s: &Engine, op: &Op, ps: &mut Positions, m0: u64, m1: u64) -> Result<String> {
    let s0 = s.position().0;
    let out = exec(s, &store_op(ps, op))?;
    let s1 = s.position().0;
    if m1 > m0 {
        assert!(s1 - s0 >= m1 - m0, "{op:?} took fewer positions on the store than on the model");
        ps.pair(m0, m1, s1);
    }
    Ok(out.show(As::Store(ps)))
}

/// What the workload learns from an operation that succeeded.
fn learn(w: &mut World, op: &Op, out: &str, s: &ModelStore) {
    match op {
        Op::Node(_) => w.nodes.push(NodeId(out[7..out.len() - 1].parse().unwrap())),
        Op::Entity => w.ents.push(EntityId(out[9..out.len() - 1].parse().unwrap())),
        Op::Apply(n, ch) => {
            let start: u64 = out["Position(".len()..out.find(')').unwrap()].parse().unwrap();
            for (i, c) in ch.iter().enumerate() {
                if let Change::Write { entity, component, .. } = c {
                    w.writes.push((start + i as u64, *n, *entity, component.clone()));
                }
            }
        }
        Op::Expire(t) => w.now = w.now.max(t.0),
        Op::Blob(b, _) => w.blobs.push(rules::hash(b)),
        Op::Hold(..) => w.holds.push(HoldId(out[7..out.len() - 1].parse().unwrap())),
        Op::Purge(_) => {
            let alive: Vec<NodeId> = w.nodes.iter().copied().filter(|n| s.parents(*n).is_ok()).collect();
            w.nodes = alive;
        }
        _ => {}
    }
}

/// Everything a store reads, as text: nodes, every component's value and history at every node, lists, queries,
/// reads as of past positions, and released holds; positions as `ps` reads them.
fn dump<S: Store>(s: &S, w: &World, ps: As) -> String {
    let mut out = String::new();
    let last = ps.pos(s.position().0);
    out += &format!("position {last}\n");
    let comps = ["a", "b", "c", "l", "e"];
    let max_node = w.nodes.iter().map(|n| n.0).max().unwrap_or(0) + 2;
    let ents: BTreeSet<EntityId> = w.ents.iter().copied().collect();
    for n in (1..=max_node).map(NodeId) {
        out += &format!(
            "{n:?} parents {:?} children {:?}\n",
            s.parents(n),
            s.children(n, None, 1000)
        );
        if s.parents(n).is_err() {
            continue;
        }
        for e in &ents {
            out += &format!("  {e:?} {:?}\n", s.components(n, *e));
            for c in comps {
                let h = s.history(n, *e, c, None, 1000).map(|es| {
                    es.into_iter()
                        .map(|mut x| {
                            x.position = Position(ps.pos(x.position.0));
                            x
                        })
                        .collect::<Vec<_>>()
                });
                out += &format!("    {c} {h:?}\n");
            }
        }
        for k in 0..2 {
            let k = Value::Num(k as f64);
            out += &format!(
                "  list {k:?} {:?} {:?}\n",
                s.list(n, "l", &k, 0, 1000),
                s.count(n, "l", &k)
            );
        }
        let x = Field::at("a", &["x"]);
        for (c, o) in [
            (Cond::Has("a".into()), vec![]),
            (Cond::Eq(x.clone(), Value::Num(1.0)), vec![]),
            (
                Cond::Cmp(x.clone(), Ordering::Lt, Value::Num(3.0)),
                vec![Sort::desc(x.clone())],
            ),
            (Cond::Words(Field::at("a", &["t"]), "red".into()), vec![]),
            (Cond::Has("l".into()), vec![Sort::asc(x)]),
        ] {
            out += &format!("  query {c:?} {:?}\n", answer(s, n, &c, &o));
        }
    }
    for p in (0..=last).step_by(9) {
        let h = s.at(Position(ps.at(p))).unwrap();
        for n in w.nodes.iter().take(3) {
            for e in ents.iter().take(6) {
                out += &format!("as of {p} at {n:?} {e:?}: {:?}\n", h.components(*n, *e));
            }
            out += &format!(
                "as of {p} at {n:?}: {:?} {:?}\n",
                answer(&h, *n, &Cond::Eq(Field::at("a", &["x"]), Value::Num(1.0)), &[]),
                h.list(*n, "l", &Value::Num(0.0), 0, 1000)
            );
        }
    }
    out += &format!("released {:?}\n", s.releases(KIND));
    for b in &w.blobs {
        for n in w.nodes.iter().take(3) {
            for e in ents.iter().take(4) {
                out += &format!("blob {b:?} {:?}\n", s.blob(*n, *e, "b", *b));
            }
        }
    }
    out
}

fn first_difference(a: &str, b: &str) -> String {
    for (x, y) in a.lines().zip(b.lines()) {
        if x != y {
            return format!("\n  store: {x}\n  model: {y}");
        }
    }
    format!("lengths {} and {}", a.len(), b.len())
}

fn models(toys: &Rc<Toys>) -> (ModelStore, ModelStore) {
    (ModelStore::new(toys.clone()), ModelStore::new(toys.clone()))
}

fn setup<S: Store>(s: &S, w: &mut World) -> Result<()> {
    s.declare(
        "e",
        Decl {
            retention: Retention::Expiring,
            schema: None,
        },
    )?;
    w.nodes.push(s.node(&[])?);
    for _ in 0..4 {
        w.ents.push(s.entity()?);
    }
    Ok(())
}

/// [`setup`] on the store and on a model, pairing the positions each gave it.
fn setup_paired(s: &Engine, m: &ModelStore, w: &mut World, ps: &mut Positions) -> Result<()> {
    let decl = Op::Declare(
        "e",
        Decl {
            retention: Retention::Expiring,
            schema: None,
        },
    );
    let mut world = World::default();
    for op in [decl, Op::Node(vec![])] {
        let m0 = m.position().0;
        let want = run(m, &op).unwrap();
        let got = run_store(s, &op, ps, m0, m.position().0)?;
        assert_eq!(got, want);
        learn(&mut world, &op, &got, m);
    }
    w.nodes = world.nodes;
    for _ in 0..4 {
        m.entity().unwrap();
        w.ents.push(s.entity()?);
    }
    Ok(())
}

/// What a run left: the models given every acknowledged operation, and that one and the one that failed; which of
/// the store's positions holds each of theirs; and the model's position before the operation that failed.
struct Left {
    acked: ModelStore,
    tried: ModelStore,
    world: World,
    rng: Rng,
    failed: bool,
    positions: Positions,
}

/// Runs the workload on `s` and the models until it ends or the store fails.
fn drive(s: &Engine, seed: u64, toys: &Rc<Toys>, left: &mut Option<Left>) {
    let (acked, tried) = models(toys);
    let mut world = World::default();
    let mut positions = Positions::default();
    if setup_paired(s, &tried, &mut world, &mut positions).is_err() {
        return;
    }
    setup(&acked, &mut World::default()).unwrap();
    *left = Some(Left {
        acked,
        tried,
        world,
        rng: Rng(seed),
        failed: false,
        positions,
    });
    let l = left.as_mut().unwrap();
    for i in 0..steps() {
        let o = op(&mut l.rng, &l.world);
        let m0 = l.tried.position().0;
        let want = run(&l.tried, &o);
        let m1 = l.tried.position().0;
        l.failed = true;
        let got = run_store(s, &o, &mut l.positions, m0, m1);
        if got.as_ref().is_err_and(storage_failed) {
            return;
        }
        l.failed = false;
        assert_eq!(
            got.as_ref().map_err(|e| format!("{e:?}")),
            want.as_ref().map_err(|e| format!("{e:?}")),
            "seed {seed}, step {i}: {o:?}"
        );
        let _ = run(&l.acked, &o);
        if let Ok(out) = &got {
            learn(&mut l.world, &o, out, &l.acked);
        }
    }
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let target = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &target);
        } else {
            std::fs::copy(e.path(), target).unwrap();
        }
    }
}

/// Reopens the store in `dir` and checks it reads as one of the models, then goes on with the workload on it and
/// on each model it reads as, until it reads as one alone. Ids handed out before reopening are never handed out again, so the store's next ids are not the
/// model's: going on makes no entity or hold.
fn check_reopened(dir: &Path, seed: u64, toys: &Rc<Toys>, left: Option<Left>, at: &str) {
    let s = DurableStore::open(
        common::open_at(dir, common::SMALL, Some(seed), true),
        toys.clone(),
        Config::default(),
    )
    .unwrap_or_else(|e| panic!("{at}: doesn't reopen: {e:?}"));
    let Some(mut l) = left else { return };
    let s_last = s.position().0;
    let acked_ps = l.positions.clone();
    let mut tried_ps = l.positions.clone();
    let (ma, mt) = (l.acked.position().0, l.tried.position().0);
    let mapped = tried_ps.store.values().max().copied().unwrap_or(0);
    if mt > ma && s_last >= mapped + (mt - ma) {
        tried_ps.pair(ma, mt, s_last);
    }
    let acked = dump(&l.acked, &l.world, As::Model);
    let now = dump(&s, &l.world, As::Store(&acked_ps));
    let mut models = Vec::new();
    if now == acked {
        models.push((l.acked, acked_ps));
    }
    if l.failed && dump(&s, &l.world, As::Store(&tried_ps)) == dump(&l.tried, &l.world, As::Model) {
        models.push((l.tried, tried_ps));
    }
    assert!(
        !models.is_empty(),
        "{at}: reopened, the store reads as neither the acknowledged operations nor those and the one that \
         failed: {}",
        first_difference(&now, &acked)
    );
    for i in 0..steps() / 2 {
        let o = op(&mut l.rng, &l.world);
        if matches!(o, Op::Entity | Op::Hold(..)) {
            continue;
        }
        let s0 = s.position().0;
        let raw = exec(&s, &store_op(&models[0].1, &o));
        let s1 = s.position().0;
        let mut kept = Vec::new();
        let mut first = None;
        let mut shown = None;
        for (m, mut ps) in models {
            let m0 = m.position().0;
            let want = run(&m, &o).map_err(|e| format!("{e:?}"));
            let m1 = m.position().0;
            if raw.is_ok() && m1 > m0 && s1 - s0 >= m1 - m0 {
                ps.pair(m0, m1, s1);
            }
            let got = raw.as_ref().map(|r| r.show(As::Store(&ps))).map_err(|e| format!("{e:?}"));
            first.get_or_insert_with(|| want.clone());
            shown.get_or_insert_with(|| got.clone());
            if want == got {
                kept.push((m, ps));
            }
        }
        models = kept;
        assert!(
            !models.is_empty(),
            "{at}: after reopening, step {i}: {o:?}: {shown:?}, not {first:?}"
        );
        if let Some(Ok(out)) = &shown {
            learn(&mut l.world, &o, out, &models[0].0);
        }
    }
    let a = dump(&s, &l.world, As::Store(&models[0].1));
    let b = dump(&models[0].0, &l.world, As::Model);
    assert!(
        models
            .iter()
            .any(|(m, ps)| dump(m, &l.world, As::Model) == dump(&s, &l.world, As::Store(ps))),
        "{at}: after going on: {}",
        first_difference(&a, &b)
    );
}

/// One run with a fault at operation `n` of the engine's, or none.
fn faulted(seed: u64, fault: Option<(u64, Fault)>) -> u64 {
    let toys = Rc::new(Toys::default());
    let dir = common::temp_dir("fault");
    let at = format!("seed {seed}, {fault:?}");
    let faults = Faults::install(&dir, fault, seed ^ fault.map_or(0, |f| f.0));
    let mut left = None;
    let mut store: Option<ManuallyDrop<Engine>> = None;
    let ran = catch_crash(std::panic::AssertUnwindSafe(|| {
        let Ok(engine) = common::open_engine(&dir, common::SMALL, Some(seed)) else {
            return;
        };
        let log = common::EngineLog::new(engine, &dir, false);
        let Ok(s) = DurableStore::open(log, toys.clone(), Config::default()) else {
            return;
        };
        let s = store.insert(ManuallyDrop::new(s));
        drive(s, seed, &toys, &mut left);
    }));
    let crashed = ran.is_none() || fault.is_some_and(|f| matches!(f.1, Fault::Crash | Fault::Torn));
    // The points a fault can be put at are those of the run, not of the shutdown after it, whose cleaning and
    // merging a crash never reaches.
    let ops = faults.ops();
    if !crashed && let Some(s) = store.take() {
        let s = ManuallyDrop::into_inner(s);
        s.log().engine.abandon();
        drop(s);
    }
    if fault.is_some() {
        assert!(faults.fired(), "{at}: the fault never came");
        if crashed {
            faults.crash_cut();
        }
    }
    drop(faults);
    let reopen = if crashed {
        let copy = common::temp_dir("crashed");
        copy_dir(&dir, &copy);
        let _ = std::fs::remove_file(copy.join("lock"));
        copy
    } else {
        dir.clone()
    };
    check_reopened(&reopen, seed, &toys, left, &at);
    let _ = std::fs::remove_dir_all(&dir);
    ops
}

fn each_point(fault: Fault) {
    for seed in seeds(2) {
        let ops = faulted(seed, None);
        assert!(ops > 50, "seed {seed}: only {ops} operations");
        let points: Vec<u64> = match var("ST_FAULT_AT") {
            Some(n) => vec![n],
            None => {
                let want = var("ST_FAULT_POINTS").unwrap_or(24);
                if want >= ops {
                    (1..=ops).collect()
                } else {
                    (0..want).map(|i| 1 + i * ops / want).collect()
                }
            }
        };
        for n in points {
            let t = std::time::Instant::now();
            faulted(seed, Some((n, fault)));
            if std::env::var_os("ST_FAULT_VERBOSE").is_some() {
                eprintln!("seed {seed}, {fault:?} at {n} of {ops}: {:?}", t.elapsed());
            }
        }
    }
}

#[test]
fn a_crash_at_any_operation_loses_no_acknowledged_change_and_invents_nothing() {
    each_point(Fault::Crash);
}

#[test]
fn a_failed_write_or_sync_stops_writes_and_keeps_what_was_acknowledged() {
    each_point(Fault::Eio);
}

#[test]
fn a_full_disk_stops_writes_and_keeps_what_was_acknowledged() {
    each_point(Fault::Enospc);
}

#[test]
fn a_torn_write_then_a_crash_loses_no_acknowledged_change() {
    each_point(Fault::Torn);
}

/// Every entry of the keyspace.
fn entries(log: &common::EngineLog) -> Vec<(Vec<u8>, Vec<u8>)> {
    log.read(|k| {
        let mut out = Vec::new();
        k.visit(&[], &[255; 8], false, |k, v| {
            out.push((k.to_vec(), v.to_vec()));
            true
        })
        .unwrap();
        out
    })
}

#[test]
fn a_store_reopened_derives_exactly_what_its_commits_did() {
    for seed in seeds(3) {
        for flushed in [true, false] {
            let toys = Rc::new(Toys::default());
            let dir = common::temp_dir("reopen");
            let mut left = None;
            let before = {
                let s = DurableStore::open(
                    common::open_at(&dir, common::SMALL, None, false),
                    toys.clone(),
                    Config::default(),
                )
                .unwrap();
                drive(&s, seed, &toys, &mut left);
                assert!(
                    s.content_counts_hold().unwrap(),
                    "seed {seed}: a value node's count is off"
                );
                let before = entries(s.log());
                if flushed {
                    s.log().engine.close();
                } else {
                    s.log().engine.abandon();
                }
                before
            };
            let log = common::open_at(&dir, common::SMALL, None, false);
            let after = entries(&log);
            assert!(
                before == after,
                "seed {seed}, {}: reopened, the keyspace holds other entries ({} and {})",
                if flushed { "closed" } else { "unflushed" },
                before.len(),
                after.len()
            );
            drop(log);
            check_reopened(&dir, seed, &toys, left, &format!("seed {seed}"));
        }
    }
}
