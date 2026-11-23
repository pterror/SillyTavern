//! Queries, read from index rows alone. A condition becomes streams of entities in id order: a key's entities at
//! the node (each decided by its nearest row on the node's first-parent ancestry), unions, intersections driven by
//! the part with the fewest rows, differences for `not`, and checks of one entity's keys for conditions that range
//! over them. An order is walked off the index that serves it, a key at a time. A page reads what it gives and the
//! rows it passes over, and holds nothing else.

use std::collections::BTreeSet;

use super::cells::View;
use super::codec::{list_prefix, prefix_end, u64_of, value_bytes, value_of};
use super::disk::Keys;
use super::graph::Seg;
use super::keys;
use super::rows::{PRESENT, get_keys, get_row};
use super::state::Kind;
use super::tx::Tx;
use crate::interface::*;
use crate::rules::{self, Declared};

/// The indexes a query at present may read: declared, and built and current.
pub struct Now<'a, 'b, K: Keys>(pub &'a Tx<'b, K>);

impl<K: Keys> Declared for Now<'_, '_, K> {
    fn indexes(&self, c: &str) -> Vec<Index> {
        let mut out: Vec<Index> = self
            .0
            .decl(c)
            .ok()
            .flatten()
            .and_then(|d| d.schema)
            .map_or(vec![], |s| s.indexes);
        for (_, x) in self.0.reg.of(c) {
            if x.kind == Kind::Built && x.built.as_ref().is_some_and(|b| b.current) {
                out.push(x.index.clone().unwrap());
            }
        }
        out
    }

    fn orders(&self) -> Vec<Vec<Sort>> {
        self.0
            .reg
            .orders()
            .filter(|(_, x)| x.built.as_ref().is_some_and(|b| b.current))
            .filter_map(|(_, x)| match &x.index {
                Some(Index::Order(o)) => Some(o.clone()),
                _ => None,
            })
            .collect()
    }
}

/// Only the declared indexes: what a query would need built if nothing were.
pub struct DeclaredOnly<'a, 'b, K: Keys>(pub &'a Tx<'b, K>);

impl<K: Keys> Declared for DeclaredOnly<'_, '_, K> {
    fn indexes(&self, c: &str) -> Vec<Index> {
        self.0
            .decl(c)
            .ok()
            .flatten()
            .and_then(|d| d.schema)
            .map_or(vec![], |s| s.indexes)
    }

    fn orders(&self) -> Vec<Vec<Sort>> {
        vec![]
    }
}

/// The indexes declared as of a past position.
struct Then<'a, 'b, K: Keys>(&'a Tx<'b, K>, u64);

impl<K: Keys> Declared for Then<'_, '_, K> {
    fn indexes(&self, c: &str) -> Vec<Index> {
        self.0
            .decl_at(c, self.1)
            .ok()
            .flatten()
            .and_then(|d| d.schema)
            .map_or(vec![], |s| s.indexes)
    }

    fn orders(&self) -> Vec<Vec<Sort>> {
        vec![]
    }
}

/// What a query reads: at a node, as of a position when it is past, through a scope.
pub struct Q<'s> {
    pub n: NodeId,
    pub past: Option<u64>,
    pub scope: &'s Scope,
}

/// Where a query reads rows: the stretches of its node's first-parent ancestry, nearest first, as of a position.
struct At<'t, 'a, K: Keys> {
    tx: &'t Tx<'a, K>,
    segs: Vec<Seg>,
    at: u64,
    past: bool,
}

/// The entity and depth at the end of a row's key, and the position a closed row held from, when `closed`.
fn row_tail(k: &[u8], closed: bool) -> Result<(EntityId, u32)> {
    let n = k.len() - if closed { 8 } else { 0 };
    Ok((EntityId(u64_of(&k[n - 16..n - 8])?), u64_of(&k[n - 8..n])? as u32))
}

