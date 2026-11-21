//! The JavaScript runtime: V8, one isolate per install.
//!
//! A module's source is the body of a function taking `refs`; it returns its exports (an object of functions),
//! or a promise of them. A reference is a frozen object with no prototype whose methods call through it; in a
//! task a call returns a promise, in deterministic mode its value. Modules see the language and nothing of a
//! host: no `WebAssembly`, shared memory or `console`, no `Math.random`, no current time; `import()` is refused.
//!
//! A task is whatever runs on behalf of one export call. Each call into V8 sets the continuation-preserved
//! embedder data to the task, so a reference called from code after an `await` is charged to the task that
//! awaited. CPU is time converted to fuel at `JS_FUEL_PER_MS`; a watchdog thread terminates execution when a
//! task's allowance runs out. A termination that happens while promise jobs run discards every queued job, so
//! then the instance fails, since the jobs of other tasks may have been lost; one inside a task's own call stops
//! only that task.
//!
//! Memory: the isolate's heap limit is the install's budget, the heap's size is charged to it after each entry,
//! and array buffers are allocated from it. Deterministic calls run in a second isolate of the install, in a new
//! context each time, without `Date`, `Intl`, the locale methods, `WeakRef` or `FinalizationRegistry`.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap};
use std::ffi::c_void;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, Once};
use std::task::{Poll, Waker};
use std::time::{Duration, Instant};

use crate::budget::BudgetCell;
use crate::kernel::{InstanceId, KernelRef, LocalFuture, Promise, TaskId};
use crate::runtime::{Instance, Runtime};
use crate::value::{Fail, Outcome, Ref, Value};

/// Fuel charged per millisecond of V8 running: one per nanosecond.
pub const JS_FUEL_PER_MS: u64 = 1_000_000;
/// The heap a V8 isolate needs before it runs anything.
const MIN_HEAP: u64 = 8 << 20;
/// V8's own ceiling on a heap.
const MAX_HEAP: u64 = 4 << 30;
const MAX_DEPTH: usize = 200;

const SETUP: &str = r#"(function (deterministic) {
  "use strict";
  const g = globalThis;
  for (const name of ["SharedArrayBuffer", "Atomics", "WebAssembly", "console"]) delete g[name];
  delete Math.random;
  if (deterministic) {
    for (const name of ["Date", "Intl", "WeakRef", "FinalizationRegistry"]) delete g[name];
    const locale = [
      [String.prototype, ["localeCompare", "toLocaleUpperCase", "toLocaleLowerCase"]],
      [Number.prototype, ["toLocaleString"]],
      [BigInt.prototype, ["toLocaleString"]],
      [Array.prototype, ["toLocaleString"]],
      [Object.getPrototypeOf(Uint8Array.prototype), ["toLocaleString"]],
      [Object.prototype, ["toLocaleString"]],
    ];
    for (const [p, names] of locale) for (const n of names) delete p[n];
  } else {
    const RealDate = g.Date;
    const now = () => { throw new TypeError("the current time is not available; it is a reference"); };
    const SafeDate = function Date(...a) {
      if (!new.target || a.length === 0) now();
      return Reflect.construct(RealDate, a, new.target);
    };
    SafeDate.prototype = RealDate.prototype;
    SafeDate.UTC = RealDate.UTC;
    SafeDate.parse = RealDate.parse;
    SafeDate.now = now;
    Object.defineProperty(RealDate.prototype, "constructor", { value: SafeDate, writable: true, configurable: true });
    g.Date = SafeDate;
  }
})"#;

static INIT: Once = Once::new();

fn init_v8() {
    INIT.call_once(|| {
        let platform = v8::new_default_platform(0, false).make_shared();
        v8::V8::initialize_platform(platform);
        v8::V8::initialize();
    });
}

/// When to terminate which isolate, and the flag that says it was.
type Deadline = (Instant, v8::IsolateHandle, Arc<AtomicBool>);

/// Terminates an isolate's execution when its deadline passes, unless it was disarmed first.
struct Watchdog {
    slots: Mutex<BTreeMap<u64, Deadline>>,
    changed: Condvar,
    next: Mutex<u64>,
}

fn watchdog() -> &'static Watchdog {
    static W: std::sync::OnceLock<&'static Watchdog> = std::sync::OnceLock::new();
    W.get_or_init(|| {
        let w: &'static Watchdog = Box::leak(Box::new(Watchdog {
            slots: Mutex::new(BTreeMap::new()),
            changed: Condvar::new(),
            next: Mutex::new(0),
        }));
        std::thread::Builder::new()
            .name("kernel-js-watchdog".into())
            .spawn(move || {
                let mut slots = w.slots.lock().unwrap();
                loop {
                    let now = Instant::now();
                    let mut soonest: Option<Instant> = None;
                    slots.retain(|_, (at, handle, fired)| {
                        if *at <= now {
                            fired.store(true, Ordering::SeqCst);
                            handle.terminate_execution();
                            false
                        } else {
                            soonest = Some(soonest.map_or(*at, |s| s.min(*at)));
                            true
                        }
                    });
                    slots = match soonest {
                        Some(s) => w.changed.wait_timeout(slots, s - now).unwrap().0,
                        None => w.changed.wait(slots).unwrap(),
                    };
                }
            })
            .expect("the watchdog thread");
        w
    })
}

