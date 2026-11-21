//! The Lua runtime: stock LuaJIT 2.1 with the JIT on, in LuaJIT's dialect without FFI.
//!
//! Each install gets its own `lua_State`, made with an allocator that takes every byte from the install's
//! budget (the JIT's machine code, the one allocation LuaJIT makes outside it, is capped by `maxmcode` and taken
//! up front). A module's source is instrumented (`instrument`) so that it charges fuel to a counter it can't
//! name; the kernel sets the counter from the running task's allowance and settles it when the task stops
//! running. The library functions whose C code would do uncounted work (patterns, sorting, and those whose work
//! grows with their arguments) are replaced by `lib.lua`, instrumented into the same chunk so it charges the
//! same counter, in the real string and table tables so method calls reach it too. The module's chunk runs in
//! an environment holding a fixed set of the standard library and its references; text is the only thing it
//! loads, through the same instrumentation.
//!
//! A task is a coroutine. A call through a reference is a direct call into the kernel; only when it has to wait
//! does the task yield its promise to the kernel, through any coroutines the module made, and resume with the
//! result. Deterministic calls run in a second state of the install that never runs anything else, its library
//! extended by `det.lua`: the chunk runs there once, and each call runs the module's body again in a fresh
//! environment, with the collector stopped (so weak tables and finalizers can't observe it), iteration in a
//! canonical order, no text showing an address and no random numbers, so the result and the fuel spent depend
//! only on the source, the arguments and the reads.

pub mod instrument;
mod native;

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap};
use std::ffi::{CStr, CString, c_char, c_int, c_void};
use std::ptr;
use std::rc::Rc;
use std::sync::Arc;

use mlua_sys as ffi;

use crate::budget::BudgetCell;
use crate::kernel::{InstanceId, KernelRef, LocalFuture, Promise, TaskId};
use crate::runtime::{Args, Counter, Fuel, Instance, NativeArgs, Runtime, Started};
use crate::value::{Fail, Outcome, Ref, Value};

const PRELUDE: &str = include_str!("kernel.lua");
/// LuaJIT's library functions whose work a budget must see, in Lua, charged like module code.
const LIBRARY: &str = include_str!("lib.lua");
/// Deterministic mode's additions to the library, run after it with `lib` holding its result.
const DET_LIBRARY: &str = include_str!("det.lua");

fn det_library() -> String {
    format!("local lib = (function(...)\n{LIBRARY}\nend)(...)\n{DET_LIBRARY}")
}
/// The cap on the JIT's machine code per state, in KiB; taken from the install's budget at load.
const MAX_MCODE_KB: u64 = 512;
/// The largest allowance the counter holds exactly.
const MAX_COUNTER: f64 = 9_007_199_254_740_992.0;
/// Nesting a value may have before it is refused (cycles end here too).
const MAX_DEPTH: usize = 200;

unsafe extern "C-unwind" {
    #[link_name = "luaL_loadbufferx"]
    fn loadbufferx(
        L: *mut ffi::lua_State,
        buf: *const c_char,
        sz: usize,
        name: *const c_char,
        mode: *const c_char,
    ) -> c_int;
}

pub struct Lua;

/// The allocator's state: what the state holds, taken from `budget`.
struct Alloc {
    budget: Arc<BudgetCell>,
    refused: Cell<bool>,
}

unsafe extern "C" fn alloc(ud: *mut c_void, p: *mut c_void, osize: usize, nsize: usize) -> *mut c_void {
    let a = unsafe { &*(ud as *const Alloc) };
    let old = if p.is_null() { 0 } else { osize };
    if nsize == 0 {
        if !p.is_null() {
            unsafe { libc_free(p) };
            a.budget.give_mem(old as u64);
        }
        return ptr::null_mut();
    }
    if nsize > old && !a.budget.take_mem((nsize - old) as u64) {
        a.refused.set(true);
        return ptr::null_mut();
    }
    let q = unsafe { libc_realloc(p, nsize) };
    if q.is_null() {
        if nsize > old {
            a.budget.give_mem((nsize - old) as u64);
        }
        return ptr::null_mut();
    }
    if nsize < old {
        a.budget.give_mem((old - nsize) as u64);
    }
    q
}

unsafe extern "C" {
    #[link_name = "realloc"]
    fn libc_realloc(p: *mut c_void, size: usize) -> *mut c_void;
    #[link_name = "free"]
    fn libc_free(p: *mut c_void);
}

/// What the kernel's C functions in a state reach, through their upvalue.
struct Shared {
    k: KernelRef,
    det: bool,
    /// The task running now, for normal states; charges go to it.
    current: Cell<Option<TaskId>>,
    /// The counter's value when charges were last settled.
    base: Cell<f64>,
    /// The budget deterministic calls charge, while one runs.
    det_budget: RefCell<Option<Arc<BudgetCell>>>,
    promises: RefCell<HashMap<u64, Promise>>,
    next_promise: Cell<u64>,
    /// Registry slots of the prelude's values.
    sent: Cell<*const c_void>,
    ids: Cell<c_int>,
    proxies: Cell<c_int>,
    make_ref: Cell<c_int>,
    make_env: Cell<c_int>,
    promise_mt: Cell<c_int>,
    /// The instance this state belongs to, for the tasks its code spawns.
    me: RefCell<std::rc::Weak<LuaInstance>>,
    tramp: Cell<c_int>,
    thunk: Cell<*mut c_void>,
    raw: Cell<c_int>,
    install: Cell<c_int>,
    /// The running module's counter accessors, once its chunk has run.
    module: Cell<Option<Module>>,
}

/// One `lua_State` with its allocator and the kernel's side of it.
struct State {
    l: *mut ffi::lua_State,
    alloc: Box<Alloc>,
    shared: Box<Shared>,
    /// Registry slots of coroutines that finished normally, to run the next call on instead of a new one.
    idle: RefCell<Vec<c_int>>,
}

/// Idle coroutines kept per state.
const IDLE_COROUTINES: usize = 64;

impl Drop for State {
    fn drop(&mut self) {
        unsafe { ffi::lua_close(self.l) };
        self.alloc.budget.give_mem(MAX_MCODE_KB << 10);
    }
}

fn shared<'a>(l: *mut ffi::lua_State) -> &'a Shared {
    unsafe { &*(ffi::lua_touserdata(l, ffi::lua_upvalueindex(1)) as *const Shared) }
}

/// Raises `msg` as a Lua error. Nothing with a destructor may be live in the caller's frame.
unsafe fn raise(l: *mut ffi::lua_State, msg: &str) -> ! {
    unsafe {
        ffi::lua_pushlstring(l, msg.as_ptr() as *const c_char, msg.len());
        ffi::lua_error(l)
    }
}

/// Runs `f` on `l` in protected mode, so an error the API raises (out of memory) lands here instead of
/// aborting. `f` sees the top `nargs` values as its stack; what it leaves there is left on `l` when it returns.
/// The trampoline is made once per state (making one allocates), so starting a protected call can't fail.
fn protect(
    l: *mut ffi::lua_State,
    sh: &Shared,
    nargs: c_int,
    f: &mut dyn FnMut(*mut ffi::lua_State),
) -> Result<(), String> {
    let mut f = f;
    let saved = sh.thunk.replace(&mut f as *mut _ as *mut c_void);
    let status = unsafe {
        reg_get(l, sh.tramp.get());
        ffi::lua_insert(l, -1 - nargs);
        ffi::lua_pcall(l, nargs, ffi::LUA_MULTRET, 0)
    };
    sh.thunk.set(saved);
    if status == 0 {
        Ok(())
    } else {
        let e = unsafe { tostr(l, -1) }.unwrap_or_else(|| "a Lua error".into());
        unsafe { ffi::lua_settop(l, -2) };
        Err(e)
    }
}

unsafe extern "C-unwind" fn k_tramp(l: *mut ffi::lua_State) -> c_int {
    unsafe {
        let sh = shared(l);
        let f = &mut *(sh.thunk.get() as *mut &mut dyn FnMut(*mut ffi::lua_State));
        f(l);
        ffi::lua_gettop(l)
    }
}

