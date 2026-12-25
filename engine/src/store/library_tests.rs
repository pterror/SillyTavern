use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use super::library::{
    self, ADDED, BY_NAME, Listed, CHARACTER, CHAT_SIZE, CREATED, DATA, HISTORY, LAST_CHAT, NAME, TAG,
};
use super::library_query::{Filter, Page, Query, RangeField, Sort, permute, unpermute};
use super::*;
use crate::log::format::{FieldRef, Record, Value, kind_by_name};

fn temp_dir(name: &str) -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    let dir = st_test_run_root::run_root().join(format!(
        "st-engine-lib-{}-{name}-{}",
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

fn create(e: u64, kind: u64, key: &str, added: i64) -> Record {
    rec(
        "entityCreate",
        vec![
            Value::Id(e),
            Value::UInt(kind),
            text(key),
            Value::F64(added as f64),
        ],
    )
}

fn set(e: u64, f: u64, s: &str) -> Record {
    rec(
        "textValue",
        vec![
            Value::Sel(0, e),
            Value::Field(FieldRef::Code(f)),
            text(s),
            Value::Absent,
            Value::Absent,
        ],
    )
}

fn assign(e: u64, t: u64, on: bool) -> Record {
    rec(
        "tagAssign",
        vec![Value::Id(e), Value::Id(t), Value::Bit(on)],
    )
}

#[derive(Debug, Clone)]
struct M {
    kind: u64,
    listed: Listed,
    key: String,
    fav: bool,
    name: String,
    created: Option<f64>,
    added: i64,
    data: u64,
    tags: Vec<u64>,
    links: Vec<(u64, u64)>,
}

impl M {
    fn links(&self, book: u64) -> bool {
        self.links.iter().any(|(_, b)| *b == book)
    }
}

impl M {
    fn num(&self, sort: u64) -> Option<f64> {
        match sort {
            CREATED if self.kind == HISTORY => Some(self.added as f64),
            CREATED => self.created,
            ADDED => Some(self.added as f64),
            LAST_CHAT | CHAT_SIZE => Some(0.0),
            DATA if self.kind == HISTORY => None,
            DATA => Some(self.data as f64),
            _ => unreachable!(),
        }
    }
}

fn cmp_num(a: Option<f64>, b: Option<f64>) -> std::cmp::Ordering {
    match (a, b) {
        (None, None) => std::cmp::Ordering::Equal,
        (None, _) => std::cmp::Ordering::Less,
        (_, None) => std::cmp::Ordering::Greater,
        (Some(a), Some(b)) => a.partial_cmp(&b).unwrap(),
    }
}

fn model_order(m: &BTreeMap<u64, M>, ids: &mut [u64], sort: &Sort) {
    let asc = |x: u64, y: u64, s: u64| {
        let (a, b) = (&m[&x], &m[&y]);
        let k = if s == BY_NAME {
            library::fold_name(a.name.as_bytes()).cmp(&library::fold_name(b.name.as_bytes()))
        } else {
            cmp_num(a.num(s), b.num(s))
        };
        k.then(a.listed.cmp(&b.listed)).then(x.cmp(&y))
    };
    ids.sort_by(|&x, &y| {
        let (a, b) = (&m[&x], &m[&y]);
        match *sort {
            Sort::Key { sort, desc } => {
                if desc {
                    asc(y, x, sort)
                } else {
                    asc(x, y, sort)
                }
            }
            Sort::Fav { desc } => {
                let g = |v: &M| u8::from(v.fav != desc);
                g(a).cmp(&g(b)).then(asc(x, y, BY_NAME))
            }
            Sort::Random { .. } => unreachable!(),
        }
    });
}

fn matches(m: &M, e: u64, f: &Filter) -> bool {
    (match m.listed {
        Listed::Character => f.characters,
        Listed::Persona => f.personas,
        Listed::CharacterAndPersona => f.characters || f.personas,
        Listed::History => f.histories,
    }) && f.fav.is_none_or(|v| v == m.fav)
        && f.all_tags.iter().all(|t| m.tags.contains(t))
        && (f.any_tags.is_empty() || f.any_tags.iter().any(|t| m.tags.contains(t)))
        && !f.no_tags.iter().any(|t| m.tags.contains(t))
        && (m.kind == HISTORY
            || f.world.as_ref().is_none_or(|w| {
                BOOKS
                    .iter()
                    .any(|(b, k)| k.as_bytes() == w.as_slice() && m.links(*b))
            }))
        && f.ids.as_ref().is_none_or(|i| i.contains(&e))
        && !f.not_ids.contains(&e)
        && f.ranges.iter().all(|(field, lo, hi)| {
            let v = match field {
                RangeField::Created => m.num(CREATED),
                RangeField::Data => m.num(DATA),
                RangeField::Tag(t) => Some(if m.tags.contains(t) { 1.0 } else { 0.0 }),
                _ => Some(0.0),
            };
            v.is_some_and(|v| lo.is_none_or(|l| v >= l) && hi.is_none_or(|h| v <= h))
        })
}

fn query(f: Filter, sort: Sort, limit: usize) -> Query {
    Query {
        filter: f,
        sort,
        offset: 0,
        limit,
        cursor: None,
        count: true,
        cap: 100_000,
    }
}

fn all_pages(s: &Store, mut q: Query) -> (Vec<u64>, Page) {
    let first = s.library_page(&q).unwrap();
    let mut ids = first.ids.clone();
    let mut cursor = first.cursor.clone();
    q.count = false;
    while let Some(c) = cursor {
        q.cursor = Some(c);
        let p = s.library_page(&q).unwrap();
        assert!(!p.more, "page under the cap has more set");
        ids.extend(&p.ids);
        cursor = p.cursor;
    }
    (ids, first)
}

const TAGS: [u64; 3] = [900, 901, 902];
const BOOKS: [(u64, &str); 2] = [(950, "lore"), (951, "lore2")];

fn link(e: u64, item: u64, position: u64, book: u64) -> Vec<Record> {
    vec![
        rec(
            "itemPlace",
            vec![
                Value::Id(e),
                Value::UInt(books::LINKS),
                Value::UInt(item),
                Value::UInt(position),
            ],
        ),
        set(
            e,
            library::ITEM_BASE + item * library::LISTS + books::LINKS,
            &book.to_string(),
        ),
    ]
}

fn unlink(e: u64, item: u64) -> Record {
    rec(
        "itemDelete",
        vec![Value::Id(e), Value::UInt(books::LINKS), Value::UInt(item)],
    )
}
const SORTS: [Sort; 15] = [
    Sort::Key {
        sort: BY_NAME,
        desc: false,
    },
    Sort::Key {
        sort: BY_NAME,
        desc: true,
    },
    Sort::Key {
        sort: CREATED,
        desc: false,
    },
    Sort::Key {
        sort: CREATED,
        desc: true,
    },
    Sort::Key {
        sort: ADDED,
        desc: false,
    },
    Sort::Key {
        sort: ADDED,
        desc: true,
    },
    Sort::Key {
        sort: LAST_CHAT,
        desc: false,
    },
    Sort::Key {
        sort: LAST_CHAT,
        desc: true,
    },
    Sort::Key {
        sort: CHAT_SIZE,
        desc: false,
    },
    Sort::Key {
        sort: CHAT_SIZE,
        desc: true,
    },
    Sort::Key {
        sort: DATA,
        desc: false,
    },
    Sort::Key {
        sort: DATA,
        desc: true,
    },
    Sort::Fav { desc: true },
    Sort::Fav { desc: false },
    Sort::Key {
        sort: BY_NAME,
        desc: false,
    },
];

fn filters() -> Vec<Filter> {
    let both = Filter {
        characters: true,
        personas: true,
        histories: true,
        ..Filter::default()
    };
    vec![
        both.clone(),
        Filter {
            personas: false,
            ..both.clone()
        },
        Filter {
            personas: false,
            histories: false,
            all_tags: vec![TAGS[0]],
            ..both.clone()
        },
        Filter {
            characters: false,
            histories: false,
            ..both.clone()
        },
        Filter {
            characters: false,
            histories: false,
            fav: Some(false),
            world: Some(b"lore".to_vec()),
            ..both.clone()
        },
        Filter {
            histories: false,
            ..both.clone()
        },
        Filter {
            characters: false,
            ..both.clone()
        },
        Filter {
            fav: Some(true),
            ..both.clone()
        },
        Filter {
            all_tags: vec![TAGS[0]],
            ..both.clone()
        },
        Filter {
            all_tags: vec![TAGS[0], TAGS[1]],
            ..both.clone()
        },
        Filter {
            any_tags: vec![TAGS[1], TAGS[2]],
            ..both.clone()
        },
        Filter {
            no_tags: vec![TAGS[2]],
            fav: Some(false),
            ..both.clone()
        },
        Filter {
            world: Some(b"lore".to_vec()),
            ..both.clone()
        },
        Filter {
            world: Some(b"lore".to_vec()),
            histories: false,
            ..both.clone()
        },
        Filter {
            world: Some(b"lore2".to_vec()),
            ..both.clone()
        },
        Filter {
            ranges: vec![(RangeField::Data, Some(100.0), Some(300.0))],
            ..both.clone()
        },
        Filter {
            ranges: vec![(RangeField::Created, None, Some(5000.0))],
            ..both.clone()
        },
        Filter {
            ranges: vec![(RangeField::Tag(TAGS[1]), Some(1.0), None)],
            ..both.clone()
        },
        Filter {
            ranges: vec![(RangeField::Data, Some(50.0), Some(80.0))],
            ..both.clone()
        },
        Filter {
            ranges: vec![
                (RangeField::Created, Some(-500.0), Some(0.0)),
                (RangeField::Data, Some(0.0), Some(200.0)),
            ],
            all_tags: vec![TAGS[2]],
            ..both.clone()
        },
        Filter {
            ranges: vec![
                (RangeField::Data, Some(10.0), Some(390.0)),
                (RangeField::Data, Some(120.0), None),
            ],
            ..both.clone()
        },
        Filter {
            ranges: vec![(RangeField::Data, Some(300.0), Some(100.0))],
            ..both.clone()
        },
        Filter {
            ranges: vec![(RangeField::Tag(TAGS[0]), None, Some(0.0))],
            ..both.clone()
        },
        Filter {
            ranges: vec![(RangeField::Tag(TAGS[0]), Some(2.0), None)],
            ..both.clone()
        },
        Filter {
            all_tags: vec![TAGS[0], TAGS[1], TAGS[2]],
            ..both.clone()
        },
        Filter {
            all_tags: vec![TAGS[0]],
            no_tags: vec![TAGS[1]],
            ..both.clone()
        },
        Filter {
            any_tags: vec![TAGS[0], TAGS[2]],
            no_tags: vec![TAGS[1]],
            fav: Some(true),
            ..both.clone()
        },
        Filter {
            not_ids: vec![3, 4, 5, 1_000_000],
            ..both.clone()
        },
        Filter {
            ids: Some(vec![9, 2, 40, 41, 7, 1_000_000]),
            ..both.clone()
        },
    ]
}

fn narrow_reads_are_whole_reads(s: &Store, ids: &[u64]) {
    let whole = s.library_entities(ids).unwrap();
    let mut fields: Vec<FieldRef> = whole
        .iter()
        .flatten()
        .flat_map(|e| e.values.iter().map(|(f, _)| f.clone()))
        .filter(|f| !matches!(f, FieldRef::Code(c) if *c >= library::ITEM_BASE))
        .collect();
    fields.sort_by_key(|f| format!("{f:?}"));
    fields.dedup();
    for half in 0..2 {
        let requested_fields: Vec<FieldRef> = fields
            .iter()
            .skip(half)
            .step_by(2)
            .cloned()
            .chain([FieldRef::Key(b"none".to_vec())])
            .collect();
        let only = library_query::Only {
            fields: requested_fields.clone(),
            lists: vec![half as u64, 2],
        };
        narrow_is_whole(s, ids, &whole, &requested_fields, &only);
    }
}

fn narrow_is_whole(
    s: &Store,
    ids: &[u64],
    whole: &[Option<library_query::Entity>],
    requested_fields: &[FieldRef],
    only: &library_query::Only,
) {
    let narrow = s.library_entities_with(ids, Some(only)).unwrap();
    let narrow: Vec<_> = narrow.into_iter().map(|e| e.whole().unwrap()).collect();
    let sorted = |mut v: Vec<String>| {
        v.sort();
        v
    };
    for (w, n) in whole.iter().zip(&narrow) {
        let (Some(w), Some(n)) = (w, n) else {
            assert!(w.is_none() && n.is_none());
            continue;
        };
        assert_eq!(
            (w.id, w.kind, &w.key, w.added, w.version, w.fav, &w.tags),
            (n.id, n.kind, &n.key, n.added, n.version, n.fav, &n.tags)
        );
        assert_eq!(
            (
                w.data_size,
                w.create_ms,
                w.tag_order,
                &w.link
            ),
            (
                n.data_size,
                n.create_ms,
                n.tag_order,
                &n.link
            )
        );
        assert_eq!(w.hashes, n.hashes);
        let item_listed = |f: &FieldRef| {
            matches!(f, FieldRef::Code(c) if *c >= library::ITEM_BASE
                && only.lists.contains(&((*c - library::ITEM_BASE) % library::LISTS)))
        };
        let want_values = w
            .values
            .iter()
            .filter(|(f, _)| requested_fields.contains(f) || item_listed(f))
            .map(|v| format!("{v:?}"))
            .collect();
        let got_values = n.values.iter().map(|v| format!("{v:?}")).collect();
        assert_eq!(sorted(got_values), sorted(want_values), "entity {}", w.id);
        let want_items = w
            .items
            .iter()
            .filter(|(l, _, _)| only.lists.contains(l))
            .map(|i| format!("{i:?}"))
            .collect();
        let got_items = n.items.iter().map(|i| format!("{i:?}")).collect();
        assert_eq!(sorted(got_items), sorted(want_items));
    }
}

fn check(s: &Store, m: &BTreeMap<u64, M>) {
    narrow_reads_are_whole_reads(s, &m.keys().copied().chain([999_999]).collect::<Vec<_>>());
    for f in filters() {
        let mut want: Vec<u64> = m
            .keys()
            .copied()
            .filter(|e| matches(&m[e], *e, &f))
            .collect();
        for sort in SORTS {
            model_order(m, &mut want, &sort);
            let (got, first) = all_pages(s, query(f.clone(), sort, 7));
            assert_eq!(got, want, "{f:?} {sort:?}");
            if first.total_exact {
                assert_eq!(first.total, Some(want.len() as u64), "{f:?}");
            }
            let mut q = query(f.clone(), sort, 5);
            q.offset = 6;
            let p = s.library_page(&q).unwrap();
            assert_eq!(
                p.ids,
                want.iter().skip(6).take(5).copied().collect::<Vec<_>>()
            );
        }
        for desc in [false, true] {
            let (got, _) = all_pages(s, query(f.clone(), Sort::Random { seed: 42, desc }, 6));
            let mut sorted = got.clone();
            sorted.sort_unstable();
            let mut w = want.clone();
            w.sort_unstable();
            assert_eq!(sorted, w, "random {f:?}");
            let (again, _) = all_pages(s, query(f.clone(), Sort::Random { seed: 42, desc }, 4));
            assert_eq!(again, got);
        }
    }
    for scope in [
        library::Scope::All,
        library::Scope::Tag(TAGS[0]),
        library::Scope::World(books::scope_bytes(BOOKS[0].0)),
        library::Scope::World(books::scope_bytes(BOOKS[1].0)),
    ] {
        for listed in Listed::ALL {
            for fav in [false, true] {
                s.derived(|v| {
                    let n = library::counter(v, &library::count_key(&scope, listed, fav))?;
                    let want = m
                        .values()
                        .filter(|x| x.listed == listed && x.fav == fav)
                        .filter(|x| match &scope {
                            library::Scope::Tag(t) => x.tags.contains(t),
                            library::Scope::World(w) => {
                                x.kind == CHARACTER && x.links(library::parse_uvarint(w).unwrap())
                            }
                            library::Scope::All => true,
                        })
                        .count();
                    assert_eq!(n as usize, want);
                    let p = library::rand_prefix(&scope, listed, fav);
                    let all = v.scan(&p, &key::prefix_end(&p), usize::MAX)?;
                    assert_eq!(all.len(), want);
                    for (i, (k, e)) in all.iter().enumerate() {
                        let mut at = p.len();
                        assert_eq!(crate::keyspace::val::get_u64(k, &mut at), Some(i as u64));
                        let e = library::parse_uvarint(e)?;
                        assert_eq!(
                            library::rank(v, &scope, e)?,
                            Some(i as u64),
                            "{scope:?} {e}"
                        );
                    }
                    Ok(())
                })
                .unwrap();
            }
        }
    }
}

struct Lib {
    m: BTreeMap<u64, M>,
    seed: u64,
}

impl Lib {
    fn rand(&mut self) -> u64 {
        self.seed = self
            .seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        self.seed >> 33
    }

    fn records_for_new(&mut self, e: u64) -> Vec<Record> {
        let kind = if e.is_multiple_of(5) {
            HISTORY
        } else {
            CHARACTER
        };
        let names = ["Ana", "bob", "Émile", "zed", "ana", "Ölaf", "carl", ""];
        let name = names[(self.rand() % names.len() as u64) as usize].to_string();
        let key = format!("k{:03}", self.rand() % 1000);
        let key = if self.m.values().any(|x| x.key == key && x.kind == kind) {
            format!("{key}-{e}")
        } else {
            key
        };
        let added = (self.rand() % 50) as i64 * 100;
        let mut recs = vec![create(e, kind, &key, added), set(e, NAME, &name)];
        let mut m = M {
            kind,
            listed: if kind == HISTORY { Listed::History } else { Listed::Character },
            key,
            fav: false,
            name,
            created: None,
            added,
            data: 0,
            tags: Vec::new(),
            links: Vec::new(),
        };
        if kind == CHARACTER {
            if self.rand().is_multiple_of(2) {
                recs.push(self.lists(e, &mut m));
            }
            if !self.rand().is_multiple_of(4) {
                let c = (self.rand() % 100) as f64 * 100.0 - 1000.0;
                recs.push(rec("createDate", vec![Value::Id(e), Value::F64(c)]));
                m.created = Some(c);
            }
            m.data = self.rand() % 400;
            recs.push(rec("dataSize", vec![Value::Id(e), Value::UInt(m.data)]));
            for (i, (b, _)) in BOOKS.iter().enumerate() {
                if self.rand().is_multiple_of(3) {
                    let item = i as u64 + 1;
                    recs.extend(link(e, item, item * 10, *b));
                    m.links.push((item, *b));
                }
            }
        }
        if self.rand().is_multiple_of(3) {
            recs.push(rec("fav", vec![Value::Id(e), Value::Bit(true)]));
            m.fav = true;
        }
        for t in TAGS {
            if self.rand().is_multiple_of(3) {
                recs.push(assign(e, t, true));
                m.tags.push(t);
            }
        }
        self.m.insert(e, m);
        recs
    }

    fn lists(&mut self, e: u64, m: &mut M) -> Record {
        let (listed, json) = [
            (Listed::Character, r#"["characters"]"#),
            (Listed::Persona, r#"["personas"]"#),
            (Listed::CharacterAndPersona, r#"["characters","personas"]"#),
        ][(self.rand() % 3) as usize];
        m.listed = listed;
        rec("jsonValue", vec![Value::Sel(0, e), Value::Field(lists_field()), text(json), Value::Absent, Value::Absent])
    }

    fn change(&mut self) -> Vec<Record> {
        let ids: Vec<u64> = self.m.keys().copied().collect();
        let e = ids[(self.rand() % ids.len() as u64) as usize];
        let kind = self.m[&e].kind;
        match self.rand() % 9 {
            0 => {
                let fav = !self.m[&e].fav;
                self.m.get_mut(&e).unwrap().fav = fav;
                vec![rec("fav", vec![Value::Id(e), Value::Bit(fav)])]
            }
            1 => {
                let t = TAGS[(self.rand() % 3) as usize];
                let on = !self.m[&e].tags.contains(&t);
                let m = self.m.get_mut(&e).unwrap();
                if on {
                    m.tags.push(t);
                    m.tags.sort_unstable();
                } else {
                    m.tags.retain(|x| *x != t);
                }
                vec![assign(e, t, on)]
            }
            2 => {
                let name = format!("n{}", self.rand() % 20);
                self.m.get_mut(&e).unwrap().name = name.clone();
                vec![set(e, NAME, &name)]
            }
            3 => {
                let old = self.m[&e].name.clone();
                if old.is_empty() || !old.is_ascii() {
                    return Vec::new();
                }
                let new = format!("X{}", &old[1..]);
                self.m.get_mut(&e).unwrap().name = new;
                vec![rec(
                    "textEdit",
                    vec![
                        Value::Sel(0, e),
                        Value::Field(FieldRef::Code(NAME)),
                        Value::UInt(0),
                        Value::UInt(1),
                        text("X"),
                        Value::Absent,
                        Value::Absent,
                    ],
                )]
            }
            4 if kind == CHARACTER => {
                let d = self.rand() % 400;
                self.m.get_mut(&e).unwrap().data = d;
                vec![rec("dataSize", vec![Value::Id(e), Value::UInt(d)])]
            }
            5 if kind == CHARACTER => {
                let b = BOOKS[(self.rand() % 2) as usize].0;
                let m = self.m.get_mut(&e).unwrap();
                match m.links.iter().position(|(_, x)| *x == b) {
                    Some(i) => {
                        let (item, _) = m.links.remove(i);
                        vec![unlink(e, item)]
                    }
                    None => {
                        let item = 1 + m.links.iter().map(|(i, _)| *i).max().unwrap_or(10);
                        m.links.push((item, b));
                        link(e, item, item * 10, b)
                    }
                }
            }
            7 if kind == CHARACTER => {
                let mut m = self.m[&e].clone();
                let r = self.lists(e, &mut m);
                self.m.insert(e, m);
                vec![r]
            }
            8 if kind == CHARACTER => {
                self.m.get_mut(&e).unwrap().listed = Listed::Character;
                vec![rec("valueDelete", vec![Value::Sel(0, e), Value::Field(lists_field()), Value::Absent, Value::Absent])]
            }
            6 if ids.len() > 30 => {
                self.m.remove(&e);
                vec![rec("entityDelete", vec![Value::Id(e)])]
            }
            _ => Vec::new(),
        }
    }
}

fn lists_field() -> FieldRef {
    FieldRef::Key(library::LISTS_FIELD.to_vec())
}

fn tag_records() -> Vec<Record> {
    TAGS.iter()
        .map(|t| create(*t, TAG, &format!("tag-{t}"), 0))
        .chain(BOOKS.iter().map(|(b, k)| create(*b, books::BOOK, k, 0)))
        .collect()
}

#[test]
fn pages_follow_every_change() {
    let dir = temp_dir("pages");
    let mut lib = Lib {
        m: BTreeMap::new(),
        seed: 7,
    };
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    s.commit_wait_current(tag_records()).unwrap();
    for e in 1..=60 {
        let r = lib.records_for_new(e);
        s.commit_wait_current(r).unwrap();
    }
    check(&s, &lib.m);
    for round in 0..4 {
        for _ in 0..150 {
            let r = lib.change();
            if !r.is_empty() {
                s.commit_wait_current(r).unwrap();
            }
        }
        let next = 1000 + round * 10;
        for e in next..next + 5 {
            let r = lib.records_for_new(e);
            s.commit_wait_current(r).unwrap();
        }
        check(&s, &lib.m);
    }
    assert!(s.stats().ks.flushes > 0, "no flush happened");
    s.close();
    drop(s);
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    check(&s, &lib.m);
    s.close();
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn merged_tag_carriers_read_as_target() {
    let dir = temp_dir("merge");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    let (a, b) = (900, 901);
    s.commit_wait_current(vec![create(a, TAG, "a", 0), create(b, TAG, "b", 0)])
        .unwrap();
    let n = 700u64;
    for e in 1..=n {
        let mut r = vec![
            create(e, CHARACTER, &format!("c{e:04}"), e as i64),
            set(e, NAME, &format!("c{e:04}")),
        ];
        if e.is_multiple_of(2) {
            r.push(assign(e, a, true));
        }
        if e.is_multiple_of(3) {
            r.push(assign(e, b, true));
        }
        s.commit_wait_current(r).unwrap();
    }
    let want: Vec<u64> = (1..=n)
        .filter(|e| e.is_multiple_of(2) || e.is_multiple_of(3))
        .collect();
    let f = Filter {
        characters: true,
        personas: true,
        histories: true,
        all_tags: vec![b],
        ..Filter::default()
    };
    let byname = Sort::Key {
        sort: BY_NAME,
        desc: false,
    };
    s.commit_wait_current(vec![rec("tagMerge", vec![Value::Id(a), Value::Id(b)])])
        .unwrap();
    narrow_reads_are_whole_reads(&s, &[2, 3, 6]);
    let (got, first) = all_pages(&s, query(f.clone(), byname, 50));
    assert_eq!(got, want);
    if first.total_exact {
        assert_eq!(first.total, Some(want.len() as u64));
    }
    s.commit_wait_current(vec![assign(1, a, true)]).unwrap();
    let mut want1 = want.clone();
    want1.insert(0, 1);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    loop {
        let done = s
            .derived(|v| {
                let p = key::of(key::FOLD);
                Ok(v.scan(&p, &key::prefix_end(&p), 1)?.is_empty())
            })
            .unwrap();
        if done {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "fold did not finish"
        );
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    let (got, first) = all_pages(&s, query(f.clone(), byname, 50));
    assert_eq!(got, want1);
    assert_eq!(first.total, Some(want1.len() as u64));
    assert!(first.total_exact);
    let fa = Filter {
        all_tags: vec![a],
        ..f.clone()
    };
    assert_eq!(all_pages(&s, query(fa, byname, 50)).0, want1);
    let ents = s.library_entities(&[6]).unwrap();
    assert_eq!(ents[0].as_ref().unwrap().tags, vec![b]);
    narrow_reads_are_whole_reads(&s, &[1, 2, 3, 6, a, b]);
    s.close();
    drop(s);
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    assert_eq!(all_pages(&s, query(f.clone(), byname, 50)).0, want1);
    let (r, _) = all_pages(
        &s,
        query(
            f,
            Sort::Random {
                seed: 3,
                desc: false,
            },
            50,
        ),
    );
    let mut r = r;
    r.sort_unstable();
    assert_eq!(r, want1);
    s.close();
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn field_has_one_head() {
    use super::library_query::Stored;
    let dir = temp_dir("one-head");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    let f = FieldRef::Key(b"ext:x".to_vec());
    let json = |s: &str| {
        rec(
            "jsonValue",
            vec![
                Value::Sel(0, 1),
                Value::Field(f.clone()),
                text(s),
                Value::Absent,
                Value::Absent,
            ],
        )
    };
    let txt = |s: &str| {
        rec(
            "textValue",
            vec![
                Value::Sel(0, 1),
                Value::Field(f.clone()),
                text(s),
                Value::Absent,
                Value::Absent,
            ],
        )
    };
    let heads = |s: &Store| {
        s.derived(|v| {
            let p = key::id(key::HEAD, 1);
            Ok(v.scan(&p, &key::prefix_end(&p), usize::MAX)?.len())
        })
        .unwrap()
    };
    let value = |s: &Store| {
        let e = s.library_entities(&[1]).unwrap()[0].clone().unwrap();
        narrow_reads_are_whole_reads(s, &[1]);
        e.values.into_iter().find(|(g, _)| *g == f).map(|(_, v)| v)
    };
    s.commit_wait_current(vec![create(1, CHARACTER, "a.png", 5), txt("one")])
        .unwrap();
    assert_eq!(value(&s), Some(Stored::Text(b"one".to_vec())));
    s.commit_wait_current(vec![json("{\"a\":1}")]).unwrap();
    assert_eq!(value(&s), Some(Stored::Json(b"{\"a\":1}".to_vec())));
    assert_eq!(heads(&s), 1);
    s.commit_wait_current(vec![txt("two")]).unwrap();
    assert_eq!(value(&s), Some(Stored::Text(b"two".to_vec())));
    assert_eq!(heads(&s), 1);
    s.commit_wait_current(vec![json("[1]"), json("[2]")]).unwrap();
    s.close();
    drop(s);
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    assert_eq!(value(&s), Some(Stored::Json(b"[2]".to_vec())));
    s.commit_wait_current(vec![rec(
        "valueDelete",
        vec![
            Value::Sel(0, 1),
            Value::Field(f.clone()),
            Value::Absent,
            Value::Absent,
        ],
    )])
    .unwrap();
    assert_eq!(value(&s), None);
    assert_eq!(heads(&s), 0);
    s.close();
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn entity_key_unique_until_deleted() {
    let dir = temp_dir("delete");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    s.commit_wait_current(vec![create(900, TAG, "t", 0)]).unwrap();
    s.commit_wait_current(vec![
        create(1, CHARACTER, "a.png", 5),
        set(1, NAME, "A"),
        assign(1, 900, true),
        rec("fav", vec![Value::Id(1), Value::Bit(true)]),
        rec(
            "jsonValue",
            vec![
                Value::Sel(0, 1),
                Value::Field(FieldRef::Key(b"ext:x".to_vec())),
                text("{\"a\":1}"),
                Value::Absent,
                Value::Absent,
            ],
        ),
        rec(
            "itemPlace",
            vec![
                Value::Id(1),
                Value::UInt(0),
                Value::UInt(3),
                Value::UInt(10),
            ],
        ),
        rec(
            "textValue",
            vec![
                Value::Sel(0, 1),
                Value::Field(library::item_field(0, 3)),
                text("hi"),
                Value::Absent,
                Value::Absent,
            ],
        ),
        rec(
            "cardHash",
            vec![Value::Id(1), Value::UInt(0), Value::Bytes(vec![1, 2, 3])],
        ),
    ])
    .unwrap();
    narrow_reads_are_whole_reads(&s, &[1, 900]);
    assert!(
        s.commit_wait_current(vec![create(2, CHARACTER, "a.png", 6)])
            .is_err()
    );
    assert_eq!(
        s.library_ids(&[(CHARACTER, b"a.png".to_vec())]).unwrap(),
        vec![Some(1)]
    );
    assert_eq!(s.library_by_hash(0, &[1, 2, 3], 10).unwrap(), vec![1]);
    let e = s.library_entities(&[1]).unwrap()[0].clone().unwrap();
    assert_eq!(e.items, vec![(0, 3, 10)]);
    assert!(e.fav);
    assert_eq!(e.tags, vec![900]);
    assert_eq!(e.values.len(), 3);
    s.commit_wait_current(vec![rec("entityDelete", vec![Value::Id(1)])])
        .unwrap();
    let left = s
        .derived(|v| {
            let mut n = 0;
            for st in [
                key::ENTITY,
                key::HEAD,
                key::ITEM,
                key::ITEM_AT,
                key::FAV,
                key::HASH,
                key::VERSION,
                key::MEMBER_OF,
            ] {
                let p = key::id(st, 1);
                n += v.scan(&p, &key::prefix_end(&p), usize::MAX)?.len();
            }
            for st in [key::ORDER, key::RAND, key::HASH_INDEX] {
                let p = key::of(st);
                n += v.scan(&p, &key::prefix_end(&p), usize::MAX)?.len();
            }
            n += v
                .scan(
                    &key::ids(key::MEMBER, 900, 1),
                    &key::prefix_end(&key::ids(key::MEMBER, 900, 1)),
                    9,
                )?
                .len();
            Ok(n)
        })
        .unwrap();
    assert_eq!(left, 0);
    s.commit_wait_current(vec![create(2, CHARACTER, "a.png", 6)])
        .unwrap();
    assert!(
        s.commit_wait_current(vec![rec("entityDelete", vec![Value::Id(900)])])
            .is_err()
    );
    s.commit_wait_current(vec![
        rec("tagMerge", vec![Value::Id(900), Value::Absent]),
        rec("entityDelete", vec![Value::Id(900)]),
    ])
    .unwrap();
    s.close();
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn permute_is_invertible_bijection() {
    for n in [1u64, 2, 3, 7, 64, 1000] {
        let mut seen = vec![false; n as usize];
        for i in 0..n {
            let r = permute(i, n, 99);
            assert!(!seen[r as usize]);
            seen[r as usize] = true;
            assert_eq!(unpermute(r, n, 99), i);
        }
    }
}

#[test]
fn bulk_load_numbers_every_scope() {
    for failpoint in [0u8, 2] {
        let dir = temp_dir("bulk-numbers");
        let mut lib = Lib {
            m: BTreeMap::new(),
            seed: 11,
        };
        let s = Store::open_in(&dir, SMALL, pool()).unwrap();
        let mut l = s.loader().unwrap();
        l.add(tag_records()).unwrap();
        for e in 1..=80 {
            l.add(lib.records_for_new(e)).unwrap();
        }
        l.fail_at(failpoint);
        let done = l.finish();
        let s = if failpoint == 0 {
            assert!(done.unwrap().number_entries > 0);
            s
        } else {
            assert!(done.is_err());
            drop(s);
            Store::open_in(&dir, SMALL, pool()).unwrap()
        };
        check(&s, &lib.m);
        for _ in 0..120 {
            let r = lib.change();
            if !r.is_empty() {
                s.commit_wait_current(r).unwrap();
            }
        }
        for e in 2000..2005 {
            s.commit_wait_current(lib.records_for_new(e)).unwrap();
        }
        check(&s, &lib.m);
        let mut l = s.loader().unwrap();
        l.add(lib.records_for_new(3000)).unwrap();
        lib.m.remove(&3000);
        assert!(matches!(l.finish(), Err(StoreError::Rejected(_))));
        check(&s, &lib.m);
        drop(s);
        let s = Store::open_in(&dir, SMALL, pool()).unwrap();
        check(&s, &lib.m);
        drop(s);
        fs::remove_dir_all(&dir).unwrap();
    }
}

fn entity_feed(s: &Store, after: u64) -> Vec<(u64, Option<String>)> {
    use super::chat_query::Js;
    let js = s
        .chat_query(|v| super::chat_query::entity_changes(v, after, 100))
        .unwrap();
    let Js::Obj(fields) = js else { panic!() };
    let Js::Arr(entries) = &fields[0].1 else {
        panic!()
    };
    entries
        .iter()
        .map(|e| {
            let Js::Obj(f) = e else { panic!() };
            let Js::Big(id) = f[1].1 else { panic!() };
            let deleted_key = match &f[2].1 {
                Js::Obj(g) => match &g[1].1 {
                    Js::Text(k) => Some(String::from_utf8(k.clone()).unwrap()),
                    _ => panic!(),
                },
                _ => None,
            };
            (id, deleted_key)
        })
        .collect()
}

#[test]
fn change_feed_lists_entity_once() {
    let dir = temp_dir("feed");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    for e in 1..=3 {
        s.commit_wait_current(vec![
            set(e, NAME, "n"),
            create(e, CHARACTER, &format!("c{e}"), 0),
        ])
        .unwrap();
    }
    assert_eq!(entity_feed(&s, 0), vec![(1, None), (2, None), (3, None)]);
    let after = s.durable_end();
    s.commit_wait_current(vec![set(1, NAME, "m")]).unwrap();
    s.commit_wait_current(vec![rec("entityDelete", vec![Value::Id(2)])])
        .unwrap();
    let want = vec![(3, None), (1, None), (2, Some("c2".to_string()))];
    assert_eq!(entity_feed(&s, 0), want);
    assert_eq!(entity_feed(&s, after - 1).len(), 2);
    s.close();
    drop(s);
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    assert_eq!(entity_feed(&s, 0), want);
    s.close();
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn local_import_records_follow_paths() {
    use super::local_import;
    let dir = temp_dir("local-import");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    s.commit_wait_current(vec![create(1, CHARACTER, "c1", 0)]).unwrap();
    let mtime = |p: &str, m: Option<f64>, dup: Option<u64>| {
        rec(
            "localImportMtime",
            vec![
                text(p),
                m.map_or(Value::Absent, Value::F64),
                dup.map_or(Value::Absent, Value::Id),
            ],
        )
    };
    s.commit_wait_current(vec![
        mtime("/a/x.png", Some(10.5), None),
        mtime("/a/y.png", Some(11.0), Some(1)),
        mtime("/b/z.png", Some(12.0), None),
        rec(
            "localImportSkip",
            vec![
                text("/a/n.txt"),
                Value::F64(3.0),
                text("not a card"),
                Value::Time(5),
            ],
        ),
    ])
    .unwrap();
    let paths = |after: Option<&str>| {
        s.chat_query(|v| local_import::mtime_paths_after(v, after.map(str::as_bytes), 10))
            .unwrap()
            .into_iter()
            .map(|p| String::from_utf8(p).unwrap())
            .collect::<Vec<_>>()
    };
    assert_eq!(paths(None), ["/a/x.png", "/a/y.png", "/b/z.png"]);
    assert_eq!(paths(Some("/a/x.png")), ["/a/y.png", "/b/z.png"]);
    assert_eq!(
        s.chat_query(|v| local_import::mtime(v, b"/a/y.png"))
            .unwrap(),
        Some((11.0, Some(1)))
    );
    assert_eq!(
        s.chat_query(|v| local_import::skip(v, b"/a/n.txt")).unwrap(),
        Some((3.0, b"not a card".to_vec()))
    );
    s.commit_wait_current(vec![mtime("/a/x.png", None, None)]).unwrap();
    s.commit_wait_current(vec![rec("entityDelete", vec![Value::Id(1)])])
        .unwrap();
    assert_eq!(paths(None), ["/b/z.png"]);
    s.close();
    drop(s);
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    assert_eq!(
        s.chat_query(|v| local_import::mtime_paths_after(v, None, 10))
            .unwrap(),
        vec![b"/b/z.png".to_vec()]
    );
    s.close();
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}
