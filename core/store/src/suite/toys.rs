//! Toy functions, run natively: change functions, a schema reader, a computed key and a condition operator, each
//! counting its calls.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;

use crate::interface::*;

#[derive(Default)]
pub struct Toys {
    calls: RefCell<HashMap<Vec<u8>, u64>>,
}

pub fn f(name: &str) -> Func {
    Func::new(name)
}

fn num(v: &Value) -> Option<f64> {
    match v {
        Value::Nil => Some(0.0),
        Value::Num(n) => Some(*n),
        _ => None,
    }
}

impl Toys {
    pub fn calls(&self, name: &str) -> u64 {
        self.calls.borrow().get(name.as_bytes()).copied().unwrap_or(0)
    }
}

impl Run for Toys {
    fn run(&self, func: &Func, args: &[Value]) -> Outcome {
        *self.calls.borrow_mut().entry(func.0.to_vec()).or_default() += 1;
        let arg = |i: usize| args.get(i).cloned().unwrap_or(Value::Nil);
        match &*func.0 {
            b"set" => Ok(arg(1)),
            b"add" => match (num(&arg(0)), num(&arg(1))) {
                (Some(a), Some(b)) => Ok(Value::Num(a + b)),
                _ => Err(Fail::msg("add: not a number")),
            },
            b"append" => match arg(0) {
                Value::Nil => Ok(Value::list(vec![arg(1)])),
                Value::List(l) => {
                    let mut l = l.to_vec();
                    l.push(arg(1));
                    Ok(Value::List(l.into()))
                }
                _ => Err(Fail::msg("append: not a list")),
            },
            // Settles a conflict by taking the side at `arg`; elsewhere keeps the value.
            b"pick" => match args.get(2) {
                Some(Value::List(sides)) => {
                    let i = num(&arg(1)).unwrap_or(0.0) as usize;
                    Ok(sides.get(i.min(sides.len() - 1)).cloned().unwrap_or(Value::Nil))
                }
                _ => Ok(arg(0)),
            },
            b"fail" => Err(Fail::msg("fail")),
            // A reader to schema version 2: a map gains `seen`, the version it was written under.
            b"reads" => match arg(0) {
                Value::Map(m) => {
                    let mut m = (*m).clone();
                    m.insert("seen".into(), arg(1));
                    Ok(Value::Map(Arc::new(m)))
                }
                v => Ok(v),
            },
            // A computed key: twice the value's `x`.
            b"twice" => Ok(match crate::rules::field(&arg(0), &[Name::from("x")]) {
                Value::Num(n) => Value::Num(n * 2.0),
                _ => Value::Nil,
            }),
            // An operator: whether the value's `x` is a multiple of `arg`.
            b"multiple" => Ok(Value::Bool(
                match (crate::rules::field(&arg(0), &[Name::from("x")]), &arg(1)) {
                    (Value::Num(x), Value::Num(d)) if *d != 0.0 => x % d == 0.0,
                    _ => false,
                },
            )),
            _ => Err(Fail::msg("no such toy")),
        }
    }
}
