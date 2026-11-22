//! The rules every store applies the same way: names and scopes, fields, key order, words, conditions, coverage,
//! and the names of blobs and holds inside values.

use std::cmp::Ordering as Ord;
use std::collections::BTreeSet;
use std::sync::Arc;

use crate::interface::*;

mod merge;
pub use merge::*;

/// Whether a scope's component names reach `name`.
pub fn covers(names: &Option<Vec<Name>>, name: &str) -> bool {
    match names {
        None => true,
        Some(ns) => ns.iter().any(|n| under(n, name)),
    }
}

/// Whether declaring `new` over `old` starts making a component's indexes again: when its schema's version, reader
/// or indexes change.
pub fn rebuilds(old: Option<&Decl>, new: &Decl) -> bool {
    fn shape(d: Option<&Decl>) -> Option<(u32, &Option<Func>, &Vec<Index>)> {
        d.and_then(|d| d.schema.as_ref())
            .map(|s| (s.version, &s.reads, &s.indexes))
    }
    shape(old) != shape(Some(new))
}

/// The components a query reads: those its condition names and those its order sorts by.
pub fn query_names(cond: &Cond, order: &[Sort]) -> Vec<Name> {
    let mut out = Vec::new();
    names(cond, &mut out);
    out.extend(order.iter().map(|s| s.field.component.clone()));
    out
}

/// Whether `name` is `owner` or a name under it.
pub fn under(owner: &str, name: &str) -> bool {
    name == owner || (name.len() > owner.len() && name.starts_with(owner) && name.as_bytes()[owner.len()] == b'.')
}

/// The field at `path` in `v`: nil where a key is missing or a value on the way isn't a map.
pub fn field<'a>(v: &'a Value, path: &[Name]) -> &'a Value {
    static NIL: Value = Value::Nil;
    let mut at = v;
    for k in path {
        match at {
            Value::Map(m) => match m.get(k) {
                Some(x) => at = x,
                None => return &NIL,
            },
            _ => return &NIL,
        }
    }
    at
}

/// `v` with the field at `path` replaced by `new` (nil removes it), making maps on the way. Fails where a value
/// on the way is neither a map nor absent.
pub fn with_field(v: &Value, path: &[Name], new: Value) -> Result<Value> {
    let Some((k, rest)) = path.split_first() else {
        return Ok(new);
    };
    let mut m = match v {
        Value::Map(m) => (**m).clone(),
        Value::Nil => Default::default(),
        _ => return Err(Error::invalid("a field change needs a map")),
    };
    let inner = with_field(m.get(k).unwrap_or(&Value::Nil), rest, new)?;
    if inner == Value::Nil {
        m.remove(k);
    } else {
        m.insert(k.clone(), inner);
    }
    Ok(Value::Map(Arc::new(m)))
}

fn rank(v: &Value) -> u8 {
    match v {
        Value::Nil => 0,
        Value::Bool(_) => 1,
        Value::Num(_) => 2,
        Value::Str(_) => 3,
        Value::Bytes(_) => 4,
        Value::List(_) => 5,
        Value::Map(_) => 6,
        Value::Ref(_) => 7,
    }
}

/// The total order index keys are kept in: by kind (nil, booleans, numbers, text, bytes, lists, maps), then by
/// value (numbers by IEEE total order, text and bytes by bytes, lists and maps element by element).
pub fn key_cmp(a: &Value, b: &Value) -> Ord {
    match (a, b) {
        (Value::Bool(x), Value::Bool(y)) => x.cmp(y),
        (Value::Num(x), Value::Num(y)) => x.total_cmp(y),
        (Value::Str(x), Value::Str(y)) => x.as_bytes().cmp(y.as_bytes()),
        (Value::Bytes(x), Value::Bytes(y)) => x.cmp(y),
        (Value::List(x), Value::List(y)) => {
            for (p, q) in x.iter().zip(y.iter()) {
                match key_cmp(p, q) {
                    Ord::Equal => {}
                    o => return o,
                }
            }
            x.len().cmp(&y.len())
        }
        (Value::Map(x), Value::Map(y)) => {
            for ((kp, p), (kq, q)) in x.iter().zip(y.iter()) {
                match kp.cmp(kq).then_with(|| key_cmp(p, q)) {
                    Ord::Equal => {}
                    o => return o,
                }
            }
            x.len().cmp(&y.len())
        }
        (Value::Ref(x), Value::Ref(y)) => x.cmp(y),
        _ => rank(a).cmp(&rank(b)),
    }
}

/// A value in key order.
#[derive(Clone, Debug)]
pub struct KeyOrd(pub Value);

