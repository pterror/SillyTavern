//! Toy JavaScript modules on the kernel: they reach only what they were handed, the watchdog stops runaway
//! code, memory past the install's budget fails the instance, and deterministic calls start from nothing.

mod common;

use st_core_kernel::js::Js;
use st_core_kernel::kernel::Kernel;
use st_core_kernel::value::{Fail, Ref, Value};

use common::Log;

fn install(k: &Kernel, src: &str, refs: Value, budget: Option<Ref>) -> Result<Ref, Fail> {
    let p = k.install(&Js, src.as_bytes(), refs, budget);
    k.block_on(&p).expect("install settles").map(|v| v.as_ref().unwrap())
}

fn call(k: &Kernel, m: Ref, method: &str, args: Vec<Value>) -> Result<Value, Fail> {
    let p = k.call(m, method, args, None);
    k.block_on(&p).expect("call settles")
}

fn with_log(k: &Kernel) -> (std::rc::Rc<Log>, Value) {
    let log = Log::new();
    let r = k.host(log.clone());
    (log, Value::map([("log", Value::Ref(r))]))
}

#[test]
fn calls_reach_the_reference_it_was_handed() {
    let k = Kernel::new(1);
    let (log, refs) = with_log(&k);
    let m = install(
        &k,
        "return { async tell(x) { return [await refs.log.write(x), await refs.log.wait(x + 1)] } }",
        refs,
        None,
    )
    .unwrap();
    assert_eq!(
        call(&k, m, "tell", vec![Value::Num(7.0)]),
        Ok(Value::list(vec![Value::Num(7.0), Value::Num(8.0)]))
    );
    assert_eq!(log.entries(), vec!["write 7", "wait 8"]);
}

#[test]
fn the_global_scope_holds_only_the_language() {
    let k = Kernel::new(1);
    let (_, refs) = with_log(&k);
    let src = r#"
      return {
        globals() { return Object.getOwnPropertyNames(globalThis).filter(n => ["WebAssembly", "SharedArrayBuffer", "Atomics", "console", "require", "process", "Deno"].includes(n)) },
        random() { return typeof Math.random },
        now() { try { Date.now(); return "time" } catch (e) { return "no time" } },
        newDate() { try { new Date(); return "time" } catch (e) { return "no time" } },
        fixedDate() { return new Date(0).getTime() },
        realDate() { return Object.getPrototypeOf(new Date(0)).constructor === Date },
        async imports() { try { await import("fs"); return "imported" } catch (e) { return "refused" } },
        evalGlobal() { return Object.getOwnPropertyNames((0, eval)("this")).includes("WebAssembly") },
        functionGlobal() { return typeof Function("return this")().WebAssembly },
      }"#;
    let m = install(&k, src, refs, None).unwrap();
    assert_eq!(call(&k, m, "globals", vec![]), Ok(Value::list(vec![])));
    assert_eq!(call(&k, m, "random", vec![]), Ok(Value::str("undefined")));
    assert_eq!(call(&k, m, "now", vec![]), Ok(Value::str("no time")));
    assert_eq!(call(&k, m, "newDate", vec![]), Ok(Value::str("no time")));
    assert_eq!(call(&k, m, "fixedDate", vec![]), Ok(Value::Num(0.0)));
    assert_eq!(call(&k, m, "realDate", vec![]), Ok(Value::Bool(true)));
    assert_eq!(call(&k, m, "imports", vec![]), Ok(Value::str("refused")));
    assert_eq!(call(&k, m, "evalGlobal", vec![]), Ok(Value::Bool(false)));
    assert_eq!(call(&k, m, "functionGlobal", vec![]), Ok(Value::str("undefined")));
}

