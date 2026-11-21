//! Toy wasm components on the kernel: they reach only their imports, values cross by the component's types,
//! fuel stops runaway code, memory past the install's budget fails the instance, and deterministic calls see
//! none of an earlier call's state.

mod common;

use st_core_kernel::kernel::Kernel;
use st_core_kernel::value::{Fail, Ref, Value};
use st_core_kernel::wasm::Wasm;

use common::Log;

fn install(k: &Kernel, wat: &str, refs: Value, budget: Option<Ref>) -> Result<Ref, Fail> {
    let p = k.install(&Wasm::new(), wat.as_bytes(), refs, budget);
    k.block_on(&p).expect("install settles").map(|v| v.as_ref().unwrap())
}

const TOY: &str = r#"(component
  (import "log" (instance $log
    (export "write" (func (param "x" f64) (result f64)))
    (export "read" (func (param "s" string) (result string)))))
  (import "flaky" (instance $flaky
    (export "write" (func (param "x" f64) (result (result f64 (error string)))))))
  (core module $Mem
    (memory (export "memory") 1)
    (global $next (mut i32) (i32.const 64))
    (func (export "realloc") (param i32 i32 i32 i32) (result i32) (local $r i32)
      (local.set $r (i32.and (i32.add (global.get $next) (i32.sub (local.get 2) (i32.const 1)))
                             (i32.sub (i32.const 0) (local.get 2))))
      (global.set $next (i32.add (local.get $r) (local.get 3)))
      (local.get $r)))
  (core instance $mem (instantiate $Mem))
  (core func $write (canon lower (func $log "write")))
  (core func $read (canon lower (func $log "read") (memory (core memory $mem "memory")) (realloc (core func $mem "realloc"))))
  (core func $try (canon lower (func $flaky "write") (memory (core memory $mem "memory")) (realloc (core func $mem "realloc"))))
  (core module $Main
    (import "mem" "memory" (memory 1))
    (import "log" "write" (func $write (param f64) (result f64)))
    (import "log" "read" (func $read (param i32 i32 i32)))
    (import "flaky" "write" (func $try (param f64 i32)))
    (func (export "attempt") (param f64) (result i32) (call $try (local.get 0) (i32.const 32)) (i32.const 32))
    (global $n (mut i32) (i32.const 0))
    (func (export "bump") (result i32)
      (global.set $n (i32.add (global.get $n) (i32.const 1)))
      (global.get $n))
    (func (export "tell") (param f64) (result f64) (call $write (local.get 0)))
    (func (export "relay") (param i32 i32) (result i32) (call $read (local.get 0) (local.get 1) (i32.const 0)) (i32.const 0))
    (func (export "maybe") (param i32) (result i32)
      (i32.store8 (i32.const 16) (i32.ne (local.get 0) (i32.const 0)))
      (i32.store (i32.const 20) (local.get 0))
      (i32.const 16))
    (func (export "size") (param i32 i32) (result i32) (local.get 1))
    (func (export "spin") (loop $l (br $l)))
    (func (export "grow") (param i32) (result i32) (memory.grow (local.get 0))))
  (core instance $main (instantiate $Main
    (with "mem" (instance $mem))
    (with "log" (instance (export "write" (func $write)) (export "read" (func $read))))
    (with "flaky" (instance (export "write" (func $try))))))
  (func (export "attempt") (param "x" f64) (result (result f64 (error string)))
    (canon lift (core func $main "attempt") (memory (core memory $mem "memory"))))
  (func (export "bump") (result u32) (canon lift (core func $main "bump")))
  (func (export "tell") (param "x" f64) (result f64) (canon lift (core func $main "tell")))
  (func (export "relay") (param "s" string) (result string)
    (canon lift (core func $main "relay") (memory (core memory $mem "memory")) (realloc (core func $mem "realloc"))))
  (func (export "maybe") (param "x" u32) (result (option u32)) (canon lift (core func $main "maybe") (memory (core memory $mem "memory"))))
  (func (export "size") (param "b" (list u8)) (result u32)
    (canon lift (core func $main "size") (memory (core memory $mem "memory")) (realloc (core func $mem "realloc"))))
  (func (export "spin") (canon lift (core func $main "spin")))
  (func (export "grow") (param "n" u32) (result s32) (canon lift (core func $main "grow"))))"#;

