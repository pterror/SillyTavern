use std::collections::{BTreeMap, BTreeSet};

use super::StoreError;
use super::background::Picking;
use super::derive::{Out, View};
use super::kinds::{key, search_texts};
use super::library::{FOLD_SLICE, counter};
use crate::keyspace::val::{get_bytes, get_u64, map_pairs, put_bytes};
use crate::log::format::{get_uvarint, put_uvarint};
use crate::search::index::raise_tagged;
use crate::search::text::{grams, tokens};
use crate::search::{Scope, TermKind};

pub type Term = (TermKind, String);

fn entry_err(why: &str) -> StoreError {
    StoreError::Entry(why.into())
}

pub fn name_terms(name: &[u8]) -> BTreeSet<Term> {
    let mut out = BTreeSet::new();
    for tok in tokens(name) {
        for g in grams(&tok) {
            out.insert((TermKind::Gram, g.to_string()));
        }
        out.insert((TermKind::Exact, tok));
    }
    out
}

pub fn one_name(texts: &[&[u8]]) -> Result<Vec<u8>, StoreError> {
    match texts {
        [] => Ok(Vec::new()),
        [t] => Ok(t.to_vec()),
        _ => Err(entry_err("tag name has more than one text")),
    }
}

pub fn indexed_name(view: &View, tag: u64) -> Result<Vec<u8>, StoreError> {
    let texts = search_texts(view, Scope::TAGS, tag, 0)?;
    one_name(&texts.iter().map(Vec::as_slice).collect::<Vec<_>>())
}

pub fn j_of(m: u64) -> u32 {
    let mut j = 0;
    while 4u128.pow(j) < u128::from(m) {
        j += 1;
    }
    j
}