/// As `protect`, for setting a state up before its trampoline exists.
fn protect_setup(l: *mut ffi::lua_State, f: &mut dyn FnMut(*mut ffi::lua_State)) -> Result<(), String> {
    unsafe extern "C-unwind" fn tramp(l: *mut ffi::lua_State) -> c_int {
        let f = unsafe { &mut *(ffi::lua_touserdata(l, 1) as *mut &mut dyn FnMut(*mut ffi::lua_State)) };
        unsafe { ffi::lua_remove(l, 1) };
        f(l);
        0
    }
    let mut f = f;
    let status = unsafe { ffi::lua_cpcall(l, tramp, &mut f as *mut _ as *mut c_void) };
    if status == 0 {
        Ok(())
    } else {
        let e = unsafe { tostr(l, -1) }.unwrap_or_else(|| "a Lua error".into());
        unsafe { ffi::lua_settop(l, -2) };
        Err(e)
    }
}

unsafe fn tostr(l: *mut ffi::lua_State, idx: c_int) -> Option<String> {
    unsafe {
        if ffi::lua_type(l, idx) != ffi::LUA_TSTRING {
            return None;
        }
        let mut n = 0;
        let p = ffi::lua_tolstring(l, idx, &mut n);
        Some(String::from_utf8_lossy(std::slice::from_raw_parts(p as *const u8, n)).into_owned())
    }
}

unsafe fn bytes<'a>(l: *mut ffi::lua_State, idx: c_int) -> &'a [u8] {
    unsafe {
        let mut n = 0;
        let p = ffi::lua_tolstring(l, idx, &mut n);
        std::slice::from_raw_parts(p as *const u8, n)
    }
}

fn reg_get(l: *mut ffi::lua_State, slot: c_int) {
    unsafe { ffi::lua_rawgeti(l, ffi::LUA_REGISTRYINDEX, slot as _) };
}

impl State {
    fn new(k: &KernelRef, budget: Arc<BudgetCell>, det: bool) -> Result<State, Fail> {
        if !budget.take_mem(MAX_MCODE_KB << 10) {
            return Err(Fail::msg("the install's memory budget can't hold a Lua state"));
        }
        let alloc = Box::new(Alloc {
            budget,
            refused: Cell::new(false),
        });
        let l = unsafe { ffi::lua_newstate(alloc_fn(), &*alloc as *const Alloc as *mut c_void) };
        if l.is_null() {
            alloc.budget.give_mem(MAX_MCODE_KB << 10);
            return Err(Fail::msg("the install's memory budget can't hold a Lua state"));
        }
        let shared = Box::new(Shared {
            k: k.clone(),
            det,
            current: Cell::new(None),
            base: Cell::new(0.0),
            det_budget: RefCell::new(None),
            promises: RefCell::new(HashMap::new()),
            next_promise: Cell::new(0),
            sent: Cell::new(ptr::null()),
            ids: Cell::new(0),
            proxies: Cell::new(0),
            make_ref: Cell::new(0),
            make_env: Cell::new(0),
            promise_mt: Cell::new(0),
            me: RefCell::new(std::rc::Weak::new()),
            tramp: Cell::new(0),
            thunk: Cell::new(ptr::null_mut()),
            module: Cell::new(None),
            raw: Cell::new(0),
            install: Cell::new(0),
        });
        let st = State {
            l,
            alloc,
            shared,
            idle: RefCell::new(Vec::new()),
        };
        st.setup()
            .map_err(|e| Fail::msg(format!("setting up a Lua state: {e}")))?;
        Ok(st)
    }

    fn setup(&self) -> Result<(), String> {
        let sh = &*self.shared as *const Shared as *mut c_void;
        let mut err = None;
        protect_setup(self.l, &mut |l| unsafe {
            for open in [
                ffi::luaopen_base,
                ffi::luaopen_table,
                ffi::luaopen_string,
                ffi::luaopen_math,
                ffi::luaopen_bit,
                ffi::luaopen_jit,
            ] {
                ffi::lua_pushcfunction(l, open);
                ffi::lua_call(l, 0, 0);
            }
            let cfg = format!("jit.opt.start('maxmcode={MAX_MCODE_KB}', 'sizemcode=64') jit = nil package = nil");
            ffi::luaL_loadbuffer(l, cfg.as_ptr() as *const c_char, cfg.len(), c"=kernel".as_ptr());
            ffi::lua_call(l, 0, 0);
            if loadbufferx(
                l,
                PRELUDE.as_ptr() as *const c_char,
                PRELUDE.len(),
                c"=kernel".as_ptr(),
                c"t".as_ptr(),
            ) != 0
            {
                err = tostr(l, -1);
                return;
            }
            ffi::lua_createtable(l, 0, 8);
            let fns: [(&CStr, ffi::lua_CFunction); 7] = [
                (c"call", k_call),
                (c"refill", k_refill),
                (c"dcall", k_dcall),
                (c"start", k_start),
                (c"spawn", k_spawn),
                (c"cancel", k_cancel),
                (c"load", k_load),
            ];
            for (name, f) in fns {
                ffi::lua_pushlightuserdata(l, sh);
                ffi::lua_pushcclosure(l, f, 1);
                ffi::lua_setfield(l, -2, name.as_ptr());
            }
            ffi::lua_pushboolean(l, self.shared.det as c_int);
            ffi::lua_setfield(l, -2, c"deterministic".as_ptr());
            ffi::lua_createtable(l, 0, native::FUNCTIONS.len() as c_int);
            for (name, f) in native::FUNCTIONS {
                ffi::lua_pushlightuserdata(l, sh);
                ffi::lua_pushcclosure(l, *f, 1);
                ffi::lua_setfield(l, -2, name.as_ptr());
            }
            ffi::lua_setfield(l, -2, c"native".as_ptr());
            ffi::lua_call(l, 1, 1);
            let slot = |field: &CStr| {
                ffi::lua_getfield(l, -1, field.as_ptr());
                ffi::luaL_ref(l, ffi::LUA_REGISTRYINDEX)
            };
            ffi::lua_getfield(l, -1, c"sent".as_ptr());
            self.shared.sent.set(ffi::lua_topointer(l, -1));
            ffi::luaL_ref(l, ffi::LUA_REGISTRYINDEX);
            self.shared.ids.set(slot(c"ids"));
            self.shared.proxies.set(slot(c"proxies"));
            self.shared.make_ref.set(slot(c"make_ref"));
            self.shared.make_env.set(slot(c"make_env"));
            self.shared.raw.set(slot(c"raw"));
            self.shared.install.set(slot(c"install"));
            ffi::lua_settop(l, -2);
            ffi::lua_createtable(l, 0, 2);
            ffi::lua_pushlightuserdata(l, sh);
            ffi::lua_pushcclosure(l, k_promise_gc, 1);
            ffi::lua_setfield(l, -2, c"__gc".as_ptr());
            ffi::lua_pushstring(l, c"promise".as_ptr());
            ffi::lua_setfield(l, -2, c"__metatable".as_ptr());
            self.shared.promise_mt.set(ffi::luaL_ref(l, ffi::LUA_REGISTRYINDEX));
            ffi::lua_pushlightuserdata(l, sh);
            ffi::lua_pushcclosure(l, k_tramp, 1);
            self.shared.tramp.set(ffi::luaL_ref(l, ffi::LUA_REGISTRYINDEX));
        })?;
        match err {
            Some(e) => Err(e),
            None => Ok(()),
        }
    }

    /// Loads instrumented text as a chunk and leaves it in the registry.
    fn load_chunk(&self, text: &str, name: &str) -> Result<c_int, Fail> {
        let mut out = Err(Fail::msg("loading the module"));
        let cname = CString::new(format!("={name}")).unwrap();
        protect(self.l, &self.shared, 0, &mut |l| unsafe {
            if loadbufferx(
                l,
                text.as_ptr() as *const c_char,
                text.len(),
                cname.as_ptr(),
                c"t".as_ptr(),
            ) != 0
            {
                out = Err(Fail::msg(tostr(l, -1).unwrap_or_default()));
                ffi::lua_settop(l, -2);
                return;
            }
            out = Ok(ffi::luaL_ref(l, ffi::LUA_REGISTRYINDEX));
        })
        .map_err(|e| self.fault(e))?;
        out
    }

    fn fault(&self, e: String) -> Fail {
        if self.alloc.refused.get() {
            Fail::Gone
        } else {
            Fail::msg(e)
        }
    }

