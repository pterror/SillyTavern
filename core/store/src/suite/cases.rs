//! Targeted cases: each rule of the interface on a small store, with toy functions.

use std::collections::BTreeSet;
use std::rc::Rc;

use super::random;
use super::toys::{Toys, f};
use crate::interface::*;
use crate::rules;

pub type Open<'a, S> = &'a dyn Fn(Rc<dyn Run>, Config) -> S;

fn setup<S: Store>(open: Open<S>) -> (S, Rc<Toys>) {
    setup_with(open, Config::default())
}

fn setup_with<S: Store>(open: Open<S>, config: Config) -> (S, Rc<Toys>) {
    let toys = Rc::new(Toys::default());
    (open(toys.clone(), config), toys)
}

/// A query's page, building what it needs first.
fn query<S: Store>(s: &S, n: NodeId, cond: &Cond, order: &[Sort], cursor: Option<&Cursor>, limit: usize) -> Page {
    loop {
        match s.query(n, cond, order, cursor, limit) {
            Err(Error::NotCurrent) => while s.build(1000).unwrap() {},
            r => return r.unwrap(),
        }
    }
}

fn write(e: EntityId, c: &str, func: &str, arg: Value) -> Change {
    Change::Write {
        entity: e,
        component: c.into(),
        field: path(&[]),
        func: f(func),
        arg,
        expires: None,
    }
}

fn set(e: EntityId, c: &str, v: Value) -> Change {
    write(e, c, "set", v)
}

fn set_field(e: EntityId, c: &str, field: &str, v: Value) -> Change {
    Change::Write {
        entity: e,
        component: c.into(),
        field: path(&[field]),
        func: f("set"),
        arg: v,
        expires: None,
    }
}

fn num(n: f64) -> Value {
    Value::Num(n)
}

fn one(v: Value) -> Got {
    Got::One(v)
}

fn all_rows<S: Store>(s: &S, n: NodeId, cond: &Cond, limit: usize) -> (BTreeSet<EntityId>, Vec<usize>) {
    let mut rows = BTreeSet::new();
    let mut sizes = Vec::new();
    let mut cursor = None;
    loop {
        let page = query(s, n, cond, &[], cursor.as_ref(), limit);
        sizes.push(page.rows.len());
        for r in page.rows {
            assert!(rows.insert(r), "a row comes once");
        }
        match page.next {
            Some(c) => cursor = Some(c),
            None => return (rows, sizes),
        }
    }
}

pub fn a_value_holds_at_its_node_and_under_it_on_that_branch_only<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let a = s.node(&[root]).unwrap();
    let b = s.node(&[root]).unwrap();
    let under_a = s.node(&[a]).unwrap();
    let e = s.entity().unwrap();
    s.apply(a, vec![set(e, "x", num(1.0))]).unwrap();
    assert_eq!(s.get(a, e, "x").unwrap(), one(num(1.0)));
    assert_eq!(s.get(under_a, e, "x").unwrap(), one(num(1.0)));
    assert_eq!(s.get(b, e, "x").unwrap(), Got::Absent);
    assert_eq!(s.get(root, e, "x").unwrap(), Got::Absent);
    s.apply(root, vec![set(e, "x", num(0.0))]).unwrap();
    assert_eq!(
        s.get(b, e, "x").unwrap(),
        one(num(0.0)),
        "a value at the root holds under it"
    );
    assert_eq!(
        s.get(under_a, e, "x").unwrap(),
        one(num(1.0)),
        "the nearer change still decides"
    );
}

pub fn merged_branches_that_disagree_read_as_every_side_until_a_change_settles_it<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let e = s.entity().unwrap();
    s.apply(root, vec![set(e, "x", Value::map([("v", num(0.0))]))]).unwrap();
    let a = s.node(&[root]).unwrap();
    let b = s.node(&[root]).unwrap();
    let c = s.node(&[root]).unwrap();
    s.apply(a, vec![set(e, "x", Value::map([("v", num(1.0))]))]).unwrap();
    s.apply(b, vec![set(e, "x", Value::map([("v", num(2.0))]))]).unwrap();
    let ab = s.node(&[a, b]).unwrap();
    let ac = s.node(&[a, c]).unwrap();
    let sides = Got::Sides(vec![Value::map([("v", num(1.0))]), Value::map([("v", num(2.0))])]);
    assert_eq!(s.get(ab, e, "x").unwrap(), sides);
    assert_eq!(
        s.get(ac, e, "x").unwrap(),
        one(Value::map([("v", num(1.0))])),
        "a side that changed nothing agrees"
    );
    assert_eq!(
        s.apply(ab, vec![set_field(e, "x", "v", num(3.0))]),
        Err(Error::Conflict)
    );
    let under = s.node(&[ab]).unwrap();
    s.apply(ab, vec![write(e, "x", "pick", num(1.0))]).unwrap();
    assert_eq!(s.get(ab, e, "x").unwrap(), one(Value::map([("v", num(2.0))])));
    assert_eq!(
        s.get(under, e, "x").unwrap(),
        one(Value::map([("v", num(2.0))])),
        "settled under the merge too"
    );
    assert_eq!(
        s.get(a, e, "x").unwrap(),
        one(Value::map([("v", num(1.0))])),
        "each branch keeps its own"
    );
    let d = s.node(&[root]).unwrap();
    s.apply(d, vec![Change::Delete { entity: e }]).unwrap();
    let ad = s.node(&[a, d]).unwrap();
    assert_eq!(
        s.get(ad, e, "x").unwrap(),
        Got::Sides(vec![Value::map([("v", num(1.0))]), Value::Nil])
    );
}

