//! Lorebooks and their entries in a bulk load.
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use super::bin::Thing;
use super::bin_tests::{Rng, SMALL, assert_same, binned, emptied, entries, pool, settle, temp_dir};
use super::books::{self, ENTRY, PLACE};
use super::books_tests::{link, unlink};
use super::entry_label::{COMMENT, CONTENT, names_field};
use super::library::{self, CHARACTER, ITEM_BASE, LISTS, NAME};
use super::order::Where;
use super::place_records::{as_change, create, hist_set, new_book, place_value};
use super::places::place_field;
use super::places_tests::{indexed, values};
use super::relations::{relation_kind_field, relations_field};
use super::relations_tests::{IN, OWES, rec, relation_place, strong, text};
use super::*;
use crate::faults::{Fault, Faults, catch_crash};
use crate::log::format::{FieldRef, Record, Value};

const WORDS: [&str; 8] = ["river", "tower", "guard", "winter", "harbor", "copper", "Ärger", "lamp"];
const SORT_ORDER: u64 = 110;

fn code(c: u64) -> FieldRef {
    FieldRef::Code(c)
}

/// Makes lorebooks, entries with old versions, their places, relations and order, and characters that link lorebooks.
struct Maker {
    rng: Rng,
    next: u64,
    change: u64,
    /// Which run of ids `change` is in. They ascend within a lorebook or a character, but not from one to the next, as
    /// those kept from an older store don't.
    run: u64,
}

const RUN: u64 = 10_000;

impl Maker {
    fn new(seed: u64) -> Maker {
        Maker { rng: Rng(seed), next: 10, change: 0, run: 1000 }
    }

    fn another_run(&mut self) {
        self.run -= 1;
        self.change = self.run * RUN;
    }

    fn id(&mut self) -> u64 {
        self.next += 1 + self.rng.below(900);
        self.next
    }

    fn change(&mut self) -> u64 {
        self.change += 1;
        self.change
    }

    fn words(&mut self, most: u64) -> String {
        let n = 1 + self.rng.below(most);
        (0..n).map(|_| WORDS[self.rng.below(8) as usize]).collect::<Vec<_>>().join(" ")
    }

    fn stamps(&mut self) -> [Value; 4] {
        [Value::Id(self.change()), Value::Time(self.rng.below(100) as i64), Value::Absent, Value::Absent]
    }

    fn set(&mut self, e: u64, f: FieldRef, json: bool, value: &str) -> Record {
        let c = self.change();
        as_change(c, hist_set(e, f, json, value))
    }

    fn edit(&mut self, e: u64, f: FieldRef, json: bool, from: &str, to: &str) -> Record {
        let (offset, removed, inserted) = history::one_edit(from.as_bytes(), to.as_bytes());
        let mut v = vec![Value::Id(e), Value::Field(f), Value::UInt(offset), Value::UInt(removed), Value::Text(inserted), Value::Bit(json)];
        v.extend(self.stamps());
        rec("histEdit", v)
    }

    fn delete(&mut self, e: u64, f: FieldRef) -> Record {
        let mut v = vec![Value::Id(e), Value::Field(f)];
        v.extend(self.stamps());
        rec("histDelete", v)
    }

    fn position(&mut self, e: u64, item: u64, position: Option<u64>) -> Record {
        let mut v = vec![Value::Id(e), Value::UInt(0), Value::UInt(item), position.map_or(Value::Absent, Value::UInt)];
        v.extend(self.stamps());
        rec("histPlace", v)
    }

    /// A value of a field, and some changes of it.
    fn versions(&mut self, e: u64, f: FieldRef, json: bool, make: impl Fn(&mut Maker) -> String) -> Vec<Record> {
        let mut now = make(self);
        let mut out = vec![if self.rng.below(4) > 0 {
            self.set(e, f.clone(), json, &now)
        } else {
            let kind = if json { "jsonValue" } else { "textValue" };
            rec(kind, vec![Value::Sel(0, e), Value::Field(f.clone()), text(&now), Value::Absent, Value::Absent])
        }];
        for _ in 0..self.rng.below(3) * self.rng.below(5) {
            let mut new = if self.rng.below(3) > 0 && !json { format!("{now} {}", self.words(2)) } else { make(self) };
            while new == now {
                new = make(self);
            }
            out.push(if self.rng.below(3) > 0 {
                self.edit(e, f.clone(), json, &now, &new)
            } else {
                self.set(e, f.clone(), json, &new)
            });
            now = new;
        }
        if self.rng.below(8) == 0 {
            out.push(self.delete(e, f.clone()));
            if self.rng.below(2) == 0 {
                out.push(self.set(e, f, json, &now));
            }
        }
        out
    }