struct Armed(u64);

impl Armed {
    fn arm(handle: v8::IsolateHandle, fuel: u64, fired: Arc<AtomicBool>) -> Option<Armed> {
        if fuel == u64::MAX {
            return None;
        }
        let w = watchdog();
        let id = {
            let mut n = w.next.lock().unwrap();
            *n += 1;
            *n
        };
        let at = Instant::now() + Duration::from_nanos(fuel.saturating_mul(1_000_000) / JS_FUEL_PER_MS);
        w.slots.lock().unwrap().insert(id, (at, handle, fired));
        w.changed.notify_one();
        Some(Armed(id))
    }
}

impl Drop for Armed {
    fn drop(&mut self) {
        watchdog().slots.lock().unwrap().remove(&self.0);
    }
}

fn fuel_of(d: Duration) -> u64 {
    (d.as_nanos() as u64).saturating_mul(JS_FUEL_PER_MS) / 1_000_000
}

/// Array buffers' memory, taken from the install's budget.
struct Buffers {
    budget: Arc<BudgetCell>,
    refused: Arc<AtomicBool>,
}

unsafe extern "C" fn ab_allocate(h: &Buffers, len: usize) -> *mut c_void {
    unsafe { ab_alloc(h, len, true) }
}

unsafe extern "C" fn ab_allocate_uninit(h: &Buffers, len: usize) -> *mut c_void {
    unsafe { ab_alloc(h, len, false) }
}

unsafe fn ab_alloc(h: &Buffers, len: usize, zero: bool) -> *mut c_void {
    if !h.budget.take_mem(len as u64) {
        h.refused.store(true, Ordering::SeqCst);
        return std::ptr::null_mut();
    }
    let layout = std::alloc::Layout::from_size_align(len.max(1), 16).unwrap();
    let p = unsafe {
        if zero {
            std::alloc::alloc_zeroed(layout)
        } else {
            std::alloc::alloc(layout)
        }
    };
    if p.is_null() {
        h.budget.give_mem(len as u64);
    }
    p as *mut c_void
}

unsafe extern "C" fn ab_free(h: &Buffers, p: *mut c_void, len: usize) {
    if !p.is_null() {
        unsafe {
            std::alloc::dealloc(
                p as *mut u8,
                std::alloc::Layout::from_size_align(len.max(1), 16).unwrap(),
            )
        };
        h.budget.give_mem(len as u64);
    }
}

unsafe extern "C" fn ab_drop(h: *const Buffers) {
    drop(unsafe { Arc::from_raw(h) });
}

const AB_VTABLE: v8::RustAllocatorVtable<Buffers> = v8::RustAllocatorVtable {
    allocate: ab_allocate,
    allocate_uninitialized: ab_allocate_uninit,
    free: ab_free,
    drop: ab_drop,
};

/// Wasm memory is allocated outside the array buffer allocator, so modules get none.
unsafe extern "C" fn no_wasm(_: v8::Local<v8::Context>, _: v8::Local<v8::String>) -> bool {
    false
}

extern "C" fn near_heap_limit(data: *mut c_void, current: usize, _initial: usize) -> usize {
    let iso = unsafe { &*(data as *const IsolateState) };
    iso.refused.store(true, Ordering::SeqCst);
    iso.handle.terminate_execution();
    current * 2
}

/// The reference and method a proxy's method function calls.
type Method = (Ref, Rc<str>);

/// A call in flight, with the resolver of the promise JS holds for it.
type Pending = (Promise, v8::Global<v8::PromiseResolver>);

/// What V8's callbacks reach: the kernel, the calls in flight, the proxies made.
struct Shared {
    k: KernelRef,
    det: bool,
    /// Calls made by each task, with the resolver of the promise handed to JS.
    pending: RefCell<HashMap<TaskId, Vec<Pending>>>,
    /// Drivers to wake when promise jobs ran, since they may have settled what a driver waits on.
    wakers: RefCell<HashMap<TaskId, Waker>>,
    proxies: RefCell<HashMap<u64, v8::Global<v8::Object>>>,
    /// What each proxy method calls, at an address that stays put for the method functions' data.
    methods: RefCell<HashMap<(u64, Rc<str>), Box<Method>>>,
    template: RefCell<Option<v8::Global<v8::ObjectTemplate>>>,
    det_budget: RefCell<Option<Arc<BudgetCell>>>,
}

/// The parts of an isolate the near-heap-limit callback and the watchdog reach, from any thread.
struct IsolateState {
    handle: v8::IsolateHandle,
    refused: Arc<AtomicBool>,
}

