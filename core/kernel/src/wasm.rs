//! The wasm runtime: components (the WebAssembly component model) in wasmtime, with fuel.
//!
//! A component's imports are its references: an imported instance `name` exporting functions is the reference
//! handed as `name`, each function a method; an import the refs don't supply refuses the install, and so does
//! any import that isn't an instance of functions (no WASI, no resources). Its exported functions are its
//! methods. Values cross by the component's own types: numbers, bool, char and string; a list (a `list<u8>` is
//! bytes); a record is a map of its fields, a tuple a list; a variant is `{case = payload}` or the case's name;
//! an enum its name; flags a list of names; an option nil or its value; a result `{ok = v}` or `{err = v}`.
//! References and resources don't cross into wasm. Through an import whose result is a `result`, a call's value
//! is its `ok` and a failed call its `err` (the failure's name, when the error is a string); through any other
//! import it traps. A trap leaves a component instance unusable (the component model's rule), so any trap —
//! a failed call, running out of fuel, a refused memory growth — ends the instance's other tasks with `Gone`.
//!
//! An instance runs one task at a time (a store is single-threaded, and a call waiting inside wasm holds it);
//! calls queue in arrival order, and a call that would re-enter the instance from inside its own call tree
//! fails instead of waiting forever. A waiting import is a mailbox between the wasm call, which wasmtime needs
//! to be `Send`, and the kernel side that makes the call.
//!
//! Fuel is set from the task's allowance before wasm runs and read back when it stops; running out traps, and
//! the charge spends the budget, which cancels the task. Memory and table growth take from the install's budget;
//! a refusal fails the instance. Deterministic calls run on a fresh instance of the module, with NaNs
//! canonicalised and relaxed SIMD deterministic.

use std::cell::RefCell;
use std::collections::VecDeque;
use std::future::Future;
use std::pin::pin;
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Waker};

use wasmtime::component::types::{ComponentFunc, ComponentItem};
use wasmtime::component::{Component, InstancePre, Linker, Type, Val};
use wasmtime::{Config, Engine, ResourceLimiter, Store, Trap};

use crate::budget::BudgetCell;
use crate::kernel::{InstanceId, KernelRef, LocalFuture, TaskId};
use crate::runtime::{Instance, Runtime};
use crate::value::{Fail, Outcome, Ref, Value};

/// Bytes charged per table element.
const TABLE_ELEMENT: u64 = 16;
/// Wasmtime keeps fuel as a signed count.
const MAX_FUEL: u64 = i64::MAX as u64;

pub struct Wasm {
    engine: Engine,
}

impl Wasm {
    pub fn new() -> Wasm {
        let mut c = Config::new();
        c.consume_fuel(true)
            .cranelift_nan_canonicalization(true)
            .relaxed_simd_deterministic(true);
        Wasm {
            engine: Engine::new(&c).expect("the wasm engine's configuration"),
        }
    }
}

impl Default for Wasm {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Default)]
struct Mailbox {
    request: Option<(usize, Vec<Value>, u64)>,
    reply: Option<(Outcome, u64)>,
    waker: Option<Waker>,
}

struct Data {
    mailbox: Arc<Mutex<Mailbox>>,
    budget: Arc<BudgetCell>,
    taken: u64,
    refused: bool,
    /// Fuel set when wasm last started running, to work out what it used.
    set: u64,
}

impl Drop for Data {
    fn drop(&mut self) {
        self.budget.give_mem(self.taken);
    }
}

impl ResourceLimiter for Data {
    fn memory_growing(&mut self, current: usize, desired: usize, _max: Option<usize>) -> wasmtime::Result<bool> {
        self.grow((desired - current) as u64)
    }

    fn table_growing(&mut self, current: usize, desired: usize, _max: Option<usize>) -> wasmtime::Result<bool> {
        self.grow((desired - current) as u64 * TABLE_ELEMENT)
    }
}

impl Data {
    fn grow(&mut self, bytes: u64) -> wasmtime::Result<bool> {
        if self.budget.take_mem(bytes) {
            self.taken += bytes;
            Ok(true)
        } else {
            self.refused = true;
            Err(wasmtime::Error::msg("the install's memory budget is spent"))
        }
    }
}

struct Import {
    name: String,
    method: Rc<str>,
}

