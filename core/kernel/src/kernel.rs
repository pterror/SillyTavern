//! The kernel: references, tasks, promises, budgets and the seeded scheduler that runs them.
//!
//! Everything runs on one thread. A task is a future; the scheduler picks the next step at random, from a PRNG
//! seeded by the host, among the tasks that can make progress and the references with calls waiting to start,
//! so a seed fixes the interleaving. Calls through one reference start in the order they were made. No borrow
//! of the kernel's state is held while a runtime or a host part runs, so either may call back into the kernel.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::future::Future;
use std::hash::{BuildHasherDefault, Hasher};
use std::pin::Pin;
use std::rc::{Rc, Weak};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Wake, Waker};

use crate::budget::BudgetCell;
use crate::runtime::{Args, Counter, Host, Instance, Reply, Runtime, Started};
use crate::value::{Fail, Outcome, Ref, Value};

pub type LocalFuture<T> = Pin<Box<dyn Future<Output = T>>>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct TaskId(pub(crate) u64);

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct InstanceId(pub(crate) u64);

/// A result that will be there: a task's, a call's or an install's.
#[derive(Clone)]
pub struct Promise(Rc<PromiseCell>);

struct PromiseCell {
    task: Option<TaskId>,
    result: RefCell<Option<Outcome>>,
    wakers: RefCell<Vec<Waker>>,
}

impl Promise {
    fn new(task: Option<TaskId>) -> Promise {
        Promise(Rc::new(PromiseCell {
            task,
            result: RefCell::new(None),
            wakers: RefCell::new(Vec::new()),
        }))
    }

    pub fn ready(outcome: Outcome) -> Promise {
        let p = Promise::new(None);
        p.resolve(outcome);
        p
    }

    pub fn result(&self) -> Option<Outcome> {
        self.0.result.borrow().clone()
    }

    pub fn task(&self) -> Option<TaskId> {
        self.0.task
    }

    fn resolve(&self, outcome: Outcome) -> bool {
        if self.0.result.borrow().is_some() {
            return false;
        }
        *self.0.result.borrow_mut() = Some(outcome);
        for w in self.0.wakers.borrow_mut().drain(..) {
            w.wake();
        }
        true
    }

    pub fn wait(&self) -> impl Future<Output = Outcome> + 'static {
        let p = self.clone();
        std::future::poll_fn(move |cx| match p.result() {
            Some(o) => Poll::Ready(o),
            None => {
                p.0.wakers.borrow_mut().push(cx.waker().clone());
                Poll::Pending
            }
        })
    }

    /// Wakes `w` when the promise resolves.
    pub fn watch(&self, w: &Waker) {
        let mut ws = self.0.wakers.borrow_mut();
        if !ws.iter().any(|x| x.will_wake(w)) {
            ws.push(w.clone());
        }
    }

    pub fn same(&self, other: &Promise) -> bool {
        Rc::ptr_eq(&self.0, &other.0)
    }
}

/// What a reference reaches.
#[derive(Clone)]
enum Target {
    Export(InstanceId),
    Host(Rc<dyn Host>),
    Forward { to: Ref, revoked: Rc<Cell<bool>> },
    Budget(Arc<BudgetCell>),
}

/// Revokes the forwarder it was made with.
pub struct Revoker(Rc<Cell<bool>>);

impl Revoker {
    pub fn revoke(&self) {
        self.0.set(true);
    }
}

enum Work {
    /// Queued behind earlier calls through `through`.
    Call {
        through: Ref,
        method: Rc<str>,
        args: Vec<Value>,
    },
    Running(LocalFuture<Outcome>),
    Done,
}

struct Task {
    parent: Option<TaskId>,
    children: Vec<TaskId>,
    work: Work,
    promise: Promise,
    budget: Arc<BudgetCell>,
    /// The instance whose code this task runs; its budget is charged too.
    instance: Option<InstanceId>,
}

struct InstanceSlot {
    instance: Rc<dyn Instance>,
    budget: Arc<BudgetCell>,
    exports: Vec<Rc<str>>,
    gone: bool,
}

/// Hashes the kernel's ids, which are already unique counters, as themselves.
#[derive(Default)]
struct IdHasher(u64);

impl Hasher for IdHasher {
    fn finish(&self) -> u64 {
        self.0
    }

    fn write(&mut self, bytes: &[u8]) {
        for b in bytes {
            self.0 = self.0.rotate_left(8) ^ *b as u64;
        }
    }

    fn write_u64(&mut self, n: u64) {
        self.0 = n.wrapping_mul(0x9e37_79b9_7f4a_7c15);
    }
}

type IdMap<K, V> = HashMap<K, V, BuildHasherDefault<IdHasher>>;