impl PartialEq for KeyOrd {
    fn eq(&self, o: &Self) -> bool {
        key_cmp(&self.0, &o.0) == Ord::Equal
    }
}
impl Eq for KeyOrd {}
impl PartialOrd for KeyOrd {
    fn partial_cmp(&self, o: &Self) -> Option<Ord> {
        Some(self.cmp(o))
    }
}
impl std::cmp::Ord for KeyOrd {
    fn cmp(&self, o: &Self) -> Ord {
        key_cmp(&self.0, &o.0)
    }
}

/// The bytes an index row takes: its key (several keys of an order one after another), in the encoding whose byte
/// order is key order, and its entity's and node's ids.
pub fn row_bytes(keys: &[Value]) -> u64 {
    keys.iter().map(crate::durable::value_len).sum::<u64>() + 16
}

/// A comparison holds only between two booleans, two numbers (never NaN), two texts or two byte strings.
pub fn compare(a: &Value, op: Ordering, b: &Value) -> bool {
    let o = match (a, b) {
        (Value::Bool(x), Value::Bool(y)) => x.cmp(y),
        (Value::Num(x), Value::Num(y)) => match x.partial_cmp(y) {
            Some(o) => o,
            None => return false,
        },
        (Value::Str(x), Value::Str(y)) => x.as_bytes().cmp(y.as_bytes()),
        (Value::Bytes(x), Value::Bytes(y)) => x.cmp(y),
        _ => return false,
    };
    match op {
        Ordering::Lt => o == Ord::Less,
        Ordering::Le => o != Ord::Greater,
        Ordering::Gt => o == Ord::Greater,
        Ordering::Ge => o != Ord::Less,
    }
}

/// A text's words: its runs of letters and digits, lowercased.
pub fn words(text: &str) -> BTreeSet<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(|w| w.to_lowercase())
        .collect()
}

/// The ids a field holds: one id, or a list of them.
pub fn ids(v: &Value) -> Vec<EntityId> {
    match v {
        Value::List(l) => l.iter().filter_map(EntityId::from_value).collect(),
        v => EntityId::from_value(v).into_iter().collect(),
    }
}

pub fn has_ref(v: &Value) -> bool {
    match v {
        Value::Ref(_) => true,
        Value::List(l) => l.iter().any(has_ref),
        Value::Map(m) => m.values().any(has_ref),
        _ => false,
    }
}

/// A value naming a blob.
pub fn blob_value(h: Hash) -> Value {
    Value::map([("$blob", Value::Bytes(h.0.to_vec().into()))])
}

/// A value naming a hold.
pub fn hold_value(h: HoldId) -> Value {
    Value::map([("$hold", Value::Num(h.0 as f64))])
}

/// Every blob and hold `v` names.
pub fn kept_in(v: &Value, out: &mut impl FnMut(Kept)) {
    match v {
        Value::Map(m) => {
            if m.len() == 1 {
                if let Some(Value::Bytes(b)) = m.get("$blob")
                    && let Ok(h) = <[u8; 32]>::try_from(&b[..])
                {
                    out(Kept::Blob(Hash(h)));
                    return;
                }
                if let Some(id) = m.get("$hold").and_then(EntityId::from_value) {
                    out(Kept::Hold(HoldId(id.0)));
                    return;
                }
            }
            m.values().for_each(|x| kept_in(x, out));
        }
        Value::List(l) => l.iter().for_each(|x| kept_in(x, out)),
        _ => {}
    }
}

/// The bytes a value holds in memory: its own and, through every `Arc` it holds, all below it, counted as if none
/// were shared, so a bound on this bounds what it keeps alive.
pub fn value_bytes(v: &Value) -> usize {
    std::mem::size_of::<Value>()
        + match v {
            Value::Str(s) => s.len(),
            Value::Bytes(b) => b.len(),
            Value::List(l) => l.iter().map(value_bytes).sum(),
            Value::Map(m) => m
                .iter()
                .map(|(k, v)| k.len() + std::mem::size_of::<Arc<str>>() + value_bytes(v))
                .sum(),
            Value::Nil | Value::Bool(_) | Value::Num(_) | Value::Ref(_) => 0,
        }
}

/// The bytes a composed value holds in memory, as [`value_bytes`] counts them.
pub fn merged_bytes(m: &Merged) -> usize {
    value_bytes(&m.value)
        + m.conflicts
            .iter()
            .map(|(p, vs)| p.len() * std::mem::size_of::<Arc<str>>() + vs.iter().map(value_bytes).sum::<usize>())
            .sum::<usize>()
}

pub fn hash(bytes: &[u8]) -> Hash {
    Hash(*blake3::hash(bytes).as_bytes())
}