    fn entry(&mut self, entry: u64, place: u64, book: u64, uid: u64) -> Vec<Record> {
        let mut out = Vec::new();
        if self.rng.below(8) > 0 {
            out.extend(self.versions(entry, code(COMMENT), false, |m| m.words(3)));
        }
        out.extend(self.versions(entry, code(CONTENT), false, |m| m.words(40)));
        out.extend(self.versions(entry, code(SORT_ORDER), true, |m| (m.rng.below(6) * 50).to_string()));
        for item in 0..self.rng.below(4) {
            out.extend(self.versions(entry, code(ITEM_BASE + item * LISTS), false, |m| m.words(1)));
            out.push(self.position(entry, item, Some(item)));
            if self.rng.below(4) == 0 {
                out.push(self.position(entry, item, Some(item + 7)));
            }
        }
        if self.rng.below(3) == 0 {
            out.extend(self.versions(entry, names_field(), true, |m| format!("[\"{}\"]", m.words(1))));
        }
        out.push(create(entry, ENTRY, &entry.to_string()));
        let value = |m: &mut Maker| {
            let index = (m.rng.below(3) > 0).then(|| format!(",\"displayIndex\":{}", m.rng.below(5)));
            format!("{{\"entry\":\"{entry}\",\"position\":{}{}}}", m.rng.below(1 << 20), index.unwrap_or_default())
        };
        let was = value(self);
        out.push(self.set(place, place_field(), true, &was));
        let now = value(self);
        if now != was && self.rng.below(2) == 0 {
            out.push(self.edit(place, place_field(), true, &was, &now));
        }
        out.push(create(place, PLACE, &format!("{book}:{uid}")));
        out
    }

    /// Each list goes into one commit, or one `add`.
    fn lorebook(&mut self, book: u64) -> Vec<Vec<Record>> {
        self.another_run();
        let name = ["Lore", "World", "lore"][self.rng.below(3) as usize];
        let mut out = vec![vec![
            self.set(book, code(NAME), false, name),
            self.set(book, relation_kind_field(IN), false, "in"),
            self.set(book, relation_kind_field(OWES), false, "owes"),
            new_book(book),
        ]];
        let entries: Vec<(u64, u64)> = (0..self.rng.below(14)).map(|_| (self.id(), self.id())).collect();
        for (uid, (entry, place)) in (0..).zip(&entries) {
            out.push(self.entry(*entry, *place, book, uid));
        }
        let mut lists: BTreeMap<(u64, u64), Vec<u64>> = BTreeMap::new();
        for (_, place) in &entries {
            let related = |m: &mut Maker| {
                let mut all: Vec<(u64, u64)> = (0..m.rng.below(4))
                    .map(|_| (1 + m.rng.below(2), entries[m.rng.below(entries.len() as u64) as usize].1))
                    .filter(|(_, target)| target != place)
                    .collect();
                all.sort();
                all.dedup();
                all
            };
            let (was, now) = (related(self), related(self));
            if was.is_empty() {
                continue;
            }
            let (from, to) = (strong(&was), strong(&now));
            let mut records = vec![self.set(*place, relations_field(), true, &from)];
            let last = if from != to && self.rng.below(2) == 0 {
                records.push(self.edit(*place, relations_field(), true, &from, &to));
                now
            } else {
                was
            };
            last.into_iter().for_each(|of| lists.entry(of).or_default().push(*place));
            out.push(records);
        }
        for ((kind, target), sources) in lists.iter().filter(|(_, s)| s.len() > 1) {
            let to = |m: &mut Maker| if m.rng.below(2) == 0 { Where::First } else { Where::Last };
            out.push(sources.iter().map(|s| relation_place(*s, *kind, *target, to(self))).collect());
        }
        out
    }

    fn character(&mut self, e: u64, books: &[u64]) -> Vec<Record> {
        self.another_run();
        let mut out = self.versions(e, code(NAME), false, |m| m.words(2));
        out.push(self.set(e, code(NAME), false, "Named"));
        out.push(create(e, CHARACTER, &format!("{e}.png")));
        let from = self.rng.below(books.len() as u64) as usize;
        for (item, book) in (0..self.rng.below(3)).zip(&books[from..]) {
            out.extend(link(e, item, item, *book));
            if self.rng.below(4) == 0 {
                out.push(unlink(e, item));
            }
        }
        out
    }