    /// Runs the chunk's prelude and puts its library in place; leaves `get`, `set`, `body` in the registry.
    fn start_module(&self, chunk: c_int) -> Result<Module, Fail> {
        let sh = &*self.shared as *const Shared as *mut c_void;
        let mut out = None;
        protect(self.l, &self.shared, 0, &mut |l| unsafe {
            reg_get(l, chunk);
            ffi::lua_pushlightuserdata(l, sh);
            ffi::lua_pushcclosure(l, k_refill, 1);
            ffi::lua_call(l, 1, 4);
            // The library's own top level is the kernel's fixed setup, not the module's work.
            ffi::lua_pushvalue(l, -3);
            ffi::lua_pushnumber(l, MAX_COUNTER);
            ffi::lua_call(l, 1, 0);
            reg_get(l, self.shared.install.get());
            ffi::lua_pushvalue(l, -2);
            reg_get(l, self.shared.raw.get());
            ffi::lua_call(l, 1, 1);
            ffi::lua_call(l, 1, 0);
            ffi::lua_settop(l, -2);
            let body = ffi::luaL_ref(l, ffi::LUA_REGISTRYINDEX);
            let set = ffi::luaL_ref(l, ffi::LUA_REGISTRYINDEX);
            let get = ffi::luaL_ref(l, ffi::LUA_REGISTRYINDEX);
            out = Some(Module { get, set, body });
        })
        .map_err(|e| self.fault(e))?;
        let m = out.unwrap();
        self.shared.module.set(Some(m));
        Ok(m)
    }

    /// Gives `m`'s body a fresh environment; the one it had is left on `l`'s stack.
    unsafe fn fresh_env(&self, l: *mut ffi::lua_State, m: &Module) {
        unsafe {
            reg_get(l, m.body);
            ffi::lua_getfenv(l, -1);
            ffi::lua_insert(l, -2);
            reg_get(l, self.shared.make_env.get());
            reg_get(l, m.get);
            reg_get(l, m.set);
            ffi::lua_call(l, 2, 1);
            ffi::lua_setfenv(l, -2);
            ffi::lua_settop(l, -2);
        }
    }

    fn set_counter(&self, m: &Module, v: f64) {
        unsafe { set_counter(self.l, m, v) }
    }

    fn counter(&self, m: &Module) -> f64 {
        unsafe { counter(self.l, m) }
    }

    fn unref(&self, slot: c_int) {
        unsafe { ffi::luaL_unref(self.l, ffi::LUA_REGISTRYINDEX, slot) };
    }
}

/// Sets the module's fuel counter, using `l`'s stack (any thread of the state).
unsafe fn set_counter(l: *mut ffi::lua_State, m: &Module, v: f64) {
    unsafe {
        reg_get(l, m.set);
        ffi::lua_pushnumber(l, v);
        ffi::lua_setupvalue(l, -2, 1);
        ffi::lua_settop(l, -2);
    }
}

unsafe fn counter(l: *mut ffi::lua_State, m: &Module) -> f64 {
    unsafe {
        reg_get(l, m.get);
        ffi::lua_getupvalue(l, -1, 1);
        let v = ffi::lua_tonumber(l, -1);
        ffi::lua_settop(l, -3);
        v
    }
}

fn alloc_fn() -> ffi::lua_Alloc {
    alloc
}

#[derive(Clone, Copy)]
struct Module {
    get: c_int,
    set: c_int,
    body: c_int,
}

/// Pushes `v` onto `l`'s stack. Called in protected mode.
unsafe fn push(l: *mut ffi::lua_State, sh: &Shared, v: &Value, depth: usize) {
    unsafe {
        if depth > MAX_DEPTH {
            raise(l, "a value nests too deep");
        }
        ffi::luaL_checkstack(l, 4, ptr::null());
        match v {
            Value::Nil => ffi::lua_pushnil(l),
            Value::Bool(b) => ffi::lua_pushboolean(l, *b as c_int),
            Value::Num(n) => ffi::lua_pushnumber(l, *n),
            Value::Str(s) => {
                ffi::lua_pushlstring(l, s.as_ptr() as *const c_char, s.len());
            }
            Value::Bytes(b) => {
                ffi::lua_pushlstring(l, b.as_ptr() as *const c_char, b.len());
            }
            Value::List(items) => {
                ffi::lua_createtable(l, items.len() as c_int, 0);
                for (i, x) in items.iter().enumerate() {
                    push(l, sh, x, depth + 1);
                    ffi::lua_rawseti(l, -2, (i + 1) as _);
                }
            }
            Value::Map(m) => {
                ffi::lua_createtable(l, 0, m.len() as c_int);
                for (key, x) in m.iter() {
                    ffi::lua_pushlstring(l, key.as_ptr() as *const c_char, key.len());
                    push(l, sh, x, depth + 1);
                    ffi::lua_rawset(l, -3);
                }
            }
            Value::Ref(r) => push_ref(l, sh, *r),
        }
    }
}

unsafe fn push_ref(l: *mut ffi::lua_State, sh: &Shared, r: Ref) {
    unsafe {
        reg_get(l, sh.proxies.get());
        ffi::lua_rawgeti(l, -1, r.id() as _);
        if ffi::lua_type(l, -1) == ffi::LUA_TTABLE {
            ffi::lua_remove(l, -2);
            return;
        }
        ffi::lua_settop(l, -3);
        let methods = sh.k.methods(r);
        reg_get(l, sh.make_ref.get());
        ffi::lua_pushnumber(l, r.id() as f64);
        ffi::lua_createtable(l, methods.len() as c_int, 0);
        for (i, m) in methods.iter().enumerate() {
            ffi::lua_pushlstring(l, m.as_ptr() as *const c_char, m.len());
            ffi::lua_rawseti(l, -2, (i + 1) as _);
        }
        drop(methods);
        ffi::lua_call(l, 2, 1);
    }
}

/// Reads the value at `idx` as plain data and references.
unsafe fn read(l: *mut ffi::lua_State, sh: &Shared, idx: c_int, depth: usize) -> Result<Value, String> {
    unsafe {
        if depth > MAX_DEPTH {
            return Err("a value nests too deep (or holds itself)".into());
        }
        let idx = if idx < 0 && idx > ffi::LUA_REGISTRYINDEX {
            ffi::lua_gettop(l) + idx + 1
        } else {
            idx
        };
        Ok(match ffi::lua_type(l, idx) {
            ffi::LUA_TNIL | ffi::LUA_TNONE => Value::Nil,
            ffi::LUA_TBOOLEAN => Value::Bool(ffi::lua_toboolean(l, idx) != 0),
            ffi::LUA_TNUMBER => Value::Num(ffi::lua_tonumber(l, idx)),
            ffi::LUA_TSTRING => {
                let b = bytes(l, idx);
                match std::str::from_utf8(b) {
                    Ok(s) => Value::Str(s.into()),
                    Err(_) => Value::Bytes(b.into()),
                }
            }
            ffi::LUA_TTABLE => {
                if ffi::lua_checkstack(l, 4) == 0 {
                    return Err("a value nests too deep".into());
                }
                reg_get(l, sh.ids.get());
                ffi::lua_pushvalue(l, idx);
                ffi::lua_rawget(l, -2);
                let is_ref = ffi::lua_type(l, -1) == ffi::LUA_TNUMBER;
                let id = ffi::lua_tonumber(l, -1);
                ffi::lua_settop(l, -3);
                if is_ref {
                    return Ok(Value::Ref(crate::mint(id as u64)));
                }
                read_table(l, sh, idx, depth)?
            }
            t => {
                let name = CStr::from_ptr(ffi::lua_typename(l, t)).to_string_lossy();
                return Err(format!("a {name} is not plain data"));
            }
        })
    }
}