/// What a condition reads of an entity at a node.
pub trait Facts {
    fn entity(&self) -> EntityId;
    /// Every side of the component's value (nil for an absent side); none when it is absent.
    fn sides(&mut self, component: &str) -> Result<Vec<Value>>;
    fn run(&self, func: &Func, args: &[Value]) -> Result<Value>;
}

/// The key `key` gives for a value of its component.
pub fn key_of(key: &Key, v: &Value, run: &dyn Fn(&Func, &[Value]) -> Result<Value>) -> Result<Value> {
    match key {
        Key::Path(p) => Ok(field(v, p).clone()),
        Key::Computed(f) => run(f, std::slice::from_ref(v)),
        Key::Op { func, arg } => match run(func, &[v.clone(), arg.clone()])? {
            b @ Value::Bool(_) => Ok(b),
            _ => Err(Error::Failed(Fail::msg("a condition operator must return a boolean"))),
        },
    }
}

/// Whether `cond` holds for the entity `facts` reads.
pub fn matches(cond: &Cond, facts: &mut dyn Facts) -> Result<bool> {
    let on_field = |facts: &mut dyn Facts, f: &Field, test: &mut dyn FnMut(&Value) -> bool| -> Result<bool> {
        for side in facts.sides(&f.component)? {
            if side == Value::Nil {
                continue;
            }
            let k = key_of(&f.key, &side, &|func, args| facts.run(func, args))?;
            if test(&k) {
                return Ok(true);
            }
        }
        Ok(false)
    };
    Ok(match cond {
        Cond::Has(c) => facts.sides(c)?.iter().any(|v| *v != Value::Nil),
        Cond::Is(e) => facts.entity() == *e,
        Cond::Eq(f, x) => on_field(facts, f, &mut |v| v == x)?,
        Cond::Cmp(f, op, x) => on_field(facts, f, &mut |v| compare(v, *op, x))?,
        Cond::In(f, xs) => on_field(facts, f, &mut |v| xs.contains(v))?,
        Cond::To(f, id) => on_field(facts, f, &mut |v| ids(v).contains(id))?,
        Cond::Words(f, text) => {
            let want = words(text);
            on_field(facts, f, &mut |v| match v {
                Value::Str(s) => want.is_subset(&words(s)),
                _ => false,
            })?
        }
        Cond::All(cs) => {
            for c in cs {
                if !matches(c, facts)? {
                    return Ok(false);
                }
            }
            true
        }
        Cond::Any(cs) => {
            for c in cs {
                if matches(c, facts)? {
                    return Ok(true);
                }
            }
            false
        }
        Cond::Not(c) => !matches(c, facts)?,
        Cond::Op { component, func, arg } => {
            for side in facts.sides(component)? {
                if side == Value::Nil {
                    continue;
                }
                match facts.run(func, &[side, arg.clone()])? {
                    Value::Bool(true) => return Ok(true),
                    Value::Bool(false) => {}
                    _ => return Err(Error::Failed(Fail::msg("a condition operator must return a boolean"))),
                }
            }
            false
        }
    })
}

/// The component names a condition reads.
pub fn names(cond: &Cond, out: &mut Vec<Name>) {
    match cond {
        Cond::Has(c) | Cond::Op { component: c, .. } => out.push(c.clone()),
        Cond::Is(_) => {}
        Cond::Eq(f, _) | Cond::Cmp(f, _, _) | Cond::In(f, _) | Cond::To(f, _) | Cond::Words(f, _) => {
            out.push(f.component.clone())
        }
        Cond::All(cs) | Cond::Any(cs) => cs.iter().for_each(|c| names(c, out)),
        Cond::Not(c) => names(c, out),
    }
}

/// The indexes declared on a component, as coverage sees them.
/// The indexes a store answers queries from: declared, and built and current.
pub trait Declared {
    fn indexes(&self, component: &str) -> Vec<Index>;
    /// The orders built order indexes serve.
    fn orders(&self) -> Vec<Vec<Sort>>;
}