impl<K: Keys> At<'_, '_, K> {
    /// The first entity from `from` with a row of `key` in index `id` at a depth of `seg` the query reads, holding
    /// as of its position.
    fn first_on(&self, id: u64, seg: Seg, key: &[u8], from: EntityId) -> Result<Option<EntityId>> {
        let mut best: Option<EntityId> = None;
        for closed in [false, true] {
            if closed && !self.past {
                continue;
            }
            let base = if closed {
                keys::hists_of(id, seg.path, key)
            } else {
                keys::rows_of(id, seg.path, key)
            };
            let mut start = base.clone();
            start.extend_from_slice(&from.0.to_be_bytes());
            let mut end = prefix_end(&base);
            if let Some(b) = best {
                end = base.clone();
                end.extend_from_slice(&b.0.to_be_bytes());
            }
            let at = self.at;
            let mut found = None;
            let mut bad = None;
            self.tx.visit(&start, &end, false, |k, v| {
                let held = row_tail(k, closed).and_then(|(e, d)| {
                    if d > seg.cut {
                        return Ok(None);
                    }
                    let (_, pos) = get_row(v)?;
                    let ok = if closed {
                        u64_of(&k[k.len() - 8..])? <= at && at < pos
                    } else {
                        pos <= at
                    };
                    Ok(ok.then_some(e))
                });
                match held {
                    Ok(Some(e)) => {
                        found = Some(e);
                        false
                    }
                    Ok(None) => true,
                    Err(err) => {
                        bad = Some(err);
                        false
                    }
                }
            })?;
            if let Some(e) = bad {
                return Err(e);
            }
            if let Some(e) = found {
                best = Some(best.map_or(e, |b| b.min(e)));
            }
        }
        Ok(best)
    }

    /// The sign of the nearest row of `key` for `e` in index `id` on `seg`, holding as of the query's position.
    fn nearest_on(&self, id: u64, seg: Seg, key: &[u8], e: EntityId) -> Result<Option<(u32, bool)>> {
        let mut best: Option<(u32, bool)> = None;
        let lo = keys::row(id, seg.path, key, e, 0);
        let hi = keys::row(id, seg.path, key, e, seg.cut.saturating_add(1));
        let end = if seg.cut == u32::MAX { prefix_end(&lo[..lo.len() - 8]) } else { hi };
        let at = self.at;
        let mut bad = None;
        self.tx.visit(&lo, &end, true, |k, v| {
            match (row_tail(k, false), get_row(v)) {
                (Ok((_, d)), Ok((s, from))) => {
                    if from <= at {
                        best = Some((d, s));
                        return false;
                    }
                    true
                }
                (Err(err), _) | (_, Err(err)) => {
                    bad = Some(err);
                    false
                }
            }
        })?;
        if let Some(e) = bad {
            return Err(e);
        }
        if self.past {
            let base = keys::hists_of(id, seg.path, key);
            let mut start = base.clone();
            start.extend_from_slice(&e.0.to_be_bytes());
            let end = prefix_end(&start);
            self.tx.visit(&start, &end, false, |k, v| {
                match (row_tail(k, true), get_row(v), u64_of(&k[k.len() - 8..])) {
                    (Ok((_, d)), Ok((s, to)), Ok(from)) => {
                        if d <= seg.cut && from <= at && at < to && best.is_none_or(|b| d > b.0) {
                            best = Some((d, s));
                        }
                        true
                    }
                    (Err(err), _, _) | (_, Err(err), _) | (_, _, Err(err)) => {
                        bad = Some(err);
                        false
                    }
                }
            })?;
            if let Some(e) = bad {
                return Err(e);
            }
        }
        Ok(best)
    }

    /// Whether `e` has `key` in index `id` at the node: its nearest row says so.
    fn has_key(&self, id: u64, key: &[u8], e: EntityId) -> Result<bool> {
        for s in &self.segs {
            if let Some((_, sign)) = self.nearest_on(id, *s, key, e)? {
                return Ok(sign);
            }
        }
        Ok(false)
    }

