//! Reads through layers of entries, newest first: buffers and runs in any order, so a writer's unpublished
//! entries read above what is published.

use std::sync::{Arc, RwLock};

use super::mem::{self, Mem, Ref};
use super::run::{Merge, MergeRev, Run, RunIter, RunRevIter, Source, VecSource};
use super::val::{self, Val};
use super::{KsError, KsResult, Keyspace};

#[derive(Clone, Copy)]
pub enum Layer<'a> {
    /// A buffer only its owner writes.
    Own(&'a Mem),
    /// A published buffer, read as of a snapshot's sequence or as it is now.
    Shared(&'a RwLock<Mem>, Option<u64>),
    Run(&'a Arc<Run>),
}

impl Layer<'_> {
    fn with<T>(&self, f: impl FnOnce(&Mem, Option<u64>) -> T) -> Option<T> {
        match self {
            Layer::Own(m) => Some(f(m, None)),
            Layer::Shared(m, seq) => Some(f(&m.read().unwrap(), *seq)),
            Layer::Run(_) => None,
        }
    }
}

fn mem_get(m: &Mem, seq: Option<u64>, key: &[u8]) -> Option<Val> {
    match seq {
        Some(s) => m.get_at(key, s),
        None => m.get(key),
    }
}

/// Every value `key` holds in `layers` down to the first that isn't an operand, newest first.
pub fn values(ks: &Keyspace, layers: &[Layer], key: &[u8]) -> KsResult<Vec<Val>> {
    values_in(ks, layers.iter().copied(), key)
}

fn values_in<'a>(ks: &Keyspace, layers: impl Iterator<Item = Layer<'a>>, key: &[u8]) -> KsResult<Vec<Val>> {
    let mut out = Vec::new();
    let prefix = ks.prefix_of(key);
    for l in layers {
        let v = match l {
            Layer::Run(r) => r.get(key, prefix, ks.cache(), &ks.counts, true)?,
            l => l.with(|m, seq| mem_get(m, seq, key)).flatten(),
        };
        if let Some(v) = v {
            let done = !v.is_partial();
            out.push(v);
            if done {
                break;
            }
        }
    }
    ks.count_lookups(1);
    Ok(out)
}

pub fn get_val(ks: &Keyspace, layers: &[Layer], key: &[u8]) -> KsResult<Option<Val>> {
    Ok(val::fold(key, values(ks, layers, key)?).and_then(|v| v.settled(key)))
}

pub fn estimate(ks: &Keyspace, layers: &[Layer], start: &[u8], end: &[u8]) -> KsResult<f64> {
    let mut n = 0.0;
    for l in layers {
        n += match l {
            Layer::Run(r) => r.estimate(start, end, ks.cache(), &ks.counts)?,
            l => l.with(|m, seq| m.count(start, end, seq)).unwrap_or(0) as f64,
        };
    }
    Ok(n)
}

/// Whether run `r` may hold an entry of `[start, end)`: by its keys' range, and by its prefix filter when the range
/// lies inside one prefix.
fn run_may_hold(ks: &Keyspace, r: &Run, start: &[u8], end: &[u8]) -> KsResult<bool> {
    if !r.may_hold(start, end) {
        return Ok(false);
    }
    match ks.prefix_within(start, end) {
        Some(p) => r.may_hold_prefix(p, ks.cache(), &ks.counts),
        None => Ok(true),
    }
}

type Page = (Vec<(Vec<u8>, Val)>, bool);

/// A page of each buffer as long as `limit` live entries plus all the entries the newer buffers hold in the
/// range, which is as many as they can hide; and whether the page stopped short of the range's end.
fn buffer_pages(
    layers: &[Layer],
    start: &[u8],
    end: &[u8],
    limit: usize,
    rev: bool,
) -> Vec<Option<Page>> {
    let mut extra = 0usize;
    layers
        .iter()
        .map(|l| {
            l.with(|m, seq| {
                let want = limit.saturating_add(extra);
                let p = match (rev, seq) {
                    (false, Some(s)) => m.page_at(start, end, want, s),
                    (false, None) => m.page(start, end, want),
                    (true, seq) => m.page_rev(start, end, want, seq),
                };
                let cut = p.iter().filter(|(_, v)| *v != Val::Del).count() == want;
                extra = extra.saturating_add(m.count_all(start, end, seq));
                (p, cut)
            })
        })
        .collect()
}