pub fn changes_to_different_fields_merge_and_a_conflict_is_per_field<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let e = s.entity().unwrap();
    let m = |a: f64, b: f64| Value::map([("a", num(a)), ("b", num(b))]);
    s.apply(root, vec![set(e, "x", m(0.0, 0.0))]).unwrap();
    let left = s.node(&[root]).unwrap();
    let right = s.node(&[root]).unwrap();
    let other = s.node(&[root]).unwrap();
    s.apply(left, vec![set_field(e, "x", "a", num(1.0))]).unwrap();
    s.apply(right, vec![set_field(e, "x", "b", num(2.0))]).unwrap();
    s.apply(other, vec![set_field(e, "x", "a", num(3.0))]).unwrap();
    let both = s.node(&[left, right]).unwrap();
    assert_eq!(s.get(both, e, "x").unwrap(), one(m(1.0, 2.0)), "different fields merge");
    let clash = s.node(&[left, other]).unwrap();
    let a_sides = (path(&["a"]), vec![num(1.0), num(3.0)]);
    let fields = |b: f64| Got::Fields {
        value: Value::map([("b", num(b))]),
        conflicts: vec![a_sides.clone()],
    };
    assert_eq!(s.get(clash, e, "x").unwrap(), fields(0.0));
    let a = Field::at("x", &["a"]);
    assert_eq!(
        all_rows(&s, clash, &Cond::Eq(a.clone(), num(3.0)), 10).0,
        [e].into(),
        "a condition holds on any side"
    );
    s.apply(clash, vec![set_field(e, "x", "b", num(7.0))]).unwrap();
    assert_eq!(
        s.get(clash, e, "x").unwrap(),
        fields(7.0),
        "a change to another field leaves the conflict"
    );
    s.apply(root, vec![set_field(e, "x", "b", num(5.0))]).unwrap();
    assert_eq!(
        s.get(left, e, "x").unwrap(),
        one(m(1.0, 5.0)),
        "a field change above shows where only other fields changed"
    );
    s.apply(
        clash,
        vec![Change::Write {
            entity: e,
            component: "x".into(),
            field: path(&["a"]),
            func: f("pick"),
            arg: num(1.0),
            expires: None,
        }],
    )
    .unwrap();
    assert_eq!(
        s.get(clash, e, "x").unwrap(),
        one(m(3.0, 7.0)),
        "a change to the field settles it"
    );
    let whole = s.node(&[root]).unwrap();
    s.apply(whole, vec![set(e, "x", m(9.0, 9.0))]).unwrap();
    let wide = s.node(&[whole, right]).unwrap();
    assert!(
        matches!(s.get(wide, e, "x").unwrap(), Got::Sides(_)),
        "a field against a whole write disagrees whole"
    );
}

pub fn a_write_is_applied_all_or_none<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let e = s.entity().unwrap();
    let before = s.position();
    let got = s.apply(root, vec![set(e, "x", num(1.0)), write(e, "y", "fail", Value::Nil)]);
    assert!(matches!(got, Err(Error::Failed(_))));
    assert_eq!(s.get(root, e, "x").unwrap(), Got::Absent);
    assert_eq!(s.position(), before, "a refused write takes no position");
    let r = s
        .apply(root, vec![set(e, "x", num(1.0)), write(e, "x", "add", num(2.0))])
        .unwrap();
    assert_eq!(r.end.0 - r.start.0, 2, "each change has its position");
    assert_eq!(
        s.get(root, e, "x").unwrap(),
        one(num(3.0)),
        "a change reads the one before it in the write"
    );
    let bad = s.apply(
        root,
        vec![
            set(e, "x", num(9.0)),
            Change::Revert {
                position: Position(999),
            },
        ],
    );
    assert_eq!(bad, Err(Error::NotFound));
    assert_eq!(s.get(root, e, "x").unwrap(), one(num(3.0)));
}

pub fn results_are_kept_and_reads_run_no_change_function<S: Store>(open: Open<S>) {
    let (s, toys) = setup(open);
    let root = s.node(&[]).unwrap();
    let e = s.entity().unwrap();
    for _ in 0..5 {
        s.apply(root, vec![write(e, "n", "add", num(1.0))]).unwrap();
    }
    let ran = toys.calls("add");
    for _ in 0..10 {
        assert_eq!(s.get(root, e, "n").unwrap(), one(num(5.0)));
    }
    assert_eq!(toys.calls("add"), ran);
}

pub fn a_revert_re_runs_the_changes_after_it<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let child = s.node(&[root]).unwrap();
    let e = s.entity().unwrap();
    let p1 = s.apply(root, vec![write(e, "n", "add", num(1.0))]).unwrap().start;
    s.apply(root, vec![write(e, "n", "add", num(10.0))]).unwrap();
    s.apply(child, vec![write(e, "n", "add", num(100.0))]).unwrap();
    assert_eq!(s.get(child, e, "n").unwrap(), one(num(111.0)));
    let r = s.apply(root, vec![Change::Revert { position: p1 }]).unwrap().start;
    assert_eq!(s.get(root, e, "n").unwrap(), one(num(10.0)));
    assert_eq!(
        s.get(child, e, "n").unwrap(),
        one(num(110.0)),
        "a change under it read what it took away"
    );
    let h = s.history(root, e, "n", None, 10).unwrap();
    assert_eq!(h.iter().map(|x| x.reverted).collect::<Vec<_>>(), vec![false, true]);
    assert!(
        matches!(
            s.apply(root, vec![Change::Revert { position: p1 }]),
            Err(Error::Invalid(_))
        ),
        "already undone"
    );
    s.apply(root, vec![Change::Revert { position: r }]).unwrap();
    assert_eq!(
        s.get(child, e, "n").unwrap(),
        one(num(111.0)),
        "reverting the revert brings it back"
    );
}

pub fn a_revert_that_would_make_a_later_change_fail_is_refused<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let e = s.entity().unwrap();
    s.apply(root, vec![set(e, "n", Value::str("text"))]).unwrap();
    let p = s.apply(root, vec![set(e, "n", num(5.0))]).unwrap().start;
    s.apply(root, vec![write(e, "n", "add", num(1.0))]).unwrap();
    assert!(matches!(
        s.apply(root, vec![Change::Revert { position: p }]),
        Err(Error::Failed(_))
    ));
    assert_eq!(s.get(root, e, "n").unwrap(), one(num(6.0)));
}

pub fn a_squash_makes_a_run_one_change_and_changes_no_read<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let e = s.entity().unwrap();
    let first = s
        .apply(root, vec![write(e, "t", "append", Value::str("a"))])
        .unwrap()
        .start;
    let child = s.node(&[root]).unwrap();
    s.apply(child, vec![write(e, "t", "append", Value::str("child"))])
        .unwrap();
    let undone = s
        .apply(root, vec![write(e, "t", "append", Value::str("b"))])
        .unwrap()
        .start;
    s.apply(root, vec![Change::Revert { position: undone }]).unwrap();
    let last = s
        .apply(root, vec![write(e, "t", "append", Value::str("c"))])
        .unwrap()
        .start;
    let at_root = s.get(root, e, "t").unwrap();
    let at_child = s.get(child, e, "t").unwrap();
    let marker = s.squash(root, e, "t", first, last).unwrap();
    assert!(marker.is_some());
    assert_eq!(s.get(root, e, "t").unwrap(), at_root);
    assert_eq!(
        s.get(child, e, "t").unwrap(),
        at_child,
        "a change that read a squashed value keeps its result"
    );
    let h = s.history(root, e, "t", None, 10).unwrap();
    assert_eq!(h.len(), 1);
    assert_eq!((h[0].position, &h[0].made), (last, &Made::Fixed { field: path(&[]) }));
    assert_eq!(
        s.squash(root, e, "t", first, last).unwrap(),
        None,
        "one change is nothing to squash"
    );
}

