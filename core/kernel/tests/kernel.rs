//! The kernel's own guarantees, on toy modules: calls through one reference arrive in order, a seed fixes the
//! interleaving, cancelling a task cancels everything under it, and calls fail with gone, cancelled or revoked.

mod common;

use std::rc::Rc;

use st_core_kernel::js::Js;
use st_core_kernel::kernel::Kernel;
use st_core_kernel::value::{Fail, Ref, Value};

use common::Log;

fn install(k: &Kernel, src: &str, refs: Value) -> Ref {
    let p = k.install(&Js, src.as_bytes(), refs, None);
    k.block_on(&p).unwrap().unwrap().as_ref().unwrap()
}

/// Two tasks each make four calls through their own reference to one log; returns what the log saw.
fn interleaving(seed: u64) -> Vec<String> {
    let k = Kernel::new(seed);
    let log = Log::new();
    let r = k.host(log.clone());
    let (a, _) = k.revocable(r);
    let (b, _) = k.revocable(r);
    let src = r#"
      return {
        async run(name) {
          const r = name === "a" ? refs.a : refs.b;
          await Promise.all([0, 1, 2, 3].map(i => r.wait(name + i)));
          for (const i of [0, 1, 2, 3]) await r.wait(name + "+" + i);
        },
      }"#;
    let m = install(&k, src, Value::map([("a", Value::Ref(a)), ("b", Value::Ref(b))]));
    let pa = k.call(m, "run", vec![Value::str("a")], None);
    let pb = k.call(m, "run", vec![Value::str("b")], None);
    k.run();
    assert_eq!(pa.result(), Some(Ok(Value::Nil)));
    assert_eq!(pb.result(), Some(Ok(Value::Nil)));
    log.entries()
}

#[test]
fn a_seed_fixes_the_interleaving_and_one_reference_keeps_its_order() {
    let mut seen = std::collections::BTreeSet::new();
    for seed in 0..32 {
        let run = interleaving(seed);
        assert_eq!(run, interleaving(seed), "seed {seed} replays");
        for name in ["a", "b"] {
            let mine: Vec<&String> = run.iter().filter(|e| e.contains(&format!("\"{name}"))).collect();
            let expected: Vec<String> = (0..4)
                .map(|i| format!("wait \"{name}{i}\""))
                .chain((0..4).map(|i| format!("wait \"{name}+{i}\"")))
                .collect();
            assert_eq!(
                mine,
                expected.iter().collect::<Vec<_>>(),
                "seed {seed}: calls through {name} arrive in order"
            );
        }
        seen.insert(run);
    }
    assert!(seen.len() > 1, "different seeds interleave differently");
}

#[test]
fn cancelling_a_task_cancels_everything_under_it() {
    let k = Kernel::new(7);
    let log = Log::new();
    let r = k.host(log.clone());
    let inner = install(
        &k,
        "return { async deep() { return await refs.log.hang() } }",
        Value::map([("log", Value::Ref(r))]),
    );
    let src = r#"
      return {
        async fan() {
          return await Promise.all([refs.inner.deep(), refs.inner.deep(), refs.log.hang(), refs.log.wait(1).then(() => refs.log.hang())]);
        },
      }"#;
    let outer = install(
        &k,
        src,
        Value::map([("inner", Value::Ref(inner)), ("log", Value::Ref(r))]),
    );
    let p = k.call(outer, "fan", vec![], None);
    k.run();
    assert_eq!(p.result(), None);
    assert!(
        k.live_tasks() >= 6,
        "the fan, its four calls, and the inner calls are running"
    );
    k.cancel(&p);
    assert_eq!(p.result(), Some(Err(Fail::Cancelled)));
    k.run();
    assert_eq!(k.live_tasks(), 0, "nothing under the cancelled task is left");
    let q = k.call(inner, "deep", vec![], None);
    k.run();
    assert_eq!(q.result(), None, "the callee instance is still there");
}

#[test]
fn a_spent_budget_stops_every_task_charged_to_it() {
    let k = Kernel::new(3);
    let log = Log::new();
    let r = k.host(log.clone());
    let src = r#"
      return {
        busy() { for (let i = 0; i < 1e12; i++) {} },
        async idle() { await refs.log.hang() },
      }"#;
    let m = install(&k, src, Value::map([("log", Value::Ref(r))]));
    let b = k.budget(30_000_000, u64::MAX);
    let idle = k.call(m, "idle", vec![], Some(b));
    let busy = k.call(m, "busy", vec![], Some(b));
    let other = k.call(m, "idle", vec![], None);
    k.run();
    assert_eq!(
        idle.result(),
        Some(Err(Fail::Cancelled)),
        "a waiting task under the spent budget stops too"
    );
    assert_eq!(busy.result(), Some(Err(Fail::Cancelled)));
    assert_eq!(other.result(), None, "a task under another budget runs on");
}