struct State {
    rng: u64,
    next: u64,
    tasks: IdMap<TaskId, Task>,
    ready: BTreeSet<TaskId>,
    refs: IdMap<Ref, Target>,
    queues: BTreeMap<Ref, VecDeque<TaskId>>,
    instances: IdMap<InstanceId, InstanceSlot>,
    graveyard: Vec<LocalFuture<Outcome>>,
    current: Option<TaskId>,
    /// Exports running at once inside their caller's call, innermost last. A frame stands in for the task the
    /// call would be, and becomes one only if the callee has to wait.
    frames: Vec<Frame>,
}

struct Frame {
    id: TaskId,
    caller: TaskId,
    instance: InstanceId,
    budget: Arc<BudgetCell>,
    /// Tasks started under the frame (calls and spawns that wait); they go to the caller if the frame ends.
    children: Vec<TaskId>,
    ended: Option<Fail>,
}

impl State {
    fn frame(&self, t: TaskId) -> Option<&Frame> {
        self.frames.iter().rev().find(|f| f.id == t)
    }

    fn frame_mut(&mut self, t: TaskId) -> Option<&mut Frame> {
        self.frames.iter_mut().rev().find(|f| f.id == t)
    }

    /// Whether `t`, a task or a frame, has ended (or its caller has, for a frame).
    fn ended(&self, mut t: TaskId) -> bool {
        loop {
            if let Some(task) = self.tasks.get(&t) {
                return task.promise.result().is_some();
            }
            match self.frame(t) {
                Some(f) if f.ended.is_none() => t = f.caller,
                _ => return true,
            }
        }
    }

    /// The budget and instance `t`, a task or a frame, charges.
    fn charges(&self, t: TaskId) -> Option<(&Arc<BudgetCell>, Option<InstanceId>)> {
        match self.tasks.get(&t) {
            Some(task) => Some((&task.budget, task.instance)),
            None => self.frame(t).map(|f| (&f.budget, Some(f.instance))),
        }
    }

    fn parent(&self, t: TaskId) -> Option<TaskId> {
        match self.tasks.get(&t) {
            Some(task) => task.parent,
            None => self.frame(t).map(|f| f.caller),
        }
    }

    /// Records `child` under `parent`, a task or a frame.
    fn adopt(&mut self, parent: TaskId, child: TaskId) {
        if let Some(pt) = self.tasks.get_mut(&parent) {
            pt.children.push(child);
        } else if let Some(f) = self.frame_mut(parent) {
            f.children.push(child);
        }
    }

    fn id(&mut self) -> u64 {
        self.next += 1;
        self.next
    }

    /// splitmix64.
    fn rand(&mut self) -> u64 {
        self.rng = self.rng.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.rng;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
}

struct Woken {
    id: TaskId,
    woken: Arc<Mutex<Vec<TaskId>>>,
}

impl Wake for Woken {
    fn wake(self: Arc<Self>) {
        self.woken.lock().unwrap().push(self.id);
    }
}

pub(crate) struct Core {
    s: RefCell<State>,
    woken: Arc<Mutex<Vec<TaskId>>>,
}

/// The host's handle on the kernel. Dropping it drops every task and instance.
pub struct Kernel {
    core: Rc<Core>,
}

/// What runtimes and host parts hold: the kernel, without keeping it alive.
#[derive(Clone)]
pub struct KernelRef(Weak<Core>);

impl Drop for Kernel {
    fn drop(&mut self) {
        let (tasks, instances, graveyard) = {
            let mut s = self.core.s.borrow_mut();
            (
                std::mem::take(&mut s.tasks),
                std::mem::take(&mut s.instances),
                std::mem::take(&mut s.graveyard),
            )
        };
        drop(tasks);
        drop(graveyard);
        drop(instances);
    }
}

impl Kernel {
    pub fn new(seed: u64) -> Kernel {
        crate::take_minter();
        Kernel {
            core: Rc::new(Core {
                s: RefCell::new(State {
                    rng: seed,
                    next: 0,
                    tasks: IdMap::default(),
                    ready: BTreeSet::new(),
                    refs: IdMap::default(),
                    queues: BTreeMap::new(),
                    instances: IdMap::default(),
                    graveyard: Vec::new(),
                    current: None,
                    frames: Vec::new(),
                }),
                woken: Arc::new(Mutex::new(Vec::new())),
            }),
        }
    }

    pub fn handle(&self) -> KernelRef {
        KernelRef(Rc::downgrade(&self.core))
    }

    /// Loads `source` in `runtime` as a new instance holding `refs`, and runs its top level as a task. The
    /// promise resolves to the reference to its exports. `budget` limits the instance's memory and the CPU of
    /// everything that runs in it.
    pub fn install(&self, runtime: &dyn Runtime, source: &[u8], refs: Value, budget: Option<Ref>) -> Promise {
        self.handle().install(runtime, source, refs, budget)
    }