    /// The first entity from `from` that has `key` in index `id` at the node.
    fn key_from(&self, id: u64, key: &[u8], mut from: EntityId) -> Result<Option<EntityId>> {
        loop {
            let mut cand: Option<EntityId> = None;
            for s in &self.segs {
                if let Some(e) = self.first_on(id, *s, key, from)? {
                    cand = Some(cand.map_or(e, |c| c.min(e)));
                }
            }
            let Some(e) = cand else { return Ok(None) };
            if self.has_key(id, key, e)? {
                return Ok(Some(e));
            }
            from = EntityId(e.0 + 1);
        }
    }

    /// The entity's keys in index `id` at the node: those of the nearest node deciding them.
    fn entity_keys(&self, id: u64, e: EntityId) -> Result<BTreeSet<Vec<u8>>> {
        for s in &self.segs {
            let lo = keys::ekeys_path(id, e, s.path);
            let mut depth = s.cut;
            loop {
                let hi = keys::ekeys(id, e, s.path, depth, self.at.saturating_add(1));
                let Some((k, v)) = self.tx.last_in(&lo, &hi)? else { break };
                let n = k.len();
                let d = u64_of(&k[n - 16..n - 8])? as u32;
                if u64_of(&k[n - 8..])? <= self.at {
                    return get_keys(&v);
                }
                depth = d;
            }
        }
        Ok(BTreeSet::new())
    }
}

/// A range of keys in their byte order, the end excluded.
#[derive(Clone, Debug)]
struct Span {
    lo: Vec<u8>,
    hi: Vec<u8>,
}

impl Span {
    fn holds(&self, k: &[u8]) -> bool {
        self.lo.as_slice() <= k && k < self.hi.as_slice()
    }
}

/// Entities in id order.
enum Src {
    Nothing,
    Is(EntityId),
    Key { id: u64, key: Vec<u8> },
    Any(Vec<Src>),
    /// Its first part drives; each entity it gives is sought in the rest.
    All(Vec<Src>),
    Not(Box<Src>, Box<Src>),
    /// What `base` gives whose keys in index `id` fall in `span`.
    Range { base: Box<Src>, id: u64, span: Span },
}

impl Src {
    fn seek<K: Keys>(&self, at: &At<'_, '_, K>, from: EntityId) -> Result<Option<EntityId>> {
        match self {
            Src::Nothing => Ok(None),
            Src::Is(e) => Ok((*e >= from).then_some(*e)),
            Src::Key { id, key } => at.key_from(*id, key, from),
            Src::Any(parts) => {
                let mut best: Option<EntityId> = None;
                for p in parts {
                    if let Some(e) = p.seek(at, from)? {
                        best = Some(best.map_or(e, |b| b.min(e)));
                    }
                }
                Ok(best)
            }
            Src::All(parts) => {
                let Some((first, rest)) = parts.split_first() else { return Ok(None) };
                let mut x = from;
                'next: loop {
                    let Some(e) = first.seek(at, x)? else { return Ok(None) };
                    x = e;
                    for p in rest {
                        match p.seek(at, x)? {
                            None => return Ok(None),
                            Some(y) if y == x => {}
                            Some(y) => {
                                x = y;
                                continue 'next;
                            }
                        }
                    }
                    return Ok(Some(x));
                }
            }
            Src::Not(all, not) => {
                let mut x = from;
                loop {
                    let Some(e) = all.seek(at, x)? else { return Ok(None) };
                    if not.seek(at, e)? != Some(e) {
                        return Ok(Some(e));
                    }
                    x = EntityId(e.0 + 1);
                }
            }
            Src::Range { base, id, span } => {
                let mut x = from;
                loop {
                    let Some(e) = base.seek(at, x)? else { return Ok(None) };
                    if at.entity_keys(*id, e)?.iter().any(|k| span.holds(k)) {
                        return Ok(Some(e));
                    }
                    x = EntityId(e.0 + 1);
                }
            }
        }
    }
}

/// A stream and how many rows it may give, which orders a conjunction's parts.
struct Plan {
    src: Src,
    rows: u64,
}

