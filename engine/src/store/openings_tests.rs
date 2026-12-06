use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex};

use super::derive::{APPLIED, READS};
use super::kinds::{Owner, key};
use super::openings::{self, Opening, Openings, group_of};
use super::order::{self, List};
use super::*;
use crate::log::format::{FieldRef, Value, kind_by_name};

fn temp_dir(name: &str) -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    let dir = st_test_run_root::run_root().join(format!(
        "st-engine-openings-{}-{name}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&dir);
    dir
}

fn open(name: &str) -> (Store, PathBuf) {
    let dir = temp_dir(name);
    (Store::open(&dir, StoreConfig::default()).unwrap(), dir)
}

fn rec(kind: &str, values: Vec<Value>) -> Record {
    Record::new(kind_by_name(kind).unwrap(), values).unwrap()
}

fn text(t: &str) -> Value {
    Value::Text(t.as_bytes().to_vec())
}

fn entity(e: u64, kind: u64, name: &str) -> Record {
    rec("entityCreate", vec![Value::Id(e), Value::UInt(kind), text(name), Value::F64(0.0)])
}

fn text_value(e: u64, f: FieldRef, t: &str) -> Record {
    rec("textValue", vec![Value::Sel(0, e), Value::Field(f), text(t), Value::Absent, Value::Absent])
}

fn json_value(owner: (u8, u64), f: FieldRef, json: &str) -> Record {
    rec("jsonValue", vec![Value::Sel(owner.0, owner.1), Value::Field(f), text(json), Value::Absent, Value::Absent])
}

fn value_delete(owner: (u8, u64), f: FieldRef) -> Record {
    rec("valueDelete", vec![Value::Sel(owner.0, owner.1), Value::Field(f), Value::Absent, Value::Absent])
}

fn item_place(e: u64, item: u64, position: u64) -> Record {
    rec("itemPlace", vec![Value::Id(e), Value::UInt(0), Value::UInt(item), Value::UInt(position)])
}

fn item_delete(e: u64, item: u64) -> Record {
    rec("itemDelete", vec![Value::Id(e), Value::UInt(0), Value::UInt(item)])
}

fn item_text(e: u64, item: u64, t: &str) -> Record {
    text_value(e, library::item_field(0, item), t)
}

fn user() -> Record {
    rec("keyMap", vec![Value::Sel(chat::KEYED_USER, 1), Value::Bytes(b"u".to_vec())])
}

fn append(m: u64, tree: u64, t: &str) -> Record {
    rec(
        "messageAppend",
        vec![
            Value::Id(m),
            Value::Absent,
            Value::Id(tree),
            Value::Absent,
            Value::Absent,
            Value::Time(0),
            text(t),
            Value::UInt(0),
            Value::Absent,
            Value::Id(1),
            Value::Absent,
        ],
    )
}

fn reply(m: u64, parent: u64, tree: u64, t: &str) -> Record {
    let mut r = append(m, tree, t);
    r.values[1] = Value::Id(parent);
    r
}

fn place(m: u64, after: Option<u64>, group: Option<u64>) -> Record {
    rec(
        "messagePlace",
        vec![
            Value::Id(m),
            after.map_or(Value::Absent, Value::Id),
            Value::Bit(after.is_none()),
            group.map_or(Value::Absent, Value::UInt),
            Value::Absent,
            Value::Absent,
            Value::Absent,
        ],
    )
}

fn link(m: u64, greeting: Option<u64>) -> Record {
    let f = FieldRef::Key(b"greeting_id".to_vec());
    match greeting {
        Some(g) => json_value((1, m), f, &g.to_string()),
        None => value_delete((1, m), f),
    }
}

fn message_text(m: u64, t: &str) -> Record {
    rec("textValue", vec![Value::Sel(1, m), Value::Field(FieldRef::Code(chat::MES)), text(t), Value::Absent, Value::Absent])
}

fn query<T: Send + 'static>(s: &Store, f: impl FnOnce(&View) -> StoreResult<T> + Send + 'static) -> T {
    s.derived(f).unwrap()
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
}

// The openings against today's rule, read from what is stored: each card's greetings with text (the default after
// `ext:greeting_default_position` of all items), each after its group's openings, the group's last standing in when it
// is linked to the greeting with exactly its text; then group 0; then the other groups by number.

#[derive(Debug, Clone, PartialEq, Eq)]
enum Naive {
    Greeting(u64, u64),
    Stored(u64, Option<(u64, u64)>),
}