    pub fn host(&self, host: Rc<dyn Host>) -> Ref {
        self.handle().add_ref(Target::Host(host))
    }

    pub fn budget(&self, cpu: u64, memory: u64) -> Ref {
        self.handle().add_ref(Target::Budget(BudgetCell::root(cpu, memory)))
    }

    pub fn revocable(&self, to: Ref) -> (Ref, Revoker) {
        self.handle().revocable(to)
    }

    /// Calls `method` through `r` as a new root task, its CPU charged to `budget` when one is given.
    pub fn call(&self, r: Ref, method: &str, args: Vec<Value>, budget: Option<Ref>) -> Promise {
        let k = self.handle();
        let budget = match budget.map(|b| k.budget_cell(b)) {
            Some(Ok(b)) => b,
            Some(Err(f)) => return Promise::ready(Err(f)),
            None => BudgetCell::unlimited(),
        };
        k.enqueue(None, r, method.into(), args, budget)
    }

    pub fn call_deterministic(&self, r: Ref, method: &str, args: Vec<Value>, budget: Option<Ref>) -> Outcome {
        let k = self.handle();
        let budget = match budget {
            Some(b) => k.budget_cell(b)?,
            None => BudgetCell::unlimited(),
        };
        k.call_deterministic(r, method, &args, &budget)
    }

    pub fn cancel(&self, p: &Promise) {
        if let Some(t) = p.task() {
            self.handle().cancel(t, Fail::Cancelled);
        }
    }

    /// Ends an instance: its tasks and every call to it fail with `Gone`.
    pub fn uninstall(&self, r: Ref) {
        let k = self.handle();
        if let Ok(Target::Export(i)) = k.target(r) {
            k.fail_instance(i);
        }
    }

    pub fn budget_left(&self, b: Ref) -> Option<(u64, u64)> {
        self.handle().budget_cell(b).ok().map(|b| (b.cpu_left(), b.mem_left()))
    }

    /// Runs one step; false when nothing can make progress.
    pub fn step(&self) -> bool {
        self.handle().step()
    }

    pub fn run(&self) {
        while self.step() {}
    }

    /// Runs until `p` resolves, or nothing can make progress.
    pub fn block_on(&self, p: &Promise) -> Option<Outcome> {
        while p.result().is_none() && self.step() {}
        p.result()
    }

    pub fn live_tasks(&self) -> usize {
        let s = self.core.s.borrow();
        s.tasks.values().filter(|t| !matches!(t.work, Work::Done)).count()
    }
}

impl KernelRef {
    fn core(&self) -> Rc<Core> {
        self.0.upgrade().expect("the kernel was dropped")
    }

    fn add_ref(&self, t: Target) -> Ref {
        let core = self.core();
        let mut s = core.s.borrow_mut();
        let r = crate::mint(s.id());
        s.refs.insert(r, t);
        r
    }

    fn target(&self, r: Ref) -> Result<Target, Fail> {
        self.core().s.borrow().refs.get(&r).cloned().ok_or(Fail::Gone)
    }

    pub fn revocable(&self, to: Ref) -> (Ref, Revoker) {
        let flag = Rc::new(Cell::new(false));
        let r = self.add_ref(Target::Forward {
            to,
            revoked: flag.clone(),
        });
        (r, Revoker(flag))
    }

    pub(crate) fn budget_cell(&self, r: Ref) -> Result<Arc<BudgetCell>, Fail> {
        match self.resolve(r)? {
            Target::Budget(b) => Ok(b),
            _ => Err(Fail::msg("not a budget")),
        }
    }

    /// Follows forwarders to what `r` finally reaches.
    fn resolve(&self, mut r: Ref) -> Result<Target, Fail> {
        loop {
            match self.target(r)? {
                Target::Forward { to, revoked } => {
                    if revoked.get() {
                        return Err(Fail::Revoked);
                    }
                    r = to;
                }
                t => return Ok(t),
            }
        }
    }

    /// The methods a call through `r` can name, for runtimes that build a proxy's method table.
    pub fn methods(&self, r: Ref) -> Vec<Rc<str>> {
        match self.resolve(r) {
            Ok(Target::Export(i)) => {
                let core = self.core();
                let s = core.s.borrow();
                s.instances.get(&i).map(|i| i.exports.clone()).unwrap_or_default()
            }
            Ok(Target::Host(h)) => h.methods(),
            Ok(Target::Budget(_)) => vec!["split".into(), "remaining".into()],
            Ok(Target::Forward { .. }) | Err(_) => Vec::new(),
        }
    }