/// An isolate entered only while it is used, so installs can be dropped in any order and a call can enter
/// another install's isolate from inside its own.
struct Owned(v8::OwnedIsolate);

impl Owned {
    fn lock(&mut self) -> Inside<'_> {
        unsafe { self.0.enter() };
        Inside(&mut self.0)
    }
}

impl Drop for Owned {
    fn drop(&mut self) {
        unsafe { self.0.enter() };
    }
}

struct Inside<'a>(&'a mut v8::OwnedIsolate);

impl std::ops::Deref for Inside<'_> {
    type Target = v8::Isolate;
    fn deref(&self) -> &v8::Isolate {
        self.0
    }
}

impl std::ops::DerefMut for Inside<'_> {
    fn deref_mut(&mut self) -> &mut v8::Isolate {
        self.0
    }
}

impl Drop for Inside<'_> {
    fn drop(&mut self) {
        unsafe { self.0.exit() };
    }
}

struct Iso {
    isolate: Owned,
    shared: Rc<Shared>,
    state: Box<IsolateState>,
    budget: Arc<BudgetCell>,
    /// Heap bytes currently charged to the budget.
    charged: Cell<u64>,
}

impl Drop for Iso {
    fn drop(&mut self) {
        self.budget.give_mem(self.charged.get());
    }
}

impl Iso {
    fn new(k: &KernelRef, budget: Arc<BudgetCell>, det: bool) -> Result<Iso, Fail> {
        init_v8();
        let heap = budget.mem_left().min(MAX_HEAP);
        if heap < MIN_HEAP {
            return Err(Fail::msg("the install's memory budget can't hold a V8 isolate"));
        }
        let refused = Arc::new(AtomicBool::new(false));
        let buffers = Arc::new(Buffers {
            budget: budget.clone(),
            refused: refused.clone(),
        });
        let allocator = unsafe { v8::new_rust_allocator(Arc::into_raw(buffers), &AB_VTABLE) };
        let params = v8::CreateParams::default()
            .heap_limits(0, heap as usize)
            .array_buffer_allocator(allocator);
        let mut isolate = v8::Isolate::new(params);
        isolate.set_microtasks_policy(v8::MicrotasksPolicy::Explicit);
        isolate.set_allow_wasm_code_generation_callback(no_wasm);
        let state = Box::new(IsolateState {
            handle: isolate.thread_safe_handle(),
            refused,
        });
        isolate.add_near_heap_limit_callback(near_heap_limit, &*state as *const IsolateState as *mut c_void);
        let shared = Rc::new(Shared {
            k: k.clone(),
            det,
            pending: RefCell::default(),
            wakers: RefCell::default(),
            proxies: RefCell::default(),
            methods: RefCell::default(),
            template: RefCell::new(None),
            det_budget: RefCell::new(None),
        });
        isolate.set_slot(shared.clone());
        {
            let isolate = &mut isolate;
            v8::scope!(let scope, isolate);
            let t = v8::ObjectTemplate::new(scope);
            t.set_internal_field_count(1);
            let g = v8::Global::new(scope, t);
            *shared.template.borrow_mut() = Some(g);
        }
        unsafe { isolate.exit() };
        Ok(Iso {
            isolate: Owned(isolate),
            shared,
            state,
            budget,
            charged: Cell::new(0),
        })
    }

    fn shared(&self) -> Rc<Shared> {
        self.shared.clone()
    }

    /// Charges the heap's size to the budget; false when the budget refuses.
    fn settle_heap(&mut self) -> bool {
        let used = self.isolate.lock().get_heap_statistics().total_physical_size() as u64;
        let had = self.charged.get();
        if used > had {
            if !self.budget.take_mem(used - had) {
                return false;
            }
        } else {
            self.budget.give_mem(had - used);
        }
        self.charged.set(used);
        true
    }

    fn refused(&self) -> bool {
        self.state.refused.load(Ordering::SeqCst)
    }

    /// Makes a context with the kernel's setup run in it.
    fn context(&mut self, det: bool) -> Result<v8::Global<v8::Context>, Fail> {
        let mut locker = self.isolate.lock();
        let isolate = &mut *locker;
        v8::scope!(let scope, isolate);
        let ctx = v8::Context::new(scope, Default::default());
        let scope = &mut v8::ContextScope::new(scope, ctx);
        let src = v8::String::new(scope, SETUP).unwrap();
        let f = v8::Script::compile(scope, src, None)
            .and_then(|s| s.run(scope))
            .ok_or_else(|| Fail::msg("the JS setup"))?;
        let f: v8::Local<v8::Function> = f.try_into().map_err(|_| Fail::msg("the JS setup"))?;
        let recv = v8::undefined(scope).into();
        let arg = v8::Boolean::new(scope, det).into();
        f.call(scope, recv, &[arg]).ok_or_else(|| Fail::msg("the JS setup"))?;
        Ok(v8::Global::new(scope, ctx))
    }
}