struct WasmInstance {
    id: InstanceId,
    engine: Engine,
    pre: InstancePre<Data>,
    imports: Vec<Import>,
    exports: Vec<Rc<str>>,
    budget: Arc<BudgetCell>,
    live: RefCell<Option<Live>>,
    /// Tasks waiting for the store, in arrival order; the store's holder is first.
    queue: RefCell<VecDeque<(TaskId, Option<Waker>)>>,
}

struct Live {
    store: Store<Data>,
    instance: wasmtime::component::Instance,
    refs: Vec<Ref>,
}

impl Runtime for Wasm {
    fn load(
        &self,
        _k: &KernelRef,
        id: InstanceId,
        source: &[u8],
        budget: Arc<BudgetCell>,
    ) -> Result<Rc<dyn Instance>, Fail> {
        let err = |e: wasmtime::Error| Fail::msg(format!("{e:#}"));
        let component = Component::new(&self.engine, source).map_err(err)?;
        let mut linker = Linker::<Data>::new(&self.engine);
        let mut imports = Vec::new();
        let ty = component.component_type();
        for (name, item) in ty.imports(&self.engine) {
            let ComponentItem::ComponentInstance(inst) = item.ty else {
                return Err(Fail::msg(format!("import {name} is not an instance of functions")));
            };
            let mut li = linker.instance(name).map_err(err)?;
            for (method, item) in inst.exports(&self.engine) {
                let ComponentItem::ComponentFunc(_) = item.ty else {
                    return Err(Fail::msg(format!(
                        "import {name} exports {method}, which is not a function"
                    )));
                };
                let index = imports.len();
                imports.push(Import {
                    name: name.into(),
                    method: method.into(),
                });
                li.func_new_async(method, move |store, ty, params, results| {
                    Box::new(import_call(index, store, ty, params, results))
                })
                .map_err(err)?;
            }
        }
        let exports = ty
            .exports(&self.engine)
            .filter(|(_, item)| matches!(item.ty, ComponentItem::ComponentFunc(_)))
            .map(|(name, _)| Rc::<str>::from(name))
            .collect();
        let pre = linker.instantiate_pre(&component).map_err(err)?;
        Ok(Rc::new(WasmInstance {
            id,
            exports,
            engine: self.engine.clone(),
            pre,
            imports,
            budget,
            live: RefCell::new(None),
            queue: RefCell::new(VecDeque::new()),
        }))
    }
}

/// The wasm side of an import: posts the call to the mailbox and waits for the kernel side to answer.
fn import_call<'a>(
    index: usize,
    mut store: wasmtime::StoreContextMut<'a, Data>,
    ty: ComponentFunc,
    params: &'a [Val],
    results: &'a mut [Val],
) -> impl Future<Output = wasmtime::Result<()>> + Send + 'a {
    let args: Vec<Value> = params
        .iter()
        .zip(ty.params())
        .map(|(v, (_, t))| from_val(v, &t))
        .collect();
    let used = store.data().set.saturating_sub(store.get_fuel().unwrap_or(0));
    let mailbox = store.data().mailbox.clone();
    mailbox.lock().unwrap().request = Some((index, args, used));
    let result = ty.results().next();
    std::future::poll_fn(move |cx| {
        let mut m = mailbox.lock().unwrap();
        match m.reply.take() {
            Some((outcome, fuel)) => {
                drop(m);
                store.data_mut().set = fuel;
                store.set_fuel(fuel)?;
                let v = match (outcome, result.as_ref()) {
                    (Ok(v), Some(Type::Result(r))) => match r.ok() {
                        Some(t) => to_val(&v, &t).map(|x| Val::Result(Ok(Some(Box::new(x))))),
                        None => Ok(Val::Result(Ok(None))),
                    },
                    (Ok(v), Some(ty)) => to_val(&v, ty),
                    (Ok(_), None) => Ok(Val::Bool(false)),
                    (Err(f), Some(Type::Result(r))) => Ok(Val::Result(Err(failure_val(&f, r.err())))),
                    (Err(f), _) => Err(f),
                }
                .map_err(|f| wasmtime::Error::new(Failed(f)))?;
                if let Some(slot) = results.first_mut() {
                    *slot = v;
                }
                Poll::Ready(Ok(()))
            }
            None => {
                m.waker = Some(cx.waker().clone());
                Poll::Pending
            }
        }
    })
}

