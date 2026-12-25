//! Lorebooks and entries whose log records are damaged, in and out of the recycle bin and erased. Each store has a twin
//! without damage that the same is done to.
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use super::bin::Thing;
use super::bin_tests::{SMALL, assert_same, binned, emptied, entries, pool, restored, settle, temp_dir};
use super::books::{ENTRY, PLACE};
use super::damage_tests::{damaged, records_of};
use super::entry_label::{COMMENT, CONTENT, names_field};
use super::library::item_field;
use super::place_records::{create, hist_set, new_book, next_change, place_value};
use super::references::{self, MentionName};
use super::relations::{self, relations_field};
use super::relations_tests::{IN, OWES, rec, strong};
use super::*;
use crate::log::format::get_uvarint;
use crate::search::Scope;
use crate::search::query::Clause;

const LORE: u64 = 1;
const OTHER: u64 = 2;
const ENTRIES: u64 = 8;
/// In both lorebooks.
const SHARED: u64 = 3;
/// Taken out of `LORE`, so only in `OTHER`.
const TAKEN_OUT: u64 = 5;

fn entry(i: u64) -> u64 {
    100 + i
}

fn place(i: u64) -> u64 {
    200 + i
}

fn other_place(i: u64) -> u64 {
    300 + i
}

fn made(i: u64) -> Vec<Record> {
    let (e, p) = (entry(i), place(i));
    let long = "x".repeat(400);
    let key = item_field(references::KEYS, 0);
    let put = |n: u64| Value::UInt(n);
    let mut out = vec![
        create(e, ENTRY, &e.to_string()),
        hist_set(e, FieldRef::Code(COMMENT), false, &format!("title{i}")),
        hist_set(e, FieldRef::Code(CONTENT), false, &format!("word{i} {long}")),
        hist_set(e, FieldRef::Code(110), true, &i.to_string()),
        hist_set(e, key, false, &format!("key{i}")),
        rec(
            "histPlace",
            vec![Value::Id(e), put(0), put(0), put(0), Value::Id(next_change()), Value::Time(0), Value::Absent, Value::Absent],
        ),
        hist_set(e, names_field(), true, &format!(r#"["key{i}"]"#)),
        place_value(p, e, i, Some(i as f64)),
        create(p, PLACE, &format!("{LORE}:{i}")),
    ];
    if i == SHARED || i == TAKEN_OUT {
        let o = other_place(i);
        out.extend([place_value(o, e, i, None), create(o, PLACE, &format!("{OTHER}:{i}"))]);
    }
    out
}

/// The commits that make the store.
fn commits() -> Vec<Vec<Record>> {
    // Not `LORE` first: `entries` takes a location at the log's start for an empty count.
    let mut out = vec![vec![
        new_book(OTHER),
        new_book(LORE),
        hist_set(LORE, FieldRef::Code(library::NAME), false, "Lore"),
        hist_set(LORE, relations::relation_kind_field(IN), false, "in"),
        hist_set(LORE, relations::relation_kind_field(OWES), false, "owes"),
    ]];
    out.extend((1..=ENTRIES).map(made));
    let related = |i: u64| {
        let next = i % ENTRIES + 1;
        hist_set(place(i), relations_field(), true, &strong(&[(IN, place(next)), (OWES, place(1))]))
    };
    out.push((1..=ENTRIES).map(related).collect());
    out.push(vec![rec(
        "histEntityDelete",
        vec![Value::Id(place(TAKEN_OUT)), Value::Id(next_change()), Value::Time(0), Value::Absent, Value::Absent],
    )]);
    // So that nothing of the above is in the file that is still written.
    out.extend((0..20).map(|n| vec![hist_set(OTHER, FieldRef::Key(format!("filler{n}").into_bytes()), false, &"y".repeat(400))]));
    out
}

struct Twins {
    whole: Store,
    broken: Store,
    dirs: [PathBuf; 2],
}

impl Twins {
    /// `broken` has all records of `of` damaged.
    fn new(of: &[u64]) -> Twins {
        let dirs = [temp_dir("entries-whole"), temp_dir("entries-broken")];
        let commits = commits();
        let filled = |dir: &Path| {
            let s = Store::open_in(dir, SMALL, pool()).unwrap();
            for c in &commits {
                s.commit_wait_current(c.clone()).unwrap();
            }
            settle(&s);
            s
        };
        let whole = filled(&dirs[0]);
        let broken = filled(&dirs[1]);
        let positions = of.iter().flat_map(|e| positions_of(&broken, *e)).collect::<std::collections::BTreeSet<_>>();
        let broken = damaged(broken, &dirs[1], positions.into_iter().collect());
        Twins { whole, broken, dirs }
    }

    fn both(&self, r: Record) {
        for s in [&self.whole, &self.broken] {
            s.commit_wait_current(vec![r.clone()]).unwrap();
            settle(s);
        }
    }

    fn assert_twins(&self, when: &str) {
        assert_same(&shape(&self.whole), &shape(&self.broken), when);
        for i in 1..=ENTRIES {
            for (book, p) in [(LORE, place(i)), (OTHER, other_place(i))] {
                let [a, b] = [&self.whole, &self.broken].map(|s| (found(s, book, &format!("word{i}")), mentions(s, book, &format!("word{i}"))));
                assert_eq!(a, b, "{when}: {p}");
            }
        }
    }

    fn removed(self) {
        let Twins { whole, broken, dirs } = self;
        drop((whole, broken));
        for d in dirs {
            fs::remove_dir_all(d).unwrap();
        }
    }
}

fn positions_of(s: &Store, e: u64) -> Vec<u64> {
    match s.scan(&key::id(history::DELETION, e), &key::prefix_end(&key::id(history::DELETION, e)), 1).unwrap().first() {
        Some((_, b)) => vec![get_uvarint(b, &mut 0).unwrap()],
        None => records_of(s, e),
    }
}

/// What the store holds, but for where in the log it is.
fn shape(s: &Store) -> BTreeMap<Vec<u8>, Vec<u8>> {
    const VALUES: &[u64] = &[
        book_stats::STAT_FIELD,
        book_stats::STAT_ENTRY,
        book_stats::STAT_BOOK,
        references::KEY_ITEMS_BY_TEXT,
        references::KEY_ENTRIES_BY_TEXT,
        references::NAMES_BY_FOLD,
        references::NAMES_CHECKED_ONE_BY_ONE,
        name_suggestion::NAMES_STATE_OF_ENTRY,
        name_suggestion::SUGGESTED_ENTRIES,
        name_suggestion::NAME_SUGGESTION_COUNTS,
        relations::RELATIONS_OF_ENTRY,
        relations::TARGETS_IN_USE_BY_KIND,
        relations::DELETION_IN_PROGRESS,
        relations::RESTORE_IN_PROGRESS,
        relations::RETAINED_RELATIONS_BY_TARGET,
        relations::RETAINED_RELATIONS_BY_KIND,
        relations::RELATIONS_OF_DELETED_ENTRIES_BY_KIND,
        sorts::SORTED_EDGE,
        sorts::SORTED_LEAF,
        history::DELETED,
        places::PLACES,
        places::BOOK_ORDER,
        places::HOLDERS,
        places::BOOKS_ERASING,
        books::BOOKS,
    ];
    const KEYS: &[u64] = &[key::HEAD, key::ITEM, key::ITEM_AT, key::ENTITY, key::ENTITY_KEY, history::HIST, history::DELETION, history::KEEP, history::PURGE];
    let mut out = BTreeMap::new();
    for (k, v) in entries(s) {
        let structure = crate::keyspace::val::get_u64(&k, &mut 0).unwrap();
        if VALUES.contains(&structure) {
            out.insert(k, v);
        } else if KEYS.contains(&structure) {
            out.insert(k, Vec::new());
        }
    }
    out
}

fn found(s: &Store, book: u64, word: &str) -> Vec<u64> {
    let clause = Clause { text: word.as_bytes().to_vec(), fields: None, negate: false, quoted: false };
    let page = s
        .derived(|v| {
            world_search::relevance_page(v, s.search_stats(), Scope::book(book), &[clause], Vec::new(), None, 50, &mut Vec::new())
        })
        .unwrap();
    page.entries.into_iter().map(|(doc, _)| doc).collect()
}

fn mentions(s: &Store, book: u64, word: &str) -> String {
    let name = MentionName { text: word.as_bytes().to_vec(), regex_flags: None };
    format!("{:?}", s.derived(|v| references::mention_candidates(v, book, &[name], None, 1)).unwrap())
}

/// The things that are damaged at a time: each record holder of an entry, all of them, and everything.
fn choices(i: u64) -> Vec<Vec<u64>> {
    let mut of = vec![entry(i), place(i)];
    if i == SHARED || i == TAKEN_OUT {
        of.push(other_place(i));
    }
    let mut out: Vec<Vec<u64>> = of.iter().map(|e| vec![*e]).collect();
    out.push(of);
    out.push(everything());
    out
}

fn everything() -> Vec<u64> {
    let mut out = vec![LORE, other_place(SHARED), other_place(TAKEN_OUT)];
    out.extend((1..=ENTRIES).flat_map(|i| [entry(i), place(i)]));
    out
}

#[test]
fn a_damaged_entry_goes_to_the_bin_comes_back_and_is_erased() {
    for i in [2, SHARED, TAKEN_OUT] {
        for of in choices(i) {
            let when = |what: &str| format!("entry {i}, damaged {of:?}, {what}");
            let t = Twins::new(&of);
            t.assert_twins(&when("before"));
            let item = Thing::Entity(entry(i));
            for round in 1..=2 {
                t.both(binned(item, None, 7));
                t.assert_twins(&when(&format!("in the bin {round}")));
                assert_eq!(found(&t.broken, LORE, &format!("word{i}")), Vec::<u64>::new(), "{}", when("in the bin"));
                t.both(restored(item));
                t.assert_twins(&when(&format!("restored {round}")));
            }
            t.both(binned(item, None, 8));
            t.both(emptied(item));
            t.assert_twins(&when("erased"));
            assert_eq!(t.broken.derived(|v| library::entity_info(v, entry(i))).unwrap(), None);
            t.removed();
        }
    }
}

#[test]
fn a_damaged_lorebook_with_damaged_entries_goes_to_the_bin_comes_back_and_is_erased() {
    for of in [vec![LORE], vec![entry(2), place(4)], everything()] {
        let when = |what: &str| format!("damaged {of:?}, {what}");
        let t = Twins::new(&of);
        let item = Thing::Entity(LORE);
        for r in [binned(item, None, 7), restored(item)] {
            t.both(r);
            t.assert_twins(&when("binned and restored"));
        }
        // An entry that is in the bin itself when its lorebook is erased.
        t.both(binned(Thing::Entity(entry(4)), None, 7));
        t.both(binned(item, None, 8));
        t.assert_twins(&when("in the bin"));
        t.both(emptied(item));
        t.assert_twins(&when("erased"));
        t.broken
            .derived(|v| {
                assert_eq!(places::place(v, place(2))?, None);
                assert!(places::place(v, other_place(SHARED))?.is_some());
                Ok(())
            })
            .unwrap();
        t.removed();
    }
}
