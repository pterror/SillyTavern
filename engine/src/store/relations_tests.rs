use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use super::books::{BOOK, EntryKey, PLACE};
use super::chat_query::Js;
use super::place_records::{KEEPER, also_kept, entry_of, index, keeper, placed};
use super::order::{self, List, Where};
use super::relations::{
    self, DELETION_IN_PROGRESS, RETAINED_RELATIONS_BY_KIND, RETAINED_RELATIONS_BY_TARGET, KIND_MERGE_RECORDS_DUE,
    KINDS_BEING_MERGED, RELATIONS_OF_DELETED_ENTRIES_BY_KIND, RELATIONS_OF_ENTRY,
    RESTORE_IN_PROGRESS, TARGETS_IN_USE_BY_KIND,
};
use super::world_order_tree::{self as tree, ORDER_TREE_COUNT, ORDER_TREE_EDGE, ORDER_TREE_SLOT_COUNTS};
use super::*;
use crate::log::format::{FieldRef, Record, Value, kind_by_name};

fn temp_dir(name: &str) -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    let dir = st_test_run_root::run_root().join(format!(
        "st-engine-relations-{}-{name}-{}",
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

pub(super) fn rec(kind: &str, values: Vec<Value>) -> Record {
    Record::new(kind_by_name(kind).unwrap(), values).unwrap()
}

pub(super) fn text(text_literal: &str) -> Value {
    Value::Text(text_literal.as_bytes().to_vec())
}

pub(super) fn create(entity: u64, kind: u64, key: &str) -> Record {
    rec(
        "entityCreate",
        vec![
            Value::Id(entity),
            Value::UInt(kind),
            text(key),
            Value::F64(0.0),
        ],
    )
}

pub(super) fn set_json(entity: u64, field: FieldRef, json: &str) -> Record {
    rec(
        "jsonValue",
        vec![
            Value::Sel(0, entity),
            Value::Field(field),
            text(json),
            Value::Absent,
            Value::Absent,
        ],
    )
}

pub(super) fn set_text(entity: u64, field: FieldRef, text_literal: &str) -> Record {
    rec(
        "textValue",
        vec![
            Value::Sel(0, entity),
            Value::Field(field),
            text(text_literal),
            Value::Absent,
            Value::Absent,
        ],
    )
}

pub(super) fn drop_value(entity: u64, field: FieldRef) -> Record {
    rec(
        "valueDelete",
        vec![
            Value::Sel(0, entity),
            Value::Field(field),
            Value::Absent,
            Value::Absent,
        ],
    )
}

pub(super) const IN: u64 = 1;
pub(super) const OWES: u64 = 2;

pub(super) fn relation_place(source: u64, kind: u64, target: u64, to: Where) -> Record {
    let after = if let Where::After(after) = to { Value::Id(after) } else { Value::Absent };
    let values = vec![
        Value::Id(source),
        Value::UInt(kind),
        Value::Id(target),
        after,
        Value::Bit(to == Where::First),
        Value::Absent,
        Value::Absent,
    ];
    rec("relationPlace", values)
}

pub(super) fn json_of(rels: &[(u64, u64, bool)]) -> String {
    let items: Vec<String> = rels
        .iter()
        .map(|(kind, target, weak)| {
            let weak_suffix = if *weak { r#","weak":true"# } else { "" };
            format!(r#"{{"kind":{kind},"targetEntry":"{target}"{weak_suffix}}}"#)
        })
        .collect();
    format!("[{}]", items.join(","))
}

pub(super) fn strong(rels: &[(u64, u64)]) -> String {
    let with_strength: Vec<_> = rels
        .iter()
        .map(|(kind, target)| (*kind, *target, false))
        .collect();
    json_of(&with_strength)
}

pub(super) fn book(store: &Store, id: u64, key: &str) {
    if store.chat_query(|v| super::library::entity_info(v, KEEPER)).unwrap().is_none() {
        store.commit_wait(vec![keeper()]).unwrap();
    }
    store
        .commit_wait(vec![
            create(id, BOOK, key),
            set_json(id, FieldRef::Code(books::DEFINED), ""),
            set_text(id, relations::relation_kind_field(IN), "in"),
            set_text(id, relations::relation_kind_field(OWES), "owes"),
        ])
        .unwrap();
}

fn read<T>(store: &Store, field: impl FnOnce(&derive::View) -> StoreResult<T>) -> T {
    store.chat_query(field).unwrap()
}

const B: u64 = 1;

#[derive(Clone, Default)]
struct Ent {
    own_key: u64,
    index: Option<f64>,
    rels: Option<String>,
}

#[derive(Default)]
struct Model {
    entries: BTreeMap<u64, Ent>,
    /// The sources of the relations of a kind to a target.
    lists: BTreeMap<(u64, u64), Vec<u64>>,
}

impl Model {
    fn set(&self, entity: u64) -> relations::RelationSet {
        self.entries[&entity]
            .rels
            .as_deref()
            .map(|json| relations::parse_relations_field(json.as_bytes()))
            .unwrap_or_default()
    }

    fn top(&self, kind: Option<u64>) -> Vec<u64> {
        let mut ordered: Vec<(u64, u64)> = self
            .entries
            .iter()
            .filter(|(entity, _)| {
                kind.is_none_or(|kind| {
                    !relations::strong_kinds(&self.set(**entity)).contains(&kind)
                })
            })
            .map(|(entity, entry_state)| {
                (
                    relations::world_order_value(
                        entry_state.index,
                        &EntryKey::Int(entry_state.own_key),
                    ),
                    *entity,
                )
            })
            .collect();
        ordered.sort();
        ordered.into_iter().map(|(_, entity)| entity).collect()
    }

    fn check(&self, store: &Store) {
        let book_tree = relations::order_tree_space(B);
        for kind in [None, Some(IN), Some(OWES), Some(9)] {
            let want = self.top(kind);
            read(store, |view| {
                assert_eq!(
                    tree::top_level_count(view, &book_tree, kind)?,
                    want.len() as u64,
                    "{kind:?}"
                );
                let all: Vec<u64> =
                    tree::top_level_from_rank(view, &book_tree, kind, 0, usize::MAX)?
                        .iter()
                        .map(tree::entity_of_order_key)
                        .collect();
                assert_eq!(all, want, "{kind:?}");
                for skip in [1, 3, 7] {
                    let got: Vec<u64> = tree::top_level_from_rank(view, &book_tree, kind, skip, 3)?
                        .iter()
                        .map(tree::entity_of_order_key)
                        .collect();
                    let from = (skip as usize).min(want.len());
                    assert_eq!(
                        got,
                        want[from..(from + 3).min(want.len())],
                        "{kind:?} at {skip}"
                    );
                }
                for (step_number, entity) in want.iter().enumerate() {
                    let entry_state = relations::order_key_of(&places::counting(view, *entity)?);
                    assert_eq!(
                        tree::top_level_rank(view, &book_tree, &entry_state, kind)?,
                        step_number as u64,
                        "{kind:?} rank of {entity}"
                    );
                }
                Ok(())
            });
        }

        let lists: BTreeMap<(u64, u64), Vec<u64>> =
            self.lists.iter().filter(|(_, sources)| !sources.is_empty()).map(|(of, list)| (*of, list.clone())).collect();
        assert_eq!(relation_lists(store), lists);
        read(store, |view| {
            for entity in self.entries.keys() {
                assert_eq!(relations::relations_of_entry(view, *entity)?, self.set(*entity), "entry {entity}");
            }
            Ok(())
        });
    }

    /// Writes `rels` as the relations of `entity`: new ones go last in their lists.
    fn relate(&mut self, entity: u64, rels: Option<String>) {
        self.entries.get_mut(&entity).unwrap().rels = rels;
        let now = self.set(entity);
        for (of, list) in &mut self.lists {
            list.retain(|source| *source != entity || now.contains_key(of));
        }
        for of in now.into_keys() {
            let list = self.lists.entry(of).or_default();
            if !list.contains(&entity) {
                list.push(entity);
            }
        }
    }

    fn pointers_rewritten(&self, deleted_entity: u64) -> Vec<(u64, String)> {
        let mut out = Vec::new();
        for entity in self.entries.keys().filter(|entity| **entity != deleted_entity) {
            let set = self.set(*entity);
            if !set.keys().any(|(_, target)| *target == deleted_entity) {
                continue;
            }
            let kept: Vec<(u64, u64, bool)> = set
                .iter()
                .filter(|((_, target), _)| *target != deleted_entity)
                .map(|((kind, target), relation)| (*kind, *target, relation.weak))
                .collect();
            out.push((*entity, json_of(&kept)));
        }
        out
    }

    fn entity_ids(&self) -> Vec<u64> {
        self.entries.keys().copied().collect()
    }
}

/// The relations in use of the lorebook, checked against the relations of their sources: those retained are in the
/// lists too, uncounted.
fn relation_lists(store: &Store) -> BTreeMap<(u64, u64), Vec<u64>> {
    read(store, |view| {
        let mut in_use: BTreeMap<(u64, u64), Vec<u64>> = BTreeMap::new();
        let prefix = kinds::key::id(TARGETS_IN_USE_BY_KIND, B);
        for (stored_key, _) in view.scan(&prefix, &kinds::key::prefix_end(&prefix), usize::MAX)? {
            let mut read_at = prefix.len();
            let kind = crate::keyspace::val::get_u64(&stored_key, &mut read_at).unwrap();
            let target = crate::keyspace::val::get_u64(&stored_key, &mut read_at).unwrap();
            assert!(order::relation_kinds(view, B, target)?.contains(&kind));
            let list = List::relations(B, kind, target);
            let sources = order::from_rank(view, list, 1, usize::MAX)?;
            assert!(!sources.is_empty(), "({kind}, {target}) has no relation in use");
            assert_eq!(order::count(view, list)?, sources.len() as u64);
            for (rank, source) in (1..).zip(&sources) {
                assert_eq!(order::rank(view, list, *source)?, rank);
                assert_eq!(order::at_rank(view, list, rank)?, Some(*source));
            }
            in_use.insert((kind, target), sources);
        }
        let mut stored: BTreeMap<(u64, u64), BTreeMap<u64, bool>> = BTreeMap::new();
        let prefix = kinds::key::of(RELATIONS_OF_ENTRY);
        for (stored_key, _) in view.scan(&prefix, &kinds::key::prefix_end(&prefix), usize::MAX)? {
            let source = crate::keyspace::val::get_u64(&stored_key, &mut prefix.len()).unwrap();
            for (of, relation) in relations::stored_relations_of_entry(view, source)? {
                stored.entry(of).or_default().insert(source, relation.state == relations::RelationState::InUse);
            }
        }
        assert!(in_use.keys().all(|of| stored.contains_key(of)));
        for ((kind, target), sources) in stored {
            let list = List::relations(B, kind, target);
            let all = order::all(view, list)?;
            assert_eq!(all.len(), sources.len(), "({kind}, {target})");
            for source in &all {
                assert_eq!(order::is_counted(view, list, *source)?, sources[source], "({kind}, {target}) of {source}");
            }
            let counted: Vec<u64> = all.into_iter().filter(|source| sources[source]).collect();
            assert_eq!(in_use.get(&(kind, target)).cloned().unwrap_or_default(), counted);
        }
        Ok(in_use)
    })
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, bound: u64) -> u64 {
        self.next() % bound
    }
}

fn random_rels(rng: &mut Rng, targets: &[u64]) -> String {
    if targets.is_empty() {
        return "[]".into();
    }
    let count = rng.below(4);
    let mut rels = Vec::new();
    for _ in 0..count {
        let kind = [IN, OWES, IN][rng.below(3) as usize];
        let target = targets[rng.below(targets.len() as u64) as usize];
        rels.push((kind, target, rng.below(4) == 0));
    }
    json_of(&rels)
}

fn random_index(rng: &mut Rng) -> Option<f64> {
    [
        None,
        Some(0.0),
        Some(1.0),
        Some(2.5),
        Some(-1.0),
        Some(1e12),
        Some(-0.0),
    ][rng.below(7) as usize]
}

/// Writing the same value again is rejected as changing nothing.
fn same_index(one: Option<f64>, other: Option<f64>) -> bool {
    one.map(f64::to_bits) == other.map(f64::to_bits)
}

fn dump(store: &Store) -> Vec<(Vec<u8>, Vec<u8>)> {
    let mut out = Vec::new();
    for structure in [
        ORDER_TREE_EDGE,
        ORDER_TREE_COUNT.id(),
        ORDER_TREE_SLOT_COUNTS.id(),
        RELATIONS_OF_ENTRY,
        TARGETS_IN_USE_BY_KIND,
        order::LIST_LINK,
        order::LIST_HEAD,
        order::LIST_TAIL,
        order::LIST_COUNT,
        order::LIST_GROUPS,
        DELETION_IN_PROGRESS,
        RESTORE_IN_PROGRESS,
        RETAINED_RELATIONS_BY_TARGET,
        RETAINED_RELATIONS_BY_KIND,
        RELATIONS_OF_DELETED_ENTRIES_BY_KIND,
        KINDS_BEING_MERGED,
        KIND_MERGE_RECORDS_DUE,
        commit_checks::COMMIT_CHECK,
    ] {
        let prefix = kinds::key::of(structure);
        out.extend(read(store, |view| {
            view.scan(&prefix, &kinds::key::prefix_end(&prefix), usize::MAX)
        }));
    }
    out
}

fn step(store: &Store, model: &mut Model, rng: &mut Rng, next: &mut u64) {
    let entity_ids: Vec<u64> = model.entries.keys().copied().collect();
    let pick = |rng: &mut Rng| entity_ids[rng.below(entity_ids.len() as u64) as usize];
    let relations_field_of = relations::relations_field;
    match rng.below(10) {
        0..=2 => {
            let own_key = rng.below(20);
            if model
                .entries
                .values()
                .any(|display_index| display_index.own_key == own_key)
            {
                return;
            }
            let (entity, own_key) = (*next, own_key);
            *next += 1;
            let mut ent = Ent {
                own_key,
                index: if rng.below(2) == 0 { random_index(rng) } else { None },
                ..Ent::default()
            };
            let mut records = placed(entity, &format!("{B}:{own_key}"), ent.index);
            if rng.below(2) == 0 {
                let mut targets = model.entity_ids();
                targets.push(entity);
                let json = random_rels(rng, &targets);
                records.push(set_json(entity, relations_field_of(), &json));
                ent.rels = Some(json);
            }
            store.commit_wait(records).unwrap();
            let rels = ent.rels.take();
            model.entries.insert(entity, ent);
            model.relate(entity, rels);
        }
        3 | 4 if !entity_ids.is_empty() => {
            let entity = pick(rng);
            let json = random_rels(rng, &model.entity_ids());
            store
                .commit_wait(vec![set_json(entity, relations_field_of(), &json)])
                .unwrap();
            model.relate(entity, Some(json));
        }
        5 if !entity_ids.is_empty() => {
            let entity = pick(rng);
            let display_index = random_index(rng);
            if same_index(model.entries[&entity].index, display_index) {
                return;
            }
            store
                .commit_wait(vec![index(entity, display_index)])
                .unwrap();
            model.entries.get_mut(&entity).unwrap().index = display_index;
        }
        6 if !entity_ids.is_empty() => {
            let entity = pick(rng);
            let rewrites = model.pointers_rewritten(entity);
            let mut records: Vec<Record> = rewrites
                .iter()
                .map(|(pointer, json)| set_json(*pointer, relations_field_of(), json))
                .collect();
            records.push(rec("entityDelete", vec![Value::Id(entry_of(entity))]));
            store.commit_wait(records).unwrap();
            for (pointer, json) in rewrites {
                model.relate(pointer, Some(json));
            }
            model.relate(entity, None);
            model.entries.remove(&entity);
        }
        7 if !entity_ids.is_empty() => {
            let entity = pick(rng);
            let (records, json) = match rng.below(3) {
                0 => (drop_value(entity, relations_field_of()), None),
                1 => (
                    set_json(
                        entity,
                        relations_field_of(),
                        r#"[{"kind":1,"targetEntry":"1.5"}]"#,
                    ),
                    Some("[]".into()),
                ),
                _ => (
                    set_text(entity, relations_field_of(), "in: somewhere"),
                    None,
                ),
            };
            if model.entries[&entity].rels.is_none() && json.is_none() {
                return;
            }
            store.commit_wait(vec![records]).unwrap();
            model.relate(entity, json);
        }
        8 if entity_ids.len() >= 2 => {
            let (first_entry, second_entry) = (pick(rng), pick(rng));
            let json_for_both = random_rels(rng, &model.entity_ids());
            let index_for_second = random_index(rng);
            let mut records = vec![set_json(first_entry, relations_field_of(), &json_for_both)];
            if !same_index(model.entries[&second_entry].index, index_for_second) {
                records.push(index(second_entry, index_for_second));
            }
            records.push(set_json(second_entry, relations_field_of(), &json_for_both));
            store.commit_wait(records).unwrap();
            model.relate(first_entry, Some(json_for_both.clone()));
            model.entries.get_mut(&second_entry).unwrap().index = index_for_second;
            model.relate(second_entry, Some(json_for_both));
        }
        9 => {
            let of: Vec<(u64, u64)> = model.lists.iter().filter(|(_, l)| !l.is_empty()).map(|(of, _)| *of).collect();
            if of.is_empty() {
                return;
            }
            let (kind, target) = of[rng.below(of.len() as u64) as usize];
            let list = model.lists.get_mut(&(kind, target)).unwrap();
            let source = list.remove(rng.below(list.len() as u64) as usize);
            let at = rng.below(list.len() as u64 + 1) as usize;
            let to = match at {
                _ if at == list.len() => Where::Last,
                0 => Where::First,
                _ => Where::After(list[at - 1]),
            };
            list.insert(at, source);
            store.commit_wait(vec![relation_place(source, kind, target, to)]).unwrap();
        }
        _ => {}
    }
}

fn fresh(model: &Model) -> Vec<(Vec<u8>, Vec<u8>)> {
    let dir = temp_dir("fresh");
    let store = Store::open_in(&dir, SMALL, pool()).unwrap();
    book(&store, B, "one");
    let mut records = Vec::new();
    for (entity, entry_state) in model.entries.iter().rev() {
        if let Some(json) = &entry_state.rels {
            records.push(set_json(*entity, relations::relations_field(), json));
        }
        records.extend(placed(*entity, &format!("{B}:{}", entry_state.own_key), entry_state.index));
    }
    for ((kind, target), sources) in &model.lists {
        records.extend(sources.iter().map(|source| relation_place(*source, *kind, *target, Where::Last)));
    }
    store.commit_wait(records).unwrap();
    let built = dump(&store);
    store.close();
    let _ = fs::remove_dir_all(&dir);
    built
}

#[test]
fn writes_keep_relation_indexes()
 {
    let seeds: u64 = std::env::var("ST_MODEL_SEEDS")
        .ok()
        .and_then(|view| view.parse().ok())
        .unwrap_or(3);
    let steps: usize = std::env::var("ST_MODEL_STEPS")
        .ok()
        .and_then(|view| view.parse().ok())
        .unwrap_or(300);
    for seed in 0..seeds {
        let dir = temp_dir("model");
        let mut model = Model::default();
        let mut rng = Rng(0x9e37_79b9_7f4a_7c15 ^ (seed + 1).wrapping_mul(0x2545_f491_4f6c_dd1d));
        let mut next = 100;
        {
            let store = Store::open_in(&dir, SMALL, pool()).unwrap();
            book(&store, B, "one");
            for step_number in 0..steps {
                step(&store, &mut model, &mut rng, &mut next);
                if step_number % 10 == 0 {
                    model.check(&store);
                }
            }
            model.check(&store);
            assert_eq!(
                dump(&store),
                fresh(&model),
                "seed {seed}: tree depends on history"
            );
            store.close();
        }
        let store = Store::open_in(&dir, SMALL, pool()).unwrap();
        model.check(&store);
        for _ in 0..steps / 3 {
            step(&store, &mut model, &mut rng, &mut next);
        }
        model.check(&store);
        assert_eq!(dump(&store), fresh(&model), "seed {seed}: after reopen");
        store.close();
        let _ = fs::remove_dir_all(&dir);
    }
}

#[test]
fn non_list_value_holds_no_relations() {
    let none = |json: &str| {
        assert!(relations::parse_relations_field(json.as_bytes()).is_empty(), "{json}")
    };
    none("{}");
    none("[1]");
    none(r#"[{"kind":0,"targetEntry":"3"}]"#);
    none(r#"[{"kind":1,"target":3}]"#);
    none(r#"[{"kind":1,"targetEntry":3}]"#);
    none(r#"[{"kind":1,"targetEntry":"03"}]"#);
    none(r#"[{"kind":1,"targetEntry":"3","weak":1}]"#);
    let got = relations::parse_relations_field(
        r#" [ {"kind":1,"targetEntry":"3","note":{"x":[1,2]}},
              {"kind":1,"targetEntry":"3"},
              {"kind":7,"targetEntry":"40","weak":true} ] "#
            .as_bytes(),
    );
    let got: Vec<(u64, u64, bool)> = got
        .into_iter()
        .map(|((kind, target), relation)| (kind, target, relation.weak))
        .collect();
    assert_eq!(
        got,
        vec![
            (1, 3, false),
            (7, 40, true),
        ]
    );
}

const LIKES: u64 = 3;

#[test]
fn lists_keep_order_through_deletes_and_merges() {
    let seeds: u64 = std::env::var("ST_MODEL_SEEDS")
        .ok()
        .and_then(|view| view.parse().ok())
        .unwrap_or(3);
    let steps: usize = std::env::var("ST_MODEL_STEPS")
        .ok()
        .and_then(|view| view.parse().ok())
        .unwrap_or(300);
    for seed in 0..seeds {
        let dir = temp_dir("sources");
        let store = Store::open_in(&dir, SMALL, pool()).unwrap();
        history_user(&store);
        book(&store, B, "one");
        store
            .commit_wait(vec![set_text(B, relations::relation_kind_field(LIKES), "likes")])
            .unwrap();
        let mut rng = Rng(0x2545_f491_4f6c_dd1d ^ (seed + 7).wrapping_mul(0x9e37_79b9_7f4a_7c15));
        let (mut live, mut deleted): (Vec<u64>, Vec<u64>) = (Vec::new(), Vec::new());
        let (mut next_entity, mut next_key, mut change) = (100, 1, 0);
        let mut merged = false;
        for _ in 0..steps {
            change += 1;
            let mut targets = live.clone();
            targets.extend(&deleted);
            let relations_of = |rng: &mut Rng, targets: &[u64]| {
                let mut rels = Vec::new();
                for _ in 0..rng.below(4) {
                    let kinds: &[u64] = if merged { &[IN, OWES] } else { &[IN, OWES, LIKES] };
                    let kind = kinds[rng.below(kinds.len() as u64) as usize];
                    let target = targets[rng.below(targets.len() as u64) as usize];
                    rels.push((kind, target, rng.below(3) == 0));
                }
                json_of(&rels)
            };
            match rng.below(12) {
                0..=2 => {
                    let entity = next_entity;
                    next_entity += 1;
                    let mut records = placed(entity, &format!("{B}:{next_key}"), None);
                    records.extend(also_kept(entity));
                    next_key += 1;
                    targets.push(entity);
                    records.push(hist_set_relations(change, entity, &relations_of(&mut rng, &targets)));
                    store.commit_wait(records).unwrap();
                    live.push(entity);
                }
                3..=5 if !live.is_empty() => {
                    let entity = live[rng.below(live.len() as u64) as usize];
                    let json = relations_of(&mut rng, &targets);
                    match store.commit_wait(vec![hist_set_relations(change, entity, &json)]) {
                        Err(StoreError::Rejected(why)) if why.contains("changes nothing") => {}
                        written => {
                            written.unwrap();
                        }
                    }
                }
                6 if !live.is_empty() => {
                    let entity = live.remove(rng.below(live.len() as u64) as usize);
                    store.commit_wait(vec![soft_delete(entity, change)]).unwrap();
                    deleted.push(entity);
                }
                7 if !deleted.is_empty() => {
                    let entity = deleted.remove(rng.below(deleted.len() as u64) as usize);
                    store
                        .commit_wait(vec![restore_record(entity, &format!("{B}:{next_key}"), change)])
                        .unwrap();
                    next_key += 1;
                    live.push(entity);
                }
                8..=9 => {
                    let limit = 1 + rng.below(4) as usize;
                    derive_job(&store, move |view, out| relations::relation_step(view, out, limit, &mut Default::default()));
                }
                10 if !merged => {
                    merged = true;
                    store
                        .commit_wait(vec![set_text(B, relations::relation_kind_merge_field(LIKES), "1")])
                        .unwrap();
                    let mut want = live_lists(&store, IN);
                    for (target, sources) in live_lists(&store, LIKES) {
                        let list = want.entry(target).or_default();
                        let new: Vec<u64> = sources.into_iter().filter(|source| !list.contains(source)).collect();
                        list.extend(new);
                    }
                    loop {
                        let chunk = read(&store, |view| relations::rewrites_merging_relation_kind(view, B, LIKES, IN, 2));
                        let more = commit_merge(&store, &chunk, IN, &mut change);
                        relation_lists(&store);
                        if !more {
                            break;
                        }
                    }
                    assert_eq!(live_lists(&store, IN), want, "seed {seed}: merged relations go last in their old order");
                    assert_eq!(live_lists(&store, LIKES), BTreeMap::new());
                }
                _ => {}
            }
            relation_lists(&store);
        }
        while derive_job(&store, |view, out| relations::relation_step(view, out, 1000, &mut Default::default())).is_some() {}
        assert!(relation_lists(&store).values().all(|sources| !sources.is_empty()));
        store.close();
        let _ = fs::remove_dir_all(&dir);
    }
}

/// By target, the relations of `kind` whose source isn't deleted, in order, those to deleted targets too.
fn live_lists(store: &Store, kind: u64) -> BTreeMap<u64, Vec<u64>> {
    read(store, |view| {
        let mut lists: BTreeMap<u64, Vec<u64>> = BTreeMap::new();
        for target in 100..1000 {
            for source in order::all(view, List::relations(B, kind, target))? {
                let stored = relations::stored_relations_of_entry(view, source)?;
                if stored[&(kind, target)].state != relations::RelationState::RetainedWhileSourceIsDeleted {
                    lists.entry(target).or_default().push(source);
                }
            }
        }
        Ok(lists)
    })
}

/// Commits a merge's chunk; whether there is more.
fn commit_merge(store: &Store, chunk: &Js, into: u64, change: &mut u64) -> bool {
    let (rewrites, more) = rewrites_of(chunk);
    let Js::Obj(fields) = chunk else { panic!() };
    let Js::Arr(places) = &fields.iter().find(|(name, _)| *name == "places").unwrap().1 else { panic!() };
    let mut records = Vec::new();
    for (source, json) in rewrites {
        *change += 1;
        records.push(hist_set_relations(*change, source, &json));
    }
    for place in places {
        let Js::Obj(parts) = place else { panic!() };
        let [("entity", Js::Big(source)), ("target", Js::Big(target))] = parts[..] else { panic!("{parts:?}") };
        records.push(relation_place(source, into, target, Where::Last));
    }
    if !records.is_empty() {
        store.commit_wait(records).unwrap();
    }
    more
}

fn history_meta(change: u64) -> Vec<Value> {
    vec![
        Value::Id(change),
        Value::Time(1_700_000_000_000 + change as i64),
        Value::Absent,
        Value::Id(1),
    ]
}

pub(super) fn history_user(store: &Store) {
    store
        .commit_wait(vec![rec(
            "keyMap",
            vec![Value::Sel(chat::KEYED_USER, 1), Value::Bytes(b"user-1".to_vec())],
        )])
        .unwrap();
}

pub(super) fn soft_delete(entity: u64, change: u64) -> Record {
    let mut values = vec![Value::Id(entity)];
    values.extend(history_meta(change));
    rec("histEntityDelete", values)
}

fn restore_record(entity: u64, own_key: &str, change: u64) -> Record {
    let mut values = vec![Value::Id(entity), Value::UInt(PLACE), text(own_key), Value::F64(0.0)];
    values.extend(history_meta(change));
    rec("histRestore", values)
}

fn hist_set_relations(change: u64, entity: u64, json: &str) -> Record {
    let mut values = vec![
        Value::Id(entity),
        Value::Field(relations::relations_field()),
        text(json),
        Value::Bit(true),
    ];
    values.extend(history_meta(change));
    rec("histSet", values)
}

fn top_of(store: &Store, kind: Option<u64>) -> Vec<u64> {
    let book_tree = relations::order_tree_space(B);
    read(store, |view| {
        Ok(tree::top_level_from_rank(view, &book_tree, kind, 0, usize::MAX)?
            .iter()
            .map(tree::entity_of_order_key)
            .collect())
    })
}

pub(super) fn derive_job<T: Send + 'static>(
    store: &Store,
    field: impl FnOnce(&derive::View, &mut derive::Out) -> StoreResult<T> + Send + 'static,
) -> T {
    let (sender, receiver) = std::sync::mpsc::channel();
    let got = Arc::new(std::sync::Mutex::new(None));
    let put = got.clone();
    store.inner.submit(Job::Derive(
        Box::new(move |view, out| {
            *put.lock().unwrap() = Some(field(view, out)?);
            Ok(())
        }),
        Box::new(move |result| {
            let _ = sender.send(result);
        }),
    ));
    store.inner.ks.pool().exec.recv(&receiver).unwrap().unwrap();
    got.lock().unwrap().take().unwrap()
}

fn steps_until_done(store: &Store, limit: usize) -> usize {
    let mut steps = 0;
    while let Some(step) = derive_job(store, move |view, out| relations::relation_step(view, out, limit, &mut Default::default())) {
        steps += 1;
        if !step.more && steps > 10_000 {
            break;
        }
    }
    steps
}

fn in_use_targeting(store: &Store, kind: u64, target: u64) -> u64 {
    read(store, |view| relations::count_of_relations_of_kind_targeting(view, B, kind, target))
}

#[test]
fn delete_and_restore_step_sources() {
    let dir = temp_dir("delete-restore");
    let store = Store::open_in(&dir, SMALL, pool()).unwrap();
    history_user(&store);
    book(&store, B, "one");
    let sources = relations::RELATION_CHANGES_PER_STEP as u64 + 3;
    let mut records = [placed(10, "1:1", None), also_kept(10)].concat();
    for source in 0..sources {
        let entity = 100 + source;
        records.extend(placed(entity, &format!("1:{}", source + 2), None));
        records.push(hist_set_relations(
            1 + source,
            entity,
            &json_of(&[(IN, 10, false), (OWES, 10, true)]),
        ));
    }
    store.commit_wait(records).unwrap();
    let mut change = 10_000;
    let mut next_change = || {
        change += 1;
        change
    };
    store.commit_wait(vec![soft_delete(10, next_change())]).unwrap();
    assert_eq!(top_of(&store, Some(IN)), {
        let mut top = vec![10];
        top.extend(100..100 + relations::RELATION_CHANGES_PER_STEP as u64);
        top
    }, "the first step went with the delete; the rest show in the deleted entry's place");
    assert_eq!(in_use_targeting(&store, IN, 10), 3);
    assert!(top_of(&store, None).iter().all(|entity| *entity != 10));
    store
        .commit_wait(placed(11, "1:1", None))
        .expect("reuse deleted entry's key during deletion");
    store
        .commit_wait(vec![hist_set_relations(next_change(), 100 + sources - 1, "[]")])
        .expect("remove an in-use relation");
    assert_eq!(in_use_targeting(&store, IN, 10), 2);
    assert_eq!(steps_until_done(&store, 1), 1004, "one in-use relation per step");
    assert!(read(&store, |view| relations::deletion_in_progress(view, 10)).is_none());
    assert_eq!(top_of(&store, Some(IN)).len() as u64, sources + 1, "all sources plus the new entry under key 1");
    assert_eq!(
        read(&store, |view| relations::relations_of_entry(view, 100)),
        relations::parse_relations_field(json_of(&[(IN, 10, false), (OWES, 10, true)]).as_bytes()),
        "source field unchanged"
    );
    store
        .commit_wait(vec![hist_set_relations(next_change(), 101, "[]")])
        .expect("remove a kept relation");
    store
        .commit_wait(vec![restore_record(10, "1:9999", next_change())])
        .expect("restore entry under a free key");
    assert_eq!(steps_until_done(&store, 2000), 1, "first 1,000 restored in the restore commit");
    assert_eq!(in_use_targeting(&store, IN, 10), sources - 2, "all but the two removed are restored");
    assert_eq!(top_of(&store, Some(IN)), vec![11, 101, 100 + sources - 1, 10]);
    store.close();
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn dangling_relation_commit_is_rejected() {
    let dir = temp_dir("checks");
    let store = Store::open_in(&dir, SMALL, pool()).unwrap();
    book(&store, B, "one");
    let field = relations::relations_field;
    store
        .commit_wait(
            [
                vec![set_json(10, field(), &strong(&[(IN, 11)]))],
                placed(10, "1:1", None),
                vec![set_json(11, field(), &strong(&[(IN, 10)]))],
                placed(11, "1:2", None),
            ]
            .concat(),
        )
        .expect("write a loop in one commit");
    let rejected = |result: StoreResult<Vec<u64>>| matches!(result, Err(StoreError::Rejected(_)));
    for (kind, target) in [(IN, 1 << 50), (IN, B), (5, 10)] {
        let relation = set_json(12, field(), &strong(&[(kind, target)]));
        assert!(rejected(store.commit_wait([placed(12, "1:3", None), vec![relation]].concat())));
    }
    store
        .commit_wait([placed(12, "1:3", None), vec![set_json(12, field(), "[]")]].concat())
        .expect("the relations were what was wrong");
    assert!(rejected(store.commit_wait(vec![drop_value(B, relations::relation_kind_field(IN))])));
    store
        .commit_wait(vec![drop_value(B, relations::relation_kind_field(OWES))])
        .expect("delete an unused kind");
    store.commit_wait(vec![rec("entityDelete", vec![Value::Id(entry_of(10))])]).unwrap();
    let left = read(&store, |view| relations::stored_relations_of_entry(view, 11));
    assert_eq!(left[&(IN, 10)].state, relations::RelationState::RetainedWhileTargetIsDeleted, "a relation to an erased entry");
    store.commit_wait(vec![set_json(11, field(), &strong(&[(IN, 10), (IN, 12)]))]).expect("kept in an edit");
    store.commit_wait(vec![rec("entityDelete", vec![Value::Id(entry_of(11))])]).unwrap();
    assert!(dump(&store).iter().all(|(stored_key, _)| !commit_checks::is_check(stored_key)));
    store.close();
    let _ = fs::remove_dir_all(&dir);
}

fn edit(store: &Store, change: relations::RelationEdit) -> Result<String, String> {
    edit_over(store, change, None)
}

fn edit_over(store: &Store, change: relations::RelationEdit, over: Option<&str>) -> Result<String, String> {
    let edit_js = read(store, |view| relations::relation_edit(view, B, &change, over.map(str::as_bytes)));
    let Js::Obj(fields) = edit_js else { panic!() };
    let get = |name: &str| fields.iter().find(|(key_name, _)| *key_name == name).map(|(_, value)| value.clone());
    match (get("rejected"), get("json")) {
        (Some(Js::Text(rejection_text)), _) => Err(String::from_utf8(rejection_text).unwrap()),
        (_, Some(Js::Text(json))) => Ok(String::from_utf8(json).unwrap()),
        other => panic!("{other:?}"),
    }
}

#[test]
fn relation_edits_keep_other_relations() {
    let dir = temp_dir("edits");
    let store = Store::open_in(&dir, SMALL, pool()).unwrap();
    book(&store, B, "one");
    let field = relations::relations_field;
    let mut records = Vec::new();
    for (entity, own_key) in [(10, 1), (11, 2), (12, 3), (13, 4)] {
        records.extend(placed(entity, &format!("1:{own_key}"), None));
    }
    records.push(set_json(11, field(), &strong(&[(IN, 10)])));
    records.push(set_json(12, field(), &strong(&[(IN, 10)])));
    records.push(set_json(13, field(), r#"[{"kind":2,"targetEntry":"11","note":"kept"}]"#));
    store.commit_wait(records).unwrap();
    let base = |change| relations::RelationEdit {
        entry: 13,
        kind: IN,
        target: 10,
        change,
        after: None,
        before: None,
    };
    let last = edit(&store, base(relations::RelationChange::Add { weak: false })).unwrap();
    assert!(last.starts_with(r#"[{"kind":2,"targetEntry":"11","note":"kept"},"#), "{last}");
    assert!(relations::parse_relations_field(last.as_bytes()).contains_key(&(IN, 10)));
    let between = edit(
        &store,
        relations::RelationEdit {
            after: Some(11),
            before: Some(12),
            ..base(relations::RelationChange::Add { weak: true })
        },
    )
    .unwrap();
    assert!(relations::parse_relations_field(between.as_bytes())[&(IN, 10)].weak);
    assert_eq!(
        edit(&store, relations::RelationEdit { kind: 9, ..base(relations::RelationChange::Remove) }),
        Err("This world has no such relation kind.".into())
    );
    let owes = |change| relations::RelationEdit {
        kind: OWES,
        target: 11,
        ..base(change)
    };
    let weak_retained = edit(&store, owes(relations::RelationChange::SetWeak(true))).unwrap();
    assert!(weak_retained.contains(r#"{"kind":2,"targetEntry":"11","note":"kept","weak":true}"#), "{weak_retained}");
    let moved_retained = edit(&store, owes(relations::RelationChange::Move { new_target: 12 })).unwrap();
    assert!(moved_retained.contains(r#""targetEntry":"12""#) && moved_retained.contains(r#""note":"kept""#), "{moved_retained}");
    let both = edit_over(&store, owes(relations::RelationChange::Move { new_target: 12 }), Some(&last)).unwrap();
    assert!(both.contains(r#""targetEntry":"12""#), "{both}");
    assert!(relations::parse_relations_field(both.as_bytes()).contains_key(&(IN, 10)), "{both}");
    assert_eq!(
        edit_over(&store, base(relations::RelationChange::Add { weak: false }), Some(&last)),
        Err("The entry already has that relation.".into())
    );
    store.close();
    let _ = fs::remove_dir_all(&dir);
}

/// What the server commits for an edit.
fn commit_edit(store: &Store, change: relations::RelationEdit) -> Result<(), String> {
    let edited = read(store, |view| relations::relation_edit(view, B, &change, None));
    let Js::Obj(fields) = edited else { panic!() };
    let get = |name: &str| fields.iter().find(|(key_name, _)| *key_name == name).map(|(_, value)| value.clone());
    if let Some(Js::Text(why)) = get("rejected") {
        return Err(String::from_utf8(why).unwrap());
    }
    let (Some(before), Some(Js::Text(json))) = (get("before"), get("json")) else { panic!() };
    let mut records = Vec::new();
    if before != Js::Text(json.clone()) {
        records.push(set_json(change.entry, relations::relations_field(), &String::from_utf8(json).unwrap()));
    }
    if let Some(Js::Obj(place)) = get("place") {
        let [("target", Js::Big(target)), ("after", after), ("first", Js::Bool(first))] = &place[..] else { panic!() };
        let to = match after {
            Js::Big(after) => Where::After(*after),
            _ if *first => Where::First,
            _ => Where::Last,
        };
        records.push(relation_place(change.entry, change.kind, *target, to));
    }
    store.commit_wait(records).unwrap();
    Ok(())
}

#[test]
fn relations_are_placed_by_their_neighbors() {
    let dir = temp_dir("neighbors");
    let store = Store::open_in(&dir, SMALL, pool()).unwrap();
    history_user(&store);
    book(&store, B, "one");
    let mut records = Vec::new();
    for entity in 10..18 {
        records.extend([placed(entity, &format!("1:{entity}"), None), also_kept(entity)].concat());
    }
    store.commit_wait(records).unwrap();
    let order = |target| read(&store, |view| order::from_rank(view, List::relations(B, IN, target), 1, usize::MAX));
    let edit = |entry, target, change, after, before| {
        commit_edit(&store, relations::RelationEdit { entry, kind: IN, target, change, after, before })
    };
    let add = || relations::RelationChange::Add { weak: false };
    let to = |new_target| relations::RelationChange::Move { new_target };
    edit(12, 10, add(), None, None).unwrap();
    edit(13, 10, add(), None, None).unwrap();
    edit(14, 10, add(), None, Some(12)).unwrap();
    edit(15, 10, add(), Some(12), None).unwrap();
    edit(16, 10, add(), Some(12), Some(15)).unwrap();
    assert_eq!(order(10), [14, 12, 16, 15, 13]);
    edit(14, 10, to(10), None, None).unwrap();
    assert_eq!(order(10), [12, 16, 15, 13, 14]);
    edit(15, 10, to(10), None, Some(13)).unwrap();
    assert_eq!(order(10), [12, 16, 15, 13, 14], "it is there already");
    edit(13, 10, to(10), None, Some(12)).unwrap();
    assert_eq!(order(10), [13, 12, 16, 15, 14]);
    edit(17, 11, add(), None, None).unwrap();
    edit(16, 10, to(11), None, Some(17)).unwrap();
    assert_eq!((order(10), order(11)), (vec![13, 12, 15, 14], vec![16, 17]));
    assert!(edit(13, 10, to(10), Some(14), Some(12)).unwrap_err().contains("comes after"));
    assert!(edit(13, 10, to(10), Some(13), None).unwrap_err().contains("next to itself"));
    assert!(edit(13, 10, to(10), Some(17), None).unwrap_err().contains("no relation of this kind"));

    store.commit_wait(vec![soft_delete(12, 1)]).unwrap();
    assert_eq!(order(10), [13, 15, 14]);
    edit(17, 11, to(10), Some(13), None).unwrap();
    store.commit_wait(vec![restore_record(12, "1:12", 2)]).unwrap();
    assert_eq!(order(10), [13, 17, 12, 15, 14], "a restored place is where it was");
    store.commit_wait(vec![soft_delete(10, 3)]).unwrap();
    assert_eq!(order(10), []);
    store.commit_wait(vec![relation_place(14, IN, 10, Where::First)]).expect("the target is gone");
    store.commit_wait(vec![restore_record(10, "1:10", 4)]).unwrap();
    assert_eq!(order(10), [14, 13, 17, 12, 15], "so are the relations of a restored target");

    let rejected = |record| matches!(store.commit_wait(vec![record]), Err(StoreError::Rejected(_)));
    assert!(rejected(relation_place(16, IN, 10, Where::Last)), "no such relation");
    assert!(rejected(relation_place(13, OWES, 10, Where::Last)), "no relation of the kind");
    assert!(rejected(relation_place(13, IN, 10, Where::After(13))));
    assert!(rejected(relation_place(13, IN, 10, Where::After(16))));
    store.commit_wait(vec![soft_delete(13, 5)]).unwrap();
    assert!(rejected(relation_place(13, IN, 10, Where::Last)), "its place is gone");
    store.close();
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn loop_check_finds_loop_only_entries() {
    let dir = temp_dir("loops");
    let store = Store::open_in(&dir, SMALL, pool()).unwrap();
    book(&store, B, "one");
    let field = relations::relations_field;
    let mut records = Vec::new();
    for (entity, own_key) in [(10, 1), (11, 2), (12, 3), (13, 4)] {
        records.extend(placed(entity, &format!("1:{own_key}"), None));
    }
    records.push(set_json(10, field(), &strong(&[(IN, 11)])));
    records.push(set_json(11, field(), &strong(&[(IN, 12)])));
    records.push(set_json(12, field(), &strong(&[(IN, 10)])));
    records.push(set_json(13, field(), &strong(&[(IN, 10)])));
    store.commit_wait(records).unwrap();
    let unreachable = |entities: &[u64], limit| {
        read(&store, |view| relations::unreachable_among(view, B, entities, limit))
            .into_iter()
            .map(|found| {
                let mut entries = found.entries;
                entries.sort();
                (found.entry, found.kind, entries)
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(unreachable(&[13], 10), vec![(13, IN, vec![10, 11, 12, 13])]);
    assert_eq!(unreachable(&[13, 10, 11], 10), vec![(13, IN, vec![10, 11, 12, 13])]);
    assert_eq!(unreachable(&[13], 3), vec![]);
    store
        .commit_wait(vec![set_json(12, field(), &json_of(&[(IN, 10, true)]))])
        .unwrap();
    assert_eq!(unreachable(&[13], 10), vec![], "weak relation is at the top");
    assert_eq!(top_of(&store, Some(IN)), vec![12]);
    store.close();
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn kind_merge_rewrites_sources() {
    let dir = temp_dir("merge");
    let store = Store::open_in(&dir, SMALL, pool()).unwrap();
    history_user(&store);
    book(&store, B, "one");
    let mut records: Vec<Record> = [(10, "1:1"), (11, "1:2"), (14, "1:5"), (12, "1:3"), (13, "1:4")]
        .into_iter()
        .flat_map(|(entity, key)| placed(entity, key, None))
        .collect();
    records.extend([also_kept(13), also_kept(14)].concat());
    records.push(hist_set_relations(
        1,
        12,
        r#"[{"kind":2,"targetEntry":"10","note":"kept"},{"kind":1,"targetEntry":"10","weak":true},{"kind":2,"targetEntry":"14"}]"#,
    ));
    records.push(hist_set_relations(2, 13, &json_of(&[(OWES, 11, false)])));
    store.commit_wait(records).unwrap();
    store.commit_wait(vec![soft_delete(14, 3), soft_delete(13, 4)]).unwrap();
    store
        .commit_wait(vec![set_text(B, relations::relation_kind_merge_field(OWES), "1")])
        .unwrap();
    let rejected = read(&store, |view| {
        relations::relation_edit(
            view,
            B,
            &relations::RelationEdit {
                entry: 11,
                kind: OWES,
                target: 10,
                change: relations::RelationChange::Add { weak: false },
                after: None,
                before: None,
            },
            None,
        )
    });
    assert!(matches!(&rejected, Js::Obj(fields) if fields.iter().any(|(name, _)| *name == "rejected")));
    let (rewrites, more) = rewrites_of(&read(&store, |view| {
        relations::rewrites_merging_relation_kind(view, B, OWES, IN, 10)
    }));
    assert_eq!((rewrites.len(), more), (1, false), "only the live source; deleted source keeps its field");
    store
        .commit_wait(vec![hist_set_relations(5, rewrites[0].0, &rewrites[0].1)])
        .unwrap();
    let folded = read(&store, |view| relations::relations_of_entry(view, 12));
    assert_eq!(folded.keys().copied().collect::<Vec<_>>(), vec![(IN, 10), (IN, 14)]);
    assert!(!folded[&(IN, 10)].weak);
    assert!(String::from_utf8_lossy(&folded[&(IN, 10)].item).contains(r#""note":"kept""#));
    store
        .commit_wait(vec![drop_value(B, relations::relation_kind_field(OWES))])
        .expect("delete merged kind's name while a deleted entry holds its record");
    let pending = read(&store, relations::pending_worldbuilding_jobs);
    assert!(format!("{pending:?}").contains("mergeRecordsDue\", Arr([])"));
    let kept = read(&store, |view| relations::relations_retained(view, B, 13));
    let Js::Obj(fields) = kept else { panic!("{kept:?}") };
    let Js::Text(json) = &fields.iter().find(|(name, _)| *name == "json").unwrap().1 else { panic!() };
    let json = String::from_utf8(json.clone()).unwrap();
    assert_eq!(json, json_of(&[(IN, 11, false)]), "restore rewrites the merged kind from the record");
    store
        .commit_wait(vec![restore_record(13, "1:4", 6), hist_set_relations(7, 13, &json)])
        .unwrap();
    let pending = read(&store, relations::pending_worldbuilding_jobs);
    assert!(format!("{pending:?}").contains("mergeRecordsDue\", Arr([Obj"), "{pending:?}");
    store
        .commit_wait(vec![drop_value(B, relations::relation_kind_merge_field(OWES))])
        .unwrap();
    let pending = read(&store, relations::pending_worldbuilding_jobs);
    assert!(format!("{pending:?}").contains("mergeRecordsDue\", Arr([])"));
    store.close();
    let _ = fs::remove_dir_all(&dir);
}

fn rewrites_of(chunk: &Js) -> (Vec<(u64, String)>, bool) {
    let Js::Obj(fields) = chunk else { panic!("not a chunk: {chunk:?}") };
    let field = |name: &str| &fields.iter().find(|(key_name, _)| *key_name == name).unwrap().1;
    let Js::Arr(rewrites) = field("rewrites") else { panic!() };
    let rewrites = rewrites
        .iter()
        .map(|rewrite| {
            let Js::Obj(parts) = rewrite else { panic!() };
            let part = |name: &str| &parts.iter().find(|(key_name, _)| *key_name == name).unwrap().1;
            let (Js::Big(entity), Js::Text(json)) = (part("entity"), part("json")) else { panic!() };
            (*entity, String::from_utf8(json.clone()).unwrap())
        })
        .collect();
    (rewrites, field("more") == &Js::Bool(true))
}