fn pages_bound(pages: &[Option<Page>], rev: bool) -> Option<Vec<u8>> {
    let lasts = pages
        .iter()
        .flatten()
        .filter(|(_, cut)| *cut)
        .filter_map(|(p, _)| p.last().map(|(k, _)| k.clone()));
    if rev { lasts.max() } else { lasts.min() }
}

/// Up to `limit` live entries of `[start, end)` in key order (from the end when `rev`), settled.
///
/// A buffer's page that stops short of the range's end bounds what is read past it: nothing beyond its last
/// key is returned until the next pass pages each buffer again from there, so an entry a buffer holds past
/// its page can't be missed.
pub fn scan(
    ks: &Keyspace,
    layers: &[Layer],
    start: &[u8],
    end: &[u8],
    limit: usize,
    rev: bool,
) -> KsResult<Vec<(Vec<u8>, Val)>> {
    let mut out = Vec::new();
    let (mut from, mut to) = (start.to_vec(), end.to_vec());
    while out.len() < limit {
        let pages = buffer_pages(layers, &from, &to, limit - out.len(), rev);
        let bound = pages_bound(&pages, rev);
        let mut sources: Vec<Box<dyn Source>> = Vec::new();
        for (l, p) in layers.iter().zip(pages) {
            match (l, p) {
                (_, Some((p, _))) => sources.push(Box::new(VecSource::new(p))),
                (Layer::Run(r), None) if run_may_hold(ks, r, &from, &to)? => {
                    if rev {
                        sources.push(Box::new(RunRevIter::new(
                            (*r).clone(),
                            &to,
                            &from,
                            Some(ks.cache()),
                            Some(&ks.counts),
                        )?));
                    } else {
                        sources.push(Box::new(RunIter::new(
                            (*r).clone(),
                            &from,
                            Some(ks.cache()),
                            Some(&ks.counts),
                        )?));
                    }
                }
                _ => {}
            }
        }
        let mut ended = false;
        if rev {
            let mut merge = MergeRev::new(sources);
            while out.len() < limit {
                if let (Some(b), Some(k)) = (bound.as_ref(), merge.next_key())
                    && k < b.as_slice()
                {
                    break;
                }
                let Some((k, val)) = merge.next_entry()? else {
                    ended = bound.is_none();
                    break;
                };
                if k.as_slice() < start {
                    ended = true;
                    break;
                }
                if let Some(v) = val.settled(&k) {
                    out.push((k, v));
                }
            }
        } else {
            let mut merge = Merge::new(sources);
            while out.len() < limit {
                if let (Some(b), Some(k)) = (bound.as_ref(), merge.next_key())
                    && k > b.as_slice()
                {
                    break;
                }
                let Some((k, val)) = merge.next_entry()? else {
                    ended = bound.is_none();
                    break;
                };
                if k.as_slice() >= end {
                    ended = true;
                    break;
                }
                if let Some(v) = val.settled(&k) {
                    out.push((k, v));
                }
            }
        }
        match bound {
            Some(b) if !ended => {
                if rev {
                    to = b;
                } else {
                    from = b;
                    from.push(0);
                }
            }
            _ => break,
        }
    }
    Ok(out)
}

/// The entries of `[start, end)` through every layer in key order, for reads that pass over what ranks too
/// low: `bound` says how high a rank the entries up to some key can have.
pub struct Ranked<'a> {
    merge: Merge<'a>,
    end: Vec<u8>,
}