fn naive_greetings(v: &View, c: u64) -> StoreResult<Vec<(u64, Vec<u8>)>> {
    if !matches!(library::entity_info(v, c)?, Some((library::CHARACTER, _, _))) {
        return Ok(Vec::new());
    }
    let prefix = key::ids(key::ITEM, c, 0);
    let mut others = Vec::new();
    for (_, b) in v.scan(&prefix, &key::prefix_end(&prefix), usize::MAX)? {
        let item = crate::log::format::get_uvarint(&b, &mut 0).unwrap();
        let t = kinds::text_value(v, c, &library::item_field(0, item))?.unwrap_or_default();
        others.push((item, t));
    }
    let first = kinds::text_value(v, c, &FieldRef::Code(13))?.unwrap_or_default();
    let number = |f: FieldRef| -> StoreResult<Option<u64>> {
        Ok(history::json_value(v, c, &f)?.and_then(|j| std::str::from_utf8(&j).ok()?.parse().ok()))
    };
    let mut all = others.clone();
    if !first.is_empty() {
        let id = number(FieldRef::Code(21))?.unwrap_or(0);
        let at = match number(FieldRef::Key(b"ext:greeting_default_position".to_vec()))? {
            Some(at) if at as usize <= others.len() => at as usize,
            _ => 0,
        };
        all.insert(at, (id, first));
    }
    Ok(all.into_iter().filter(|(_, t)| !t.is_empty()).collect())
}

fn naive_link(v: &View, m: u64) -> StoreResult<Option<u64>> {
    let Some(b) = v.get(&Owner::Message(m).value_key(&FieldRef::Key(b"greeting_id".to_vec())))? else {
        return Ok(None);
    };
    let (r, _) = v.record(kinds::parse_loc(&b)?.pos)?;
    Ok(std::str::from_utf8(kinds::bytes(&r, 2)).ok().and_then(|s| s.parse().ok()))
}

fn naive(v: &View, t: u64, cards: &[u64]) -> StoreResult<Vec<Naive>> {
    let mut groups: BTreeMap<u64, Vec<u64>> = BTreeMap::new();
    for g in order::root_groups(v, t)? {
        groups.insert(g, order::all(v, List::roots(t, g))?);
    }
    let mut out = Vec::new();
    for &c in cards {
        for (i, greeting) in naive_greetings(v, c)? {
            let openings = group_of(t, c, i).and_then(|g| groups.remove(&g)).unwrap_or_default();
            let held = match openings.last() {
                Some(&last) => {
                    naive_link(v, last)? == Some(i)
                        && kinds::text_value_of(v, Owner::Message(last), &FieldRef::Code(chat::MES))?.as_deref()
                            == Some(&greeting[..])
                }
                None => false,
            };
            let n = openings.len();
            for (q, m) in openings.into_iter().enumerate() {
                out.push(Naive::Stored(m, (held && q + 1 == n).then_some((c, i))));
            }
            if !held {
                out.push(Naive::Greeting(c, i));
            }
        }
    }
    for (_, openings) in groups {
        out.extend(openings.into_iter().map(|m| Naive::Stored(m, None)));
    }
    Ok(out)
}

fn as_naive(o: Opening) -> Naive {
    match o {
        Opening::Greeting { card, id } => Naive::Greeting(card, id),
        Opening::Stored { id, holds } => Naive::Stored(id, holds),
    }
}

fn check(s: &Store, t: u64, cards: Vec<u64>) -> (usize, usize) {
    query(s, move |v| openings::with_built(v, t, &cards.clone(), |v| {
        let expected = naive(v, t, &cards)?;
        let held = expected.iter().filter(|n| matches!(n, Naive::Stored(_, Some(_)))).count();
        let slots = expected.iter().filter(|n| matches!(n, Naive::Greeting(..))).count();
        let all = Openings::of(v, t, &cards)?;
        assert_eq!(all.total(), expected.len() as u64, "the count, {expected:?}");
        let got: Vec<Naive> = (0..all.total()).map(|i| all.at(v, i).map(|o| as_naive(o.unwrap()))).collect::<StoreResult<_>>()?;
        assert_eq!(got, expected);
        assert_eq!(all.at(v, all.total())?, None);
        let mut starts: HashMap<(u64, u64), u64> = HashMap::new();
        for (index, n) in expected.iter().enumerate() {
            match n {
                Naive::Stored(m, holds) => {
                    assert_eq!(all.place_of(v, *m)?, Some(index as u64), "the place of {m}");
                    if let Some(g) = holds {
                        starts.entry(*g).or_insert(index as u64);
                    }
                }
                Naive::Greeting(c, i) => {
                    starts.entry((*c, *i)).or_insert(index as u64);
                }
            }
        }
        for (&(c, i), &index) in &starts {
            assert_eq!(all.greeting_start(v, c, i)?.map(|(at, _)| at), Some(index), "where greeting {i} of {c} begins");
        }
        Ok((held, slots))
    }))
}

fn kept_keys(s: &Store) -> Vec<Vec<u8>> {
    query(s, |v| {
        let mut keys = Vec::new();
        for structure in [426u64, 427] {
            let p = key::of(structure);
            keys.extend(v.scan(&p, &key::prefix_end(&p), usize::MAX)?.into_iter().map(|(k, _)| k));
        }
        Ok(keys)
    })
}

const TEXTS: [&str; 4] = ["a", "b", "c", ""];

