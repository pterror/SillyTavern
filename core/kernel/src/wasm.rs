//! The wasm runtime: core modules in wasmtime, with fuel.
//!
//! A module's imports are its references: an import `refs` / `name.method` calls `method` through the reference
//! handed as `name`, and an import the refs don't supply refuses the install. Exports are the module's methods.
//! Arguments and results are numbers; anything else is refused at the call.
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

use wasmtime::{
    Config, Engine, ExternType, FuncType, InstancePre, Linker, Module, ResourceLimiter, Store, Trap, Val, ValType,
};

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
    budget: Arc<BudgetCell>,
    live: RefCell<Option<Live>>,
    /// Tasks waiting for the store, in arrival order; the store's holder is first.
    queue: RefCell<VecDeque<(TaskId, Option<Waker>)>>,
}

struct Live {
    store: Store<Data>,
    instance: wasmtime::Instance,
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
        let module = Module::new(&self.engine, source).map_err(|e| Fail::msg(format!("{e:#}")))?;
        let mut linker = Linker::<Data>::new(&self.engine);
        let mut imports = Vec::new();
        for (index, imp) in module.imports().enumerate() {
            let ExternType::Func(ty) = imp.ty() else {
                return Err(Fail::msg(format!(
                    "import {}/{} is not a function",
                    imp.module(),
                    imp.name()
                )));
            };
            let Some((name, method)) = imp.name().split_once('.').filter(|_| imp.module() == "refs") else {
                return Err(Fail::msg(format!(
                    "import {}/{} is not refs/name.method",
                    imp.module(),
                    imp.name()
                )));
            };
            check_numeric(&ty)?;
            let result = ty.results().next();
            imports.push(Import {
                name: name.into(),
                method: method.into(),
            });
            linker
                .func_new_async("refs", imp.name(), ty.clone(), move |caller, params, results| {
                    Box::new(import_call(index, result.clone(), caller, params, results))
                })
                .map_err(|e| Fail::msg(format!("{e:#}")))?;
        }
        let pre = linker
            .instantiate_pre(&module)
            .map_err(|e| Fail::msg(format!("{e:#}")))?;
        Ok(Rc::new(WasmInstance {
            id,
            engine: self.engine.clone(),
            pre,
            imports,
            budget,
            live: RefCell::new(None),
            queue: RefCell::new(VecDeque::new()),
        }))
    }
}

fn check_numeric(ty: &FuncType) -> Result<(), Fail> {
    let numeric = |t: ValType| matches!(t, ValType::I32 | ValType::I64 | ValType::F32 | ValType::F64);
    if ty.params().all(numeric) && ty.results().all(numeric) && ty.results().len() <= 1 {
        Ok(())
    } else {
        Err(Fail::msg(
            "wasm imports and exports take and return numbers, at most one result",
        ))
    }
}