unsafe fn read_table(l: *mut ffi::lua_State, sh: &Shared, idx: c_int, depth: usize) -> Result<Value, String> {
    unsafe {
        let n = ffi::lua_objlen(l, idx);
        let mut count = 0usize;
        let mut list = true;
        ffi::lua_pushnil(l);
        while ffi::lua_next(l, idx) != 0 {
            count += 1;
            if ffi::lua_type(l, -2) != ffi::LUA_TNUMBER {
                list = false;
            } else {
                let k = ffi::lua_tonumber(l, -2);
                if k.fract() != 0.0 || k < 1.0 || k > n as f64 {
                    list = false;
                }
            }
            ffi::lua_settop(l, -2);
        }
        if list && count == n && n > 0 {
            let mut items = Vec::with_capacity(n);
            for i in 1..=n {
                ffi::lua_rawgeti(l, idx, i as _);
                let v = read(l, sh, -1, depth + 1);
                ffi::lua_settop(l, -2);
                items.push(v?);
            }
            return Ok(Value::List(items.into()));
        }
        let mut map = BTreeMap::new();
        ffi::lua_pushnil(l);
        while ffi::lua_next(l, idx) != 0 {
            if ffi::lua_type(l, -2) != ffi::LUA_TSTRING {
                ffi::lua_settop(l, -3);
                return Err("a table that isn't a list is keyed by strings".into());
            }
            let key = match std::str::from_utf8(bytes(l, -2)) {
                Ok(k) => Arc::<str>::from(k),
                Err(_) => {
                    ffi::lua_settop(l, -3);
                    return Err("a key must be text".into());
                }
            };
            match read(l, sh, -1, depth + 1) {
                Ok(v) => {
                    map.insert(key, v);
                }
                Err(e) => {
                    ffi::lua_settop(l, -3);
                    return Err(e);
                }
            }
            ffi::lua_settop(l, -2);
        }
        Ok(Value::Map(Arc::new(map)))
    }
}

/// Reads the error value at the top as a failure's value.
unsafe fn read_error(l: *mut ffi::lua_State, sh: &Shared) -> Value {
    unsafe {
        match read(l, sh, -1, 0) {
            Ok(v) => v,
            Err(_) => {
                let t = CStr::from_ptr(ffi::lua_typename(l, ffi::lua_type(l, -1)))
                    .to_string_lossy()
                    .into_owned();
                Value::Str(format!("a {t} was raised").into())
            }
        }
    }
}

unsafe fn fail_value(l: *mut ffi::lua_State, sh: &Shared, f: &Fail) {
    unsafe {
        match f {
            Fail::Gone => {
                ffi::lua_pushstring(l, c"gone".as_ptr());
            }
            Fail::Cancelled => {
                ffi::lua_pushstring(l, c"cancelled".as_ptr());
            }
            Fail::Revoked => {
                ffi::lua_pushstring(l, c"revoked".as_ptr());
            }
            Fail::Error(v) => push(l, sh, v, 0),
        }
    }
}

fn counter_of(allowance: u64) -> f64 {
    (allowance as f64).min(MAX_COUNTER)
}

/// `refill(counter)`: settles what ran since the last settlement and hands out the task's new allowance.
unsafe extern "C-unwind" fn k_refill(l: *mut ffi::lua_State) -> c_int {
    unsafe {
        let sh = shared(l);
        let c = ffi::lua_tonumber(l, 1);
        match refilled(sh, c) {
            Some(n) => {
                ffi::lua_pushnumber(l, n);
                1
            }
            None => raise(l, "the budget is spent"),
        }
    }
}

/// Settles a counter that ran below zero at `c`: the new allowance, or `None` when the budget is spent.
fn refilled(sh: &Shared, c: f64) -> Option<f64> {
    {
        let used = (sh.base.get() - c).max(0.0);
        let used = if used >= u64::MAX as f64 { u64::MAX } else { used as u64 };
        let next = if sh.det {
            let b = sh.det_budget.borrow().clone();
            match b {
                Some(b) if !b.charge_cpu(used) => Some(counter_of(b.cpu_left())),
                _ => None,
            }
        } else {
            match sh.current.get() {
                Some(t) if !sh.k.charge(t, used) => Some(counter_of(sh.k.allowance(t))),
                _ => None,
            }
        };
        match next {
            Some(n) if n > 0.0 => {
                sh.base.set(n);
                Some(n)
            }
            _ => {
                sh.base.set(c);
                None
            }
        }
    }
}

/// Charges `units` of fuel to the running module from a native library function (a closure made with the
/// state's `Shared` as its first upvalue), as a check in its code would; raises when the budget is spent.
/// Nothing with a destructor may be live in the caller's frame.
pub(crate) unsafe fn charge(l: *mut ffi::lua_State, units: f64) {
    unsafe {
        let sh = shared(l);
        let Some(m) = sh.module.get() else { return };
        let mut c = counter(l, &m) - units.max(0.0);
        if c < 0.0 {
            match refilled(sh, c) {
                Some(n) => c = n,
                None => {
                    set_counter(l, &m, c);
                    raise(l, "the budget is spent")
                }
            }
        }
        set_counter(l, &m, c);
    }
}

/// Collects arguments `from..=top` as values.
unsafe fn args_from(l: *mut ffi::lua_State, sh: &Shared, from: c_int) -> Result<Vec<Value>, String> {
    unsafe {
        let top = ffi::lua_gettop(l);
        (from..=top).map(|i| read(l, sh, i, 0)).collect()
    }
}

/// `call(id, method, ...)`: a call through a reference from a task. Returns `true, value` or `false, error` when
/// it finished at once, or `nil, promise` when it waits.
unsafe extern "C-unwind" fn k_call(l: *mut ffi::lua_State) -> c_int {
    unsafe {
        let sh = shared(l);
        let Some(task) = sh.current.get() else {
            raise(l, "a reference is called from a task")
        };
        let id = ffi::lua_tonumber(l, 1) as u64;
        let Ok(method) = std::str::from_utf8(bytes(l, 2)) else {
            raise(l, "a method name is text")
        };
        let mut args = LuaArgs {
            l,
            sh,
            from: 3,
            to: ffi::lua_gettop(l),
        };
        let mut counter = LuaCounter {
            l,
            sh,
            task,
            module: sh.module.get(),
        };
        let r = sh.k.call_now(
            task,
            crate::mint(id),
            method,
            Args::Native(&mut args),
            Some(&mut counter),
        );
        match r {
            Ok(Ok(v)) => {
                ffi::lua_pushboolean(l, 1);
                push(l, sh, &v, 0);
            }
            Ok(Err(f)) => {
                ffi::lua_pushboolean(l, 0);
                fail_value(l, sh, &f);
            }
            Err(p) => {
                ffi::lua_pushnil(l);
                push_promise(l, sh, p);
            }
        }
        2
    }
}

/// A call's arguments on the calling Lua stack, `from..=to`; a Lua callee copies them straight across.
struct LuaArgs {
    l: *mut ffi::lua_State,
    sh: *const Shared,
    from: c_int,
    to: c_int,
}

impl NativeArgs for LuaArgs {
    fn values(&mut self) -> Result<Vec<Value>, Fail> {
        unsafe {
            (self.from..=self.to)
                .map(|i| read(self.l, &*self.sh, i, 0))
                .collect::<Result<_, _>>()
        }
        .map_err(Fail::msg)
    }

    fn as_any(&mut self) -> &mut dyn std::any::Any {
        self
    }
}

impl LuaArgs {
    fn len(&self) -> c_int {
        (self.to - self.from + 1).max(0)
    }

    fn scalar(&self) -> bool {
        (self.from..=self.to).all(|i| {
            matches!(
                unsafe { ffi::lua_type(self.l, i) },
                ffi::LUA_TNIL | ffi::LUA_TBOOLEAN | ffi::LUA_TNUMBER
            )
        })
    }
}

/// Copies the value at `idx` on `from` (a state with `from_sh`) onto `to` (with `to_sh`) as plain data and
/// references, with the same refusals as `read`: what reading it as a value and pushing that would give. Called
/// in protected mode on `to`.
unsafe fn copy(
    from: *mut ffi::lua_State,
    from_sh: &Shared,
    idx: c_int,
    to: *mut ffi::lua_State,
    to_sh: &Shared,
    depth: usize,
) -> Result<(), String> {
    unsafe {
        if depth > MAX_DEPTH {
            return Err("a value nests too deep (or holds itself)".into());
        }
        ffi::luaL_checkstack(to, 4, ptr::null());
        let idx = if idx < 0 && idx > ffi::LUA_REGISTRYINDEX {
            ffi::lua_gettop(from) + idx + 1
        } else {
            idx
        };
        match ffi::lua_type(from, idx) {
            ffi::LUA_TNIL | ffi::LUA_TNONE => ffi::lua_pushnil(to),
            ffi::LUA_TBOOLEAN => ffi::lua_pushboolean(to, ffi::lua_toboolean(from, idx)),
            ffi::LUA_TNUMBER => ffi::lua_pushnumber(to, ffi::lua_tonumber(from, idx)),
            ffi::LUA_TSTRING => {
                let b = bytes(from, idx);
                ffi::lua_pushlstring(to, b.as_ptr() as *const c_char, b.len());
            }
            ffi::LUA_TTABLE => {
                if ffi::lua_checkstack(from, 4) == 0 {
                    return Err("a value nests too deep".into());
                }
                reg_get(from, from_sh.ids.get());
                ffi::lua_pushvalue(from, idx);
                ffi::lua_rawget(from, -2);
                let is_ref = ffi::lua_type(from, -1) == ffi::LUA_TNUMBER;
                let id = ffi::lua_tonumber(from, -1);
                ffi::lua_settop(from, -3);
                if is_ref {
                    push_ref(to, to_sh, crate::mint(id as u64));
                } else {
                    copy_table(from, from_sh, idx, to, to_sh, depth)?;
                }
            }
            t => {
                let name = CStr::from_ptr(ffi::lua_typename(from, t)).to_string_lossy();
                return Err(format!("a {name} is not plain data"));
            }
        }
        Ok(())
    }
}

