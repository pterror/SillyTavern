//! A text index over the derived keyspace: postings ranked by BM25, read top-k with block maxima.
//!
//! An index lives under a prefix its caller picks, with fields its caller declares. Each term a document
//! holds is one entry, `prefix 'p' term doc`, whose rank is the document's BM25 weight for the term without
//! the term's rarity; runs keep each block's largest rank in its index entry, so a query passes over blocks
//! that can't reach its best `k` without reading them, and nothing beyond the postings is written to keep
//! those maxima. Each document has one more entry, `prefix 'l' doc`, with its fields' lengths. How many
//! documents hold a term, and how many there are, are counts of those ranges. A prefix matches every term
//! it starts, read from the postings themselves.
//!
//! An update is handed the document's indexed text before and after and writes only the postings that
//! change: a new document writes one entry per term it holds and one for its lengths.

use std::collections::{BTreeMap, BinaryHeap};

use unicode_normalization::UnicodeNormalization;

use crate::engine::{EngineResult, Out, RankedScan, View};
use crate::keyspace::val::put_bytes;
use crate::varint::{get_uvarint, put_uvarint};

pub const K1: f64 = 1.2;
pub const B: f64 = 0.75;
/// Ranks hold a document's weight for a term in units of 2^-16, rounded up.
const RANK_SCALE: f64 = 65536.0;

/// A field of the documents an index holds: how much a match in it weighs, and the length, in tokens, at
/// which it weighs that much.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Field {
    pub weight: f64,
    pub ref_len: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TextIndex {
    pub prefix: Vec<u8>,
    pub fields: Vec<Field>,
}

/// The text a document holds in one field; a field may be given more than once.
pub type FieldText<'a> = (u8, &'a [u8]);

pub fn fold(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for c in raw.nfd() {
        if ('\u{300}'..='\u{36f}').contains(&c) {
            continue;
        }
        out.extend(c.to_lowercase());
    }
    out
}

/// Calls `f` with each token of `text`: a run of letters and digits, lowercased, accents removed.
pub fn for_each_token(text: &[u8], mut f: impl FnMut(&str)) {
    let mut raw = String::new();
    let mut ascii = true;
    let mut flush = |raw: &mut String, ascii: &mut bool| {
        if !raw.is_empty() {
            if *ascii {
                f(raw);
            } else {
                let t = fold(raw);
                if !t.is_empty() {
                    f(&t);
                }
            }
            raw.clear();
        }
        *ascii = true;
    };
    let mut i = 0;
    while i < text.len() {
        let b = text[i];
        if b < 0x80 {
            if b.is_ascii_alphanumeric() {
                raw.push(b.to_ascii_lowercase() as char);
            } else {
                flush(&mut raw, &mut ascii);
            }
            i += 1;
            continue;
        }
        let len = match b {
            0xc0..0xe0 => 2,
            0xe0..0xf0 => 3,
            0xf0..0xf8 => 4,
            _ => 1,
        };
        let c = text
            .get(i..i + len)
            .and_then(|seq| std::str::from_utf8(seq).ok())
            .and_then(|s| s.chars().next());
        i += len;
        match c {
            Some(c) if c.is_alphanumeric() => {
                raw.push(c);
                ascii = false;
            }
            _ => flush(&mut raw, &mut ascii),
        }
    }
    flush(&mut raw, &mut ascii);
}

pub fn tokens(text: &[u8]) -> Vec<String> {
    let mut out = Vec::new();
    for_each_token(text, |t| out.push(t.to_string()));
    out
}

pub fn idf(df: f64, n: f64) -> f64 {
    (1.0 + (n - df + 0.5) / (df + 0.5)).ln()
}

pub fn tf_norm(tf: f64, len: f64, ref_len: f64) -> f64 {
    let rel = if ref_len > 0.0 { len / ref_len } else { 1.0 };
    tf * (K1 + 1.0) / (tf + K1 * (1.0 - B + B * rel))
}

