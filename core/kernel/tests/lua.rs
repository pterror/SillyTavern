//! Toy Lua modules on the kernel: they reach only what they were handed (escape attempts through globals,
//! metatables, the string library, the debug library, loading and bytecode), instrumented fuel stops runaway
//! code with the JIT on, memory past the install's budget fails the instance, tasks call through their own
//! coroutines, and deterministic calls replay.

mod common;

use st_core_kernel::kernel::Kernel;
use st_core_kernel::lua::Lua;
use st_core_kernel::value::{Fail, Ref, Value};

use common::Log;

fn install(k: &Kernel, src: &str, refs: Value, budget: Option<Ref>) -> Result<Ref, Fail> {
    let p = k.install(&Lua, src.as_bytes(), refs, budget);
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

fn strs(xs: &[&str]) -> Value {
    Value::list(xs.iter().map(|s| Value::str(s)).collect())
}

#[test]
fn calls_reach_the_reference_it_was_handed() {
    let k = Kernel::new(1);
    let (log, refs) = with_log(&k);
    let src = r#"
      local refs = ...
      return {
        tell = function(x) return { refs.log:write(x), refs.log:wait(x + 1) } end,
        inside = function(x)
          local f = coroutine.wrap(function(y) coroutine.yield(refs.log:wait(y)) return "done" end)
          return { f(x), f() }
        end,
      }"#;
    let m = install(&k, src, refs, None).unwrap();
    assert_eq!(
        call(&k, m, "tell", vec![Value::Num(7.0)]),
        Ok(Value::list(vec![Value::Num(7.0), Value::Num(8.0)]))
    );
    assert_eq!(
        call(&k, m, "inside", vec![Value::Num(3.0)]),
        Ok(Value::list(vec![Value::Num(3.0), Value::str("done")]))
    );
    assert_eq!(log.entries(), vec!["write 7", "wait 8", "wait 3"]);
}

#[test]
fn the_environment_holds_only_the_language() {
    let k = Kernel::new(1);
    let (_, refs) = with_log(&k);
    let src = r#"
      local refs = ...
      local M = {}
      function M.globals() local names = {} for n in pairs(_G) do names[#names + 1] = n end table.sort(names) return names end
      function M.absent()
        local found = {}
        local probes = {
          getfenv = getfenv, setfenv = setfenv, debug = debug, require = require, module = module, dofile = dofile,
          loadfile = loadfile, io = io, os = os, package = package, jit = jit, ffi = ffi, newproxy = newproxy,
          collectgarbage = collectgarbage, gcinfo = gcinfo, print = print, random = math.random, dump = string.dump,
          method_dump = ("").dump, foreach = table.foreach,
        }
        for n in pairs(probes) do found[#found + 1] = n end
        table.sort(found)
        return found
      end
      function M.string_mt() return getmetatable("") end
      function M.string_lib() string.upper = nil; string.rep = function() return "mine" end; return { ("a"):upper(), ("a"):rep(2) } end
      function M.bytecode()
        local f, err = load("\27LJ\2\0")
        return { f == nil, type(err) }
      end
      function M.load_function() return pcall(load, function() return "return 1" end) end
      function M.load_text() return load("local a, b = ... return a + b")(2, 3) end
      function M.load_env() return load("return refs == nil and type(string) == 'table'")() end
      function M.ref_meta()
        local r = refs.log
        return {
          getmetatable(r),
          (pcall(setmetatable, r, {})),
          (pcall(rawset, r, "write", 1)),
          (pcall(function() r.write = 1 end)),
          (pcall(rawget, r, "write")),
        }
      end
      function M.forged() return refs.log:write(setmetatable({}, { __index = { write = function() end } })) end
      return M
    "#;
    let m = install(&k, src, refs, None).unwrap();
    let expected = strs(&[
        "_G",
        "_VERSION",
        "assert",
        "bit",
        "coroutine",
        "error",
        "getmetatable",
        "ipairs",
        "load",
        "loadstring",
        "math",
        "next",
        "pairs",
        "pcall",
        "rawequal",
        "rawget",
        "rawset",
        "select",
        "setmetatable",
        "string",
        "table",
        "task",
        "tonumber",
        "tostring",
        "type",
        "unpack",
        "xpcall",
    ]);
    assert_eq!(call(&k, m, "globals", vec![]), Ok(expected));
    assert_eq!(
        call(&k, m, "absent", vec![]),
        Ok(Value::map([])),
        "an empty table reads as an empty map"
    );
    assert_eq!(call(&k, m, "string_mt", vec![]), Ok(Value::str("string")));
    assert_eq!(
        call(&k, m, "string_lib", vec![]),
        Ok(strs(&["A", "aa"])),
        "a module's string table is its own copy"
    );
    assert_eq!(
        call(&k, m, "bytecode", vec![]),
        Ok(Value::list(vec![Value::Bool(true), Value::str("string")]))
    );
    assert_eq!(call(&k, m, "load_function", vec![]), Ok(Value::Bool(false)));
    assert_eq!(call(&k, m, "load_text", vec![]), Ok(Value::Num(5.0)));
    assert_eq!(call(&k, m, "load_env", vec![]), Ok(Value::Bool(true)));
    let f = Value::Bool(false);
    assert_eq!(
        call(&k, m, "ref_meta", vec![]),
        Ok(Value::list(vec![
            Value::str("reference"),
            f.clone(),
            f.clone(),
            f.clone(),
            f
        ]))
    );
    assert_eq!(
        call(&k, m, "forged", vec![]),
        Ok(Value::map([])),
        "a lookalike table is plain data, not a reference"
    );
}

#[test]
fn bytecode_is_refused_at_install() {
    let k = Kernel::new(1);
    let dumped = std::process::Command::new("luajit")
        .args(["-b", "-e", "return { f = function() return 1 end }", "-"])
        .output()
        .map(|o| o.stdout)
        .unwrap_or_else(|_| b"\x1bLJ\x02\x00".to_vec());
    let p = k.install(&Lua, &dumped, Value::map([]), None);
    assert!(matches!(k.block_on(&p), Some(Err(Fail::Error(_)))));
    for cdata in ["return { x = 1LL }", "return { x = 0x10ull }", "return { x = 12i }"] {
        let p = k.install(&Lua, cdata.as_bytes(), Value::map([]), None);
        assert!(matches!(k.block_on(&p), Some(Err(Fail::Error(_)))), "{cdata}");
    }
    let p = k.install(&Lua, b"local __k_c = 0 return {}", Value::map([]), None);
    assert!(
        matches!(k.block_on(&p), Some(Err(Fail::Error(_)))),
        "the counter's names are reserved"
    );
}

#[test]
fn fuel_stops_runaway_code_with_the_jit_on() {
    let k = Kernel::new(1);
    let (_, refs) = with_log(&k);
    let src = r#"
      local M = {}
      function M.while_() local x = 0 while true do x = x + 1 end end
      function M.repeat_() local x = 0 repeat x = x + 1 until false end
      function M.huge() local x = 0 for i = 1, math.huge do x = x + i end end
      function M.nested() local x = 0 for i = 1, 1e9 do for j = 1, 1e9 do x = x + 1 end end end
      function M.recurse() local function f(n) return f(n + 1) end return f(0) end
      function M.deep() local function f(n) if n == 0 then return 0 end return 1 + f(n - 1) end while true do f(100) end end
      function M.swallow() while true do pcall(function() while true do end end) end end
      function M.loaded() load("while true do end")() end
      function M.gotos() ::top:: goto top end
      function M.ok(x) return x end
      return M
    "#;
    let m = install(&k, src, refs, None).unwrap();
    for f in [
        "while_", "repeat_", "huge", "nested", "recurse", "deep", "swallow", "loaded", "gotos",
    ] {
        let b = k.budget(50_000_000, u64::MAX);
        let p = k.call(m, f, vec![], Some(b));
        assert_eq!(k.block_on(&p), Some(Err(Fail::Cancelled)), "{f}");
        assert_eq!(k.budget_left(b).unwrap().0, 0, "{f}");
        assert_eq!(
            call(&k, m, "ok", vec![Value::Num(1.0)]),
            Ok(Value::Num(1.0)),
            "the instance outlives {f}"
        );
    }
}

#[test]
fn memory_past_the_install_budget_fails_the_instance() {
    let k = Kernel::new(1);
    let (_, refs) = with_log(&k);
    let src = r#"
      local M = {}
      function M.grow() local t = {} for i = 1, 1e9 do t[i] = { i } end end
      function M.jit_grow() local t = {} local i = 0 while true do i = i + 1 t[i] = i .. "x" end end
      function M.swallow() local ok = pcall(M.grow) return ok end
      function M.ok() return 1 end
      return M
    "#;
    for f in ["grow", "jit_grow", "swallow"] {
        let b = k.budget(u64::MAX, 16 << 20);
        let m = install(&k, src, refs.clone(), Some(b)).unwrap();
        assert_eq!(call(&k, m, "ok", vec![]), Ok(Value::Num(1.0)));
        assert_eq!(call(&k, m, f, vec![]), Err(Fail::Gone), "{f}");
        assert_eq!(call(&k, m, "ok", vec![]), Err(Fail::Gone), "{f}");
        assert_eq!(
            k.budget_left(b).unwrap().1,
            16 << 20,
            "{f}: the failed state gave its memory back"
        );
    }
}

#[test]
fn tasks_spawn_await_and_cancel_through_the_task_table() {
    let k = Kernel::new(5);
    let (log, refs) = with_log(&k);
    let src = r#"
      local refs = ...
      local M = {}
      function M.fan()
        local a = task.start(refs.log, "wait", 1)
        local b = task.spawn(function(x) return refs.log:wait(x) * 10 end, 2)
        return { task.await(a), task.await(b) }
      end
      function M.hang() local p = task.spawn(function() return refs.log:hang() end) return task.await(p) end
      function M.cancel_child()
        local p = task.spawn(function() return refs.log:hang() end)
        task.cancel(p)
        local ok, err = pcall(task.await, p)
        return { ok, err }
      end
      function M.within(b)
        local p = task.within(b, function() while true do end end)
        local ok, err = pcall(task.await, p)
        return { ok, err, refs.log:write("after") }
      end
      return M
    "#;
    let m = install(&k, src, refs, None).unwrap();
    assert_eq!(
        call(&k, m, "fan", vec![]),
        Ok(Value::list(vec![Value::Num(1.0), Value::Num(20.0)]))
    );
    assert_eq!(
        call(&k, m, "cancel_child", vec![]),
        Ok(Value::list(vec![Value::Bool(false), Value::str("cancelled")]))
    );
    let small = k.budget(10_000_000, u64::MAX);
    assert_eq!(
        call(&k, m, "within", vec![Value::Ref(small)]),
        Ok(Value::list(vec![
            Value::Bool(false),
            Value::str("cancelled"),
            Value::str("after")
        ])),
        "a split budget stops only the task run within it"
    );
    let p = k.call(m, "hang", vec![], None);
    k.run();
    let before = k.live_tasks();
    assert!(before >= 3);
    k.cancel(&p);
    k.run();
    assert_eq!(k.live_tasks(), 0);
    assert!(log.entries().contains(&"write \"after\"".to_string()));
}

const DET: &str = r#"
  local refs = ...
  local n = 0
  local M = {}
  function M.bump() n = n + 1 return n end
  function M.order()
    local t = {}
    for _, k in ipairs({ "pear", "apple", "fig", "kiwi", "date" }) do t[k] = #k end
    t[3] = true t[1.5] = false
    local out = {}
    for k in pairs(t) do out[#out + 1] = tostring(k) end
    local k = next(t)
    while k ~= nil do out[#out + 1] = tostring(k) k = next(t, k) end
    return out
  end
  function M.env() return { type(math.random), tostring({}), tostring(print or M.env), (pcall(string.format, "%p", {})), string.format("%s", {}) } end
  function M.objects() local t = { [{}] = 1 } for k in pairs(t) do end end
  function M.weak()
    local w = setmetatable({}, { __mode = "v" })
    for i = 1, 1000 do w[i] = {} end
    local s = 0 for i = 1, 100000 do s = s + #tostring(i) end
    local c = 0 for _ in pairs(w) do c = c + 1 end
    return c
  end
  function M.read(x) return refs.log:read(x) end
  function M.write(x) return refs.log:write(x) end
  function M.spin() local x = 0 while true do x = x + 1 end end
  return M
"#;

#[test]
fn deterministic_calls_replay() {
    let k = Kernel::new(1);
    let (_, refs) = with_log(&k);
    let m = install(&k, DET, refs.clone(), None).unwrap();
    assert_eq!(call(&k, m, "bump", vec![]), Ok(Value::Num(1.0)));
    for _ in 0..3 {
        assert_eq!(k.call_deterministic(m, "bump", vec![], None), Ok(Value::Num(1.0)));
    }
    let order = strs(&[
        "1.5", "3", "apple", "date", "fig", "kiwi", "pear", "1.5", "3", "apple", "date", "fig", "kiwi", "pear",
    ]);
    assert_eq!(k.call_deterministic(m, "order", vec![], None), Ok(order));
    assert_eq!(
        k.call_deterministic(m, "env", vec![], None),
        Ok(Value::list(vec![
            Value::str("nil"),
            Value::str("table"),
            Value::str("function"),
            Value::Bool(false),
            Value::str("table")
        ]))
    );
    assert!(matches!(
        k.call_deterministic(m, "objects", vec![], None),
        Err(Fail::Error(_))
    ));
    assert_eq!(
        k.call_deterministic(m, "weak", vec![], None),
        Ok(Value::Num(1000.0)),
        "the collector doesn't run"
    );
    assert_eq!(
        k.call_deterministic(m, "read", vec![Value::Num(4.0)], None),
        Ok(Value::Num(8.0))
    );
    assert!(matches!(
        k.call_deterministic(m, "write", vec![Value::Num(4.0)], None),
        Err(Fail::Error(_))
    ));

    // The same call spends the same fuel and stops at the same point in another kernel.
    let spent = |k: &Kernel, m: Ref| {
        let b = k.budget(1_000_000, u64::MAX);
        assert!(k.call_deterministic(m, "order", vec![], Some(b)).is_ok());
        1_000_000 - k.budget_left(b).unwrap().0
    };
    // Each Lua state hashes strings with its own random seed, so tables iterate in a different raw order in each.
    for seed in 0..8 {
        let k2 = Kernel::new(seed);
        let (_, refs2) = with_log(&k2);
        let m2 = install(&k2, DET, refs2, None).unwrap();
        assert_eq!(spent(&k, m), spent(&k2, m2));
        assert_eq!(
            k.call_deterministic(m, "order", vec![], None),
            k2.call_deterministic(m2, "order", vec![], None)
        );
    }
    let k2 = Kernel::new(99);
    let (_, refs2) = with_log(&k2);
    let m2 = install(&k2, DET, refs2, None).unwrap();
    assert_eq!(
        k.call_deterministic(m, "order", vec![], None),
        k2.call_deterministic(m2, "order", vec![], None)
    );
    let b = k.budget(1_000_000, u64::MAX);
    assert_eq!(k.call_deterministic(m, "spin", vec![], Some(b)), Err(Fail::Cancelled));
}

/// LuaJIT's C library would run uncounted; the kernel's Lua library in its place charges what it does.
#[test]
fn fuel_stops_runaway_work_in_the_library() {
    let k = Kernel::new(1);
    let src = r#"
      local M = {}
      function M.find(n) return string.find(("a"):rep(n), ("a?"):rep(n) .. ("a"):rep(n)) end
      function M.method(n) local s = ("a"):rep(n) return s:match(("a?"):rep(n) .. ("a"):rep(n)) end
      function M.gsub(n) return (("a"):rep(1e6)):gsub(".-.-.-b", "") end
      function M.plain() local s = ("a"):rep(1e6) return s:find(("a"):rep(5e5) .. "b", 1, true) end
      function M.sort() local t = {} for i = 1, 1e6 do t[i] = (i * 7919) % 1e6 end table.sort(t) end
      function M.rep() return #("ab"):rep(1e8) end
      function M.concat() local t = {} for i = 1, 1e5 do t[i] = "x" end local s = 0 for i = 1, 100 do s = s + #table.concat(t) end return s end
      function M.ok() return ("abc"):find("b") end
      return M"#;
    let m = install(&k, src, Value::map([]), None).unwrap();
    for f in ["find", "method", "gsub", "plain", "sort", "rep", "concat"] {
        let b = k.budget(1_000_000, u64::MAX);
        let p = k.call(m, f, vec![Value::Num(40.0)], Some(b));
        assert_eq!(k.block_on(&p), Some(Err(Fail::Cancelled)), "{f}");
    }
    let p = k.call(m, "ok", vec![], None);
    assert_eq!(k.block_on(&p), Some(Ok(Value::Num(2.0))));
}