    pub fn install(&self, runtime: &dyn Runtime, source: &[u8], refs: Value, budget: Option<Ref>) -> Promise {
        let budget = match budget.map(|b| self.budget_cell(b)) {
            Some(Ok(b)) => b,
            Some(Err(f)) => return Promise::ready(Err(f)),
            None => BudgetCell::unlimited(),
        };
        let id = InstanceId(self.core().s.borrow_mut().id());
        let instance = match runtime.load(self, id, source, budget.clone()) {
            Ok(i) => i,
            Err(f) => return Promise::ready(Err(f)),
        };
        self.core().s.borrow_mut().instances.insert(
            id,
            InstanceSlot {
                instance: instance.clone(),
                budget: budget.clone(),
                exports: Vec::new(),
                gone: false,
            },
        );
        let k = self.clone();
        let tid = self.new_task(None, budget, Some(id));
        let init = instance.init(self.clone(), tid, refs);
        let fut: LocalFuture<Outcome> = Box::pin(async move {
            let exports = init.await?;
            let r = {
                let core = k.core();
                let mut s = core.s.borrow_mut();
                let slot = s.instances.get_mut(&id).ok_or(Fail::Gone)?;
                if slot.gone {
                    return Err(Fail::Gone);
                }
                slot.exports = exports;
                let r = crate::mint(s.id());
                s.refs.insert(r, Target::Export(id));
                r
            };
            Ok(Value::Ref(r))
        });
        self.start(tid, fut);
        self.promise(tid)
    }

    fn new_task(&self, parent: Option<TaskId>, budget: Arc<BudgetCell>, instance: Option<InstanceId>) -> TaskId {
        let core = self.core();
        let mut s = core.s.borrow_mut();
        let id = TaskId(s.id());
        s.tasks.insert(
            id,
            Task {
                parent,
                children: Vec::new(),
                work: Work::Done,
                promise: Promise::new(Some(id)),
                budget,
                instance,
            },
        );
        if let Some(p) = parent {
            s.adopt(p, id);
        }
        id
    }

    fn promise(&self, t: TaskId) -> Promise {
        let core = self.core();
        let s = core.s.borrow();
        s.tasks[&t].promise.clone()
    }

    fn start(&self, t: TaskId, fut: LocalFuture<Outcome>) {
        if self.begin(t, fut) {
            self.core().s.borrow_mut().ready.insert(t);
        }
    }

    /// Gives `t` its future without making it ready, for a caller that polls it at once.
    fn begin(&self, t: TaskId, fut: LocalFuture<Outcome>) -> bool {
        let core = self.core();
        let mut s = core.s.borrow_mut();
        match s.tasks.get_mut(&t) {
            Some(task) if task.promise.result().is_none() => {
                task.work = Work::Running(fut);
                true
            }
            _ => false,
        }
    }

    /// Ends the innermost frame, `t`: a callee that finished leaves no task, and what it started goes to its
    /// caller; one that waits becomes the task `t`, under its caller.
    fn end_frame(&self, t: TaskId, caller: TaskId, started: Started) -> Result<Outcome, Promise> {
        let core = self.core();
        let frame = {
            let mut s = core.s.borrow_mut();
            let at = s
                .frames
                .iter()
                .rposition(|f| f.id == t)
                .expect("the frame is on the stack");
            s.frames.remove(at)
        };
        match started {
            Started::Done(o) => {
                let mut s = core.s.borrow_mut();
                for c in frame.children {
                    if let Some(task) = s.tasks.get_mut(&c) {
                        task.parent = Some(caller);
                        s.adopt(caller, c);
                    }
                }
                Ok(match frame.ended {
                    Some(f) => Err(f),
                    None => o,
                })
            }
            Started::Waiting(f) => {
                let promise = Promise::new(Some(t));
                {
                    let mut s = core.s.borrow_mut();
                    let children: Vec<TaskId> =
                        frame.children.into_iter().filter(|c| s.tasks.contains_key(c)).collect();
                    s.tasks.insert(
                        t,
                        Task {
                            parent: Some(caller),
                            children,
                            work: Work::Done,
                            promise: promise.clone(),
                            budget: frame.budget,
                            instance: Some(frame.instance),
                        },
                    );
                    s.adopt(caller, t);
                }
                if let Some(fail) = frame.ended {
                    self.cancel(t, fail.clone());
                    drop(f);
                    return Ok(Err(fail));
                }
                self.run_now(t, promise, f)
            }
        }
    }

    /// Polls a new task, whose promise is `p`, once, at once: its result if that finished it, else its promise.
    fn run_now(&self, t: TaskId, p: Promise, fut: LocalFuture<Outcome>) -> Result<Outcome, Promise> {
        if self.begin(t, fut) {
            self.poll(t);
        }
        match p.result() {
            Some(o) => Ok(o),
            None => Err(p),
        }
    }