#[test]
fn calls_fail_with_revoked_and_gone() {
    let k = Kernel::new(1);
    let log = Log::new();
    let r = k.host(log.clone());
    let (fwd, revoker) = k.revocable(r);
    let m = install(
        &k,
        "return { async tell(x) { return await refs.log.write(x) } }",
        Value::map([("log", Value::Ref(fwd))]),
    );
    let p = k.call(m, "tell", vec![Value::Num(1.0)], None);
    assert_eq!(k.block_on(&p), Some(Ok(Value::Num(1.0))));
    revoker.revoke();
    let p = k.call(m, "tell", vec![Value::Num(2.0)], None);
    assert_eq!(k.block_on(&p), Some(Err(Fail::Error(Value::str("revoked")))));
    let p = k.call(fwd, "write", vec![], None);
    assert_eq!(k.block_on(&p), Some(Err(Fail::Revoked)));
    k.uninstall(m);
    let p = k.call(m, "tell", vec![Value::Num(3.0)], None);
    assert_eq!(k.block_on(&p), Some(Err(Fail::Gone)));
    assert_eq!(log.entries(), vec!["write 1"]);
    let _: Rc<Log> = log;
}

const CALLER: &str = r#"
  local refs = ...
  return {
    via = function(m, n) return refs.callee[m](refs.callee, n) end,
    shapes = function()
      local r = refs.callee:echo({ list = { 1, 2, "x", true }, text = "héllo", bytes = "\255\0", nested = { deep = { 3 } } })
      local ok, err = pcall(function() return refs.callee:echo(function() end) end)
      local ok2, err2 = pcall(function() return refs.callee:echo({ [{}] = 1 }) end)
      return { r, ok, err, ok2, err2, refs.callee:echo(refs.callee) == refs.callee }
    end,
  }
"#;

const CALLEE: &str = r#"
  local refs = ...
  return {
    spin = function() while true do end end,
    echo = function(x) return x end,
    work = function(n) local s = 0 for i = 1, n do s = s + i end local j = 0 while j < n do j = j + 1 end return s end,
    later = function(n) refs.log:wait(n) return refs.log:hang() end,
  }
"#;

fn lua_pair(k: &Kernel, callee_budget: Option<Ref>) -> (Ref, Ref) {
    let log = k.host(Log::new());
    let install = |src: &str, refs: Value, budget| {
        let p = k.install(&st_core_kernel::lua::Lua, src.as_bytes(), refs, budget);
        k.block_on(&p).unwrap().unwrap().as_ref().unwrap()
    };
    let callee = install(CALLEE, Value::map([("log", Value::Ref(log))]), callee_budget);
    let caller = install(CALLER, Value::map([("callee", Value::Ref(callee))]), None);
    (caller, callee)
}

#[test]
fn a_direct_call_runs_on_its_callers_budget() {
    let k = Kernel::new(2);
    let (caller, callee) = lua_pair(&k, None);
    let b = k.budget(5_000_000, u64::MAX);
    let p = k.call(caller, "via", vec![Value::str("spin"), Value::Nil], Some(b));
    assert_eq!(k.block_on(&p), Some(Err(Fail::Cancelled)));
    assert_eq!(k.budget_left(b).unwrap().0, 0);
    let p = k.call(callee, "work", vec![Value::Num(3.0)], None);
    assert_eq!(
        k.block_on(&p),
        Some(Ok(Value::Num(6.0))),
        "the callee outlives the stop"
    );

    // The fuel a direct call spends is the same whether the callee runs on the caller's counter or, having a
    // budget of its own, settles its own.
    let spent = |k: &Kernel, caller: Ref| {
        let b = k.budget(10_000_000, u64::MAX);
        let p = k.call(caller, "via", vec![Value::str("work"), Value::Num(1000.0)], Some(b));
        assert_eq!(k.block_on(&p), Some(Ok(Value::Num(500500.0))));
        10_000_000 - k.budget_left(b).unwrap().0
    };
    let k2 = Kernel::new(2);
    let own = k2.budget(u64::MAX - 1, u64::MAX);
    let (caller2, _) = lua_pair(&k2, Some(own));
    assert_eq!(spent(&k, caller), spent(&k2, caller2));
}

#[test]
fn values_copied_between_lua_states_match_values_read_and_pushed() {
    let k = Kernel::new(2);
    let (caller, _) = lua_pair(&k, None);
    let p = k.call(caller, "shapes", vec![], None);
    let got = k.block_on(&p).unwrap().unwrap();
    let expected = Value::list(vec![
        Value::map([
            ("bytes", Value::Bytes(vec![255, 0].into())),
            (
                "list",
                Value::list(vec![
                    Value::Num(1.0),
                    Value::Num(2.0),
                    Value::str("x"),
                    Value::Bool(true),
                ]),
            ),
            ("nested", Value::map([("deep", Value::list(vec![Value::Num(3.0)]))])),
            ("text", Value::str("héllo")),
        ]),
        Value::Bool(false),
        Value::str("a function is not plain data"),
        Value::Bool(false),
        Value::str("a table that isn't a list is keyed by strings"),
        Value::Bool(true),
    ]);
    assert_eq!(got, expected);
}

#[test]
fn a_direct_callee_that_waits_becomes_a_task_under_its_caller() {
    let k = Kernel::new(4);
    let (caller, _) = lua_pair(&k, None);
    let p = k.call(caller, "via", vec![Value::str("later"), Value::Num(1.0)], None);
    k.run();
    assert_eq!(p.result(), None);
    assert!(
        k.live_tasks() >= 3,
        "the call, the callee become a task, and its hanging call"
    );
    k.cancel(&p);
    k.run();
    assert_eq!(p.result(), Some(Err(Fail::Cancelled)));
    assert_eq!(
        k.live_tasks(),
        0,
        "cancelling the caller reached the callee's waiting call"
    );
}
