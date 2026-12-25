use std::fs;
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;

use super::books::{self, BOOK, ENTRY, PLACE};
use super::chat;
use super::chat_query::Js;
use super::history::{self, PURGE_SLICE};
use super::library_query::Stored;
use super::place_records::{KEEPER, as_change, create, keeper, place_value, placed};
use super::*;
use crate::log::format::{FieldRef, Record, Value, kind_by_name};
use crate::search::Scope;
use crate::search::query::{Clause, Limits, Order, Query};

fn temp_dir(name: &str) -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    let dir = st_test_run_root::run_root().join(format!(
        "st-engine-history-{}-{name}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&dir);
    dir
}

const SMALL: StoreConfig = StoreConfig {
    log: log::Config {
        block_size: 256,
        file_target: 4096,
    },
    ks: KsConfig {
        log_bytes: 8 << 10,
        fan_in: 3,
        block_size: 256,
        max_frozen: 1,
    },
    live_fraction: 0.5,
    relocate_bytes: 1024,
};

fn pool() -> Arc<Pool> {
    Pool::new(16 << 10, 64 << 10, 4, 1, 2, 2)
}

fn rec(kind: &str, values: Vec<Value>) -> Record {
    Record::new(kind_by_name(kind).unwrap(), values).unwrap()
}

fn text(s: &str) -> Value {
    Value::Text(s.as_bytes().to_vec())
}

const BOOK_ID: u64 = 1;
const ENTRY_ID: u64 = 10;
const PLACE_ID: u64 = 20;
const USER: u64 = 1;
const TAB: u64 = 7;
const OTHER_TAB: u64 = 8;
const CONTENT: u64 = 104;
const UID: u64 = 100;
const KEYS: u64 = 0;

fn content() -> FieldRef {
    FieldRef::Code(CONTENT)
}

#[derive(Clone, Copy)]
struct By {
    tab: Option<u64>,
}

const NOBODY: By = By { tab: None };

fn by(tab: u64) -> By {
    By { tab: Some(tab) }
}

fn meta(c: u64, b: By) -> Vec<Value> {
    vec![
        Value::Id(c),
        Value::Time(1_700_000_000_000 + c as i64),
        b.tab.map_or(Value::Absent, Value::Id),
        Value::Id(USER),
    ]
}

fn set(c: u64, f: &FieldRef, v: &str, json: bool, b: By) -> Record {
    let mut vals = vec![
        Value::Id(ENTRY_ID),
        Value::Field(f.clone()),
        text(v),
        Value::Bit(json),
    ];
    vals.extend(meta(c, b));
    rec("histSet", vals)
}

fn edit(c: u64, f: &FieldRef, offset: u64, removed: u64, t: &str, b: By) -> Record {
    let mut vals = vec![
        Value::Id(ENTRY_ID),
        Value::Field(f.clone()),
        Value::UInt(offset),
        Value::UInt(removed),
        text(t),
        Value::Bit(false),
    ];
    vals.extend(meta(c, b));
    rec("histEdit", vals)
}

fn del(c: u64, f: &FieldRef, b: By) -> Record {
    let mut vals = vec![Value::Id(ENTRY_ID), Value::Field(f.clone())];
    vals.extend(meta(c, b));
    rec("histDelete", vals)
}

fn place(c: u64, list: u64, item: u64, position: Option<u64>, b: By) -> Record {
    let mut vals = vec![
        Value::Id(ENTRY_ID),
        Value::UInt(list),
        Value::UInt(item),
        position.map_or(Value::Absent, Value::UInt),
    ];
    vals.extend(meta(c, b));
    rec("histPlace", vals)
}

fn take_out(c: u64) -> Record {
    let mut vals = vec![Value::Id(PLACE_ID)];
    vals.extend(meta(c, NOBODY).into_iter().take(4));
    rec("histEntityDelete", vals)
}

fn restore(c: u64, key: &str) -> Record {
    let mut vals = vec![
        Value::Id(PLACE_ID),
        Value::UInt(PLACE),
        text(key),
        Value::F64(0.0),
    ];
    vals.extend(meta(c, NOBODY).into_iter().take(4));
    rec("histRestore", vals)
}

fn revert(c: u64, f: &FieldRef, target: u64) -> Record {
    let mut vals = vec![
        Value::Id(ENTRY_ID),
        Value::Field(f.clone()),
        Value::Id(target),
    ];
    vals.extend(meta(c, NOBODY).into_iter().take(4));
    rec("histRevert", vals)
}

fn purge(f: Option<&FieldRef>, target: Option<u64>, marker: Option<u64>) -> Record {
    rec(
        "histPurge",
        vec![
            Value::Id(ENTRY_ID),
            f.map_or(Value::Absent, |f| Value::Field(f.clone())),
            target.map_or(Value::Absent, Value::Id),
            Value::Bit(marker.is_some()),
            marker.map_or(Value::Absent, Value::Id),
            Value::Time(1_700_000_000_000),
            Value::Absent,
            Value::Id(USER),
        ],
    )
}

fn open(dir: &std::path::Path) -> Store {
    open_with(dir, pool())
}

fn open_with(dir: &std::path::Path, pool: Arc<Pool>) -> Store {
    let s = Store::open_in(dir, SMALL, pool).unwrap();
    if s.derived(|v| library::entity_info(v, BOOK_ID))
        .unwrap()
        .is_none()
    {
        let key_map = |space: u8, id: u64, k: &str| {
            rec(
                "keyMap",
                vec![Value::Sel(space, id), Value::Bytes(k.as_bytes().to_vec())],
            )
        };
        s.commit_wait_current(vec![
            key_map(chat::KEYED_USER, USER, "user-1"),
            key_map(chat::KEYED_SESSION, TAB, "tab-7"),
            key_map(chat::KEYED_SESSION, OTHER_TAB, "tab-8"),
            rec(
                "jsonValue",
                vec![
                    Value::Sel(0, BOOK_ID),
                    Value::Field(FieldRef::Code(books::DEFINED)),
                    text(""),
                    Value::Absent,
                    Value::Absent,
                ],
            ),
            rec(
                "entityCreate",
                vec![
                    Value::Id(BOOK_ID),
                    Value::UInt(BOOK),
                    text("b"),
                    Value::F64(0.0),
                ],
            ),
            create(ENTRY_ID, ENTRY, "10"),
            as_change(1, place_value(PLACE_ID, ENTRY_ID, 5, None)),
            create(PLACE_ID, PLACE, "1:0"),
            keeper(),
            as_change(2, place_value(21, ENTRY_ID, 0, None)),
            create(21, PLACE, &format!("{KEEPER}:0")),
        ])
        .unwrap();
    }
    s
}

fn rejected(s: &Store, r: Vec<Record>) -> bool {
    matches!(s.commit_wait_current(r), Err(StoreError::Rejected(_)))
}

fn values(s: &Store) -> Vec<(FieldRef, String)> {
    values_of(s, ENTRY_ID)
}

fn values_of(s: &Store, e: u64) -> Vec<(FieldRef, String)> {
    let Some(e) = s.library_entities(&[e]).unwrap().pop().unwrap() else {
        return Vec::new();
    };
    let mut out: Vec<(FieldRef, String)> = e
        .values
        .into_iter()
        .map(|(f, v)| {
            let v = match v {
                Stored::Text(t) => String::from_utf8(t).unwrap(),
                Stored::Json(j) => format!("json:{}", String::from_utf8(j).unwrap()),
            };
            (f, v)
        })
        .collect();
    out.sort_by(|a, b| format!("{:?}", a.0).cmp(&format!("{:?}", b.0)));
    out
}

fn value(s: &Store, f: &FieldRef) -> Option<String> {
    values(s).into_iter().find(|(g, _)| g == f).map(|(_, v)| v)
}

fn get<'a>(o: &'a Js, name: &str) -> &'a Js {
    let Js::Obj(fields) = o else {
        panic!("not an object: {o:?}")
    };
    &fields.iter().find(|(k, _)| *k == name).unwrap().1
}