    pub fn task_budget(&self, t: TaskId) -> Arc<BudgetCell> {
        let core = self.core();
        let s = core.s.borrow();
        s.charges(t)
            .map(|(b, _)| b.clone())
            .unwrap_or_else(|| BudgetCell::root(0, 0))
    }

    /// Calls `method` through `r` on behalf of `caller`: the call becomes a child task, started after every
    /// earlier call through `r`.
    pub fn call(&self, caller: TaskId, r: Ref, method: Rc<str>, args: Vec<Value>) -> Promise {
        let budget = self.task_budget(caller);
        self.enqueue(Some(caller), r, method, args, budget)
    }

    /// As `call`, with the call's CPU charged to `budget` (which must be within reach of the caller: it holds the
    /// reference).
    pub fn call_within(&self, caller: TaskId, budget: Ref, r: Ref, method: Rc<str>, args: Vec<Value>) -> Promise {
        match self.budget_cell(budget) {
            Ok(b) => self.enqueue(Some(caller), r, method, args, b),
            Err(f) => Promise::ready(Err(f)),
        }
    }

    fn enqueue(
        &self,
        caller: Option<TaskId>,
        r: Ref,
        method: Rc<str>,
        args: Vec<Value>,
        budget: Arc<BudgetCell>,
    ) -> Promise {
        if let Err(f) = self.resolve(r) {
            return Promise::ready(Err(f));
        }
        if caller.is_some_and(|c| self.cancelled(c)) {
            return Promise::ready(Err(Fail::Cancelled));
        }
        let t = self.new_task(caller, budget, None);
        let core = self.core();
        let mut s = core.s.borrow_mut();
        s.tasks.get_mut(&t).unwrap().work = Work::Call {
            through: r,
            method,
            args,
        };
        s.queues.entry(r).or_default().push_back(t);
        s.tasks[&t].promise.clone()
    }

    /// Runs `fut` as a child of `parent` in the same instance, its CPU charged to `budget` or the parent's.
    pub fn spawn(
        &self,
        parent: TaskId,
        budget: Option<Arc<BudgetCell>>,
        fut: impl FnOnce(TaskId) -> LocalFuture<Outcome>,
    ) -> Promise {
        if self.cancelled(parent) {
            return Promise::ready(Err(Fail::Cancelled));
        }
        let (instance, pb) = {
            let core = self.core();
            let s = core.s.borrow();
            let Some((b, i)) = s.charges(parent) else {
                return Promise::ready(Err(Fail::Cancelled));
            };
            (i, b.clone())
        };
        let t = self.new_task(Some(parent), budget.unwrap_or(pb), instance);
        self.start(t, fut(t));
        self.promise(t)
    }

    pub fn cancelled(&self, t: TaskId) -> bool {
        let core = self.core();
        let s = core.s.borrow();
        s.ended(t)
    }

    /// Cancels `t` and every task under it, failing each with `fail`.
    pub fn cancel(&self, t: TaskId, fail: Fail) {
        let core = self.core();
        let mut promises = Vec::new();
        let mut order = Vec::new();
        {
            let mut s = core.s.borrow_mut();
            let mut stack = vec![t];
            while let Some(t) = stack.pop() {
                order.push(t);
                for f in s
                    .frames
                    .iter_mut()
                    .filter(|f| (f.caller == t || f.id == t) && f.ended.is_none())
                {
                    f.ended = Some(fail.clone());
                    if f.id != t {
                        stack.push(f.id);
                    }
                    stack.extend(f.children.iter().copied());
                }
                let Some(task) = s.tasks.get_mut(&t) else { continue };
                stack.extend(task.children.iter().copied());
                let work = std::mem::replace(&mut task.work, Work::Done);
                promises.push(task.promise.clone());
                match work {
                    Work::Running(f) => s.graveyard.push(f),
                    Work::Call { through, .. } => {
                        if let Some(q) = s.queues.get_mut(&through) {
                            q.retain(|x| *x != t);
                        }
                    }
                    Work::Done => {}
                }
                s.ready.remove(&t);
            }
        }
        for p in promises {
            p.resolve(Err(fail.clone()));
        }
        for t in order.into_iter().rev() {
            self.reap(t);
        }
    }

    /// Drops `t` if it has finished and has no children left, then its parent on the same terms.
    fn reap(&self, t: TaskId) {
        let core = self.core();
        let mut s = core.s.borrow_mut();
        let mut at = Some(t);
        while let Some(t) = at {
            let Some(task) = s.tasks.get(&t) else { break };
            if !matches!(task.work, Work::Done) || task.promise.result().is_none() || !task.children.is_empty() {
                break;
            }
            at = task.parent;
            s.tasks.remove(&t);
            if let Some(p) = at
                && let Some(pt) = s.tasks.get_mut(&p)
                && let Some(i) = pt.children.iter().rposition(|c| *c == t)
            {
                pt.children.swap_remove(i);
            }
        }
    }