struct World {
    rng: Rng,
    next_message: u64,
    trees: Vec<(u64, Vec<u64>)>,
    messages: Vec<(u64, u64)>,
    positions: u64,
    defaults: [u64; 3],
    items: [std::collections::BTreeSet<u64>; 3],
}

impl World {
    fn text(&mut self) -> &'static str {
        TEXTS[self.rng.below(TEXTS.len() as u64) as usize]
    }

    fn position(&mut self) -> u64 {
        self.positions += 1 + self.rng.below(3);
        if self.rng.below(2) == 0 { self.positions << 20 } else { self.rng.below(1 << 30) }
    }

    /// A default greeting id no item of the card has: a card never has two greetings of one id.
    fn free_default(&mut self, card: usize) -> Option<u64> {
        let free: Vec<u64> = [0, 7, 8].into_iter().filter(|i| !self.items[card].contains(i) && *i != self.defaults[card]).collect();
        (!free.is_empty()).then(|| free[self.rng.below(free.len() as u64) as usize])
    }

    fn step_stored(&mut self, s: &Store, card: u64) {
        let greetings = query(s, move |v| naive_greetings(v, card));
        if greetings.is_empty() {
            return;
        }
        let (tree, _) = self.trees[self.rng.below(self.trees.len() as u64) as usize].clone();
        let (id, t) = greetings[self.rng.below(greetings.len() as u64) as usize].clone();
        let m = self.next_message;
        self.next_message += 1;
        self.messages.push((m, tree));
        let t = String::from_utf8(t).unwrap();
        let _ = s.commit_wait(vec![append(m, tree, &t), link(m, Some(id)), place(m, None, group_of(tree, card, id))]);
    }

    fn default_record(c: u64, id: u64) -> Record {
        if id == 0 {
            value_delete((0, c), FieldRef::Code(21))
        } else {
            json_value((0, c), FieldRef::Code(21), &id.to_string())
        }
    }

    fn step(&mut self, s: &Store) {
        let card = 1 + self.rng.below(2);
        let k = card as usize;
        let item = 1 + self.rng.below(6);
        let greeting = self.rng.below(9);
        let r = match self.rng.below(20) {
            18 | 19 => return self.step_stored(s, card),
            0 | 1 if item != self.defaults[k] => {
                self.items[k].insert(item);
                vec![item_place(card, item, self.position())]
            }
            2 => {
                self.items[k].remove(&item);
                vec![item_delete(card, item)]
            }
            3 => vec![item_text(card, item, self.text())],
            4 => vec![text_value(card, FieldRef::Code(13), self.text())],
            5 => match self.free_default(k) {
                Some(id) => {
                    self.defaults[k] = id;
                    vec![Self::default_record(card, id)]
                }
                None => Vec::new(),
            },
            6 => vec![json_value((0, card), FieldRef::Key(b"ext:greeting_default_position".to_vec()), &self.rng.below(5).to_string())],
            7 | 8 => {
                let (tree, _) = self.trees[self.rng.below(self.trees.len() as u64) as usize].clone();
                let m = self.next_message;
                self.next_message += 1;
                self.messages.push((m, tree));
                let mut records = vec![append(m, tree, self.text())];
                if self.rng.below(3) != 0 {
                    records.push(link(m, Some(greeting)));
                }
                records.push(place(m, None, group_of(tree, card, greeting)));
                records
            }
            9 | 10 if !self.messages.is_empty() => {
                let (m, tree) = self.messages[self.rng.below(self.messages.len() as u64) as usize];
                let others: Vec<u64> = self.messages.iter().filter(|(o, t)| *t == tree && *o != m).map(|(o, _)| *o).collect();
                if !others.is_empty() && self.rng.below(2) == 0 {
                    vec![place(m, Some(others[self.rng.below(others.len() as u64) as usize]), None)]
                } else {
                    vec![place(m, None, Some(group_of(tree, card, greeting).unwrap_or(0)))]
                }
            }
            11 if !self.messages.is_empty() => {
                let (m, _) = self.messages[self.rng.below(self.messages.len() as u64) as usize];
                vec![message_text(m, self.text())]
            }
            12 if !self.messages.is_empty() => {
                let (m, _) = self.messages[self.rng.below(self.messages.len() as u64) as usize];
                vec![link(m, (self.rng.below(3) != 0).then_some(greeting))]
            }
            13 if !self.messages.is_empty() => {
                let at = self.rng.below(self.messages.len() as u64) as usize;
                let (m, _) = self.messages.remove(at);
                vec![rec("messageDelete", vec![Value::Id(m), Value::Absent, Value::Absent, Value::Time(0)])]
            }
            14 if !self.messages.is_empty() => {
                let (m, tree) = self.messages[self.rng.below(self.messages.len() as u64) as usize];
                let r = self.next_message;
                self.next_message += 1;
                vec![
                    reply(r, m, tree, "r"),
                    rec("messageParent", vec![Value::Id(m), Value::Id(r), Value::Absent, Value::Absent]),
                    rec("messageParent", vec![Value::Id(m), Value::Absent, Value::Absent, Value::Absent]),
                    rec("messageDelete", vec![Value::Id(r), Value::Absent, Value::Absent, Value::Time(0)]),
                ]
            }
            15 if self.items[k].contains(&item) => {
                self.items[k].remove(&item);
                self.defaults[k] = item;
                vec![item_delete(card, item), Self::default_record(card, item), text_value(card, FieldRef::Code(13), self.text())]
            }
            16 => match self.free_default(k) {
                Some(id) => {
                    let was = self.defaults[k];
                    self.defaults[k] = id;
                    self.items[k].insert(was);
                    let t = self.text();
                    vec![Self::default_record(card, id), item_place(card, was, self.position()), item_text(card, was, t)]
                }
                None => Vec::new(),
            },
            _ => vec![item_text(card, item, "a")],
        };
        if !r.is_empty() {
            let _ = s.commit_wait(r);
        }
    }
}