impl<'a, K: Keys> Tx<'a, K> {
    fn ix_id(&self, c: &str, i: &Index, past: bool) -> Option<u64> {
        let declared = self.reg.find(Kind::Declared, Some(c), Some(i));
        if past {
            return declared;
        }
        let now = self
            .decl(c)
            .ok()
            .flatten()
            .and_then(|d| d.schema)
            .is_some_and(|s| s.indexes.contains(i));
        if now {
            declared
        } else {
            self.reg.find(Kind::Built, Some(c), Some(i))
        }
    }

    fn key_plan(&self, id: u64, key: Vec<u8>) -> Result<Plan> {
        let rows = self.key_count(id, &key)?;
        Ok(Plan {
            src: Src::Key { id, key },
            rows,
        })
    }

    fn presence_plan(&self, c: &str) -> Result<Plan> {
        match self.reg.find(Kind::Presence, Some(c), None) {
            Some(id) => self.key_plan(id, PRESENT.to_vec()),
            None => Ok(Plan {
                src: Src::Nothing,
                rows: 0,
            }),
        }
    }

    /// The index serving `=`, `in` and comparisons on the field, and whether it is a composite one starting with it.
    fn field_index(&self, f: &Field, d: &dyn Declared, past: bool) -> Option<(u64, bool)> {
        d.indexes(&f.component).into_iter().find_map(|i| match &i {
            Index::Ordered(k) if *k == f.key => self.ix_id(&f.component, &i, past).map(|id| (id, false)),
            Index::Composite(ks) if ks.first() == Some(&f.key) => {
                self.ix_id(&f.component, &i, past).map(|id| (id, true))
            }
            _ => None,
        })
    }

    fn range_plan(&self, c: &str, id: u64, span: Span) -> Result<Plan> {
        let base = self.presence_plan(c)?;
        Ok(Plan {
            rows: base.rows,
            src: Src::Range {
                base: Box::new(base.src),
                id,
                span,
            },
        })
    }