/// Whether the indexes answer `cond` exactly, so a query reads only what matches.
///
/// `has` and `is` always are; `=`, `in` and comparisons by an ordered index on the key or a composite one starting
/// with it; `to` by a relation index and `words` by a text index on the key; a module operator by an ordered index
/// on its answer for that argument; `all` when each part is covered, or is on a composite index's later key with
/// `=` on every key before it in the same `all`; `any` when each part is; `not` when what it negates is.
pub fn covered(cond: &Cond, d: &dyn Declared) -> bool {
    match cond {
        Cond::Has(_) | Cond::Is(_) => true,
        Cond::Eq(f, _) | Cond::Cmp(f, _, _) | Cond::In(f, _) => d.indexes(&f.component).iter().any(|i| match i {
            Index::Ordered(k) => *k == f.key,
            Index::Composite(ks) => ks.first() == Some(&f.key),
            _ => false,
        }),
        Cond::To(f, _) => d.indexes(&f.component).contains(&Index::Relation(f.key.clone())),
        Cond::Words(f, _) => d.indexes(&f.component).contains(&Index::Text(f.key.clone())),
        Cond::Op { component, func, arg } => d.indexes(component).contains(&Index::Ordered(Key::Op {
            func: func.clone(),
            arg: arg.clone(),
        })),
        Cond::All(cs) => cs.iter().all(|c| covered(c, d) || composite_part(c, cs, d)),
        Cond::Any(cs) => cs.iter().all(|c| covered(c, d)),
        Cond::Not(c) => covered(c, d),
    }
}

/// The indexes a query must have built before it can answer: for each part of the condition none covers, the
/// index that would, and for an order none serves, an order index (on no component).
pub fn needs(cond: &Cond, order: &[Sort], d: &dyn Declared) -> Vec<(Option<Name>, Index)> {
    fn of(cond: &Cond, d: &dyn Declared, out: &mut Vec<(Option<Name>, Index)>) {
        if covered(cond, d) {
            return;
        }
        let mut add = |c: &Name, i: Index| {
            let n = (Some(c.clone()), i);
            if !out.contains(&n) {
                out.push(n);
            }
        };
        match cond {
            Cond::Eq(f, _) | Cond::Cmp(f, _, _) | Cond::In(f, _) => add(&f.component, Index::Ordered(f.key.clone())),
            Cond::To(f, _) => add(&f.component, Index::Relation(f.key.clone())),
            Cond::Words(f, _) => add(&f.component, Index::Text(f.key.clone())),
            Cond::Op { component, func, arg } => add(
                component,
                Index::Ordered(Key::Op {
                    func: func.clone(),
                    arg: arg.clone(),
                }),
            ),
            Cond::All(cs) => {
                for c in cs {
                    if !composite_part(c, cs, d) {
                        of(c, d, out);
                    }
                }
            }
            Cond::Any(cs) => cs.iter().for_each(|c| of(c, d, out)),
            Cond::Not(c) => of(c, d, out),
            Cond::Has(_) | Cond::Is(_) => {}
        }
    }
    let mut out = Vec::new();
    of(cond, d, &mut out);
    if !order.is_empty() && served(order, cond, d).is_none() {
        out.push((None, Index::Order(order.to_vec())));
    }
    out
}

fn composite_part(c: &Cond, all: &[Cond], d: &dyn Declared) -> bool {
    let f = match c {
        Cond::Eq(f, _) | Cond::Cmp(f, _, _) | Cond::In(f, _) => f,
        _ => return false,
    };
    d.indexes(&f.component).iter().any(|i| match i {
        Index::Composite(ks) => match ks.iter().position(|k| *k == f.key) {
            Some(at) => ks[..at].iter().all(|k| {
                all.iter()
                    .any(|o| matches!(o, Cond::Eq(g, _) if g.component == f.component && g.key == *k))
            }),
            None => false,
        },
        _ => false,
    })
}

/// The keys an index (not a list) holds for a value of its component.
pub fn index_keys(index: &Index, v: &Value, run: &dyn Fn(&Func, &[Value]) -> Result<Value>) -> Result<Vec<Value>> {
    Ok(match index {
        Index::Ordered(k) => vec![key_of(k, v, run)?],
        Index::Composite(ks) => {
            vec![Value::List(
                ks.iter().map(|k| key_of(k, v, run)).collect::<Result<Vec<_>>>()?.into(),
            )]
        }
        Index::Relation(k) => {
            let mut v = ids(&key_of(k, v, run)?);
            v.sort();
            v.dedup();
            v.into_iter().map(EntityId::value).collect()
        }
        Index::Text(k) => match key_of(k, v, run)? {
            Value::Str(s) => words(&s).into_iter().map(|w| Value::Str(w.into())).collect(),
            _ => vec![],
        },
        Index::List { .. } | Index::Order(_) => vec![],
    })
}

/// A value's place in an ordered list: the list it is in, and the entity it goes after.
pub fn place(list: &Path, after: &Path, v: &Value) -> Option<(Value, Option<EntityId>)> {
    match field(v, list) {
        Value::Nil => None,
        Value::List(_) | Value::Map(_) | Value::Ref(_) => None,
        k => Some((k.clone(), EntityId::from_value(field(v, after)))),
    }
}

