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
fn a_module_names_only_allowed_built_ins() {
    let k = Kernel::new(1);
    let (_, refs) = with_log(&k);
    let refused = [
        "return { f() { return globalThis } }",
        "return { f() { return Date.now() } }",
        "return { f() { return eval('1') } }",
        "return { f() { return Function('return this')() } }",
        "return { f() { return WebAssembly } }",
        "return { f() { console.log(1) } }",
        "return { f() { return process } }",
        "return { async f() { return await import('fs') } }",
        "Math = {}; return {}",
        "with (refs) {} return {}",
        "return { f(o) { return o.__proto__ } }",
    ];
    for src in refused {
        let p = k.install(&Js, src.as_bytes(), refs.clone(), None);
        assert!(matches!(k.block_on(&p), Some(Err(Fail::Error(_)))), "{src}");
    }
    let src = r#"
      return {
        random() { return typeof Math.random },
        codegen() { try { (() => {}).constructor("return this")(); return "ran" } catch (e) { return "refused" } },
        asyncCodegen() { try { (async () => {}).constructor("return 1"); return "ran" } catch (e) { return "refused" } },
        frozen() { try { Array.prototype.x = 1; return "changed" } catch (e) { return "frozen" } },
        syntaxFrozen() { try { Object.getPrototypeOf(function* () {}).x = 1; return "changed" } catch (e) { return "frozen" } },
        key(k) { const o = {}; try { return typeof o[k] } catch (e) { return "refused" } },
      }"#;
    let m = install(&k, src, refs, None).unwrap();
    assert_eq!(call(&k, m, "random", vec![]), Ok(Value::str("undefined")));
    assert_eq!(call(&k, m, "codegen", vec![]), Ok(Value::str("refused")));
    assert_eq!(call(&k, m, "asyncCodegen", vec![]), Ok(Value::str("refused")));
    assert_eq!(call(&k, m, "frozen", vec![]), Ok(Value::str("frozen")));
    assert_eq!(call(&k, m, "syntaxFrozen", vec![]), Ok(Value::str("frozen")));
    assert_eq!(
        call(&k, m, "key", vec![Value::str("__proto__")]),
        Ok(Value::str("refused"))
    );
    assert_eq!(
        call(&k, m, "key", vec![Value::str("toString")]),
        Ok(Value::str("function"))
    );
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
fn fuel_stops_a_loop_inside_the_tasks_own_code() {
    let k = Kernel::new(1);
    let (_, refs) = with_log(&k);
    let src = r#"
      const catchy = () => { for (;;) { try { for (;;) {} } catch (e) {} } };
      return {
        spin() { for (;;) {} },
        async spinLater() { await refs.log.write(1); for (;;) {} },
        recurse() { const f = n => (n > 0 ? f(n - 1) + f(n - 1) : 1); return f(40) },
        catchy,
        regex() { return /(a+)+$/.test("a".repeat(40) + "b") },
        ok() { return 1 },
      }"#;
    let m = install(&k, src, refs, None).unwrap();
    for f in ["spin", "spinLater", "recurse", "catchy", "regex"] {
        let b = k.budget(2_000_000, u64::MAX);
        let p = k.call(m, f, vec![], Some(b));
        assert_eq!(k.block_on(&p), Some(Err(Fail::Cancelled)), "{f}");
        assert_eq!(k.budget_left(b).unwrap().0, 0, "{f}");
        assert_eq!(
            call(&k, m, "ok", vec![]),
            Ok(Value::Num(1.0)),
            "the instance outlives {f}"
        );
    }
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
      try { Array.prototype.seen = 1 } catch (e) {}
      return {
        bump() { return ++n + ([].seen === undefined ? 100 : 0) },
        env() { return [typeof "a".localeCompare, typeof (1).toLocaleString] },
        work() { let s = 0; for (const x of [1, 2, 3]) s += x; let i = 0; while (i < 100) i++; return s + i },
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
        Ok(Value::list(vec![u.clone(), u]))
    );
    let spent = |k: &Kernel, m: Ref| {
        let b = k.budget(1_000_000, u64::MAX);
        assert_eq!(k.call_deterministic(m, "work", vec![], Some(b)), Ok(Value::Num(106.0)));
        1_000_000 - k.budget_left(b).unwrap().0
    };
    let k2 = Kernel::new(9);
    let (_, refs2) = with_log(&k2);
    let m2 = install(&k2, src, refs2, None).unwrap();
    assert_eq!(
        spent(&k, m),
        spent(&k2, m2),
        "fuel is counted in source units, so it replays"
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
