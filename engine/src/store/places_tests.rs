use std::collections::{BTreeMap, BTreeSet};
use std::fs;

use super::basis::{self, Based, Basis};
use super::bin::{self, Thing};
use super::bin_tests::{Rng, SMALL, assert_same, binned, check_faults, emptied, entries, pool, restored, settle, temp_dir};
use super::books::{self, BOOK, ENTRY, PLACE};
use super::chat_query::Js;
use super::entry_label::{CONTENT, names_field};
use super::history;
use super::books_tests::{link, unlink};
use super::library::{self, CHARACTER, ITEM_BASE, LISTS};
use super::matching::matching;
use super::place_records::{create, hist_set, next_change, place_value};
use super::order::{self, List, Where};
use super::places;
use super::references;
use super::relations::{self, relations_field};
use super::relations_tests::{IN, OWES, rec, relation_place, strong, text};
use super::*;
use crate::keyspace::val::get_u64;
use crate::log::format::{FieldRef, Record, Value};
use crate::search::Scope;
use crate::search::query::{Clause, Limits, Order, Query};

const WORDS: [&str; 6] = ["river", "tower", "guard", "winter", "harbor", "copper"];
const TITLE: u64 = 103;
const PROBABILITY: u64 = 123;
const SORT_ORDER: u64 = 110;

#[derive(Clone, Default)]
struct EntryNow {
    title: Option<String>,
    content: Option<String>,
    order: Option<u64>,
    probability: Option<u64>,
    keys: [Option<String>; 3],
    names: Option<String>,
    binned: bool,
}

#[derive(Clone)]
struct PlaceNow {
    book: u64,
    uid: u64,
    entry: u64,
    position: u64,
    index: Option<u64>,
    relations: BTreeSet<(u64, u64)>,
    /// Whether `relations` was ever written: a place without relations stores an empty value or none.
    related: bool,
    out: bool,
}

impl PlaceNow {
    fn value(&self, id: u64) -> Record {
        place_value(id, self.entry, self.position, self.index.map(|x| x as f64))
    }

    fn relations_value(&self, id: u64) -> Record {
        let all: Vec<(u64, u64)> = self.relations.iter().copied().collect();
        hist_set(id, relations_field(), true, &strong(&all))
    }

    fn key(&self) -> String {
        format!("{}:{}", self.book, self.uid)
    }
}

/// What a store should hold, and random commits that bring it there.
struct Model {
    rng: Rng,
    books: BTreeMap<u64, bool>,
    entries: BTreeMap<u64, EntryNow>,
    places: BTreeMap<u64, PlaceNow>,
    /// The sources of the relations of a kind to a target, gone ones too.
    lists: BTreeMap<(u64, u64), Vec<u64>>,
    next: u64,
}

fn code(c: u64) -> FieldRef {
    FieldRef::Code(c)
}

fn key_field(item: usize) -> FieldRef {
    code(ITEM_BASE + item as u64 * LISTS)
}

fn put_key(entry: u64, item: usize) -> Record {
    let id = |n: u64| Value::UInt(n);
    let values = vec![
        Value::Id(entry), id(0), id(item as u64), id(item as u64), Value::Id(next_change()), Value::Time(0), Value::Absent, Value::Absent,
    ];
    rec("histPlace", values)
}

fn book_records(book: u64) -> Vec<Record> {
    vec![
        create(book, BOOK, &format!("book{book}")),
        hist_set(book, relations::relation_kind_field(IN), false, "in"),
        hist_set(book, relations::relation_kind_field(OWES), false, "owes"),
    ]
}

fn create_entry(entry: u64) -> Record {
    create(entry, ENTRY, &entry.to_string())
}

fn take_out(place: u64) -> Record {
    let values = vec![Value::Id(place), Value::Id(next_change()), Value::Time(0), Value::Absent, Value::Absent];
    rec("histEntityDelete", values)
}

fn put_back(place: u64, key: &str) -> Record {
    let values = vec![
        Value::Id(place), Value::UInt(PLACE), text(key), Value::F64(0.0), Value::Id(next_change()), Value::Time(0), Value::Absent, Value::Absent,
    ];
    rec("histRestore", values)
}

fn copy_with_room(from: u64, to: u64, changes: u64) -> Record {
    let first = next_change();
    for _ in 1..changes {
        next_change();
    }
    rec("entryCopy", vec![Value::Id(to), Value::Id(from), Value::Id(first), Value::UInt(changes)])
}

fn copy_of(from: u64, to: u64) -> Record {
    copy_with_room(from, to, 200)
}

fn erase(entity: u64) -> Record {
    rec("entityDelete", vec![Value::Id(entity)])
}

fn bin_entity(e: u64) -> Record {
    binned(Thing::Entity(e), None, 0)
}

impl EntryNow {
    fn values(&self, entry: u64) -> Vec<Record> {
        let mut out = Vec::new();
        let texts = [(TITLE, &self.title), (CONTENT, &self.content)];
        out.extend(texts.iter().filter_map(|(c, t)| Some(hist_set(entry, code(*c), false, t.as_ref()?))));
        let numbers = [(SORT_ORDER, self.order), (PROBABILITY, self.probability)];
        out.extend(numbers.iter().filter_map(|(c, n)| Some(hist_set(entry, code(*c), true, &(*n)?.to_string()))));
        for (item, k) in self.keys.iter().enumerate() {
            if let Some(k) = k {
                out.extend([hist_set(entry, key_field(item), false, k), put_key(entry, item)]);
            }
        }
        out.extend(self.names.as_ref().map(|n| hist_set(entry, names_field(), true, n)));
        out
    }

    fn texts(&self) -> impl Iterator<Item = &String> {
        self.title.iter().chain(&self.content).chain(self.keys.iter().flatten())
    }
}

impl Model {
    fn new(seed: u64) -> Model {
        Model { rng: Rng(seed), books: BTreeMap::new(), entries: BTreeMap::new(), places: BTreeMap::new(), lists: BTreeMap::new(), next: 10 }
    }

    fn id(&mut self) -> u64 {
        self.next += 1;
        self.next
    }