    /// The stream of what `cond` holds for, from the indexes alone; `None` where none serves a part of it.
    fn plan(&self, cond: &Cond, d: &dyn Declared, past: bool) -> Result<Option<Plan>> {
        let by_index =
            |tx: &Self, c: &str, i: &Index| -> Option<u64> { d.indexes(c).contains(i).then(|| tx.ix_id(c, i, past)).flatten() };
        Ok(Some(match cond {
            Cond::Has(c) => self.presence_plan(c)?,
            Cond::Is(e) => Plan {
                src: Src::Is(*e),
                rows: 1,
            },
            Cond::Eq(f, v) => {
                let Some((id, composite)) = self.field_index(f, d, past) else { return Ok(None) };
                if composite {
                    let p = list_prefix(std::slice::from_ref(v));
                    self.range_plan(
                        &f.component,
                        id,
                        Span {
                            hi: prefix_end(&p),
                            lo: p,
                        },
                    )?
                } else {
                    self.key_plan(id, value_bytes(v))?
                }
            }
            Cond::In(f, vs) => {
                let mut parts = Vec::new();
                let mut rows = 0u64;
                for v in vs {
                    let Some(p) = self.plan(&Cond::Eq(f.clone(), v.clone()), d, past)? else { return Ok(None) };
                    rows = rows.saturating_add(p.rows);
                    parts.push(p.src);
                }
                Plan {
                    src: Src::Any(parts),
                    rows,
                }
            }
            Cond::Cmp(f, op, v) => {
                let Some((id, composite)) = self.field_index(f, d, past) else { return Ok(None) };
                let kind = value_bytes(v)[0];
                let (lo, hi) = if composite {
                    let mut lo = vec![6u8];
                    let mut hi = vec![6u8];
                    match op {
                        Ordering::Gt | Ordering::Ge => {
                            lo.extend(value_bytes(v));
                            hi.push(kind + 1);
                        }
                        Ordering::Lt | Ordering::Le => {
                            lo.push(kind);
                            hi = prefix_end(&list_prefix(std::slice::from_ref(v)));
                        }
                    }
                    (lo, hi)
                } else {
                    match op {
                        Ordering::Gt | Ordering::Ge => (value_bytes(v), vec![kind + 1]),
                        Ordering::Lt | Ordering::Le => (vec![kind], prefix_end(&value_bytes(v))),
                    }
                };
                let p = self.range_plan(&f.component, id, Span { lo, hi })?;
                let exact = Cond::Cmp(f.clone(), *op, v.clone());
                return Ok(Some(self.exact_cmp(p, &exact)));
            }
            Cond::To(f, e) => {
                let Some(id) = by_index(self, &f.component, &Index::Relation(f.key.clone())) else { return Ok(None) };
                self.key_plan(id, value_bytes(&e.value()))?
            }
            Cond::Words(f, text) => {
                let Some(id) = by_index(self, &f.component, &Index::Text(f.key.clone())) else { return Ok(None) };
                let ws = rules::words(text);
                if ws.is_empty() {
                    return Ok(Some(self.key_plan(id, super::rows::TEXT.to_vec())?));
                }
                let mut parts = Vec::new();
                for w in ws {
                    parts.push(self.key_plan(id, value_bytes(&Value::Str(w.into())))?);
                }
                parts.sort_by_key(|p| p.rows);
                Plan {
                    rows: parts[0].rows,
                    src: Src::All(parts.into_iter().map(|p| p.src).collect()),
                }
            }
            Cond::All(cs) => {
                let mut parts = Vec::new();
                for c in cs {
                    match self.plan(c, d, past)? {
                        Some(p) => parts.push(p),
                        None => return Ok(None),
                    }
                }
                if parts.is_empty() {
                    return Ok(None);
                }
                parts.sort_by_key(|p| p.rows);
                let (ranges, streams): (Vec<Plan>, Vec<Plan>) =
                    parts.into_iter().partition(|p| matches!(p.src, Src::Range { .. }));
                let mut checks = Vec::new();
                let mut base = match streams.len() {
                    0 => None,
                    1 => Some(streams.into_iter().next().unwrap()),
                    _ => Some(Plan {
                        rows: streams[0].rows,
                        src: Src::All(streams.into_iter().map(|p| p.src).collect()),
                    }),
                };
                for r in ranges {
                    let mut src = r.src;
                    while let Src::Range { base: own, id, span } = src {
                        checks.push((id, span));
                        src = *own;
                    }
                    if base.is_none() {
                        base = Some(Plan { src, rows: r.rows });
                    }
                }
                let mut out = base.unwrap();
                for (id, span) in checks {
                    out = Plan {
                        rows: out.rows,
                        src: Src::Range {
                            base: Box::new(out.src),
                            id,
                            span,
                        },
                    };
                }
                out
            }
            Cond::Any(cs) => {
                let mut parts = Vec::new();
                let mut rows = 0u64;
                for c in cs {
                    match self.plan(c, d, past)? {
                        Some(p) => {
                            rows = rows.saturating_add(p.rows);
                            parts.push(p.src);
                        }
                        None => return Ok(None),
                    }
                }
                Plan {
                    src: Src::Any(parts),
                    rows,
                }
            }
            Cond::Op { component, func, arg } => {
                let i = Index::Ordered(Key::Op {
                    func: func.clone(),
                    arg: arg.clone(),
                });
                let Some(id) = by_index(self, component, &i) else { return Ok(None) };
                self.key_plan(id, value_bytes(&Value::Bool(true)))?
            }
            Cond::Not(c) => {
                let Some(inner) = self.plan(c, d, past)? else { return Ok(None) };
                let all = self.universe_any()?;
                Plan {
                    rows: all.rows,
                    src: Src::Not(Box::new(all.src), Box::new(inner.src)),
                }
            }
        }))
    }

    /// A comparison's range in key order holds what the comparison does but for keys of other kinds, which compare
    /// to nothing, and the bound itself for a strict one: both are left out of the range itself.
    fn exact_cmp(&self, p: Plan, cond: &Cond) -> Plan {
        let Cond::Cmp(_, op, v) = cond else { return p };
        let Src::Range { base, id, span } = p.src else { return p };
        let bound = value_bytes(v);
        let span = match op {
            Ordering::Gt => Span {
                lo: prefix_end(&bound),
                hi: span.hi,
            },
            Ordering::Lt if span.lo.first() == Some(&6) => {
                let mut hi = list_prefix(std::slice::from_ref(v));
                hi.truncate(hi.len());
                Span { lo: span.lo, hi }
            }
            Ordering::Lt => Span { lo: span.lo, hi: bound },
            _ => span,
        };
        Plan {
            rows: p.rows,
            src: Src::Range { base, id, span },
        }
    }