unsafe fn copy_table(
    from: *mut ffi::lua_State,
    from_sh: &Shared,
    idx: c_int,
    to: *mut ffi::lua_State,
    to_sh: &Shared,
    depth: usize,
) -> Result<(), String> {
    unsafe {
        let n = ffi::lua_objlen(from, idx);
        let mut count = 0usize;
        let mut list = true;
        ffi::lua_pushnil(from);
        while ffi::lua_next(from, idx) != 0 {
            count += 1;
            if ffi::lua_type(from, -2) != ffi::LUA_TNUMBER {
                list = false;
            } else {
                let k = ffi::lua_tonumber(from, -2);
                if k.fract() != 0.0 || k < 1.0 || k > n as f64 {
                    list = false;
                }
            }
            ffi::lua_settop(from, -2);
        }
        if list && count == n && n > 0 {
            ffi::lua_createtable(to, n as c_int, 0);
            for i in 1..=n {
                ffi::lua_rawgeti(from, idx, i as _);
                let r = copy(from, from_sh, -1, to, to_sh, depth + 1);
                ffi::lua_settop(from, -2);
                r?;
                ffi::lua_rawseti(to, -2, i as _);
            }
            return Ok(());
        }
        ffi::lua_createtable(to, 0, count as c_int);
        ffi::lua_pushnil(from);
        while ffi::lua_next(from, idx) != 0 {
            if ffi::lua_type(from, -2) != ffi::LUA_TSTRING {
                ffi::lua_settop(from, -3);
                return Err("a table that isn't a list is keyed by strings".into());
            }
            let key = bytes(from, -2);
            if std::str::from_utf8(key).is_err() {
                ffi::lua_settop(from, -3);
                return Err("a key must be text".into());
            }
            ffi::lua_pushlstring(to, key.as_ptr() as *const c_char, key.len());
            if let Err(e) = copy(from, from_sh, -1, to, to_sh, depth + 1) {
                ffi::lua_settop(from, -3);
                return Err(e);
            }
            ffi::lua_rawset(to, -3);
            ffi::lua_settop(from, -2);
        }
        Ok(())
    }
}

/// A task's counter, from inside a call it makes.
struct LuaCounter<'a> {
    l: *mut ffi::lua_State,
    sh: &'a Shared,
    task: TaskId,
    module: Option<Module>,
}

impl Counter for LuaCounter<'_> {
    fn take(&mut self) -> Fuel {
        let counter = match &self.module {
            Some(m) => unsafe { counter(self.l, m) },
            None => MAX_COUNTER,
        };
        Fuel {
            counter,
            base: self.sh.base.get(),
            bounded: true,
        }
    }

    fn give(&mut self, fuel: Fuel) {
        self.sh.current.set(Some(self.task));
        self.sh.base.set(fuel.base);
        if let Some(m) = &self.module {
            unsafe { set_counter(self.l, m, fuel.counter) };
        }
    }

    fn settle(&mut self) {
        let Some(m) = &self.module else { return };
        let c = unsafe { counter(self.l, m) };
        let used = (self.sh.base.get() - c).max(0.0);
        self.sh
            .k
            .charge(self.task, if used >= u64::MAX as f64 { u64::MAX } else { used as u64 });
        self.sh.base.set(c);
    }

    fn refresh(&mut self) {
        let a = counter_of(self.sh.k.allowance(self.task));
        self.give(Fuel {
            counter: a,
            base: a,
            bounded: true,
        });
    }
}

/// `dcall(id, method, ...)`: a call through a reference in deterministic mode.
unsafe extern "C-unwind" fn k_dcall(l: *mut ffi::lua_State) -> c_int {
    unsafe {
        let sh = shared(l);
        let id = ffi::lua_tonumber(l, 1) as u64;
        let method = String::from_utf8_lossy(bytes(l, 2)).into_owned();
        let args = match args_from(l, sh, 3) {
            Ok(a) => a,
            Err(e) => {
                drop(method);
                raise(l, &e)
            }
        };
        let budget = sh.det_budget.borrow().clone().unwrap_or_else(BudgetCell::unlimited);
        // The callee may run in this state too, on the same counter: settle before, start afresh after.
        let module = sh.module.get();
        if let Some(m) = module {
            let c = counter(l, &m);
            let used = (sh.base.get() - c).max(0.0);
            budget.charge_cpu(if used >= u64::MAX as f64 { u64::MAX } else { used as u64 });
            sh.base.set(c);
        }
        let r = sh.k.call_deterministic(crate::mint(id), &method, &args, &budget);
        if let Some(m) = module {
            let a = counter_of(budget.cpu_left());
            set_counter(l, &m, a);
            sh.base.set(a);
        }
        *sh.det_budget.borrow_mut() = Some(budget);
        drop((method, args));
        match r {
            Ok(v) => {
                push(l, sh, &v, 0);
                1
            }
            Err(f) => {
                fail_value(l, sh, &f);
                drop(f);
                ffi::lua_error(l)
            }
        }
    }
}

unsafe fn push_promise(l: *mut ffi::lua_State, sh: &Shared, p: Promise) -> u64 {
    unsafe {
        let id = sh.next_promise.get() + 1;
        sh.next_promise.set(id);
        sh.promises.borrow_mut().insert(id, p);
        let ud = ffi::lua_newuserdata(l, 8) as *mut u64;
        *ud = id;
        reg_get(l, sh.promise_mt.get());
        ffi::lua_setmetatable(l, -2);
        id
    }
}

unsafe fn promise_at(l: *mut ffi::lua_State, sh: &Shared, idx: c_int) -> Option<Promise> {
    unsafe {
        if ffi::lua_type(l, idx) != ffi::LUA_TUSERDATA || ffi::lua_getmetatable(l, idx) == 0 {
            return None;
        }
        reg_get(l, sh.promise_mt.get());
        let ok = ffi::lua_rawequal(l, -1, -2) != 0;
        ffi::lua_settop(l, -3);
        if !ok {
            return None;
        }
        let id = *(ffi::lua_touserdata(l, idx) as *const u64);
        sh.promises.borrow().get(&id).cloned()
    }
}

unsafe extern "C-unwind" fn k_promise_gc(l: *mut ffi::lua_State) -> c_int {
    unsafe {
        let sh = shared(l);
        let id = *(ffi::lua_touserdata(l, 1) as *const u64);
        let p = sh.promises.borrow_mut().remove(&id);
        drop(p);
        0
    }
}

/// `start(id, method, ...)`: a call that doesn't wait; returns its promise.
unsafe extern "C-unwind" fn k_start(l: *mut ffi::lua_State) -> c_int {
    unsafe {
        let sh = shared(l);
        let Some(task) = sh.current.get() else {
            raise(l, "start runs inside a task")
        };
        if ffi::lua_type(l, 2) != ffi::LUA_TSTRING {
            raise(l, "start takes a reference and a method name");
        }
        let id = ffi::lua_tonumber(l, 1) as u64;
        let method: Rc<str> = String::from_utf8_lossy(bytes(l, 2)).into();
        let args = match args_from(l, sh, 3) {
            Ok(a) => a,
            Err(e) => {
                drop(method);
                raise(l, &e)
            }
        };
        let p = sh.k.call(task, crate::mint(id), method, args);
        push_promise(l, sh, p);
        1
    }
}