fn world(s: &Store, seed: u64) -> World {
    s.commit_wait(vec![user(), entity(1, 0, "one.png"), entity(2, 0, "two.png"), entity(3, 1, "band"), entity(4, 1, "other")])
        .unwrap();
    World {
        rng: Rng(seed),
        next_message: 100,
        trees: vec![(1, vec![1]), (2, vec![2]), (3, vec![1, 2]), (4, vec![2, 1, 2])],
        messages: Vec::new(),
        positions: 0,
        defaults: [0; 3],
        items: Default::default(),
    }
}

#[test]
fn the_openings_are_todays_order_through_every_change() {
    for seed in [0x1234_5678_9abc_def1, 0x0fed_cba9_8765_4321, 7] {
        let (s, dir) = open("random");
        let mut w = world(&s, seed);
        let (mut held, mut slots) = (0, 0);
        for step in 0..1200 {
            w.step(&s);
            if step % 40 == 39 {
                for (t, cards) in w.trees.clone() {
                    let (h, g) = check(&s, t, cards);
                    held += h;
                    slots += g;
                }
                check(&s, 3, vec![2]);
                check(&s, 1, vec![]);
            }
        }
        assert!(held > 50 && slots > 50, "the runs meet openings that stand in ({held}) and greetings that show ({slots})");
        let kept = kept_keys(&s);
        wipe(&s);
        build(&s, 5);
        assert_eq!(kept_keys(&s), kept, "the writes keep what a build makes");
        drop(s);
        fs::remove_dir_all(dir).unwrap();
    }
}

#[test]
fn a_card_deleted_leaves_its_openings_to_no_greeting() {
    let (s, dir) = open("card-gone");
    let mut w = world(&s, 99);
    for _ in 0..400 {
        w.step(&s);
    }
    s.commit_wait(vec![rec("entityDelete", vec![Value::Id(2)])]).unwrap();
    for (t, cards) in w.trees.clone() {
        check(&s, t, cards);
    }
    drop(s);
    fs::remove_dir_all(dir).unwrap();
}

fn wipe(s: &Store) {
    s.derive_now(|v, out| {
        for structure in [410u64, 411, 412, 413, 414, 420, 421, 422, 423, 424, 425, 426, 427, 428] {
            let p = key::of(structure);
            for (k, _) in v.scan(&p, &key::prefix_end(&p), usize::MAX)? {
                out.del(k);
            }
        }
        Ok(())
    })
    .unwrap();
}

fn build(s: &Store, batch: usize) -> u64 {
    let mut steps = 0;
    loop {
        steps += 1;
        let more = Arc::new(Mutex::new(false));
        let found = more.clone();
        s.derive_now(move |v, out| {
            *found.lock().unwrap() = openings::build_step(v, out, batch)?;
            Ok(())
        })
        .unwrap();
        if !*more.lock().unwrap() {
            return steps;
        }
    }
}