pub fn a_component_keeps_full_history_its_current_value_or_an_expiring_one<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let e = s.entity().unwrap();
    s.declare(
        "cur",
        Decl {
            retention: Retention::Current,
            schema: None,
        },
    )
    .unwrap();
    s.declare(
        "exp",
        Decl {
            retention: Retention::Expiring,
            schema: None,
        },
    )
    .unwrap();
    for i in 0..4 {
        s.apply(
            root,
            vec![write(e, "cur", "add", num(1.0)), write(e, "full", "add", num(i as f64))],
        )
        .unwrap();
    }
    assert_eq!(s.get(root, e, "cur").unwrap(), one(num(4.0)));
    assert_eq!(s.history(root, e, "cur", None, 10).unwrap().len(), 1);
    assert_eq!(s.history(root, e, "full", None, 10).unwrap().len(), 4);
    let expiring = |t: u64| Change::Write {
        entity: e,
        component: "exp".into(),
        field: path(&[]),
        func: f("set"),
        arg: num(t as f64),
        expires: Some(Time(t)),
    };
    assert!(matches!(
        s.apply(root, vec![set(e, "exp", num(1.0))]),
        Err(Error::Invalid(_))
    ));
    s.apply(root, vec![expiring(10)]).unwrap();
    assert_eq!(s.expire(Time(5)).unwrap(), None);
    assert_eq!(s.get(root, e, "exp").unwrap(), one(num(10.0)));
    let w = s
        .watch(
            vec![Range::Component {
                node: root,
                entity: e,
                component: "exp".into(),
            }],
            s.position(),
        )
        .unwrap();
    assert!(s.expire(Time(10)).unwrap().is_some());
    assert_eq!(s.get(root, e, "exp").unwrap(), Got::Absent);
    assert_eq!(s.events(w).unwrap().len(), 1, "an expiry is a change watches see");
}

pub fn a_delete_is_a_change_that_can_be_undone<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let child = s.node(&[root]).unwrap();
    let e = s.entity().unwrap();
    s.apply(root, vec![set(e, "a", num(1.0)), set(e, "b", num(2.0))])
        .unwrap();
    let d = s.apply(child, vec![Change::Delete { entity: e }]).unwrap().start;
    assert_eq!(s.components(child, e).unwrap(), vec![]);
    assert_eq!(
        s.components(root, e).unwrap().len(),
        2,
        "the delete holds at its node and under it"
    );
    s.apply(child, vec![Change::Revert { position: d }]).unwrap();
    assert_eq!(s.components(child, e).unwrap().len(), 2);
}

pub fn a_purge_removes_the_bytes_and_leaves_no_record<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let e = s.entity().unwrap();
    let h = s.put_blob(b"secret bytes", Time(1)).unwrap();
    s.apply(root, vec![set(e, "a", num(1.0))]).unwrap();
    let p = s.apply(root, vec![set(e, "a", rules::blob_value(h))]).unwrap().start;
    s.apply(root, vec![set(e, "b", num(7.0))]).unwrap();
    assert!(s.blob(root, e, "a", h).unwrap().is_some());
    let w = s
        .watch(vec![Range::Entity { node: root, entity: e }], s.position())
        .unwrap();
    let at = s.purge(Purge::Change(p)).unwrap();
    assert_eq!(s.get(root, e, "a").unwrap(), one(num(1.0)));
    let h_all = s.history(root, e, "a", None, 10).unwrap();
    assert!(
        h_all
            .iter()
            .all(|x| x.position != p && x.result != Some(rules::blob_value(h)))
    );
    let evs = s.events(w).unwrap();
    assert!(evs.iter().all(|x| x.kind == EventKind::Reset && x.position == at));
    assert!(!evs.is_empty());
    s.expire(Time(1)).unwrap();
    s.apply(root, vec![set(e, "c", rules::blob_value(h))]).unwrap();
    assert_eq!(s.blob(root, e, "c", h).unwrap(), None, "the bytes are gone");
    let child = s.node(&[root]).unwrap();
    s.apply(child, vec![set(e, "d", num(1.0))]).unwrap();
    s.purge(Purge::Node(child)).unwrap();
    assert_eq!(s.get(child, e, "d"), Err(Error::NotFound));
    assert_eq!(s.children(root, None, 10).unwrap(), vec![]);
    s.purge(Purge::Entity(e)).unwrap();
    assert_eq!(s.components(root, e).unwrap(), vec![]);
}

pub fn a_schema_reads_old_shapes_into_the_current_one<S: Store>(open: Open<S>) {
    let (s, toys) = setup(open);
    let root = s.node(&[]).unwrap();
    let e = s.entity().unwrap();
    s.apply(root, vec![set(e, "a", Value::map([("x", num(1.0))]))]).unwrap();
    let v2 = Schema {
        version: 2,
        reads: Some(f("reads")),
        indexes: vec![],
    };
    s.declare(
        "a",
        Decl {
            retention: Retention::Full,
            schema: Some(v2.clone()),
        },
    )
    .unwrap();
    assert_eq!(
        s.get(root, e, "a").unwrap(),
        one(Value::map([("x", num(1.0)), ("seen", num(0.0))]))
    );
    assert!(toys.calls("reads") > 0);
    s.apply(root, vec![set_field(e, "a", "y", num(2.0))]).unwrap();
    assert_eq!(
        s.get(root, e, "a").unwrap(),
        one(Value::map([("x", num(1.0)), ("seen", num(0.0)), ("y", num(2.0))])),
        "a change reads the current shape and writes it"
    );
    let v1 = Schema {
        version: 1,
        reads: None,
        indexes: vec![],
    };
    assert!(matches!(
        s.declare(
            "a",
            Decl {
                retention: Retention::Full,
                schema: Some(v1)
            }
        ),
        Err(Error::Invalid(_))
    ));
}

pub fn a_declaration_that_changes_indexes_makes_them_again_in_steps<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let ents: Vec<EntityId> = (0..6).map(|_| s.entity().unwrap()).collect();
    for (i, e) in ents.iter().enumerate() {
        s.apply(root, vec![set(*e, "a", Value::map([("x", num((i % 3) as f64))]))])
            .unwrap();
        s.apply(root, vec![set_field(*e, "a", "y", num(i as f64))]).unwrap();
    }
    let before = s.position();
    let x = Field::at("a", &["x"]);
    let indexed = |retention| Decl {
        retention,
        schema: Some(Schema {
            version: 1,
            reads: None,
            indexes: vec![Index::Ordered(Key::Path(path(&["x"])))],
        }),
    };
    s.declare("a", indexed(Retention::Full)).unwrap();
    let eq = Cond::Eq(x.clone(), num(1.0));
    assert_eq!(s.query(root, &eq, &[], None, 10), Err(Error::NotCurrent));
    assert_eq!(
        s.query(root, &Cond::Has("a".into()), &[], None, 10),
        Err(Error::NotCurrent)
    );
    assert_eq!(
        s.at(before).unwrap().query(root, &eq, &[], None, 10),
        Err(Error::NotCurrent)
    );
    assert_eq!(
        s.get(root, ents[1], "a").unwrap(),
        one(Value::map([("x", num(1.0)), ("y", num(1.0))])),
        "a value reads as it did while its indexes are made again"
    );
    assert_eq!(s.history(root, ents[1], "a", None, 10).unwrap().len(), 2);
    assert!(s.build(1).unwrap(), "a step at a time");
    s.apply(root, vec![set_field(ents[4], "a", "x", num(1.0))]).unwrap();
    while s.build(2).unwrap() {}
    assert_eq!(s.query(root, &eq, &[], None, 10).unwrap().rows, vec![ents[1], ents[4]]);
    assert_eq!(
        s.at(before).unwrap().query(root, &eq, &[], None, 10).unwrap().rows,
        vec![ents[1], ents[4]]
    );
    s.declare("a", indexed(Retention::Full)).unwrap();
    assert!(
        s.query(root, &eq, &[], None, 10).is_ok(),
        "the same declaration again changes nothing"
    );
    s.declare("a", indexed(Retention::Current)).unwrap();
    assert!(
        s.query(root, &eq, &[], None, 10).is_ok(),
        "a retention leaves the indexes as they are"
    );
    let h = s.history(root, ents[0], "a", None, 10).unwrap();
    assert_eq!(h.len(), 1);
    assert!(matches!(h[0].made, Made::Fixed { .. }));
    assert_eq!(
        s.get(root, ents[0], "a").unwrap(),
        one(Value::map([("x", num(0.0)), ("y", num(0.0))]))
    );
}