#[test]
fn a_reference_can_be_neither_changed_nor_forged() {
    let k = Kernel::new(1);
    let (log, refs) = with_log(&k);
    let src = r#"
      return {
        proto() { return Object.getPrototypeOf(refs.log) === null && Object.isFrozen(refs.log) },
        mutate() { try { refs.log.write = () => 1; } catch (e) {} return refs.log.write !== undefined },
        extra() { return Object.keys(refs.log).sort() },
        async forged() { return await refs.log.write({ ...refs.log }) },
        async passed() { return await refs.log.write(refs.log) },
        async getter() { return await refs.log.write({ get x() { while (true) {} } }) },
      }"#;
    let m = install(&k, src, refs.clone(), None).unwrap();
    assert_eq!(call(&k, m, "proto", vec![]), Ok(Value::Bool(true)));
    assert_eq!(call(&k, m, "mutate", vec![]), Ok(Value::Bool(true)));
    assert_eq!(
        call(&k, m, "extra", vec![]),
        Ok(Value::list(vec![
            Value::str("hang"),
            Value::str("read"),
            Value::str("wait"),
            Value::str("write")
        ]))
    );
    // A copy of a reference's methods is plain data: it carries no authority.
    assert!(matches!(call(&k, m, "forged", vec![]), Err(Fail::Error(_))));
    assert_eq!(call(&k, m, "passed", vec![]), Ok(refs.get("log").unwrap().clone()));
    assert!(
        matches!(call(&k, m, "getter", vec![]), Err(Fail::Error(_))),
        "reading a value runs none of the module's code"
    );
    assert_eq!(log.entries(), vec![format!("write {:?}", refs.get("log").unwrap())]);
}

#[test]
fn the_watchdog_stops_a_loop_and_spends_the_budget() {
    let k = Kernel::new(1);
    let (_, refs) = with_log(&k);
    let m = install(&k, "return { spin() { for (;;) {} }, async spinLater() { await refs.log.write(1); for (;;) {} }, ok() { return 1 } }", refs, None).unwrap();
    let b = k.budget(20_000_000, u64::MAX);
    let p = k.call(m, "spin", vec![], Some(b));
    assert_eq!(k.block_on(&p), Some(Err(Fail::Cancelled)));
    assert_eq!(k.budget_left(b).unwrap().0, 0);
    assert_eq!(
        call(&k, m, "ok", vec![]),
        Ok(Value::Num(1.0)),
        "a stop inside a task's own call leaves the instance"
    );
    let b = k.budget(20_000_000, u64::MAX);
    let p = k.call(m, "spinLater", vec![], Some(b));
    assert_eq!(
        k.block_on(&p),
        Some(Err(Fail::Gone)),
        "a stop while promise jobs run fails the instance"
    );
}

#[test]
fn memory_past_the_install_budget_fails_the_instance() {
    let k = Kernel::new(1);
    let (_, refs) = with_log(&k);
    let src = "return { heap() { const a = []; for (;;) a.push({ x: a.length }) }, buffer() { return new ArrayBuffer(64 << 20).byteLength }, ok() { return 1 } }";
    let b = k.budget(u64::MAX, 32 << 20);
    let m = install(&k, src, refs.clone(), Some(b)).unwrap();
    assert_eq!(call(&k, m, "ok", vec![]), Ok(Value::Num(1.0)));
    assert_eq!(call(&k, m, "buffer", vec![]), Err(Fail::Gone));
    let b = k.budget(u64::MAX, 32 << 20);
    let m = install(&k, src, refs, Some(b)).unwrap();
    assert_eq!(call(&k, m, "heap", vec![]), Err(Fail::Gone));
    assert_eq!(call(&k, m, "ok", vec![]), Err(Fail::Gone));
}

#[test]
fn deterministic_calls_start_from_nothing() {
    let k = Kernel::new(1);
    let (_, refs) = with_log(&k);
    let src = r#"
      let n = 0;
      globalThis.seen = (globalThis.seen || 0) + 1;
      return {
        bump() { return ++n + globalThis.seen * 100 },
        env() { return [typeof Date, typeof Intl, typeof WeakRef, typeof FinalizationRegistry, typeof "a".localeCompare] },
        read(x) { return refs.log.read(x) },
        write(x) { return refs.log.write(x) },
        spin() { for (;;) {} },
      }"#;
    let m = install(&k, src, refs, None).unwrap();
    assert_eq!(call(&k, m, "bump", vec![]), Ok(Value::Num(101.0)));
    for _ in 0..3 {
        assert_eq!(k.call_deterministic(m, "bump", vec![], None), Ok(Value::Num(101.0)));
    }
    let u = Value::str("undefined");
    assert_eq!(
        k.call_deterministic(m, "env", vec![], None),
        Ok(Value::list(vec![u.clone(), u.clone(), u.clone(), u.clone(), u]))
    );
    assert_eq!(
        k.call_deterministic(m, "read", vec![Value::Num(4.0)], None),
        Ok(Value::Num(8.0))
    );
    assert!(matches!(
        k.call_deterministic(m, "write", vec![Value::Num(4.0)], None),
        Err(Fail::Error(_))
    ));
    let b = k.budget(20_000_000, u64::MAX);
    assert_eq!(k.call_deterministic(m, "spin", vec![], Some(b)), Err(Fail::Cancelled));
}
