use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use super::bin::Thing;
use super::bin_tests::{binned, named, restored};
use super::books::{self, ENTRY, EntryKey, PLACE};
use super::chat_query::Js;
use super::place_records::{entry_of, new_book, place_value, placed};
use super::places;
use super::library::{self, BY_NAME, CHARACTER, NAME};
use super::library_query::{Filter, Query, Sort};
use super::*;
use crate::log::format::{FieldRef, Record, Value, kind_by_name};

fn temp_dir(name: &str) -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    let dir = st_test_run_root::run_root().join(format!(
        "st-engine-books-{}-{name}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&dir);
    dir
}

const SMALL: StoreConfig = StoreConfig {
    log: log::Config {
        block_size: 256,
        file_target: 8192,
    },
    ks: KsConfig {
        log_bytes: 16 << 10,
        fan_in: 3,
        block_size: 512,
        max_frozen: 1,
    },
    live_fraction: 0.5,
    relocate_bytes: 1024,
};

fn pool() -> Arc<Pool> {
    Pool::new(64 << 10, 256 << 10, 4, 1, 2, 2)
}

fn rec(kind: &str, values: Vec<Value>) -> Record {
    Record::new(kind_by_name(kind).unwrap(), values).unwrap()
}

fn text(s: &str) -> Value {
    Value::Text(s.as_bytes().to_vec())
}

fn create(e: u64, kind: u64, key: &str) -> Record {
    rec(
        "entityCreate",
        vec![Value::Id(e), Value::UInt(kind), text(key), Value::F64(0.0)],
    )
}

fn update(e: u64, kind: u64, key: &str) -> Record {
    rec(
        "entityUpdate",
        vec![Value::Id(e), Value::UInt(kind), text(key), Value::F64(0.0)],
    )
}

fn delete(e: u64) -> Record {
    rec("entityDelete", vec![Value::Id(e)])
}

fn defined(book: u64, on: bool) -> Record {
    let f = Value::Field(FieldRef::Code(books::DEFINED));
    if on {
        rec(
            "jsonValue",
            vec![
                Value::Sel(0, book),
                f,
                text(""),
                Value::Absent,
                Value::Absent,
            ],
        )
    } else {
        rec(
            "valueDelete",
            vec![Value::Sel(0, book), f, Value::Absent, Value::Absent],
        )
    }
}

fn place_item(owner: u64, item: u64, position: u64) -> Record {
    rec("itemPlace", vec![Value::Id(owner), Value::UInt(0), Value::UInt(item), Value::UInt(position)])
}

/// `placed`, at `position`.
fn placed_at(place: u64, key: &str, position: u64) -> Vec<Record> {
    let entry = entry_of(place);
    vec![
        create(entry, ENTRY, &entry.to_string()),
        place_value(place, entry, position, None),
        create(place, PLACE, key),
    ]
}

fn erase_entry(place: u64) -> Record {
    delete(entry_of(place))
}

fn link_field(item: u64) -> FieldRef {
    FieldRef::Code(library::ITEM_BASE + item * library::LISTS + books::LINKS)
}

fn link_text(e: u64, item: u64, t: &str) -> Record {
    rec(
        "textValue",
        vec![
            Value::Sel(0, e),
            Value::Field(link_field(item)),
            text(t),
            Value::Absent,
            Value::Absent,
        ],
    )
}

fn link_place(e: u64, item: u64, position: u64) -> Record {
    rec(
        "itemPlace",
        vec![
            Value::Id(e),
            Value::UInt(books::LINKS),
            Value::UInt(item),
            Value::UInt(position),
        ],
    )
}

pub(super) fn link(e: u64, item: u64, position: u64, book: u64) -> Vec<Record> {
    vec![
        link_place(e, item, position),
        link_text(e, item, &book.to_string()),
    ]
}

pub(super) fn unlink(e: u64, item: u64) -> Record {
    rec(
        "itemDelete",
        vec![Value::Id(e), Value::UInt(books::LINKS), Value::UInt(item)],
    )
}

fn forward(from: u64, into: u64) -> Record {
    rec("bookForward", vec![Value::Id(from), Value::Id(into)])
}

fn read<T>(s: &Store, f: impl FnOnce(&derive::View) -> StoreResult<T>) -> T {
    s.chat_query(f).unwrap()
}

fn field<'a>(o: &'a Js, name: &str) -> &'a Js {
    let Js::Obj(fields) = o else {
        panic!("not an object: {o:?}")
    };
    &fields.iter().find(|(k, _)| *k == name).unwrap().1
}

#[derive(Default)]
struct Entry {
    key: String,
    position: u64,
    index: Option<f64>,
}

#[derive(Default)]
struct Model {
    books: BTreeMap<u64, BTreeMap<u64, Entry>>,
}