    fn pick<T: Copy>(&mut self, from: &[T]) -> Option<T> {
        (!from.is_empty()).then(|| from[self.rng.below(from.len() as u64) as usize])
    }

    fn words(&mut self) -> String {
        let n = 1 + self.rng.below(5);
        (0..n).map(|_| WORDS[self.rng.below(6) as usize]).collect::<Vec<_>>().join(" ")
    }

    fn counts(&self, place: &PlaceNow) -> bool {
        !place.out && !self.entries[&place.entry].binned
    }

    /// Places that count, in lorebooks that aren't in the bin.
    fn open(&self) -> Vec<u64> {
        let open = |p: &PlaceNow| self.counts(p) && !self.books[&p.book];
        self.places.iter().filter(|(_, p)| open(p)).map(|(id, _)| *id).collect()
    }

    fn open_books(&self) -> Vec<u64> {
        self.books.iter().filter(|(_, binned)| !**binned).map(|(b, _)| *b).collect()
    }

    fn is_in(&self, entry: u64, book: u64) -> bool {
        self.places.values().any(|p| p.entry == entry && p.book == book && !p.out)
    }

    /// Whether an open lorebook other than that of `but` holds `entry`.
    fn held_without(&self, entry: u64, but: u64) -> bool {
        self.places.iter().any(|(id, p)| *id != but && p.entry == entry && !p.out && !self.books[&p.book])
    }

    fn put(&mut self, entry: u64, book: u64) -> [Record; 2] {
        let id = self.id();
        let index = self.rng.below(3).checked_sub(1).map(|_| self.rng.below(50));
        let place = PlaceNow {
            book,
            uid: id,
            entry,
            position: self.rng.below(8),
            index,
            relations: BTreeSet::new(),
            related: false,
            out: false,
        };
        let made = [place.value(id), create(id, PLACE, &place.key())];
        self.places.insert(id, place);
        made
    }

    /// A change to one value of `entry`, whether or not it is in the bin.
    fn edit(&mut self, entry: u64) -> Vec<Record> {
        let was = self.entries[&entry].clone();
        let mut now = was.clone();
        let word = |m: &mut Model| Some(WORDS[m.rng.below(4) as usize].to_string());
        match self.rng.below(7) {
            0 => now.title = Some(self.words()),
            1 => now.content = Some(self.words()),
            2 => now.order = Some(self.rng.below(5)),
            3 => now.probability = Some(self.rng.below(5)),
            4 | 5 => {
                let item = self.rng.below(3) as usize;
                now.keys[item] = word(self);
                if was.keys[item].is_none() {
                    self.entries.insert(entry, now.clone());
                    let k = now.keys[item].as_ref().unwrap();
                    return vec![hist_set(entry, key_field(item), false, k), put_key(entry, item)];
                }
            }
            _ => now.names = Some(format!("[\"{}\"]", WORDS[self.rng.below(4) as usize])),
        }
        let same = was.values(entry);
        let value = |r: &Record| (format!("{:?}", r.values[1]), format!("{:?}", r.values[2]));
        let before: BTreeSet<_> = same.iter().filter(|r| r.kind.name == "histSet").map(value).collect();
        let changed = now.values(entry).into_iter().filter(|r| r.kind.name == "histSet" && !before.contains(&value(r)));
        let changed = changed.collect();
        self.entries.insert(entry, now);
        changed
    }