pub fn every_index_kind_and_a_module_operator_answer_queries<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let k = |p: &str| Key::Path(path(&[p]));
    let schema = Schema {
        version: 1,
        reads: None,
        indexes: vec![
            Index::Ordered(k("x")),
            Index::Composite(vec![k("y"), k("x")]),
            Index::Relation(k("r")),
            Index::Text(k("t")),
            Index::Ordered(Key::Computed(f("twice"))),
        ],
    };
    s.declare(
        "a",
        Decl {
            retention: Retention::Full,
            schema: Some(schema),
        },
    )
    .unwrap();
    let es: Vec<EntityId> = (0..6).map(|_| s.entity().unwrap()).collect();
    let texts = ["Red sky", "blue SEA", "deep red sea", "green", "red", "sky"];
    for (i, e) in es.iter().enumerate() {
        let v = Value::map([
            ("x", num(i as f64)),
            ("y", num((i % 2) as f64)),
            ("r", Value::list(vec![es[(i + 1) % 6].value()])),
            ("t", Value::str(texts[i])),
        ]);
        s.apply(root, vec![set(*e, "a", v)]).unwrap();
    }
    let ids = |is: &[usize]| is.iter().map(|i| es[*i]).collect::<BTreeSet<_>>();
    let x = Field::at("a", &["x"]);
    let q = |c: Cond| all_rows(&s, root, &c, 2).0;
    assert_eq!(q(Cond::Eq(x.clone(), num(3.0))), ids(&[3]));
    assert_eq!(q(Cond::Cmp(x.clone(), Ordering::Ge, num(4.0))), ids(&[4, 5]));
    assert_eq!(q(Cond::Cmp(x.clone(), Ordering::Lt, num(2.0))), ids(&[0, 1]));
    assert_eq!(
        q(Cond::Cmp(x.clone(), Ordering::Lt, Value::str("z"))),
        ids(&[]),
        "comparisons hold within a kind"
    );
    assert_eq!(q(Cond::In(x.clone(), vec![num(1.0), num(5.0)])), ids(&[1, 5]));
    let y = Field::at("a", &["y"]);
    assert_eq!(
        q(Cond::All(vec![
            Cond::Eq(y, num(1.0)),
            Cond::Cmp(x.clone(), Ordering::Gt, num(1.0))
        ])),
        ids(&[3, 5])
    );
    assert_eq!(q(Cond::To(Field::at("a", &["r"]), es[0])), ids(&[5]));
    assert_eq!(q(Cond::Words(Field::at("a", &["t"]), "RED".into())), ids(&[0, 2, 4]));
    assert_eq!(q(Cond::Words(Field::at("a", &["t"]), "sea red".into())), ids(&[2]));
    let twice = Field {
        component: "a".into(),
        key: Key::Computed(f("twice")),
    };
    assert_eq!(q(Cond::Eq(twice, num(8.0))), ids(&[4]));
    let op = Cond::Op {
        component: "a".into(),
        func: f("multiple"),
        arg: num(2.0),
    };
    assert_eq!(q(op.clone()), ids(&[0, 2, 4]));
    assert_eq!(
        q(Cond::All(vec![op, Cond::Words(Field::at("a", &["t"]), "red".into())])),
        ids(&[0, 2, 4])
    );
    assert_eq!(q(Cond::Not(Box::new(Cond::Has("a".into())))), ids(&[]));
    assert_eq!(q(Cond::Is(es[2])), ids(&[2]));
}

fn space<S: Store>(s: &S) -> u64 {
    s.built().iter().map(|b| b.bytes).sum()
}

pub fn a_query_no_index_serves_builds_one_in_bounded_steps_and_answers_once_it_is_current<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let mut evens = BTreeSet::new();
    for i in 0..40 {
        let e = s.entity().unwrap();
        s.apply(root, vec![set(e, "a", Value::map([("x", num((i % 2) as f64))]))])
            .unwrap();
        if i % 2 == 0 {
            evens.insert(e);
        }
    }
    let x = Field::at("a", &["x"]);
    let even = Cond::Eq(x.clone(), num(0.0));
    assert_eq!(
        s.query(root, &even, &[], None, 3),
        Err(Error::NotCurrent),
        "not answered wrongly while building"
    );
    assert_eq!(
        s.built(),
        vec![Built {
            component: Some("a".into()),
            index: Index::Ordered(Key::Path(path(&["x"]))),
            bytes: 0,
            current: false
        }]
    );
    let mut steps = 0;
    while s.build(7).unwrap() {
        steps += 1;
        assert_eq!(
            s.query(root, &even, &[], None, 3),
            Err(Error::NotCurrent),
            "still building"
        );
    }
    assert!((5..=7).contains(&steps), "40 entities, 7 a step: {steps} steps");
    assert!(s.built()[0].current);
    let (rows, sizes) = all_rows(&s, root, &even, 3);
    assert_eq!(rows, evens);
    assert!(
        sizes[..sizes.len() - 1].iter().all(|n| *n == 3),
        "pages are full: {sizes:?}"
    );
    let odd = Cond::Not(Box::new(even.clone()));
    assert_eq!(
        all_rows(&s, root, &odd, 4).0.len(),
        20,
        "a negation reads the same index"
    );
    let op = Cond::Op {
        component: "a".into(),
        func: f("multiple"),
        arg: num(2.0),
    };
    assert_eq!(
        s.query(root, &op, &[], None, 3),
        Err(Error::NotCurrent),
        "a module operator becomes a computed index"
    );
    assert_eq!(all_rows(&s, root, &op, 3).0, evens);
    assert_eq!(s.built().len(), 2);
}

