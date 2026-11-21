#![allow(dead_code)]

use std::cell::RefCell;
use std::rc::Rc;

use st_core_kernel::kernel::{KernelRef, TaskId};
use st_core_kernel::runtime::{Host, Reply};
use st_core_kernel::value::{Fail, Outcome, Value};

/// A host part that records what it is called with and answers with its first argument; `wait` answers only
/// after the scheduler has run something else, so calls overlap; `hang` never answers.
#[derive(Default)]
pub struct Log {
    pub calls: RefCell<Vec<(String, Vec<Value>)>>,
}

impl Log {
    pub fn new() -> Rc<Log> {
        Rc::new(Log::default())
    }

    pub fn entries(&self) -> Vec<String> {
        self.calls
            .borrow()
            .iter()
            .map(|(m, a)| format!("{m}{}", a.iter().map(|v| format!(" {v:?}")).collect::<String>()))
            .collect()
    }
}

impl Host for Log {
    fn methods(&self) -> Vec<Rc<str>> {
        vec!["write".into(), "wait".into(), "read".into(), "hang".into()]
    }

    fn call(&self, _k: KernelRef, _task: TaskId, method: &str, args: Vec<Value>) -> Reply {
        self.calls.borrow_mut().push((method.to_string(), args.clone()));
        let answer = args.first().cloned().unwrap_or(Value::Nil);
        match method {
            "wait" => Reply::Later(Box::pin(async move {
                let mut once = false;
                std::future::poll_fn(move |cx| {
                    if once {
                        std::task::Poll::Ready(())
                    } else {
                        once = true;
                        cx.waker().wake_by_ref();
                        std::task::Poll::Pending
                    }
                })
                .await;
                Ok(answer)
            })),
            "write" | "read" => Reply::Now(Ok(answer)),
            "hang" => Reply::Later(Box::pin(std::future::pending())),
            _ => Reply::Now(Err(Fail::msg("no such method"))),
        }
    }

    fn call_deterministic(&self, method: &str, args: &[Value]) -> Option<Outcome> {
        (method == "read").then(|| match args.first() {
            Some(Value::Num(n)) => Ok(Value::Num(n * 2.0)),
            Some(v) => Ok(v.clone()),
            None => Ok(Value::Nil),
        })
    }
}