/// `spawn(budget id or nil, f, ...)`: runs `f(...)` as a child task in this instance; returns its promise.
unsafe extern "C-unwind" fn k_spawn(l: *mut ffi::lua_State) -> c_int {
    unsafe {
        let sh = shared(l);
        let Some(task) = sh.current.get() else {
            raise(l, "spawn runs inside a task")
        };
        if ffi::lua_type(l, 2) != ffi::LUA_TFUNCTION {
            raise(l, "spawn takes a function");
        }
        let budget = if ffi::lua_type(l, 1) == ffi::LUA_TNUMBER {
            match sh.k.budget_cell(crate::mint(ffi::lua_tonumber(l, 1) as u64)) {
                Ok(b) => Some(b),
                Err(_) => raise(l, "not a budget"),
            }
        } else {
            None
        };
        let n = ffi::lua_gettop(l) - 2;
        let co = ffi::lua_newthread(l);
        ffi::lua_insert(l, 2);
        ffi::lua_xmove(l, co, n + 1);
        let co_slot = ffi::luaL_ref(l, ffi::LUA_REGISTRYINDEX);
        let Some(inst) = sh.me.borrow().upgrade() else {
            raise(l, "the instance is gone")
        };
        let k = sh.k.clone();
        let p = sh.k.spawn(task, budget, move |t| {
            Box::pin(async move { inst.drive(k, t, co_slot, n, false).await.map(Finished::value) })
        });
        push_promise(l, sh, p);
        1
    }
}

unsafe extern "C-unwind" fn k_cancel(l: *mut ffi::lua_State) -> c_int {
    unsafe {
        let sh = shared(l);
        let Some(p) = promise_at(l, sh, 1) else {
            raise(l, "cancel takes a promise")
        };
        if let Some(t) = p.task() {
            sh.k.cancel(t, Fail::Cancelled);
        }
        0
    }
}

/// `load(text, name, env, tick)`: instruments `text` to charge through `tick`, loads it as text, and returns it
/// as a function running in `env`; or nil and the error.
unsafe extern "C-unwind" fn k_load(l: *mut ffi::lua_State) -> c_int {
    unsafe {
        let src = String::from_utf8_lossy(bytes(l, 1)).into_owned();
        let name = if ffi::lua_type(l, 2) == ffi::LUA_TSTRING {
            format!("={}", String::from_utf8_lossy(bytes(l, 2)))
        } else {
            "=load".to_string()
        };
        let text = match instrument::instrument(&src, instrument::Mode::Nested) {
            Ok(t) => t,
            Err(e) => {
                let msg = format!("{e}");
                drop((src, name));
                ffi::lua_pushnil(l);
                ffi::lua_pushlstring(l, msg.as_ptr() as *const c_char, msg.len());
                drop(msg);
                return 2;
            }
        };
        drop(src);
        let cname = CString::new(name).unwrap_or_default();
        let status = loadbufferx(
            l,
            text.as_ptr() as *const c_char,
            text.len(),
            cname.as_ptr(),
            c"t".as_ptr(),
        );
        drop((text, cname));
        if status != 0 {
            ffi::lua_pushnil(l);
            ffi::lua_insert(l, -2);
            return 2;
        }
        ffi::lua_pushvalue(l, 4);
        ffi::lua_call(l, 1, 1);
        ffi::lua_pushvalue(l, 3);
        ffi::lua_setfenv(l, -2);
        1
    }
}

pub struct LuaInstance {
    id: InstanceId,
    budget: Arc<BudgetCell>,
    source: String,
    text: String,
    state: State,
    module: Cell<Option<Module>>,
    exports: Cell<c_int>,
    /// Each export's name as a Lua string, by registry slot, so a call looks it up without making one.
    keys: RefCell<HashMap<Rc<str>, c_int>>,
    refs: RefCell<Value>,
    det: RefCell<Option<Rc<(State, Module)>>>,
    det_depth: Cell<u32>,
}

impl Runtime for Lua {
    fn load(
        &self,
        k: &KernelRef,
        id: InstanceId,
        source: &[u8],
        budget: Arc<BudgetCell>,
    ) -> Result<Rc<dyn Instance>, Fail> {
        let src = std::str::from_utf8(source).map_err(|_| Fail::msg("Lua source is text"))?;
        let text = instrument::instrument_with_library(src, LIBRARY).map_err(|e| Fail::msg(format!("{e}")))?;
        let state = State::new(k, budget.clone(), false)?;
        let inst = Rc::new(LuaInstance {
            id,
            budget,
            source: src.to_string(),
            text,
            state,
            module: Cell::new(None),
            exports: Cell::new(0),
            keys: RefCell::new(HashMap::new()),
            refs: RefCell::new(Value::Nil),
            det: RefCell::new(None),
            det_depth: Cell::new(0),
        });
        *inst.state.shared.me.borrow_mut() = Rc::downgrade(&inst);
        Ok(inst)
    }
}

/// How a task ended: with a value, or (for the top level) with its first result kept in the registry.
enum Finished {
    Value(Value),
    Kept(c_int),
}

impl Finished {
    fn value(self) -> Value {
        match self {
            Finished::Value(v) => v,
            Finished::Kept(_) => Value::Nil,
        }
    }
}

/// What a resumed task asked for.
enum Ask {
    Done(Result<Finished, Fail>),
    Await(Promise),
}

/// Gives a coroutine's registry slot back when its task ends, however it ends: to the idle pool when it
/// finished normally (its stack is empty and it can run another function), else to the registry.
struct Slot(Rc<LuaInstance>, c_int, Cell<bool>);

impl Drop for Slot {
    fn drop(&mut self) {
        let st = &self.0.state;
        let mut idle = st.idle.borrow_mut();
        if self.2.get() && idle.len() < IDLE_COROUTINES {
            idle.push(self.1);
        } else {
            drop(idle);
            st.unref(self.1);
        }
    }
}

/// Where a resumed coroutine stopped: finished, or waiting on a promise.
enum Step {
    Done(Result<Finished, Fail>),
    Wait(Promise),
}

impl LuaInstance {
    fn module(&self) -> Module {
        self.module.get().expect("the module was started")
    }

    /// Runs the coroutine in registry slot `co` until it finishes, answering its calls and awaits. `nargs`
    /// values are already on its stack for the first resume.
    async fn drive(
        self: Rc<Self>,
        k: KernelRef,
        task: TaskId,
        co_slot: c_int,
        nargs: c_int,
        keep: bool,
    ) -> Result<Finished, Fail> {
        let slot = Slot(self.clone(), co_slot, Cell::new(false));
        match self.step(&k, task, &slot, nargs, keep, None) {
            Step::Done(o) => o,
            Step::Wait(p) => self.wait_from(k, task, slot, p, keep).await,
        }
    }

    /// Carries a coroutine on after it stopped to wait on `p`.
    async fn wait_from(
        &self,
        k: KernelRef,
        task: TaskId,
        slot: Slot,
        p: Promise,
        keep: bool,
    ) -> Result<Finished, Fail> {
        let mut p = p;
        loop {
            let outcome = p.wait().await;
            let nargs = self.answer(&k, &slot, &outcome)?;
            match self.step(&k, task, &slot, nargs, keep, None) {
                Step::Done(o) => return o,
                Step::Wait(next) => p = next,
            }
        }
    }

    fn thread(&self, slot: &Slot) -> *mut ffi::lua_State {
        unsafe {
            reg_get(self.state.l, slot.1);
            let co = ffi::lua_tothread(self.state.l, -1);
            ffi::lua_settop(self.state.l, -2);
            co
        }
    }