/// Field lengths are kept as codes, each about a tenth above the last past 8 tokens, so an edit that barely
/// changes a length rewrites no posting.
fn length_edges() -> &'static [u32; 256] {
    static EDGES: std::sync::OnceLock<[u32; 256]> = std::sync::OnceLock::new();
    EDGES.get_or_init(|| {
        let mut e = [0u32; 256];
        for (i, x) in e.iter_mut().enumerate().take(8) {
            *x = i as u32;
        }
        for i in 8..256 {
            let prev = u64::from(e[i - 1]);
            let next = (prev + 1).max((prev as f64 * 1.1).ceil() as u64);
            e[i] = next.min(u64::from(u32::MAX)) as u32;
        }
        e
    })
}

pub fn length_code(len: u64) -> u8 {
    let e = length_edges();
    let len = len.min(u64::from(u32::MAX)) as u32;
    (e.partition_point(|&x| x <= len) - 1) as u8
}

pub fn code_length(code: u8) -> f64 {
    f64::from(length_edges()[code as usize])
}

/// A term's counts in one field of one document: how often, and the field's length code.
type Hits = Vec<(u8, u64, u8)>;

impl TextIndex {
    fn posting_prefix(&self, term: &str) -> Vec<u8> {
        let mut k = self.prefix.clone();
        k.push(b'p');
        put_bytes(&mut k, term.as_bytes());
        k
    }

    fn posting(&self, term: &str, doc: u64) -> Vec<u8> {
        let mut k = self.posting_prefix(term);
        k.extend_from_slice(&doc.to_be_bytes());
        k
    }

    fn lengths_key(&self, doc: u64) -> Vec<u8> {
        let mut k = self.prefix.clone();
        k.push(b'l');
        k.extend_from_slice(&doc.to_be_bytes());
        k
    }

    fn lengths_range(&self) -> (Vec<u8>, Vec<u8>) {
        let mut a = self.prefix.clone();
        a.push(b'l');
        let mut b = self.prefix.clone();
        b.push(b'm');
        (a, b)
    }

    /// A document's weight for a term, as BM25 gives it before the term's rarity.
    pub fn weight(&self, hits: &[(u8, u64, u8)]) -> f64 {
        hits.iter()
            .filter_map(|&(f, tf, code)| {
                let d = self.fields.get(usize::from(f))?;
                Some(d.weight * tf_norm(tf as f64, code_length(code), d.ref_len))
            })
            .sum()
    }

    fn rank(&self, hits: &[(u8, u64, u8)]) -> u32 {
        (self.weight(hits) * RANK_SCALE).ceil().min(f64::from(u32::MAX)) as u32
    }

    /// What a document's text gives: each term's hits, and each field's length.
    fn analyse(&self, text: &[FieldText]) -> (BTreeMap<String, Hits>, BTreeMap<u8, u64>) {
        let mut lens: BTreeMap<u8, u64> = BTreeMap::new();
        let mut counts: BTreeMap<String, BTreeMap<u8, u64>> = BTreeMap::new();
        for &(f, t) in text {
            for_each_token(t, |tok| {
                *lens.entry(f).or_default() += 1;
                *counts.entry(tok.to_string()).or_default().entry(f).or_default() += 1;
            });
        }
        let terms = counts
            .into_iter()
            .map(|(t, fs)| {
                let hits = fs.into_iter().map(|(f, tf)| (f, tf, length_code(lens[&f]))).collect();
                (t, hits)
            })
            .collect();
        (terms, lens)
    }