pub fn want(c: i64, heavy: bool, k: u64) -> bool {
    let c = c.max(0) as u128;
    let k = u128::from(k);
    if c > 2 * k {
        true
    } else if 2 * c < k {
        false
    } else {
        heavy
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Flight {
    pub mapped_name: Vec<u8>,
    pub target_heavy: bool,
    pub target_name: Vec<u8>,
    pub cursor: u64,
    pub pending: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TagMap {
    pub heavy: bool,
    pub flight: Option<Flight>,
}

impl TagMap {
    pub fn bytes(&self) -> Vec<u8> {
        let mut b = Vec::new();
        put_uvarint(&mut b, u64::from(self.heavy));
        if let Some(f) = &self.flight {
            put_bytes(&mut b, &f.mapped_name);
            put_uvarint(&mut b, u64::from(f.target_heavy));
            put_bytes(&mut b, &f.target_name);
            put_uvarint(&mut b, f.cursor);
            put_uvarint(&mut b, u64::from(f.pending));
        }
        b
    }

    pub fn parse(b: &[u8]) -> Result<TagMap, StoreError> {
        let bad = || entry_err("a tag's carrier map doesn't decode");
        let mut at = 0;
        let flag = |at: &mut usize| -> Result<bool, StoreError> {
            match get_uvarint(b, at).map_err(|_| bad())? {
                0 => Ok(false),
                1 => Ok(true),
                _ => Err(bad()),
            }
        };
        let heavy = flag(&mut at)?;
        if at == b.len() {
            return Ok(TagMap {
                heavy,
                flight: None,
            });
        }
        let mapped_name = get_bytes(b, &mut at).ok_or_else(bad)?;
        let target_heavy = flag(&mut at)?;
        let target_name = get_bytes(b, &mut at).ok_or_else(bad)?;
        let cursor = get_uvarint(b, &mut at).map_err(|_| bad())?;
        let pending = flag(&mut at)?;
        if at != b.len() {
            return Err(bad());
        }
        Ok(TagMap {
            heavy,
            flight: Some(Flight {
                mapped_name,
                target_heavy,
                target_name,
                cursor,
                pending,
            }),
        })
    }
}

pub fn tag_map(view: &View, tag: u64) -> Result<Option<TagMap>, StoreError> {
    view.get(&key::id(key::TAG_MAP, tag))?
        .map(|b| TagMap::parse(&b))
        .transpose()
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Reside {
    pub j: u32,
    pub m_set: u64,
    pub scan: Option<(u64, Option<Vec<u8>>)>,
}

impl Reside {
    pub fn k(&self) -> u64 {
        1u64 << self.j
    }

    pub fn bytes(&self) -> Vec<u8> {
        let mut b = Vec::new();
        put_uvarint(&mut b, u64::from(self.j));
        put_uvarint(&mut b, self.m_set);
        if let Some((phase, cursor)) = &self.scan {
            put_uvarint(&mut b, *phase);
            if let Some(c) = cursor {
                put_bytes(&mut b, c);
            }
        }
        b
    }

    pub fn parse(b: &[u8]) -> Result<Reside, StoreError> {
        let bad = || entry_err("the re-siding state doesn't decode");
        let mut at = 0;
        let j = get_uvarint(b, &mut at).map_err(|_| bad())?;
        let m_set = get_uvarint(b, &mut at).map_err(|_| bad())?;
        let scan = if at == b.len() {
            None
        } else {
            let phase = get_uvarint(b, &mut at).map_err(|_| bad())?;
            let cursor = if at == b.len() {
                None
            } else {
                Some(get_bytes(b, &mut at).ok_or_else(bad)?)
            };
            Some((phase, cursor))
        };
        if at != b.len() || phase_bad(&scan) || j > 32 {
            return Err(bad());
        }
        Ok(Reside {
            j: j as u32,
            m_set,
            scan,
        })
    }
}

fn phase_bad(scan: &Option<(u64, Option<Vec<u8>>)>) -> bool {
    scan.as_ref().is_some_and(|(p, _)| *p > 1)
}

pub fn reside(view: &View) -> Result<Reside, StoreError> {
    Ok(match view.get(&key::of(key::RESIDE))? {
        Some(b) => Reside::parse(&b)?,
        None => Reside::default(),
    })
}

fn mapped_at<'a>(m: &'a Option<TagMap>, indexed: &'a [u8], entity: u64) -> (bool, &'a [u8]) {
    match m {
        None => (false, indexed),
        Some(TagMap {
            heavy,
            flight: None,
        }) => (*heavy, indexed),
        Some(TagMap {
            heavy,
            flight: Some(f),
        }) => {
            if entity < f.cursor {
                (f.target_heavy, &f.target_name)
            } else {
                (*heavy, &f.mapped_name)
            }
        }
    }
}

fn moving_terms(f: &Flight, indexed: &[u8]) -> BTreeSet<Term> {
    let mut t = name_terms(&f.mapped_name);
    t.extend(name_terms(&f.target_name));
    t.extend(name_terms(indexed));
    t
}

pub const MOVE_BUDGET: usize = 16_384;

fn mapped_writes(
    heavy: bool,
    mapped_name: &[u8],
    target_heavy: bool,
    target: &[u8],
) -> BTreeSet<Term> {
    let side = |h: bool, name: &[u8]| if h { BTreeSet::new() } else { name_terms(name) };
    side(heavy, mapped_name)
        .symmetric_difference(&side(target_heavy, target))
        .cloned()
        .collect()
}

fn gained(mapped_name: &[u8], target: &[u8]) -> BTreeSet<Term> {
    name_terms(target)
        .difference(&name_terms(mapped_name))
        .cloned()
        .collect()
}

fn idle(heavy: bool, mapped_name: &[u8], target_heavy: bool, target: &[u8]) -> bool {
    mapped_writes(heavy, mapped_name, target_heavy, target).is_empty()
        && gained(mapped_name, target).is_empty()
}

fn relist(out: &mut Out, tag: u64, was: Option<&[u8]>, is: Option<&[u8]>) {
    let terms = |n: Option<&[u8]>| n.map_or_else(BTreeSet::new, name_terms);
    let (was, is) = (terms(was), terms(is));
    for (kind, term) in was.difference(&is) {
        out.del(key::term_heavy(*kind, term, tag));
    }
    for (kind, term) in is.difference(&was) {
        out.put(key::term_heavy(*kind, term, tag), Vec::new());
    }
}

fn start_move(
    out: &mut Out,
    tag: u64,
    heavy: bool,
    mapped_name: &[u8],
    target_heavy: bool,
    indexed: &[u8],
) {
    if idle(heavy, mapped_name, target_heavy, indexed) {
        relist(
            out,
            tag,
            heavy.then_some(mapped_name),
            target_heavy.then_some(indexed),
        );
        if heavy != target_heavy {
            if target_heavy {
                out.put(
                    key::id(key::TAG_MAP, tag),
                    TagMap {
                        heavy: true,
                        flight: None,
                    }
                    .bytes(),
                );
            } else {
                out.del(key::id(key::TAG_MAP, tag));
            }
        }
        return;
    }
    let f = Flight {
        mapped_name: mapped_name.to_vec(),
        target_heavy,
        target_name: indexed.to_vec(),
        cursor: 0,
        pending: false,
    };
    for (kind, term) in moving_terms(&f, indexed) {
        out.put(key::term_moving(kind, &term, tag), Vec::new());
    }
    out.put(key::id(key::MOVING, tag), Vec::new());
    out.put(
        key::id(key::TAG_MAP, tag),
        TagMap {
            heavy,
            flight: Some(f),
        }
        .bytes(),
    );
}

pub fn changed(
    view: &View,
    out: &mut Out,
    tag: u64,
    entity: u64,
    delta: i64,
) -> Result<(), StoreError> {
    if view.is_bulk() || delta == 0 {
        return Ok(());
    }
    let m = tag_map(view, tag)?;
    let m0 = counter(view, &key::of(key::CARRIER_PAIRS))?;
    let c0 = counter(view, &key::id(key::MEMBER_COUNT, tag))?;
    let name = indexed_name(view, tag)?;
    for (kind, term) in name_terms(&name) {
        out.add(key::term_carriers(kind, &term), delta);
    }
    out.add(key::of(key::CARRIER_PAIRS), delta);
    let (heavy, mapped) = mapped_at(&m, &name, entity);
    if !heavy {
        let block = entity >> key::MEMBER_BITS;
        let slot = key::member_slot(entity);
        for (kind, term) in name_terms(mapped) {
            out.add_map(key::tag_carriers(kind, &term, block), vec![(slot, delta)]);
        }
    }
    let mut r = reside(view)?;
    let m1 = (m0 + delta).max(0) as u64;
    if u128::from(m1) >= 4 * u128::from(r.m_set) || 4 * u128::from(m1) <= u128::from(r.m_set) {
        let j1 = j_of(m1);
        if j1 != r.j {
            r = Reside {
                j: j1,
                m_set: m1,
                scan: Some((0, None)),
            };
            out.put(key::of(key::RESIDE), r.bytes());
        }
    }
    let c1 = c0 + delta;
    let k = r.k();
    match m {
        None => {
            if want(c1, false, k) {
                start_move(out, tag, false, &name, true, &name);
            }
        }
        Some(TagMap {
            heavy,
            flight: None,
        }) => {
            let to = want(c1, heavy, k);
            if to != heavy {
                start_move(out, tag, heavy, &name, to, &name);
            }
        }
        Some(TagMap {
            heavy,
            flight: Some(mut f),
        }) => {
            if want(c1, f.target_heavy, k) != f.target_heavy && !f.pending {
                f.pending = true;
                out.put(
                    key::id(key::TAG_MAP, tag),
                    TagMap {
                        heavy,
                        flight: Some(f),
                    }
                    .bytes(),
                );
            }
        }
    }
    if delta > 0 {
        raise_gained(view, out, tag, &name_terms(&name), &[entity])?;
    }
    Ok(())
}

fn tags_of(view: &View, entity: u64) -> Result<Vec<u64>, StoreError> {
    let prefix = key::id(key::MEMBER_OF, entity);
    let end = key::prefix_end(&prefix);
    let mut from = prefix.clone();
    let mut out = Vec::new();
    loop {
        let page = view.scan(&from, &end, 64)?;
        for (k, _) in &page {
            out.push(
                get_u64(k, &mut { prefix.len() })
                    .ok_or_else(|| entry_err("a membership key doesn't decode"))?,
            );
        }
        match page.last() {
            Some((k, _)) if page.len() == 64 => {
                from = k.clone();
                from.push(0);
            }
            _ => return Ok(out),
        }
    }
}

pub fn carried_terms(view: &View, entity: u64) -> Result<BTreeSet<Term>, StoreError> {
    let mut out = BTreeSet::new();
    for tag in tags_of(view, entity)? {
        out.extend(name_terms(&indexed_name(view, tag)?));
    }
    Ok(out)
}

struct Others {
    kind: TermKind,
    term: String,
    heavy: Vec<u64>,
    movers: Vec<OtherMover>,
}

struct OtherMover {
    tag: u64,
    cursor: u64,
    counted: (bool, bool),
    raised: (bool, bool),
}

impl Others {
    fn read(view: &View, kind: TermKind, term: &str, except: u64) -> Result<Others, StoreError> {
        let want = (kind, term.to_string());
        let has_term = |name: &[u8]| name_terms(name).contains(&want);
        let mut o = Others {
            kind,
            term: term.to_string(),
            heavy: Vec::new(),
            movers: Vec::new(),
        };
        for tag in tags_under(view, key::term_key(key::TERM_MOVING, kind, term))? {
            if tag == except {
                continue;
            }
            let Some(TagMap {
                heavy,
                flight: Some(f),
            }) = tag_map(view, tag)?
            else {
                return Err(entry_err("a moving tag has no move"));
            };
            let named = if f.pending {
                has_term(&indexed_name(view, tag)?)
            } else {
                has_term(&f.target_name)
            };
            let (target, mapped) = (has_term(&f.target_name), has_term(&f.mapped_name));
            o.movers.push(OtherMover {
                tag,
                cursor: f.cursor,
                counted: (!f.target_heavy && target, !heavy && mapped),
                raised: (named && target, named && mapped),
            });
        }
        for tag in tags_under(view, key::term_key(key::TERM_HEAVY, kind, term))? {
            if tag != except && o.movers.iter().all(|m| m.tag != tag) {
                o.heavy.push(tag);
            }
        }
        Ok(o)
    }

    fn covered(&self, view: &View, block: u64) -> Result<BTreeSet<u64>, StoreError> {
        let first = block << key::MEMBER_BITS;
        let mut k = key::tag_carriers_of(self.kind, &self.term);
        crate::keyspace::val::put_u64(&mut k, block);
        let mut counts: BTreeMap<u64, i64> = member_slots(view, &k, block)?
            .into_iter()
            .map(|(e, n)| (e, i64::from(n)))
            .collect();
        let mut out = BTreeSet::new();
        for &h in &self.heavy {
            out.extend(
                member_slots(view, &key::member_block(h, first), block)?
                    .into_iter()
                    .map(|x| x.0),
            );
        }
        for m in &self.movers {
            for (e, _) in member_slots(view, &key::member_block(m.tag, first), block)? {
                let below = e < m.cursor;
                let (counted, raised) = if below {
                    (m.counted.0, m.raised.0)
                } else {
                    (m.counted.1, m.raised.1)
                };
                if counted && let Some(n) = counts.get_mut(&e) {
                    *n -= 1;
                }
                if raised {
                    out.insert(e);
                }
            }
        }
        out.extend(counts.into_iter().filter(|x| x.1 > 0).map(|x| x.0));
        Ok(out)
    }
}

fn tags_under(view: &View, prefix: Vec<u8>) -> Result<Vec<u64>, StoreError> {
    let end = key::prefix_end(&prefix);
    let mut from = prefix.clone();
    let mut out = Vec::new();
    loop {
        let page = view.scan(&from, &end, 64)?;
        for (k, _) in &page {
            out.push(
                get_u64(k, &mut { prefix.len() })
                    .ok_or_else(|| entry_err("a term's tag key doesn't decode"))?,
            );
        }
        match page.last() {
            Some((k, _)) if page.len() == 64 => {
                from = k.clone();
                from.push(0);
            }
            _ => return Ok(out),
        }
    }
}

fn member_slots(view: &View, k: &[u8], block: u64) -> Result<Vec<(u64, u32)>, StoreError> {
    let Some(v) = view.get_val(k)? else {
        return Ok(Vec::new());
    };
    Ok(v.into_pairs(k)
        .ok_or_else(|| entry_err("a carrier block doesn't decode"))?
        .into_iter()
        .filter(|&(s, n)| n != 0 && s < 1 << key::MEMBER_BITS)
        .map(|(s, n)| ((block << key::MEMBER_BITS) | u64::from(s), n))
        .collect())
}

fn raise_gained(
    view: &View,
    out: &mut Out,
    tag: u64,
    terms: &BTreeSet<Term>,
    taken: &[u64],
) -> Result<(), StoreError> {
    for (kind, term) in terms {
        let others = Others::read(view, *kind, term, tag)?;
        let mut docs = Vec::new();
        let mut i = 0;
        while i < taken.len() {
            let block = taken[i] >> key::MEMBER_BITS;
            let j = i + taken[i..].partition_point(|e| e >> key::MEMBER_BITS == block);
            let covered = others.covered(view, block)?;
            docs.extend(taken[i..j].iter().filter(|e| !covered.contains(e)));
            i = j;
        }
        raise_tagged(
            view,
            out,
            Scope::LIBRARY,
            term,
            *kind == TermKind::Gram,
            &docs,
        )?;
    }
    Ok(())
}

pub fn renamed(
    view: &View,
    out: &mut Out,
    tag: u64,
    old: &[u8],
    new: &[u8],
) -> Result<(), StoreError> {
    if view.is_bulk() {
        return Ok(());
    }
    let (to, tn) = (name_terms(old), name_terms(new));
    if to == tn {
        return Ok(());
    }
    let c = counter(view, &key::id(key::MEMBER_COUNT, tag))?;
    if c != 0 {
        for (kind, term) in to.difference(&tn) {
            out.add(key::term_carriers(*kind, term), -c);
        }
        for (kind, term) in tn.difference(&to) {
            out.add(key::term_carriers(*kind, term), c);
        }
    }
    match tag_map(view, tag)? {
        Some(TagMap {
            heavy: true,
            flight: None,
        }) => start_move(out, tag, true, old, true, new),
        None | Some(TagMap { flight: None, .. }) => {
            if c != 0 {
                let k = reside(view)?.k();
                start_move(out, tag, false, old, want(c, false, k), new);
            }
        }
        Some(TagMap {
            heavy,
            flight: Some(mut f),
        }) => {
            let was = moving_terms(&f, old);
            let is = moving_terms(&f, new);
            for (kind, term) in is.difference(&was) {
                out.put(key::term_moving(*kind, term, tag), Vec::new());
            }
            for (kind, term) in was.difference(&is) {
                out.del(key::term_moving(*kind, term, tag));
            }
            if !f.pending {
                f.pending = true;
                out.put(
                    key::id(key::TAG_MAP, tag),
                    TagMap {
                        heavy,
                        flight: Some(f),
                    }
                    .bytes(),
                );
            }
        }
    }
    Ok(())
}

pub fn merging(view: &View, out: &mut Out, tag: u64) -> Result<(), StoreError> {
    if view.is_bulk() || counter(view, &key::id(key::MEMBER_COUNT, tag))? == 0 {
        return Ok(());
    }
    let name = indexed_name(view, tag)?;
    let emptying = |target_heavy: bool| Flight {
        mapped_name: name.clone(),
        target_heavy,
        target_name: Vec::new(),
        cursor: 0,
        pending: true,
    };
    let (heavy, f) = match tag_map(view, tag)? {
        None => (false, emptying(false)),
        Some(TagMap {
            heavy,
            flight: None,
        }) => (heavy, emptying(heavy)),
        Some(TagMap {
            heavy,
            flight: Some(mut f),
        }) => {
            out.del(key::id(key::MOVING, tag));
            if f.pending {
                return Ok(());
            }
            f.pending = true;
            out.put(
                key::id(key::TAG_MAP, tag),
                TagMap {
                    heavy,
                    flight: Some(f),
                }
                .bytes(),
            );
            return Ok(());
        }
    };
    for (kind, term) in name_terms(&name) {
        out.put(key::term_moving(kind, &term, tag), Vec::new());
    }
    out.put(
        key::id(key::TAG_MAP, tag),
        TagMap {
            heavy,
            flight: Some(f),
        }
        .bytes(),
    );
    Ok(())
}

pub fn folded(view: &View, out: &mut Out, tag: u64) -> Result<(), StoreError> {
    let Some(TagMap {
        heavy,
        flight: Some(f),
    }) = tag_map(view, tag)?
    else {
        return Ok(());
    };
    for (kind, term) in moving_terms(&f, &indexed_name(view, tag)?) {
        out.del(key::term_moving(kind, &term, tag));
    }
    relist(out, tag, heavy.then_some(&f.mapped_name[..]), None);
    out.del(key::id(key::TAG_MAP, tag));
    Ok(())
}

pub fn move_step(view: &View, out: &mut Out, picking: &mut Picking) -> Result<bool, StoreError> {
    let Some((tag, qk, _)) = picking.pick_first(view, key::MOVING, "indexing the carriers of tag")? else {
        return Ok(false);
    };
    let Some(TagMap {
        heavy,
        flight: Some(mut f),
    }) = tag_map(view, tag)?
    else {
        return Err(entry_err("a queued move has no flight"));
    };
    let name = indexed_name(view, tag)?;
    let (mapped_terms, target_terms) = (name_terms(&f.mapped_name), name_terms(&f.target_name));
    let writes = mapped_writes(heavy, &f.mapped_name, f.target_heavy, &f.target_name);
    let raised = gained(&f.mapped_name, &f.target_name);
    let cap = (MOVE_BUDGET / (writes.len() + raised.len()).max(1)).max(1);

    let bp = key::id(key::MEMBER_BLOCK, tag);
    let bend = key::prefix_end(&bp);
    let mut from = key::member_block(tag, f.cursor);
    let mut taken: Vec<u64> = Vec::new();
    'blocks: while !(writes.is_empty() && raised.is_empty()) {
        let page = view.scan(&from, &bend, 16)?;
        for (bk, v) in &page {
            let mut a = bp.len();
            let block = get_u64(bk, &mut a)
                .ok_or_else(|| entry_err("a member block key doesn't decode"))?;
            let pairs = map_pairs(v).ok_or_else(|| entry_err("a member block doesn't decode"))?;
            for (slot, n) in pairs {
                let e = (block << key::MEMBER_BITS) | u64::from(slot);
                if n != 0 && e >= f.cursor {
                    taken.push(e);
                    if taken.len() == cap {
                        break 'blocks;
                    }
                }
            }
        }
        match page.last() {
            Some((k, _)) if page.len() == 16 => {
                from = k.clone();
                from.push(0);
            }
            _ => break,
        }
    }

    let mut adds: BTreeMap<(Term, u64), BTreeMap<u32, i32>> = BTreeMap::new();
    for &e in &taken {
        let (block, slot) = (e >> key::MEMBER_BITS, key::member_slot(e));
        let mut bump = |terms: &BTreeSet<Term>, d: i32| {
            for t in terms {
                *adds
                    .entry((t.clone(), block))
                    .or_default()
                    .entry(slot)
                    .or_default() += d;
            }
        };
        if !f.target_heavy {
            bump(&target_terms, 1);
        }
        if !heavy {
            bump(&mapped_terms, -1);
        }
    }
    for (((kind, term), block), slots) in adds {
        let pairs: Vec<(u32, i64)> = slots
            .into_iter()
            .filter(|(_, d)| *d != 0)
            .map(|(s, d)| (s, i64::from(d)))
            .collect();
        if !pairs.is_empty() {
            out.add_map(key::tag_carriers(kind, &term, block), pairs);
        }
    }

    raise_gained(view, out, tag, &raised, &taken)?;

    if taken.len() == cap {
        f.cursor = taken[taken.len() - 1] + 1;
        out.put(
            key::id(key::TAG_MAP, tag),
            TagMap {
                heavy,
                flight: Some(f),
            }
            .bytes(),
        );
        return Ok(true);
    }

    let c = counter(view, &key::id(key::MEMBER_COUNT, tag))?;
    let next = want(c, f.target_heavy, reside(view)?.k());
    let was = moving_terms(&f, &name);
    let again = next != f.target_heavy || name_terms(&name) != target_terms;
    if again && idle(f.target_heavy, &f.target_name, next, &name) {
        relist(
            out,
            tag,
            heavy.then_some(&f.mapped_name[..]),
            next.then_some(&name[..]),
        );
        for (kind, term) in &was {
            out.del(key::term_moving(*kind, term, tag));
        }
        out.del(qk);
        if next {
            out.put(
                key::id(key::TAG_MAP, tag),
                TagMap {
                    heavy: true,
                    flight: None,
                }
                .bytes(),
            );
        } else {
            out.del(key::id(key::TAG_MAP, tag));
        }
        return Ok(true);
    }
    relist(
        out,
        tag,
        heavy.then_some(&f.mapped_name[..]),
        f.target_heavy.then_some(&f.target_name[..]),
    );
    if again {
        let n = Flight {
            mapped_name: f.target_name.clone(),
            target_heavy: next,
            target_name: name.clone(),
            cursor: 0,
            pending: false,
        };
        let is = moving_terms(&n, &name);
        for (kind, term) in was.difference(&is) {
            out.del(key::term_moving(*kind, term, tag));
        }
        out.put(
            key::id(key::TAG_MAP, tag),
            TagMap {
                heavy: f.target_heavy,
                flight: Some(n),
            }
            .bytes(),
        );
    } else {
        for (kind, term) in &was {
            out.del(key::term_moving(*kind, term, tag));
        }
        out.del(qk);
        if f.target_heavy {
            out.put(
                key::id(key::TAG_MAP, tag),
                TagMap {
                    heavy: true,
                    flight: None,
                }
                .bytes(),
            );
        } else {
            out.del(key::id(key::TAG_MAP, tag));
        }
    }
    Ok(true)
}

pub fn reside_step(view: &View, out: &mut Out, picking: &mut Picking) -> Result<bool, StoreError> {
    let row = key::of(key::RESIDE);
    if picking.is_held(&row) {
        return Ok(false);
    }
    picking.pick(&row, None, "choosing which tags' carriers are indexed".into());
    let mut r = reside(view)?;
    let Some((phase, cursor)) = r.scan.clone() else {
        return Ok(false);
    };
    let k = r.k();
    let after = |c: &Option<Vec<u8>>, start: Vec<u8>| -> Vec<u8> {
        match c {
            Some(c) if c.as_slice() > start.as_slice() => {
                let mut f = c.clone();
                f.push(0);
                f
            }
            _ => start,
        }
    };
    if phase == 0 {
        use super::tags::{ENTRIES, part_prefix, suffix_tag};
        let (unfoldered, foldered) = (
            part_prefix(ENTRIES, false, true),
            part_prefix(ENTRIES, true, true),
        );
        let folder = cursor.as_ref().is_some_and(|c| c.starts_with(&foldered));
        let part = if folder { &foldered } else { &unfoldered };
        let end = key::prefix_end(part);
        let page = view.scan(&after(&cursor, part.clone()), &end, FOLD_SLICE)?;
        let mut past = page.len() < FOLD_SLICE;
        for (ek, _) in &page {
            let s = &ek[part.len()..];
            let count = s
                .get(..8)
                .map(|b| u64::MAX - u64::from_be_bytes(b.try_into().unwrap()))
                .ok_or_else(|| entry_err("an order key doesn't decode"))?;
            if u128::from(count) <= 2 * u128::from(k) {
                past = true;
                break;
            }
            let tag =
                suffix_tag(ENTRIES, s).ok_or_else(|| entry_err("an order key doesn't decode"))?;
            if tag_map(view, tag)?.is_none() {
                let name = indexed_name(view, tag)?;
                start_move(out, tag, false, &name, true, &name);
            }
        }
        r.scan = Some(match (past, folder) {
            (false, _) => (0, page.last().map(|(k, _)| k.clone())),
            (true, false) => (0, Some(foldered.clone())),
            (true, true) => (1, None),
        });
    } else {
        let p = key::of(key::TAG_MAP);
        let page = view.scan(&after(&cursor, p.clone()), &key::prefix_end(&p), FOLD_SLICE)?;
        for (mk, v) in &page {
            let mut a = p.len();
            let tag =
                get_u64(mk, &mut a).ok_or_else(|| entry_err("a tag map key doesn't decode"))?;
            if let TagMap {
                heavy: true,
                flight: None,
            } = TagMap::parse(v)?
            {
                let c = counter(view, &key::id(key::MEMBER_COUNT, tag))?;
                if !want(c, true, k) {
                    let name = indexed_name(view, tag)?;
                    start_move(out, tag, true, &name, false, &name);
                }
            }
        }
        r.scan = if page.len() < FOLD_SLICE {
            None
        } else {
            Some((1, page.last().map(|(k, _)| k.clone())))
        };
    }
    out.put(key::of(key::RESIDE), r.bytes());
    Ok(true)
}

pub fn wakes<'a>(keys: impl IntoIterator<Item = &'a Vec<u8>>) -> (bool, bool) {
    let (mp, rp) = (key::of(key::MOVING), key::of(key::RESIDE));
    let mut w = (false, false);
    for k in keys {
        w.0 |= k.starts_with(&mp);
        w.1 |= k.starts_with(&rp);
    }
    w
}
