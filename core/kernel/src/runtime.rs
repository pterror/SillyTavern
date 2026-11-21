//! What the kernel needs from a runtime and from a host part.

use std::rc::Rc;
use std::sync::Arc;

use crate::budget::BudgetCell;
use crate::kernel::{InstanceId, KernelRef, LocalFuture, TaskId};
use crate::value::{Fail, Outcome, Value};

pub trait Runtime {
    /// Makes a new instance for `source`. Its memory is charged to `budget`; when the budget refuses, the
    /// instance reports itself failed through `KernelRef::fail_instance`.
    fn load(
        &self,
        k: &KernelRef,
        id: InstanceId,
        source: &[u8],
        budget: Arc<BudgetCell>,
    ) -> Result<Rc<dyn Instance>, Fail>;
}

pub trait Instance {
    /// Runs the module's top level as task `task`, handing it `refs`; resolves to the names of its exports.
    fn init(self: Rc<Self>, k: KernelRef, task: TaskId, refs: Value) -> LocalFuture<Result<Vec<Rc<str>>, Fail>>;

    /// Runs export `method` as task `task`. The future charges what it runs to the task through
    /// `KernelRef::charge` and stops when the task is cancelled.
    fn call(self: Rc<Self>, k: KernelRef, task: TaskId, method: Rc<str>, args: Vec<Value>) -> LocalFuture<Outcome>;

    /// Runs export `method` as task `task` at once, inside the caller's call, until it finishes or must wait:
    /// its outcome, or the future that carries it on from there.
    /// With `fuel`, the callee runs on its caller's counter: it starts from `fuel`, charges nothing that stays
    /// within it, and leaves its counter there when it returns (settling it with the kernel first when it waits).
    fn call_now(
        self: Rc<Self>,
        k: KernelRef,
        task: TaskId,
        method: &str,
        args: Args,
        fuel: Option<&mut Fuel>,
    ) -> Started {
        let _ = fuel;
        match args.into_values() {
            Ok(args) => Started::Waiting(self.call(k, task, method.into(), args)),
            Err(f) => Started::Done(Err(f)),
        }
    }

    /// Runs export `method` to completion in deterministic mode, on state no other call has touched, charging
    /// `budget`.
    fn call_deterministic(&self, k: KernelRef, method: &str, args: &[Value], budget: &Arc<BudgetCell>) -> Outcome;
}

/// A fuel counter handed from a caller to a callee that runs at once: the counter's value, and its value when
/// charges were last settled with the kernel (what ran since is `base - counter`). `bounded` says whether the
/// budget behind it has a limit at all.
#[derive(Clone, Copy, Debug)]
pub struct Fuel {
    pub counter: f64,
    pub base: f64,
    pub bounded: bool,
}

/// A caller's fuel counter, as a direct call to a module export uses it.
pub trait Counter {
    /// The counter, for the callee to run on.
    fn take(&mut self) -> Fuel;
    /// The callee's counter back.
    fn give(&mut self, fuel: Fuel);
    /// Before a callee that settles with the kernel itself: settle what the caller ran.
    fn settle(&mut self);
    /// After it: take a fresh allowance.
    fn refresh(&mut self);
}

/// A call's arguments: values, or still where the caller's runtime holds them, for a callee of the same kind
/// to copy across directly rather than through values.
pub enum Args<'a> {
    Values(Vec<Value>),
    Native(&'a mut dyn NativeArgs),
}

/// Arguments in a runtime's own representation.
pub trait NativeArgs {
    fn values(&mut self) -> Result<Vec<Value>, Fail>;
    fn as_any(&mut self) -> &mut dyn std::any::Any;
}

impl Args<'_> {
    pub fn into_values(self) -> Result<Vec<Value>, Fail> {
        match self {
            Args::Values(v) => Ok(v),
            Args::Native(n) => n.values(),
        }
    }
}

/// How far a call run at once got.
pub enum Started {
    Done(Outcome),
    Waiting(LocalFuture<Outcome>),
}

/// A call's answer: there at once, or a future to wait on.
pub enum Reply {
    Now(Outcome),
    Later(LocalFuture<Outcome>),
}

/// A part of the host that a reference can reach.
pub trait Host {
    fn methods(&self) -> Vec<Rc<str>>;

    /// `task` is the task the call is made for.
    fn call(&self, k: KernelRef, task: TaskId, method: &str, args: Vec<Value>) -> Reply;

    /// The call's result if `method` is a pure read that can run in deterministic mode; `None` if it can't.
    fn call_deterministic(&self, _method: &str, _args: &[Value]) -> Option<Outcome> {
        None
    }
}
