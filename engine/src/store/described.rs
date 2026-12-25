//! Messages the user gave a name, picture, tags or favorite mark, so that the nearest above a state is found without
//! reading its line.

use super::StoreError;
use super::derive::{Out, View};
use super::kinds::key;
use super::{sessions, state};
use crate::keyspace::val::get_u64;
use crate::log::format::FieldRef;

/// The value of a message that holds them, '' for none; `META.described` in src/chat-codec.js
pub const DESCRIBED: u64 = 26;

/// (history, m)
const DESCRIBED_IN: u64 = 277;

/// `now`: the value's JSON, None once it is gone
pub fn value_written(view: &View, out: &mut Out, m: u64, f: &FieldRef, now: Option<&[u8]>) -> Result<(), StoreError> {
    if *f == FieldRef::Code(DESCRIBED) {
        let k = key::ids(DESCRIBED_IN, sessions::tree_of(view, m)?, m);
        match now {
            Some(json) if !json.is_empty() => out.put(k, Vec::new()),
            _ => out.del(k),
        }
    }
    Ok(())
}

pub fn message_deleted(out: &mut Out, m: u64, tree: u64) {
    out.del(key::ids(DESCRIBED_IN, tree, m));
}

/// Those at `at` and above it, nearest first.
pub fn above(view: &View, tree: u64, at: u64) -> Result<Vec<u64>, StoreError> {
    let p = key::id(DESCRIBED_IN, tree);
    let mut all = Vec::new();
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        all.push(get_u64(&k, &mut p.len()).ok_or_else(|| StoreError::Entry("bad described message key".into()))?);
    }
    let mut line: Vec<(usize, u64)> = state::on_line(view, tree, Some(at), all.into_iter())?.into_iter().map(|(m, far)| (far, m)).collect();
    line.sort_unstable();
    Ok(line.into_iter().map(|(_, m)| m).collect())
}
