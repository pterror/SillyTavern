#[cfg(test)]
use std::collections::HashMap;

use super::{FIELD_BITS, LENGTH_BITS, Scope, length_block};
use crate::keyspace::val::{get_u64, map_pairs};
use crate::log::format::{get_uvarint, put_uvarint};
use crate::store::StoreError;
use crate::store::derive::{Out, View};
use crate::store::kinds::{key, search_texts};

/// Modes as stored. Without a stored one, pairs are off.
pub const INDEXING: u64 = 4;
pub const INDEXED: u64 = 5;

pub const SEPARATOR: char = '\u{1}';

pub const SLICE_BLOCKS: usize = if cfg!(test) { 4 } else { 256 };

pub fn term(a: &str, b: &str) -> String {
    format!("{a}{SEPARATOR}{b}")
}

pub fn is_pair(term: &str) -> bool {
    term.contains(SEPARATOR)
}

/// The mode, 0 if there is none, and how far `INDEXING` is.
pub fn state(view: &View) -> Result<(u64, Vec<u8>), StoreError> {
    let Some(b) = view.get(&key::of(key::SEARCH_PAIRS))? else {
        return Ok((0, Vec::new()));
    };
    let mut at = 0;
    match get_uvarint(&b, &mut at) {
        Ok(mode @ (INDEXING | INDEXED)) => Ok((mode, b[at..].to_vec())),
        _ => Err(StoreError::Entry("pairs state doesn't decode".into())),
    }
}

fn put_state(out: &mut Out, mode: u64, cursor: &[u8]) {
    let mut v = Vec::new();
    put_uvarint(&mut v, mode);
    v.extend_from_slice(cursor);
    out.put(key::of(key::SEARCH_PAIRS), v);
}

fn any_text(view: &View) -> Result<bool, StoreError> {
    let start = key::of(key::SEARCH_LENGTH);
    Ok(!view.scan(&start, &key::prefix_end(&start), 1)?.is_empty())
}

/// Turns pairs on: at once in a store without texts, or else `step` indexes those there are. They can't be turned off.
pub fn turned(view: &View, out: &mut Out, _on: bool) -> Result<(), StoreError> {
    if state(view)?.0 == 0 {
        put_state(out, if any_text(view)? { INDEXING } else { INDEXED }, &[]);
    }
    Ok(())
}

/// Whether a document's pairs are in the index.
pub fn indexed(view: &View, scope: Scope, doc: u64) -> Result<bool, StoreError> {
    let (mode, cursor) = state(view)?;
    Ok(mode == INDEXED || (mode == INDEXING && reached(scope, doc, &cursor)))
}

fn reached(scope: Scope, doc: u64, cursor: &[u8]) -> bool {
    !cursor.is_empty() && length_block(scope, doc >> LENGTH_BITS).as_slice() <= cursor
}

pub fn on(view: &View) -> Result<bool, StoreError> {
    Ok(state(view)?.0 == INDEXED)
}

#[cfg(test)]
pub fn of(items: &[&[u8]]) -> HashMap<String, u64> {
    let mut out = HashMap::new();
    for item in items {
        let toks = super::text::tokens(item);
        for w in toks.windows(2) {
            *out.entry(term(&w[0], &w[1])).or_default() += 1;
        }
    }
    out
}

fn parse_length_key(k: &[u8]) -> Option<(Scope, u64)> {
    let mut at = key::of(key::SEARCH_LENGTH).len();
    let kind = get_u64(k, &mut at)?;
    let owner = get_u64(k, &mut at)?;
    let block = get_u64(k, &mut at)?;
    (at == k.len()).then_some((Scope { kind, owner }, block))
}

pub fn step(view: &View, out: &mut Out) -> Result<bool, StoreError> {
    let (mode, cursor) = state(view)?;
    if mode != INDEXING {
        return Ok(false);
    }
    let start = key::of(key::SEARCH_LENGTH);
    let end = key::prefix_end(&start);
    let from = if cursor.is_empty() {
        start.clone()
    } else {
        let mut c = cursor.clone();
        c.push(0);
        c
    };
    let page = view.scan(&from, &end, SLICE_BLOCKS)?;
    for (k, v) in &page {
        let Some((scope, block)) = parse_length_key(k) else {
            continue;
        };
        let lengths = map_pairs(v)
            .ok_or_else(|| StoreError::Entry("length block doesn't decode".into()))?;
        let mut docs: Vec<(u64, Vec<u32>)> = Vec::new();
        for (s, len) in lengths {
            let field = s & ((1 << FIELD_BITS) - 1);
            if len == 0 || !scope.fields().get(field as usize).is_some_and(|f| f.pairs) {
                continue;
            }
            let doc = block << LENGTH_BITS | u64::from(s >> FIELD_BITS);
            match docs.last_mut() {
                Some((d, fs)) if *d == doc => fs.push(field),
                _ => docs.push((doc, vec![field])),
            }
        }
        for (doc, fields) in docs {
            let texts: Vec<(u32, Vec<Vec<u8>>)> = fields
                .iter()
                .map(|&f| Ok((f, search_texts(view, scope, doc, f)?)))
                .collect::<Result<_, StoreError>>()?;
            let values: Vec<(u32, Vec<&[u8]>)> = texts
                .iter()
                .map(|(f, t)| (*f, t.iter().map(Vec::as_slice).collect()))
                .collect();
            let fields: Vec<(u32, &[&[u8]])> =
                values.iter().map(|(f, v)| (*f, v.as_slice())).collect();
            super::index::pairs_whole(view, out, scope, doc, &fields)?;
        }
    }
    match page.last() {
        Some((k, _)) if page.len() == SLICE_BLOCKS => {
            put_state(out, INDEXING, k);
            Ok(true)
        }
        _ => {
            put_state(out, INDEXED, &[]);
            Ok(false)
        }
    }
}