    fn step(&mut self) -> Vec<Record> {
        let open = self.open();
        let books = self.open_books();
        let what = self.rng.below(26);
        let place = self.pick(&open);
        match what {
            0 if self.books.len() < 5 => {
                let book = self.id();
                self.books.insert(book, false);
                return book_records(book);
            }
            0..=3 => {
                let Some(book) = self.pick(&books) else { return Vec::new() };
                let entry = self.id();
                self.entries.insert(entry, EntryNow::default());
                let mut out: Vec<Record> = (0..4).flat_map(|_| self.edit(entry)).collect();
                out.push(create_entry(entry));
                out.extend(self.put(entry, book));
                return out;
            }
            4..=6 => {
                let (Some(p), Some(book)) = (place, self.pick(&books)) else { return Vec::new() };
                let entry = self.places[&p].entry;
                if !self.is_in(entry, book) {
                    return self.put(entry, book).to_vec();
                }
            }
            7..=11 => {
                let all: Vec<u64> = self.entries.keys().copied().collect();
                if let Some(entry) = self.pick(&all) {
                    return self.edit(entry);
                }
            }
            _ => {}
        }
        let Some(id) = place else { return Vec::new() };
        let PlaceNow { book, entry, .. } = self.places[&id];
        match what {
            12 | 13 => {
                let (position, index) = (self.rng.below(8), Some(self.rng.below(50)));
                let p = self.places.get_mut(&id).unwrap();
                if (p.position, p.index) != (position, index) {
                    (p.position, p.index) = (position, index);
                    return vec![self.places[&id].value(id)];
                }
            }
            14 | 15 => {
                let near: Vec<u64> =
                    self.places.iter().filter(|(t, p)| p.book == book && **t != id).map(|(t, _)| *t).collect();
                let Some(target) = self.pick(&near) else { return Vec::new() };
                let kind = if self.rng.below(2) == 0 { IN } else { OWES };
                let p = self.places.get_mut(&id).unwrap();
                p.related = true;
                let list = self.lists.entry((kind, target)).or_default();
                if p.relations.remove(&(kind, target)) {
                    list.retain(|source| *source != id);
                } else {
                    list.push(id);
                    p.relations.insert((kind, target));
                }
                return vec![self.places[&id].relations_value(id)];
            }
            16 if self.held_without(entry, id) => {
                self.places.get_mut(&id).unwrap().out = true;
                return vec![take_out(id)];
            }
            17 => {
                let back: Vec<u64> = self
                    .places
                    .iter()
                    .filter(|(_, p)| p.out && !self.books[&p.book] && !self.entries[&p.entry].binned)
                    .filter(|(_, p)| !self.is_in(p.entry, p.book))
                    .map(|(id, _)| *id)
                    .collect();
                if let Some(id) = self.pick(&back) {
                    let uid = self.id();
                    let p = self.places.get_mut(&id).unwrap();
                    (p.out, p.uid) = (false, uid);
                    return vec![put_back(id, &p.key())];
                }
            }
            18 if self.held_without(entry, id) => {
                let copy = self.id();
                self.entries.insert(copy, self.entries[&entry].clone());
                self.places.get_mut(&id).unwrap().entry = copy;
                let mut out = vec![copy_of(entry, copy), self.places[&id].value(id)];
                out.extend(self.edit(copy));
                return out;
            }
            19 => {
                self.entries.get_mut(&entry).unwrap().binned = true;
                return vec![bin_entity(entry)];
            }
            20 => {
                let back: Vec<u64> =
                    self.entries.iter().filter(|(e, x)| x.binned && self.held_without(**e, 0)).map(|(e, _)| *e).collect();
                if let Some(entry) = self.pick(&back) {
                    self.entries.get_mut(&entry).unwrap().binned = false;
                    return vec![restored(Thing::Entity(entry))];
                }
            }
            21 => {
                let all: Vec<(u64, bool)> = self.books.iter().map(|(b, x)| (*b, *x)).collect();
                let (book, binned) = self.pick(&all).unwrap();
                self.books.insert(book, !binned);
                return vec![if binned { restored(Thing::Entity(book)) } else { bin_entity(book) }];
            }
            22 => {
                let gone: Vec<u64> = self.entries.iter().filter(|(_, x)| x.binned).map(|(e, _)| *e).collect();
                if let Some(entry) = self.pick(&gone) {
                    self.places.retain(|_, p| p.entry != entry);
                    self.forget_erased();
                    self.entries.remove(&entry);
                    return vec![emptied(Thing::Entity(entry))];
                }
            }
            23 if self.rng.below(3) == 0 => {
                let gone: Vec<u64> = self.books.iter().filter(|(_, binned)| **binned).map(|(b, _)| *b).collect();
                if let Some(book) = self.pick(&gone) {
                    self.erase_book(book);
                    return vec![emptied(Thing::Entity(book))];
                }
            }
            24 | 25 => {
                let of: Vec<(u64, u64)> = self.places[&id].relations.iter().copied().collect();
                let Some((kind, target)) = self.pick(&of) else { return Vec::new() };
                let list = self.lists.get_mut(&(kind, target)).unwrap();
                list.retain(|source| *source != id);
                let at = self.rng.below(list.len() as u64 + 1) as usize;
                let to = match at {
                    0 => Where::First,
                    _ if at == list.len() => Where::Last,
                    _ => Where::After(list[at - 1]),
                };
                list.insert(at, id);
                return vec![relation_place(id, kind, target, to)];
            }
            _ => {}
        }
        Vec::new()
    }

    fn forget_erased(&mut self) {
        for list in self.lists.values_mut() {
            list.retain(|source| self.places.contains_key(source));
        }
    }

    fn erase_book(&mut self, book: u64) {
        self.books.remove(&book);
        let of: BTreeSet<u64> = self.places.values().filter(|p| p.book == book).map(|p| p.entry).collect();
        self.places.retain(|_, p| p.book != book);
        self.forget_erased();
        let kept: BTreeSet<u64> = self.places.values().map(|p| p.entry).collect();
        self.entries.retain(|e, x| !of.contains(e) || kept.contains(e) || x.binned);
    }

    fn commit(&mut self) -> Vec<Record> {
        loop {
            let records = self.step();
            if !records.is_empty() {
                return records;
            }
        }
    }

    /// Whether `entry` is only in the bin still, its last lorebook erased.
    fn placeless(&self, entry: u64) -> bool {
        !self.places.values().any(|p| p.entry == entry)
    }

    /// The same state, made directly, without the placeless entries.
    fn made_directly(&self) -> Vec<Vec<Record>> {
        let mut out = vec![self.books.keys().flat_map(|b| book_records(*b)).collect::<Vec<_>>()];
        let mut all = Vec::new();
        let placeless = |e: &u64| self.placeless(*e);
        let mut firsts: Vec<Record> = Vec::new();
        // An entry is in a lorebook once at a time, so a place that isn't its first there shows another entry until
        // the ones before it are taken out.
        let mut by_out: Vec<(&u64, &PlaceNow)> = self.places.iter().collect();
        by_out.sort_by_key(|(_, p)| !p.out);
        let mut had = BTreeSet::new();
        let (mut last, mut others) = (Vec::new(), Vec::new());
        for (id, p) in by_out {
            let create = create(*id, PLACE, &p.key());
            if had.insert((p.entry, p.book)) {
                all.extend([p.value(*id), create]);
            } else {
                let other = 1_000_000 + id;
                firsts.push(create_entry(other));
                all.extend([PlaceNow { entry: other, ..p.clone() }.value(*id), create]);
                last.push(p.value(*id));
                others.push(erase(other));
            }
            if p.out {
                last.push(take_out(*id));
            }
        }
        last.extend(others);
        // Entries whose only lorebooks left are those they were taken out of were in one that is erased by now.
        const ERASED: u64 = 2_000_000;
        let nowhere: Vec<u64> = self
            .entries
            .keys()
            .filter(|e| !placeless(e) && self.places.values().all(|p| p.entry != **e || p.out))
            .copied()
            .collect();
        for (n, entry) in (1..).zip(&nowhere) {
            all.push(place_value(ERASED + n, *entry, 0, None));
            all.push(create(ERASED + n, PLACE, &format!("{ERASED}:{n}")));
        }
        for (e, now) in self.entries.iter().filter(|(e, _)| !placeless(e)) {
            firsts.push(create_entry(*e));
            all.extend(now.values(*e));
        }
        firsts.extend(all);
        out.push(firsts);
        let of = |p: fn(&&PlaceNow) -> bool| {
            self.places.iter().filter(move |(_, x)| p(x)).map(|(id, x)| (*id, x)).collect::<Vec<_>>()
        };
        out.push(of(|p| p.related).iter().map(|(id, p)| p.relations_value(*id)).collect());
        let in_order = |((kind, target), sources): (&(u64, u64), &Vec<u64>)| -> Vec<Record> {
            sources.iter().map(|source| relation_place(*source, *kind, *target, Where::Last)).collect()
        };
        out.push(self.lists.iter().flat_map(in_order).collect());
        out.push(last);
        out.push(self.entries.iter().filter(|(e, x)| x.binned && !placeless(e)).map(|(e, _)| bin_entity(*e)).collect());
        out.push(self.books.iter().filter(|(_, binned)| **binned).map(|(b, _)| bin_entity(*b)).collect());
        if !nowhere.is_empty() {
            out[0].extend(book_records(ERASED));
            out.extend([vec![bin_entity(ERASED)], vec![emptied(Thing::Entity(ERASED))]]);
        }
        out.retain(|c| !c.is_empty());
        out
    }