fn changes(s: &Store, f: Option<&FieldRef>) -> Vec<(u64, String)> {
    changes_of(s, ENTRY_ID, f)
}

fn changes_of(s: &Store, e: u64, f: Option<&FieldRef>) -> Vec<(u64, String)> {
    let page = s
        .chat_query(|v| history::history_page(v, e, f, None, 1000))
        .unwrap();
    let Js::Arr(rows) = get(&page, "changes") else {
        panic!()
    };
    rows.iter()
        .map(|r| {
            let (Js::Big(id), Js::Text(k)) = (get(r, "id"), get(r, "kind")) else {
                panic!("{r:?}")
            };
            (*id, String::from_utf8(k.clone()).unwrap())
        })
        .collect()
}

fn at(s: &Store, f: &FieldRef, c: u64) -> Option<Option<String>> {
    match s.chat_query(|v| history::history_value(v, ENTRY_ID, f, c)) {
        Ok(Js::Null) => Some(None),
        Ok(o) => {
            let Js::Text(t) = get(&o, "value") else {
                panic!()
            };
            Some(Some(String::from_utf8(t.clone()).unwrap()))
        }
        Err(_) => None,
    }
}

fn found(s: &Store, word: &str) -> Vec<u64> {
    let q = Query {
        scope: Scope::book(BOOK_ID),
        clauses: vec![Clause {
            text: word.as_bytes().to_vec(),
            fields: None,
            negate: false,
            quoted: false,
        }],
        filters: Vec::new(),
        order: Order::Relevance,
        limit: 100,
        after: None,
        weights: None,
        limits: Limits::default(),
    };
    s.search(&q)
        .unwrap()
        .hits
        .into_iter()
        .map(|h| h.doc)
        .collect()
}

const LONG: &str = "In the north of the old kingdom a dragon sleeps under the hill, and the village keeps its watch \
                    from the tower by the river, where the knight who once fought it still lives, older now, \
                    remembering every word of the song they sang that night.";

fn long(tail: &str) -> String {
    format!("{LONG}{tail}")
}

fn end(tail: &str) -> u64 {
    (LONG.len() + tail.len()) as u64
}

fn churn(s: &Store, from: u64, n: u64, f: &FieldRef) {
    for c in from..from + n {
        s.commit_wait_current(vec![filler(), set(c, f, &format!("n{c}"), false, NOBODY)])
            .unwrap();
    }
}

fn filler() -> Record {
    rec(
        "textValue",
        vec![
            Value::Sel(0, BOOK_ID),
            Value::Field(FieldRef::Key(b"filler".to_vec())),
            text(&"f".repeat(400)),
            Value::Absent,
            Value::Absent,
        ],
    )
}

fn clean(s: &Store) {
    for _ in 0..20 {
        s.inner.ks.freeze_at(s.durable_end());
        s.inner.ks.wait_flushed().unwrap();
        s.wake_cleaner();
        s.clean().unwrap();
        if s.stats().cleaned_files > 0 {
            return;
        }
    }
    panic!("nothing was cleaned: {:?}", s.stats());
}

fn live_kinds(s: &Store) -> Vec<&'static str> {
    let mut all = Vec::new();
    let mut next = 0;
    loop {
        let (batch, n) = s.log().iterate_sized(next, 4096).unwrap();
        if batch.is_empty() {
            break;
        }
        all.extend(batch.into_iter().map(|(p, r, _)| (p, r)));
        next = n;
    }
    s.derived(|v| {
        let mut out = Vec::new();
        for (p, r) in &all {
            if derive::deriver(r.kind).is_live(r, *p, v)? {
                out.push(r.kind.name);
            }
        }
        Ok(out)
    })
    .unwrap()
}

fn count(kinds: &[&str], kind: &str) -> usize {
    kinds.iter().filter(|k| **k == kind).count()
}

fn wait_forgotten(s: &Store) {
    for _ in 0..1000 {
        if !s.derived(history::any_purge_pending).unwrap() {
            return;
        }
        s.inner.ks.pool().exec.pause(std::time::Duration::from_millis(5));
    }
    panic!("a purge is still pending");
}