    fn library(&mut self) -> Vec<Vec<Record>> {
        let books: Vec<u64> = (0..1 + self.rng.below(6)).map(|_| self.id()).collect();
        let mut out: Vec<_> = books.iter().flat_map(|b| self.lorebook(*b)).collect();
        for _ in 0..self.rng.below(4) {
            let e = self.id();
            let at = if self.rng.below(2) == 0 { out.len() } else { self.rng.below(out.len() as u64) as usize };
            // Commits refuse a link to a lorebook that isn't there yet.
            let at = at.max(out.iter().rposition(|c| c.iter().any(|r| r.kind.name == "entityCreate" && r.values[1] == Value::UInt(books::BOOK))).unwrap() + 1);
            let made = self.character(e, &books);
            out.insert(at, made);
        }
        out
    }
}

fn load(s: &Store, groups: &[Vec<Record>], rng: &mut Rng, budget: Option<usize>) -> StoreResult<bulk::LoadStats> {
    let mut l = s.loader_in(budget)?;
    let mut rest = groups;
    while !rest.is_empty() {
        let (now, later) = rest.split_at((1 + rng.below(9) as usize).min(rest.len()));
        l.add(now.concat())?;
        rest = later;
    }
    l.finish()
}

fn made(name: &str) -> (std::path::PathBuf, Store) {
    let dir = temp_dir(name);
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    (dir, s)
}

/// The store in `dir` with everything derived again from its log, as commits derive it.
fn replayed(dir: &Path) -> Store {
    fs::remove_dir_all(dir.join("runs")).unwrap();
    let s = Store::open_in(dir, SMALL, pool()).unwrap();
    settle(&s);
    s
}

/// `entries` without the numbers of links, which go by the order that characters are derived in.
fn derived(s: &Store) -> BTreeMap<Vec<u8>, Vec<u8>> {
    let mut all = entries(s);
    for (_, v) in all.iter_mut().filter(|(k, _)| k.starts_with(&kinds::key::of(books::LINKED))) {
        *v = books::linked_bytes(books::parse_linked(v).unwrap().0, None);
    }
    all
}

fn seeds() -> std::ops::Range<u64> {
    let n = |name: &str, or: u64| std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(or);
    let base = n("ST_MODEL_BASE", 0);
    base..base + n("ST_MODEL_SEEDS", 40)
}

#[test]
fn a_bulk_load_of_lorebooks_gives_the_same_store_as_commits() {
    for seed in seeds() {
        let (dir, s) = made("bulkentries");
        let (other, committed) = made("bulkentriescommits");
        let mut m = Maker::new(seed);
        if seed % 3 == 0 {
            for groups in [m.lorebook(5), m.library().into_iter().take(1).collect()] {
                for c in groups {
                    s.commit_wait_current(c.clone()).unwrap();
                    committed.commit_wait_current(c).unwrap();
                }
            }
        }
        let groups = m.library();
        for c in &groups {
            committed.commit_wait_current(c.clone()).unwrap_or_else(|e| panic!("seed {seed}: {e}"));
        }
        let budget = (seed % 2 == 0).then_some(1 + m.rng.below(1 << 16) as usize);
        load(&s, &groups, &mut m.rng, budget).unwrap_or_else(|e| panic!("seed {seed}: {e}"));
        settle(&s);
        settle(&committed);
        let when = format!("seed {seed}, budget {budget:?}");
        assert_same(&indexed(&committed), &indexed(&s), &when);
        assert_same(&values(&committed), &values(&s), &when);
        let loaded = derived(&s);
        drop(s);
        let s = replayed(&dir);
        assert_same(&derived(&s), &loaded, &format!("{when}, derived again"));
        drop((s, committed));
        fs::remove_dir_all(&dir).unwrap();
        fs::remove_dir_all(&other).unwrap();
    }
}