pub fn a_built_index_is_kept_current_on_later_writes_and_branches<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let es: Vec<EntityId> = (0..6).map(|_| s.entity().unwrap()).collect();
    for (i, e) in es.iter().enumerate() {
        s.apply(root, vec![set(*e, "a", Value::map([("x", num(i as f64))]))])
            .unwrap();
    }
    let x = Field::at("a", &["x"]);
    let big = Cond::Cmp(x.clone(), Ordering::Ge, num(3.0));
    let by_x = [Sort::desc(x.clone())];
    let ordered = |n: NodeId| {
        let mut out = Vec::new();
        let mut c = None;
        loop {
            let p = query(&s, n, &big, &by_x, c.as_ref(), 2);
            out.extend(p.rows);
            match p.next {
                Some(n) => c = Some(n),
                None => return out,
            }
        }
    };
    assert_eq!(ordered(root), vec![es[5], es[4], es[3]]);
    let branch = s.node(&[root]).unwrap();
    s.apply(
        branch,
        vec![
            set_field(es[0], "a", "x", num(9.0)),
            set_field(es[5], "a", "x", num(1.0)),
        ],
    )
    .unwrap();
    s.apply(root, vec![set_field(es[1], "a", "x", num(4.0))]).unwrap();
    let answer = |n: NodeId| s.query(n, &big, &by_x, None, 10).map(|p| p.rows);
    assert_eq!(
        answer(branch),
        Ok(vec![es[0], es[1], es[4], es[3]]),
        "kept at the branch, with no build"
    );
    assert_eq!(answer(root), Ok(vec![es[5], es[1], es[4], es[3]]), "and above it");
    let merged = s.node(&[branch, root]).unwrap();
    assert_eq!(answer(merged).unwrap().len(), 4);
}

pub fn built_indexes_beyond_the_space_go_least_recently_used_first_and_come_back_when_needed<S: Store>(open: Open<S>) {
    let row = rules::row_bytes(&[Value::Num(0.0)]);
    let (s, _) = setup_with(open, Config { index_space: 15 * row });
    let root = s.node(&[]).unwrap();
    let es: Vec<EntityId> = (0..10).map(|_| s.entity().unwrap()).collect();
    for (i, e) in es.iter().enumerate() {
        let v = Value::map([("x", num(i as f64)), ("y", num((i % 3) as f64)), ("z", num(1.0))]);
        s.apply(root, vec![set(*e, "a", v)]).unwrap();
    }
    let on = |k: &str| Cond::Eq(Field::at("a", &[k]), num(1.0));
    let kinds = |s: &S| s.built().into_iter().map(|b| b.index).collect::<Vec<_>>();
    let ordered = |k: &str| Index::Ordered(Key::Path(path(&[k])));
    assert_eq!(all_rows(&s, root, &on("x"), 5).0, [es[1]].into());
    assert_eq!(all_rows(&s, root, &on("y"), 5).0, [es[1], es[4], es[7]].into());
    assert_eq!(
        kinds(&s),
        vec![ordered("y")],
        "two of ten rows each won't fit fifteen: the older went"
    );
    assert!(space(&s) <= 15 * row);
    assert_eq!(
        s.query(root, &on("x"), &[], None, 5),
        Err(Error::NotCurrent),
        "a dropped index is built again"
    );
    assert_eq!(all_rows(&s, root, &on("x"), 5).0, [es[1]].into());
    assert_eq!(kinds(&s), vec![ordered("x")]);
    let (s, _) = setup_with(open, Config { index_space: 25 * row });
    let root = s.node(&[]).unwrap();
    let es: Vec<EntityId> = (0..10).map(|_| s.entity().unwrap()).collect();
    for (i, e) in es.iter().enumerate() {
        let v = Value::map([("x", num(i as f64)), ("y", num(0.0)), ("z", num(0.0))]);
        s.apply(root, vec![set(*e, "a", v)]).unwrap();
    }
    all_rows(&s, root, &on("x"), 5);
    all_rows(&s, root, &on("y"), 5);
    for e in &es[..5] {
        s.apply(root, vec![set_field(*e, "a", "y", num(2.0))]).unwrap();
    }
    all_rows(&s, root, &on("z"), 5);
    assert_eq!(
        kinds(&s),
        vec![ordered("x"), ordered("z")],
        "the index writes cost most went, though used later"
    );
    assert_eq!(s.built().iter().filter(|b| b.current).count(), 2);
    assert!(space(&s) <= 25 * row);
}

pub fn queries_order_by_fields_with_cursors_that_writes_between_pages_dont_move<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let k = |p: &str| Key::Path(path(&[p]));
    let schema = Schema {
        version: 1,
        reads: None,
        indexes: vec![Index::Ordered(k("x")), Index::Composite(vec![k("y"), k("x")])],
    };
    s.declare(
        "a",
        Decl {
            retention: Retention::Full,
            schema: Some(schema),
        },
    )
    .unwrap();
    let es: Vec<EntityId> = (0..10).map(|_| s.entity().unwrap()).collect();
    for (i, e) in es.iter().enumerate() {
        let v = Value::map([
            ("x", num((i % 5) as f64)),
            ("y", num((i % 2) as f64)),
            ("t", Value::str(&format!("{}", 9 - i))),
        ]);
        s.apply(root, vec![set(*e, "a", v)]).unwrap();
    }
    let page_all = |cond: &Cond, order: &[Sort], limit: usize| {
        let mut out = Vec::new();
        let mut cursor = None;
        loop {
            let p = query(&s, root, cond, order, cursor.as_ref(), limit);
            out.extend(p.rows);
            match p.next {
                Some(c) => cursor = Some(c),
                None => return out,
            }
        }
    };
    let by = |idx: &[usize]| idx.iter().map(|i| es[*i]).collect::<Vec<_>>();
    let x = Field::at("a", &["x"]);
    let y = Field::at("a", &["y"]);
    let has = Cond::Has("a".into());
    assert_eq!(
        page_all(&has, &[Sort::asc(x.clone())], 3),
        by(&[0, 5, 1, 6, 2, 7, 3, 8, 4, 9]),
        "ties by entity id"
    );
    assert_eq!(
        page_all(&has, &[Sort::desc(x.clone())], 4),
        by(&[4, 9, 3, 8, 2, 7, 1, 6, 0, 5])
    );
    assert_eq!(
        page_all(&has, &[Sort::asc(y.clone()), Sort::asc(x.clone())], 3),
        by(&[0, 6, 2, 8, 4, 5, 1, 7, 3, 9]),
        "several keys, served by a composite index"
    );
    let t = Field::at("a", &["t"]);
    assert_eq!(
        page_all(&has, &[Sort::asc(t.clone())], 3),
        by(&[9, 8, 7, 6, 5, 4, 3, 2, 1, 0]),
        "a covered condition orders by any key"
    );
    let uncovered = Cond::All(vec![has.clone(), Cond::Not(Box::new(Cond::Eq(x.clone(), num(0.0))))]);
    assert_eq!(
        page_all(&uncovered, &[Sort::desc(x.clone())], 2),
        by(&[4, 9, 3, 8, 2, 7, 1, 6]),
        "an order an index serves"
    );
    assert_eq!(
        s.query(root, &uncovered, &[Sort::desc(t.clone())], None, 2),
        Err(Error::NotCurrent),
        "no index serves it yet"
    );
    assert_eq!(
        page_all(&uncovered, &[Sort::desc(t)], 2),
        by(&[1, 2, 3, 4, 6, 7, 8, 9]),
        "the order index the store built"
    );

    let first = query(&s, root, &has, &[Sort::asc(x.clone())], None, 3);
    assert_eq!(first.rows, by(&[0, 5, 1]));
    let early = s.entity().unwrap();
    s.apply(root, vec![set(early, "a", Value::map([("x", num(-1.0))]))])
        .unwrap();
    s.apply(root, vec![set_field(es[6], "a", "x", num(9.0))]).unwrap();
    let mut rest = Vec::new();
    let mut cursor = first.next;
    while let Some(c) = cursor {
        let p = query(&s, root, &has, &[Sort::asc(x.clone())], Some(&c), 3);
        rest.extend(p.rows);
        cursor = p.next;
    }
    assert_eq!(
        rest,
        by(&[2, 7, 3, 8, 4, 9, 6]),
        "the next page starts after the row the cursor names"
    );
}

