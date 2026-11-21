//! Reads through layers of entries, newest first: buffers and runs in any order, so a writer's unpublished
//! entries read above what is published.

use std::sync::{Arc, RwLock};

use super::mem::Mem;
use super::run::{Merge, MergeRev, Run, RunIter, RunRevIter, Source, VecSource};
use super::val::{self, Val};
use super::{KsResult, Keyspace};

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
    let mut out = Vec::new();
    for l in layers {
        let v = match l {
            Layer::Run(r) => r.get(key, ks.cache(), &ks.counts)?,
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
                (Layer::Run(r), None) if r.may_hold(&from, &to) => {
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
                Layer::Run(r) if r.may_hold(start, end) => sources.push(Box::new(RunIter::new(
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