    /// Every entity with a component at the node.
    fn universe_any(&self) -> Result<Plan> {
        match self.reg.find(Kind::Presence, None, None) {
            Some(id) => self.key_plan(id, PRESENT.to_vec()),
            None => Ok(Plan {
                src: Src::Nothing,
                rows: 0,
            }),
        }
    }

    /// Every entity with a component in the scope at the node.
    fn universe(&self, scope: &Scope) -> Result<Plan> {
        match &scope.components {
            None => self.universe_any(),
            Some(_) => {
                let mut parts = Vec::new();
                let mut rows = 0u64;
                for (_, x) in self.reg.ix.iter() {
                    if x.kind == Kind::Presence
                        && let Some(c) = &x.comp
                        && rules::covers(&scope.components, c)
                    {
                        let p = self.presence_plan(c)?;
                        rows = rows.saturating_add(p.rows);
                        parts.push(p.src);
                    }
                }
                Ok(Plan {
                    src: Src::Any(parts),
                    rows,
                })
            }
        }
    }

    /// What a query at `q` gives for `cond`: its plan, with the scope's entity condition and its components.
    fn query_plan(&self, q: &Q, cond: &Cond, d: &dyn Declared) -> Result<Option<Src>> {
        let past = q.past.is_some();
        let Some(main) = self.plan(cond, d, past)? else { return Ok(None) };
        let mut parts = vec![main];
        let requires = match &q.scope.components {
            None => self.requires_any(cond),
            Some(_) => {
                let mut ns = Vec::new();
                rules::names(cond, &mut ns);
                ns.iter().any(|c| rules::requires(cond, c) && rules::covers(&q.scope.components, c))
            }
        };
        if !requires {
            parts.push(self.universe(q.scope)?);
        }
        if let Some(s) = &q.scope.entities {
            let Some(p) = self.plan(s, d, past)? else { return Ok(None) };
            parts.push(p);
        }
        parts.sort_by_key(|p| p.rows);
        Ok(Some(match parts.len() {
            1 => parts.pop().unwrap().src,
            _ => Src::All(parts.into_iter().map(|p| p.src).collect()),
        }))
    }

    fn requires_any(&self, cond: &Cond) -> bool {
        let mut ns = Vec::new();
        rules::names(cond, &mut ns);
        ns.iter().any(|c| rules::requires(cond, c))
    }