fn iso_refused(refused: &AtomicBool) -> bool {
    refused.load(Ordering::SeqCst)
}

fn shared_of(isolate: &v8::Isolate) -> Rc<Shared> {
    isolate.get_slot::<Rc<Shared>>().unwrap().clone()
}

pub struct Js;

pub struct JsInstance {
    id: InstanceId,
    budget: Arc<BudgetCell>,
    source: String,
    iso: RefCell<Iso>,
    context: v8::Global<v8::Context>,
    exports: RefCell<Option<v8::Global<v8::Object>>>,
    refs: RefCell<Value>,
    det: RefCell<Option<Iso>>,
}

impl Runtime for Js {
    fn load(
        &self,
        k: &KernelRef,
        id: InstanceId,
        source: &[u8],
        budget: Arc<BudgetCell>,
    ) -> Result<Rc<dyn Instance>, Fail> {
        let source = String::from_utf8(source.to_vec()).map_err(|_| Fail::msg("JS source is text"))?;
        let mut iso = Iso::new(k, budget.clone(), false)?;
        let context = iso.context(false)?;
        Ok(Rc::new(JsInstance {
            id,
            budget,
            source,
            iso: RefCell::new(iso),
            context,
            exports: RefCell::new(None),
            refs: RefCell::new(Value::Nil),
            det: RefCell::new(None),
        }))
    }
}

/// Pushes `v` into JS.
fn to_js<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    sh: &Shared,
    v: &Value,
    depth: usize,
) -> Option<v8::Local<'s, v8::Value>> {
    if depth > MAX_DEPTH {
        return None;
    }
    Some(match v {
        Value::Nil => v8::null(scope).into(),
        Value::Bool(b) => v8::Boolean::new(scope, *b).into(),
        Value::Num(n) => v8::Number::new(scope, *n).into(),
        Value::Str(s) => v8::String::new(scope, s)?.into(),
        Value::Bytes(b) => {
            let store = v8::ArrayBuffer::new_backing_store_from_vec(b.to_vec()).make_shared();
            let ab = v8::ArrayBuffer::with_backing_store(scope, &store);
            v8::Uint8Array::new(scope, ab, 0, b.len())?.into()
        }
        Value::List(items) => {
            let mut els = Vec::with_capacity(items.len());
            for x in items.iter() {
                els.push(to_js(scope, sh, x, depth + 1)?);
            }
            v8::Array::new_with_elements(scope, &els).into()
        }
        Value::Map(m) => {
            let o = v8::Object::new(scope);
            for (key, x) in m.iter() {
                let k = v8::String::new(scope, key)?;
                let x = to_js(scope, sh, x, depth + 1)?;
                o.create_data_property(scope, k.into(), x)?;
            }
            o.into()
        }
        Value::Ref(r) => proxy(scope, sh, *r)?.into(),
    })
}

fn proxy<'s>(scope: &mut v8::PinScope<'s, '_>, sh: &Shared, r: Ref) -> Option<v8::Local<'s, v8::Object>> {
    if let Some(g) = sh.proxies.borrow().get(&r.0) {
        return Some(v8::Local::new(scope, g));
    }
    let t = sh.template.borrow().as_ref().map(|t| v8::Local::new(scope, t))?;
    let o = t.new_instance(scope)?;
    let id = v8::Number::new(scope, r.0 as f64);
    o.set_internal_field(0, id.into());
    let null = v8::null(scope).into();
    o.set_prototype(scope, null);
    for m in sh.k.methods(r) {
        let name = v8::String::new(scope, &m)?;
        let target = {
            let mut ms = sh.methods.borrow_mut();
            let b = ms.entry((r.0, m.clone())).or_insert_with(|| Box::new((r, m.clone())));
            &**b as *const Method as *mut c_void
        };
        let data = v8::External::new(scope, target);
        let f = v8::Function::builder(ref_method).data(data.into()).build(scope)?;
        o.create_data_property(scope, name.into(), f.into())?;
    }
    o.set_integrity_level(scope, v8::IntegrityLevel::Frozen)?;
    sh.proxies.borrow_mut().insert(r.0, v8::Global::new(scope, o));
    Some(o)
}

fn ref_of(scope: &mut v8::PinScope, sh: &Shared, o: v8::Local<v8::Object>) -> Option<Ref> {
    if o.internal_field_count() != 1 {
        return None;
    }
    let id = o.get_internal_field(scope, 0)?;
    let id: v8::Local<v8::Value> = id.try_into().ok()?;
    let id = id.number_value(scope)? as u64;
    let same = sh
        .proxies
        .borrow()
        .get(&id)
        .is_some_and(|g| v8::Local::new(scope, g).strict_equals(o.into()));
    same.then_some(Ref(id))
}

