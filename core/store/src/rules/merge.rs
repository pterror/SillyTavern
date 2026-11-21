//! How a component's value composes from changes to it or to its fields, and how merged branches' values meet.

use std::sync::Arc;

use super::field;
use crate::interface::*;

/// Whether `p` is `q` or a path inside it.
pub fn within(p: &[Name], q: &[Name]) -> bool {
    p.len() >= q.len() && p[..q.len()] == *q
}

/// `v` with the field at `path` replaced by `new` (nil removes it), making maps on the way and replacing whatever
/// isn't one (removing a field from what isn't a map leaves it): how a field written lands on the value under it.
pub fn put_field(v: &Value, path: &[Name], new: Value) -> Value {
    let Some((k, rest)) = path.split_first() else {
        return new;
    };
    let mut m = match v {
        Value::Map(m) => (**m).clone(),
        _ if new == Value::Nil => return v.clone(),
        _ => Default::default(),
    };
    let inner = put_field(m.get(k).unwrap_or(&Value::Nil), rest, new);
    if inner == Value::Nil {
        m.remove(k);
    } else {
        m.insert(k.clone(), inner);
    }
    Value::Map(Arc::new(m))
}

/// A component's value where merged branches may disagree on parts of it: the agreed value with each part they
/// disagree on taken out, and those parts (no one within another) with their sides, by path.
#[derive(Clone, Debug, PartialEq)]
pub struct Merged {
    pub value: Value,
    pub conflicts: Vec<(Path, Vec<Value>)>,
}

fn push_side(sides: &mut Vec<Value>, v: Value) {
    if !sides.contains(&v) {
        sides.push(v);
    }
}

impl Merged {
    pub fn absent() -> Merged {
        Merged {
            value: Value::Nil,
            conflicts: vec![],
        }
    }

    /// Writes `v` at `p`: parts within `p` are settled; a part `p` is inside keeps its sides, each with `p` written.
    pub fn set(&mut self, p: &[Name], v: Value) {
        self.conflicts.retain(|(q, _)| !within(q, p));
        if let Some(i) = self.conflicts.iter().position(|(q, _)| within(p, q)) {
            let (q, sides) = self.conflicts.remove(i);
            let mut out = Vec::new();
            for s in sides {
                push_side(&mut out, put_field(&s, &p[q.len()..], v.clone()));
            }
            self.disagree(&q, out);
        } else {
            self.value = put_field(&self.value, p, v);
        }
    }

    /// Makes `p` a part merged branches disagree on, with `sides`; a single side is agreement.
    pub fn disagree(&mut self, p: &[Name], sides: Vec<Value>) {
        if sides.len() == 1 {
            let v = sides.into_iter().next().unwrap();
            return self.set(p, v);
        }
        if let Some(i) = self
            .conflicts
            .iter()
            .position(|(q, _)| within(p, q) && q.len() < p.len())
        {
            let (q, old) = self.conflicts.remove(i);
            let mut out = Vec::new();
            for o in &old {
                for s in &sides {
                    push_side(&mut out, put_field(o, &p[q.len()..], s.clone()));
                }
            }
            return self.disagree(&q, out);
        }
        self.conflicts.retain(|(q, _)| !within(q, p));
        self.value = put_field(&self.value, p, Value::Nil);
        let at = self.conflicts.partition_point(|(q, _)| **q < *p);
        self.conflicts.insert(at, (p.into(), sides));
    }

    /// The whole value once per side: the k-th takes each part's k-th side (its last, where it has fewer).
    pub fn variants(&self) -> Vec<Value> {
        let n = self.conflicts.iter().map(|c| c.1.len()).max().unwrap_or(1);
        let mut out = Vec::new();
        for k in 0..n {
            let mut v = self.value.clone();
            for (q, sides) in &self.conflicts {
                v = put_field(&v, q, sides[k.min(sides.len() - 1)].clone());
            }
            push_side(&mut out, v);
        }
        out
    }