    /// Writes what changes when document `doc`'s indexed text goes from `old` to `new`; either may be empty.
    pub fn update(&self, out: &mut Out, doc: u64, old: &[FieldText], new: &[FieldText]) {
        let (before, old_lens) = self.analyse(old);
        let (after, new_lens) = self.analyse(new);
        for (term, hits) in &after {
            if before.get(term) != Some(hits) {
                let mut v = Vec::new();
                for &(f, tf, code) in hits {
                    v.push(f);
                    put_uvarint(&mut v, tf);
                    v.push(code);
                }
                out.put_ranked(&self.posting(term, doc), self.rank(hits), v);
            }
        }
        for term in before.keys().filter(|t| !after.contains_key(*t)) {
            out.del(&self.posting(term, doc));
        }
        if old_lens != new_lens {
            if new_lens.is_empty() {
                out.del(&self.lengths_key(doc));
            } else {
                let mut v = Vec::new();
                for (f, len) in new_lens {
                    v.push(f);
                    put_uvarint(&mut v, len);
                }
                out.put(&self.lengths_key(doc), v);
            }
        }
    }

    fn parse_hits(v: &[u8]) -> Option<Hits> {
        let mut out = Vec::new();
        let mut at = 0;
        while at < v.len() {
            let f = v[at];
            at += 1;
            let tf = get_uvarint(v, &mut at).ok()?;
            let code = *v.get(at)?;
            at += 1;
            out.push((f, tf, code));
        }
        Some(out)
    }

    /// About how many documents the index holds.
    pub fn documents(&self, view: &View) -> EngineResult<f64> {
        let (a, b) = self.lengths_range();
        view.estimate(&a, Some(&b))
    }
}

/// One part of a query: a word, or the start of words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Clause {
    pub token: String,
    pub prefix: bool,
}

/// Turns query text into clauses: each token a word, the last one also the start of words when `prefix`.
pub fn clauses(query: &[u8], prefix: bool) -> Vec<Clause> {
    let toks = tokens(query);
    let n = toks.len();
    toks.into_iter()
        .enumerate()
        .map(|(i, token)| Clause {
            token,
            prefix: prefix && i + 1 == n,
        })
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Hit {
    pub doc: u64,
    pub score: f64,
}

struct Term<'a> {
    clause: usize,
    idf: f64,
    /// The keys of the term's postings start with this.
    head: Vec<u8>,
    cursor: RankedScan<'a>,
    /// The document the cursor is at, and the term's weight there.
    at: Option<(u64, f64)>,
}

impl Term<'_> {
    fn load(&mut self, idx: &TextIndex) -> EngineResult<()> {
        self.at = match self.cursor.next_entry()? {
            Some((k, v)) => {
                let doc = doc_of(&k, self.head.len())?;
                let hits = TextIndex::parse_hits(&v.into_bytes(&k)).ok_or_else(damaged)?;
                Some((doc, idx.weight(&hits)))
            }
            None => None,
        };
        Ok(())
    }

    /// The largest score this term can add to documents up to and including the returned one.
    fn bound(&mut self) -> (f64, u64) {
        match self.cursor.bound() {
            Some((rank, upto)) => {
                let doc = if upto.len() == self.head.len() + 8 && upto.starts_with(&self.head) {
                    u64::from_be_bytes(upto[self.head.len()..].try_into().unwrap())
                } else {
                    u64::MAX
                };
                (self.idf * f64::from(rank.unwrap_or(0)) / RANK_SCALE, doc)
            }
            None => (f64::INFINITY, u64::MAX),
        }
    }

    /// The last document up to which this term adds at most `most` to any score; `None` when that can't be
    /// told past where it is.
    fn reach(&mut self, most: f64) -> EngineResult<Option<u64>> {
        if self.idf <= 0.0 {
            return Ok(Some(u64::MAX));
        }
        let max = (most / self.idf * RANK_SCALE).floor().clamp(0.0, f64::from(u32::MAX)) as u32;
        Ok(self.cursor.reach(max)?.map(|k| {
            if k.len() == self.head.len() + 8 && k.starts_with(&self.head) {
                u64::from_be_bytes(k[self.head.len()..].try_into().unwrap())
            } else {
                u64::MAX
            }
        }))
    }

    fn seek(&mut self, idx: &TextIndex, doc: u64) -> EngineResult<()> {
        let mut key = self.head.clone();
        key.extend_from_slice(&doc.to_be_bytes());
        self.cursor.seek(&key)?;
        self.load(idx)
    }
}