#[test]
fn a_store_goes_on_after_a_bulk_load_of_lorebooks() {
    for seed in 0..10 {
        let (dir, s) = made("bulkthen");
        let (other, committed) = made("bulkthencommits");
        let mut m = Maker::new(seed + 500);
        let groups = m.library();
        for c in &groups {
            committed.commit_wait_current(c.clone()).unwrap();
        }
        load(&s, &groups, &mut m.rng, (seed % 2 == 0).then_some(1)).unwrap();
        let of_type = |kind: u64| -> Vec<u64> {
            let creates = groups.iter().flatten().filter(|r| r.kind.name == "entityCreate" && r.values[1] == Value::UInt(kind));
            creates.map(|r| kinds::id(r, 0)).collect()
        };
        let (books, all) = (of_type(books::BOOK), of_type(ENTRY));
        let mut then = vec![m.lorebook(1_000_000), vec![vec![binned(Thing::Entity(books[0]), None, 1)]]].concat();
        m.change = 1000 * RUN;
        for (i, e) in all.iter().enumerate().take(6) {
            then.push(match i % 3 {
                0 => vec![binned(Thing::Entity(*e), None, 2)],
                1 => {
                    let place = m.id() + 2_000_000;
                    let value = place_value(place, *e, 3, None);
                    let c = m.change();
                    vec![as_change(c, value), create(place, PLACE, "1000000:900")]
                }
                _ => vec![m.set(*e, code(CONTENT), false, "written afterward")],
            });
            if i % 3 == 1 {
                break;
            }
        }
        then.push(vec![emptied(Thing::Entity(books[0]))]);
        for c in then {
            for s in [&s, &committed] {
                s.commit_wait_current(c.clone()).unwrap_or_else(|e| panic!("seed {seed}: {e}"));
                settle(s);
            }
        }
        let when = format!("seed {seed}");
        assert_same(&indexed(&committed), &indexed(&s), &when);
        assert_same(&values(&committed), &values(&s), &when);
        drop((s, committed));
        fs::remove_dir_all(&dir).unwrap();
        fs::remove_dir_all(&other).unwrap();
    }
}

#[test]
fn a_fault_during_a_bulk_load_of_lorebooks_loads_all_or_nothing() {
    let points = std::env::var("ST_FAULT_POINTS").map_or(25, |n| n.parse().unwrap());
    for seed in crate::keyspace::exec::sim_seeds(2) {
        let mut m = Maker::new(seed + 900);
        let (first, groups) = (m.lorebook(5), m.library());
        let run = |dir: &Path, fault: Option<(u64, Fault)>| {
            let s = Store::open_in(dir, SMALL, pool()).unwrap();
            for c in &first {
                s.commit_wait_current(c.clone()).unwrap();
            }
            s.inner.ks.freeze_at(s.durable_end());
            s.inner.ks.wait_flushed().unwrap();
            let faults = Faults::install(dir, fault, seed);
            let inner = s.inner.clone();
            let mut loaded = false;
            catch_crash(|| {
                let s = std::mem::ManuallyDrop::new(s);
                loaded = load(&s, &groups, &mut Rng(seed), Some(1)).is_ok();
                std::mem::ManuallyDrop::into_inner(s).abandon();
            });
            inner.lock.lock().unwrap().take();
            (loaded, faults)
        };
        let read = |s: &Store| {
            settle(s);
            let mut all = indexed(s);
            all.extend(values(s));
            all
        };
        let (dir, s) = made("bulkfault");
        for c in &first {
            s.commit_wait_current(c.clone()).unwrap();
        }
        let before = read(&s);
        load(&s, &groups, &mut Rng(seed), None).unwrap();
        let after = read(&s);
        drop(s);
        fs::remove_dir_all(&dir).unwrap();

        let dir = temp_dir("bulkfault");
        let (loaded, faults) = run(&dir, None);
        assert!(loaded);
        let ops = faults.ops();
        drop(faults);
        fs::remove_dir_all(&dir).unwrap();
        for fault in [Fault::Crash, Fault::Torn, Fault::Eio] {
            for n in (0..points.min(ops)).map(|i| 1 + i * ops / points.min(ops)) {
                let at = format!("seed {seed}, {fault:?} at operation {n} of {ops}");
                let dir = temp_dir("bulkfault");
                let (loaded, faults) = run(&dir, Some((n, fault)));
                if fault != Fault::Eio {
                    faults.crash_cut();
                }
                drop(faults);
                let s = Store::open_in(&dir, SMALL, pool()).unwrap_or_else(|e| panic!("{at}: {e}"));
                let found = read(&s);
                if loaded || found != before {
                    assert_same(&after, &found, &at);
                }
                let more = Maker { next: 5_000_000, run: 2000, ..Maker::new(seed) }.lorebook(4_999_999);
                load(&s, &more, &mut Rng(1), None).unwrap_or_else(|e| panic!("{at}, another load: {e}"));
                drop(s);
                fs::remove_dir_all(&dir).unwrap();
            }
        }
    }
}