impl Model {
    fn check(&self, s: &Store) {
        for (book, entries) in &self.books {
            let mut want: Vec<(u64, u64)> = entries.iter().map(|(e, x)| (x.position, *e)).collect();
            want.sort();
            let mut got = Vec::new();
            let mut after = None;
            loop {
                let page = read(s, |v| places::entries_page(v, *book, after, None, 7));
                let Js::Arr(list) = field(&page, "entries") else {
                    panic!()
                };
                for x in list {
                    let (Js::Big(id), Js::Num(p)) = (field(x, "id"), field(x, "position")) else {
                        panic!()
                    };
                    got.push((*p as u64, *id));
                    after = Some((*p as u64, *id));
                }
                if *field(&page, "more") != Js::Bool(true) {
                    break;
                }
            }
            assert_eq!(got, want, "book {book}");
            let free = (0..)
                .find(|n| !entries.values().any(|x| x.key == n.to_string()))
                .unwrap();
            let max = entries
                .values()
                .filter_map(|x| x.index.or_else(|| x.key.parse().ok()))
                .reduce(f64::max);
            let numbers = read(s, |v| books::book_numbers(v, *book));
            assert_eq!(
                *field(&numbers, "freeKey"),
                Js::Num(free as f64),
                "book {book}"
            );
            match (field(&numbers, "maxIndex"), max) {
                (Js::Null, None) => {}
                (Js::Num(g), Some(w)) if *g == w => {}
                (g, w) => panic!("book {book}: max index {g:?}, want {w:?}"),
            }
        }
    }
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
}

fn step(s: &Store, m: &mut Model, rng: &mut Rng, next: &mut u64) {
    let book = if rng.next().is_multiple_of(2) { 1 } else { 2 };
    let entries = m.books.get_mut(&book).unwrap();
    match rng.next() % 4 {
        0 | 1 => {
            let k = if rng.next().is_multiple_of(5) {
                format!("k{}", rng.next() % 9)
            } else {
                (rng.next() % 30).to_string()
            };
            let id = *next;
            let ek = books::entry_key(book, &EntryKey::parse(k.as_bytes()));
            // Few enough that some are the same.
            let position = rng.next() % 40;
            let r = placed_at(id, std::str::from_utf8(&ek).unwrap(), position);
            let taken = entries.values().any(|x| x.key == k);
            match s.commit_wait_current(r) {
                Ok(_) => {
                    assert!(!taken, "{k} stored twice");
                    *next += 1;
                    entries.insert(
                        id,
                        Entry {
                            key: k,
                            position,
                            index: None,
                        },
                    );
                }
                Err(StoreError::Rejected(_)) => assert!(taken, "{k} refused"),
                Err(e) => panic!("{e}"),
            }
        }
        2 if !entries.is_empty() => {
            let ids: Vec<u64> = entries.keys().copied().collect();
            let e = ids[(rng.next() % ids.len() as u64) as usize];
            s.commit_wait_current(vec![erase_entry(e)]).unwrap();
            entries.remove(&e);
        }
        3 if !entries.is_empty() => {
            let ids: Vec<u64> = entries.keys().copied().collect();
            let e = ids[(rng.next() % ids.len() as u64) as usize];
            let x = match rng.next() % 6 {
                0 => None,
                n => Some((rng.next() % 50) as f64 - n as f64),
            };
            let position = rng.next() % 40;
            let entry = entries.get_mut(&e).unwrap();
            if (entry.position, entry.index) == (position, x) {
                return;
            }
            s.commit_wait_current(vec![place_value(e, entry_of(e), position, x)]).unwrap();
            (entry.position, entry.index) = (position, x);
        }
        _ => {}
    }
}