#[derive(Debug)]
struct Failed(Fail);

impl std::fmt::Display for Failed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?}", self.0)
    }
}

impl std::error::Error for Failed {}

fn type_error(ty: &Type, v: &Value) -> Fail {
    Fail::msg(format!("{v:?} doesn't fit the wasm type {ty:?}"))
}

/// A value as the component type `ty`.
fn to_val(v: &Value, ty: &Type) -> Result<Val, Fail> {
    let bad = || type_error(ty, v);
    let int = |lo: f64, hi: f64| match v {
        Value::Num(n) if n.fract() == 0.0 && *n >= lo && *n <= hi => Ok(*n),
        _ => Err(bad()),
    };
    Ok(match ty {
        Type::Bool => match v {
            Value::Bool(b) => Val::Bool(*b),
            _ => return Err(bad()),
        },
        Type::S8 => Val::S8(int(i8::MIN as f64, i8::MAX as f64)? as i8),
        Type::U8 => Val::U8(int(0.0, u8::MAX as f64)? as u8),
        Type::S16 => Val::S16(int(i16::MIN as f64, i16::MAX as f64)? as i16),
        Type::U16 => Val::U16(int(0.0, u16::MAX as f64)? as u16),
        Type::S32 => Val::S32(int(i32::MIN as f64, i32::MAX as f64)? as i32),
        Type::U32 => Val::U32(int(0.0, u32::MAX as f64)? as u32),
        Type::S64 => Val::S64(int(-9_007_199_254_740_992.0, 9_007_199_254_740_992.0)? as i64),
        Type::U64 => Val::U64(int(0.0, 9_007_199_254_740_992.0)? as u64),
        Type::Float32 => Val::Float32(v.as_num().ok_or_else(bad)? as f32),
        Type::Float64 => Val::Float64(v.as_num().ok_or_else(bad)?),
        Type::Char => {
            let s = v.as_str().ok_or_else(bad)?;
            let mut cs = s.chars();
            match (cs.next(), cs.next()) {
                (Some(c), None) => Val::Char(c),
                _ => return Err(bad()),
            }
        }
        Type::String => Val::String(v.as_str().ok_or_else(bad)?.to_string()),
        Type::List(l) => {
            let et = l.ty();
            match v {
                Value::Bytes(b) if matches!(et, Type::U8) => Val::List(b.iter().map(|x| Val::U8(*x)).collect()),
                Value::List(items) => Val::List(items.iter().map(|x| to_val(x, &et)).collect::<Result<_, _>>()?),
                Value::Map(m) if m.is_empty() => Val::List(Vec::new()),
                _ => return Err(bad()),
            }
        }
        Type::Map(m) => {
            let Value::Map(entries) = v else { return Err(bad()) };
            let (kt, vt) = (m.key(), m.value());
            let mut out = Vec::with_capacity(entries.len());
            for (k, x) in entries.iter() {
                out.push((to_val(&Value::Str(k.clone()), &kt)?, to_val(x, &vt)?));
            }
            Val::Map(out)
        }
        Type::Record(r) => {
            let mut out = Vec::new();
            for f in r.fields() {
                let x = v.get(f.name).cloned().unwrap_or(Value::Nil);
                out.push((f.name.to_string(), to_val(&x, &f.ty)?));
            }
            if !matches!(v, Value::Map(_)) {
                return Err(bad());
            }
            Val::Record(out)
        }
        Type::Tuple(t) => {
            let Value::List(items) = v else { return Err(bad()) };
            if items.len() != t.types().len() {
                return Err(bad());
            }
            Val::Tuple(
                items
                    .iter()
                    .zip(t.types())
                    .map(|(x, t)| to_val(x, &t))
                    .collect::<Result<_, _>>()?,
            )
        }
        Type::Variant(var) => {
            let (name, payload) = one_case(v).ok_or_else(bad)?;
            let case = var.cases().find(|c| c.name == name).ok_or_else(bad)?;
            match (case.ty, payload) {
                (None, None) => Val::Variant(name, None),
                (Some(t), Some(p)) => Val::Variant(name, Some(Box::new(to_val(p, &t)?))),
                _ => return Err(bad()),
            }
        }
        Type::Enum(e) => {
            let s = v.as_str().ok_or_else(bad)?;
            if !e.names().any(|n| n == s) {
                return Err(bad());
            }
            Val::Enum(s.to_string())
        }
        Type::Option(o) => match v {
            Value::Nil => Val::Option(None),
            x => Val::Option(Some(Box::new(to_val(x, &o.ty())?))),
        },
        Type::Result(r) => {
            let (name, payload) = one_case(v).ok_or_else(bad)?;
            let side = match name.as_str() {
                "ok" => r.ok(),
                "err" => r.err(),
                _ => return Err(bad()),
            };
            let inner = match (side, payload) {
                (Some(t), Some(p)) => Some(Box::new(to_val(p, &t)?)),
                (None, None | Some(Value::Nil)) => None,
                _ => return Err(bad()),
            };
            Val::Result(if name == "ok" { Ok(inner) } else { Err(inner) })
        }
        Type::Flags(f) => {
            let Value::List(items) = v else { return Err(bad()) };
            let mut out = Vec::new();
            for x in items.iter() {
                let s = x.as_str().ok_or_else(bad)?;
                if !f.names().any(|n| n == s) {
                    return Err(bad());
                }
                out.push(s.to_string());
            }
            Val::Flags(out)
        }
        _ => {
            return Err(Fail::msg(format!(
                "the wasm type {ty:?} doesn't take a value from outside"
            )));
        }
    })
}