#[test]
fn a_bulk_load_refuses_what_commits_refuse_of_lorebooks() {
    let (dir, s) = made("bulkrefuses");
    let entry = |e: u64, place: u64, key: &str| {
        vec![create(e, ENTRY, &e.to_string()), place_value(place, e, 1, None), create(place, PLACE, key)]
    };
    s.commit_wait(vec![new_book(1)]).unwrap();
    s.commit_wait(entry(2, 3, "1:0")).unwrap();
    let before = entries(&s);
    let related = |from: u64, to: u64, kind: u64| hist_set(from, relations_field(), true, &strong(&[(kind, to)]));
    let kind = |book: u64| hist_set(book, relation_kind_field(IN), false, "in");
    let hold = || vec![new_book(10), kind(10)];
    let with = |more: Vec<Vec<Record>>| [vec![hold()], vec![entry(11, 12, "10:0")], more].concat();
    let refused: Vec<(&str, Vec<Vec<Record>>, &str)> = vec![
        ("an entry without a place", vec![hold(), vec![create(11, ENTRY, "11")]], "without a place"),
        ("a place without an entry", with(vec![vec![place_value(14, 99, 1, None), create(14, PLACE, "10:1")]]), "99"),
        ("an entry in two lorebooks", with(vec![vec![new_book(20), place_value(14, 11, 1, None), create(14, PLACE, "20:0")]]), "one place"),
        ("a place in no lorebook", vec![entry(11, 12, "77:0")], "no lorebook 77"),
        ("two places with one key", with(vec![entry(13, 14, "10:0")]), "key"),
        ("a relation to nothing", with(vec![vec![related(12, 55, IN)]]), "never an entry"),
        ("a relation to another lorebook's", with(vec![vec![new_book(20)], entry(21, 22, "20:0"), vec![related(12, 22, IN)]]), "never an entry"),
        ("a relation of no kind", with(vec![entry(13, 14, "10:1"), vec![related(12, 14, OWES)]]), "doesn't define"),
        ("an edit of nothing", with(vec![vec![Maker::new(0).edit(11, code(CONTENT), false, "a", "b")]]), "no value"),
        ("a value set again", with(vec![vec![hist_set(11, code(CONTENT), false, "a"), hist_set(11, code(CONTENT), false, "a")]]), "changes nothing"),
        (
            "a change twice, in two lorebooks",
            with(vec![vec![new_book(20)], entry(21, 22, "20:0"), [11, 21].map(|e| as_change(7, hist_set(e, code(CONTENT), false, "a"))).into()]),
            "change 7 exists",
        ),
        ("a change of a stored entry", vec![vec![hist_set(2, code(CONTENT), false, "a")]], "can't change"),
        ("values before the entry", vec![hold(), vec![hist_set(11, code(CONTENT), false, "a")], entry(11, 12, "10:0")], "before"),
        ("into the bin", with(vec![vec![binned(Thing::Entity(11), None, 1)]]), "can't be bulk loaded"),
    ];
    for (what, groups, why) in refused {
        let mut l = s.loader_in(None).unwrap();
        let result = groups.into_iter().try_for_each(|g| l.add(g)).and_then(|()| l.finish().map(drop));
        let said = result.expect_err(what).to_string();
        assert!(said.contains(why), "{what}: {said}");
        assert_same(&before, &entries(&s), what);
    }

    let mut l = s.loader_in(None).unwrap();
    l.add(with(vec![]).concat()).unwrap();
    s.commit_wait(vec![new_book(50)]).unwrap();
    assert!(l.finish().unwrap_err().to_string().contains("changed during"));

    let into_stored = [entry(31, 32, "1:5"), entry(33, 34, "1:6")];
    load(&s, &into_stored, &mut Rng(1), None).unwrap();
    let held = s.chat_query(|v| Ok(places::all_places(v, 1)?.iter().map(|p| p.entry).collect::<Vec<_>>())).unwrap();
    assert_eq!(held, [2, 31, 33]);
    assert!(s.commit_wait(entry(41, 42, "1:6")).is_err(), "its key is taken");
    assert!(s.chat_query(|v| library::entity_info(v, 10)).unwrap().is_none());
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_lorebook_too_large_to_hold_is_spilled() {
    let (dir, s) = made("bulklarge");
    let mut m = Maker::new(3);
    let mut groups = vec![vec![new_book(5)]];
    let ids: Vec<(u64, u64)> = (0..300).map(|_| (m.id(), m.id())).collect();
    groups.extend((0..).zip(&ids).map(|(uid, (e, p))| m.entry(*e, *p, 5, uid)));
    let stats = load(&s, &groups, &mut m.rng, Some(1 << 20)).unwrap();
    assert!(stats.spills + stats.memory_runs > 3 && stats.revisits == 0, "{stats:?}");
    let loaded = derived(&s);
    drop(s);
    let s = replayed(&dir);
    assert_same(&derived(&s), &loaded, "derived again");
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}