#[test]
fn values_cross_by_the_components_types() {
    let k = Kernel::new(1);
    let log = Log::new();
    let r = k.host(log.clone());
    let (flaky, revoker) = k.revocable(r);
    let m = install(
        &k,
        TOY,
        Value::map([("log", Value::Ref(r)), ("flaky", Value::Ref(flaky))]),
        None,
    )
    .unwrap();
    let call = |method: &str, args: Vec<Value>| {
        let p = k.call(m, method, args, None);
        k.block_on(&p).unwrap()
    };
    assert_eq!(call("tell", vec![Value::Num(7.0)]), Ok(Value::Num(7.0)));
    assert_eq!(call("relay", vec![Value::str("héllo")]), Ok(Value::str("héllo")));
    assert_eq!(call("maybe", vec![Value::Num(5.0)]), Ok(Value::Num(5.0)));
    assert_eq!(call("maybe", vec![Value::Num(0.0)]), Ok(Value::Nil));
    assert_eq!(
        call("size", vec![Value::Bytes(vec![1, 2, 3].into())]),
        Ok(Value::Num(3.0))
    );
    assert!(
        matches!(call("tell", vec![Value::str("x")]), Err(Fail::Error(_))),
        "a value that doesn't fit is refused"
    );
    assert!(matches!(call("maybe", vec![Value::Num(-1.0)]), Err(Fail::Error(_))));
    assert_eq!(
        call("attempt", vec![Value::Num(2.0)]),
        Ok(Value::map([("ok", Value::Num(2.0))]))
    );
    revoker.revoke();
    assert_eq!(
        call("attempt", vec![Value::Num(3.0)]),
        Ok(Value::map([("err", Value::str("revoked"))])),
        "a failed call reaches the component as a result's err"
    );
    assert_eq!(call("bump", vec![]), Ok(Value::Num(1.0)));
    assert_eq!(log.entries(), vec!["write 7", "read \"héllo\"", "write 2"]);
}

#[test]
fn an_import_it_was_not_handed_refuses_the_install() {
    let k = Kernel::new(1);
    let log = Value::map([("log", Value::Ref(k.host(Log::new())))]);
    assert!(
        matches!(install(&k, TOY, log.clone(), None), Err(Fail::Error(_))),
        "flaky isn't handed"
    );
    let refused = [
        r#"(component (import "wasi:cli/stdout@0.2.0" (instance (export "get-stdout" (func (result u32))))))"#,
        r#"(component (import "log" (func (param "x" f64))))"#,
        r#"(component (import "log" (instance (export "t" (type (sub resource))))))"#,
        r#"(module (import "refs" "log.write" (func (param f64) (result f64))))"#,
    ];
    for wat in refused {
        assert!(
            matches!(install(&k, wat, log.clone(), None), Err(Fail::Error(_))),
            "{wat}"
        );
    }
}

#[test]
fn fuel_stops_a_loop_and_spends_the_budget() {
    let k = Kernel::new(1);
    let log = k.host(Log::new());
    let m = install(
        &k,
        TOY,
        Value::map([("log", Value::Ref(log)), ("flaky", Value::Ref(log))]),
        None,
    )
    .unwrap();
    let b = k.budget(1_000_000, u64::MAX);
    let p = k.call(m, "spin", vec![], Some(b));
    assert_eq!(k.block_on(&p), Some(Err(Fail::Cancelled)));
    assert_eq!(k.budget_left(b).unwrap().0, 0);
    let p = k.call(m, "bump", vec![], None);
    assert_eq!(
        k.block_on(&p),
        Some(Err(Fail::Gone)),
        "a trap leaves a component instance unusable"
    );
}

#[test]
fn memory_past_the_install_budget_fails_the_instance() {
    let k = Kernel::new(1);
    let log = k.host(Log::new());
    let b = k.budget(u64::MAX, 6 << 16);
    let m = install(
        &k,
        TOY,
        Value::map([("log", Value::Ref(log)), ("flaky", Value::Ref(log))]),
        Some(b),
    )
    .unwrap();
    let p = k.call(m, "grow", vec![Value::Num(2.0)], None);
    assert_eq!(k.block_on(&p), Some(Ok(Value::Num(1.0))));
    let p = k.call(m, "grow", vec![Value::Num(4.0)], None);
    assert_eq!(k.block_on(&p), Some(Err(Fail::Gone)));
    let p = k.call(m, "bump", vec![], None);
    assert_eq!(k.block_on(&p), Some(Err(Fail::Gone)));
}

#[test]
fn deterministic_calls_start_from_the_component_as_loaded() {
    let k = Kernel::new(1);
    let log = k.host(Log::new());
    let m = install(
        &k,
        TOY,
        Value::map([("log", Value::Ref(log)), ("flaky", Value::Ref(log))]),
        None,
    )
    .unwrap();
    let p = k.call(m, "bump", vec![], None);
    assert_eq!(k.block_on(&p), Some(Ok(Value::Num(1.0))));
    for _ in 0..3 {
        assert_eq!(k.call_deterministic(m, "bump", vec![], None), Ok(Value::Num(1.0)));
    }
    let b = k.budget(10_000, u64::MAX);
    assert_eq!(k.call_deterministic(m, "spin", vec![], Some(b)), Err(Fail::Cancelled));
    assert_eq!(
        k.call_deterministic(m, "bump", vec![], None),
        Ok(Value::Num(1.0)),
        "a fresh instance per call"
    );
    assert_eq!(
        k.call_deterministic(m, "relay", vec![Value::str("r")], None),
        Ok(Value::str("r")),
        "a pure read reaches through"
    );
    assert!(matches!(
        k.call_deterministic(m, "tell", vec![Value::Num(1.0)], None),
        Err(Fail::Error(_))
    ));
}