#[test]
fn a_store_from_before_the_index_fills_it_resumably() {
    let (s, dir) = open("build");
    let mut w = world(&s, 4242);
    for _ in 0..800 {
        w.step(&s);
    }
    wipe(&s);
    assert!(build(&s, 1) > 4, "the build stops and resumes, a card or a tree at a time");
    for (t, cards) in w.trees.clone() {
        check(&s, t, cards);
    }
    for _ in 0..200 {
        w.step(&s);
    }
    for (t, cards) in w.trees.clone() {
        check(&s, t, cards);
    }
    drop(s);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_store_partly_written_before_its_build_still_comes_out_right() {
    let (s, dir) = open("build-late");
    let mut w = world(&s, 31337);
    for _ in 0..500 {
        w.step(&s);
    }
    wipe(&s);
    for _ in 0..200 {
        w.step(&s);
    }
    build(&s, 7);
    for (t, cards) in w.trees.clone() {
        check(&s, t, cards);
    }
    drop(s);
    fs::remove_dir_all(dir).unwrap();
}

const N: u64 = 3000;

fn big_card(s: &Store) {
    let mut records = vec![user(), entity(1, 0, "big.png"), text_value(1, FieldRef::Code(13), "greeting default")];
    records.push(json_value((0, 1), FieldRef::Code(21), &N.to_string()));
    records.push(json_value((0, 1), FieldRef::Key(b"ext:greeting_default_position".to_vec()), &(N / 3).to_string()));
    for i in 0..N {
        records.push(item_place(1, i, (i + 1) << 20));
        records.push(item_text(1, i, &format!("greeting {i}")));
    }
    s.commit_wait(records).unwrap();
}

#[test]
fn a_card_of_3000_greetings_answers_in_few_reads() {
    let (s, dir) = open("big-card");
    big_card(&s);
    let mut records = Vec::new();
    for (m, i) in [(10u64, 7u64), (11, 1500), (12, N)] {
        let t = if i == N { "greeting default".to_string() } else { format!("greeting {i}") };
        records.push(append(m, 1, &t));
        records.push(link(m, Some(i)));
        records.push(place(m, None, group_of(1, 1, i)));
    }
    records.push(append(13, 1, "an edit"));
    records.push(link(13, Some(1500)));
    records.push(place(13, None, group_of(1, 1, 1500)));
    s.commit_wait(records).unwrap();
    let reads = |f: Box<dyn FnOnce(&View) -> StoreResult<()> + Send>| -> u64 {
        query(&s, move |v| {
            let before = READS.with(|n| n.get());
            f(v)?;
            Ok(READS.with(|n| n.get()) - before)
        })
    };
    let limit = 400;
    let at_default = reads(Box::new(|v| {
        let all = Openings::of(v, 1, &[1])?;
        assert_eq!(all.greeting_start(v, 1, N)?, Some((N / 3, Some(12))));
        Ok(())
    }));
    assert!(at_default < limit, "the default's place read {at_default} times");
    println!("a card of {N} greetings: the default's place, {at_default} reads");
    let place = reads(Box::new(|v| {
        let all = Openings::of(v, 1, &[1])?;
        assert_eq!(all.place_of(v, 13)?, Some(1500 + 1));
        assert_eq!(all.at(v, 1500 + 1)?, Some(Opening::Stored { id: 13, holds: None }));
        assert_eq!(all.at(v, 2999)?, Some(Opening::Greeting { card: 1, id: 2997 }));
        Ok(())
    }));
    assert!(place < limit, "a place and two selects read {place} times");
    println!("a card of {N} greetings: a place and two selects, {place} reads");
    drop(s);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn an_imported_chat_with_a_stand_in_for_each_of_3000_greetings_answers_in_few_reads() {
    let (s, dir) = open("big-chat");
    big_card(&s);
    let mut records = Vec::new();
    for i in 0..N {
        let m = 10 + i;
        records.push(append(m, 1, &format!("greeting {i}")));
        records.push(link(m, Some(i)));
        records.push(place(m, None, group_of(1, 1, i)));
    }
    records.push(append(5, 1, "no greeting's"));
    s.commit_wait(records).unwrap();
    let total = query(&s, |v| Ok(Openings::of(v, 1, &[1])?.total()));
    assert_eq!(total, N + 1 + 1);
    let worst = query(&s, |v| {
        let mut worst = 0;
        for index in [0, 1, N / 3 - 1, N / 3, N / 3 + 1, N - 1, N, N + 1] {
            let before = READS.with(|n| n.get());
            let all = Openings::of(v, 1, &[1])?;
            let found = all.at(v, index)?.unwrap();
            if let Opening::Stored { id, .. } = found {
                assert_eq!(all.place_of(v, id)?, Some(index));
            }
            worst = worst.max(READS.with(|n| n.get()) - before);
        }
        Ok(worst)
    });
    assert!(worst < 400, "an opening's place and select read {worst} times");
    println!("{N} groups: an opening's select and place, at most {worst} reads");
    s.commit_wait(vec![item_text(1, 1234, "greeting 1234, edited")]).unwrap();
    check(&s, 1, vec![1]);
    drop(s);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_greeting_moved_or_edited_on_a_large_card_writes_little() {
    let (s, dir) = open("big-change");
    big_card(&s);
    let mut records = Vec::new();
    for i in 0..N {
        records.push(append(10 + i, 1, &format!("greeting {i}")));
        records.push(link(10 + i, Some(i)));
        records.push(place(10 + i, None, group_of(1, 1, i)));
    }
    s.commit_wait(records).unwrap();
    let writes = |r: Record| -> usize {
        let written = Arc::new(Mutex::new(0usize));
        let seen = written.clone();
        s.derive_now(move |v, _out| {
            let d = super::derive::deriver(r.kind);
            let at = super::derive::Loc { pos: 0, len: 0 };
            let mut o = Out::default();
            d.derive(&r, at, v, &mut o)?;
            *seen.lock().unwrap() = o.entries.len();
            Ok(())
        })
        .unwrap();
        let n = *written.lock().unwrap();
        n
    };
    let moved = writes(item_place(1, 5, (N + 10) << 20));
    assert!(moved < 200, "a move wrote {moved} entries");
    println!("{N} greetings with a stand-in each: a greeting moved, {moved} entries written");
    let edited = writes(item_text(1, 5, "greeting 5, edited"));
    assert!(edited < 200, "an edit of a greeting an opening stands in for wrote {edited} entries");
    let removed = writes(item_delete(1, 6));
    assert!(removed < 200, "a greeting removed wrote {removed} entries");
    println!("an edit of a greeting with a stand-in wrote {edited} entries; a greeting removed, {removed}");
    drop(s);
    fs::remove_dir_all(dir).unwrap();
}

/// `cards` characters of `greetings` greetings each, and each one's chat with an opening of every greeting, from card
/// `first` and message `first * 1000` on.
fn many(s: &Store, first: u64, cards: u64, greetings: u64) {
    let mut records = vec![user()];
    for c in first..first + cards {
        records.push(entity(c, 0, &format!("{c}.png")));
        records.push(text_value(c, FieldRef::Code(13), "the default"));
        for i in 1..=greetings {
            records.push(item_place(c, i, i << 20));
            records.push(item_text(c, i, &format!("greeting {i}")));
            let m = c * 1000 + i;
            records.push(append(m, c, &format!("greeting {i}")));
            records.push(link(m, Some(i)));
            records.push(place(m, None, group_of(c, c, i)));
        }
    }
    s.commit_wait(records).unwrap();
}

/// Fills the indexes a step at a time: how many steps, and the reads and layered entries the steps did.
fn fill(s: &Store, batch: usize) -> (u64, u64) {
    let (mut steps, mut work) = (0, 0);
    loop {
        steps += 1;
        let step = Arc::new(Mutex::new((false, 0)));
        let found = step.clone();
        s.derive_now(move |v, out| {
            let before = READS.with(|n| n.get()) + APPLIED.with(|n| n.get());
            let more = openings::build_step(v, out, batch)?;
            *found.lock().unwrap() = (more, READS.with(|n| n.get()) + APPLIED.with(|n| n.get()) - before);
            Ok(())
        })
        .unwrap();
        let (more, did) = *step.lock().unwrap();
        work += did;
        if !more {
            return (steps, work);
        }
    }
}

#[test]
fn a_fill_costs_the_same_for_each_card_and_chat_whatever_its_batch() {
    let work = |cards: u64, batch: usize| -> u64 {
        let (s, dir) = open("fill-work");
        many(&s, 10, cards, 20);
        wipe(&s);
        let (steps, work) = fill(&s, batch);
        assert!(steps > 2 || cards * 20 < batch as u64, "{steps} steps");
        for c in [10, 10 + cards / 2, 10 + cards - 1] {
            check(&s, c, vec![c]);
        }
        drop(s);
        fs::remove_dir_all(dir).unwrap();
        println!("{cards} cards and chats, batch {batch}: {work} reads and entries");
        work
    };
    let (small, large) = (work(40, 500), work(80, 500));
    assert!(large * 10 < small * 22, "twice the cards and chats cost {large} against {small}");
    let fine = work(80, 20);
    let whole = work(80, 100_000);
    assert!(whole * 10 < fine * 13 && fine * 10 < whole * 13, "one step cost {whole}, steps of 20 {fine}");
}

#[test]
fn a_write_and_a_read_go_through_between_the_fill_steps_and_both_come_out_right() {
    let (s, dir) = open("fill-interleaved");
    let cards = 30;
    many(&s, 10, cards, 8);
    wipe(&s);
    let events = Arc::new(Mutex::new(Vec::<&str>::new()));
    let mut next = 50_000;
    loop {
        let (tx, rx) = std::sync::mpsc::channel();
        let seen = events.clone();
        s.opening_index_step(10, Box::new(move |r| {
            seen.lock().unwrap().push(if *r.as_ref().unwrap() { "step, more to do" } else { "step, done" });
            let _ = tx.send(r);
        }));
        let card = 10 + (next % cards);
        let records = vec![append(next, card, "greeting 3"), link(next, Some(3)), place(next, None, group_of(card, card, 3))];
        s.commit_wait(records).unwrap();
        events.lock().unwrap().push("write");
        next += 1;
        check(&s, card, vec![card]);
        if !rx.recv().unwrap().unwrap() {
            break;
        }
    }
    let events = events.lock().unwrap().clone();
    let writes_before_done = events.iter().take_while(|e| **e != "step, done").filter(|e| **e == "write").count();
    assert!(writes_before_done > 3, "writes went through while the fill had more to do: {events:?}");
    for c in 10..10 + cards {
        check(&s, c, vec![c]);
    }
    let kept = index_entries(&s);
    wipe(&s);
    fill(&s, 7);
    assert_eq!(index_entries(&s), kept, "the writes during the fill keep what a fill makes");
    drop(s);
    fs::remove_dir_all(dir).unwrap();
}

/// Everything the indexes hold but the fill's cursors, with values.
fn index_entries(s: &Store) -> Vec<(Vec<u8>, Vec<u8>)> {
    query(s, |v| {
        let mut entries = Vec::new();
        for structure in [410u64, 411, 412, 413, 420, 421, 422, 423, 424, 425, 426, 427] {
            let p = key::of(structure);
            entries.extend(v.scan(&p, &key::prefix_end(&p), usize::MAX)?);
        }
        Ok(entries)
    })
}

/// Puts a fill's cursor where a fill that stopped after the `n`th key under `prefix` left it.
fn stopped_after(s: &Store, cursor: u64, prefix: Vec<u8>, n: usize) {
    s.derive_now(move |v, out| {
        let found = v.scan(&prefix, &key::prefix_end(&prefix), n)?;
        let mut at = found.last().unwrap().0.clone();
        at.push(0);
        out.put(key::of(cursor), at);
        Ok(())
    })
    .unwrap();
}

#[test]
fn a_fill_stopped_within_a_card_or_a_tree_redoes_it_whole() {
    let (s, dir) = open("fill-old-cursor");
    many(&s, 10, 6, 5);
    wipe(&s);
    fill(&s, 3);
    stopped_after(&s, 414, key::of(key::ITEM), 8);
    let mut groups = key::of(order::LIST_GROUPS);
    crate::keyspace::val::put_u64(&mut groups, order::ROOTS);
    stopped_after(&s, 428, groups, 3);
    s.commit_wait(vec![item_text(11, 2, "greeting 2, edited"), item_delete(11, 4)]).unwrap();
    s.commit_wait(vec![append(90_000, 10, "greeting 1"), link(90_000, Some(1)), place(90_000, None, group_of(10, 10, 1))])
        .unwrap();
    s.commit_wait(vec![rec("messageDelete", vec![Value::Id(10_002), Value::Absent, Value::Absent, Value::Time(0)])]).unwrap();
    for c in 10..16 {
        check(&s, c, vec![c]);
    }
    fill(&s, 3);
    for c in 10..16 {
        check(&s, c, vec![c]);
    }
    let kept = index_entries(&s);
    wipe(&s);
    fill(&s, 1000);
    assert_eq!(index_entries(&s), kept, "the fill redid the card and the tree it had stopped within");
    drop(s);
    fs::remove_dir_all(dir).unwrap();
}

fn made_from(m: u64, origin: u64) -> Record {
    rec(
        "messagePlace",
        vec![Value::Id(m), Value::Absent, Value::Bit(false), Value::Absent, Value::Absent, Value::Absent, Value::Id(origin)],
    )
}

fn last_in(m: u64, group: u64) -> Record {
    rec(
        "messagePlace",
        vec![Value::Id(m), Value::Absent, Value::Bit(false), Value::UInt(group), Value::Absent, Value::Absent, Value::Absent],
    )
}

fn made_at(m: u64, tree: u64, t: &str, time: i64) -> Record {
    let mut r = append(m, tree, t);
    r.values[5] = Value::Time(time);
    r
}

fn listed(s: &Store, list: List) -> Vec<u64> {
    query(s, move |v| order::all(v, list))
}

fn greeting_card(s: &Store) {
    s.commit_wait(vec![user(), entity(1, 0, "c.png"), text_value(1, FieldRef::Code(13), "hello")]).unwrap();
}

#[test]
fn versions_of_a_message_go_oldest_first_after_it_and_what_was_made_from_it() {
    let (s, dir) = open("versions");
    greeting_card(&s);
    s.commit_wait(vec![append(10, 1, "hello"), reply(20, 10, 1, "A"), reply(30, 10, 1, "B")]).unwrap();
    let swipes = List::children(10);
    for (m, origin, after) in [
        (21, 20, vec![20, 21, 30]),
        (22, 20, vec![20, 21, 22, 30]),
        (211, 21, vec![20, 21, 211, 22, 30]),
        (23, 20, vec![20, 21, 211, 22, 23, 30]),
        (221, 22, vec![20, 21, 211, 22, 221, 23, 30]),
    ] {
        s.commit_wait(vec![reply(m, 10, 1, &format!("version {m}")), made_from(m, origin)]).unwrap();
        assert_eq!(listed(&s, swipes), after, "{m}, made from {origin}");
    }
    s.commit_wait(vec![rec("messageDelete", vec![Value::Id(21), Value::Absent, Value::Absent, Value::Time(0)])]).unwrap();
    s.commit_wait(vec![reply(24, 10, 1, "version 24"), made_from(24, 20)]).unwrap();
    assert_eq!(listed(&s, swipes), vec![20, 211, 22, 221, 23, 24, 30], "a deleted version's versions are its origin's");
    assert!(s.commit_wait(vec![reply(25, 10, 1, "again"), made_from(25, 20), made_from(25, 22)]).is_err(), "a message is made once");
    assert!(s.commit_wait(vec![append(26, 1, "an opening"), made_from(26, 20)]).is_err(), "a version is an alternative of its origin");
    drop(s);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_greetings_versions_go_oldest_first_before_the_opening_that_holds_it() {
    let (s, dir) = open("greeting-versions");
    greeting_card(&s);
    let g = group_of(1, 1, 0).unwrap();
    let opening = |m: u64, t: &str| vec![append(m, 1, t), link(m, Some(0)), last_in(m, g)];
    let group = List::roots(1, g);
    s.commit_wait(opening(10, "edit 1")).unwrap();
    s.commit_wait(opening(11, "edit 2")).unwrap();
    assert_eq!(listed(&s, group), vec![10, 11]);
    check(&s, 1, vec![1]);
    s.commit_wait(opening(12, "hello")).unwrap();
    assert_eq!(listed(&s, group), vec![10, 11, 12], "the opening holding the greeting is last");
    for (m, after) in [(13, vec![10, 11, 13, 12]), (14, vec![10, 11, 13, 14, 12])] {
        s.commit_wait(opening(m, &format!("edit {m}"))).unwrap();
        assert_eq!(listed(&s, group), after, "each edit of the greeting goes directly before it");
        check(&s, 1, vec![1]);
    }
    s.commit_wait(vec![append(15, 1, "edit of the stand-in"), link(15, Some(0)), made_from(15, 12)]).unwrap();
    assert_eq!(listed(&s, group), vec![10, 11, 13, 14, 15, 12], "a version made from the one holding the greeting goes before it");
    s.commit_wait(vec![append(16, 1, "edit of edit 1"), link(16, Some(0)), made_from(16, 10)]).unwrap();
    assert_eq!(listed(&s, group), vec![10, 16, 11, 13, 14, 15, 12]);
    s.commit_wait(vec![place(11, Some(12), None)]).unwrap();
    assert_eq!(listed(&s, group), vec![10, 16, 13, 14, 15, 11, 12], "nothing goes after the current version");
    check(&s, 1, vec![1]);
    let shown = query(&s, |v| Ok(Openings::of(v, 1, &[1])?.at(v, 6)?));
    assert_eq!(shown, Some(Opening::Stored { id: 12, holds: Some((1, 0)) }));
    s.commit_wait(vec![text_value(1, FieldRef::Code(13), "hello, edited")]).unwrap();
    check(&s, 1, vec![1]);
    let shown = query(&s, |v| Ok(Openings::of(v, 1, &[1])?.at(v, 7)?));
    assert_eq!(shown, Some(Opening::Greeting { card: 1, id: 0 }), "the card's new text is the current version, after the old one");
    drop(s);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn greeting_groups_ordered_newest_first_are_converted_to_oldest_first_holder_last() {
    let (s, dir) = open("order-conversion");
    greeting_card(&s);
    let g = group_of(1, 1, 0).unwrap();
    let group = List::roots(1, g);
    let first_in = |m: u64| place(m, None, Some(g));
    s.commit_wait(vec![
        made_at(10, 1, "hello", 100),
        link(10, Some(0)),
        made_at(11, 1, "edit 1", 200),
        link(11, Some(0)),
        made_at(12, 1, "edit 2", 300),
        link(12, Some(0)),
        made_at(13, 1, "edit 3", 300),
        link(13, Some(0)),
        made_at(20, 1, "no greeting's", 50),
    ])
    .unwrap();
    s.commit_wait(vec![first_in(11), first_in(12), first_in(13), first_in(10)]).unwrap();
    s.commit_wait(vec![place(11, Some(13), None)]).unwrap();
    s.derive_now(move |_, out| {
        out.del(key::of(429));
        out.del(key::ids(426, 1, g));
        Ok(())
    })
    .unwrap();
    assert_eq!(listed(&s, group), vec![10, 13, 11, 12], "the old order: the holder first, then newest first");
    let more = Arc::new(Mutex::new(true));
    while *more.lock().unwrap() {
        let found = more.clone();
        s.derive_now(move |v, out| {
            *found.lock().unwrap() = openings::order_step(v, out, 1)?;
            Ok(())
        })
        .unwrap();
    }
    assert_eq!(listed(&s, group), vec![11, 12, 13, 10]);
    assert_eq!(listed(&s, List::roots(1, 0)), vec![20]);
    check(&s, 1, vec![1]);
    s.commit_wait(vec![made_at(14, 1, "edit 4", 400), link(14, Some(0)), last_in(14, g)]).unwrap();
    assert_eq!(listed(&s, group), vec![11, 12, 13, 14, 10]);
    drop(s);
    fs::remove_dir_all(dir).unwrap();
}