/// Reads a JS value as plain data and references.
fn from_js(scope: &mut v8::PinScope, sh: &Shared, v: v8::Local<v8::Value>, depth: usize) -> Result<Value, String> {
    if depth > MAX_DEPTH {
        return Err("a value nests too deep (or holds itself)".into());
    }
    if v.is_null_or_undefined() {
        return Ok(Value::Nil);
    }
    if v.is_boolean() {
        return Ok(Value::Bool(v.boolean_value(scope)));
    }
    if v.is_number() {
        return Ok(Value::Num(v.number_value(scope).unwrap_or(f64::NAN)));
    }
    if v.is_string() {
        return Ok(Value::Str(v.to_rust_string_lossy(scope).into()));
    }
    if v.is_uint8_array() {
        let a: v8::Local<v8::Uint8Array> = v.try_into().unwrap();
        let mut buf = vec![0u8; a.byte_length()];
        a.copy_contents(&mut buf);
        return Ok(Value::Bytes(buf.into()));
    }
    let special = v.is_function()
        || v.is_symbol()
        || v.is_proxy()
        || v.is_promise()
        || v.is_map()
        || v.is_set()
        || v.is_date()
        || v.is_reg_exp()
        || v.is_array_buffer()
        || v.is_array_buffer_view()
        || v.is_big_int()
        || v.is_weak_map()
        || v.is_weak_set();
    if v.is_object() && !special {
        let o: v8::Local<v8::Object> = v.try_into().unwrap();
        if let Some(r) = ref_of(scope, sh, o) {
            return Ok(Value::Ref(r));
        }
        if v.is_array() {
            let a: v8::Local<v8::Array> = v.try_into().unwrap();
            let mut items = Vec::with_capacity(a.length() as usize);
            for i in 0..a.length() {
                let key = v8::String::new(scope, &i.to_string()).unwrap();
                let x = own_data(scope, o, key.into())?.unwrap_or_else(|| v8::undefined(scope).into());
                items.push(from_js(scope, sh, x, depth + 1)?);
            }
            return Ok(Value::List(items.into()));
        }
        let names = o
            .get_own_property_names(scope, v8::GetPropertyNamesArgs::default())
            .ok_or("reading an object's keys")?;
        let mut map = BTreeMap::new();
        for i in 0..names.length() {
            let key = names.get_index(scope, i).ok_or("reading an object's keys")?;
            if let Some(x) = own_data(scope, o, key)? {
                map.insert(
                    key.to_rust_string_lossy(scope).into(),
                    from_js(scope, sh, x, depth + 1)?,
                );
            }
        }
        return Ok(Value::Map(Arc::new(map)));
    }
    Err(format!(
        "a {} is not plain data",
        v.type_of(scope).to_rust_string_lossy(scope)
    ))
}

/// The value of an own data property, read without running any of the module's code; an accessor is refused.
fn own_data<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    o: v8::Local<v8::Object>,
    key: v8::Local<v8::Value>,
) -> Result<Option<v8::Local<'s, v8::Value>>, String> {
    let Ok(key) = v8::Local::<v8::Name>::try_from(key) else {
        return Err("a key must be text".into());
    };
    let d = o.get_own_property_descriptor(scope, key).ok_or("reading a property")?;
    if d.is_undefined() {
        return Ok(None);
    }
    let d = d.to_object(scope).ok_or("reading a property")?;
    let get = v8::String::new(scope, "get").unwrap();
    if d.get(scope, get.into()).is_some_and(|g| !g.is_undefined()) {
        return Err("an accessor property is not data".into());
    }
    let value = v8::String::new(scope, "value").unwrap();
    Ok(d.get(scope, value.into()))
}

/// A thrown value as a failure's value: an error object as its text, anything else as data.
fn thrown(scope: &mut v8::PinScope, sh: &Shared, e: v8::Local<v8::Value>) -> Value {
    if e.is_native_error() {
        return Value::Str(e.to_rust_string_lossy(scope).into());
    }
    from_js(scope, sh, e, 0).unwrap_or_else(|m| Value::Str(m.into()))
}

fn throw(scope: &mut v8::PinScope, msg: &str) {
    let m = v8::String::new(scope, msg).unwrap();
    let e = v8::Exception::type_error(scope, m);
    scope.throw_exception(e);
}

fn fail_to_js<'s>(scope: &mut v8::PinScope<'s, '_>, sh: &Shared, f: &Fail) -> v8::Local<'s, v8::Value> {
    let s = match f {
        Fail::Gone => "gone",
        Fail::Cancelled => "cancelled",
        Fail::Revoked => "revoked",
        Fail::Error(v) => return to_js(scope, sh, v, 0).unwrap_or_else(|| v8::undefined(scope).into()),
    };
    v8::String::new(scope, s).unwrap().into()
}