pub fn index_rows_of_a_branch_are_seen_only_under_it<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let schema = Schema {
        version: 1,
        reads: None,
        indexes: vec![Index::Ordered(Key::Path(path(&["x"])))],
    };
    s.declare(
        "a",
        Decl {
            retention: Retention::Full,
            schema: Some(schema),
        },
    )
    .unwrap();
    let e = s.entity().unwrap();
    s.apply(root, vec![set(e, "a", Value::map([("x", num(1.0))]))]).unwrap();
    let mut chain = vec![root];
    for _ in 0..20 {
        chain.push(s.node(&[*chain.last().unwrap()]).unwrap());
    }
    let branch = s.node(&[chain[5]]).unwrap();
    s.apply(branch, vec![set(e, "a", Value::map([("x", num(2.0))]))])
        .unwrap();
    let x = |n: f64| Cond::Eq(Field::at("a", &["x"]), num(n));
    let tip = *chain.last().unwrap();
    assert_eq!(all_rows(&s, tip, &x(1.0), 10).0, [e].into());
    assert_eq!(all_rows(&s, tip, &x(2.0), 10).0, BTreeSet::new());
    assert_eq!(
        all_rows(&s, branch, &x(1.0), 10).0,
        BTreeSet::new(),
        "the branch's own row decides there"
    );
    assert_eq!(all_rows(&s, branch, &x(2.0), 10).0, [e].into());
    let merged = s.node(&[tip, branch]).unwrap();
    assert_eq!(
        all_rows(&s, merged, &x(1.0), 10).0,
        BTreeSet::new(),
        "a side that changed nothing agrees"
    );
    assert_eq!(all_rows(&s, merged, &x(2.0), 10).0, [e].into());
    s.apply(chain[10], vec![set(e, "a", Value::map([("x", num(3.0))]))])
        .unwrap();
    assert_eq!(
        all_rows(&s, merged, &x(3.0), 10).0,
        [e].into(),
        "at a merge each side's row counts"
    );
    assert_eq!(all_rows(&s, merged, &x(2.0), 10).0, [e].into());
}

pub fn ordered_lists_place_after_rank_and_select_under_branching<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let schema = Schema {
        version: 1,
        reads: None,
        indexes: vec![Index::List {
            list: path(&["in"]),
            after: path(&["after"]),
        }],
    };
    s.declare(
        "l",
        Decl {
            retention: Retention::Full,
            schema: Some(schema),
        },
    )
    .unwrap();
    let place = |after: Option<EntityId>| {
        let mut m = vec![("in", Value::str("L"))];
        if let Some(a) = after {
            m.push(("after", a.value()));
        }
        Value::map(m)
    };
    let es: Vec<EntityId> = (0..200).map(|_| s.entity().unwrap()).collect();
    let mut want: Vec<EntityId> = Vec::new();
    let mut rng = random::Rng(7);
    for e in &es {
        let at = rng.below(want.len() as u64 + 1) as usize;
        let after = if at == 0 { None } else { Some(want[at - 1]) };
        s.apply(root, vec![set(*e, "l", place(after))]).unwrap();
        want.insert(at, *e);
    }
    let key = Value::str("L");
    assert_eq!(s.count(root, "l", &key).unwrap(), 200);
    assert_eq!(s.list(root, "l", &key, 0, 1000).unwrap(), want);
    assert_eq!(s.list(root, "l", &key, 150, 3).unwrap(), want[150..153].to_vec());
    for i in [0, 17, 199] {
        assert_eq!(s.rank(root, "l", &key, want[i]).unwrap(), Some(i));
    }
    let branch = s.node(&[root]).unwrap();
    let moved = want[10];
    s.apply(branch, vec![set(moved, "l", place(None))]).unwrap();
    s.apply(branch, vec![Change::Delete { entity: want[20] }]).unwrap();
    let mut there = want.clone();
    there.retain(|e| *e != moved && *e != want[20]);
    there.insert(0, moved);
    assert_eq!(s.list(branch, "l", &key, 0, 1000).unwrap(), there);
    assert_eq!(s.count(branch, "l", &key).unwrap(), 199);
    assert_eq!(s.rank(branch, "l", &key, want[30]).unwrap(), Some(29));
    assert_eq!(s.list(branch, "l", &key, 28, 3).unwrap(), there[28..31].to_vec());
    assert_eq!(
        s.list(root, "l", &key, 0, 1000).unwrap(),
        want,
        "the base is untouched by the branch"
    );
    let last = s.entity().unwrap();
    s.apply(root, vec![set(last, "l", place(Some(EntityId(9_999_999))))])
        .unwrap();
    assert_eq!(
        s.rank(root, "l", &key, last).unwrap(),
        Some(200),
        "after an entity not in the list: last"
    );
    assert!(matches!(s.list(root, "nolist", &key, 0, 1), Err(Error::Invalid(_))));
}

