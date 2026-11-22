//! Queries, read from indexes: candidates from the rows that cover the condition at the node (filtered by
//! ancestry), each checked on its values there. An unordered query streams its candidates in entity order and stops
//! once its page is full; an order is walked off the index that serves it. As of a past position, the rows are
//! those of the indexes declared then, with the positions they held between.

use std::collections::{BTreeSet, HashSet, VecDeque};

use super::cells::View;
use super::codec::{list_prefix, prefix_end, sort_key, u64_of, value_bytes, value_of};
use super::disk::Keys;
use super::keys;
use super::rows::PRESENT;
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

/// Entities in id order after a point, each once.
enum Src {
    /// The rows of one key of an index, in entity order; as of a past position, its current rows from then or its
    /// closed rows that held then.
    Key {
        start: Vec<u8>,
        end: Vec<u8>,
        buf: VecDeque<(EntityId, NodeId)>,
        batch: usize,
        done: bool,
        past: Option<(u64, bool)>,
    },
    Set(std::collections::btree_set::IntoIter<EntityId>),
    Union(Vec<(Src, Option<EntityId>)>),
    /// Every entity some change has been made to.
    All {
        at: Vec<u8>,
        done: bool,
    },
}

fn row_tail(k: &[u8]) -> Result<(EntityId, NodeId)> {
    let n = k.len();
    Ok((EntityId(u64_of(&k[n - 16..n - 8])?), NodeId(u64_of(&k[n - 8..])?)))
}

/// The rows of a key read into a buffer at once: first as many as a page of a few rows takes, then twice the last
/// read each time, up to the most.
const FIRST_ROWS: usize = 32;
const MOST_ROWS: usize = 256;

/// Reads the next rows of a key into `buf` when it is empty: current rows (their value the position they hold
/// from), or closed ones (their key ending in the position they held from, their value the one they held until).
fn fill<K: Keys>(
    tx: &Tx<'_, K>,
    start: &mut Vec<u8>,
    end: &[u8],
    buf: &mut VecDeque<(EntityId, NodeId)>,
    batch: &mut usize,
    done: &mut bool,
    past: Option<(u64, bool)>,
) -> Result<()> {
    while buf.is_empty() && !*done {
        let want = *batch;
        *batch = (want * 2).min(MOST_ROWS);
        let mut read = 0;
        let mut last = None;
        let mut bad = None;
        tx.visit(start, end, false, |k, v| {
            read += 1;
            let n = k.len();
            let row = match past {
                None => row_tail(k).map(Some),
                Some((at, false)) => u64_of(v).and_then(|from| (from <= at).then(|| row_tail(k)).transpose()),
                Some((at, true)) => u64_of(&k[n - 8..]).and_then(|from| {
                    let to = u64_of(v)?;
                    (from <= at && at < to).then(|| row_tail(&k[..n - 8])).transpose()
                }),
            };
            match row {
                Ok(Some(r)) => buf.push_back(r),
                Ok(None) => {}
                Err(e) => {
                    bad = Some(e);
                    return false;
                }
            }
            if read == want {
                last = Some(k.to_vec());
            }
            read < want
        })?;
        if let Some(e) = bad {
            return Err(e);
        }
        *done = read < want;
        if let Some(mut k) = last {
            k.push(0);
            *start = k;
        }
    }
    Ok(())
}

impl Src {
    fn next<K: Keys>(&mut self, tx: &Tx<'_, K>, n: NodeId) -> Result<Option<EntityId>> {
        match self {
            Src::Key {
                start,
                end,
                buf,
                batch,
                done,
                past,
            } => loop {
                fill(tx, start, end, buf, batch, done, *past)?;
                let Some((e, x)) = buf.pop_front() else { return Ok(None) };
                let mut hit = tx.is_ancestor(x, n)?;
                loop {
                    fill(tx, start, end, buf, batch, done, *past)?;
                    match buf.front() {
                        Some((f, y)) if *f == e => {
                            let y = *y;
                            buf.pop_front();
                            if !hit {
                                hit = tx.is_ancestor(y, n)?;
                            }
                        }
                        _ => break,
                    }
                }
                if hit {
                    return Ok(Some(e));
                }
            },
            Src::Set(it) => Ok(it.next()),
            Src::Union(parts) => {
                for (s, head) in parts.iter_mut() {
                    if head.is_none() {
                        *head = s.next(tx, n)?;
                    }
                }
                let Some(min) = parts.iter().filter_map(|p| p.1).min() else {
                    return Ok(None);
                };
                for (_, head) in parts.iter_mut() {
                    if *head == Some(min) {
                        *head = None;
                    }
                }
                Ok(Some(min))
            }
            Src::All { at, done } => {
                if *done {
                    return Ok(None);
                }
                let (_, end) = keys::table(keys::ENT);
                match tx.first_in(at, &end)? {
                    Some((k, _)) => {
                        let e = u64_of(&k[1..9])?;
                        *at = keys::ent(EntityId(e + 1));
                        Ok(Some(EntityId(e)))
                    }
                    None => {
                        *done = true;
                        Ok(None)
                    }
                }
            }
        }
    }
}