/// A reference's method: a call through it.
fn ref_method(scope: &mut v8::PinScope, args: v8::FunctionCallbackArguments, mut rv: v8::ReturnValue<v8::Value>) {
    let sh = shared_of(scope);
    let data: v8::Local<v8::External> = args.data().try_into().unwrap();
    let (r, method) = unsafe { &*(data.value() as *const Method) };
    let (id, method) = (r.0, method.clone());
    let mut vals = Vec::with_capacity(args.length() as usize);
    for i in 0..args.length() {
        match from_js(scope, &sh, args.get(i), 0) {
            Ok(v) => vals.push(v),
            Err(e) => return throw(scope, &e),
        }
    }
    if sh.det {
        let budget = sh.det_budget.borrow().clone().unwrap_or_else(BudgetCell::unlimited);
        match sh.k.call_deterministic(Ref(id), &method, &vals, &budget) {
            Ok(v) => match to_js(scope, &sh, &v, 0) {
                Some(v) => rv.set(v),
                None => throw(scope, "the result can't be handed to JS"),
            },
            Err(f) => {
                let e = fail_to_js(scope, &sh, &f);
                scope.throw_exception(e);
            }
        }
        return;
    }
    let task = scope.get_continuation_preserved_embedder_data();
    let Some(task) = task
        .is_number()
        .then(|| TaskId(task.number_value(scope).unwrap() as u64))
    else {
        return throw(scope, "a reference is called from a task");
    };
    let resolver = v8::PromiseResolver::new(scope).unwrap();
    rv.set(resolver.get_promise(scope).into());
    match sh.k.call_now(task, Ref(id), &method, vals, &mut |_| {}) {
        Ok(Ok(v)) => match to_js(scope, &sh, &v, 0) {
            Some(v) => {
                resolver.resolve(scope, v);
            }
            None => {
                let m = v8::String::new(scope, "the result can't be handed to JS").unwrap();
                resolver.reject(scope, m.into());
            }
        },
        Ok(Err(f)) => {
            let e = fail_to_js(scope, &sh, &f);
            resolver.reject(scope, e);
        }
        Err(p) => sh
            .pending
            .borrow_mut()
            .entry(task)
            .or_default()
            .push((p, v8::Global::new(scope, resolver))),
    }
}

/// What a task's code produced on one entry into V8.
enum Entered {
    Value(v8::Global<v8::Value>),
    Threw(Value),
    Terminated { in_jobs: bool },
}

impl JsInstance {
    /// Enters the instance's context as `task`, runs `f`, then the promise jobs, and charges the time.
    fn enter(
        &self,
        k: &KernelRef,
        task: TaskId,
        f: &mut dyn for<'s> FnMut(&mut v8::PinScope<'s, '_>, &Shared) -> Option<v8::Local<'s, v8::Value>>,
    ) -> Result<Entered, Fail> {
        let mut iso = self.iso.borrow_mut();
        let sh = iso.shared();
        let fired = Arc::new(AtomicBool::new(false));
        let armed = Armed::arm(iso.state.handle.clone(), k.allowance(task), fired.clone());
        let start = Instant::now();
        let mut in_jobs = false;
        let iso_state = iso.state.refused.clone();
        let out = {
            let mut locker = iso.isolate.lock();
            let isolate = &mut *locker;
            v8::scope_with_context!(let scope, isolate, &self.context);
            let id = v8::Number::new(scope, task.0 as f64);
            scope.set_continuation_preserved_embedder_data(id.into());
            v8::tc_scope!(let tc, scope);
            let r = f(tc, &sh);
            let out = if let Some(v) = r {
                Entered::Value(v8::Global::new(tc, v))
            } else if tc.has_terminated() {
                Entered::Terminated { in_jobs: false }
            } else {
                let e = tc.exception().map(|e| thrown(tc, &sh, e));
                Entered::Threw(e.unwrap_or(Value::Nil))
            };
            if !tc.has_terminated() && !fired.load(Ordering::SeqCst) {
                tc.perform_microtask_checkpoint();
                in_jobs = fired.load(Ordering::SeqCst) || iso_refused(&iso_state);
            }
            let undefined = v8::undefined(tc).into();
            tc.set_continuation_preserved_embedder_data(undefined);
            if in_jobs {
                Entered::Terminated { in_jobs: true }
            } else {
                out
            }
        };
        drop(armed);
        let terminated = fired.load(Ordering::SeqCst) || iso.refused();
        if terminated {
            iso.state.handle.cancel_terminate_execution();
        }
        let heap_ok = iso.settle_heap();
        drop(iso);
        for w in sh.wakers.borrow().values() {
            w.wake_by_ref();
        }
        let elapsed = fuel_of(start.elapsed());
        if !heap_ok || self.iso.borrow().refused() || matches!(out, Entered::Terminated { in_jobs: true }) {
            k.fail_instance(self.id);
            return Err(Fail::Gone);
        }
        k.charge(task, elapsed);
        match out {
            Entered::Terminated { .. } => Err(Fail::Cancelled),
            o => Ok(o),
        }
    }