#[test]
fn changes_kept_with_author_and_time() {
    let dir = temp_dir("kept");
    let s = open(&dir);
    let f = content();
    let uid = FieldRef::Code(UID);
    s.commit_wait_current(vec![set(100, &f, &long(" quiet"), false, NOBODY)])
        .unwrap();
    s.commit_wait_current(vec![edit(101, &f, end(" "), 5, "loud", NOBODY)])
        .unwrap();
    s.commit_wait_current(vec![set(102, &uid, "0", true, NOBODY)])
        .unwrap();
    s.commit_wait_current(vec![rec(
        "histEdit",
        [
            vec![
                Value::Id(ENTRY_ID),
                Value::Field(uid.clone()),
                Value::UInt(0),
                Value::UInt(1),
                text("12"),
                Value::Bit(true),
            ],
            meta(103, NOBODY),
        ]
        .concat(),
    )])
    .unwrap();
    assert_eq!(value(&s, &f), Some(long(" loud")));
    assert_eq!(value(&s, &uid).as_deref(), Some("json:12"));
    assert_eq!(found(&s, "loud"), vec![PLACE_ID]);
    assert!(found(&s, "quiet").is_empty());
    assert_eq!(
        changes(&s, Some(&f)),
        vec![(101, "edit".into()), (100, "set".into())]
    );
    assert_eq!(
        changes(&s, Some(&uid)),
        vec![(103, "set".into()), (102, "set".into())]
    );
    assert_eq!(at(&s, &f, 100), Some(Some(long(" quiet"))));
    assert_eq!(at(&s, &f, 101), Some(Some(long(" loud"))));
    assert_eq!(at(&s, &uid, 102), Some(Some("0".into())));
    assert!(rejected(
        &s,
        vec![set(104, &f, &long(" loud"), false, NOBODY)]
    ));
    assert!(rejected(&s, vec![set(101, &uid, "1", true, NOBODY)]));
    assert!(rejected(&s, vec![set(99, &f, "older", false, NOBODY)]));
    s.commit_wait_current(vec![del(104, &f, NOBODY)]).unwrap();
    assert_eq!(value(&s, &f), None);
    assert!(found(&s, "loud").is_empty());
    assert_eq!(at(&s, &f, 104), Some(None));
    let live = live_kinds(&s);
    assert_eq!(count(&live, "histSet"), 5, "with the places' own");
    assert_eq!(count(&live, "histEdit"), 1);
    assert_eq!(count(&live, "histDelete"), 1);
    s.close();
    drop(s);
    let s = open(&dir);
    s.abandon();
    std::mem::forget(s);
    let s = open(&dir);
    let comment = FieldRef::Code(103);
    churn(&s, 200, 60, &comment);
    clean(&s);
    assert!(s.stats().relocated_records > 0);
    assert_eq!(at(&s, &f, 100), Some(Some(long(" quiet"))));
    assert_eq!(at(&s, &f, 101), Some(Some(long(" loud"))));
    assert_eq!(at(&s, &comment, 200), Some(Some("n200".into())));
    assert_eq!(value(&s, &uid).as_deref(), Some("json:12"));
    assert_eq!(value(&s, &comment).as_deref(), Some("n259"));
    assert_eq!(changes(&s, Some(&comment)).len(), 60);
    s.close();
    drop(s);
    let s = open(&dir);
    assert_eq!(at(&s, &comment, 230), Some(Some("n230".into())));
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn each_write_is_own_change() {
    let dir = temp_dir("own");
    let s = open(&dir);
    let f = content();
    s.commit_wait_current(vec![set(100, &f, LONG, false, NOBODY)])
        .unwrap();
    s.commit_wait_current(vec![edit(101, &f, end(""), 0, " t", by(TAB))])
        .unwrap();
    s.commit_wait_current(vec![edit(102, &f, end(" t"), 0, "y", by(TAB))])
        .unwrap();
    s.commit_wait_current(vec![edit(103, &f, end(" ty"), 0, "p", by(OTHER_TAB))])
        .unwrap();
    s.commit_wait_current(vec![edit(104, &f, end(" typ"), 0, "e", NOBODY)])
        .unwrap();
    assert_eq!(value(&s, &f), Some(long(" type")));
    assert_eq!(
        changes(&s, Some(&f))
            .iter()
            .map(|c| c.0)
            .collect::<Vec<_>>(),
        vec![104, 103, 102, 101, 100]
    );
    assert_eq!(at(&s, &f, 102), Some(Some(long(" ty"))));
    assert_eq!(count(&live_kinds(&s), "histEdit"), 4);
    let page = s
        .chat_query(|v| history::history_page(v, ENTRY_ID, Some(&f), None, 2))
        .unwrap();
    let Js::Arr(rows) = get(&page, "changes") else {
        panic!()
    };
    assert_eq!(*get(&page, "more"), Js::Bool(true));
    assert_eq!(*get(&rows[0], "session"), Js::Null);
    assert_eq!(*get(&rows[1], "session"), Js::Big(OTHER_TAB));
    assert_eq!(*get(&rows[1], "user"), Js::Big(USER));
    let page = s
        .chat_query(|v| history::history_page(v, ENTRY_ID, Some(&f), Some(103), 10))
        .unwrap();
    let Js::Arr(rows) = get(&page, "changes") else {
        panic!()
    };
    assert_eq!(rows.len(), 3);
    assert_eq!(*get(&rows[0], "session"), Js::Big(TAB));
    assert!(rejected(&s, vec![edit(105, &f, 0, 0, "x", by(99))]));
    let item = library::item_field(KEYS, 1);
    s.commit_wait_current(vec![set(400, &item, "k", false, NOBODY)])
        .unwrap();
    s.commit_wait_current(vec![place(401, KEYS, 1, Some(10), by(TAB))])
        .unwrap();
    s.commit_wait_current(vec![place(402, KEYS, 1, Some(20), by(TAB))])
        .unwrap();
    s.commit_wait_current(vec![edit(403, &item, 1, 0, "k", by(TAB))])
        .unwrap();
    assert_eq!(
        changes(&s, Some(&item)),
        vec![
            (403, "set".into()),
            (402, "place".into()),
            (401, "place".into()),
            (400, "set".into())
        ]
    );
    let e = s
        .library_entities(&[ENTRY_ID])
        .unwrap()
        .pop()
        .unwrap()
        .unwrap();
    assert_eq!(e.items, vec![(KEYS, 1, 20)]);
    s.close();
    drop(s);
    let s = open(&dir);
    assert_eq!(value(&s, &f), Some(long(" type")));
    assert_eq!(at(&s, &f, 101), Some(Some(long(" t"))));
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn revert_is_new_change() {
    let dir = temp_dir("revert");
    let s = open(&dir);
    let f = content();
    s.commit_wait_current(vec![set(100, &f, "one", false, NOBODY)])
        .unwrap();
    s.commit_wait_current(vec![set(101, &f, "two", false, NOBODY)])
        .unwrap();
    s.commit_wait_current(vec![del(102, &f, NOBODY)]).unwrap();
    s.commit_wait_current(vec![revert(103, &f, 100)]).unwrap();
    assert_eq!(value(&s, &f).as_deref(), Some("one"));
    assert_eq!(found(&s, "one"), vec![PLACE_ID]);
    s.commit_wait_current(vec![revert(104, &f, 102)]).unwrap();
    assert_eq!(value(&s, &f), None);
    assert_eq!(
        changes(&s, Some(&f)),
        vec![
            (104, "delete".into()),
            (103, "set".into()),
            (102, "delete".into()),
            (101, "set".into()),
            (100, "set".into())
        ]
    );
    assert!(rejected(&s, vec![revert(105, &f, 102)]));
    assert!(rejected(&s, vec![revert(105, &f, 999)]));
    let item = library::item_field(KEYS, 0);
    s.commit_wait_current(vec![
        set(105, &item, "k", false, NOBODY),
        place(106, KEYS, 0, Some(1), NOBODY),
    ])
    .unwrap();
    s.commit_wait_current(vec![place(107, KEYS, 0, Some(2), NOBODY)])
        .unwrap();
    s.commit_wait_current(vec![revert(108, &item, 106)]).unwrap();
    let e = s
        .library_entities(&[ENTRY_ID])
        .unwrap()
        .pop()
        .unwrap()
        .unwrap();
    assert_eq!(e.items, vec![(KEYS, 0, 1)]);
    assert!(rejected(
        &s,
        vec![rec(
            "stateRevert",
            vec![
                Value::Id(109),
                Value::Id(100),
                Value::Time(0),
                Value::UInt(0),
                Value::Absent,
                Value::Absent,
                Value::Absent,
            ],
        )]
    ));
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn taken_out_entry_comes_back_as_it_was() {
    let dir = temp_dir("restore");
    let s = open(&dir);
    let f = content();
    let item = library::item_field(KEYS, 0);
    s.commit_wait_current(vec![
        set(100, &f, "a dragon", false, NOBODY),
        set(101, &FieldRef::Code(UID), "0", true, NOBODY),
        set(102, &item, "wyrm", false, NOBODY),
        place(103, KEYS, 0, Some(1), NOBODY),
        place_value(PLACE_ID, ENTRY_ID, 5, Some(3.0)),
    ])
    .unwrap();
    let before = (values(&s), values_of(&s, PLACE_ID));
    s.commit_wait_current(vec![take_out(104)]).unwrap();
    assert!(s.library_entities(&[PLACE_ID]).unwrap()[0].is_none());
    assert_eq!(values(&s), before.0, "the entry itself is untouched");
    assert!(found(&s, "dragon").is_empty());
    assert!(found(&s, "wyrm").is_empty());
    let page = s
        .chat_query(|v| history::deleted_page(v, BOOK_ID, None, 10))
        .unwrap();
    let Js::Arr(rows) = get(&page, "entries") else {
        panic!()
    };
    assert_eq!(rows.len(), 1);
    assert_eq!(*get(&rows[0], "key"), Js::Text(b"0".to_vec()));
    assert_eq!(*get(&rows[0], "position"), Js::Num(5.0));
    assert_eq!(*get(&rows[0], "index"), Js::Num(3.0));
    assert_eq!(*get(&rows[0], "entry"), Js::Big(ENTRY_ID));
    assert_eq!(*get(&rows[0], "binned"), Js::Bool(false));
    assert!(rejected(&s, vec![place_value(PLACE_ID, ENTRY_ID, 6, None)]));
    s.commit_wait_current(placed(11, "1:0", None)).unwrap();
    assert!(rejected(&s, vec![restore(105, "1:0")]));
    assert!(rejected(&s, vec![restore(105, "2:0")]));
    s.commit_wait_current(vec![restore(105, "1:1")]).unwrap();
    s.close();
    drop(s);
    let s = open(&dir);
    assert_eq!((values(&s), values_of(&s, PLACE_ID)), before);
    let e = s
        .library_entities(&[PLACE_ID])
        .unwrap()
        .pop()
        .unwrap()
        .unwrap();
    assert_eq!(e.key, b"1:1".to_vec());
    assert_eq!(found(&s, "dragon"), vec![PLACE_ID]);
    assert_eq!(found(&s, "wyrm"), vec![PLACE_ID]);
    assert_eq!(
        changes_of(&s, PLACE_ID, None),
        vec![(105, "restored".into()), (104, "deleted".into())]
    );
    let page = s
        .chat_query(|v| history::deleted_page(v, BOOK_ID, None, 10))
        .unwrap();
    assert_eq!(*get(&page, "entries"), Js::Arr(Vec::new()));
    assert!(rejected(&s, vec![restore(106, "1:2")]));
    churn(&s, 300, 60, &FieldRef::Code(105));
    s.commit_wait_current(vec![take_out(400)]).unwrap();
    for _ in 0..60 {
        s.commit_wait_current(vec![filler()]).unwrap();
    }
    clean(&s);
    s.commit_wait_current(vec![restore(401, "1:1")]).unwrap();
    let after: Vec<_> = values(&s)
        .into_iter()
        .filter(|(f, _)| *f != FieldRef::Code(105))
        .collect();
    assert_eq!((after, values_of(&s, PLACE_ID)), before);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn whole_value_survives_delete_and_restore() {
    let dir = temp_dir("restore-whole");
    let s = open(&dir);
    let f = FieldRef::Key(b"ext:x".to_vec());
    s.commit_wait_current(vec![
        rec(
            "jsonValue",
            vec![
                Value::Sel(0, PLACE_ID),
                Value::Field(f.clone()),
                text("{\"a\":1}"),
                Value::Absent,
                Value::Absent,
            ],
        ),
    ])
    .unwrap();
    let before = values_of(&s, PLACE_ID);
    assert!(before.contains(&(f.clone(), "json:{\"a\":1}".into())));
    s.commit_wait_current(vec![take_out(101)]).unwrap();
    s.commit_wait_current(vec![restore(102, "1:0")]).unwrap();
    assert_eq!(values_of(&s, PLACE_ID), before);
    s.close();
    drop(s);
    let s = open(&dir);
    assert_eq!(values_of(&s, PLACE_ID), before);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn forgetting_change_keeps_current_value() {
    let dir = temp_dir("purge-one");
    let s = open(&dir);
    let f = content();
    s.commit_wait_current(vec![set(100, &f, LONG, false, NOBODY)])
        .unwrap();
    s.commit_wait_current(vec![edit(101, &f, end(""), 0, " def", NOBODY)])
        .unwrap();
    s.commit_wait_current(vec![edit(102, &f, end(" def"), 0, " ghi", NOBODY)])
        .unwrap();
    s.commit_wait_current(vec![edit(103, &f, end(" def ghi"), 0, " jkl", NOBODY)])
        .unwrap();
    assert!(
        rejected(&s, vec![purge(Some(&f), Some(103), None)]),
        "the current one"
    );
    assert!(
        rejected(&s, vec![purge(Some(&f), Some(99), None)]),
        "no such change"
    );
    s.commit_wait_current(vec![purge(Some(&f), Some(101), Some(200))])
        .unwrap();
    assert_eq!(
        changes(&s, Some(&f)),
        vec![
            (103, "edit".into()),
            (102, "edit".into()),
            (101, "forgotten".into()),
            (100, "set".into())
        ]
    );
    assert_eq!(at(&s, &f, 101), None);
    assert_eq!(at(&s, &f, 102), Some(Some(long(" def ghi"))));
    assert_eq!(value(&s, &f), Some(long(" def ghi jkl")));
    let live = live_kinds(&s);
    assert_eq!(count(&live, "histEdit"), 2);
    assert_eq!(count(&live, "histPurge"), 1);
    s.commit_wait_current(vec![purge(Some(&f), Some(102), None)])
        .unwrap();
    assert_eq!(
        changes(&s, Some(&f)),
        vec![
            (103, "edit".into()),
            (101, "forgotten".into()),
            (100, "set".into())
        ]
    );
    assert_eq!(value(&s, &f), Some(long(" def ghi jkl")));
    assert_eq!(at(&s, &f, 103), Some(Some(long(" def ghi jkl"))));
    s.commit_wait_current(vec![purge(Some(&f), Some(101), None)])
        .unwrap();
    assert_eq!(
        changes(&s, Some(&f)),
        vec![(103, "edit".into()), (100, "set".into())]
    );
    let live = live_kinds(&s);
    assert_eq!(count(&live, "histPurge"), 0);
    assert_eq!(count(&live, "histEdit"), 1);
    assert_eq!(count(&live, "histSet"), 3, "with the places' own");
    churn(&s, 300, 60, &FieldRef::Code(105));
    clean(&s);
    s.close();
    drop(s);
    let s = open(&dir);
    assert_eq!(value(&s, &f), Some(long(" def ghi jkl")));
    assert_eq!(at(&s, &f, 100), Some(Some(LONG.into())));
    assert_eq!(at(&s, &f, 103), Some(Some(long(" def ghi jkl"))));
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn forgetting_all_runs_in_slices() {
    let dir = temp_dir("purge-all");
    let s = open(&dir);
    let f = content();
    let item = library::item_field(KEYS, 0);
    let comment = FieldRef::Code(103);
    let n = (PURGE_SLICE * 2 + 5) as u64;
    s.commit_wait_current(vec![set(100, &f, LONG, false, NOBODY)])
        .unwrap();
    for c in 101..101 + n {
        s.commit_wait_current(vec![edit(c, &f, 0, 0, "x", NOBODY)]).unwrap();
    }
    let last = 100 + n;
    let current = value(&s, &f);
    s.commit_wait_current(vec![
        set(last + 1, &item, "k", false, NOBODY),
        place(last + 2, KEYS, 0, Some(1), NOBODY),
        place(last + 3, KEYS, 0, Some(2), NOBODY),
        set(last + 4, &comment, "gone soon", false, NOBODY),
        del(last + 5, &comment, NOBODY),
        set(last + 6, &FieldRef::Code(106), "only", false, NOBODY),
    ])
    .unwrap();
    let marker = last + 10;
    let (tx, rx) = std::sync::mpsc::channel();
    s.inner.submit(Job::Commit(
        vec![purge(None, None, Some(marker))],
        Vec::new(),
        Box::new(move |r| {
            let _ = tx.send(r.map(|_| ()));
        }),
    ));
    rx.recv().unwrap().unwrap();
    assert_eq!(
        changes(&s, Some(&f)),
        vec![(last, "set".into()), (100, "forgotten".into())]
    );
    assert_eq!(at(&s, &f, last), Some(current.clone()));
    assert_eq!(value(&s, &f), current);
    assert_eq!(
        changes(&s, Some(&item)),
        vec![
            (last + 3, "place".into()),
            (last + 2, "forgotten".into()),
            (last + 1, "set".into())
        ]
    );
    assert_eq!(
        changes(&s, Some(&comment)),
        vec![(last + 5, "delete".into()), (last + 4, "forgotten".into())]
    );
    let e = s
        .library_entities(&[ENTRY_ID])
        .unwrap()
        .pop()
        .unwrap()
        .unwrap();
    assert_eq!(e.items, vec![(KEYS, 0, 2)]);
    assert_eq!(
        changes(&s, Some(&FieldRef::Code(106))),
        vec![(last + 6, "set".into())]
    );
    assert!(
        rejected(&s, vec![purge(Some(&f), Some(last), None)]),
        "pending"
    );
    assert!(rejected(&s, vec![revert(marker + 1, &f, 101)]), "forgotten");
    s.commit_wait_current(vec![edit(marker + 1, &f, 0, 0, "y", NOBODY)])
        .unwrap();
    let current = value(&s, &f);
    s.abandon();
    std::mem::forget(s);
    let s = open(&dir);
    wait_forgotten(&s);
    assert_eq!(value(&s, &f), current);
    assert_eq!(
        changes(&s, Some(&f)),
        vec![
            (marker + 1, "edit".into()),
            (last, "set".into()),
            (100, "forgotten".into())
        ]
    );
    s.derived(|v| {
        for c in 100..last {
            assert_eq!(super::state::change_loc(v, c)?, None, "{c}");
        }
        let p = super::kinds::key::id(history::KEEP, ENTRY_ID);
        assert!(
            v.scan(&p, &super::kinds::key::prefix_end(&p), 1)?
                .is_empty()
        );
        Ok(())
    })
    .unwrap();
    let live = live_kinds(&s);
    assert_eq!(count(&live, "histEdit"), 1);
    assert_eq!(count(&live, "histPurge"), 1);
    s.commit_wait_current(vec![purge(None, None, None)]).unwrap();
    wait_forgotten(&s);
    assert_eq!(changes(&s, Some(&f)), vec![(marker + 1, "set".into())]);
    assert_eq!(
        changes(&s, Some(&item)),
        vec![(last + 3, "place".into()), (last + 1, "set".into())]
    );
    assert_eq!(
        changes(&s, Some(&comment)),
        vec![(last + 5, "delete".into())]
    );
    assert_eq!(value(&s, &f), current);
    let live = live_kinds(&s);
    assert_eq!(count(&live, "histPurge"), 0);
    assert_eq!(count(&live, "histEdit"), 0);
    assert_eq!(count(&live, "histSet"), 5, "with the places' own");
    assert_eq!(count(&live, "histPlace"), 1);
    assert_eq!(count(&live, "histDelete"), 1);
    s.commit_wait_current(vec![purge(None, None, Some(marker + 2))])
        .unwrap();
    assert!(!s.derived(history::any_purge_pending).unwrap());
    assert_eq!(count(&live_kinds(&s), "histPurge"), 0);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn read_modify_commits_survive_cleaning() {
    let dir = temp_dir("memo-cleaning");
    let uid = FieldRef::Code(UID);
    const N: u64 = 160;
    let first = |i: u64| 1000 + i * 5;
    let check = |s: &Store| {
        let last = N - 1;
        assert_eq!(value(s, &content()), Some(format!("Z{last}b")));
        assert_eq!(value(s, &uid), Some(format!("json:\"u{last}\"")));
        for i in 0..N {
            let c = first(i);
            assert_eq!(
                at(s, &content(), c),
                Some(Some(format!("a{i}"))),
                "change {c}"
            );
            assert_eq!(
                at(s, &content(), c + 1),
                Some(Some(format!("a{i}b"))),
                "change {}",
                c + 1
            );
            assert_eq!(
                at(s, &content(), c + 3),
                Some(Some(format!("Z{i}b"))),
                "change {}",
                c + 3
            );
            if i % 2 == 1 {
                let before = format!("Z{}b", i - 1);
                assert_eq!(
                    at(s, &content(), c - 1),
                    Some(Some(format!("p{before}"))),
                    "change {}",
                    c - 1
                );
            }
        }
        let n = changes(s, Some(&content())).len() as u64;
        assert_eq!(n, N * 3 + N / 2);
    };
    {
        let s = open(&dir);
        let done = AtomicBool::new(false);
        std::thread::scope(|t| {
            t.spawn(|| {
                while !done.load(Ordering::Acquire) {
                    s.inner.ks.freeze_at(s.durable_end());
                    s.inner.ks.wait_flushed().unwrap();
                    s.wake_cleaner();
                    s.clean().unwrap();
                }
            });
            for i in 0..N {
                let c = first(i);
                let a = format!("a{i}");
                let mut recs = vec![filler()];
                if i % 2 == 1 {
                    recs.push(edit(c - 1, &content(), 0, 0, "p", NOBODY));
                }
                recs.extend([
                    set(c, &content(), &a, false, NOBODY),
                    edit(c + 1, &content(), a.len() as u64, 0, "b", NOBODY),
                    set(c + 2, &uid, &format!("\"u{i}\""), true, NOBODY),
                    edit(c + 3, &content(), 0, 1, "Z", NOBODY),
                ]);
                s.commit_wait_current(recs).unwrap();
            }
            done.store(true, Ordering::Release);
        });
        clean(&s);
        assert!(s.stats().cleaned_files > 0, "{:?}", s.stats());
        check(&s);
    }
    {
        let s = open(&dir);
        check(&s);
    }
    fs::remove_dir_all(&dir).unwrap();
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
}

/// Has everything flushed and cleaned, and checks that no finished log file is left that should have been cleaned, by
/// whether each record is live and not by the store's own count. Returns how many files were removed since the store was
/// made.
fn assert_all_cleaned(s: &Store, here: &str) -> usize {
    // A cleaned file is removed after the next flush.
    for _ in 0..2 {
        s.inner.ks.freeze_at(s.durable_end());
        s.inner.ks.wait_flushed().unwrap();
        s.wake_cleaner();
        s.clean().unwrap();
    }
    let mut removed = 0;
    for file in 0..file_of(s.inner.ks.covered()) {
        let Ok(meta) = fs::metadata(s.log().file_path(file)) else {
            removed += 1;
            continue;
        };
        let mut dead = 0;
        let mut next = log::position(file, 0);
        while file_of(next) == file {
            let (batch, n) = s.log().iterate_file(next, 256).unwrap();
            s.derived(|v| {
                for (p, r, len) in &batch {
                    // The store doesn't count its `moved` notes, a few bytes for each record that cleaning wrote again.
                    if r.kind.name != "moved" && !derive::deriver(r.kind).is_live(r, *p, v)? {
                        dead += *len;
                    }
                }
                Ok(())
            })
            .unwrap();
            next = n;
        }
        let live = meta.len() as f64 - dead as f64;
        assert!(
            live >= SMALL.live_fraction * meta.len() as f64,
            "{here}: log file {file} wasn't cleaned: {dead} of its {} bytes are dead",
            meta.len()
        );
    }
    removed
}

#[test]
fn random_history_matches_model() {
    let seeds: Vec<u64> = match std::env::var("ST_MODEL_SEED") {
        Ok(s) => vec![s.parse().unwrap()],
        Err(_) => {
            let n: u64 = std::env::var("ST_MODEL_SEEDS")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(3);
            (1..=n).collect()
        }
    };
    let steps: u64 = std::env::var("ST_MODEL_STEPS")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(300);
    let fields = [
        (FieldRef::Code(CONTENT), false),
        (FieldRef::Key(b"note".to_vec()), false),
        (FieldRef::Code(UID), true),
    ];
    for (seed, sim) in seeds.iter().flat_map(|&s| [(s, false), (s, true)]) {
        let mut rng = Rng(seed);
        let dir = temp_dir(&format!("random-{seed}-{sim}"));
        let mk = || {
            if sim {
                Pool::simulated(16 << 10, 64 << 10, 2, 2, seed ^ 0x5eed)
            } else {
                pool()
            }
        };
        let mut s = open_with(&dir, mk());
        let mut cur: Vec<Option<String>> = vec![None; fields.len()];
        let mut after: Vec<Vec<(u64, Option<String>)>> = vec![Vec::new(); fields.len()];
        let mut next = 1000u64;
        for step in 0..steps {
            let here = format!("seed {seed}{} step {step}", if sim { " (simulated)" } else { "" });
            if sim {
                for _ in 0..rng.below(6) {
                    s.inner.ks.pool().exec.pump();
                }
            }
            match rng.below(10) {
                0..=5 => {
                    let mut recs = Vec::new();
                    if rng.below(2) == 0 {
                        recs.push(filler());
                    }
                    let mut planned = cur.clone();
                    let mut made = Vec::new();
                    for _ in 0..1 + rng.below(5) {
                        let fi = rng.below(fields.len() as u64) as usize;
                        let (f, json) = &fields[fi];
                        let c = next;
                        let r = rng.below(10);
                        let new = match (&planned[fi], r) {
                            (Some(old), 0..=4) if !json => {
                                let off = rng.below(old.len() as u64 + 1);
                                let removed = rng.below(old.len() as u64 - off + 1).min(5);
                                let ins: String = (0..rng.below(4))
                                    .map(|_| (b'a' + rng.below(26) as u8) as char)
                                    .collect();
                                if removed == 0 && ins.is_empty() {
                                    continue;
                                }
                                let mut v = old.clone();
                                v.replace_range(off as usize..(off + removed) as usize, &ins);
                                recs.push(edit(c, f, off, removed, &ins, NOBODY));
                                Some(v)
                            }
                            (Some(_), 5) => {
                                recs.push(del(c, f, NOBODY));
                                None
                            }
                            _ => {
                                let v = if *json {
                                    format!("\"j{}\"", rng.below(1000))
                                } else {
                                    format!(
                                        "t{}{}",
                                        rng.below(1000),
                                        "x".repeat(rng.below(30) as usize)
                                    )
                                };
                                recs.push(set(c, f, &v, *json, NOBODY));
                                Some(v)
                            }
                        };
                        if new == planned[fi] {
                            recs.pop();
                            continue;
                        }
                        next += 1;
                        planned[fi] = new.clone();
                        made.push((fi, c, new));
                    }
                    if made.is_empty() {
                        continue;
                    }
                    s.commit_wait_current(recs)
                        .unwrap_or_else(|e| panic!("{here}: commit refused: {e:?}"));
                    cur = planned;
                    for (fi, c, v) in made {
                        after[fi].push((c, v));
                    }
                }
                6..=7 => {
                    for (fi, (f, json)) in fields.iter().enumerate() {
                        let want = cur[fi].as_ref().map(|v| {
                            if *json {
                                format!("json:{v}")
                            } else {
                                v.clone()
                            }
                        });
                        assert_eq!(value(&s, f), want, "{here}: current {f:?}");
                        assert_eq!(
                            changes(&s, Some(f)).len(),
                            after[fi].len(),
                            "{here}: changes of {f:?}"
                        );
                        if !json && !after[fi].is_empty() {
                            let (c, v) = &after[fi][rng.below(after[fi].len() as u64) as usize];
                            assert_eq!(
                                at(&s, f, *c),
                                Some(v.clone()),
                                "{here}: {f:?} as change {c} left it"
                            );
                        }
                    }
                }
                8 => {
                    s.inner.ks.freeze_at(s.durable_end());
                    s.inner.ks.wait_flushed().unwrap();
                    s.wake_cleaner();
                    s.clean().unwrap();
                    if rng.below(2) == 0 {
                        s.inner.ks.wait_merged();
                    }
                }
                _ => {
                    drop(s);
                    s = open_with(&dir, mk());
                }
            }
        }
        for (fi, (f, json)) in fields.iter().enumerate() {
            let want = cur[fi].as_ref().map(|v| {
                if *json {
                    format!("json:{v}")
                } else {
                    v.clone()
                }
            });
            assert_eq!(value(&s, f), want, "seed {seed}: current {f:?} at the end");
            if !json {
                for (c, v) in &after[fi] {
                    assert_eq!(
                        at(&s, f, *c),
                        Some(v.clone()),
                        "seed {seed}: {f:?} as change {c} left it"
                    );
                }
            }
        }
        let removed = assert_all_cleaned(&s, &format!("seed {seed}{}", if sim { " (simulated)" } else { "" }));
        assert!(
            steps < 100 || removed > 0,
            "seed {seed}: nothing was cleaned"
        );
        drop(s);
        fs::remove_dir_all(&dir).unwrap();
    }
}

#[test]
fn entities_page_by_key_without_deleted() {
    let dir = temp_dir("of-type");
    let s = open_with(&dir, pool());
    let mk = |e: u64, kind: u64, k: &str| {
        rec(
            "entityCreate",
            vec![Value::Id(e), Value::UInt(kind), text(k), Value::F64(0.0)],
        )
    };
    s.commit_wait_current(vec![
        mk(50, 18, "c"),
        mk(51, 18, "a"),
        mk(52, 18, "b\u{0}x"),
        mk(53, 18, "b"),
        mk(54, 20, "a"),
    ])
    .unwrap();
    let keys = |after: Option<&str>, limit: usize| {
        let (page, more) = s
            .library_of_type(18, after.map(|a| a.as_bytes().to_vec()), limit)
            .unwrap();
        let keys: Vec<String> = page
            .into_iter()
            .map(|(k, _)| String::from_utf8(k).unwrap())
            .collect();
        (keys, more)
    };
    assert_eq!(
        keys(None, 10),
        (
            vec!["a".into(), "b".into(), "b\u{0}x".into(), "c".into()],
            false
        )
    );
    assert_eq!(keys(None, 2), (vec!["a".into(), "b".into()], true));
    assert_eq!(
        keys(Some("b"), 10),
        (vec!["b\u{0}x".into(), "c".into()], false)
    );
    assert_eq!(keys(Some("c"), 10), (vec![], false));
    let (places, _) = s.library_of_type(PLACE, None, 10).unwrap();
    assert_eq!(places.len(), 2);
    s.commit_wait_current(vec![take_out(104)]).unwrap();
    let (places, _) = s.library_of_type(PLACE, None, 10).unwrap();
    assert_eq!(places.len(), 1);
    s.close();
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn settings_entity_restores_from_history() {
    let dir = temp_dir("settings-delete");
    let s = open_with(&dir, pool());
    const PROXY: u64 = 60;
    let url = FieldRef::Key(b"url".to_vec());
    let set_url = |c: u64, v: &str| {
        let mut vals = vec![
            Value::Id(PROXY),
            Value::Field(url.clone()),
            text(v),
            Value::Bit(false),
        ];
        vals.extend(meta(c, NOBODY));
        rec("histSet", vals)
    };
    s.commit_wait_current(vec![
        rec(
            "entityCreate",
            vec![Value::Id(PROXY), Value::UInt(20), text("Mine"), Value::F64(0.0)],
        ),
        set_url(300, "http://a"),
    ])
    .unwrap();
    s.commit_wait_current(vec![set_url(301, "http://b")]).unwrap();
    let mut delete_fields = vec![Value::Id(PROXY)];
    delete_fields.extend(meta(302, NOBODY).into_iter().take(4));
    s.commit_wait_current(vec![rec("histEntityDelete", delete_fields)]).unwrap();
    assert!(s.library_entities(&[PROXY]).unwrap()[0].is_none());
    assert_eq!(s.library_ids(&[(20, b"Mine".to_vec())]).unwrap(), vec![None]);
    assert!(s.library_of_type(20, None, 10).unwrap().0.is_empty());
    let mut back = vec![
        Value::Id(PROXY),
        Value::UInt(20),
        text("Mine"),
        Value::F64(0.0),
    ];
    back.extend(meta(303, NOBODY).into_iter().take(4));
    s.commit_wait_current(vec![rec("histRestore", back)]).unwrap();
    assert_eq!(s.library_ids(&[(20, b"Mine".to_vec())]).unwrap(), vec![Some(PROXY)]);
    let e = s.library_entities(&[PROXY]).unwrap().pop().unwrap().unwrap();
    let value = e.values.into_iter().find(|(f, _)| *f == url).map(|(_, v)| v);
    assert!(matches!(value, Some(Stored::Text(t)) if t == b"http://b"));
    s.commit_wait_current(vec![rec(
        "entityCreate",
        vec![Value::Id(61), Value::UInt(0), text("c.png"), Value::F64(0.0)],
    )])
    .unwrap();
    let mut no = vec![Value::Id(61)];
    no.extend(meta(304, NOBODY).into_iter().take(4));
    assert!(s.commit_wait_current(vec![rec("histEntityDelete", no)]).is_err());
    s.close();
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

fn erase() -> Record {
    rec("entityDelete", vec![Value::Id(ENTRY_ID)])
}

fn deleted_ids(s: &Store) -> Vec<u64> {
    let page = s
        .chat_query(|v| history::deleted_page(v, BOOK_ID, None, 100))
        .unwrap();
    let Js::Arr(rows) = get(&page, "entries") else {
        panic!()
    };
    rows.iter()
        .map(|r| match get(r, "id") {
            Js::Big(id) => *id,
            other => panic!("{other:?}"),
        })
        .collect()
}

fn nothing_of_the_entry_left(s: &Store) {
    s.derived(|v| {
        for space in [history::HIST, history::DELETION, history::PURGE, history::KEEP, key::HEAD] {
            let p = key::id(space, ENTRY_ID);
            assert!(v.scan(&p, &key::prefix_end(&p), 1)?.is_empty(), "{space}");
        }
        assert_eq!(library::entity_info(v, ENTRY_ID)?, None);
        Ok(())
    })
    .unwrap();
    assert_eq!(deleted_ids(s), Vec::<u64>::new());
    assert_eq!(changes(s, Some(&content())), Vec::new());
    assert_eq!(changes(s, None), Vec::new());
    let kinds = live_kinds(s);
    for kind in ["histSet", "histEdit", "histEntityDelete", "histRestore", "entityDelete", "histPurge"] {
        assert_eq!(count(&kinds, kind), 0, "{kind} in {kinds:?}");
    }
    assert_eq!(count(&kinds, "entityCreate"), 2, "only the books': {kinds:?}");
    assert_eq!(count(&kinds, "jsonValue"), 1, "only the book's: {kinds:?}");
}

fn whole() -> Record {
    rec(
        "jsonValue",
        vec![
            Value::Sel(0, ENTRY_ID),
            Value::Field(FieldRef::Key(b"whole".to_vec())),
            text("{}"),
            Value::Absent,
            Value::Absent,
        ],
    )
}

#[test]
fn erasing_deleted_entry_removes_history() {
    let dir = temp_dir("erase-gone");
    let s = open(&dir);
    let f = content();
    s.commit_wait_current(vec![
        set(100, &f, "dragon", false, NOBODY),
        edit(101, &f, 6, 0, "s", NOBODY),
        whole(),
    ])
    .unwrap();
    s.commit_wait_current(vec![take_out(102)]).unwrap();
    s.commit_wait_current(vec![restore(103, "1:0")]).unwrap();
    s.commit_wait_current(vec![set(104, &f, "wyrm", false, NOBODY)]).unwrap();
    s.commit_wait_current(vec![take_out(105)]).unwrap();
    assert_eq!(deleted_ids(&s), vec![PLACE_ID]);
    s.commit_wait_current(vec![erase()]).unwrap();
    assert_eq!(deleted_ids(&s), Vec::<u64>::new());
    assert_eq!(changes(&s, Some(&f)), Vec::new());
    assert!(rejected(&s, vec![restore(106, "1:0")]), "nothing is left to restore");
    assert!(rejected(&s, vec![erase()]), "nothing is left to erase");
    s.abandon();
    std::mem::forget(s);
    let s = open(&dir);
    wait_forgotten(&s);
    nothing_of_the_entry_left(&s);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn live_entry_erases_in_one_record() {
    let dir = temp_dir("erase-live");
    let s = open(&dir);
    let f = content();
    s.commit_wait_current(vec![set(100, &f, "dragon", false, NOBODY), whole()])
        .unwrap();
    s.commit_wait_current(vec![purge(Some(&f), Some(100), Some(101))])
        .unwrap_err();
    s.commit_wait_current(vec![set(102, &f, "wyrm", false, NOBODY)]).unwrap();
    s.commit_wait_current(vec![purge(Some(&f), Some(100), Some(103))])
        .unwrap();
    s.commit_wait_current(vec![purge(None, None, None)]).unwrap();
    s.commit_wait_current(vec![erase()]).unwrap();
    assert_eq!(found(&s, "wyrm"), Vec::<u64>::new());
    assert_eq!(deleted_ids(&s), Vec::<u64>::new());
    wait_forgotten(&s);
    nothing_of_the_entry_left(&s);
    let p = key::of(history::MARKS);
    assert!(
        s.derived(|v| v.scan(&p, &key::prefix_end(&p), 1)).unwrap().is_empty(),
        "no marker is left"
    );
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

fn since(s: &Store, c: u64, session: Option<u64>) -> Vec<Js> {
    let Js::Arr(rows) = s
        .chat_query(|v| history::changes_since(v, ENTRY_ID, c, session))
        .unwrap()
    else {
        panic!()
    };
    rows
}

fn text_of(js: &Js) -> String {
    let Js::Text(t) = js else { panic!("{js:?}") };
    String::from_utf8(t.clone()).unwrap()
}

#[test]
fn version_is_newest_change() {
    let dir = temp_dir("since");
    let s = open(&dir);
    let f = content();
    let title = FieldRef::Code(UID);
    let key = super::library::item_field(KEYS, 1);
    assert_eq!(s.chat_query(|v| history::last_change(v, ENTRY_ID)).unwrap(), 0);
    s.commit_wait_current(vec![set(100, &f, "the old text", false, by(TAB))])
        .unwrap();
    s.commit_wait_current(vec![set(101, &title, "1", true, by(TAB))])
        .unwrap();
    assert_eq!(s.chat_query(|v| history::last_change(v, ENTRY_ID)).unwrap(), 101);
    assert!(since(&s, 101, None).is_empty(), "nothing changed since the newest");

    s.commit_wait_current(vec![edit(102, &f, 4, 3, "new", by(OTHER_TAB))])
        .unwrap();
    s.commit_wait_current(vec![
        place(103, KEYS, 1, Some(5), by(OTHER_TAB)),
        set(104, &key, "dragon", false, by(OTHER_TAB)),
    ])
    .unwrap();
    assert_eq!(s.chat_query(|v| history::last_change(v, ENTRY_ID)).unwrap(), 104);

    let rows = since(&s, 101, Some(TAB));
    assert_eq!(rows.len(), 2, "{rows:?}");
    let text = rows.iter().find(|r| matches!(get(r, "field"), Js::Num(n) if *n == CONTENT as f64)).unwrap();
    assert_eq!(text_of(get(get(text, "value"), "value")), "the old text");
    assert_eq!(get(text, "unknown"), &Js::Bool(false));
    let item = rows.iter().find(|r| get(r, "field") != get(text, "field")).unwrap();
    assert_eq!(get(item, "value"), &Js::Null, "the key's text came after");
    assert_eq!(get(item, "position"), &Js::Null, "the key wasn't in the list");

    assert!(
        since(&s, 101, Some(OTHER_TAB)).is_empty(),
        "a session's own changes since aren't what its edit missed"
    );
    s.commit_wait_current(vec![edit(105, &f, 0, 3, "an", by(TAB))])
        .unwrap();
    let mixed = since(&s, 101, Some(TAB));
    assert_eq!(mixed.len(), 2, "a slot others changed counts whoever changed it after");
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn value_before_history_is_unknown() {
    let dir = temp_dir("since-unknown");
    let s = open(&dir);
    let f = content();
    s.commit_wait_current(vec![set(100, &f, "one", false, NOBODY)])
        .unwrap();
    s.commit_wait_current(vec![set(101, &f, "two", false, NOBODY)])
        .unwrap();
    s.commit_wait_current(vec![set(102, &f, "three", false, NOBODY)])
        .unwrap();
    s.commit_wait_current(vec![purge(Some(&f), Some(101), Some(200))])
        .unwrap();
    let rows = since(&s, 101, Some(TAB));
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!(get(&rows[0], "unknown"), &Js::Bool(true));
    let rows = since(&s, 100, Some(TAB));
    assert_eq!(text_of(get(get(&rows[0], "value"), "value")), "one");
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn kept_version_matches_random_changes() {
    for seed in 1..=3u64 {
        let mut rng = Rng(seed);
        let dir = temp_dir(&format!("kept-version-{seed}"));
        let mut s = open(&dir);
        let fields = [content(), FieldRef::Key(b"note".to_vec()), FieldRef::Code(UID)];
        let mut newest = 0u64;
        let first_place_change = s.chat_query(|v| history::last_change(v, PLACE_ID)).unwrap();
        let mut has = [false; 3];
        let mut placed = false;
        let mut deleted = false;
        let mut next = 1000u64;
        for step in 0..200 {
            let c = next;
            let last = |s: &Store, e: u64| s.chat_query(|v| history::last_change(v, e)).unwrap();
            let what = rng.below(10);
            if deleted || what == 7 {
                deleted = !deleted;
                let rec = if deleted { take_out(c) } else { restore(c, "1:0") };
                s.commit_wait_current(vec![rec]).unwrap();
                next += 1;
                assert_eq!((last(&s, ENTRY_ID), last(&s, PLACE_ID)), (newest, first_place_change.max(c)));
                continue;
            }
            let rec = match what {
                0..=4 => {
                    let fi = rng.below(3) as usize;
                    has[fi] = true;
                    set(c, &fields[fi], &format!("v{c}"), fi == 2, NOBODY)
                }
                5 if has.iter().any(|h| *h) => {
                    let fi = has.iter().position(|h| *h).unwrap();
                    has[fi] = false;
                    del(c, &fields[fi], NOBODY)
                }
                6 => {
                    placed = !placed;
                    place(c, KEYS, 1, placed.then_some(10 + c), NOBODY)
                }
                8 => {
                    s.inner.ks.freeze_at(s.durable_end());
                    s.inner.ks.wait_flushed().unwrap();
                    continue;
                }
                _ => {
                    drop(s);
                    s = open(&dir);
                    continue;
                }
            };
            s.commit_wait_current(vec![rec])
                .unwrap_or_else(|e| panic!("seed {seed} step {step}: {e:?}"));
            next += 1;
            newest = c;
            assert_eq!(last(&s, ENTRY_ID), newest, "seed {seed} step {step}");
        }
        drop(s);
        let s = open(&dir);
        assert_eq!(s.chat_query(|v| history::last_change(v, ENTRY_ID)).unwrap(), newest);
        drop(s);
        fs::remove_dir_all(&dir).unwrap();
    }
}

fn deleted_in(e: u64, set: u64) -> Record {
    rec(
        "deletedIn",
        vec![Value::Id(e), Value::Id(BOOK_ID), Value::UInt(set), Value::Absent],
    )
}

fn listed(s: &Store, set: u64) -> Vec<u64> {
    let Js::Arr(rows) = s
        .chat_query(|v| history::deleted_in(v, BOOK_ID, set, 10))
        .unwrap()
    else {
        panic!()
    };
    rows.iter()
        .map(|r| match r {
            Js::Obj(row) => match row[0] {
                ("place", Js::Big(e)) => e,
                _ => panic!("{r:?}"),
            },
            _ => panic!("{r:?}"),
        })
        .collect()
}

#[test]
fn deletes_set_tracks_restores() {
    let dir = temp_dir("deleted-in");
    let s = open(&dir);
    s.commit_wait_current(vec![set(100, &content(), "x", false, NOBODY)])
        .unwrap();
    assert!(rejected(&s, vec![deleted_in(PLACE_ID, 7)]), "a live entry");
    s.commit_wait_current(vec![take_out(101), deleted_in(PLACE_ID, 7)])
        .unwrap();
    assert_eq!(listed(&s, 7), vec![PLACE_ID]);
    assert_eq!(listed(&s, 8), Vec::<u64>::new(), "another delete's set");
    s.commit_wait_current(vec![restore(102, "1:0")]).unwrap();
    assert_eq!(listed(&s, 7), Vec::<u64>::new(), "restored");
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}
