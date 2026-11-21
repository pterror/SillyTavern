//! Measures what a call through a reference costs in each runtime: run with `cargo run --release --example
//! overhead`. Each figure is the best of five runs, in nanoseconds per call.

use std::rc::Rc;
use std::time::Instant;

use st_core_kernel::js::Js;
use st_core_kernel::kernel::{Kernel, KernelRef, TaskId};
use st_core_kernel::lua::Lua;
use st_core_kernel::runtime::{Host, Reply, Runtime};
use st_core_kernel::value::{Outcome, Ref, Value};
use st_core_kernel::wasm::Wasm;

/// Answers every call at once with its first argument.
struct Echo;

impl Host for Echo {
    fn methods(&self) -> Vec<Rc<str>> {
        vec!["echo".into()]
    }

    fn call(&self, _k: KernelRef, _t: TaskId, _m: &str, args: Vec<Value>) -> Reply {
        Reply::Now(Ok(args.into_iter().next().unwrap_or(Value::Nil)))
    }

    fn call_deterministic(&self, _m: &str, args: &[Value]) -> Option<Outcome> {
        Some(Ok(args.first().cloned().unwrap_or(Value::Nil)))
    }
}

fn best(mut f: impl FnMut() -> f64) -> f64 {
    (0..5).map(|_| f()).fold(f64::INFINITY, f64::min)
}

fn install(k: &Kernel, rt: &dyn Runtime, src: &str, refs: Value) -> Ref {
    let p = k.install(rt, src.as_bytes(), refs, None);
    k.block_on(&p).unwrap().unwrap().as_ref().unwrap()
}

fn per_call(k: &Kernel, m: Ref, method: &str, n: u32) -> f64 {
    best(|| {
        let t = Instant::now();
        let p = k.call(m, method, vec![Value::Num(n as f64)], None);
        k.block_on(&p).unwrap().unwrap();
        t.elapsed().as_nanos() as f64 / n as f64
    })
}

fn host_to_module(k: &Kernel, m: Ref, n: u32) -> f64 {
    best(|| {
        let t = Instant::now();
        for i in 0..n {
            let p = k.call(m, "id", vec![Value::Num(i as f64)], None);
            k.block_on(&p).unwrap().unwrap();
        }
        t.elapsed().as_nanos() as f64 / n as f64
    })
}

fn deterministic(k: &Kernel, m: Ref, n: u32) -> f64 {
    best(|| {
        let t = Instant::now();
        for i in 0..n {
            k.call_deterministic(m, "id", vec![Value::Num(i as f64)], None).unwrap();
        }
        t.elapsed().as_nanos() as f64 / n as f64
    })
}

const LUA: &str = r#"
local refs = ...
local echo = refs.echo
local M = {}
local function plain(x) return x end
function M.id(x) return x end
function M.plain(n) local s = 0 for i = 1, n do s = s + plain(i) end return s end
function M.calls(n) local s = 0 for i = 1, n do s = s + echo:echo(i) end return s end
function M.peer(n) local s = 0 for i = 1, n do s = s + refs.peer:id(i) end return s end
return M
"#;

const JS: &str = r#"
const echo = refs.echo;
const plain = x => x;
return {
  id(x) { return x },
  plain(n) { let s = 0; for (let i = 1; i <= n; i++) s += plain(i); return s },
  async calls(n) { let s = 0; for (let i = 1; i <= n; i++) s += await echo.echo(i); return s },
  async peer(n) { let s = 0; for (let i = 1; i <= n; i++) s += await refs.peer.id(i); return s },
}"#;

const CORE_WAT: &str = r#"(module
  (import "refs" "echo.echo" (func $echo (param f64) (result f64)))
  (func $plain (param f64) (result f64) (local.get 0))
  (func (export "id") (param f64) (result f64) (local.get 0))
  (func (export "plain") (param $n f64) (result f64) (local $i f64) (local $s f64)
    (loop $l
      (local.set $i (f64.add (local.get $i) (f64.const 1)))
      (local.set $s (f64.add (local.get $s) (call $plain (local.get $i))))
      (br_if $l (f64.lt (local.get $i) (local.get $n))))
    (local.get $s))
  (func (export "calls") (param $n f64) (result f64) (local $i f64) (local $s f64)
    (loop $l
      (local.set $i (f64.add (local.get $i) (f64.const 1)))
      (local.set $s (f64.add (local.get $s) (call $echo (local.get $i))))
      (br_if $l (f64.lt (local.get $i) (local.get $n))))
    (local.get $s)))"#;