/// A failed call as the `err` side of an import's `result`: the failure's name (or the callee's error text) when
/// the error type is a string.
fn failure_val(f: &Fail, err: Option<Type>) -> Option<Box<Val>> {
    let text = match f {
        Fail::Gone => "gone".to_string(),
        Fail::Cancelled => "cancelled".to_string(),
        Fail::Revoked => "revoked".to_string(),
        Fail::Error(Value::Str(s)) => s.to_string(),
        Fail::Error(v) => format!("{v:?}"),
    };
    match err {
        Some(Type::String) => Some(Box::new(Val::String(text))),
        _ => None,
    }
}

/// A variant's case as `{case = payload}` or the case's name.
fn one_case(v: &Value) -> Option<(String, Option<&Value>)> {
    match v {
        Value::Str(s) => Some((s.to_string(), None)),
        Value::Map(m) if m.len() == 1 => {
            let (k, x) = m.iter().next().unwrap();
            Some((k.to_string(), Some(x)))
        }
        _ => None,
    }
}

/// A component value as a value, guided by its type.
fn from_val(v: &Val, ty: &Type) -> Value {
    match v {
        Val::Bool(b) => Value::Bool(*b),
        Val::S8(x) => Value::Num(*x as f64),
        Val::U8(x) => Value::Num(*x as f64),
        Val::S16(x) => Value::Num(*x as f64),
        Val::U16(x) => Value::Num(*x as f64),
        Val::S32(x) => Value::Num(*x as f64),
        Val::U32(x) => Value::Num(*x as f64),
        Val::S64(x) => Value::Num(*x as f64),
        Val::U64(x) => Value::Num(*x as f64),
        Val::Float32(x) => Value::Num(*x as f64),
        Val::Float64(x) => Value::Num(*x),
        Val::Char(c) => Value::Str(c.to_string().into()),
        Val::String(s) => Value::Str(s.as_str().into()),
        Val::List(items) => match ty {
            Type::List(l) if matches!(l.ty(), Type::U8) => {
                Value::Bytes(items.iter().map(|x| if let Val::U8(b) = x { *b } else { 0 }).collect())
            }
            Type::List(l) => {
                let et = l.ty();
                Value::List(items.iter().map(|x| from_val(x, &et)).collect())
            }
            _ => Value::List(items.iter().map(|x| from_val(x, &Type::Bool)).collect()),
        },
        Val::Map(entries) => {
            let vt = match ty {
                Type::Map(m) => m.value(),
                _ => Type::Bool,
            };
            Value::Map(Arc::new(
                entries
                    .iter()
                    .filter_map(|(k, x)| match k {
                        Val::String(k) => Some((Arc::from(k.as_str()), from_val(x, &vt))),
                        _ => None,
                    })
                    .collect(),
            ))
        }
        Val::Record(fields) => {
            let types: Vec<Type> = match ty {
                Type::Record(r) => r.fields().map(|f| f.ty).collect(),
                _ => Vec::new(),
            };
            Value::Map(Arc::new(
                fields
                    .iter()
                    .enumerate()
                    .map(|(i, (n, x))| (Arc::from(n.as_str()), from_val(x, types.get(i).unwrap_or(&Type::Bool))))
                    .collect(),
            ))
        }
        Val::Tuple(items) => {
            let types: Vec<Type> = match ty {
                Type::Tuple(t) => t.types().collect(),
                _ => Vec::new(),
            };
            Value::List(
                items
                    .iter()
                    .enumerate()
                    .map(|(i, x)| from_val(x, types.get(i).unwrap_or(&Type::Bool)))
                    .collect(),
            )
        }
        Val::Variant(name, payload) => match payload {
            None => Value::Str(name.as_str().into()),
            Some(p) => {
                let pt = match ty {
                    Type::Variant(var) => var.cases().find(|c| c.name == name).and_then(|c| c.ty),
                    _ => None,
                };
                Value::map([(name.as_str(), from_val(p, pt.as_ref().unwrap_or(&Type::Bool)))])
            }
        },
        Val::Enum(name) => Value::Str(name.as_str().into()),
        Val::Option(None) => Value::Nil,
        Val::Option(Some(x)) => {
            let t = match ty {
                Type::Option(o) => o.ty(),
                _ => Type::Bool,
            };
            from_val(x, &t)
        }
        Val::Result(r) => {
            let (name, inner, t) = match r {
                Ok(x) => ("ok", x, if let Type::Result(r) = ty { r.ok() } else { None }),
                Err(x) => ("err", x, if let Type::Result(r) = ty { r.err() } else { None }),
            };
            let v = match (inner, t) {
                (Some(x), Some(t)) => from_val(x, &t),
                _ => Value::Nil,
            };
            Value::map([(name, v)])
        }
        Val::Flags(names) => Value::List(names.iter().map(|n| Value::Str(n.as_str().into())).collect()),
        _ => Value::Nil,
    }
}