    /// Checks reads of the store against a slow reading of the model.
    fn check(&self, s: &Store, when: &str) {
        s.derived(|v| {
            for (book, binned) in &self.books {
                let in_book = || self.places.iter().filter(|(_, p)| p.book == *book && self.counts(p));
                let mut order: Vec<(u64, u64)> = in_book().map(|(id, p)| (p.position, *id)).collect();
                order.sort_unstable();
                let listed: Vec<(u64, u64)> =
                    places::all_places(v, *book)?.iter().map(|p| (p.position, p.id)).collect();
                assert_eq!(listed, order, "{when}: list of {book}");
                let stats = references::stats(v, *book, &[])?;
                assert_eq!(get(&stats, "entries"), &Js::Num(order.len() as f64), "{when}: count of {book}");
                for word in &WORDS[..4] {
                    let keys = in_book()
                        .flat_map(|(_, p)| self.entries[&p.entry].keys.iter().flatten())
                        .filter(|k| k == word)
                        .count();
                    let found = references::key_items_with_text(v, *book, word.as_bytes())?;
                    assert_eq!(found, keys as u64, "{when}: key {word} in {book}");
                }
                let after = places::max_index(v, *book)?;
                let greatest = in_book().map(|(_, p)| p.index.unwrap_or(p.uid)).max();
                assert_eq!(after, greatest.map(|x| x as f64), "{when}: last index of {book}");
                let page = matching(v, *book, None, usize::MAX)?;
                let rows = rows(&page, "entries");
                assert_eq!(rows.len(), if *binned { 0 } else { order.len() }, "{when}: matching {book}");
                for (row, (_, id)) in rows.iter().zip(&order) {
                    self.check_matching(row, *id, when);
                }
            }
            for ((kind, target), sources) in self.lists.iter().filter(|(_, sources)| !sources.is_empty()) {
                let list = List::relations(self.places[&sources[0]].book, *kind, *target);
                assert_eq!(order::all(v, list)?, *sources, "{when}: relations of kind {kind} to {target}");
                let is_in_use = |id: &u64| self.places.get(id).is_some_and(|p| self.counts(p));
                let in_use: Vec<u64> = sources.iter().copied().filter(|s| is_in_use(s) && is_in_use(target)).collect();
                assert_eq!(order::from_rank(v, list, 1, usize::MAX)?, in_use, "{when}: in use of kind {kind} to {target}");
            }
            let ids: Vec<u64> = self.entries.keys().copied().collect();
            let Js::Arr(holding) = places::entry_places(v, &ids)? else { panic!() };
            for (e, holding) in ids.iter().zip(holding) {
                let Js::Arr(holding) = holding else { panic!() };
                let found: BTreeSet<u64> = holding.iter().map(|h| big(get(h, "place"))).collect();
                let want: BTreeSet<u64> = self
                    .places
                    .iter()
                    .filter(|(_, p)| p.entry == *e && self.counts(p) && !self.books[&p.book])
                    .map(|(id, _)| *id)
                    .collect();
                assert_eq!(found, want, "{when}: lorebooks of {e}");
            }
            for (id, p) in &self.places {
                let want: BTreeMap<(u64, u64), bool> = p
                    .relations
                    .iter()
                    .map(|r| (*r, self.counts(p) && self.places.get(&r.1).is_some_and(|t| self.counts(t))))
                    .collect();
                let found = relations::stored_relations_of_entry(v, *id)?;
                let found: BTreeMap<(u64, u64), bool> =
                    found.iter().map(|(r, x)| (*r, x.state == relations::RelationState::InUse)).collect();
                assert_eq!(found, want, "{when}: relations of {id}");
            }
            Ok(())
        })
        .unwrap();
        for book in self.books.keys() {
            for word in WORDS {
                let has = |p: &PlaceNow| self.entries[&p.entry].texts().any(|t| t.split(' ').any(|w| w == word));
                let want: BTreeSet<u64> = self
                    .places
                    .iter()
                    .filter(|(_, p)| p.book == *book && self.counts(p) && has(p))
                    .map(|(id, _)| *id)
                    .collect();
                assert_eq!(found(s, *book, word), want, "{when}: {word} in {book}");
            }
        }
    }

    fn check_matching(&self, row: &Js, id: u64, when: &str) {
        let p = &self.places[&id];
        assert_eq!((big(get(row, "place")), big(get(row, "entry"))), (id, p.entry), "{when}");
        let e = &self.entries[&p.entry];
        let mut want: Vec<String> = e.title.iter().chain(e.keys.iter().flatten()).chain(&e.names).cloned().collect();
        want.extend(e.order.iter().chain(&e.probability).map(u64::to_string));
        want.sort();
        let mut found: Vec<String> = rows(row, "values")
            .iter()
            .map(|v| {
                let Js::Obj(o) = v else { panic!() };
                let Js::Text(t) = &o[1].1 else { panic!("{v:?}") };
                String::from_utf8(t.clone()).unwrap()
            })
            .collect();
        found.sort();
        assert_eq!(found, want, "{when}: what matching reads of {id}");
        assert_eq!(rows(row, "items").len(), e.keys.iter().flatten().count(), "{when}: keys of {id}");
    }
}