#[test]
fn entry_indexes_follow_every_change() {
    let dir = temp_dir("entries");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    s.commit_wait_current(vec![
        defined(1, true),
        new_book(1),
        new_book(2),
    ])
    .unwrap();
    let mut m = Model::default();
    m.books.insert(1, BTreeMap::new());
    m.books.insert(2, BTreeMap::new());
    let mut rng = Rng(0x2545_f491_4f6c_dd1d);
    let mut next = 100;
    for _ in 0..800 {
        step(&s, &mut m, &mut rng, &mut next);
    }
    m.check(&s);
    s.close();
    drop(s);
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    m.check(&s);
    for _ in 0..300 {
        step(&s, &mut m, &mut rng, &mut next);
    }
    s.abandon();
    std::mem::forget(s);
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    m.check(&s);
    for _ in 0..3000 {
        step(&s, &mut m, &mut rng, &mut next);
    }
    for _ in 0..20 {
        s.inner.ks.freeze_at(s.durable_end());
        s.inner.ks.wait_flushed().unwrap();
        s.wake_cleaner();
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let st = s.stats();
    assert!(st.cleaned_files > 0 && st.relocated_records > 0, "{st:?}");
    m.check(&s);
    s.close();
    drop(s);
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    m.check(&s);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn sequential_entries_rewrite_one_free_entry() {
    let dir = temp_dir("free-churn");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    s.commit_wait_current(vec![new_book(1)]).unwrap();
    for n in 0..40u64 {
        s.commit_wait_current(placed(10 + n, &format!("1:{n}"), None)).unwrap();
    }
    let n = read(&s, |v| books::book_numbers(v, 1));
    assert_eq!(*field(&n, "freeKey"), Js::Num(40.0));
    let free = key::id(books::FREE, 1);
    let v = s.inner.ks.version();
    let held: Vec<bool> = v.mems[0]
        .read()
        .unwrap()
        .iter()
        .filter(|(k, _)| k.starts_with(&free))
        .map(|(_, val)| matches!(val, crate::keyspace::val::Val::Del))
        .collect();
    assert_eq!(held, vec![false]);
    s.close();
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn entry_needs_book_and_unique_key() {
    let dir = temp_dir("refusals");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    s.commit_wait_current(vec![new_book(1), create(2, CHARACTER, "c.png")])
        .unwrap();
    let rejected = |r: Vec<Record>| matches!(s.commit_wait_current(r), Err(StoreError::Rejected(_)));
    for (key, why) in [("2:0", "in a character"), ("9:0", "in no book"), ("x", "a key with no book")] {
        assert!(rejected(placed(10, key, None)), "{why}");
    }
    let loose = entry_of(9);
    assert!(rejected(vec![create(loose, ENTRY, &loose.to_string())]), "an entry nothing holds");
    let mut misnamed = placed(9, "1:9", None);
    misnamed[0] = create(loose, ENTRY, "nine");
    assert!(rejected(misnamed), "an entry's key is its id");
    s.commit_wait_current(placed(10, "1:5", None)).unwrap();
    assert!(rejected(placed(11, "1:5", None)), "a key twice");
    assert!(rejected(vec![update(10, PLACE, "1:6")]), "a place re-keyed");
    let again = |place: u64, key: &str| vec![place_value(place, entry_of(10), 1, None), create(place, PLACE, key)];
    assert!(rejected(again(14, "1:14")), "an entry twice in a lorebook");
    assert!(rejected(vec![place_value(10, 99, 1, None)]), "a place of no entry");
    assert!(rejected(vec![delete(10)]), "the last place taken from an entry");
    s.commit_wait_current([placed(11, "1:05", None), placed(12, "1:9007199254740992", None)].concat())
        .unwrap();
    let n = read(&s, |v| books::book_numbers(v, 1));
    assert_eq!(*field(&n, "freeKey"), Js::Num(0.0));
    s.commit_wait_current(placed(13, "1:0", None)).unwrap();
    let n = read(&s, |v| books::book_numbers(v, 1));
    assert_eq!(*field(&n, "freeKey"), Js::Num(1.0));
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

/// The first lorebook of that name; 0 if there is none.
fn book_named(s: &Store, name: &str) -> u64 {
    let Js::Arr(found) = read(s, |v| books::named_js(v, name.as_bytes())) else { panic!() };
    found.first().map_or(0, |book| match field(book, "id") {
        Js::Big(id) => *id,
        other => panic!("{other:?}"),
    })
}

fn world_page(s: &Store, name: &str) -> Vec<u64> {
    let q = Query {
        filter: Filter {
            characters: true,
            world: Some(book_named(s, name)),
            ..Filter::default()
        },
        sort: Sort::Key {
            sort: BY_NAME,
            desc: false,
        },
        offset: 0,
        limit: 100,
        cursor: None,
        count: true,
        cap: 100_000,
    };
    let mut ids = s.library_page(&q).unwrap().ids;
    ids.sort();
    ids
}

fn world_total(s: &Store, name: &str) -> u64 {
    let q = Query {
        filter: Filter {
            characters: true,
            world: Some(book_named(s, name)),
            ..Filter::default()
        },
        sort: Sort::Key {
            sort: BY_NAME,
            desc: false,
        },
        offset: 0,
        limit: 100,
        cursor: None,
        count: true,
        cap: 100_000,
    };
    s.library_page(&q).unwrap().total.unwrap()
}

fn character(e: u64) -> Vec<Record> {
    vec![
        create(e, CHARACTER, &format!("c{e}.png")),
        rec(
            "textValue",
            vec![
                Value::Sel(0, e),
                Value::Field(FieldRef::Code(NAME)),
                text(&format!("c{e}")),
                Value::Absent,
                Value::Absent,
            ],
        ),
    ]
}

fn numbered(s: &Store, book: u64) -> Vec<u64> {
    let scope = library::Scope::World(books::scope_bytes(book));
    s.derived(|v| {
        let mut all = Vec::new();
        for fav in [false, true] {
            let n = library::counter(v, &library::count_key(&scope, library::Listed::Character, fav))?;
            let p = library::rand_prefix(&scope, library::Listed::Character, fav);
            let found = v.scan(&p, &key::prefix_end(&p), usize::MAX)?;
            assert_eq!(found.len() as i64, n);
            for (i, (_, e)) in found.iter().enumerate() {
                let e = library::parse_uvarint(e)?;
                assert_eq!(library::rank(v, &scope, e)?, Some(i as u64), "{book} {e}");
                all.push(e);
            }
        }
        all.sort();
        Ok(all)
    })
    .unwrap()
}

fn multi(s: &Store) -> Vec<u64> {
    let page = read(s, |v| books::multi_links_page(v, None, 100));
    let Js::Arr(ids) = field(&page, "ids") else {
        panic!()
    };
    ids.iter()
        .map(|i| match i {
            Js::Big(i) => *i,
            _ => panic!(),
        })
        .collect()
}

fn listed(s: &Store) -> Vec<(u64, String)> {
    let page = read(s, |v| books::books_page(v, None, 100));
    let Js::Arr(list) = field(&page, "books") else {
        panic!()
    };
    list.iter()
        .map(|b| match (field(b, "id"), field(b, "name")) {
            (Js::Big(id), Js::Text(k)) => (*id, String::from_utf8(k.clone()).unwrap()),
            _ => panic!(),
        })
        .collect()
}

fn resolved(s: &Store, book: u64) -> (u64, String, bool) {
    let r = read(s, |v| books::resolved(v, &[book]));
    let Js::Arr(list) = r else { panic!() };
    match (
        field(&list[0], "id"),
        field(&list[0], "name"),
        field(&list[0], "defined"),
    ) {
        (Js::Big(id), Js::Text(k), Js::Bool(d)) => (*id, String::from_utf8(k.clone()).unwrap(), *d),
        other => panic!("{other:?}"),
    }
}

#[test]
fn links_resolve_books_by_id() {
    let dir = temp_dir("links");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    let mut r = vec![
        defined(1, true),
        new_book(1),
        named(1, "lore"),
        named(2, "gone"),
        new_book(2),
    ];
    r.extend(character(10));
    r.extend(character(11));
    r.extend(link(10, 1, 100, 1));
    r.extend(link(11, 1, 100, 2));
    s.commit_wait_current(r).unwrap();
    assert_eq!(listed(&s), vec![(1, "lore".into())]);
    assert_eq!(world_page(&s, "lore"), vec![10]);
    assert_eq!(world_page(&s, "gone"), vec![11]);
    assert_eq!(world_page(&s, "none"), Vec::<u64>::new());
    assert_eq!(resolved(&s, 2), (2, "gone".into(), false));
    let rejected = |r: Vec<Record>| matches!(s.commit_wait_current(r), Err(StoreError::Rejected(_)));
    assert!(rejected(vec![delete(1)]), "a linked book isn't deleted");
    assert!(
        rejected(vec![forward(1, 2)]),
        "a defined book isn't forwarded"
    );
    assert!(rejected(link(10, 2, 200, 10)), "a link names a book");
    assert!(
        rejected(link(10, 2, 200, 1)),
        "a character links a book once"
    );
    assert!(
        rejected(vec![link_place(10, 2, 200), link_text(10, 2, "01")]),
        "a link's text is a book's id in canonical decimal"
    );
    s.commit_wait_current(vec![forward(2, 1), delete(2), named(1, "gone")])
        .unwrap();
    assert_eq!(listed(&s), vec![(1, "gone".into())]);
    assert_eq!(resolved(&s, 2), (1, "gone".into(), true));
    assert_eq!(world_page(&s, "gone"), vec![10, 11]);
    assert_eq!(world_page(&s, "lore"), Vec::<u64>::new());
    s.commit_wait_current(vec![defined(1, false)]).unwrap();
    assert_eq!(listed(&s), Vec::<(u64, String)>::new());
    assert_eq!(resolved(&s, 2), (1, "gone".into(), false));
    assert_eq!(world_page(&s, "gone"), vec![10, 11]);
    s.commit_wait_current(vec![unlink(10, 1)]).unwrap();
    assert_eq!(world_page(&s, "gone"), vec![11]);
    s.commit_wait_current(vec![delete(11)]).unwrap();
    assert_eq!(world_page(&s, "gone"), Vec::<u64>::new());
    assert_eq!(numbered(&s, 1), Vec::<u64>::new());
    s.close();
    drop(s);
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    assert_eq!(resolved(&s, 2), (1, "gone".into(), false));
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn several_books_have_one_name() {
    let dir = temp_dir("one-name");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    let there = |s: &Store| {
        let Js::Arr(found) = read(s, |v| books::named_js(v, b"lore")) else { panic!() };
        found
            .iter()
            .map(|b| match (field(b, "id"), field(b, "defined")) {
                (Js::Big(id), Js::Bool(defined)) => (*id, *defined),
                other => panic!("{other:?}"),
            })
            .collect::<Vec<_>>()
    };
    let book = |id: u64| vec![new_book(id), named(id, "lore"), defined(id, true)];
    s.commit_wait_current([book(3), book(1), vec![named(2, "lore"), new_book(2)]].concat()).unwrap();
    s.commit_wait_current(vec![new_book(4), defined(4, true), named(4, "a")]).unwrap();
    assert_eq!(there(&s), vec![(1, true), (2, false), (3, true)]);
    assert_eq!(listed(&s), vec![(4, "a".into()), (1, "lore".into()), (3, "lore".into())]);
    let pages = (0..4).scan(None::<(Vec<u8>, u64)>, |after, _| {
        let page = read(&s, |v| books::books_page(v, after.as_ref().map(|(n, b)| (&n[..], *b)), 1));
        let Js::Arr(found) = field(&page, "books") else { panic!() };
        let (Js::Big(id), Js::Text(name)) = (field(found.first()?, "id"), field(&found[0], "name")) else { panic!() };
        *after = Some((name.clone(), *id));
        Some((*id, matches!(field(&page, "more"), Js::Bool(true))))
    });
    assert_eq!(pages.collect::<Vec<_>>(), vec![(4, true), (1, true), (3, false)]);

    s.commit_wait_current(vec![binned(Thing::Entity(1), None, 1)]).unwrap();
    assert_eq!(there(&s), vec![(2, false), (3, true)]);
    s.commit_wait_current(vec![named(4, "lore")]).unwrap();
    s.commit_wait_current(vec![restored(Thing::Entity(1))]).unwrap();
    assert_eq!(there(&s), vec![(1, true), (2, false), (3, true), (4, true)]);
    s.commit_wait_current(vec![delete(3), named(1, "b"), defined(2, true)]).unwrap();
    let check = |s: &Store| {
        assert_eq!(there(s), vec![(2, true), (4, true)]);
        assert_eq!(listed(s), vec![(1, "b".into()), (2, "lore".into()), (4, "lore".into())]);
    };
    check(&s);
    let rejected = |r: Vec<Record>| matches!(s.commit_wait_current(r), Err(StoreError::Rejected(_)));
    assert!(rejected(vec![create(9, books::BOOK, "lore")]), "a book's key is its id");
    s.close();
    drop(s);
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    check(&s);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn character_links_list_per_scope() {
    let dir = temp_dir("link-list");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    let mut r = Vec::new();
    for (b, k) in [(1, "a"), (2, "b"), (3, "c")] {
        r.push(defined(b, true));
        r.extend([new_book(b), named(b, k)]);
    }
    r.extend(character(10));
    r.extend(character(11));
    s.commit_wait_current(r).unwrap();
    let mut r = link(10, 1, 100, 1);
    r.extend(link(10, 2, 200, 2));
    r.extend(link(10, 3, 300, 3));
    r.extend(link(11, 1, 100, 2));
    s.commit_wait_current(r).unwrap();
    for (k, want) in [("a", vec![10]), ("b", vec![10, 11]), ("c", vec![10])] {
        assert_eq!(world_page(&s, k), want, "{k}");
    }
    assert_eq!(numbered(&s, 1), vec![10]);
    assert_eq!(numbered(&s, 2), vec![10, 11]);
    assert_eq!(numbered(&s, 3), vec![10]);
    assert_eq!(multi(&s), vec![10]);
    let first = |e: u64| read(&s, |v| books::first_link(v, e));
    assert_eq!(first(10), Some(1));
    s.commit_wait_current(vec![link_place(10, 3, 50)]).unwrap();
    assert_eq!(first(10), Some(3));
    assert_eq!(world_page(&s, "c"), vec![10]);
    let rejected = |r: Vec<Record>| matches!(s.commit_wait_current(r), Err(StoreError::Rejected(_)));
    assert!(rejected(vec![link_text(10, 3, "2")]), "a book linked twice");
    s.commit_wait_current(vec![unlink(10, 2), link_text(10, 3, "2")])
        .unwrap();
    assert_eq!(world_page(&s, "c"), Vec::<u64>::new());
    assert_eq!(world_page(&s, "b"), vec![10, 11]);
    assert_eq!(numbered(&s, 2), vec![10, 11]);
    assert_eq!(numbered(&s, 3), Vec::<u64>::new());
    assert_eq!(first(10), Some(2));
    assert_eq!(multi(&s), vec![10]);
    s.commit_wait_current(vec![unlink(10, 3)]).unwrap();
    assert_eq!(multi(&s), Vec::<u64>::new());
    assert_eq!(first(10), Some(1));
    s.commit_wait_current(vec![link_place(10, 9, 10)]).unwrap();
    assert_eq!(first(10), None, "an empty first slot is no main world");
    assert_eq!(multi(&s), vec![10]);
    assert_eq!(world_page(&s, "a"), vec![10]);
    s.commit_wait_current(vec![unlink(10, 9)]).unwrap();
    assert_eq!(first(10), Some(1));
    assert_eq!(multi(&s), Vec::<u64>::new());
    assert_eq!(world_page(&s, "b"), vec![11]);
    let mut r = link(12, 1, 100, 3);
    r.extend(link(12, 2, 200, 1));
    r.extend(character(12));
    s.commit_wait_current(r).unwrap();
    assert_eq!(world_page(&s, "c"), vec![12]);
    assert_eq!(world_page(&s, "a"), vec![10, 12]);
    assert_eq!(numbered(&s, 1), vec![10, 12]);
    assert_eq!(multi(&s), vec![12]);
    assert!(
        rejected({
            let mut r = link(13, 1, 100, 3);
            r.extend(link(13, 2, 200, 3));
            r.extend(character(13));
            r
        }),
        "a character made with a book linked twice"
    );
    s.commit_wait_current(vec![
        create(20, library::HISTORY, "g"),
        link_place(20, 1, 100),
        link_text(20, 1, "anything"),
    ])
    .unwrap();
    assert_eq!(multi(&s), vec![12]);
    s.commit_wait_current(vec![new_book(4)]).unwrap();
    s.commit_wait_current(link(11, 2, 200, 4)).unwrap();
    s.commit_wait_current(vec![forward(4, 2), delete(4)]).unwrap();
    assert_eq!(world_page(&s, "b"), vec![11]);
    assert_eq!(world_total(&s, "b"), 1);
    s.commit_wait_current(vec![delete(12)]).unwrap();
    assert_eq!(multi(&s), vec![11]);
    assert_eq!(numbered(&s, 1), vec![10]);
    assert_eq!(numbered(&s, 3), Vec::<u64>::new());
    s.close();
    drop(s);
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    assert_eq!(world_page(&s, "a"), vec![10]);
    assert_eq!(multi(&s), vec![11]);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn entry_change_bumps_book_versions() {
    let dir = temp_dir("versions");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    let version = |e: u64| {
        s.library_entities(&[e]).unwrap()[0]
            .as_ref()
            .unwrap()
            .version
    };
    let again = vec![place_value(4, entry_of(3), 1, None), create(4, PLACE, "2:0")];
    let books = vec![new_book(1), new_book(2), new_book(5)];
    s.commit_wait_current([books, placed(3, "1:0", None), again].concat()).unwrap();
    let mut before = (version(1), version(2));
    let other = version(5);
    s.commit_wait_current(vec![rec(
        "jsonValue",
        vec![
            Value::Sel(0, entry_of(3)),
            Value::Field(FieldRef::Key(b"content".to_vec())),
            text("1"),
            Value::Absent,
            Value::Absent,
        ],
    )])
    .unwrap();
    assert!(version(1) > before.0 && version(2) > before.1, "an entry's value");
    before = (version(1), version(2));
    s.commit_wait_current(vec![place_value(3, entry_of(3), 9, None)]).unwrap();
    assert!(version(1) > before.0 && version(2) == before.1, "its place in one");
    before = (version(1), version(2));
    s.commit_wait_current(vec![erase_entry(3)]).unwrap();
    assert!(version(1) > before.0 && version(2) > before.1, "an entry going");
    assert_eq!(version(5), other);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn entry_edit_cost_ignores_book_size() {
    let dir = temp_dir("edit-cost");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    let content = |e: u64, t: &str| {
        rec(
            "textValue",
            vec![
                Value::Sel(0, e),
                Value::Field(FieldRef::Code(104)),
                text(t),
                Value::Absent,
                Value::Absent,
            ],
        )
    };
    let mut costs = Vec::new();
    let mut next = 10;
    for (book, size) in [(1, 10u64), (2, 1000)] {
        s.commit_wait_current(vec![
            defined(book, true),
            new_book(book),
        ])
        .unwrap();
        for i in 0..size {
            let e = next;
            next += 1;
            let mut made = vec![content(entry_of(e), "the castle by the river")];
            made.extend(placed(e, &format!("{book}:{i}"), Some(i as f64)));
            s.commit_wait_current(made).unwrap();
        }
        let e = entry_of(next - 1 - size / 2);
        let before = (s.stats().ks.inserted, s.stats().log_bytes);
        s.commit_wait_current(vec![rec(
            "textEdit",
            vec![
                Value::Sel(0, e),
                Value::Field(FieldRef::Code(104)),
                Value::UInt(4),
                Value::UInt(6),
                text("tower"),
                Value::Absent,
                Value::Absent,
            ],
        )])
        .unwrap();
        let after = (s.stats().ks.inserted, s.stats().log_bytes);
        costs.push((after.0 - before.0, after.1 - before.1));
    }
    assert!(costs.iter().all(|c| c.0 == costs[0].0), "{costs:?}");
    assert!(costs.iter().all(|c| c.1 <= 21), "{costs:?}");
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn world_book_reads_from_one_view() {
    let dir = temp_dir("world-book");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    let json = |e: u64, k: &str, v: &str| {
        rec(
            "jsonValue",
            vec![
                Value::Sel(0, e),
                Value::Field(FieldRef::Key(k.as_bytes().to_vec())),
                text(v),
                Value::Absent,
                Value::Absent,
            ],
        )
    };
    let n = 2500u64;
    let mut r = vec![
        new_book(1),
        defined(1, true),
        json(1, "name", "\"Lore\""),
    ];
    for i in 0..n {
        let e = 100 + i;
        r.push(json(entry_of(e), "content", &format!("\"{i}\"")));
        r.extend(placed_at(e, &format!("1:{i}"), (n - i) * 10));
    }
    s.commit_wait_current(r).unwrap();
    s.commit_wait_current(vec![erase_entry(100 + 7)]).unwrap();
    s.commit_wait_current(vec![new_book(4)]).unwrap();
    let check = |s: &Store| {
        let b = s.world_book(1).unwrap().unwrap();
        assert_eq!(b.id, 1);
        assert_eq!(b.entity.as_ref().unwrap().key, b"1");
        let want: Vec<(u64, u64)> = (0..n)
            .rev()
            .filter(|i| *i != 7)
            .map(|i| (100 + i, (n - i) * 10))
            .collect();
        let got: Vec<(u64, u64)> = b.entries.iter().map(|e| (e.place.id, e.place.position)).collect();
        assert_eq!(got, want);
        for e in &b.entries {
            assert_eq!(e.entry.clone().whole().unwrap().id, entry_of(e.place.id));
        }
        assert!(s.world_book(4).unwrap().is_none(), "an unresolved name");
        assert!(s.world_book(99).unwrap().is_none(), "no book");
        assert!(s.world_book_exists(1).unwrap());
        assert!(!s.world_book_exists(4).unwrap());
        assert!(!s.world_book_exists(99).unwrap());
    };
    check(&s);
    s.close();
    drop(s);
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    check(&s);
    s.commit_wait_current(vec![
        new_book(5),
        defined(5, true),
        forward(4, 5),
        defined(1, false),
    ])
    .unwrap();
    assert!(s.world_book(4).unwrap().is_none());
    assert!(s.world_book(1).unwrap().is_none());
    assert_eq!(s.world_book(5).unwrap().unwrap().id, 5);
    for (book, there) in [(4, false), (1, false), (5, true)] {
        assert_eq!(s.world_book_exists(book).unwrap(), there);
    }
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn saved_view_types_lifecycle() {
    use super::library::{CONDITION, LAST_TYPE, RANGE, VIEW, VIEW_LIST};
    let dir = temp_dir("view-types");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    let version = |e: u64| {
        s.library_entities(&[e]).unwrap()[0]
            .as_ref()
            .unwrap()
            .version
    };
    s.commit_wait_current(vec![
        create(1, VIEW_LIST, ""),
        create(2, VIEW, "u-1"),
        place_item(1, 2, 1 << 20),
        create(3, CONDITION, "u-1:3"),
        place_item(2, 3, 1 << 20),
        create(4, RANGE, "u-1:a:b"),
    ])
    .unwrap();
    let kinds: Vec<u64> = s
        .library_entities(&[1, 2, 3, 4])
        .unwrap()
        .into_iter()
        .map(|e| e.unwrap().kind)
        .collect();
    assert_eq!(kinds, vec![VIEW_LIST, VIEW, CONDITION, RANGE]);
    let v = version(2);
    s.commit_wait_current(vec![rec(
        "textValue",
        vec![
            Value::Sel(0, 3),
            Value::Field(FieldRef::Code(55)),
            text("x"),
            Value::Absent,
            Value::Absent,
        ],
    )])
    .unwrap();
    assert!(version(2) > v, "a condition's value changes its view");
    let v = version(2);
    s.commit_wait_current(vec![delete(4)]).unwrap();
    assert!(version(2) > v, "a range going changes its view");
    s.commit_wait_current(vec![delete(3), delete(2), delete(1)])
        .unwrap();
    assert!(
        s.library_entities(&[1, 2, 3, 4])
            .unwrap()
            .iter()
            .all(Option::is_none)
    );
    assert!(matches!(
        s.commit_wait_current(vec![create(5, LAST_TYPE + 1, "x")]),
        Err(StoreError::Rejected(_))
    ));
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn entries_read_backward_and_by_id() {
    let dir = temp_dir("entries-before");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    s.commit_wait_current(vec![new_book(1), new_book(2)])
        .unwrap();
    let mut recs = Vec::new();
    for (e, p) in [(10, 100), (11, 200), (12, 300), (13, 300), (14, 400)] {
        recs.extend(placed_at(e, &format!("1:{e}"), p));
    }
    s.commit_wait_current(recs).unwrap();
    let ids = |page: &Js| -> (Vec<Js>, Js) {
        let Js::Arr(entries) = field(page, "entries") else {
            panic!("no entries")
        };
        (
            entries.iter().map(|e| field(e, "id").clone()).collect(),
            field(page, "more").clone(),
        )
    };
    let before = |book, edge, limit| ids(&read(&s, |v| places::entries_page(v, book, None, Some(edge), limit)));
    assert_eq!(before(1, (300, 12), 1), (vec![Js::Big(11)], Js::Bool(true)), "from the middle");
    assert_eq!(
        before(1, (300, 13), 5),
        (vec![Js::Big(12), Js::Big(11), Js::Big(10)], Js::Bool(false)),
        "nearest first, between two at one position"
    );
    assert_eq!(before(1, (100, 10), 5), (vec![], Js::Bool(false)), "from the first");
    assert_eq!(before(2, (100, 10), 5), (vec![], Js::Bool(false)), "an empty list");
    assert!(matches!(
        s.chat_query(|v| places::entries_page(v, 1, Some((100, 10)), Some((300, 12)), 5)),
        Err(StoreError::Rejected(_))
    ));
    let Js::Arr(found) = read(&s, |v| places::places_js(v, &[12, 99])) else { panic!() };
    assert_eq!(*field(&found[0], "position"), Js::Num(300.0));
    assert_eq!(found[1], Js::Null);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

fn chat_link(c: u64, hang: Value, text: &[u8]) -> Record {
    rec(
        "stateChange",
        vec![
            Value::Id(c),
            hang,
            Value::Time(c as i64),
            Value::UInt(super::state::AUTHOR_USER),
            Value::Absent,
            Value::Absent,
            Value::Field(FieldRef::Key(b"world_info".to_vec())),
            Value::Text(text.to_vec()),
            Value::Absent,
            Value::Absent,
        ],
    )
}

fn chat_links(s: &Store, book: u64) -> Vec<(u64, u64, Option<u64>)> {
    let page = read(s, |v| super::state::chat_links_page(v, book, None, 100));
    let Js::Arr(list) = field(&page, "changes") else {
        panic!()
    };
    list.iter()
        .map(|c| match (field(c, "id"), field(c, "tree"), field(c, "message")) {
            (Js::Big(id), Js::Big(t), Js::Null) => (*id, *t, None),
            (Js::Big(id), Js::Big(t), Js::Big(m)) => (*id, *t, Some(*m)),
            other => panic!("{other:?}"),
        })
        .collect()
}

fn unset(c: u64) -> Record {
    rec("stateUnset", vec![Value::Id(c), Value::Absent])
}

#[test]
fn unlinked_book_is_deleted() {
    let dir = temp_dir("book-delete");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    let mut r = vec![
        rec(
            "keyMap",
            vec![
                Value::Sel(super::chat::KEYED_USER, 1),
                Value::Bytes(b"user-1".to_vec()),
            ],
        ),
        defined(1, true),
        new_book(1),
        named(1, "lore"),
        new_book(2),
        named(2, "ghost"),
    ];
    r.extend(placed(5, "1:0", None));
    r.extend(character(10));
    r.extend(character(11));
    r.extend(link(10, 1, 100, 1));
    r.extend(link(11, 1, 100, 2));
    r.push(create(30, super::library::HISTORY, "chat"));
    r.push(rec(
        "messageAppend",
        vec![
            Value::Id(40),
            Value::Absent,
            Value::Id(30),
            Value::Id(30),
            Value::Absent,
            Value::Time(0),
            text("m"),
            Value::UInt(0),
            Value::Absent,
            Value::Id(1),
            Value::Absent,
        ],
    ));
    r.push(chat_link(0, Value::Sel(0, 30), b"\x011"));
    r.push(chat_link(1, Value::Sel(1, 40), b"\x012 \"Ghost\""));
    s.commit_wait_current(r).unwrap();
    s.commit_wait_current(vec![forward(2, 1), delete(2), named(1, "ghost")])
        .unwrap();
    assert_eq!(chat_links(&s, 1), vec![(0, 30, None)]);
    assert_eq!(chat_links(&s, 2), vec![(1, 30, Some(40))]);
    let rejected = |r: Vec<Record>| matches!(s.commit_wait_current(r), Err(StoreError::Rejected(_)));
    assert!(
        rejected(vec![chat_link(2, Value::Sel(0, 30), b"\x01")]),
        "a link names a book's id"
    );
    assert!(
        rejected(vec![chat_link(2, Value::Sel(0, 30), b"\x0177")]),
        "a link names a book"
    );
    assert!(rejected(vec![delete(1)]), "a character links it");
    assert!(
        rejected(vec![unlink(10, 1), delete(1)]),
        "a character links its forwarded name"
    );
    assert!(
        rejected(vec![unlink(10, 1), unlink(11, 1), delete(1)]),
        "chats link it"
    );
    assert!(
        rejected(vec![unlink(10, 1), unlink(11, 1), unset(0), unset(1), delete(1)]),
        "it holds an entry"
    );
    assert_eq!(world_page(&s, "ghost"), vec![10, 11]);
    s.commit_wait_current(vec![
        unlink(10, 1),
        unlink(11, 1),
        unset(0),
        unset(1),
        erase_entry(5),
        delete(1),
    ])
    .unwrap();
    assert_eq!(listed(&s), Vec::<(u64, String)>::new());
    assert_eq!(chat_links(&s, 1), Vec::new());
    assert_eq!(chat_links(&s, 2), Vec::new());
    read(&s, |v| {
        assert_eq!(library::entity_info(v, 1)?, None);
        assert_eq!(books::resolve(v, 2)?, 2);
        assert_eq!(books::resolving_as(v, 1)?, vec![1]);
        assert_eq!(super::state::state_at(v, 30, Some(40))?, Vec::new());
        Ok(())
    });
    assert!(
        rejected(vec![chat_link(2, Value::Sel(0, 30), b"\x011")]),
        "the book is gone"
    );
    assert!(
        rejected(vec![chat_link(2, Value::Sel(0, 30), b"\x012")]),
        "its forward is gone"
    );
    assert!(rejected(vec![unset(0)]), "a cleared change has no value to unset");
    s.commit_wait_current(vec![defined(7, true), new_book(7), named(7, "ghost")])
        .unwrap();
    assert_eq!(world_page(&s, "ghost"), Vec::<u64>::new());
    assert_eq!(chat_links(&s, 7), Vec::new());
    s.close();
    drop(s);
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    assert_eq!(listed(&s), vec![(7, "ghost".into())]);
    read(&s, |v| {
        assert_eq!(super::state::state_at(v, 30, Some(40))?, Vec::new());
        Ok(())
    });
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn unlinked_placeholder_is_deleted() {
    let dir = temp_dir("placeholder-delete");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    let mut r = vec![new_book(2)];
    r.extend(character(10));
    r.extend(link(10, 1, 100, 2));
    s.commit_wait_current(r).unwrap();
    assert!(matches!(
        s.commit_wait_current(vec![delete(2)]),
        Err(StoreError::Rejected(_))
    ));
    s.commit_wait_current(vec![unlink(10, 1), delete(2)]).unwrap();
    assert_eq!(read(&s, |v| library::entity_info(v, 2)), None);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}