/// How the kernel side answers an import: by a task's call, or a deterministic call.
enum Answer<'a> {
    Task(&'a KernelRef, TaskId),
    Deterministic(&'a KernelRef, &'a Arc<BudgetCell>),
}

impl WasmInstance {
    fn new_store(&self, fuel: u64) -> Store<Data> {
        let mut store = Store::new(
            &self.engine,
            Data {
                mailbox: Arc::default(),
                budget: self.budget.clone(),
                taken: 0,
                refused: false,
                set: fuel.min(MAX_FUEL),
            },
        );
        store.limiter(|d| d);
        store.set_fuel(fuel.min(MAX_FUEL)).expect("fuel is on");
        store
    }

    fn resolve_refs(&self, refs: &Value) -> Result<Vec<Ref>, Fail> {
        self.imports
            .iter()
            .map(|i| {
                refs.get(&i.name)
                    .and_then(Value::as_ref)
                    .ok_or_else(|| Fail::msg(format!("the module imports {}, which it wasn't handed", i.name)))
            })
            .collect()
    }

    /// Drives a wasm future to its end, answering the imports it posts.
    async fn drive<T>(
        mailbox: Arc<Mutex<Mailbox>>,
        refs: &[Ref],
        imports: &[Import],
        answer: Answer<'_>,
        mut fut: std::pin::Pin<&mut impl Future<Output = T>>,
    ) -> T {
        loop {
            let polled = std::future::poll_fn(|cx| Poll::Ready(fut.as_mut().poll(cx))).await;
            if let Poll::Ready(t) = polled {
                return t;
            }
            let request = mailbox.lock().unwrap().request.take();
            let Some((index, args, used)) = request else {
                yield_once().await;
                continue;
            };
            let (outcome, fuel) = match answer {
                Answer::Task(k, task) => {
                    k.charge(task, used);
                    let o = match k.call_now(
                        task,
                        refs[index],
                        &imports[index].method,
                        crate::runtime::Args::Values(args),
                        None,
                    ) {
                        Ok(o) => o,
                        Err(p) => p.wait().await,
                    };
                    (o, k.allowance(task))
                }
                Answer::Deterministic(k, budget) => {
                    if budget.charge_cpu(used) {
                        (Err(Fail::Cancelled), 0)
                    } else {
                        let o = k.call_deterministic(refs[index], &imports[index].method, &args, budget);
                        (o, budget.cpu_left())
                    }
                }
            };
            let waker = {
                let mut m = mailbox.lock().unwrap();
                m.reply = Some((outcome, fuel.min(MAX_FUEL)));
                m.waker.take()
            };
            if let Some(w) = waker {
                w.wake();
            }
        }
    }