    /// The fuel `t` may spend before it must charge: what is left of its budget and its instance's.
    pub fn allowance(&self, t: TaskId) -> u64 {
        let core = self.core();
        let s = core.s.borrow();
        if s.ended(t) {
            return 0;
        }
        let Some((budget, instance)) = s.charges(t) else {
            return 0;
        };
        let mut left = budget.cpu_left();
        if let Some(i) = instance.and_then(|i| s.instances.get(&i)) {
            left = left.min(i.budget.cpu_left());
        }
        left
    }

    /// Charges what `t` ran. When that spends a budget, every task charged to it is stopped (cancelled); true
    /// when `t` itself was.
    pub fn charge(&self, t: TaskId, fuel: u64) -> bool {
        let spent = {
            let core = self.core();
            let s = core.s.borrow();
            let Some((budget, instance)) = s.charges(t) else {
                return true;
            };
            let mut spent = Vec::new();
            if budget.charge_cpu(fuel) {
                spent.push(budget.clone());
            }
            if let Some(ib) = instance.and_then(|i| s.instances.get(&i)).map(|i| &i.budget)
                && !Arc::ptr_eq(ib, budget)
                && ib.charge_cpu(fuel)
            {
                spent.push(ib.clone());
            }
            spent
        };
        if spent.is_empty() {
            return false;
        }
        self.stop_spent(&spent);
        self.cancelled(t)
    }

    /// Stops every task whose budget, or whose instance's budget, is within one of `spent`.
    fn stop_spent(&self, spent: &[Arc<BudgetCell>]) {
        let mut victims: Vec<TaskId> = {
            let core = self.core();
            let s = core.s.borrow();
            s.tasks
                .iter()
                .filter(|(_, t)| t.promise.result().is_none())
                .filter(|(_, t)| {
                    spent.iter().any(|b| {
                        t.budget.within(b)
                            || t.instance
                                .and_then(|i| s.instances.get(&i))
                                .is_some_and(|i| i.budget.within(b))
                    })
                })
                .map(|(id, _)| *id)
                .chain(
                    s.frames
                        .iter()
                        .filter(|f| {
                            spent.iter().any(|b| {
                                f.budget.within(b) || s.instances.get(&f.instance).is_some_and(|i| i.budget.within(b))
                            })
                        })
                        .map(|f| f.id),
                )
                .collect()
        };
        victims.sort();
        for v in victims {
            self.cancel(v, Fail::Cancelled);
        }
    }

    /// Marks an instance failed: its tasks fail with `Gone`, and so does every later call to it.
    pub fn fail_instance(&self, i: InstanceId) {
        self.fail_instance_sparing(i, None)
    }

    /// As `fail_instance`, leaving `spare` (the task whose failure failed it) to end with its own outcome.
    pub fn fail_instance_sparing(&self, i: InstanceId, spare: Option<TaskId>) {
        let mut victims: Vec<TaskId> = {
            let core = self.core();
            let mut s = core.s.borrow_mut();
            if let Some(slot) = s.instances.get_mut(&i) {
                slot.gone = true;
            }
            s.tasks
                .iter()
                .filter(|(id, t)| t.instance == Some(i) && t.promise.result().is_none() && Some(**id) != spare)
                .map(|(id, _)| *id)
                .chain(
                    s.frames
                        .iter()
                        .filter(|f| f.instance == i && Some(f.id) != spare)
                        .map(|f| f.id),
                )
                .collect()
        };
        victims.sort();
        for v in victims {
            self.cancel(v, Fail::Gone);
        }
        let dead = {
            let core = self.core();
            let mut s = core.s.borrow_mut();
            s.refs.retain(|_, t| !matches!(t, Target::Export(x) if *x == i));
            s.instances.remove(&i)
        };
        drop(dead);
    }

    /// Whether `t` is `ancestor` or runs on its behalf.
    pub fn is_within(&self, t: TaskId, ancestor: TaskId) -> bool {
        let core = self.core();
        let s = core.s.borrow();
        let mut at = Some(t);
        while let Some(x) = at {
            if x == ancestor {
                return true;
            }
            at = s.parent(x);
        }
        false
    }

    /// The task whose code is running now, if any.
    pub fn current(&self) -> Option<TaskId> {
        self.core().s.borrow().current
    }