/// What a query reads: at a node, as of a position when it is past, through a scope.
pub struct Q<'s> {
    pub n: NodeId,
    pub past: Option<u64>,
    pub scope: &'s Scope,
}

impl Q<'_> {
    fn view<K: Keys>(&self, tx: &Tx<'_, K>) -> View {
        View::asof(self.past.unwrap_or(tx.meta.last))
    }
}

impl<K: Keys> Tx<'_, K> {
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

    /// The entities with rows of index `id` in `[start, end)` at or above the query's node, as of its position.
    fn rows_in(&self, q: &Q, id: u64, start: &[u8], end: &[u8], from: Option<EntityId>) -> Result<BTreeSet<EntityId>> {
        let mut out = BTreeSet::new();
        let mut seen: HashSet<(EntityId, NodeId)> = HashSet::new();
        let mut add = |tx: &Tx<'_, K>, e: EntityId, x: NodeId, out: &mut BTreeSet<EntityId>| -> Result<()> {
            if from.is_some_and(|f| e <= f) || out.contains(&e) || !seen.insert((e, x)) {
                return Ok(());
            }
            if tx.is_ancestor(x, q.n)? {
                out.insert(e);
            }
            Ok(())
        };
        let (rs, re) = (
            keys::K::t(keys::ROW).u(id).b(start).k(),
            keys::K::t(keys::ROW).u(id).b(end).k(),
        );
        let mut at = rs;
        loop {
            let batch = self.scan(&at, &re, 256, false)?;
            for (k, v) in &batch {
                if q.past.is_some_and(|p| u64_of(v).is_ok_and(|f| f > p)) {
                    continue;
                }
                let (e, x) = row_tail(k)?;
                add(self, e, x, &mut out)?;
            }
            if batch.len() < 256 {
                break;
            }
            at = batch.last().unwrap().0.clone();
            at.push(0);
        }
        if let Some(p) = q.past {
            let (hs, he) = (
                keys::K::t(keys::HIST).u(id).b(start).k(),
                keys::K::t(keys::HIST).u(id).b(end).k(),
            );
            let mut at = hs;
            loop {
                let batch = self.scan(&at, &he, 256, false)?;
                for (k, v) in &batch {
                    let n = k.len();
                    let from_pos = u64_of(&k[n - 8..])?;
                    let to = u64_of(v)?;
                    if from_pos <= p && p < to {
                        let e = EntityId(u64_of(&k[n - 24..n - 16])?);
                        let x = NodeId(u64_of(&k[n - 16..n - 8])?);
                        add(self, e, x, &mut out)?;
                    }
                }
                if batch.len() < 256 {
                    break;
                }
                at = batch.last().unwrap().0.clone();
                at.push(0);
            }
        }
        Ok(out)
    }

    fn key_src(&self, q: &Q, id: u64, key: &[u8], from: Option<EntityId>) -> Result<Src> {
        let rows = |tag: u8, past: Option<(u64, bool)>| {
            let prefix = keys::K::t(tag).u(id).b(key).k();
            let start = match from {
                Some(f) => keys::K::t(tag).u(id).b(key).u(f.0 + 1).k(),
                None => prefix.clone(),
            };
            Src::Key {
                start,
                end: prefix_end(&prefix),
                buf: VecDeque::new(),
                batch: FIRST_ROWS,
                done: false,
                past,
            }
        };
        Ok(match q.past {
            None => rows(keys::ROW, None),
            Some(p) => Src::Union(vec![
                (rows(keys::ROW, Some((p, false))), None),
                (rows(keys::HIST, Some((p, true))), None),
            ]),
        })
    }

    /// Entities that may match `cond` at the query's node, from the indexes alone, in entity order after `from`;
    /// `None` where they can't say.
    fn cands(&self, q: &Q, cond: &Cond, d: &dyn Declared, from: Option<EntityId>) -> Result<Option<Src>> {
        let past = q.past.is_some();
        let rows_for = |tx: &Tx<'_, K>, f: &Field| -> Option<(u64, bool)> {
            d.indexes(&f.component).into_iter().find_map(|i| match &i {
                Index::Ordered(k) if *k == f.key => tx.ix_id(&f.component, &i, past).map(|id| (id, false)),
                Index::Composite(ks) if ks.first() == Some(&f.key) => {
                    tx.ix_id(&f.component, &i, past).map(|id| (id, true))
                }
                _ => None,
            })
        };
        let by_index = |tx: &Tx<'_, K>, c: &str, i: &Index| -> Option<u64> {
            d.indexes(c).contains(i).then(|| tx.ix_id(c, i, past)).flatten()
        };
        let eq = |tx: &Tx<'_, K>, id: u64, composite: bool, v: &Value| -> Result<Src> {
            if composite {
                let p = list_prefix(std::slice::from_ref(v));
                Ok(Src::Set(tx.rows_in(q, id, &p, &prefix_end(&p), from)?.into_iter()))
            } else {
                tx.key_src(q, id, &value_bytes(v), from)
            }
        };
        Ok(Some(match cond {
            Cond::Has(c) => {
                let Some(pid) = self.reg.find(Kind::Presence, Some(c), None) else {
                    return Ok(Some(Src::Set(BTreeSet::new().into_iter())));
                };
                self.key_src(q, pid, PRESENT, from)?
            }
            Cond::Is(e) => Src::Set(
                if from.is_none_or(|f| *e > f) {
                    BTreeSet::from([*e])
                } else {
                    BTreeSet::new()
                }
                .into_iter(),
            ),
            Cond::Eq(f, v) => {
                let Some((id, comp)) = rows_for(self, f) else {
                    return Ok(None);
                };
                eq(self, id, comp, v)?
            }
            Cond::In(f, vs) => {
                let Some((id, comp)) = rows_for(self, f) else {
                    return Ok(None);
                };
                let mut parts = Vec::new();
                for v in vs {
                    parts.push((eq(self, id, comp, v)?, None));
                }
                Src::Union(parts)
            }
            Cond::Cmp(f, op, v) => {
                let Some((id, comp)) = rows_for(self, f) else {
                    return Ok(None);
                };
                let kind = value_bytes(v)[0];
                let (lo, hi) = if comp {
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
                Src::Set(self.rows_in(q, id, &lo, &hi, from)?.into_iter())
            }
            Cond::To(f, id) => {
                let Some(ix) = by_index(self, &f.component, &Index::Relation(f.key.clone())) else {
                    return Ok(None);
                };
                self.key_src(q, ix, &value_bytes(&id.value()), from)?
            }
            Cond::Words(f, text) => {
                let Some(ix) = by_index(self, &f.component, &Index::Text(f.key.clone())) else {
                    return Ok(None);
                };
                match rules::words(text).into_iter().next() {
                    Some(w) => self.key_src(q, ix, &value_bytes(&Value::Str(w.into())), from)?,
                    None => return self.cands(q, &Cond::Has(f.component.clone()), d, from),
                }
            }
            Cond::All(cs) => {
                for c in cs {
                    if let Some(s) = self.cands(q, c, d, from)? {
                        return Ok(Some(s));
                    }
                }
                return Ok(None);
            }
            Cond::Any(cs) => {
                let mut parts = Vec::new();
                for c in cs {
                    match self.cands(q, c, d, from)? {
                        Some(s) => parts.push((s, None)),
                        None => return Ok(None),
                    }
                }
                Src::Union(parts)
            }
            Cond::Op { component, func, arg } => {
                let i = Index::Ordered(Key::Op {
                    func: func.clone(),
                    arg: arg.clone(),
                });
                let Some(ix) = by_index(self, component, &i) else {
                    return Ok(None);
                };
                self.key_src(q, ix, &value_bytes(&Value::Bool(true)), from)?
            }
            Cond::Not(_) => return Ok(None),
        }))
    }

    fn all_src(from: Option<EntityId>) -> Src {
        Src::All {
            at: keys::ent(EntityId(from.map_or(0, |f| f.0 + 1))),
            done: false,
        }
    }

    /// A page of the query, its indexes ready: walked off the index serving its order, streamed in entity order
    /// when it has none, or, as of a past position, gathered and sorted.
    pub fn query_page(
        &self,
        q: &Q,
        cond: &Cond,
        order: &[Sort],
        after: Option<&(Vec<Value>, EntityId)>,
        limit: usize,
    ) -> Result<Page> {
        let v = q.view(self);
        let page = |rows: Vec<(Vec<Value>, EntityId)>| {
            let next = (rows.len() > limit).then(|| rules::row_cursor(&rows[limit - 1].0, rows[limit - 1].1));
            Page {
                rows: rows.into_iter().take(limit).map(|r| r.1).collect(),
                next,
            }
        };
        let served = if q.past.is_none() {
            rules::served(order, cond, &Now(self))
        } else {
            None
        };
        if let Some(index) = served {
            return Ok(page(self.walk(q, &index, cond, order, after, limit + 1)?));
        }
        let keys_of = |tx: &Tx<'_, K>, e: EntityId| -> Result<Vec<Value>> {
            let mut sides = |c: &str| Ok(tx.scoped_read(q.scope, q.n, e, c, v)?.sides());
            rules::sort_keys(order, &mut sides, &|f, a| tx.call(f, a))
        };
        let d: &dyn Declared = match q.past {
            None => &Now(self),
            Some(_) => &Then(self, v.at),
        };
        if order.is_empty() {
            let from = after.map(|a| a.1);
            let mut src = match self.cands(q, cond, d, from)? {
                Some(s) => s,
                None => Self::all_src(from),
            };
            let mut rows = Vec::new();
            while rows.len() <= limit {
                let Some(e) = src.next(self, q.n)? else { break };
                if self.member(cond, q.n, e, q.scope, v)? {
                    rows.push((vec![], e));
                }
            }
            return Ok(page(rows));
        }
        let mut src = match self.cands(q, cond, d, None)? {
            Some(s) => s,
            None => Self::all_src(None),
        };
        let mut rows: Vec<(Vec<Value>, EntityId)> = Vec::new();
        while let Some(e) = src.next(self, q.n)? {
            if self.member(cond, q.n, e, q.scope, v)? {
                let k = keys_of(self, e)?;
                if after.is_none_or(|(ak, ae)| rules::row_cmp(order, (&k, e), (ak, *ae)).is_gt()) {
                    rows.push((k, e));
                }
            }
        }
        rows.sort_by(|a, b| rules::row_cmp(order, (&a.0, a.1), (&b.0, b.1)));
        Ok(page(rows))
    }

    /// Up to `want` entities in `order` after the row `after`, read off the index that serves the order: each
    /// entity at the row whose key is its own at the node (filtered by ancestry, then checked).
    fn walk(
        &self,
        q: &Q,
        index: &Index,
        cond: &Cond,
        order: &[Sort],
        after: Option<&(Vec<Value>, EntityId)>,
        want: usize,
    ) -> Result<Vec<(Vec<Value>, EntityId)>> {
        let v = q.view(self);
        let keys_of = |tx: &Tx<'_, K>, e: EntityId| -> Result<Vec<Value>> {
            let mut sides = |c: &str| Ok(tx.scoped_read(q.scope, q.n, e, c, v)?.sides());
            rules::sort_keys(order, &mut sides, &|f, a| tx.call(f, a))
        };
        let past =
            |k: &[Value], e: EntityId| after.is_some_and(|(ak, ae)| rules::row_cmp(order, (k, e), (ak, *ae)).is_le());
        let mut out: Vec<(Vec<Value>, EntityId)> = Vec::new();
        let mut seen = HashSet::new();
        if let Index::Order(o) = index {
            let id = self
                .reg
                .orders()
                .find(|(_, x)| x.index.as_ref() == Some(index))
                .map(|(id, _)| id)
                .expect("a served order has its index");
            let desc: Vec<bool> = o.iter().map(|s| s.desc).collect();
            let base = keys::rows(id);
            let mut at = match after {
                Some(a) => keys::K::t(keys::ROW).u(id).b(&sort_key(&a.0, &desc)).k(),
                None => base.clone(),
            };
            let end = prefix_end(&base);
            'scan: loop {
                let batch = self.scan(&at, &end, 64, false)?;
                for (k, _) in &batch {
                    if out.len() == want {
                        break 'scan;
                    }
                    let (e, x) = row_tail(k)?;
                    if seen.contains(&e) || !self.is_ancestor(x, q.n)? {
                        continue;
                    }
                    let sk = &k[base.len()..k.len() - 16];
                    let mine = keys_of(self, e)?;
                    if sort_key(&mine, &desc) != sk || past(&mine, e) {
                        continue;
                    }
                    seen.insert(e);
                    if self.member(cond, q.n, e, q.scope, v)? {
                        out.push((mine, e));
                    }
                }
                if batch.len() < 64 {
                    break;
                }
                at = batch.last().unwrap().0.clone();
                at.push(0);
            }
            return Ok(out);
        }
        let c = &order[0].field.component;
        let Some(id) = self.ix_id(c, index, false) else {
            return Ok(vec![]);
        };
        let composite = matches!(index, Index::Composite(_));
        let desc = order[0].desc;
        let base = keys::rows(id);
        let bound = after.map(|a| {
            let mut k = base.clone();
            if composite {
                k.extend(list_prefix(&a.0));
            } else {
                k.extend(value_bytes(&a.0[0]));
            }
            k
        });
        let (mut lo, mut hi) = match (&bound, desc) {
            (Some(b), false) => (b.clone(), prefix_end(&base)),
            (Some(b), true) => (base.clone(), prefix_end(b)),
            (None, _) => (base.clone(), prefix_end(&base)),
        };
        let lead = |k: &Value| -> Vec<Value> {
            match k {
                Value::List(l) if composite => l[..order.len()].to_vec(),
                k => vec![k.clone()],
            }
        };
        let whole = match index {
            Index::Composite(ks) => ks.len() == order.len(),
            _ => true,
        };
        if whole {
            let mut take = |tx: &Self, k: &[u8], out: &mut Vec<(Vec<Value>, EntityId)>| -> Result<bool> {
                let lk = lead(&value_of(&k[base.len()..k.len() - 16])?);
                let (e, x) = row_tail(k)?;
                if seen.contains(&e) || !tx.is_ancestor(x, q.n)? {
                    return Ok(false);
                }
                let mine = keys_of(tx, e)?;
                if mine != lk || past(&mine, e) {
                    return Ok(false);
                }
                seen.insert(e);
                if tx.member(cond, q.n, e, q.scope, v)? {
                    out.push((mine, e));
                }
                Ok(out.len() == want)
            };
            let mut rows_of = |tx: &Self, from: Vec<u8>, to: &[u8], out: &mut Vec<_>| -> Result<bool> {
                let mut at = from;
                loop {
                    let batch = tx.scan(&at, to, 64, false)?;
                    for (k, _) in &batch {
                        if take(tx, k, out)? {
                            return Ok(true);
                        }
                    }
                    if batch.len() < 64 {
                        return Ok(false);
                    }
                    at = batch.last().unwrap().0.clone();
                    at.push(0);
                }
            };
            if !desc {
                rows_of(self, lo, &hi, &mut out)?;
                return Ok(out);
            }
            while let Some((k, _)) = self.last_in(&lo, &hi)? {
                let key = &k[..k.len() - 16];
                if rows_of(self, key.to_vec(), &prefix_end(key), &mut out)? {
                    break;
                }
                hi = key.to_vec();
            }
            return Ok(out);
        }
        let mut group: Vec<(Vec<Value>, EntityId)> = Vec::new();
        let mut group_key: Option<Vec<Value>> = None;
        let flush = |group: &mut Vec<(Vec<Value>, EntityId)>, out: &mut Vec<(Vec<Value>, EntityId)>| {
            group.sort_by_key(|g| g.1);
            out.append(group);
        };
        'rows: loop {
            let batch = self.scan(&lo, &hi, 64, desc)?;
            for (k, _) in &batch {
                let key = value_of(&k[base.len()..k.len() - 16])?;
                let (e, x) = row_tail(k)?;
                let lk = lead(&key);
                if group_key.as_ref().is_some_and(|g| *g != lk) {
                    flush(&mut group, &mut out);
                    if out.len() >= want {
                        break 'rows;
                    }
                }
                group_key = Some(lk.clone());
                if seen.contains(&e) || !self.is_ancestor(x, q.n)? {
                    continue;
                }
                let mine = keys_of(self, e)?;
                if mine != lk || past(&mine, e) {
                    continue;
                }
                seen.insert(e);
                if self.member(cond, q.n, e, q.scope, v)? {
                    group.push((mine, e));
                }
            }
            if batch.len() < 64 {
                break;
            }
            let last = batch.last().unwrap().0.clone();
            if desc {
                hi = last;
            } else {
                lo = last;
                lo.push(0);
            }
        }
        flush(&mut group, &mut out);
        out.truncate(want);
        Ok(out)
    }
}