fn get<'a>(o: &'a Js, name: &str) -> &'a Js {
    let Js::Obj(fields) = o else { panic!("not an object: {o:?}") };
    &fields.iter().find(|(k, _)| *k == name).unwrap_or_else(|| panic!("no {name}")).1
}

fn rows<'a>(o: &'a Js, name: &str) -> &'a [Js] {
    let Js::Arr(a) = get(o, name) else { panic!() };
    a
}

fn big(v: &Js) -> u64 {
    let Js::Big(n) = v else { panic!("{v:?}") };
    *n
}

fn found(s: &Store, book: u64, word: &str) -> BTreeSet<u64> {
    let clause = Clause { text: word.as_bytes().to_vec(), fields: None, negate: false, quoted: false };
    let q = Query {
        scope: Scope::book(book),
        clauses: vec![clause],
        filters: Vec::new(),
        order: Order::Relevance,
        limit: 1000,
        after: None,
        weights: None,
        limits: Limits::default(),
    };
    s.search(&q).unwrap().hits.iter().map(|h| h.doc).collect()
}

/// What is indexed for lorebooks. Left out are values that depend on how the state came about: where records are,
/// and bounds that searching only prunes with.
fn indexed(s: &Store) -> BTreeMap<Vec<u8>, Vec<u8>> {
    const SEARCH: [u64; 3] = [kinds::key::SEARCH_POSTING, kinds::key::SEARCH_LENGTH, kinds::key::SEARCH_DOCS];
    entries(s)
        .into_iter()
        .filter(|(k, _)| {
            let structure = get_u64(k, &mut 0).unwrap();
            SEARCH.contains(&structure)
                || (218..=253).contains(&structure)
                || (places::PLACES..=places::BOOKS_ERASING).contains(&structure)
                || (order::LIST_LINK..=order::LIST_GROUPS).contains(&structure)
                || structure == history::DELETED
        })
        .collect()
}

/// Every value of every entity, by the key of the entry that says where it is.
fn values(s: &Store) -> BTreeMap<Vec<u8>, Vec<u8>> {
    let read = |k: &Vec<u8>| {
        let e = get_u64(k, &mut kinds::key::of(kinds::key::HEAD).len()).unwrap();
        s.derived(|v| {
            let f = library::field_after(k, kinds::key::HEAD)?;
            Ok([kinds::text_value(v, e, &f)?, history::json_value(v, e, &f)?])
        })
        .unwrap()
    };
    let heads = entries(s).into_keys().filter(|k| get_u64(k, &mut 0) == Some(kinds::key::HEAD));
    heads.map(|k| (format!("{:?}", read(&k)).into_bytes(), k)).map(|(v, k)| (k, v)).collect()
}

fn seeds() -> std::ops::Range<u64> {
    let n = |name: &str, or: u64| std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(or);
    let base = n("ST_MODEL_BASE", 0);
    base..base + n("ST_MODEL_SEEDS", 6)
}

#[test]
fn random_edits_match_a_slow_reading_and_a_store_made_directly() {
    for seed in seeds() {
        let dir = temp_dir("places");
        let mut s = Store::open_in(&dir, SMALL, pool()).unwrap();
        let mut m = Model::new(seed);
        for step in 0..400 {
            let records = m.commit();
            let named = format!("{:?}", records.iter().map(|r| r.kind.name).collect::<Vec<_>>());
            s.commit_wait(records).unwrap_or_else(|e| panic!("seed {seed}, step {step}, {named}: {e}"));
            if step % 20 != 19 {
                continue;
            }
            let when = format!("seed {seed}, step {step}");
            settle(&s);
            m.check(&s, &when);
            if step % 100 == 99 {
                let other = temp_dir("direct");
                let direct = Store::open_in(&other, SMALL, pool()).unwrap();
                for c in m.made_directly() {
                    direct.commit_wait(c).unwrap();
                }
                settle(&direct);
                let mut now = indexed(&s);
                for e in m.entries.keys().filter(|e| m.placeless(**e)) {
                    let own = [book_stats::STAT_FIELD, book_stats::STAT_ENTRY].map(|of| kinds::key::id(of, *e));
                    now.retain(|k, _| !own.iter().any(|own| k.starts_with(own)));
                }
                assert_same(&indexed(&direct), &now, &when);
                drop(direct);
                fs::remove_dir_all(&other).unwrap();
                s.clean().unwrap();
                drop(s);
                s = Store::open_in(&dir, SMALL, pool()).unwrap();
                m.check(&s, &format!("{when}, opened again"));
            }
        }
        drop(s);
        fs::remove_dir_all(&dir).unwrap();
    }
}

#[test]
fn writes_of_places_survive_faults() {
    let commits = |seed| {
        let mut m = Model::new(seed);
        let mut commits: Vec<Vec<Record>> = (0..45).map(|_| m.commit()).collect();
        let book = m.id();
        m.books.insert(book, false);
        commits.push(book_records(book));
        let entry = m.id();
        m.entries.insert(entry, EntryNow::default());
        let mut made = vec![create_entry(entry)];
        for book in m.open_books() {
            made.extend(m.put(entry, book));
        }
        commits.push(made);
        let copied = m.places.iter().find(|(_, p)| p.entry == entry && p.book != book).map(|(id, _)| *id);
        if let Some(place) = copied {
            let copy = m.id();
            m.places.get_mut(&place).unwrap().entry = copy;
            commits.push(vec![copy_of(entry, copy), m.places[&place].value(place)]);
        }
        commits.push(vec![bin_entity(entry)]);
        commits.push(vec![restored(Thing::Entity(entry))]);
        commits.push(vec![bin_entity(book)]);
        commits.push(vec![emptied(Thing::Entity(book))]);
        commits
    };
    let read = |s: &Store| {
        let mut all = indexed(s);
        all.extend(values(s));
        all
    };
    check_faults("placefault", commits, read, |_, _| ());
}