pub fn watches_report_from_a_position_on<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let e = s.entity().unwrap();
    let start = s.position();
    let p1 = s.apply(root, vec![set(e, "a", num(1.0))]).unwrap().start;
    let child = s.node(&[root]).unwrap();
    let other = s.entity().unwrap();
    s.apply(child, vec![set(e, "a", num(9.0))]).unwrap();
    s.apply(root, vec![set(other, "a", num(2.0))]).unwrap();
    let w = s
        .watch(
            vec![Range::Component {
                node: root,
                entity: e,
                component: "a".into(),
            }],
            start,
        )
        .unwrap();
    let evs = s.events(w).unwrap();
    assert_eq!(
        evs.iter().map(|x| x.position).collect::<Vec<_>>(),
        vec![p1],
        "only what reaches the node"
    );
    let has = Cond::Cmp(Field::at("a", &[]), Ordering::Ge, num(2.0));
    let q = s
        .watch(
            vec![Range::Query { node: root, cond: has }, Range::Children { node: root }],
            s.position(),
        )
        .unwrap();
    s.apply(root, vec![set(e, "a", num(5.0))]).unwrap();
    s.apply(root, vec![set(e, "a", num(6.0))]).unwrap();
    s.apply(root, vec![set(other, "a", num(0.0))]).unwrap();
    s.node(&[root]).unwrap();
    let kinds: Vec<(usize, Option<EntityId>, EventKind)> = s
        .events(q)
        .unwrap()
        .into_iter()
        .map(|x| (x.range, x.entity, x.kind))
        .collect();
    assert_eq!(
        kinds,
        vec![
            (0, Some(e), EventKind::Entered),
            (0, Some(e), EventKind::Changed),
            (0, Some(other), EventKind::Left),
            (1, None, EventKind::Changed),
        ]
    );
    assert_eq!(s.events(q).unwrap(), vec![], "each event once");
    s.unwatch(q).unwrap();
    assert_eq!(s.events(q), Err(Error::NotFound));
}

pub fn reads_as_of_a_past_position_see_the_store_as_it_was<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let e = s.entity().unwrap();
    let p1 = s.apply(root, vec![set(e, "a", num(1.0))]).unwrap().start;
    let child = s.node(&[root]).unwrap();
    s.apply(root, vec![set(e, "a", num(2.0))]).unwrap();
    s.apply(root, vec![Change::Revert { position: p1 }]).unwrap();
    let then = s.at(p1).unwrap();
    assert_eq!(then.position(), p1);
    assert_eq!(then.get(root, e, "a").unwrap(), one(num(1.0)));
    assert_eq!(
        then.history(root, e, "a", None, 10).unwrap().len(),
        1,
        "later changes aren't there yet"
    );
    assert!(
        !then.history(root, e, "a", None, 10).unwrap()[0].reverted,
        "nor the revert"
    );
    assert_eq!(
        then.get(child, e, "a"),
        Err(Error::NotFound),
        "a node made later isn't there"
    );
    assert_eq!(then.children(root, None, 10).unwrap(), vec![]);
    assert_eq!(
        all_rows(&then, root, &Cond::Eq(Field::at("a", &[]), num(1.0)), 5).0,
        [e].into()
    );
    assert_eq!(
        then.apply(root, vec![set(e, "a", num(3.0))]),
        Err(Error::Denied),
        "the past isn't written"
    );
    assert!(matches!(s.at(Position(s.position().0 + 1)), Err(Error::Invalid(_))));
    assert_eq!(s.get(root, e, "a").unwrap(), one(num(2.0)));
}

pub fn a_tracked_read_returns_the_ranges_it_read<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let e = s.entity().unwrap();
    s.apply(root, vec![set(e, "a", num(1.0))]).unwrap();
    let t = s.tracking();
    let cond = Cond::Has("a".into());
    t.get(root, e, "a").unwrap();
    t.query(root, &cond, &[], None, 10).unwrap();
    t.get(root, e, "a").unwrap();
    let ranges = t.ranges();
    assert_eq!(
        ranges,
        vec![
            Range::Component {
                node: root,
                entity: e,
                component: "a".into()
            },
            Range::Query { node: root, cond }
        ]
    );
    assert_eq!(t.ranges(), vec![], "taken once");
    assert_eq!(s.ranges(), vec![], "an untracked handle records nothing");
    let w = s.watch(ranges, s.position()).unwrap();
    s.apply(root, vec![set(e, "a", num(2.0))]).unwrap();
    let evs = s.events(w).unwrap();
    assert_eq!(evs.iter().map(|x| x.range).collect::<Vec<_>>(), vec![0, 1]);
}

pub fn blobs_and_holds_live_while_a_kept_value_names_them_or_a_lease_lasts<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let e = s.entity().unwrap();
    let a = s.put_blob(b"kept by a value", Time(1)).unwrap();
    let b = s.put_blob(b"kept by a lease", Time(10)).unwrap();
    assert_eq!(
        s.put_blob(b"kept by a value", Time(1)).unwrap(),
        a,
        "bytes are stored once by hash"
    );
    s.apply(
        root,
        vec![set(e, "a", rules::blob_value(a)), set(e, "b", rules::blob_value(b))],
    )
    .unwrap();
    s.apply(root, vec![set(e, "a", num(0.0))]).unwrap();
    s.expire(Time(20)).unwrap();
    let first = s.history(root, e, "a", None, 10).unwrap().last().unwrap().position;
    assert!(s.blob(root, e, "b", b).unwrap().is_some(), "a current value keeps it");
    s.squash(root, e, "a", first, s.position()).unwrap();
    assert_eq!(s.history(root, e, "a", None, 10).unwrap().len(), 1);
    s.apply(root, vec![set(e, "a", rules::blob_value(a))]).unwrap();
    assert_eq!(
        s.blob(root, e, "a", a).unwrap(),
        None,
        "once no kept value named it, it was deleted"
    );
    let leased = s.put_blob(b"leased only", Time(30)).unwrap();
    s.expire(Time(25)).unwrap();
    s.apply(root, vec![set(e, "c", rules::blob_value(leased))]).unwrap();
    assert_eq!(&*s.blob(root, e, "c", leased).unwrap().unwrap(), b"leased only");
    assert_eq!(
        s.blob(root, e, "a", leased).unwrap(),
        None,
        "a blob is read through a value naming it"
    );

    let kind = "provider.upload";
    let named = s.hold(kind, Value::str("file-1"), Time(26)).unwrap();
    let unnamed = s.hold(kind, Value::str("file-2"), Time(40)).unwrap();
    s.apply(root, vec![set(e, "h", rules::hold_value(named))]).unwrap();
    s.keep(Kept::Hold(unnamed), Time(50)).unwrap();
    s.expire(Time(45)).unwrap();
    assert_eq!(s.releases(kind).unwrap(), vec![]);
    s.expire(Time(50)).unwrap();
    assert_eq!(s.releases(kind).unwrap(), vec![(unnamed, Value::str("file-2"))]);
    s.released(kind, unnamed).unwrap();
    assert_eq!(s.releases(kind).unwrap(), vec![]);
    s.purge(Purge::Entity(e)).unwrap();
    assert_eq!(s.releases(kind).unwrap(), vec![(named, Value::str("file-1"))]);
}