const WAT: &str = r#"(component
  (import "echo" (instance $echo (export "echo" (func (param "x" f64) (result f64)))))
  (core func $echo (canon lower (func $echo "echo")))
  (core module $M
    (import "echo" "echo" (func $echo (param f64) (result f64)))
  (func $plain (param f64) (result f64) (local.get 0))
  (func (export "id") (param f64) (result f64) (local.get 0))
  (func (export "plain") (param $n f64) (result f64) (local $i f64) (local $s f64)
    (loop $l
      (local.set $i (f64.add (local.get $i) (f64.const 1)))
      (local.set $s (f64.add (local.get $s) (call $plain (local.get $i))))
      (br_if $l (f64.lt (local.get $i) (local.get $n))))
    (local.get $s))
  (func (export "calls") (param $n f64) (result f64) (local $i f64) (local $s f64)
    (loop $l
      (local.set $i (f64.add (local.get $i) (f64.const 1)))
      (local.set $s (f64.add (local.get $s) (call $echo (local.get $i))))
      (br_if $l (f64.lt (local.get $i) (local.get $n))))
    (local.get $s)))
  (core instance $m (instantiate $M (with "echo" (instance (export "echo" (func $echo))))))
  (func (export "id") (param "x" f64) (result f64) (canon lift (core func $m "id")))
  (func (export "plain") (param "n" f64) (result f64) (canon lift (core func $m "plain")))
  (func (export "calls") (param "n" f64) (result f64) (canon lift (core func $m "calls"))))"#;

/// A C function called from a Lua loop in a bare LuaJIT state: the runtime's own cost of a host call.
fn raw_lua(n: u32) -> f64 {
    use mlua_sys as ffi;
    unsafe extern "C-unwind" fn echo(l: *mut ffi::lua_State) -> std::ffi::c_int {
        unsafe { ffi::lua_settop(l, 1) };
        1
    }
    unsafe {
        let l = ffi::luaL_newstate();
        ffi::luaL_openlibs(l);
        ffi::lua_pushcfunction(l, echo);
        ffi::lua_setglobal(l, c"echo".as_ptr());
        let src = c"local f, n = echo, ... local s = 0 for i = 1, n do s = s + f(i) end return s";
        let t = best(|| {
            ffi::luaL_loadstring(l, src.as_ptr());
            ffi::lua_pushnumber(l, n as f64);
            let t = Instant::now();
            ffi::lua_call(l, 1, 1);
            ffi::lua_settop(l, 0);
            t.elapsed().as_nanos() as f64 / n as f64
        });
        ffi::lua_close(l);
        t
    }
}

/// A host function called from a wasm loop in a bare wasmtime store.
fn raw_wasm(n: u32) -> f64 {
    let engine = wasmtime::Engine::default();
    let module = wasmtime::Module::new(&engine, CORE_WAT).unwrap();
    let mut store = wasmtime::Store::new(&engine, ());
    let echo = wasmtime::Func::wrap(&mut store, |x: f64| x);
    let inst = wasmtime::Instance::new(&mut store, &module, &[echo.into()]).unwrap();
    let calls = inst.get_typed_func::<f64, f64>(&mut store, "calls").unwrap();
    best(|| {
        let t = Instant::now();
        calls.call(&mut store, n as f64).unwrap();
        t.elapsed().as_nanos() as f64 / n as f64
    })
}

fn main() {
    let k = Kernel::new(1);
    let echo = k.host(Rc::new(Echo));
    let lua_peer = install(&k, &Lua, LUA, Value::map([("echo", Value::Ref(echo))]));
    let js_peer = install(&k, &Js, JS, Value::map([("echo", Value::Ref(echo))]));
    let refs = |peer: Ref| Value::map([("echo", Value::Ref(echo)), ("peer", Value::Ref(peer))]);
    let lua = install(&k, &Lua, LUA, refs(lua_peer));
    let lua_js = install(&k, &Lua, LUA, refs(js_peer));
    let js = install(&k, &Js, JS, refs(js_peer));
    let js_lua = install(&k, &Js, JS, refs(lua_peer));
    let wasm = install(&k, &Wasm::new(), WAT, Value::map([("echo", Value::Ref(echo))]));

    println!("ns per call               lua      js    wasm");
    let row = |name: &str, l: f64, j: f64, w: f64| println!("{name:<22} {l:>7.1} {j:>7.1} {w:>7.1}");
    row(
        "in-runtime function",
        per_call(&k, lua, "plain", 10_000_000),
        per_call(&k, js, "plain", 10_000_000),
        per_call(&k, wasm, "plain", 10_000_000),
    );
    row(
        "bare runtime -> host fn",
        raw_lua(10_000_000),
        f64::NAN,
        raw_wasm(10_000_000),
    );
    row(
        "module -> host ref",
        per_call(&k, lua, "calls", 200_000),
        per_call(&k, js, "calls", 200_000),
        per_call(&k, wasm, "calls", 200_000),
    );
    row(
        "module -> lua module",
        per_call(&k, lua, "peer", 100_000),
        per_call(&k, js_lua, "peer", 100_000),
        f64::NAN,
    );
    row(
        "module -> js module",
        per_call(&k, lua_js, "peer", 100_000),
        per_call(&k, js, "peer", 100_000),
        f64::NAN,
    );
    row(
        "host -> module task",
        host_to_module(&k, lua, 100_000),
        host_to_module(&k, js, 100_000),
        host_to_module(&k, wasm, 100_000),
    );
    row(
        "deterministic call",
        deterministic(&k, lua, 10_000),
        deterministic(&k, js, 2_000),
        deterministic(&k, wasm, 10_000),
    );
}
