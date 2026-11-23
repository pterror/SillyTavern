//! What reads cost in engine reads as history and branches grow: a read at the tip of a long chain of changes, and a
//! query beside many branches that changed other entities, cost the same at every size, and read without recursion.

mod common;

use std::rc::Rc;

use st_core_store::durable::DurableStore;
use st_core_store::suite::toys::{Toys, f};
use st_core_store::*;

type Engine = DurableStore<common::EngineLog<common::Counted>>;

fn open() -> Engine {
    let dir = common::temp_dir("cost");
    let log = common::EngineLog::new(common::open_engine(&dir, common::SMALL, None).unwrap(), &dir, true);
    DurableStore::open(log, Rc::new(Toys::default()), Config::default()).unwrap()
}

fn set(e: EntityId, c: &str, field: &[&str], v: Value) -> Change {
    Change::Write {
        entity: e,
        component: c.into(),
        field: path(field),
        func: f("set"),
        arg: v,
        expires: None,
    }
}

/// The engine reads `read` makes.
fn reads<T>(read: impl FnOnce() -> T) -> (T, u64) {
    let (out, calls) = common::traced(read);
    let n = calls
        .iter()
        .filter(|c| matches!(c, common::Call::Get(_) | common::Call::Visit(..)))
        .count();
    (out, n as u64)
}

/// Runs `f` on a thread with a small stack, so a read or write that recursed with the history would overflow it.
fn small_stack<T: Send>(f: impl FnOnce() -> T + Send) -> T {
    std::thread::scope(|s| {
        std::thread::Builder::new()
            .stack_size(1 << 20)
            .spawn_scoped(s, f)
            .unwrap()
            .join()
            .unwrap()
    })
}

/// The reads of a get, a history page and a query page at the tip of a chain of `n` nodes, each changing the
/// entity's field.
fn chain(n: usize) -> (u64, u64, u64) {
    let s = open();
    s.declare(
        "m",
        Decl {
            retention: Retention::Full,
            schema: Some(Schema {
                version: 1,
                reads: None,
                indexes: vec![Index::Ordered(Key::Path(path(&["x"])))],
            }),
        },
    )
    .unwrap();
    let e = s.entity().unwrap();
    let mut tip = s.node(&[]).unwrap();
    for i in 0..n {
        tip = s.node(&[tip]).unwrap();
        s.apply(tip, vec![set(e, "m", &["x"], Value::Num((i % 7) as f64))]).unwrap();
    }
    let x = Value::Num(((n - 1) % 7) as f64);
    let (got, get) = reads(|| s.get(tip, e, "m").map(|g| g.one().cloned()));
    assert_eq!(got.unwrap(), Some(Value::map([("x", x.clone())])));
    let (h, history) = reads(|| s.history(tip, e, "m", None, 10).map(|h| h.len()));
    assert_eq!(h.unwrap(), 10);
    let cond = Cond::Eq(Field::at("m", &["x"]), x);
    let (page, query) = reads(|| s.query(tip, &cond, &[], None, 20).map(|p| p.rows));
    assert_eq!(page.unwrap(), vec![e]);
    (get, history, query)
}

#[test]
fn reads_at_the_tip_of_a_long_chain_cost_what_they_do_at_a_short_one() {
    let short = small_stack(|| chain(1_000));
    let long = small_stack(|| chain(10_000));
    assert_eq!(short, long, "(get, history, query) engine reads at 1000 and 10000 nodes");
}

/// The reads of a query at a node beside `n` branches, each of which changed an entity of its own.
fn beside(n: usize) -> u64 {
    let s = open();
    s.declare(
        "m",
        Decl {
            retention: Retention::Full,
            schema: Some(Schema {
                version: 1,
                reads: None,
                indexes: vec![Index::Ordered(Key::Path(path(&["x"])))],
            }),
        },
    )
    .unwrap();
    let root = s.node(&[]).unwrap();
    let mine = s.entity().unwrap();
    let at = s.node(&[root]).unwrap();
    s.apply(at, vec![set(mine, "m", &["x"], Value::Num(1.0))]).unwrap();
    for _ in 0..n {
        let b = s.node(&[root]).unwrap();
        let other = s.entity().unwrap();
        s.apply(b, vec![set(other, "m", &["x"], Value::Num(1.0))]).unwrap();
    }
    let cond = Cond::Eq(Field::at("m", &["x"]), Value::Num(1.0));
    let (page, cost) = reads(|| s.query(at, &cond, &[], None, 20).map(|p| p.rows));
    assert_eq!(page.unwrap(), vec![mine]);
    cost
}

#[test]
fn a_query_costs_the_same_however_many_branches_changed_other_entities() {
    assert_eq!(small_stack(|| beside(10)), small_stack(|| beside(1_000)));
}