pub fn a_scope_reaches_only_what_it_covers<S: Store>(open: Open<S>) {
    let (s, _) = setup(open);
    let root = s.node(&[]).unwrap();
    let mine = s.node(&[root]).unwrap();
    let theirs = s.node(&[root]).unwrap();
    let e = s.entity().unwrap();
    let secret = s.entity().unwrap();
    s.apply(
        root,
        vec![
            set(e, "app.a", num(1.0)),
            set(e, "other", num(2.0)),
            set(e, "tag", num(1.0)),
        ],
    )
    .unwrap();
    s.apply(root, vec![set(secret, "app.a", num(3.0))]).unwrap();
    let n = s
        .narrow(Narrow {
            nodes: Some(vec![mine]),
            components: Some(vec!["app".into(), "tag".into()]),
            entities: Some(Cond::Has("tag".into())),
            rights: Some(Rights::READ | Rights::WRITE),
        })
        .unwrap();
    assert_eq!(
        n.get(theirs, e, "app.a"),
        Err(Error::NotFound),
        "a node outside reaches nothing"
    );
    assert_eq!(n.get(root, e, "app.a"), Err(Error::NotFound), "nor a node above");
    assert_eq!(
        n.get(mine, e, "app.a").unwrap(),
        one(num(1.0)),
        "under it, a covered name reaches"
    );
    assert_eq!(n.get(mine, e, "other").unwrap(), Got::Absent);
    assert_eq!(n.components(mine, e).unwrap().len(), 2);
    assert_eq!(
        n.get(mine, secret, "app.a").unwrap(),
        Got::Absent,
        "an entity outside its condition"
    );
    assert_eq!(
        n.apply(mine, vec![set(secret, "app.a", num(0.0))]),
        Err(Error::NotFound)
    );
    assert_eq!(n.apply(mine, vec![set(e, "other", num(0.0))]), Err(Error::NotFound));
    assert_eq!(n.apply(mine, vec![Change::Delete { entity: e }]), Err(Error::Denied));
    assert_eq!(
        n.query(mine, &Cond::Has("other".into()), &[], None, 10),
        Err(Error::NotFound)
    );
    assert_eq!(all_rows(&n, mine, &Cond::Has("app.a".into()), 10).0, [e].into());
    assert_eq!(n.node(&[]), Err(Error::Denied), "a new root needs every node");
    assert_eq!(n.declare("app.a", Decl::default()), Err(Error::Denied));
    assert_eq!(n.purge(Purge::Entity(e)), Err(Error::Denied));
    assert_eq!(n.expire(Time(1)), Err(Error::Denied));
    let wider = Narrow {
        components: Some(vec!["other".into()]),
        ..Default::default()
    };
    assert_eq!(n.narrow(wider).err(), Some(Error::Denied), "a scope can't widen");
    assert_eq!(
        n.narrow(Narrow {
            rights: Some(Rights::ALL),
            ..Default::default()
        })
        .err(),
        Some(Error::Denied)
    );
    let fresh = n.entity().unwrap();
    n.apply(mine, vec![set(fresh, "tag", num(1.0)), set(fresh, "app.b", num(4.0))])
        .unwrap();
    assert_eq!(
        n.get(mine, fresh, "app.b").unwrap(),
        one(num(4.0)),
        "a handle fills what it makes"
    );
    let unmade = EntityId(fresh.0 + 1000);
    assert_eq!(
        n.apply(mine, vec![set(unmade, "tag", num(1.0))]),
        Err(Error::NotFound),
        "an id never made"
    );
    let read = n
        .narrow(Narrow {
            rights: Some(Rights::READ),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(read.apply(mine, vec![set(e, "tag", num(2.0))]), Err(Error::Denied));
    let w = n
        .watch(vec![Range::Entity { node: mine, entity: e }], n.position())
        .unwrap();
    assert_eq!(
        read.events(w),
        Err(Error::NotFound),
        "a watch is read through the handle that made it"
    );
    assert_eq!(
        n.watch(
            vec![Range::Entity {
                node: theirs,
                entity: e
            }],
            n.position()
        ),
        Err(Error::NotFound)
    );
    assert_eq!(n.hold("elsewhere", Value::Nil, Time(0)), Err(Error::NotFound));
}

/// Makes a `#[test]` of every case for the store `open` makes, and of the random operations against the reference
/// (seeds from `ST_STORE_SEED`, or `ST_STORE_SEEDS` from `ST_STORE_BASE`; `ST_STORE_STEPS` each).
#[macro_export]
macro_rules! store_suite {
    ($open:expr) => {
        $crate::store_suite!(@cases $open;
            a_value_holds_at_its_node_and_under_it_on_that_branch_only,
            merged_branches_that_disagree_read_as_every_side_until_a_change_settles_it,
            changes_to_different_fields_merge_and_a_conflict_is_per_field,
            a_write_is_applied_all_or_none,
            results_are_kept_and_reads_run_no_change_function,
            a_revert_re_runs_the_changes_after_it,
            a_revert_that_would_make_a_later_change_fail_is_refused,
            a_squash_makes_a_run_one_change_and_changes_no_read,
            a_component_keeps_full_history_its_current_value_or_an_expiring_one,
            a_delete_is_a_change_that_can_be_undone,
            a_purge_removes_the_bytes_and_leaves_no_record,
            a_schema_reads_old_shapes_into_the_current_one,
            a_declaration_that_changes_indexes_makes_them_again_in_steps,
            every_index_kind_and_a_module_operator_answer_queries,
            a_query_no_index_serves_builds_one_in_bounded_steps_and_answers_once_it_is_current,
            a_built_index_is_kept_current_on_later_writes_and_branches,
            built_indexes_beyond_the_space_go_least_recently_used_first_and_come_back_when_needed,
            queries_order_by_fields_with_cursors_that_writes_between_pages_dont_move,
            index_rows_of_a_branch_are_seen_only_under_it,
            ordered_lists_place_after_rank_and_select_under_branching,
            watches_report_from_a_position_on,
            reads_as_of_a_past_position_see_the_store_as_it_was,
            a_tracked_read_returns_the_ranges_it_read,
            blobs_and_holds_live_while_a_kept_value_names_them_or_a_lease_lasts,
            a_scope_reaches_only_what_it_covers
        );
        #[test]
        fn random_operations_read_as_the_reference_says() {
            let var = |name: &str| std::env::var(name).ok().and_then(|s| s.parse::<u64>().ok());
            let seeds: Vec<u64> = match var("ST_STORE_SEED") {
                Some(s) => vec![s],
                None => {
                    let base = var("ST_STORE_BASE").unwrap_or(1);
                    (base..base + var("ST_STORE_SEEDS").unwrap_or(8)).collect()
                }
            };
            for seed in seeds {
                $crate::suite::random::run(&$open, seed, var("ST_STORE_STEPS").unwrap_or(300));
            }
        }
    };
    (@cases $open:expr; $($name:ident),*) => {
        $(
            #[test]
            fn $name() {
                $crate::suite::cases::$name(&$open);
            }
        )*
    };
}