    /// Waits until `top` settles, answering the task's calls as they finish; the settled value stays in JS.
    async fn settle(
        &self,
        k: &KernelRef,
        task: TaskId,
        top: v8::Global<v8::Value>,
    ) -> Result<v8::Global<v8::Value>, Fail> {
        let sh = self.iso.borrow().shared();
        let _forget = Forget(&sh, task);
        loop {
            if k.cancelled(task) {
                return Err(Fail::Cancelled);
            }
            if let Some(done) = self.settled(&top) {
                return done;
            }
            let ready = std::future::poll_fn(|cx| {
                sh.wakers.borrow_mut().insert(task, cx.waker().clone());
                let mut pending = sh.pending.borrow_mut();
                let calls = pending.entry(task).or_default();
                if let Some(i) = calls.iter().position(|(p, _)| p.result().is_some()) {
                    return Poll::Ready(calls.remove(i));
                }
                for (p, _) in calls.iter() {
                    p.watch(cx.waker());
                }
                Poll::Pending
            })
            .await;
            let (p, resolver) = ready;
            let outcome = p.result().unwrap();
            let entered = self.enter(k, task, &mut |scope, sh| {
                let r = v8::Local::new(scope, &resolver);
                match &outcome {
                    Ok(v) => match to_js(scope, sh, v, 0) {
                        Some(v) => r.resolve(scope, v),
                        None => {
                            let m = v8::String::new(scope, "the result can't be handed to JS").unwrap();
                            r.reject(scope, m.into())
                        }
                    },
                    Err(f) => {
                        let e = fail_to_js(scope, sh, f);
                        r.reject(scope, e)
                    }
                }?;
                Some(v8::undefined(scope).into())
            })?;
            if let Entered::Threw(e) = entered {
                return Err(Fail::Error(e));
            }
        }
    }

    /// `top`'s settled value, or `None` while it is a pending promise.
    fn settled(&self, top: &v8::Global<v8::Value>) -> Option<Result<v8::Global<v8::Value>, Fail>> {
        let mut iso = self.iso.borrow_mut();
        let mut locker = iso.isolate.lock();
        let isolate = &mut *locker;
        v8::scope_with_context!(let scope, isolate, &self.context);
        let v = v8::Local::new(scope, top);
        let Ok(p) = v8::Local::<v8::Promise>::try_from(v) else {
            return Some(Ok(top.clone()));
        };
        match p.state() {
            v8::PromiseState::Pending => None,
            v8::PromiseState::Fulfilled => {
                let r = p.result(scope);
                Some(Ok(v8::Global::new(scope, r)))
            }
            v8::PromiseState::Rejected => {
                let r = p.result(scope);
                let sh = shared_of(scope);
                Some(Err(Fail::Error(thrown(scope, &sh, r))))
            }
        }
    }

    fn read(&self, v: &v8::Global<v8::Value>) -> Outcome {
        let mut iso = self.iso.borrow_mut();
        let mut locker = iso.isolate.lock();
        let isolate = &mut *locker;
        v8::scope_with_context!(let scope, isolate, &self.context);
        let v = v8::Local::new(scope, v);
        let sh = shared_of(scope);
        from_js(scope, &sh, v, 0).map_err(Fail::msg)
    }
}

/// Drops a task's calls and waker from the instance when its driver ends.
struct Forget<'a>(&'a Shared, TaskId);

impl Drop for Forget<'_> {
    fn drop(&mut self) {
        let calls = self.0.pending.borrow_mut().remove(&self.1);
        drop(calls);
        self.0.wakers.borrow_mut().remove(&self.1);
    }
}

impl Instance for JsInstance {
    fn init(self: Rc<Self>, k: KernelRef, task: TaskId, refs: Value) -> LocalFuture<Result<Vec<Rc<str>>, Fail>> {
        Box::pin(async move {
            *self.refs.borrow_mut() = refs.clone();
            let source = self.source.clone();
            let entered = self.enter(&k, task, &mut |scope, sh| {
                let f = compile(scope, &source)?;
                let refs = to_js(scope, sh, &refs, 0)?;
                let recv = v8::undefined(scope).into();
                f.call(scope, recv, &[refs])
            })?;
            let top = match entered {
                Entered::Value(v) => v,
                Entered::Threw(e) => return Err(Fail::Error(e)),
                Entered::Terminated { .. } => return Err(Fail::Cancelled),
            };
            let top = self.settle(&k, task, top).await?;
            let mut iso = self.iso.borrow_mut();
            let mut locker = iso.isolate.lock();
            let isolate = &mut *locker;
            v8::scope_with_context!(let scope, isolate, &self.context);
            let v = v8::Local::new(scope, &top);
            let Some(o) = v.to_object(scope).filter(|_| v.is_object()) else {
                return Err(Fail::msg("a module returns an object of functions"));
            };
            let names = o
                .get_own_property_names(scope, v8::GetPropertyNamesArgs::default())
                .unwrap();
            let mut exports = Vec::new();
            for i in 0..names.length() {
                let key = names.get_index(scope, i).unwrap();
                if o.get(scope, key).is_some_and(|f| f.is_function()) {
                    exports.push(Rc::<str>::from(key.to_rust_string_lossy(scope).as_str()));
                }
            }
            exports.sort();
            *self.exports.borrow_mut() = Some(v8::Global::new(scope, o));
            Ok(exports)
        })
    }