    fn step(&self) -> bool {
        let core = self.core();
        let pick = {
            let mut s = core.s.borrow_mut();
            let woken: Vec<TaskId> = std::mem::take(&mut *core.woken.lock().unwrap());
            for t in woken {
                if s.tasks.get(&t).is_some_and(|t| matches!(t.work, Work::Running(_))) {
                    s.ready.insert(t);
                }
            }
            s.queues.retain(|_, q| !q.is_empty());
            let n = s.ready.len() + s.queues.len();
            if n == 0 {
                return false;
            }
            let k = (s.rand() % n as u64) as usize;
            if k < s.ready.len() {
                let t = *s.ready.iter().nth(k).unwrap();
                s.ready.remove(&t);
                Step::Poll(t)
            } else {
                let r = *s.queues.keys().nth(k - s.ready.len()).unwrap();
                let t = s.queues.get_mut(&r).unwrap().pop_front().unwrap();
                Step::Start(t)
            }
        };
        match pick {
            Step::Poll(t) => self.poll(t),
            Step::Start(t) => self.start_call(t),
        }
        let graveyard = std::mem::take(&mut core.s.borrow_mut().graveyard);
        drop(graveyard);
        true
    }

    fn start_call(&self, t: TaskId) {
        let (through, method, args, promise) = {
            let core = self.core();
            let mut s = core.s.borrow_mut();
            let Some(task) = s.tasks.get_mut(&t) else { return };
            match std::mem::replace(&mut task.work, Work::Done) {
                Work::Call { through, method, args } => (through, method, args, task.promise.clone()),
                other => {
                    task.work = other;
                    return;
                }
            }
        };
        let fut: LocalFuture<Outcome> = match self.resolve(through) {
            Err(f) => Box::pin(std::future::ready(Err(f))),
            Ok(Target::Export(i)) => {
                let inst = {
                    let core = self.core();
                    let mut s = core.s.borrow_mut();
                    match s.instances.get(&i) {
                        Some(slot) if !slot.gone => {
                            let inst = slot.instance.clone();
                            s.tasks.get_mut(&t).unwrap().instance = Some(i);
                            Some(inst)
                        }
                        _ => None,
                    }
                };
                match inst {
                    Some(inst) => inst.call(self.clone(), t, method, args),
                    None => Box::pin(std::future::ready(Err(Fail::Gone))),
                }
            }
            Ok(Target::Host(h)) => match h.call(self.clone(), t, &method, args) {
                Reply::Now(o) => Box::pin(std::future::ready(o)),
                Reply::Later(f) => f,
            },
            Ok(Target::Budget(b)) => Box::pin(std::future::ready(self.budget_call(&b, &method, &args))),
            Ok(Target::Forward { .. }) => unreachable!("resolve follows forwarders"),
        };
        let _ = self.run_now(t, promise, fut);
    }

    /// Calls `method` through `r` for `caller`, at once when nothing is queued through `r`: a host part that
    /// answers at once, or a module export that runs to its end without waiting, is a direct call with no task.
    /// Otherwise the call is a child task and its promise comes back.
    ///
    /// A module export run at once charges the caller's budget. When neither side's install has a CPU budget of
    /// its own, the callee runs on the caller's `counter` and leaves it there; otherwise the caller settles its
    /// counter before and takes a fresh allowance after.
    pub fn call_now(
        &self,
        caller: TaskId,
        r: Ref,
        method: &str,
        args: Args,
        counter: Option<&mut dyn Counter>,
    ) -> Result<Outcome, Promise> {
        let (queued, target) = {
            let core = self.core();
            let s = core.s.borrow();
            if s.ended(caller) {
                return Ok(Err(Fail::Cancelled));
            }
            (s.queues.get(&r).is_some_and(|q| !q.is_empty()), s.refs.get(&r).cloned())
        };
        if queued {
            return match args.into_values() {
                Ok(args) => Err(self.enqueue(Some(caller), r, method.into(), args, self.task_budget(caller))),
                Err(f) => Ok(Err(f)),
            };
        }
        let target = match target {
            Some(Target::Forward { .. }) => self.resolve(r),
            Some(t) => Ok(t),
            None => Err(Fail::Gone),
        };
        match target {
            Err(f) => Ok(Err(f)),
            Ok(Target::Host(h)) => match h.call(
                self.clone(),
                caller,
                method,
                match args.into_values() {
                    Ok(a) => a,
                    Err(f) => return Ok(Err(f)),
                },
            ) {
                Reply::Now(o) => Ok(o),
                Reply::Later(f) => {
                    let t = self.new_task(Some(caller), self.task_budget(caller), None);
                    self.run_now(t, self.promise(t), f)
                }
            },
            Ok(Target::Budget(b)) => Ok(match args.into_values() {
                Ok(args) => self.budget_call(&b, method, &args),
                Err(f) => Err(f),
            }),
            Ok(Target::Export(i)) => {
                let (inst, t, handoff, bounded) = {
                    let core = self.core();
                    let mut s = core.s.borrow_mut();
                    let inst = match s.instances.get(&i) {
                        Some(slot) if !slot.gone => slot.instance.clone(),
                        _ => return Ok(Err(Fail::Gone)),
                    };
                    let Some((budget, from)) = s.charges(caller).map(|(b, i)| (b.clone(), i)) else {
                        return Ok(Err(Fail::Cancelled));
                    };
                    let own = |i: Option<InstanceId>| {
                        i.and_then(|i| s.instances.get(&i))
                            .is_some_and(|i| !i.budget.cpu_unlimited())
                    };
                    let handoff = counter.is_some() && !own(from) && !own(Some(i));
                    let bounded = !budget.cpu_unlimited();
                    let t = TaskId(s.id());
                    s.frames.push(Frame {
                        id: t,
                        caller,
                        instance: i,
                        budget,
                        children: Vec::new(),
                        ended: None,
                    });
                    (inst, t, handoff, bounded)
                };
                match counter {
                    Some(c) if handoff => {
                        let mut fuel = c.take();
                        fuel.bounded = bounded;
                        let started = inst.call_now(self.clone(), t, method, args, Some(&mut fuel));
                        c.give(fuel);
                        self.end_frame(t, caller, started)
                    }
                    Some(c) => {
                        c.settle();
                        let started = inst.call_now(self.clone(), t, method, args, None);
                        let r = self.end_frame(t, caller, started);
                        c.refresh();
                        r
                    }
                    None => {
                        let started = inst.call_now(self.clone(), t, method, args, None);
                        self.end_frame(t, caller, started)
                    }
                }
            }
            Ok(Target::Forward { .. }) => unreachable!("resolve follows forwarders"),
        }
    }

