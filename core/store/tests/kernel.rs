//! The store's functions as toy modules on the kernel: change functions in Lua, a computed key and a condition
//! operator (which the store builds an index of) in JavaScript, each run in deterministic mode under a budget, reached by the durable ids the store
//! keeps.

use std::collections::HashMap;
use std::rc::Rc;

use st_core_kernel::js::Js;
use st_core_kernel::kernel::Kernel;
use st_core_kernel::lua::Lua;
use st_core_kernel::runtime::Runtime;
use st_core_kernel::value::{Fail, Outcome, Ref};
use st_core_store::model::ModelStore;
use st_core_store::*;

const LUA: &str = r#"
  local M = {}
  function M.add(old, arg) return (old or 0) + arg end
  function M.append(old, arg)
    local out = {}
    for i, v in ipairs(old or {}) do out[i] = v end
    out[#out + 1] = arg
    return out
  end
  function M.pick(old, arg, sides) if sides then return sides[arg + 1] end return old end
  function M.boom() error("boom") end
  function M.spin() local x = 0 while true do x = x + 1 end end
  return M
"#;

const JS: &str = r#"
  return {
    twice(v) { return v.x * 2 },
    multiple(v, d) { return v.x % d === 0 },
  }"#;

/// Resolves a function id `runtime:export` to the export of the module installed for that runtime, and runs it
/// in deterministic mode on a budget of its own.
struct KernelRun {
    k: Kernel,
    modules: HashMap<&'static str, Ref>,
    fuel: u64,
}

impl KernelRun {
    fn new(fuel: u64) -> Rc<KernelRun> {
        let k = Kernel::new(1);
        let mut modules = HashMap::new();
        for (name, rt, src) in [("lua", &Lua as &dyn Runtime, LUA), ("js", &Js, JS)] {
            let p = k.install(rt, src.as_bytes(), Value::map([]), None);
            modules.insert(name, k.block_on(&p).unwrap().unwrap().as_ref().unwrap());
        }
        Rc::new(KernelRun { k, modules, fuel })
    }
}

impl Run for KernelRun {
    fn run(&self, func: &Func, args: &[Value]) -> Outcome {
        let id = std::str::from_utf8(&func.0).map_err(|_| Fail::msg("not a function id"))?;
        let (module, export) = id.split_once(':').ok_or_else(|| Fail::msg("not a function id"))?;
        let r = *self.modules.get(module).ok_or(Fail::Gone)?;
        let budget = self.k.budget(self.fuel, u64::MAX);
        self.k.call_deterministic(r, export, args.to_vec(), Some(budget))
    }
}

fn write(e: EntityId, c: &str, func: &str, arg: Value) -> Change {
    Change::Write {
        entity: e,
        component: c.into(),
        field: path(&[]),
        func: Func::new(func),
        arg,
        expires: None,
    }
}

#[test]
fn lua_change_functions_write_revert_and_settle_merges() {
    let s = ModelStore::new(KernelRun::new(1_000_000));
    let root = s.node(&[]).unwrap();
    let e = s.entity().unwrap();
    let first = s
        .apply(root, vec![write(e, "n", "lua:add", Value::Num(2.0))])
        .unwrap()
        .start;
    s.apply(root, vec![write(e, "n", "lua:add", Value::Num(3.0))]).unwrap();
    assert_eq!(s.get(root, e, "n").unwrap(), Got::One(Value::Num(5.0)));
    s.apply(root, vec![Change::Revert { position: first }]).unwrap();
    assert_eq!(
        s.get(root, e, "n").unwrap(),
        Got::One(Value::Num(3.0)),
        "the later change ran again in Lua"
    );

    s.apply(root, vec![write(e, "l", "lua:append", Value::str("a"))])
        .unwrap();
    s.apply(root, vec![write(e, "l", "lua:append", Value::str("b"))])
        .unwrap();
    assert_eq!(
        s.get(root, e, "l").unwrap(),
        Got::One(Value::list(vec![Value::str("a"), Value::str("b")]))
    );

    let a = s.node(&[root]).unwrap();
    let b = s.node(&[root]).unwrap();
    s.apply(a, vec![write(e, "n", "lua:add", Value::Num(10.0))]).unwrap();
    s.apply(b, vec![write(e, "n", "lua:add", Value::Num(20.0))]).unwrap();
    let m = s.node(&[a, b]).unwrap();
    assert_eq!(
        s.get(m, e, "n").unwrap(),
        Got::Sides(vec![Value::Num(13.0), Value::Num(23.0)])
    );
    s.apply(m, vec![write(e, "n", "lua:pick", Value::Num(1.0))]).unwrap();
    assert_eq!(s.get(m, e, "n").unwrap(), Got::One(Value::Num(23.0)));
}

#[test]
fn a_module_that_raises_or_runs_out_of_budget_refuses_the_whole_write() {
    let s = ModelStore::new(KernelRun::new(100_000));
    let root = s.node(&[]).unwrap();
    let e = s.entity().unwrap();
    let ok = write(e, "n", "lua:add", Value::Num(1.0));
    assert!(matches!(
        s.apply(root, vec![ok.clone(), write(e, "m", "lua:boom", Value::Nil)]),
        Err(Error::Failed(Fail::Error(_)))
    ));
    assert_eq!(
        s.apply(root, vec![ok.clone(), write(e, "m", "lua:spin", Value::Nil)]),
        Err(Error::Failed(Fail::Cancelled))
    );
    assert_eq!(s.get(root, e, "n").unwrap(), Got::Absent);
    assert_eq!(
        s.apply(root, vec![write(e, "n", "gone:add", Value::Nil)]),
        Err(Error::Failed(Fail::Gone))
    );
    s.apply(root, vec![ok]).unwrap();
    assert_eq!(s.get(root, e, "n").unwrap(), Got::One(Value::Num(1.0)));
}

#[test]
fn a_javascript_computed_key_and_operator_answer_queries() {
    let s = ModelStore::new(KernelRun::new(1_000_000));
    let root = s.node(&[]).unwrap();
    let twice = Key::Computed(Func::new("js:twice"));
    let schema = Schema {
        version: 1,
        reads: None,
        indexes: vec![Index::Ordered(twice.clone())],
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
    for (i, e) in es.iter().enumerate() {
        let x = Change::Write {
            entity: *e,
            component: "a".into(),
            field: path(&["x"]),
            func: Func::new("lua:add"),
            arg: Value::Num(i as f64),
            expires: None,
        };
        s.apply(root, vec![x]).unwrap();
    }
    let rows = |c: Cond| loop {
        match s.query(root, &c, &[], None, 100) {
            Err(Error::NotCurrent) => while s.build(100).unwrap() {},
            r => return r.unwrap().rows,
        }
    };
    let mut got = rows(Cond::Eq(
        Field {
            component: "a".into(),
            key: twice,
        },
        Value::Num(8.0),
    ));
    got.sort();
    assert_eq!(got, vec![es[4]]);
    let op = Cond::Op {
        component: "a".into(),
        func: Func::new("js:multiple"),
        arg: Value::Num(3.0),
    };
    let mut got = rows(op);
    got.sort();
    assert_eq!(got, vec![es[0], es[3]]);
}