    /// Every side of the value at `p`.
    pub fn sides_at(&self, p: &[Name]) -> Vec<Value> {
        let mut out = Vec::new();
        if let Some((q, sides)) = self.conflicts.iter().find(|(q, _)| within(p, q)) {
            for s in sides {
                push_side(&mut out, field(s, &p[q.len()..]).clone());
            }
        } else if self.conflicts.iter().any(|(q, _)| within(q, p)) {
            for v in self.variants() {
                push_side(&mut out, field(&v, p).clone());
            }
        } else {
            out.push(field(&self.value, p).clone());
        }
        out
    }

    /// Whether `p` lies strictly inside a part merged branches disagree on.
    pub fn inside_conflict(&self, p: &[Name]) -> bool {
        self.conflicts.iter().any(|(q, _)| within(p, q) && q.len() < p.len())
    }

    pub fn got(&self) -> Got {
        match &self.conflicts[..] {
            [] if self.value == Value::Nil => Got::Absent,
            [] => Got::One(self.value.clone()),
            [(q, sides)] if q.is_empty() => Got::Sides(sides.clone()),
            _ => Got::Fields {
                value: self.value.clone(),
                conflicts: self.conflicts.clone(),
            },
        }
    }
}

/// The value at a merge from its parents' values, `touched[i]` holding the paths changed on parent `i`'s side
/// since the history all parents share. A part some side changed takes the value the sides that changed it give;
/// where they give different values, it keeps every side. What no side changed, every parent agrees on.
pub fn merge(vals: &[Merged], touched: &[Vec<Path>]) -> Merged {
    if vals.iter().all(|v| *v == vals[0]) {
        return vals[0].clone();
    }
    let all: Vec<&Path> = touched.iter().flatten().collect();
    let mut roots: Vec<Path> = all
        .iter()
        .filter(|p| !all.iter().any(|q| within(p, q) && q.len() < p.len()))
        .map(|p| (*p).clone())
        .collect();
    roots.sort();
    roots.dedup();
    let mut out = vals[0].clone();
    for r in roots {
        let mut sides = Vec::new();
        for (i, v) in vals.iter().enumerate() {
            if touched[i].iter().any(|p| within(p, &r)) {
                for s in v.sides_at(&r) {
                    push_side(&mut sides, s);
                }
            }
        }
        out.disagree(&r, sides);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(entries: &[(&str, f64)]) -> Value {
        Value::map(entries.iter().map(|(k, v)| (*k, Value::Num(*v))))
    }

    #[test]
    fn changes_to_different_fields_merge_and_to_one_field_disagree_there_only() {
        let base = Merged {
            value: m(&[("a", 0.0), ("b", 0.0)]),
            conflicts: vec![],
        };
        let mut left = base.clone();
        left.set(&path(&["a"]), Value::Num(1.0));
        let mut right = base.clone();
        right.set(&path(&["b"]), Value::Num(2.0));
        let got = merge(&[left.clone(), right], &[vec![path(&["a"])], vec![path(&["b"])]]);
        assert_eq!(got.got(), Got::One(m(&[("a", 1.0), ("b", 2.0)])));
        let mut other = base.clone();
        other.set(&path(&["a"]), Value::Num(3.0));
        let got = merge(&[left, other], &[vec![path(&["a"])], vec![path(&["a"])]]);
        assert_eq!(
            got.got(),
            Got::Fields {
                value: m(&[("b", 0.0)]),
                conflicts: vec![(path(&["a"]), vec![Value::Num(1.0), Value::Num(3.0)])]
            }
        );
        let mut settled = got.clone();
        settled.set(&path(&["a"]), Value::Num(9.0));
        assert_eq!(settled.got(), Got::One(m(&[("a", 9.0), ("b", 0.0)])));
        let mut whole = got;
        whole.set(&path(&[]), Value::Num(5.0));
        assert_eq!(whole.got(), Got::One(Value::Num(5.0)));
    }
}