    fn budget_call(&self, b: &Arc<BudgetCell>, method: &str, args: &[Value]) -> Outcome {
        let n = |i: usize| -> Result<u64, Fail> {
            match args.get(i) {
                Some(Value::Num(x)) if *x >= 0.0 => Ok(if x.is_infinite() { u64::MAX } else { *x as u64 }),
                _ => Err(Fail::msg("split takes fuel and bytes, as numbers")),
            }
        };
        match method {
            "split" => {
                let child = b.split(n(0)?, n(1)?);
                Ok(Value::Ref(self.add_ref(Target::Budget(child))))
            }
            "remaining" => Ok(Value::map([
                ("cpu", Value::Num(b.cpu_left() as f64)),
                ("memory", Value::Num(b.mem_left() as f64)),
            ])),
            _ => Err(Fail::msg(format!("a budget has no method {method}"))),
        }
    }

    fn poll(&self, t: TaskId) {
        let core = self.core();
        let mut fut = {
            let mut s = core.s.borrow_mut();
            let Some(task) = s.tasks.get_mut(&t) else { return };
            match std::mem::replace(&mut task.work, Work::Done) {
                Work::Running(f) => f,
                other => {
                    task.work = other;
                    return;
                }
            }
        };
        let waker = Waker::from(Arc::new(Woken {
            id: t,
            woken: core.woken.clone(),
        }));
        let mut cx = Context::from_waker(&waker);
        let prev = core.s.borrow_mut().current.replace(t);
        let r = fut.as_mut().poll(&mut cx);
        core.s.borrow_mut().current = prev;
        match r {
            Poll::Pending => {
                let mut s = core.s.borrow_mut();
                match s.tasks.get_mut(&t) {
                    Some(task) if task.promise.result().is_none() => task.work = Work::Running(fut),
                    _ => s.graveyard.push(fut),
                }
            }
            Poll::Ready(o) => {
                let p = {
                    let s = core.s.borrow();
                    s.tasks.get(&t).map(|t| t.promise.clone())
                };
                core.s.borrow_mut().graveyard.push(fut);
                if let Some(p) = p {
                    p.resolve(o);
                }
                self.reap(t);
            }
        }
    }

    /// Runs `method` through `r` to completion in deterministic mode: the callee may only call references that
    /// are themselves deterministic, and runs on state that no earlier call has touched.
    pub fn call_deterministic(&self, r: Ref, method: &str, args: &[Value], budget: &Arc<BudgetCell>) -> Outcome {
        match self.resolve(r)? {
            Target::Export(i) => {
                let inst = {
                    let core = self.core();
                    let s = core.s.borrow();
                    match s.instances.get(&i) {
                        Some(slot) if !slot.gone => slot.instance.clone(),
                        _ => return Err(Fail::Gone),
                    }
                };
                inst.call_deterministic(self.clone(), method, args, budget)
            }
            Target::Host(h) => h
                .call_deterministic(method, args)
                .unwrap_or_else(|| Err(Fail::msg("this reference can't be called in deterministic mode"))),
            Target::Budget(_) => Err(Fail::msg("a budget can't be read in deterministic mode")),
            Target::Forward { .. } => unreachable!("resolve follows forwarders"),
        }
    }
}

enum Step {
    Poll(TaskId),
    Start(TaskId),
}
