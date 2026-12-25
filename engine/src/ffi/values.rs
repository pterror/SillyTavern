//! What reads give, as JavaScript values. Ids, positions and versions are BigInts; everything else counted is a number.

use super::args::slot_names;
use crate::ecc::repaired::{DamagedFile, RepairedFile};
use crate::log::format::{FieldRef, Record, Value};
use crate::search::query::Found;
use crate::store::books::{BookWithEntries, PlacedEntry};
use crate::store::bulk::LoadStats;
use crate::store::chat_query::Js;
use crate::store::damage::{BatchItem, damaged_js};
use crate::store::{Store, StoreError, TagState, TagStatus, library_query, library_search, tags};

pub fn num(n: u64) -> Js {
    Js::Num(n as f64)
}

pub fn big(v: Option<u64>) -> Js {
    v.map_or(Js::Null, Js::Big)
}

pub fn bigs(v: Vec<u64>) -> Js {
    Js::Arr(v.into_iter().map(Js::Big).collect())
}

pub fn text(v: Option<Vec<u8>>) -> Js {
    v.map_or(Js::Null, Js::Text)
}

fn nums(v: Vec<f64>) -> Js {
    Js::Arr(v.into_iter().map(Js::Num).collect())
}

fn name(s: &str) -> Js {
    Js::Text(s.as_bytes().to_vec())
}

pub fn arr<T>(items: impl IntoIterator<Item = T>, each: impl FnMut(T) -> Js) -> Js {
    Js::Arr(items.into_iter().map(each).collect())
}

fn field(f: FieldRef) -> Js {
    match f {
        FieldRef::Code(c) => num(c),
        FieldRef::Key(k) => Js::Text(k),
    }
}

pub fn conflict(stale: &crate::store::basis::Stale) -> Js {
    Js::Obj(vec![
        ("conflict", name(&stale.to_string())),
        ("of", name(&format!("{:?}", stale.basis.of))),
        ("basis", big(stale.basis.version)),
        ("now", big(stale.now)),
    ])
}

/// `unverified`: the record is in a log file that failed its first full check.
pub fn record(position: u64, rec: Record, unverified: bool) -> Js {
    let mut o = vec![("kind", name(rec.kind.name)), ("position", Js::Big(position))];
    if unverified {
        o.push(("unverified", Js::Bool(true)));
    }
    for (slot, value) in rec.kind.slots.iter().zip(rec.values) {
        o.push(match value {
            Value::Absent => continue,
            Value::Sel(i, n) => (slot_names(slot)[usize::from(i)], Js::Big(n)),
            Value::Bit(b) => (slot.name, Js::Bool(b)),
            Value::UInt(n) => (slot.name, num(n)),
            Value::Int(n) | Value::Time(n) => (slot.name, Js::Num(n as f64)),
            Value::F64(n) => (slot.name, Js::Num(n)),
            Value::Id(n) => (slot.name, Js::Big(n)),
            Value::Field(f) => (slot.name, field(f)),
            Value::Text(t) => (slot.name, Js::Text(t)),
            Value::Bytes(b) => (slot.name, Js::Bytes(b)),
        });
    }
    Js::Obj(o)
}

fn state(st: TagState) -> Js {
    name(match st {
        TagState::Live => "live",
        TagState::Undefined => "undefined",
        TagState::Deleted => "deleted",
    })
}

/// Marks an object read from a log file that failed its first full check.
fn marked(v: Js, unverified: bool) -> Js {
    match v {
        Js::Obj(mut o) if unverified => {
            o.push(("unverified", Js::Bool(true)));
            Js::Obj(o)
        }
        v => v,
    }
}

/// See `crate::store::damage::each_js`.
fn item<T>(item: BatchItem<T>, js: impl Fn(T) -> Js) -> Js {
    match item {
        BatchItem::Read(v) => js(v),
        BatchItem::Unverified(v) => marked(js(v), true),
        BatchItem::Damaged { id, file, offset } => damaged_js(id, file, offset),
    }
}

pub fn library_keys(keys: Vec<BatchItem<Option<(u64, Vec<u8>)>>>) -> Js {
    arr(keys, |e| match e.existing() {
        None => Js::Null,
        Some(e) => item(e, |(t, k)| Js::Obj(vec![("type", num(t)), ("key", Js::Text(k))])),
    })
}

pub fn of_type((entities, more): (Vec<(Vec<u8>, u64)>, bool)) -> Js {
    let entities = arr(entities, |(k, e)| Js::Obj(vec![("key", Js::Text(k)), ("id", Js::Big(e))]));
    Js::Obj(vec![("entities", entities), ("more", Js::Bool(more))])
}

