//! Toy wasm modules on the kernel: they reach only their imports, fuel stops runaway code, memory past the
//! install's budget fails the instance, and deterministic calls see none of an earlier call's state.

mod common;

use st_core_kernel::kernel::Kernel;
use st_core_kernel::value::{Fail, Value};
use st_core_kernel::wasm::Wasm;

use common::Log;

fn install(
    k: &Kernel,
    wat: &str,
    refs: Value,
    budget: Option<st_core_kernel::value::Ref>,
) -> Result<st_core_kernel::value::Ref, Fail> {
    let p = k.install(&Wasm::new(), wat.as_bytes(), refs, budget);
    k.block_on(&p).expect("install settles").map(|v| v.as_ref().unwrap())
}

const COUNTER: &str = r#"(module
  (import "refs" "log.write" (func $write (param f64) (result f64)))
  (global $n (mut i32) (i32.const 0))
  (func (export "bump") (result i32)
    (global.set $n (i32.add (global.get $n) (i32.const 1)))
    (global.get $n))
  (func (export "tell") (param f64) (result f64)
    (call $write (local.get 0)))
  (func (export "spin") (loop $l (br $l)))
  (func (export "grow") (param i32) (result i32) (memory.grow (local.get 0)))
  (memory 1))"#;

#[test]
fn calls_reach_the_reference_it_was_handed() {
    let k = Kernel::new(1);
    let log = Log::new();
    let r = k.host(log.clone());
    let m = install(&k, COUNTER, Value::map([("log", Value::Ref(r))]), None).unwrap();
    let p = k.call(m, "tell", vec![Value::Num(7.0)], None);
    assert_eq!(k.block_on(&p), Some(Ok(Value::Num(7.0))));
    assert_eq!(log.entries(), vec!["write 7"]);
}

#[test]
fn an_import_it_was_not_handed_refuses_the_install() {
    let k = Kernel::new(1);
    assert!(matches!(
        install(&k, COUNTER, Value::map([]), None),
        Err(Fail::Error(_))
    ));
    let log = Value::map([("log", Value::Ref(k.host(Log::new())))]);
    let refused = [
        r#"(module (import "wasi_snapshot_preview1" "fd_write" (func (param i32 i32 i32 i32) (result i32))))"#,
        r#"(module (import "env" "memory" (memory 1)))"#,
        r#"(module (import "refs" "log" (memory 1)))"#,
        r#"(module (import "refs" "log.write" (global i32)))"#,
        r#"(module (import "refs" "log.write" (func (param externref))))"#,
        r#"(module (import "refs" "nothing.write" (func (param f64) (result f64))))"#,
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
    let m = install(&k, COUNTER, Value::map([("log", Value::Ref(log))]), None).unwrap();
    let b = k.budget(1_000_000, u64::MAX);
    let p = k.call(m, "spin", vec![], Some(b));
    assert_eq!(k.block_on(&p), Some(Err(Fail::Cancelled)));
    assert_eq!(k.budget_left(b).unwrap().0, 0);
    let p = k.call(m, "bump", vec![], None);
    assert_eq!(
        k.block_on(&p),
        Some(Ok(Value::Num(1.0))),
        "the instance outlives a stopped task"
    );
}

#[test]
fn memory_past_the_install_budget_fails_the_instance() {
    let k = Kernel::new(1);
    let log = k.host(Log::new());
    let b = k.budget(u64::MAX, 4 << 16);
    let m = install(&k, COUNTER, Value::map([("log", Value::Ref(log))]), Some(b)).unwrap();
    let p = k.call(m, "grow", vec![Value::Num(2.0)], None);
    assert_eq!(k.block_on(&p), Some(Ok(Value::Num(1.0))));
    let p = k.call(m, "grow", vec![Value::Num(2.0)], None);
    assert_eq!(k.block_on(&p), Some(Err(Fail::Gone)));
    let p = k.call(m, "bump", vec![], None);
    assert_eq!(k.block_on(&p), Some(Err(Fail::Gone)));
}

#[test]
fn deterministic_calls_start_from_the_module_as_loaded() {
    let k = Kernel::new(1);
    let log = k.host(Log::new());
    let m = install(&k, COUNTER, Value::map([("log", Value::Ref(log))]), None).unwrap();
    let p = k.call(m, "bump", vec![], None);
    assert_eq!(k.block_on(&p), Some(Ok(Value::Num(1.0))));
    for _ in 0..3 {
        assert_eq!(k.call_deterministic(m, "bump", vec![], None), Ok(Value::Num(1.0)));
    }
    let b = k.budget(10_000, u64::MAX);
    assert_eq!(k.call_deterministic(m, "spin", vec![], Some(b)), Err(Fail::Cancelled));
    // Only pure reads reach through in deterministic mode.
    assert!(matches!(
        k.call_deterministic(m, "tell", vec![Value::Num(1.0)], None),
        Err(Fail::Error(_))
    ));
}
