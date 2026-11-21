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
    fn call_now(self: Rc<Self>, k: KernelRef, task: TaskId, method: &str, args: Vec<Value>) -> Started {
        Started::Waiting(self.call(k, task, method.into(), args))
    }

    /// Runs export `method` to completion in deterministic mode, on state no other call has touched, charging
    /// `budget`.
    fn call_deterministic(&self, k: KernelRef, method: &str, args: &[Value], budget: &Arc<BudgetCell>) -> Outcome;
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