/// The wasm side of an import: posts the call to the mailbox and waits for the kernel side to answer.
fn import_call<'a>(
    index: usize,
    result: Option<ValType>,
    mut caller: wasmtime::Caller<'a, Data>,
    params: &'a [Val],
    results: &'a mut [Val],
) -> impl Future<Output = wasmtime::Result<()>> + Send + 'a {
    let args: Vec<Value> = params.iter().map(val_to_value).collect();
    let used = caller.data().set.saturating_sub(caller.get_fuel().unwrap_or(0));
    let mailbox = caller.data().mailbox.clone();
    mailbox.lock().unwrap().request = Some((index, args, used));
    std::future::poll_fn(move |cx| {
        let mut m = mailbox.lock().unwrap();
        match m.reply.take() {
            Some((outcome, fuel)) => {
                drop(m);
                caller.data_mut().set = fuel;
                caller.set_fuel(fuel)?;
                let v = outcome.map_err(|f| wasmtime::Error::new(Failed(f)))?;
                if let (Some(slot), Some(ty)) = (results.first_mut(), result.clone()) {
                    *slot = value_to_val(&v, ty).map_err(|f| wasmtime::Error::new(Failed(f)))?;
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

fn val_to_value(v: &Val) -> Value {
    match v {
        Val::I32(x) => Value::Num(*x as f64),
        Val::I64(x) => Value::Num(*x as f64),
        Val::F32(x) => Value::Num(f32::from_bits(*x) as f64),
        Val::F64(x) => Value::Num(f64::from_bits(*x)),
        _ => Value::Nil,
    }
}

fn value_to_val(v: &Value, ty: ValType) -> Result<Val, Fail> {
    let n = match v {
        Value::Num(n) => *n,
        Value::Bool(b) => *b as u8 as f64,
        Value::Nil => 0.0,
        _ => return Err(Fail::msg("wasm takes numbers")),
    };
    let int = |lo: f64, hi: f64| {
        if n.fract() == 0.0 && n >= lo && n <= hi {
            Ok(n)
        } else {
            Err(Fail::msg(format!("{n} doesn't fit the wasm parameter")))
        }
    };
    Ok(match ty {
        ValType::I32 => Val::I32(int(i32::MIN as f64, u32::MAX as f64)? as i64 as i32),
        ValType::I64 => Val::I64(int(i64::MIN as f64, i64::MAX as f64)? as i64),
        ValType::F32 => Val::F32((n as f32).to_bits()),
        ValType::F64 => Val::F64(n.to_bits()),
        _ => return Err(Fail::msg("wasm takes numbers")),
    })
}

fn zero(ty: &ValType) -> Val {
    match ty {
        ValType::I64 => Val::I64(0),
        ValType::F32 => Val::F32(0),
        ValType::F64 => Val::F64(0),
        _ => Val::I32(0),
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
                    let o = match k.call_now(task, refs[index], &imports[index].method, args, &mut |_| {}) {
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
        if let Some(Failed(f)) = e.downcast_ref::<Failed>() {
            return f.clone();
        }
        k.charge(task, fuel_set.saturating_sub(fuel_left));
        if refused {
            k.fail_instance(self.id);
            return Fail::Gone;
        }
        if e.downcast_ref::<Trap>() == Some(&Trap::OutOfFuel) || k.cancelled(task) {
            return Fail::Cancelled;
        }
        Fail::msg(format!("{e:#}"))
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
            let exports = inst
                .exports(&mut store)
                .filter_map(|e| {
                    let name: Rc<str> = e.name().into();
                    e.into_func().map(|_| name)
                })
                .collect::<Vec<Rc<str>>>();
            let mut names = Vec::new();
            for e in &exports {
                let f = inst.get_func(&mut store, e).unwrap();
                check_numeric(&f.ty(&store))?;
                names.push(e.clone());
            }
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
            let mut results: Vec<Val> = ty.results().map(|t| zero(&t)).collect();
            {
                let fut = pin!(f.call_async(&mut store, &params, &mut results));
                Self::drive(mailbox, &refs, &self.imports, Answer::Deterministic(&k, budget), fut).await?;
            }
            Ok::<_, wasmtime::Error>(results.first().map(val_to_value).unwrap_or(Value::Nil))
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

fn args_to_vals(ty: &FuncType, args: &[Value]) -> Result<Vec<Val>, Fail> {
    if args.len() != ty.params().len() {
        return Err(Fail::msg(format!(
            "the export takes {} arguments, given {}",
            ty.params().len(),
            args.len()
        )));
    }
    ty.params().zip(args).map(|(t, a)| value_to_val(a, t)).collect()
}

impl WasmInstance {
    async fn call_live(&self, k: &KernelRef, task: TaskId, live: &mut Live, method: &str, args: &[Value]) -> Outcome {
        let f = live
            .instance
            .get_func(&mut live.store, method)
            .ok_or_else(|| Fail::msg(format!("no export {method}")))?;
        let ty = f.ty(&live.store);
        let params = args_to_vals(&ty, args)?;
        let mut results: Vec<Val> = ty.results().map(|t| zero(&t)).collect();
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
                Ok(results.first().map(val_to_value).unwrap_or(Value::Nil))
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