    /// Resumes the coroutine with `nargs` values on its stack, as `task`, until it finishes or waits.
    /// With `fuel` the coroutine runs on the caller's counter and leaves it there (see `Instance::call_now`).
    fn step(
        &self,
        k: &KernelRef,
        task: TaskId,
        slot: &Slot,
        nargs: c_int,
        keep: bool,
        fuel: Option<&mut Fuel>,
    ) -> Step {
        let st = &self.state;
        let co = self.thread(slot);
        let m = self.module();
        let (counter, base) = match &fuel {
            Some(f) => (f.counter, f.base),
            None => {
                let a = counter_of(k.allowance(task));
                if a <= 0.0 {
                    return Step::Done(Err(Fail::Cancelled));
                }
                (a, a)
            }
        };
        st.set_counter(&m, counter);
        st.shared.base.set(base);
        let prev = st.shared.current.replace(Some(task));
        let status = unsafe { ffi::lua_resume_(co, nargs) };
        st.shared.current.set(prev);
        let left = st.counter(&m);
        let unsettled = (st.shared.base.get() - left).max(0.0);
        let charge = |k: &KernelRef| {
            k.charge(
                task,
                if unsettled >= u64::MAX as f64 {
                    u64::MAX
                } else {
                    unsettled as u64
                },
            )
        };
        let stopped = match fuel {
            Some(f) if status == 0 || status > ffi::LUA_YIELD => {
                f.counter = left;
                f.base = st.shared.base.get();
                false
            }
            Some(f) => {
                f.counter = left;
                f.base = left;
                charge(k)
            }
            None => charge(k),
        };
        if st.alloc.refused.get() {
            k.fail_instance(self.id);
            return Step::Done(Err(Fail::Gone));
        }
        if stopped || k.cancelled(task) {
            return Step::Done(Err(Fail::Cancelled));
        }
        match unsafe { self.ask(co, status, keep) } {
            Ask::Done(o) => {
                slot.2.set(status == 0);
                Step::Done(o)
            }
            Ask::Await(p) => Step::Wait(p),
        }
    }

    /// Puts a waited-on outcome on the coroutine's stack as `true, value` or `false, failure`.
    fn answer(&self, k: &KernelRef, slot: &Slot, outcome: &Outcome) -> Result<c_int, Fail> {
        let st = &self.state;
        let co = self.thread(slot);
        let sh = &*st.shared;
        let pushed = protect(st.l, sh, 0, &mut |l| unsafe {
            match outcome {
                Ok(v) => {
                    ffi::lua_pushboolean(l, 1);
                    push(l, sh, v, 0);
                }
                Err(f) => {
                    ffi::lua_pushboolean(l, 0);
                    fail_value(l, sh, f);
                }
            }
        });
        if pushed.is_ok() {
            unsafe { ffi::lua_xmove(st.l, co, 2) };
        } else {
            if st.alloc.refused.get() {
                k.fail_instance(self.id);
                return Err(Fail::Gone);
            }
            unsafe {
                ffi::lua_settop(co, 0);
                ffi::lua_pushboolean(co, 0);
                ffi::lua_pushstring(co, c"the result can't be handed to Lua".as_ptr());
            }
        }
        Ok(2)
    }

    unsafe fn ask(&self, co: *mut ffi::lua_State, status: c_int, keep: bool) -> Ask {
        unsafe {
            let sh = &*self.state.shared;
            match status {
                0 if keep => {
                    ffi::lua_settop(co, 1);
                    ffi::lua_xmove(co, self.state.l, 1);
                    let mut slot = 0;
                    let r = protect(self.state.l, sh, 1, &mut |l| {
                        slot = ffi::luaL_ref(l, ffi::LUA_REGISTRYINDEX)
                    });
                    Ask::Done(r.map(|_| Finished::Kept(slot)).map_err(|e| self.state.fault(e)))
                }
                0 => {
                    let r = if ffi::lua_gettop(co) == 0 {
                        Ok(Value::Nil)
                    } else {
                        read(co, sh, 1, 0).map_err(Fail::msg)
                    };
                    ffi::lua_settop(co, 0);
                    Ask::Done(r.map(Finished::Value))
                }
                ffi::LUA_YIELD => {
                    let n = ffi::lua_gettop(co);
                    if n < 2 || ffi::lua_topointer(co, 1) != sh.sent.get() {
                        ffi::lua_settop(co, 0);
                        return Ask::Done(Err(Fail::msg("a task waits only on a call or a promise")));
                    }
                    let ask = match promise_at(co, sh, 3) {
                        Some(p) => Ask::Await(p),
                        None => Ask::Done(Err(Fail::msg("await takes a promise"))),
                    };
                    ffi::lua_settop(co, 0);
                    ask
                }
                _ => {
                    let e = read_error(co, sh);
                    ffi::lua_settop(co, 0);
                    Ask::Done(Err(Fail::Error(e)))
                }
            }
        }
    }

    /// The common call, made without a protected call: an idle coroutine, a known export, and `n` arguments that
    /// are numbers, booleans or nil (pushed by `push_arg`), none of which allocates (an idle coroutine's stack
    /// holds them). `None` when the call isn't that.
    fn scalar_call(
        &self,
        method: &str,
        n: c_int,
        missing: &mut bool,
        push_arg: &mut dyn FnMut(*mut ffi::lua_State, c_int),
    ) -> Option<(c_int, c_int)> {
        if n >= 16 {
            return None;
        }
        let key = *self.keys.borrow().get(method)?;
        let slot = self.state.idle.borrow_mut().pop()?;
        unsafe {
            reg_get(self.state.l, slot);
            let co = ffi::lua_tothread(self.state.l, -1);
            ffi::lua_settop(self.state.l, -2);
            reg_get(co, self.exports.get());
            reg_get(co, key);
            ffi::lua_rawget(co, -2);
            ffi::lua_remove(co, -2);
            if ffi::lua_type(co, -1) != ffi::LUA_TFUNCTION {
                *missing = true;
            }
            for i in 0..n {
                push_arg(co, i);
            }
        }
        Some((slot, n))
    }

    /// Makes a coroutine in the registry with a function and its arguments on its stack: `push_f` pushes them
    /// and returns how many arguments it pushed.
    fn coroutine(&self, push_f: &mut dyn FnMut(*mut ffi::lua_State) -> c_int) -> Result<(c_int, c_int), Fail> {
        let mut out = (0, 0);
        let reuse = self.state.idle.borrow_mut().pop();
        protect(self.state.l, &self.state.shared, 0, &mut |l| unsafe {
            let co = match reuse {
                Some(slot) => {
                    reg_get(l, slot);
                    ffi::lua_tothread(l, -1)
                }
                None => ffi::lua_newthread(l),
            };
            let n = push_f(l);
            ffi::luaL_checkstack(co, n + 1, ptr::null());
            ffi::lua_xmove(l, co, n + 1);
            ffi::lua_settop(l, -2);
            out = (
                reuse.unwrap_or_else(|| {
                    ffi::lua_pushthread(co);
                    ffi::lua_xmove(co, l, 1);
                    ffi::luaL_ref(l, ffi::LUA_REGISTRYINDEX)
                }),
                n,
            );
        })
        .map_err(|e| self.state.fault(e))?;
        Ok(out)
    }
}

impl Instance for LuaInstance {
    fn init(self: Rc<Self>, k: KernelRef, task: TaskId, refs: Value) -> LocalFuture<Result<Vec<Rc<str>>, Fail>> {
        Box::pin(async move {
            let chunk = self.state.load_chunk(&self.text, "module")?;
            let m = self.state.start_module(chunk)?;
            self.state.unref(chunk);
            protect(self.state.l, &self.state.shared, 0, &mut |l| unsafe {
                self.state.fresh_env(l, &m);
                ffi::lua_settop(l, -2);
            })
            .map_err(|e| self.state.fault(e))?;
            self.module.set(Some(m));
            *self.refs.borrow_mut() = refs.clone();
            let sh = &*self.state.shared;
            let (co, n) = self.coroutine(&mut |co| unsafe {
                reg_get(co, m.body);
                push(co, sh, &refs, 0);
                1
            })?;
            let Finished::Kept(slot) = self.clone().drive(k, task, co, n, true).await? else {
                unreachable!("the top level's result is kept")
            };
            let l = self.state.l;
            let mut names = Vec::new();
            let mut is_table = false;
            unsafe {
                reg_get(l, slot);
                if ffi::lua_type(l, -1) == ffi::LUA_TTABLE {
                    is_table = true;
                    ffi::lua_pushnil(l);
                    while ffi::lua_next(l, -2) != 0 {
                        if ffi::lua_type(l, -2) == ffi::LUA_TSTRING && ffi::lua_type(l, -1) == ffi::LUA_TFUNCTION {
                            names.push(Rc::<str>::from(String::from_utf8_lossy(bytes(l, -2)).as_ref()));
                        }
                        ffi::lua_settop(l, -2);
                    }
                }
                ffi::lua_settop(l, -2);
            }
            if !is_table {
                self.state.unref(slot);
                return Err(Fail::msg("a module's top level returns a table of functions"));
            }
            names.sort();
            self.exports.set(slot);
            let mut keys = HashMap::new();
            protect(l, &self.state.shared, 0, &mut |l| unsafe {
                for n in &names {
                    ffi::lua_pushlstring(l, n.as_ptr() as *const c_char, n.len());
                    keys.insert(n.clone(), ffi::luaL_ref(l, ffi::LUA_REGISTRYINDEX));
                }
            })
            .map_err(|e| self.state.fault(e))?;
            *self.keys.borrow_mut() = keys;
            Ok(names)
        })
    }