fn damaged() -> crate::engine::EngineError {
    crate::engine::EngineError::Corrupt {
        file: "derived keyspace".into(),
        why: "a text index entry doesn't decode".into(),
    }
}

fn doc_of(k: &[u8], key_len: usize) -> EngineResult<u64> {
    k.get(key_len..key_len + 8)
        .filter(|_| k.len() == key_len + 8)
        .map(|b| u64::from_be_bytes(b.try_into().unwrap()))
        .ok_or_else(damaged)
}

fn prefix_end(p: &[u8]) -> Vec<u8> {
    let mut e = p.to_vec();
    while let Some(last) = e.pop() {
        if last < 0xff {
            e.push(last + 1);
            return e;
        }
    }
    vec![0xff; p.len() + 1]
}

#[derive(PartialEq)]
struct Scored(f64, u64);

impl Eq for Scored {}

impl PartialOrd for Scored {
    fn partial_cmp(&self, o: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(o))
    }
}

impl Ord for Scored {
    fn cmp(&self, o: &Self) -> std::cmp::Ordering {
        o.0.total_cmp(&self.0).then(self.1.cmp(&o.1))
    }
}

impl TextIndex {
    /// Every term a prefix starts, read off the postings a seek at a time.
    fn expand(&self, view: &View, prefix: &str) -> EngineResult<Vec<String>> {
        let mut start = self.prefix.clone();
        start.push(b'p');
        let base = start.len();
        start.extend_from_slice(prefix.as_bytes());
        let end = prefix_end(&start);
        let mut out = Vec::new();
        let mut from = start;
        loop {
            let Some((k, _)) = view.scan(&from, Some(&end), 1)?.pop() else {
                return Ok(out);
            };
            let mut at = base;
            let term = crate::keyspace::val::get_bytes(&k, &mut at).ok_or_else(damaged)?;
            let term = String::from_utf8(term).map_err(|_| damaged())?;
            from = prefix_end(&self.posting_prefix(&term));
            out.push(term);
        }
    }

    fn term<'a>(&self, view: &'a View, clause: usize, term: &str, n: f64) -> EngineResult<Term<'a>> {
        let head = self.posting_prefix(term);
        let end = prefix_end(&head);
        let df = view.estimate(&head, Some(&end))?.max(1.0);
        let cursor = view.ranked(&head, &end)?;
        Ok(Term {
            clause,
            idf: idf(df, n.max(df)),
            head,
            cursor,
            at: None,
        })
    }

    /// The `k` documents scoring highest for `clauses`, best first, that `accept` takes: with `all`, those
    /// matching every clause, otherwise any. A document's score is the sum over the terms it holds of the
    /// term's rarity times its weight there; ties go to the lower document.
    pub fn search(
        &self,
        view: &View,
        clauses: &[Clause],
        k: usize,
        all: bool,
        accept: impl Fn(u64) -> bool,
    ) -> EngineResult<Vec<Hit>> {
        if k == 0 || clauses.is_empty() {
            return Ok(Vec::new());
        }
        let n = self.documents(view)?;
        let mut terms: Vec<Term> = Vec::new();
        for (i, c) in clauses.iter().enumerate() {
            let words = if c.prefix {
                self.expand(view, &c.token)?
            } else {
                vec![c.token.clone()]
            };
            if words.is_empty() && all {
                return Ok(Vec::new());
            }
            for w in words {
                let mut t = self.term(view, i, &w, n)?;
                t.load(self)?;
                terms.push(t);
            }
        }
        let mut best: BinaryHeap<Scored> = BinaryHeap::new();
        while let Some(doc) = terms.iter().filter_map(|t| t.at.map(|a| a.0)).min() {
            let floor = if best.len() == k { best.peek().unwrap().0 } else { f64::NEG_INFINITY };
            let (mut bound, mut upto) = (0.0, u64::MAX);
            let mut bounds = Vec::with_capacity(terms.len());
            for t in terms.iter_mut() {
                let b = if t.at.is_some() { t.bound() } else { (0.0, u64::MAX) };
                bound += b.0;
                upto = upto.min(b.1);
                bounds.push(b.0);
            }
            if bound < floor || (bound == floor && best.len() == k) {
                let active = terms.iter().filter(|t| t.at.is_some()).count() as f64;
                let slack = floor - bound;
                let mut reach = u64::MAX;
                for (t, b) in terms.iter_mut().zip(&bounds) {
                    if t.at.is_none() {
                        continue;
                    }
                    let share = if bound > 0.0 { b / bound } else { 1.0 / active };
                    let r = t.reach(b + slack * share)?.unwrap_or(upto);
                    reach = reach.min(r.max(upto));
                }
                let upto = reach;
                let target = upto.saturating_add(1);
                if upto == u64::MAX {
                    break;
                }
                for t in terms.iter_mut().filter(|t| t.at.is_some_and(|a| a.0 < target)) {
                    t.seek(self, target)?;
                }
                continue;
            }
            let mut score = 0.0;
            let mut matched = vec![false; clauses.len()];
            for t in terms.iter_mut().filter(|t| t.at.is_some_and(|a| a.0 == doc)) {
                score += t.idf * t.at.unwrap().1;
                matched[t.clause] = true;
                t.load(self)?;
            }
            if (!all || matched.iter().all(|m| *m)) && accept(doc) {
                let s = Scored(score, doc);
                if best.len() < k {
                    best.push(s);
                } else if s < *best.peek().unwrap() {
                    best.pop();
                    best.push(s);
                }
            }
        }
        let mut out: Vec<Hit> = best.into_iter().map(|Scored(score, doc)| Hit { doc, score }).collect();
        out.sort_by(|a, b| b.score.total_cmp(&a.score).then(a.doc.cmp(&b.doc)));
        Ok(out)
    }
}