impl<'a> Ranked<'a> {
    pub fn new(ks: &'a Keyspace, layers: &[Layer], start: &[u8], end: &[u8]) -> KsResult<Ranked<'a>> {
        let mut sources: Vec<Box<dyn Source + 'a>> = Vec::new();
        for l in layers {
            match l {
                Layer::Run(r) if run_may_hold(ks, r, start, end)? => sources.push(Box::new(RunIter::new(
                    (*r).clone(),
                    start,
                    Some(ks.cache()),
                    Some(&ks.counts),
                )?)),
                Layer::Run(_) => {}
                l => {
                    let page = l
                        .with(|m, seq| match seq {
                            Some(s) => m.page_at(start, end, usize::MAX, s),
                            None => m.page(start, end, usize::MAX),
                        })
                        .unwrap_or_default();
                    sources.push(Box::new(VecSource::new(page)));
                }
            }
        }
        Ok(Ranked {
            merge: Merge::new(sources),
            end: end.to_vec(),
        })
    }

    /// The next key some layer holds, live or not.
    pub fn peek(&mut self) -> Option<&[u8]> {
        let end = &self.end;
        self.merge.next_key().filter(|k| *k < end.as_slice())
    }

    /// The next live entry, settled.
    pub fn next_entry(&mut self) -> KsResult<Option<(Vec<u8>, Val)>> {
        loop {
            if self.peek().is_none() {
                return Ok(None);
            }
            let Some((k, v)) = self.merge.next_entry()? else {
                return Ok(None);
            };
            if let Some(v) = v.settled(&k) {
                return Ok(Some((k, v)));
            }
        }
    }

    pub fn seek(&mut self, key: &[u8]) -> KsResult<()> {
        self.merge.seek(key)
    }

    /// The largest rank an entry from here up to and including the returned key can have; `None` when a
    /// layer can't tell.
    pub fn bound(&mut self) -> Option<(Option<u32>, Vec<u8>)> {
        self.merge.bound()
    }

    /// The furthest key up to which no entry from here ranks above `max`; `None` when that can't be told.
    pub fn reach(&mut self, max: u32) -> KsResult<Option<Vec<u8>>> {
        self.merge.reach(max)
    }
}

/// Calls `f` with the bytes `key` holds, in place where a buffer or a block holds them as they read; `None` when
/// it holds nothing. `f` must not read the keyspace: it runs holding the published buffers' locks.
pub fn get_in<'a, T>(
    ks: &Keyspace,
    layers: impl Iterator<Item = Layer<'a>> + Clone,
    key: &[u8],
    f: impl FnOnce(Option<&[u8]>) -> T,
) -> KsResult<T> {
    /// What a layer holds for the key, but bytes, which are handed to `f` where they are.
    enum Hit {
        Missing,
        Del,
        Operand,
    }
    let of = |r: Option<Ref>| match r {
        None => Hit::Missing,
        Some(Ref::Del) => Hit::Del,
        Some(_) => Hit::Operand,
    };
    let prefix = ks.prefix_of(key);
    for l in layers.clone() {
        let hit = match l {
            Layer::Own(m) => match m.get_ref(key, None) {
                Some(Ref::Bytes(b)) => {
                    ks.count_lookups(1);
                    return Ok(f(Some(b)));
                }
                r => of(r),
            },
            Layer::Shared(m, seq) => {
                let g = m.read().unwrap();
                match g.get_ref(key, seq) {
                    Some(Ref::Bytes(b)) => {
                        ks.count_lookups(1);
                        return Ok(f(Some(b)));
                    }
                    r => of(r),
                }
            }
            Layer::Run(r) => match r.locate(key, prefix, ks.cache(), &ks.counts)? {
                None => Hit::Missing,
                Some((block, at)) => {
                    if let Some(b) = block.put_bytes(at) {
                        ks.count_lookups(1);
                        return Ok(f(Some(b)));
                    }
                    match block.value(at).map_err(|e| KsError::Corrupt {
                        file: r.path.display().to_string(),
                        why: e,
                    })? {
                        Val::Del => Hit::Del,
                        Val::Ranked(_, b) => {
                            ks.count_lookups(1);
                            return Ok(f(Some(&b)));
                        }
                        _ => Hit::Operand,
                    }
                }
            },
        };
        match hit {
            Hit::Missing => continue,
            Hit::Del => {
                ks.count_lookups(1);
                return Ok(f(None));
            }
            Hit::Operand => break,
        }
    }
    let v = val::fold(key, values_in(ks, layers, key)?)
        .and_then(|v| v.settled(key))
        .and_then(|v| v.resolved(key));
    Ok(f(v.as_deref()))
}