    fn call(self: Rc<Self>, k: KernelRef, task: TaskId, method: Rc<str>, args: Vec<Value>) -> LocalFuture<Outcome> {
        match self.call_now(k, task, &method, Args::Values(args), None) {
            Started::Done(o) => Box::pin(std::future::ready(o)),
            Started::Waiting(f) => f,
        }
    }

    fn call_now(
        self: Rc<Self>,
        k: KernelRef,
        task: TaskId,
        method: &str,
        args: Args,
        fuel: Option<&mut Fuel>,
    ) -> Started {
        let sh = &*self.state.shared;
        let exports = self.exports.get();
        let mut missing = false;
        let mut lua = None;
        let values = match args {
            Args::Native(n) => match n.as_any().downcast_mut::<LuaArgs>() {
                Some(la) => {
                    lua = Some(LuaArgs { ..*la });
                    Vec::new()
                }
                None => match n.values() {
                    Ok(v) => v,
                    Err(f) => return Started::Done(Err(f)),
                },
            },
            Args::Values(v) => v,
        };
        let mut copied = Ok(());
        let quick = match &lua {
            Some(la) if la.scalar() => self.scalar_call(method, la.len(), &mut missing, &mut |co, i| unsafe {
                let at = la.from + i;
                match ffi::lua_type(la.l, at) {
                    ffi::LUA_TBOOLEAN => ffi::lua_pushboolean(co, ffi::lua_toboolean(la.l, at)),
                    ffi::LUA_TNUMBER => ffi::lua_pushnumber(co, ffi::lua_tonumber(la.l, at)),
                    _ => ffi::lua_pushnil(co),
                }
            }),
            Some(_) => None,
            None if values
                .iter()
                .all(|v| matches!(v, Value::Nil | Value::Bool(_) | Value::Num(_))) =>
            {
                self.scalar_call(method, values.len() as c_int, &mut missing, &mut |co, i| unsafe {
                    match &values[i as usize] {
                        Value::Bool(b) => ffi::lua_pushboolean(co, *b as c_int),
                        Value::Num(n) => ffi::lua_pushnumber(co, *n),
                        _ => ffi::lua_pushnil(co),
                    }
                })
            }
            None => None,
        };
        let made = match quick {
            Some(made) => Ok(made),
            None => self.coroutine(&mut |l| unsafe {
                reg_get(l, exports);
                ffi::lua_pushlstring(l, method.as_ptr() as *const c_char, method.len());
                ffi::lua_rawget(l, -2);
                ffi::lua_remove(l, -2);
                if ffi::lua_type(l, -1) != ffi::LUA_TFUNCTION {
                    missing = true;
                }
                match &lua {
                    Some(la) => {
                        for i in la.from..=la.to {
                            if let Err(e) = copy(la.l, &*la.sh, i, l, sh, 0) {
                                copied = Err(e);
                                ffi::lua_pushnil(l);
                            }
                        }
                        la.len()
                    }
                    None => {
                        for a in &values {
                            push(l, sh, a, 0);
                        }
                        values.len() as c_int
                    }
                }
            }),
        };
        let (co, n) = match made {
            Ok(x) => x,
            Err(f) => return Started::Done(Err(f)),
        };
        let slot = Slot(self.clone(), co, Cell::new(false));
        if let Err(e) = copied {
            return Started::Done(Err(Fail::msg(e)));
        }
        if missing {
            return Started::Done(Err(Fail::msg(format!("the module has no export {method}"))));
        }
        match self.step(&k, task, &slot, n, false, fuel) {
            Step::Done(o) => Started::Done(o.map(Finished::value)),
            Step::Wait(p) => Started::Waiting(Box::pin(async move {
                self.wait_from(k, task, slot, p, false).await.map(Finished::value)
            })),
        }
    }

    fn call_deterministic(&self, k: KernelRef, method: &str, args: &[Value], budget: &Arc<BudgetCell>) -> Outcome {
        let det = self.det_state(&k)?;
        let (st, m) = (&det.0, det.1);
        let sh = &*st.shared;
        let l = st.l;
        if self.det_depth.get() == 0 {
            unsafe { ffi::lua_gc(l, ffi::LUA_GCSTOP, 0) };
        }
        self.det_depth.set(self.det_depth.get() + 1);
        let saved = (sh.det_budget.replace(Some(budget.clone())), sh.base.get());
        let r = self.run_deterministic(st, &m, method, args, budget);
        *sh.det_budget.borrow_mut() = saved.0;
        sh.base.set(saved.1);
        self.det_depth.set(self.det_depth.get() - 1);
        if self.det_depth.get() == 0 {
            unsafe {
                ffi::lua_gc(l, ffi::LUA_GCRESTART, 0);
                ffi::lua_gc(l, ffi::LUA_GCSTEP, 0);
            }
        }
        if st.alloc.refused.get() {
            k.fail_instance(self.id);
            return Err(Fail::Gone);
        }
        r
    }
}

impl LuaInstance {
    /// The install's deterministic state: the chunk runs once there; each call runs its body again in a fresh
    /// environment, so module state starts from nothing while the library is made once.
    fn det_state(&self, k: &KernelRef) -> Result<Rc<(State, Module)>, Fail> {
        if let Some(d) = self.det.borrow().as_ref() {
            return Ok(d.clone());
        }
        let st = State::new(k, self.budget.clone(), true)?;
        let text =
            instrument::instrument_with_library(&self.source, &det_library()).map_err(|e| Fail::msg(format!("{e}")))?;
        let chunk = st.load_chunk(&text, "module")?;
        let m = st.start_module(chunk)?;
        st.unref(chunk);
        let d = Rc::new((st, m));
        *self.det.borrow_mut() = Some(d.clone());
        Ok(d)
    }

    fn run_deterministic(
        &self,
        st: &State,
        m: &Module,
        method: &str,
        args: &[Value],
        budget: &Arc<BudgetCell>,
    ) -> Outcome {
        let sh = &*st.shared;
        let top = unsafe { ffi::lua_gettop(st.l) };
        let start = counter_of(budget.cpu_left());
        st.set_counter(m, start);
        sh.base.set(start);
        let refs = self.refs.borrow().clone();
        let mut out: Outcome = Err(Fail::msg("the call didn't run"));
        let ran = protect(st.l, sh, 0, &mut |l| unsafe {
            st.fresh_env(l, m);
            reg_get(l, m.body);
            push(l, sh, &refs, 0);
            let status = ffi::lua_pcall(l, 1, 1, 0);
            reg_get(l, m.body);
            ffi::lua_pushvalue(l, 1);
            ffi::lua_setfenv(l, -2);
            ffi::lua_settop(l, -2);
            if status != 0 {
                out = Err(Fail::Error(read_error(l, sh)));
                return;
            }
            if ffi::lua_type(l, -1) != ffi::LUA_TTABLE {
                out = Err(Fail::msg("a module's top level returns a table of functions"));
                return;
            }
            ffi::lua_pushlstring(l, method.as_ptr() as *const c_char, method.len());
            ffi::lua_rawget(l, -2);
            if ffi::lua_type(l, -1) != ffi::LUA_TFUNCTION {
                out = Err(Fail::msg(format!("the module has no export {method}")));
                return;
            }
            for a in args {
                push(l, sh, a, 0);
            }
            if ffi::lua_pcall(l, args.len() as c_int, 1, 0) != 0 {
                out = Err(Fail::Error(read_error(l, sh)));
                return;
            }
            out = read(l, sh, -1, 0).map_err(Fail::msg);
        });
        unsafe { ffi::lua_settop(st.l, top) };
        let used = (sh.base.get() - st.counter(m)).max(0.0);
        budget.charge_cpu(if used >= u64::MAX as f64 { u64::MAX } else { used as u64 });
        if let Err(e) = ran {
            return Err(st.fault(e));
        }
        if out.is_err() && budget.cpu_out() {
            return Err(Fail::Cancelled);
        }
        out
    }
}