    /// Waits until `task` is first in line for the store.
    async fn acquire(self: &Rc<Self>, k: &KernelRef, task: TaskId) -> Result<(), Fail> {
        let holder = self.queue.borrow().front().map(|(t, _)| *t);
        if let Some(h) = holder
            && k.is_within(task, h)
        {
            return Err(Fail::msg("a wasm instance can't be re-entered from its own call"));
        }
        self.queue.borrow_mut().push_back((task, None));
        let me = self.clone();
        std::future::poll_fn(move |cx| {
            let mut q = me.queue.borrow_mut();
            if q.front().is_some_and(|(t, _)| *t == task) {
                Poll::Ready(Ok(()))
            } else {
                if let Some(slot) = q.iter_mut().find(|(t, _)| *t == task) {
                    slot.1 = Some(cx.waker().clone());
                }
                Poll::Pending
            }
        })
        .await
    }

    fn release(&self, task: TaskId) {
        let mut q = self.queue.borrow_mut();
        q.retain(|(t, _)| *t != task);
        if let Some((_, Some(w))) = q.front() {
            w.wake_by_ref();
        }
    }

    fn fault(
        &self,
        k: &KernelRef,
        task: TaskId,
        e: wasmtime::Error,
        fuel_set: u64,
        fuel_left: u64,
        refused: bool,
    ) -> Fail {
        k.charge(task, fuel_set.saturating_sub(fuel_left));
        let fail = if refused {
            Fail::Gone
        } else if let Some(Failed(f)) = e.downcast_ref::<Failed>() {
            f.clone()
        } else if e.downcast_ref::<Trap>() == Some(&Trap::OutOfFuel) || k.cancelled(task) {
            Fail::Cancelled
        } else {
            Fail::msg(format!("{e:#}"))
        };
        k.fail_instance_sparing(self.id, Some(task));
        fail
    }
}

/// Lets the executor run something else before polling again.
fn yield_once() -> impl Future<Output = ()> {
    let mut done = false;
    std::future::poll_fn(move |cx| {
        if done {
            Poll::Ready(())
        } else {
            done = true;
            cx.waker().wake_by_ref();
            Poll::Pending
        }
    })
}

/// Releases the store's place in line when the call ends, however it ends.
struct Turn<'a>(&'a WasmInstance, TaskId);

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        self.0.release(self.1);
    }
}

impl Instance for WasmInstance {
    fn init(self: Rc<Self>, k: KernelRef, task: TaskId, refs: Value) -> LocalFuture<Result<Vec<Rc<str>>, Fail>> {
        Box::pin(async move {
            let refs = self.resolve_refs(&refs)?;
            let fuel = k.allowance(task);
            let mut store = self.new_store(fuel);
            let mailbox = store.data().mailbox.clone();
            let inst = {
                let fut = pin!(self.pre.instantiate_async(&mut store));
                Self::drive(mailbox, &refs, &self.imports, Answer::Task(&k, task), fut).await
            };
            let left = store.get_fuel().unwrap_or(0);
            let inst = match inst {
                Ok(i) => i,
                Err(e) => return Err(self.fault(&k, task, e, store.data().set, left, store.data().refused)),
            };
            k.charge(task, store.data().set.saturating_sub(left));
            let names = self.exports.clone();
            *self.live.borrow_mut() = Some(Live {
                store,
                instance: inst,
                refs,
            });
            Ok(names)
        })
    }

    fn call(self: Rc<Self>, k: KernelRef, task: TaskId, method: Rc<str>, args: Vec<Value>) -> LocalFuture<Outcome> {
        Box::pin(async move {
            self.acquire(&k, task).await?;
            let _turn = Turn(&self, task);
            let mut live = self.live.borrow_mut().take().ok_or(Fail::Gone)?;
            let r = self.call_live(&k, task, &mut live, &method, &args).await;
            *self.live.borrow_mut() = Some(live);
            r
        })
    }