enum Src<'a> {
    Mem(mem::Cursor<'a>),
    Run(Box<dyn Source + 'a>),
}

impl<'a> Src<'a> {
    fn key(&self) -> Option<&[u8]> {
        match self {
            Src::Mem(c) => c.key(),
            Src::Run(r) => r.key(),
        }
    }

    fn advance(&mut self) -> KsResult<()> {
        match self {
            Src::Mem(c) => {
                c.advance();
                Ok(())
            }
            Src::Run(r) => r.advance(),
        }
    }
}

/// Calls `f` with each live entry of `[start, end)` in key order (from the end when `rev`), its bytes in place
/// where a buffer or a block holds them as they read, until `f` returns false. `f` must not read the keyspace: it
/// runs holding the published buffers' locks.
pub fn visit<'a>(
    ks: &Keyspace,
    layers: impl Iterator<Item = Layer<'a>> + Clone,
    start: &[u8],
    end: &[u8],
    rev: bool,
    mut f: impl FnMut(&[u8], &[u8]) -> bool,
) -> KsResult<()> {
    let guards: Vec<Option<std::sync::RwLockReadGuard<Mem>>> = layers
        .clone()
        .map(|l| match l {
            Layer::Shared(m, _) => Some(m.read().unwrap()),
            _ => None,
        })
        .collect();
    let mut srcs: Vec<Src> = Vec::with_capacity(guards.len());
    for (l, g) in layers.zip(&guards) {
        match l {
            Layer::Own(m) => srcs.push(Src::Mem(m.cursor(start, end, rev, None))),
            Layer::Shared(_, seq) => srcs.push(Src::Mem(g.as_ref().unwrap().cursor(start, end, rev, seq))),
            Layer::Run(r) if run_may_hold(ks, r, start, end)? => srcs.push(Src::Run(if rev {
                Box::new(RunRevIter::new((*r).clone(), end, start, Some(ks.cache()), Some(&ks.counts))?)
            } else {
                Box::new(RunIter::new((*r).clone(), start, Some(ks.cache()), Some(&ks.counts))?)
            })),
            Layer::Run(_) => {}
        }
    }
    let mut at: Vec<usize> = Vec::with_capacity(srcs.len());
    loop {
        at.clear();
        let mut best: Option<&[u8]> = None;
        for (i, s) in srcs.iter().enumerate() {
            let Some(k) = s.key() else { continue };
            let k: &[u8] = k;
            let better = match best {
                None => true,
                Some(b) => {
                    if rev {
                        k > b
                    } else {
                        k < b
                    }
                }
            };
            if better {
                best = Some(k);
                at.clear();
                at.push(i);
            } else if best == Some(k) {
                at.push(i);
            }
        }
        let Some(key) = best else { return Ok(()) };
        if (!rev && key >= end) || (rev && key < start) {
            return Ok(());
        }
        let newest = at[0];
        let go = {
            let bytes = match &srcs[newest] {
                Src::Mem(c) => match c.entry().unwrap().1 {
                    Ref::Bytes(b) => Some(Ok(b)),
                    Ref::Del => None,
                    Ref::Operand => Some(Err(())),
                },
                Src::Run(r) => match r.put_bytes() {
                    Some(b) => Some(Ok(b)),
                    None => match r.val()? {
                        Val::Del => None,
                        _ => Some(Err(())),
                    },
                },
            };
            match bytes {
                None => true,
                Some(Ok(b)) => f(key, b),
                Some(Err(())) => {
                    let mut vals = Vec::with_capacity(at.len());
                    for &i in &at {
                        vals.push(match &srcs[i] {
                            Src::Mem(c) => c.val().unwrap(),
                            Src::Run(r) => r.val()?,
                        });
                    }
                    match val::fold(key, vals).and_then(|v| v.settled(key)).and_then(|v| v.resolved(key)) {
                        Some(b) => f(key, &b),
                        None => true,
                    }
                }
            }
        };
        if !go {
            return Ok(());
        }
        for &i in &at {
            srcs[i].advance()?;
        }
    }
}
