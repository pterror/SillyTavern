//! What matching a lorebook against a prompt reads: each entry's keys and conditions, without its text.
use super::StoreError;
use super::chat_query::{Js, field_js};
use super::derive::View;
use super::entry_label::CONTENT;
use super::kinds::{Cur, bytes, key};
use super::library::{self, parse_uvarint};
use super::places::{self, Edge, Place};
use super::{books, history};
use crate::keyspace::val::get_u64;
use crate::log::format::FieldRef;

struct Read {
    place: Place,
    fields: Vec<(FieldRef, Cur)>,
    items: Vec<(u64, u64, u64)>,
}

fn read(view: &View, place: Place) -> Result<Read, StoreError> {
    let bad = || StoreError::Entry("bad item key".into());
    let heads = key::id(key::HEAD, place.entry);
    let mut fields = Vec::new();
    for (k, v) in view.scan(&heads, &key::prefix_end(&heads), usize::MAX)? {
        let f = library::field_after(&k, key::HEAD)?;
        if f != FieldRef::Code(CONTENT) {
            fields.push((f, Cur::parse(&v)?));
        }
    }
    let prefix = key::id(key::ITEM, place.entry);
    let mut items = Vec::new();
    for (k, v) in view.scan(&prefix, &key::prefix_end(&prefix), usize::MAX)? {
        let mut at = prefix.len();
        let list = get_u64(&k, &mut at).ok_or_else(bad)?;
        let position = get_u64(&k, &mut at).ok_or_else(bad)?;
        items.push((list, parse_uvarint(&v)?, position));
    }
    Ok(Read { place, fields, items })
}

/// The record holding all of the value, unless edits were made to it since.
fn whole(cur: &Cur) -> Option<u64> {
    match cur {
        Cur::Text(h) | Cur::Json(h) => (h.edits() == 0).then_some(h.full.pos),
        Cur::Whole(_) => None,
    }
}

/// The entries of `book` in list order after `after`.
pub fn matching(view: &View, book: u64, after: Option<Edge>, limit: usize) -> Result<Js, StoreError> {
    if books::in_bin(view, book)? {
        return Ok(Js::Obj(vec![("entries", Js::Arr(Vec::new())), ("more", Js::Bool(false))]));
    }
    let (listed, more) = places::listed_after(view, book, after, limit)?;
    let reads = listed.into_iter().map(|p| read(view, p)).collect::<Result<Vec<_>, _>>()?;
    let positions: Vec<u64> =
        reads.iter().flat_map(|r| r.fields.iter().filter_map(|(_, cur)| whole(cur))).collect();
    let mut records = view.records(&positions)?.into_iter();
    let mut rows = Vec::with_capacity(reads.len());
    for Read { place, fields, items } in reads {
        let mut values = Vec::with_capacity(fields.len());
        for (f, cur) in fields {
            let (json, value) = match whole(&cur) {
                Some(_) => {
                    let record = records.next().expect("a record per whole value");
                    (matches!(cur, Cur::Json(_)), bytes(&record, 2).to_vec())
                }
                None => history::value_of(view, place.entry, &f, &cur)?,
            };
            values.push(Js::Obj(vec![
                ("field", field_js(&f)),
                (if json { "json" } else { "text" }, Js::Text(value)),
            ]));
        }
        let items = items
            .into_iter()
            .map(|(list, item, position)| {
                Js::Obj(vec![
                    ("list", Js::Num(list as f64)),
                    ("item", Js::Num(item as f64)),
                    ("position", Js::Num(position as f64)),
                ])
            })
            .collect();
        let mut o = vec![("place", Js::Big(place.id))];
        o.extend(place.js());
        o.extend([("values", Js::Arr(values)), ("items", Js::Arr(items))]);
        rows.push(Js::Obj(o));
    }
    Ok(Js::Obj(vec![("entries", Js::Arr(rows)), ("more", Js::Bool(more))]))
}