    fn call(self: Rc<Self>, k: KernelRef, task: TaskId, method: Rc<str>, args: Vec<Value>) -> LocalFuture<Outcome> {
        Box::pin(async move {
            let exports = self.exports.borrow().clone().ok_or(Fail::Gone)?;
            let mut missing = false;
            let entered = self.enter(&k, task, &mut |scope, sh| {
                let o = v8::Local::new(scope, &exports);
                let key = v8::String::new(scope, &method)?;
                let f = o.get(scope, key.into())?;
                let Ok(f) = v8::Local::<v8::Function>::try_from(f) else {
                    missing = true;
                    return Some(v8::undefined(scope).into());
                };
                let mut vals = Vec::with_capacity(args.len());
                for a in &args {
                    vals.push(to_js(scope, sh, a, 0)?);
                }
                f.call(scope, o.into(), &vals)
            })?;
            if missing {
                return Err(Fail::msg(format!("the module has no export {method}")));
            }
            match entered {
                Entered::Value(v) => {
                    let v = self.settle(&k, task, v).await?;
                    self.read(&v)
                }
                Entered::Threw(e) => Err(Fail::Error(e)),
                Entered::Terminated { .. } => Err(Fail::Cancelled),
            }
        })
    }

    fn call_deterministic(&self, k: KernelRef, method: &str, args: &[Value], budget: &Arc<BudgetCell>) -> Outcome {
        let mut det = self
            .det
            .try_borrow_mut()
            .map_err(|_| Fail::msg("a JS module's deterministic call can't re-enter it"))?;
        if det.is_none() {
            *det = Some(Iso::new(&k, self.budget.clone(), true)?);
        }
        let iso = det.as_mut().unwrap();
        let ctx = iso.context(true)?;
        let sh = iso.shared();
        *sh.det_budget.borrow_mut() = Some(budget.clone());
        let fired = Arc::new(AtomicBool::new(false));
        let armed = Armed::arm(iso.state.handle.clone(), budget.cpu_left(), fired.clone());
        let start = Instant::now();
        let refs = self.refs.borrow().clone();
        let out = {
            let mut locker = iso.isolate.lock();
            let isolate = &mut *locker;
            v8::scope_with_context!(let scope, isolate, &ctx);
            v8::tc_scope!(let tc, scope);
            let r = (|| {
                let f = compile(tc, &self.source)?;
                let refs = to_js(tc, &sh, &refs, 0)?;
                let recv = v8::undefined(tc).into();
                let o = f.call(tc, recv, &[refs])?.to_object(tc)?;
                let key = v8::String::new(tc, method)?;
                let f: v8::Local<v8::Function> = o.get(tc, key.into())?.try_into().ok()?;
                let mut vals = Vec::with_capacity(args.len());
                for a in args {
                    vals.push(to_js(tc, &sh, a, 0)?);
                }
                f.call(tc, o.into(), &vals)
            })();
            match r {
                Some(v) if v.is_promise() => Err(Fail::msg("a deterministic call returns a value, not a promise")),
                Some(v) => from_js(tc, &sh, v, 0).map_err(Fail::msg),
                None if tc.has_terminated() => Err(Fail::Cancelled),
                None => Err(Fail::Error(
                    tc.exception()
                        .map(|e| thrown(tc, &sh, e))
                        .unwrap_or_else(|| Value::str("the module has no such export")),
                )),
            }
        };
        drop(armed);
        if fired.load(Ordering::SeqCst) || iso.refused() {
            iso.state.handle.cancel_terminate_execution();
        }
        *sh.det_budget.borrow_mut() = None;
        sh.proxies.borrow_mut().clear();
        drop(ctx);
        budget.charge_cpu(fuel_of(start.elapsed()));
        if !iso.settle_heap() || iso.refused() {
            drop(det);
            k.fail_instance(self.id);
            return Err(Fail::Gone);
        }
        out
    }
}

fn compile<'s>(scope: &mut v8::PinScope<'s, '_>, source: &str) -> Option<v8::Local<'s, v8::Function>> {
    let src = v8::String::new(scope, source)?;
    let origin_name = v8::String::new(scope, "module")?;
    let origin = v8::ScriptOrigin::new(
        scope,
        origin_name.into(),
        0,
        0,
        false,
        0,
        None,
        false,
        false,
        false,
        None,
    );
    let mut source = v8::script_compiler::Source::new(src, Some(&origin));
    let arg = v8::String::new(scope, "refs")?;
    v8::script_compiler::compile_function(
        scope,
        &mut source,
        &[arg],
        &[],
        v8::script_compiler::CompileOptions::NoCompileOptions,
        v8::script_compiler::NoCacheReason::NoReason,
    )
}