pub fn tag_assignments((entries, next): (Vec<(u64, Vec<u64>)>, Option<u64>)) -> Js {
    let entries = arr(entries, |(e, tags)| Js::Obj(vec![("entity", Js::Big(e)), ("tags", bigs(tags))]));
    let mut o = vec![("entries", entries)];
    o.extend(next.map(|n| ("next", Js::Big(n))));
    Js::Obj(o)
}

fn status(first: (&'static str, Js), st: TagStatus) -> Js {
    let mut o = vec![first, ("state", state(st.state))];
    o.extend(st.into.map(|i| ("into", Js::Text(i))));
    Js::Obj(o)
}

pub fn tag_keys(keys: Vec<Option<(Vec<u8>, TagStatus)>>) -> Js {
    arr(keys, |e| e.map_or(Js::Null, |(k, st)| status(("key", Js::Text(k)), st)))
}

pub fn tag_statuses(statuses: Vec<Option<TagStatus>>) -> Js {
    arr(statuses, |st| st.map_or(Js::Null, |st| status(("id", Js::Big(st.id)), st)))
}

pub fn tag_page(p: tags::Page) -> Js {
    let mut o = vec![("ids", bigs(p.ids)), ("more", Js::Bool(p.more))];
    o.extend(p.cursor.map(|c| ("cursor", Js::Bytes(c))));
    Js::Obj(o)
}

pub fn tag_queue((entries, more): (Vec<tags::Queued>, bool)) -> Js {
    let entries = arr(entries, |e| {
        let mut o = vec![("seq", num(e.seq)), ("tag", Js::Big(e.tag)), ("after", Js::Bool(e.after))];
        o.extend(e.anchor.map(|a| ("anchor", Js::Big(a))));
        o.extend(e.value.map(|v| ("value", Js::Text(v))));
        Js::Obj(o)
    });
    Js::Obj(vec![("entries", entries), ("more", Js::Bool(more))])
}

pub fn tag_pass(st: tags::PassStatus) -> Js {
    let mut o = vec![("pass", num(st.pass))];
    o.extend(st.mode.map(|m| ("mode", num(m))));
    o.extend(st.phase.map(|p| ("phase", num(p))));
    o.extend(st.n.map(|n| ("n", num(n))));
    o.extend(st.after.map(|a| ("after", Js::Bytes(a))));
    o.extend([("stamped", Js::Num(st.stamped as f64)), ("live", Js::Num(st.live as f64))]);
    Js::Obj(o)
}

pub fn tag_counts(counts: Vec<(i64, bool)>) -> Js {
    arr(counts, |(count, approximate)| {
        Js::Obj(vec![("count", Js::Num(count as f64)), ("approximate", Js::Bool(approximate))])
    })
}

pub fn tag_unused((count, ids): (u64, Vec<u64>)) -> Js {
    Js::Obj(vec![("count", num(count)), ("ids", bigs(ids))])
}

pub fn tag_feed((entries, more, end): (Vec<(u64, u64)>, bool, u64)) -> Js {
    let entries = arr(entries, |(pos, id)| Js::Obj(vec![("pos", Js::Big(pos)), ("id", Js::Big(id))]));
    Js::Obj(vec![("entries", entries), ("more", Js::Bool(more)), ("end", Js::Big(end))])
}

pub fn library_searched(p: library_search::Searched) -> Js {
    use library_search::Resume;
    let mut o = vec![
        ("ids", bigs(p.ids)),
        ("scores", nums(p.scores)),
        ("total", num(p.total)),
        ("totalExact", Js::Bool(p.total_exact)),
        ("more", Js::Bool(p.more)),
    ];
    o.extend(p.cursor.map(|c| ("cursor", Js::Bytes(c))));
    if let Some(next) = p.next {
        let mut n = match next {
            Resume::Score(score, doc) => vec![("score", Js::Num(score)), ("doc", Js::Big(doc))],
            Resume::Tied(score, cursor) => vec![("tied", Js::Num(score)), ("cursor", Js::Bytes(cursor))],
            Resume::Below(score) => vec![("below", Js::Num(score))],
        };
        n.extend(p.weights.map(|w| ("weights", nums(w))));
        o.push(("next", Js::Obj(n)));
    }
    Js::Obj(o)
}

pub fn library_page(p: library_query::Page) -> Js {
    let mut o = vec![("ids", bigs(p.ids))];
    o.extend(p.total.map(|t| ("total", num(t))));
    o.extend([("totalExact", Js::Bool(p.total_exact)), ("more", Js::Bool(p.more))]);
    o.extend(p.cursor.map(|c| ("cursor", Js::Bytes(c))));
    Js::Obj(o)
}

pub fn entity(e: library_query::Entity) -> Js {
    let values = arr(e.values, |(f, v)| {
        Js::Obj(vec![
            ("field", field(f)),
            match v {
                library_query::Stored::Text(t) => ("text", Js::Text(t)),
                library_query::Stored::Json(j) => ("json", Js::Text(j)),
            },
        ])
    });
    let items = arr(e.items, |(list, item, position)| {
        Js::Obj(vec![("list", num(list)), ("item", num(item)), ("position", num(position))])
    });
    let mut o = vec![
        ("id", Js::Big(e.id)),
        ("type", num(e.kind)),
        ("key", Js::Text(e.key)),
        ("added", Js::Num(e.added)),
        ("version", Js::Big(e.version)),
        ("fav", Js::Bool(e.fav)),
        ("tags", bigs(e.tags)),
        ("values", values),
        ("items", items),
    ];
    o.extend(e.data_size.map(|n| ("dataSize", num(n))));
    o.extend(e.create_ms.map(|ms| ("createMs", Js::Num(ms))));
    o.push(("hashes", arr(e.hashes, |(which, h)| Js::Obj(vec![("which", num(which)), ("hash", Js::Bytes(h))]))));
    if e.binned {
        o.push(("binned", Js::Bool(true)));
    }
    o.extend(e.tag_order.map(|order| ("tagOrder", order.map_or(Js::Null, Js::Num))));
    if let Some((book, name, version)) = e.link {
        o.push((
            "link",
            Js::Obj(vec![("book", Js::Big(book)), ("name", name.map_or(Js::Null, Js::Text)),("version", Js::Big(version))]),
        ));
    }
    Js::Obj(o)
}

fn opt_entity(e: Option<library_query::Entity>) -> Js {
    e.map_or(Js::Null, entity)
}

pub fn entities(items: Vec<BatchItem<Option<library_query::Entity>>>) -> Js {
    arr(items, |e| e.existing().map_or(Js::Null, |e| item(e, entity)))
}

fn placed(entries: Vec<PlacedEntry>) -> Js {
    arr(entries, |PlacedEntry { place, entry, relations }| {
        let mut o = vec![("place", Js::Big(place.id))];
        o.extend(place.js());
        o.push(("entity", item(entry, entity)));
        o.extend(relations.map(|json| ("relations", Js::Text(json))));
        Js::Obj(o)
    })
}

pub fn card(character: Option<library_query::Entity>, book: Option<BookWithEntries>) -> Js {
    let (book, entries, orders) =
        book.map_or((None, Vec::new(), Js::Arr(Vec::new())), |b| (b.entity, b.entries, b.relation_orders));
    Js::Obj(vec![
        ("character", opt_entity(character)),
        ("book", opt_entity(book)),
        ("entries", placed(entries)),
        ("relationOrders", orders),
    ])
}

pub fn book_with_entries(b: BookWithEntries) -> Js {
    Js::Obj(vec![("id", Js::Big(b.id)), ("entity", opt_entity(b.entity)), ("entries", placed(b.entries)), ("relationOrders", b.relation_orders)])
}

pub fn found(f: Found) -> Js {
    let next = f.hits.last().filter(|_| f.more).map(|h| (h.rank, h.doc));
    let hits = arr(f.hits, |h| Js::Obj(vec![("doc", Js::Big(h.doc)), ("score", Js::Num(h.score))]));
    let mut o = vec![
        ("hits", hits),
        ("total", num(f.total)),
        ("totalExact", Js::Bool(f.total_exact)),
        ("pageExact", Js::Bool(f.page_exact)),
        ("more", Js::Bool(f.more)),
    ];
    if let Some((score, doc)) = next {
        let mut n = vec![("score", Js::Num(score)), ("doc", Js::Big(doc))];
        n.extend(f.weights.map(|w| ("weights", nums(w))));
        o.push(("next", Js::Obj(n)));
    }
    Js::Obj(o)
}

/// Rows of a list: kind, message, split, leaves, bookmark and key.
fn list_items(items: Vec<crate::store::chat_search::Item>) -> Js {
    use crate::store::recent_history::{Entry, Listed};
    arr(items, |h| {
        let (kind, split, leaves) = match h.listed {
            Listed::Tip(Entry::At { .. }) => ("at", None, 0.0),
            Listed::Tip(Entry::Group { split, leaves, .. }) => ("group", split, leaves as f64),
            Listed::Bookmark { .. } => ("bookmark", None, 0.0),
        };
        Js::Obj(vec![
            ("kind", name(kind)),
            ("message", big(h.at())),
            ("split", big(split)),
            ("leaves", Js::Num(leaves)),
            ("bookmark", big(h.bookmark)),
            ("key", row_key(h.listed.key())),
        ])
    })
}

fn row_key((a, k, x): (u64, u64, u64)) -> Js {
    bigs(vec![a, k, x])
}

pub fn found_in_list(p: crate::store::chat_search::ListPage) -> Js {
    let mut o = vec![
        ("hits", list_items(p.hits)),
        ("scanned", list_items(p.scanned)),
        ("more", Js::Bool(p.more)),
        ("exact", Js::Bool(p.exact)),
    ];
    o.extend(p.scan.map(|c| ("scan", Js::Big(c))));
    o.extend(p.next.map(|k| ("next", row_key(k))));
    Js::Obj(o)
}

pub fn found_messages(m: crate::store::chat_search::Messages) -> Js {
    let hits = arr(m.hits, |(message, score)| Js::Obj(vec![("message", Js::Big(message)), ("score", Js::Num(score))]));
    let mut o = vec![
        ("hits", hits),
        ("scanned", bigs(m.scanned)),
        ("more", Js::Bool(m.more)),
        ("total", num(m.total)),
        ("totalExact", Js::Bool(m.total_exact)),
    ];
    if let Some((score, doc)) = m.next {
        let mut n = vec![("score", Js::Num(score)), ("doc", Js::Big(doc))];
        n.extend(m.weights.map(|w| ("weights", nums(w))));
        o.push(("next", Js::Obj(n)));
    }
    o.extend(m.scan.map(|c| ("scan", Js::Big(c))));
    Js::Obj(o)
}

pub fn stats(store: &Store) -> Js {
    let s = store.stats();
    let offsets = |o: Vec<u64>| arr(o, num);
    let damaged = |files: Vec<DamagedFile>| arr(files, |d| {
        let mut o = vec![("file", Js::Text(d.file.into_bytes()))];
        o.extend(d.records.map(|n| ("records", num(n))));
        o.extend([("atLeast", Js::Bool(d.at_least)), ("offsets", offsets(d.offsets))]);
        Js::Obj(o)
    });
    let repaired = |files: Vec<RepairedFile>| arr(files, |r| {
        Js::Obj(vec![
            ("file", Js::Text(r.file.into_bytes())),
            ("blocks", num(r.blocks)),
            ("offsets", offsets(r.offsets)),
            ("written", Js::Bool(r.written)),
        ])
    });
    Js::Obj(vec![
        ("logRounds", num(s.log_rounds)),
        ("logBytes", num(s.log_bytes)),
        ("runs", num(s.ks.runs)),
        ("runBytes", num(s.ks.run_bytes)),
        ("flushes", num(s.ks.flushes)),
        ("merges", num(s.ks.merges)),
        ("flushBytes", num(s.ks.flush_bytes)),
        ("mergeBytes", num(s.ks.merge_bytes)),
        ("replayBytes", num(s.replay_bytes)),
        ("replayMs", Js::Num(s.replay_micros as f64 / 1000.0)),
        ("cleanedFiles", num(s.cleaned_files)),
        ("relocatedBytes", num(s.relocated_bytes)),
        ("removedBytes", num(s.removed_bytes)),
        ("damagedLogFiles", damaged(store.damaged_log_files())),
        ("repairedLogFiles", repaired(store.repaired_log_files())),
        ("damagedRunFiles", damaged(store.damaged_run_files())),
        ("repairedRunFiles", repaired(store.repaired_run_files())),
        ("failedSteps", arr(store.failed_steps(), |f| {
            Js::Obj(vec![("what", Js::Text(f.what.into_bytes())), ("why", Js::Text(f.why.into_bytes()))])
        })),
    ])
}

pub fn load_stats(s: LoadStats) -> Js {
    let ms = |us: u64| Js::Num(us as f64 / 1000.0);
    Js::Obj(vec![
        ("records", num(s.records)),
        ("logBytes", num(s.log_bytes)),
        ("layoutMs", ms(s.layout_micros)),
        ("deriveWaitMs", ms(s.derive_wait_micros)),
        ("deriveMs", ms(s.derive_micros)),
        ("spillMs", ms(s.spill_micros)),
        ("budgetBytes", num(s.budget_bytes)),
        ("peakBytes", num(s.peak_bytes)),
        ("peakResidentBytes", num(s.peak_resident_bytes)),
        ("revisits", num(s.revisits)),
        ("spills", num(s.spills)),
        ("spillBytes", num(s.spill_bytes)),
        ("memoryRuns", num(s.memory_runs)),
        ("mergeMs", ms(s.merge_micros)),
        ("runBytes", num(s.run_bytes)),
        ("runEntries", num(s.run_entries)),
        ("numbersMs", ms(s.numbers_micros)),
        ("numberEntries", num(s.number_entries)),
        ("installMs", ms(s.install_micros)),
        ("totalMs", ms(s.total_micros)),
    ])
}

/// The message JavaScript's error gets, and whether the store refused what it was asked.
pub fn error(e: StoreError) -> (bool, String) {
    match e {
        StoreError::Rejected(why) => (true, why),
        e => (false, e.to_string()),
    }
}