    fn at_of<'t>(&'t self, q: &Q) -> Result<At<'t, 'a, K>> {
        Ok(At {
            tx: self,
            segs: self.segments(q.n)?.collect::<Result<_>>()?,
            at: q.past.unwrap_or(self.last),
            past: q.past.is_some(),
        })
    }

    /// A page of the query, its indexes ready: walked off the index serving its order, streamed in entity order
    /// when it has none. As of a past position, a part no index declared then serves is checked on values.
    pub fn query_page(
        &self,
        q: &Q,
        cond: &Cond,
        order: &[Sort],
        after: Option<&(Vec<Value>, EntityId)>,
        limit: usize,
    ) -> Result<Page> {
        let page = |rows: Vec<(Vec<Value>, EntityId)>| {
            let next = (rows.len() > limit).then(|| rules::row_cursor(&rows[limit - 1].0, rows[limit - 1].1));
            Page {
                rows: rows.into_iter().take(limit).map(|r| r.1).collect(),
                next,
            }
        };
        let at = self.at_of(q)?;
        let d: &dyn Declared = match q.past {
            None => &Now(self),
            Some(p) => &Then(self, p),
        };
        let src = self.query_plan(q, cond, d)?;
        let served = rules::served(order, cond, d);
        match (src, served) {
            (Some(src), _) if order.is_empty() => {
                let mut rows = Vec::new();
                let mut from = after.map_or(EntityId(0), |a| EntityId(a.1.0 + 1));
                while rows.len() <= limit {
                    let Some(e) = src.seek(&at, from)? else { break };
                    rows.push((vec![], e));
                    from = EntityId(e.0 + 1);
                }
                Ok(page(rows))
            }
            (Some(src), Some(index)) => Ok(page(self.walk(&at, &index, &src, order, after, limit + 1)?)),
            _ => Ok(page(self.gathered(q, cond, order, after, limit + 1)?)),
        }
    }

    /// The query's rows as of a past position where the indexes declared then don't serve it: every entity with a
    /// component checked on its values, sorted.
    fn gathered(
        &self,
        q: &Q,
        cond: &Cond,
        order: &[Sort],
        after: Option<&(Vec<Value>, EntityId)>,
        want: usize,
    ) -> Result<Vec<(Vec<Value>, EntityId)>> {
        let v = View::asof(q.past.unwrap_or(self.last));
        let mut rows = Vec::new();
        let mut at = keys::ent(EntityId(0));
        let (_, end) = keys::table(keys::ENT);
        while let Some((k, _)) = self.first_in(&at, &end)? {
            let e = EntityId(u64_of(&k[1..9])?);
            at = keys::ent(EntityId(e.0 + 1));
            if self.member(cond, q.n, e, q.scope, v)? {
                let mut sides = |c: &str| Ok(self.scoped_read(q.scope, q.n, e, c, v)?.sides());
                let ks = rules::sort_keys(order, &mut sides, &|f, a| self.call(f, a))?;
                if after.is_none_or(|(ak, ae)| rules::row_cmp(order, (&ks, e), (ak, *ae)).is_gt()) {
                    rows.push((ks, e));
                }
            }
        }
        rows.sort_by(|a, b| rules::row_cmp(order, (&a.0, a.1), (&b.0, b.1)));
        rows.truncate(want);
        Ok(rows)
    }

    /// The first key from `bound` on (back from it, when `desc`) that index `id` has a row of on a stretch the
    /// query reads.
    fn next_key(&self, at: &At<'_, '_, K>, id: u64, bound: &Bound, desc: bool) -> Result<Option<Vec<u8>>> {
        let mut best: Option<Vec<u8>> = None;
        for s in &at.segs {
            for closed in [false, true] {
                if closed && !at.past {
                    continue;
                }
                let base = if closed {
                    keys::K::t(keys::HIST).u(id).u(s.path).k()
                } else {
                    keys::rows_on(id, s.path)
                };
                let with = |k: &[u8]| {
                    let mut b = base.clone();
                    b.extend_from_slice(k);
                    b
                };
                let (mut lo, mut hi) = (base.clone(), prefix_end(&base));
                match bound {
                    Bound::All => {}
                    Bound::From(k) if desc => hi = with(k),
                    Bound::From(k) => lo = with(k),
                    Bound::After(k) if desc => hi = with(k),
                    Bound::After(k) => lo = prefix_end(&with(k)),
                }
                if let Some(b) = &best {
                    if desc {
                        lo = prefix_end(&with(b));
                    } else {
                        hi = with(b);
                    }
                }
                let tail = if closed { 24 } else { 16 };
                let mut found = None;
                let cut = s.cut;
                let mut bad = None;
                self.visit(&lo, &hi, desc, |k, _| match row_tail(k, closed) {
                    Ok((_, d)) if d <= cut => {
                        found = Some(k[base.len()..k.len() - tail].to_vec());
                        false
                    }
                    Ok(_) => true,
                    Err(e) => {
                        bad = Some(e);
                        false
                    }
                })?;
                if let Some(e) = bad {
                    return Err(e);
                }
                if found.is_some() {
                    best = found;
                }
            }
        }
        Ok(best)
    }

    /// Up to `want` entities in `order` after the row `after`, walked off the index that serves it a key at a
    /// time: an entity at a key where its nearest row holds it and the key is the first of its own in the order.
    /// Where the order is on fewer keys than a composite index holds, the entities of one value of those keys are
    /// put in id order together.
    #[allow(clippy::too_many_arguments)]
    fn walk(
        &self,
        at: &At<'_, '_, K>,
        index: &Index,
        src: &Src,
        order: &[Sort],
        after: Option<&(Vec<Value>, EntityId)>,
        want: usize,
    ) -> Result<Vec<(Vec<Value>, EntityId)>> {
        let mut out: Vec<(Vec<Value>, EntityId)> = Vec::new();
        let past = |ks: &[Value], e: EntityId| after.is_some_and(|(ak, ae)| rules::row_cmp(order, (ks, e), (ak, *ae)).is_le());
        if let Index::Order(o) = index {
            let id = self
                .reg
                .orders()
                .find(|(_, x)| x.index.as_ref() == Some(index))
                .map(|(id, _)| id)
                .ok_or_else(|| super::codec::corrupt("a served order has no index"))?;
            let desc: Vec<bool> = o.iter().map(|s| s.desc).collect();
            let mut bound = match after {
                Some(a) => Bound::From(super::codec::sort_key(&a.0, &desc)),
                None => Bound::All,
            };
            while let Some(k) = self.next_key(at, id, &bound, false)? {
                let ks = super::codec::sort_keys_of(&k, &desc)?;
                let mut from = EntityId(0);
                while let Some(e) = at.key_from(id, &k, from)? {
                    from = EntityId(e.0 + 1);
                    if past(&ks, e) || src.seek(at, e)? != Some(e) {
                        continue;
                    }
                    out.push((ks.clone(), e));
                    if out.len() == want {
                        return Ok(out);
                    }
                }
                bound = Bound::After(k);
            }
            return Ok(out);
        }
        let composite = matches!(index, Index::Composite(_));
        let lead = if composite { order.len() } else { 1 };
        let whole = match index {
            Index::Composite(ks) => ks.len() == order.len(),
            _ => true,
        };
        let desc = order[0].desc;
        let Some(id) = self.ix_id(&order[0].field.component, index, at.past) else { return Ok(out) };
        let lead_of = |k: &[u8]| -> Result<Vec<Value>> {
            Ok(match value_of(k)? {
                Value::List(l) if composite => l[..lead].to_vec(),
                v => vec![v],
            })
        };
        let mut bound = match after {
            None => Bound::All,
            Some(a) => {
                let k = if composite { list_prefix(&a.0) } else { value_bytes(&a.0[0]) };
                if desc { Bound::From(prefix_end(&k)) } else { Bound::From(k) }
            }
        };
        let mut group: Vec<(Vec<Value>, EntityId)> = Vec::new();
        let mut group_lead: Option<Vec<Value>> = None;
        while let Some(k) = self.next_key(at, id, &bound, desc)? {
            bound = Bound::After(k.clone());
            let l = lead_of(&k)?;
            if group_lead.as_ref().is_some_and(|g| *g != l) {
                group.sort_by_key(|g| g.1);
                for g in group.drain(..) {
                    out.push(g);
                    if out.len() == want {
                        return Ok(out);
                    }
                }
            }
            group_lead = Some(l.clone());
            let mut from = EntityId(0);
            while let Some(e) = at.key_from(id, &k, from)? {
                from = EntityId(e.0 + 1);
                let mine = at.entity_keys(id, e)?;
                let first = if desc { mine.iter().next_back() } else { mine.iter().next() };
                if first.map(|f| lead_of(f)).transpose()?.as_ref() != Some(&l) || group.iter().any(|g| g.1 == e) {
                    continue;
                }
                if past(&l, e) || src.seek(at, e)? != Some(e) {
                    continue;
                }
                if whole {
                    out.push((l.clone(), e));
                    if out.len() == want {
                        return Ok(out);
                    }
                    continue;
                }
                group.push((l.clone(), e));
            }
        }
        group.sort_by_key(|g| g.1);
        for g in group {
            out.push(g);
            if out.len() == want {
                break;
            }
        }
        Ok(out)
    }
}

/// Where a walk over an index's keys starts.
enum Bound {
    All,
    From(Vec<u8>),
    After(Vec<u8>),
}
