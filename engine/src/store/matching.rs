//! What matching a lorebook against a prompt reads: each entry's keys and conditions, without its text.
use super::StoreError;
use super::chat_query::{Js, field_js};
use super::derive::View;
use super::kinds::{key, text_value};
use super::library::parse_uvarint;
use super::places::{self, Edge};
use super::{bin, book_stats, history};
use crate::keyspace::val::get_u64;
use crate::log::format::FieldRef;

/// The order of an entry's keys and of its other lists.
fn items(view: &View, entry: u64) -> Result<Vec<Js>, StoreError> {
    let bad = || StoreError::Entry("bad item key".into());
    let prefix = key::id(key::ITEM, entry);
    let mut out = Vec::new();
    for (k, v) in view.scan(&prefix, &key::prefix_end(&prefix), usize::MAX)? {
        let mut at = prefix.len();
        let list = get_u64(&k, &mut at).ok_or_else(bad)?;
        let position = get_u64(&k, &mut at).ok_or_else(bad)?;
        out.push(Js::Obj(vec![
            ("list", Js::Num(list as f64)),
            ("item", Js::Num(parse_uvarint(&v)? as f64)),
            ("position", Js::Num(position as f64)),
        ]));
    }
    Ok(out)
}

fn values(
    view: &View,
    entry: u64,
    found: Vec<(FieldRef, bool, Option<Vec<u8>>)>,
) -> Result<Vec<Js>, StoreError> {
    let mut out = Vec::new();
    for (f, json, value) in found {
        let value = match value {
            Some(v) => v,
            None if json => history::json_value(view, entry, &f)?.unwrap_or_default(),
            None => text_value(view, entry, &f)?.unwrap_or_default(),
        };
        out.push(Js::Obj(vec![
            ("field", field_js(&f)),
            (if json { "json" } else { "text" }, Js::Text(value)),
        ]));
    }
    Ok(out)
}

/// The entries of `book` in list order after `after`.
pub fn matching(view: &View, book: u64, after: Option<Edge>, limit: usize) -> Result<Js, StoreError> {
    if bin::is_hidden(view, book)? {
        return Ok(Js::Obj(vec![("entries", Js::Arr(Vec::new())), ("more", Js::Bool(false))]));
    }
    let (listed, more) = places::listed_after(view, book, after, limit)?;
    let mut rows = Vec::with_capacity(listed.len());
    for place in listed {
        let mut o = vec![("place", Js::Big(place.id))];
        o.extend(place.js());
        let found = book_stats::values_to_match(view, place.entry)?;
        o.push(("decorators", if found.decorators.is_empty() { Js::Null } else { Js::Text(found.decorators) }));
        o.push(("values", Js::Arr(values(view, place.entry, found.values)?)));
        o.push(("items", Js::Arr(items(view, place.entry)?)));
        rows.push(Js::Obj(o));
    }
    Ok(Js::Obj(vec![("entries", Js::Arr(rows)), ("more", Js::Bool(more))]))
}