/// Lorebooks 1 to 3; entry 10 in 1 and 2 at places 21 and 22, entry 11 in 1 at 23. 23 relates to 21, and 21 to 23.
fn small(s: &Store) {
    let mut out: Vec<Record> = [1, 2, 3].into_iter().flat_map(book_records).collect();
    let first = EntryNow {
        title: Some("Ilse".into()),
        content: Some("the harbor".into()),
        order: Some(3),
        keys: [Some("tower".into()), None, None],
        names: Some("[\"tower\"]".into()),
        ..EntryNow::default()
    };
    out.extend(first.values(10));
    out.extend(EntryNow { title: Some("Varro".into()), ..EntryNow::default() }.values(11));
    out.extend([create_entry(10), create_entry(11)]);
    for (place, entry, key) in [(21, 10, "1:0"), (22, 10, "2:0"), (23, 11, "1:1")] {
        out.extend([place_value(place, entry, place, Some(place as f64)), create(place, PLACE, key)]);
    }
    s.commit_wait(out).unwrap();
    let relate = |from: u64, to: u64| hist_set(from, relations_field(), true, &strong(&[(IN, to)]));
    s.commit_wait(vec![relate(23, 21), relate(21, 23)]).unwrap();
}

fn with_small(name: &str, test: impl FnOnce(&Store)) {
    let dir = temp_dir(name);
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    small(&s);
    test(&s);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

fn rejected(s: &Store, records: Vec<Record>) -> bool {
    matches!(s.commit_wait(records), Err(StoreError::Rejected(_)))
}

#[test]
fn what_goes_to_the_bin_comes_back_the_same() {
    with_small("bin", |s| {
        let before = entries(s);
        for e in [10, 11, 1] {
            s.commit_wait(vec![bin_entity(e)]).unwrap();
            assert!(rejected(s, vec![bin_entity(e)]));
            assert_eq!(found(s, 2, "harbor"), if e == 10 { BTreeSet::new() } else { BTreeSet::from([22]) }, "{e} in the bin");
            s.commit_wait(vec![restored(Thing::Entity(e))]).unwrap();
            assert_same(&before, &entries(s), &format!("{e} restored"));
        }
        s.commit_wait(vec![bin_entity(10), binned(Thing::Entity(1), Some(Thing::Entity(10)), 0)]).unwrap();
        s.commit_wait(vec![restored(Thing::Entity(10))]).unwrap();
        assert_same(&before, &entries(s), "an entry and its lorebook, as one item");
    });
}

#[test]
fn a_binned_entry_leaves_every_read() {
    with_small("reads", |s| {
        s.commit_wait(vec![bin_entity(10)]).unwrap();
        s.derived(|v| {
            assert_eq!(places::places_js(v, &[21, 22, 23])?, {
                let Js::Arr(all) = places::places_js(v, &[23])? else { panic!() };
                Js::Arr(vec![Js::Null, Js::Null, all[0].clone()])
            });
            assert_eq!(rows(&history::deleted_page(v, 1, None, 10)?, "entries").len(), 1);
            let page = history::deleted_page(v, 1, None, 10)?;
            let row = &rows(&page, "entries")[0];
            assert_eq!((get(row, "binned"), get(row, "entry")), (&Js::Bool(true), &Js::Big(10)));
            assert_eq!(references::key_items_with_text(v, 1, b"tower")?, 0);
            assert_eq!(rows(&matching(v, 2, None, 10)?, "entries").len(), 0);
            Ok(())
        })
        .unwrap();
        assert!(rejected(s, vec![place_value(21, 10, 90, None)]), "a place whose entry is in the bin");
        assert!(rejected(s, vec![take_out(21)]), "taken out while its entry is in the bin");
        let here = |uid: u64| create(40, PLACE, &format!("3:{uid}"));
        assert!(rejected(s, vec![place_value(40, 10, 1, None), here(5)]), "a new place for it");
        assert!(rejected(s, vec![place_value(40, 11, 1, None), create(40, PLACE, "1:0")]), "its uid");
    });
}

#[test]
fn a_binned_lorebook_holds_its_entries_but_not_for_them() {
    with_small("book", |s| {
        s.commit_wait(vec![bin_entity(1)]).unwrap();
        s.derived(|v| {
            assert!(books::world_book(v, b"book1")?.is_none());
            assert_eq!(rows(&matching(v, 1, None, 10)?, "entries").len(), 0);
            let Js::Arr(of) = places::entry_places(v, &[10])? else { panic!() };
            let Js::Arr(of) = &of[0] else { panic!() };
            assert_eq!(of.iter().map(|h| big(get(h, "book"))).collect::<Vec<_>>(), vec![2]);
            Ok(())
        })
        .unwrap();
        assert!(rejected(s, vec![take_out(22)]), "out of the only lorebook outside the bin");
        assert!(rejected(s, vec![place_value(40, 11, 1, None), create(40, PLACE, "1:7")]), "put in it");
        s.commit_wait(vec![hist_set(10, code(CONTENT), false, "the bridge")]).unwrap();
        s.commit_wait(vec![restored(Thing::Entity(1))]).unwrap();
        assert_eq!(found(s, 1, "bridge"), BTreeSet::from([21]), "an edit made meanwhile");
        assert_eq!(found(s, 1, "harbor"), BTreeSet::new());
    });
}

#[test]
fn emptying_the_bin_erases_an_entry_everywhere() {
    with_small("empty", |s| {
        s.commit_wait(vec![place_value(24, 10, 1, None), create(24, PLACE, "3:0")]).unwrap();
        s.commit_wait(vec![take_out(24)]).unwrap();
        s.commit_wait(vec![bin_entity(10)]).unwrap();
        s.commit_wait(vec![bin_entity(11)]).unwrap();
        s.commit_wait(vec![emptied(Thing::Entity(10))]).unwrap();
        settle(s);
        s.derived(|v| {
            for e in [10, 21, 22, 24] {
                assert_eq!(library::entity_info(v, e)?, None, "{e}");
                assert_eq!(history::last_change(v, e)?, 0, "history of {e}");
            }
            assert!(places::holder_places(v, 10)?.is_empty());
            assert_eq!(rows(&history::deleted_page(v, 3, None, 10)?, "entries").len(), 0);
            Ok(())
        })
        .unwrap();
        s.commit_wait(vec![restored(Thing::Entity(11))]).expect("it related to the erased entry");
        s.commit_wait(vec![place_value(41, 11, 1, None), create(41, PLACE, "2:0")]).expect("the uid is free again");
        s.derived(|v| {
            let left = relations::stored_relations_of_entry(v, 23)?;
            assert_eq!(left[&(IN, 21)].state, relations::RelationState::RetainedWhileTargetIsDeleted);
            Ok(())
        })
        .unwrap();
    });
}

#[test]
fn an_erased_lorebook_takes_along_what_nothing_else_holds() {
    let dir = temp_dir("erase");
    let mut s = Store::open_in(&dir, SMALL, pool()).unwrap();
    small(&s);
    let mut many = Vec::new();
    for n in 0..300u64 {
        let (entry, place) = (1000 + n, 2000 + n);
        many.extend(EntryNow { content: Some(format!("winter {n}")), ..EntryNow::default() }.values(entry));
        many.extend([create_entry(entry), place_value(place, entry, n, None), create(place, PLACE, &format!("1:{}", 10 + n))]);
    }
    s.commit_wait(many).unwrap();
    s.commit_wait(vec![place_value(50, 1007, 1, None), create(50, PLACE, "2:7")]).unwrap();
    s.commit_wait(vec![place_value(51, 1008, 1, None), create(51, PLACE, "2:8")]).unwrap();
    s.commit_wait(vec![take_out(51)]).unwrap();
    s.commit_wait(vec![bin_entity(1009)]).unwrap();
    s.commit_wait(vec![bin_entity(1)]).unwrap();
    s.commit_wait(vec![emptied(Thing::Entity(1))]).unwrap();
    drop(s);
    s = Store::open_in(&dir, SMALL, pool()).unwrap();
    s.clean().unwrap();
    settle(&s);
    let exists = |s: &Store, e: u64| s.derived(|v| library::entity_info(v, e)).unwrap().is_some();
    let kept: Vec<u64> = (1000..1300).filter(|e| exists(&s, *e)).collect();
    assert_eq!(kept, vec![1007, 1008, 1009], "in another lorebook, taken out of another, in the bin itself");
    assert!(exists(&s, 10) && !exists(&s, 11));
    assert!((2000..2300).all(|p| !exists(&s, p)));
    let left = indexed(&s);
    let named = |k: &[u8]| {
        let mut at = 0;
        let structure = get_u64(k, &mut at).unwrap();
        let owner = get_u64(k, &mut at);
        [places::BOOK_ORDER, books::FREE, history::DELETED].contains(&structure) && owner == Some(1)
    };
    assert!(!left.keys().any(|k| named(k)));
    s.commit_wait(vec![put_back(51, "2:8")]).expect("back into the other lorebook");
    assert!(rejected(&s, vec![restored(Thing::Entity(1009))]), "no lorebook is left for it");
    s.commit_wait(vec![restored(Thing::Entity(1009)), place_value(52, 1009, 1, None), create(52, PLACE, "3:0")]).unwrap();
    assert_eq!(found(&s, 3, "winter"), BTreeSet::from([52]));
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

/// (kind, value) of each change, oldest first.
fn changes(s: &Store, e: u64, f: &FieldRef) -> Vec<(Js, Js)> {
    s.derived(|v| {
        let page = history::history_page(v, e, Some(f), None, 1000)?;
        let mut out = Vec::new();
        for row in rows(&page, "changes").iter().rev() {
            let value = history::history_value(v, e, f, big(get(row, "id"))).unwrap_or(Js::Null);
            out.push((get(row, "time").clone(), value));
        }
        Ok(out)
    })
    .unwrap()
}

#[test]
fn a_copy_has_the_history_and_only_this_lorebook_shows_it() {
    with_small("copy", |s| {
        let content = code(CONTENT);
        for n in 0..5 {
            s.commit_wait(vec![hist_set(10, content.clone(), false, &format!("the harbor {n}"))]).unwrap();
        }
        let before = indexed(s);
        let was = changes(s, 10, &content);
        assert_eq!(was.len(), 6);
        let count = s.derived(|v| history::entry_change_count(v, 10)).unwrap();
        let room = |n: u64| copy_with_room(10, 60, n);
        let here = || place_value(21, 60, 21, Some(21.0));
        assert!(rejected(s, vec![room(count - 1), here()]), "too few change ids");
        assert!(rejected(s, vec![room(count)]), "a copy nothing shows");
        let copy = room(count);
        s.commit_wait(vec![copy, here(), hist_set(60, content.clone(), false, "the bridge")]).unwrap();
        assert_eq!(changes(s, 10, &content), was);
        let copied = changes(s, 60, &content);
        assert_eq!(copied[..6], was[..]);
        assert_eq!(copied.len(), 7);
        assert_eq!((found(s, 1, "bridge"), found(s, 1, "harbor")), (BTreeSet::from([21]), BTreeSet::new()));
        assert_eq!((found(s, 2, "bridge"), found(s, 2, "harbor")), (BTreeSet::new(), BTreeSet::from([22])));
        let relations = s.derived(|v| relations::stored_relations_of_entry(v, 23)).unwrap();
        assert_eq!(relations[&(IN, 21)].state, relations::RelationState::InUse, "a relation to the place stays");
        s.commit_wait(vec![place_value(21, 10, 21, Some(21.0)), erase(60)]).unwrap();
        settle(s);
        assert_same(&before, &indexed(s), "the copy undone");
    });
}

#[test]
fn purged_changes_are_not_copied() {
    with_small("purged", |s| {
        let content = code(CONTENT);
        let edit = |text: &str| {
            let values = vec![
                Value::Id(10), Value::Field(content.clone()), Value::UInt(0), Value::UInt(0), Value::Text(text.into()),
                Value::Bit(false), Value::Id(next_change()), Value::Time(0), Value::Absent, Value::Absent,
            ];
            let of = Based::Entity(10);
            let version = s.derived(|v| basis::version(v, &of)).unwrap();
            s.commit_wait_from(vec![rec("histEdit", values)], vec![Basis { of, version }]).unwrap();
        };
        ["a ", "b ", "c "].into_iter().for_each(edit);
        let everything = vec![
            Value::Id(10), Value::Absent, Value::Absent, Value::Bit(true), Value::Id(next_change()), Value::Time(0), Value::Absent, Value::Absent,
        ];
        s.commit_wait(vec![rec("histPurge", everything)]).unwrap();
        edit("d ");
        s.commit_wait(vec![copy_of(10, 60), place_value(21, 60, 21, Some(21.0))]).unwrap();
        settle(s);
        let copied = changes(s, 60, &content);
        assert_eq!(copied.len(), 2, "the value the purge kept, and the edit after it");
        assert_eq!(get(&copied[1].1, "value"), &Js::Text(b"d c b a the harbor".to_vec()));
        assert_eq!(found(s, 1, "harbor"), BTreeSet::from([21]));
    });
}

#[test]
fn taking_out_and_putting_back_changes_nothing_else() {
    with_small("out", |s| {
        let before = indexed(s);
        s.commit_wait(vec![take_out(21)]).unwrap();
        assert_eq!((found(s, 1, "harbor"), found(s, 2, "harbor")), (BTreeSet::new(), BTreeSet::from([22])));
        assert!(rejected(s, vec![take_out(22)]), "out of the last");
        s.commit_wait(vec![bin_entity(10)]).unwrap();
        s.commit_wait(vec![restored(Thing::Entity(10))]).unwrap();
        assert_eq!(found(s, 1, "harbor"), BTreeSet::new(), "what was taken out stays out");
        s.commit_wait(vec![put_back(21, "1:0")]).unwrap();
        assert_same(&before, &indexed(s), "put back");
    });
}

#[test]
fn a_character_comes_back_after_its_lorebook_was_erased() {
    let end = |first: bool| {
        let mut left = BTreeMap::new();
        with_small("linked", |s| {
            let mut records = vec![create(70, CHARACTER, "Ilse.png")];
            records.extend(link(70, 0, 0, 1));
            records.extend(link(70, 1, 1, 2));
            s.commit_wait(records).unwrap();
            s.commit_wait(vec![bin_entity(70)]).unwrap();
            let restore = || s.commit_wait(vec![restored(Thing::Entity(70))]).unwrap();
            if first {
                restore();
            }
            s.commit_wait(vec![bin_entity(1)]).unwrap();
            s.commit_wait(vec![emptied(Thing::Entity(1))]).unwrap();
            settle(s);
            if !first {
                restore();
            }
            // Change ids are numbered on over both stores, which moves the records after them.
            const LEFT_OUT: [u64; 7] = [
                state::CHANGE, state::NEXT_CHANGE, history::HIST, history::LAST,
                kinds::key::HEAD, kinds::key::ENTITY, kinds::key::ITEM_AT,
            ];
            left = entries(s);
            left.retain(|k, _| !LEFT_OUT.contains(&get_u64(k, &mut 0).unwrap()));
            s.commit_wait(vec![unlink(70, 0)]).unwrap();
        });
        left
    };
    assert_same(&end(true), &end(false), "restored after");
}

#[test]
fn matching_reads_values_of_any_length() {
    with_small("long", |s| {
        for length in [1023, 1024, 1025, 100_000, 3] {
            let title = "t".repeat(length);
            s.commit_wait(vec![hist_set(10, code(TITLE), false, &title)]).unwrap();
            let page = s.derived(|v| matching(v, 1, None, 1)).unwrap();
            let values = rows(&rows(&page, "entries")[0], "values");
            let is_title = |v: &&Js| matches!(get(v, "field"), Js::Num(n) if *n == TITLE as f64);
            let found = values.iter().find(is_title).expect("a title");
            assert_eq!(get(found, "text"), &Js::Text(title.into_bytes()), "{length} bytes");
        }
    });
}

#[test]
fn matching_has_the_decorators_of_a_text_but_not_the_text() {
    with_small("decorators", |s| {
        let decorators = |text: &str| {
            s.commit_wait(vec![hist_set(10, code(CONTENT), false, text)]).unwrap();
            let page = s.derived(|v| matching(v, 1, None, 1)).unwrap();
            get(&rows(&page, "entries")[0], "decorators").clone()
        };
        assert_eq!(decorators("@@activate\n@@other 3\nThe tower\n@@late"), Js::Text(b"@@activate\n@@other 3\n".to_vec()));
        assert_eq!(decorators("@@only"), Js::Text(b"@@only".to_vec()));
        assert_eq!(decorators("The tower @@activate"), Js::Null);
    });
}

#[test]
fn an_edit_must_begin_and_end_at_characters_of_the_text() {
    with_small("edits", |s| {
        s.commit_wait(vec![hist_set(10, code(CONTENT), false, "éé tower")]).unwrap();
        let edit = |offset: u64, removed: u64, inserted: &str| {
            let of = Based::Entity(10);
            let version = s.derived(|v| basis::version(v, &of)).unwrap();
            let values = vec![
                Value::Id(10), Value::Field(code(CONTENT)), Value::UInt(offset), Value::UInt(removed), text(inserted), Value::Bit(false),
                Value::Id(next_change()), Value::Time(0), Value::Absent, Value::Absent,
            ];
            s.commit_wait_from(vec![rec("histEdit", values)], vec![Basis { of, version }])
        };
        // Taking the middle two bytes of "éé" leaves a well-formed "é".
        assert!(matches!(edit(1, 2, ""), Err(StoreError::Rejected(_))));
        assert!(matches!(edit(0, 99, ""), Err(StoreError::Rejected(_))));
        edit(2, 2, "").unwrap();
    });
}

#[test]
fn only_what_the_bin_holds_is_hidden() {
    with_small("hidden", |s| {
        assert!(rejected(s, vec![bin_entity(21)]), "a place");
        s.commit_wait(vec![bin_entity(10)]).unwrap();
        s.derived(|v| {
            assert!(bin::is_hidden(v, 10)? && !bin::is_hidden(v, 21)?);
            Ok(())
        })
        .unwrap();
    });
}