    fn call_deterministic(&self, k: KernelRef, method: &str, args: &[Value], budget: &Arc<BudgetCell>) -> Outcome {
        let refs = {
            let live = self.live.borrow();
            live.as_ref().map(|l| l.refs.clone()).ok_or(Fail::Gone)?
        };
        let fuel = budget.cpu_left();
        let mut store = self.new_store(fuel);
        let mailbox = store.data().mailbox.clone();
        let fut = async {
            let inst = {
                let fut = pin!(self.pre.instantiate_async(&mut store));
                Self::drive(
                    mailbox.clone(),
                    &refs,
                    &self.imports,
                    Answer::Deterministic(&k, budget),
                    fut,
                )
                .await?
            };
            let f = inst
                .get_func(&mut store, method)
                .ok_or_else(|| wasmtime::Error::msg(format!("no export {method}")))?;
            let ty = f.ty(&store);
            let params = args_to_vals(&ty, args).map_err(|f| wasmtime::Error::new(Failed(f)))?;
            let mut results = vec![Val::Bool(false); ty.results().len()];
            {
                let fut = pin!(f.call_async(&mut store, &params, &mut results));
                Self::drive(mailbox, &refs, &self.imports, Answer::Deterministic(&k, budget), fut).await?;
            }
            Ok::<_, wasmtime::Error>(result_value(&ty, &results))
        };
        let r = block_on(fut);
        let left = store.get_fuel().unwrap_or(0);
        budget.charge_cpu(store.data().set.saturating_sub(left));
        match r {
            Ok(v) => Ok(v),
            Err(e) => {
                if let Some(Failed(f)) = e.downcast_ref::<Failed>() {
                    Err(f.clone())
                } else if e.downcast_ref::<Trap>() == Some(&Trap::OutOfFuel) {
                    Err(Fail::Cancelled)
                } else {
                    Err(Fail::msg(format!("{e:#}")))
                }
            }
        }
    }
}

fn result_value(ty: &ComponentFunc, results: &[Val]) -> Value {
    match (results.first(), ty.results().next()) {
        (Some(v), Some(t)) => from_val(v, &t),
        _ => Value::Nil,
    }
}

fn args_to_vals(ty: &ComponentFunc, args: &[Value]) -> Result<Vec<Val>, Fail> {
    if args.len() != ty.params().len() {
        return Err(Fail::msg(format!(
            "the export takes {} arguments, given {}",
            ty.params().len(),
            args.len()
        )));
    }
    ty.params().zip(args).map(|((_, t), a)| to_val(a, &t)).collect()
}

impl WasmInstance {
    async fn call_live(&self, k: &KernelRef, task: TaskId, live: &mut Live, method: &str, args: &[Value]) -> Outcome {
        let f = live
            .instance
            .get_func(&mut live.store, method)
            .ok_or_else(|| Fail::msg(format!("no export {method}")))?;
        let ty = f.ty(&live.store);
        let params = args_to_vals(&ty, args)?;
        let mut results = vec![Val::Bool(false); ty.results().len()];
        let fuel = k.allowance(task).min(MAX_FUEL);
        live.store.data_mut().set = fuel;
        live.store.set_fuel(fuel).expect("fuel is on");
        let mailbox = live.store.data().mailbox.clone();
        let r = {
            let fut = pin!(f.call_async(&mut live.store, &params, &mut results));
            Self::drive(mailbox, &live.refs, &self.imports, Answer::Task(k, task), fut).await
        };
        let left = live.store.get_fuel().unwrap_or(0);
        match r {
            Ok(()) => {
                k.charge(task, live.store.data().set.saturating_sub(left));
                Ok(result_value(&ty, &results))
            }
            Err(e) => {
                let (set, refused) = (live.store.data().set, live.store.data().refused);
                Err(self.fault(k, task, e, set, left, refused))
            }
        }
    }
}

/// Runs a future that never waits on anything outside itself.
fn block_on<T>(fut: impl Future<Output = T>) -> T {
    let mut fut = pin!(fut);
    let mut cx = Context::from_waker(Waker::noop());
    loop {
        if let Poll::Ready(t) = fut.as_mut().poll(&mut cx) {
            return t;
        }
    }
}