/// Whether `cond` can only hold for an entity with component `c`.
pub fn requires(cond: &Cond, c: &str) -> bool {
    match cond {
        Cond::Has(x) | Cond::Op { component: x, .. } => &**x == c,
        Cond::Eq(f, _) | Cond::Cmp(f, _, _) | Cond::In(f, _) | Cond::To(f, _) | Cond::Words(f, _) => &*f.component == c,
        Cond::All(cs) => cs.iter().any(|x| requires(x, c)),
        Cond::Any(cs) => !cs.is_empty() && cs.iter().all(|x| requires(x, c)),
        Cond::Is(_) | Cond::Not(_) => false,
    }
}

/// The index that serves `order` for `cond`, if one does: an order index for exactly it, or, where every key is on
/// one component the condition requires and all go one way, an ordered index on the one key or a composite one
/// starting with the keys.
pub fn served(order: &[Sort], cond: &Cond, d: &dyn Declared) -> Option<Index> {
    let first = order.first()?;
    let c = &first.field.component;
    if order.iter().all(|s| s.field.component == *c && s.desc == first.desc) && requires(cond, c) {
        let keys: Vec<&Key> = order.iter().map(|s| &s.field.key).collect();
        let found = d.indexes(c).into_iter().find(|i| match i {
            Index::Ordered(k) => keys == [k],
            Index::Composite(ks) => ks.len() >= keys.len() && ks.iter().zip(&keys).all(|(a, b)| a == *b),
            _ => false,
        });
        if found.is_some() {
            return found;
        }
    }
    d.orders().into_iter().find(|o| o == order).map(Index::Order)
}

/// An entity's place in an order: of the keys each side of its values gives (nil where it has none), those that
/// come first.
pub fn sort_keys(
    order: &[Sort],
    sides: &mut dyn FnMut(&str) -> Result<Vec<Value>>,
    run: &dyn Fn(&Func, &[Value]) -> Result<Value>,
) -> Result<Vec<Value>> {
    let mut comps: Vec<&Name> = Vec::new();
    for s in order {
        if !comps.contains(&&s.field.component) {
            comps.push(&s.field.component);
        }
    }
    let mut each: Vec<Vec<Value>> = Vec::new();
    for c in &comps {
        let got: Vec<Value> = sides(c)?.into_iter().filter(|v| *v != Value::Nil).collect();
        each.push(if got.is_empty() { vec![Value::Nil] } else { got });
    }
    let mut best: Option<Vec<Value>> = None;
    let mut pick = vec![0usize; comps.len()];
    loop {
        let mut keys = Vec::new();
        for s in order {
            let i = comps.iter().position(|c| **c == s.field.component).unwrap();
            let v = &each[i][pick[i]];
            keys.push(if *v == Value::Nil {
                Value::Nil
            } else {
                key_of(&s.field.key, v, run)?
            });
        }
        if best
            .as_ref()
            .is_none_or(|b| row_cmp(order, (&keys, EntityId(0)), (b, EntityId(0))).is_lt())
        {
            best = Some(keys);
        }
        let mut i = 0;
        loop {
            if i == pick.len() {
                return Ok(best.unwrap_or_default());
            }
            pick[i] += 1;
            if pick[i] < each[i].len() {
                break;
            }
            pick[i] = 0;
            i += 1;
        }
    }
}

/// The order of two rows: by their keys in `order` (each in its direction), then by entity id.
pub fn row_cmp(order: &[Sort], a: (&[Value], EntityId), b: (&[Value], EntityId)) -> Ord {
    for (i, s) in order.iter().enumerate() {
        let o = key_cmp(&a.0[i], &b.0[i]);
        let o = if s.desc { o.reverse() } else { o };
        if o.is_ne() {
            return o;
        }
    }
    a.1.cmp(&b.1)
}

/// A cursor for a row: its keys, then its entity id.
pub fn row_cursor(keys: &[Value], e: EntityId) -> Cursor {
    let mut v = keys.to_vec();
    v.push(e.value());
    Cursor(Value::List(v.into()))
}

/// The row a cursor names.
pub fn cursor_row(c: &Cursor, order: &[Sort]) -> Result<(Vec<Value>, EntityId)> {
    match &c.0 {
        Value::List(l) if l.len() == order.len() + 1 => {
            let e =
                EntityId::from_value(&l[order.len()]).ok_or_else(|| Error::invalid("not a cursor of this query"))?;
            Ok((l[..order.len()].to_vec(), e))
        }
        _ => Err(Error::invalid("not a cursor of this query")),
    }
}