#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::path::Path;
    use std::sync::Arc;

    use super::*;
    use crate::engine::RecordAt;
    use crate::engine::tests::{Rng, SMALL, small_pool, temp_dir};
    use crate::engine::{Deriver, Engine, Records};
    use crate::unlock::Unlock;

    fn index() -> TextIndex {
        TextIndex {
            prefix: b"T".to_vec(),
            fields: vec![
                Field {
                    weight: 3.0,
                    ref_len: 3.0,
                },
                Field {
                    weight: 1.0,
                    ref_len: 20.0,
                },
            ],
        }
    }

    type Doc = Vec<(u8, Vec<u8>)>;

    fn encode(doc: u64, fields: &Doc) -> Vec<u8> {
        let mut r = doc.to_be_bytes().to_vec();
        for (f, t) in fields {
            r.push(*f);
            put_uvarint(&mut r, t.len() as u64);
            r.extend_from_slice(t);
        }
        r
    }

    fn decode(b: &[u8]) -> (u64, Doc) {
        let doc = u64::from_be_bytes(b[..8].try_into().unwrap());
        let mut at = 8;
        let mut fields = Vec::new();
        while at < b.len() {
            let f = b[at];
            at += 1;
            let n = get_uvarint(b, &mut at).unwrap() as usize;
            fields.push((f, b[at..at + n].to_vec()));
            at += n;
        }
        (doc, fields)
    }

    /// Each record is a document's whole indexed text, empty to remove it; the document's text is kept
    /// under `d`, so the update sees what it was.
    struct Docs;

    impl Deriver for Docs {
        fn derive(&self, _: RecordAt, records: &mut Records, view: &View, out: &mut Out) -> Result<(), String> {
            while records.next_record().map_err(|e| e.to_string())?.is_some() {
                let record = records.rest().map_err(|e| e.to_string())?;
                Docs::one(&record, view, out)?;
            }
            Ok(())
        }
    }

    impl Docs {
        fn one(record: &[u8], view: &View, out: &mut Out) -> Result<(), String> {
            let (doc, new) = decode(record);
            let mut key = b"d".to_vec();
            key.extend_from_slice(&doc.to_be_bytes());
            let old = match view.get(&key).map_err(|e| e.to_string())? {
                Some(b) => decode(&b).1,
                None => Vec::new(),
            };
            let o: Vec<FieldText> = old.iter().map(|(f, t)| (*f, t.as_slice())).collect();
            let n: Vec<FieldText> = new.iter().map(|(f, t)| (*f, t.as_slice())).collect();
            index().update(out, doc, &o, &n);
            if new.is_empty() {
                out.del(&key);
            } else {
                out.put(&key, record.to_vec());
            }
            Ok(())
        }
    }

    const WORDS: &[&str] = &[
        "dragon", "drake", "drama", "dream", "red", "blue", "castle", "cast", "sword", "song", "silver",
        "night", "knight", "river", "rivet", "stone", "storm", "story", "a", "the",
    ];

    fn text(rng: &mut Rng, most: u64) -> Vec<u8> {
        let words = 1 + rng.below(most);
        (0..words)
            .map(|_| WORDS[rng.below(WORDS.len() as u64) as usize])
            .collect::<Vec<_>>()
            .join(" ")
            .into_bytes()
    }

    fn open(dir: &Path) -> Engine {
        Engine::open(dir, SMALL, small_pool(None), Arc::new(Docs), &Unlock::Plain).unwrap()
    }

    /// Every document's score for `clauses`, scored one by one with the index's own counts of documents.
    fn brute(view: &View, docs: &BTreeMap<u64, Doc>, clauses: &[Clause], all: bool) -> Vec<Hit> {
        let idx = index();
        let n = idx.documents(view).unwrap();
        let mut out = Vec::new();
        for (&doc, fields) in docs {
            let ft: Vec<FieldText> = fields.iter().map(|(f, t)| (*f, t.as_slice())).collect();
            let (terms, _) = idx.analyse(&ft);
            let mut score = 0.0;
            let mut matched = vec![false; clauses.len()];
            for (term, hits) in &terms {
                for (i, c) in clauses.iter().enumerate() {
                    let hit = if c.prefix { term.starts_with(&c.token) } else { *term == c.token };
                    if hit {
                        let head = idx.posting_prefix(term);
                        let df = view.estimate(&head, Some(&prefix_end(&head))).unwrap().max(1.0);
                        score += idf(df, n.max(df)) * idx.weight(hits);
                        matched[i] = true;
                    }
                }
            }
            if matched.iter().any(|m| *m) && (!all || matched.iter().all(|m| *m)) {
                out.push(Hit { doc, score });
            }
        }
        out.sort_by(|a, b| b.score.total_cmp(&a.score).then(a.doc.cmp(&b.doc)));
        out
    }

    #[test]
    fn a_search_finds_the_best_k_scoring_one_by_one_finds_through_updates_flushes_and_merges() {
        let dir = temp_dir("text");
        let e = open(&dir);
        let mut docs: BTreeMap<u64, Doc> = BTreeMap::new();
        let mut rng = Rng(77);
        for step in 0..400 {
            let doc = rng.below(120);
            let fields: Doc = if rng.below(9) == 0 {
                Vec::new()
            } else {
                let mut f = vec![(0, text(&mut rng, 3))];
                if rng.below(3) > 0 {
                    f.push((1, text(&mut rng, 30)));
                }
                f
            };
            e.commit_wait(vec![encode(doc, &fields)]).unwrap();
            if fields.is_empty() {
                docs.remove(&doc);
            } else {
                docs.insert(doc, fields);
            }
            if step % 50 == 49 {
                e.keyspace().freeze_at(u64::MAX >> 1);
                e.keyspace().wait_flushed().unwrap();
            }
            if step % 20 != 19 {
                continue;
            }
            for _ in 0..6 {
                let q = text(&mut rng, 3);
                let prefix = rng.below(3) == 0;
                let all = rng.below(2) == 0;
                let k = 1 + rng.below(8) as usize;
                let cs: Vec<Clause> = clauses(&q, prefix)
                    .into_iter()
                    .map(|mut c| {
                        if c.prefix {
                            c.token.truncate(2.min(c.token.len()));
                        }
                        c
                    })
                    .collect();
                e.view(|v| {
                    let got = index().search(v, &cs, k, all, |_| true).unwrap();
                    let want = brute(v, &docs, &cs, all);
                    let at = format!("step {step}: {cs:?} k {k} all {all}");
                    assert_eq!(got.len(), want.len().min(k), "{at}: {got:?} against {want:?}");
                    for (g, w) in got.iter().zip(&want) {
                        assert!((g.score - w.score).abs() < 1e-9 * w.score.abs().max(1.0), "{at}: {got:?} against {want:?}");
                    }
                    let odd = index().search(v, &cs, k, all, |d| d % 2 == 1).unwrap();
                    let want_odd: Vec<Hit> = want.iter().filter(|h| h.doc % 2 == 1).take(k).copied().collect();
                    assert_eq!(odd.iter().map(|h| h.doc).collect::<Vec<_>>(), want_odd.iter().map(|h| h.doc).collect::<Vec<_>>(), "{at}: odd documents");
                });
            }
        }
        drop(e);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_document_writes_one_entry_per_term_and_an_edit_only_what_it_changes() {
        let idx = index();
        let body = b"the knight rode out at night to find the silver dragon by the river stone".to_vec();
        let mut out = Out::default();
        idx.update(&mut out, 7, &[], &[(0, b"silver dragon"), (1, &body)]);
        let distinct: std::collections::BTreeSet<String> =
            tokens(b"silver dragon").into_iter().chain(tokens(&body)).collect();
        assert_eq!(out.len(), distinct.len() + 1);
        let n = (30..).find(|&n| length_code(n) == length_code(n + 1)).unwrap();
        let long = b"and the river ran ".repeat(n as usize / 4 + 1);
        let long = tokens(&long)[..n as usize].join(" ").into_bytes();
        let mut edited = long.clone();
        edited.extend_from_slice(b" again");
        let mut out = Out::default();
        idx.update(&mut out, 7, &[(0, b"silver dragon"), (1, &long)], &[(0, b"silver dragon"), (1, &edited)]);
        assert_eq!(out.len(), 2, "the new word's posting and the lengths");
        let mut out = Out::default();
        idx.update(&mut out, 7, &[(0, b"silver dragon"), (1, &body)], &[]);
        assert_eq!(out.len(), distinct.len() + 1);
    }

    #[test]
    fn a_top_k_query_passes_over_blocks_that_cant_reach_its_best() {
        let dir = temp_dir("text-prune");
        let e = open(&dir);
        let filler = b"common ".to_vec().into_iter().chain(b"word ".repeat(60)).collect::<Vec<u8>>();
        let mut batch = Vec::new();
        for doc in 0..6000u64 {
            let fields: Doc = if [100, 200, 300].contains(&doc) {
                vec![(0, b"common".to_vec())]
            } else {
                vec![(1, filler.clone())]
            };
            batch.push(encode(doc, &fields));
        }
        e.commit_wait(batch).unwrap();
        e.keyspace().freeze_at(u64::MAX >> 1);
        e.keyspace().wait_flushed().unwrap();
        e.keyspace().wait_merged();
        let cs = clauses(b"common", false);
        let before = e.keyspace().stats().blocks;
        let got = e.view(|v| index().search(v, &cs, 3, false, |_| true)).unwrap();
        let read = e.keyspace().stats().blocks - before;
        assert_eq!(got.iter().map(|h| h.doc).collect::<Vec<_>>(), vec![100, 200, 300]);
        let head = index().posting_prefix("common");
        let all = e.view(|v| {
            let before = e.keyspace().stats().blocks;
            let n = v.scan(&head, Some(&prefix_end(&head)), usize::MAX).unwrap().len();
            (n, e.keyspace().stats().blocks - before)
        });
        assert_eq!(all.0, 6000);
        assert!(read * 4 < all.1, "the query read {read} blocks; reading every posting reads {}", all.1);
        drop(e);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
