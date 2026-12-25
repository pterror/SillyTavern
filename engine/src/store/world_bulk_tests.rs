use std::collections::HashSet;
use std::fs;

use super::chat_query::Js;
use super::order::Where;
use super::relations;
use super::relations_tests::{IN, drop_value, relation_place, set_json, set_text, soft_delete, strong};
use super::world_bulk::{self, BulkAction, BulkQuery};
use super::world_search::{Chip, Depth, Selected, walk_selected};
use super::world_search_tests::{SMALL, entry, field, list, pool, set_code_text, text_of, words, world};
use super::*;
use crate::log::format::FieldRef;
use crate::search::query::StatsCache;

fn temp_dir(name: &str) -> std::path::PathBuf {
    let dir = st_test_run_root::run_root().join(format!(
        "st-engine-world-bulk-{}-{name}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    dir
}

fn opened(name: &str) -> Store {
    let store = Store::open_in(&temp_dir(name), SMALL, pool()).unwrap();
    world(&store);
    store
}

fn job_field(job: &str) -> FieldRef {
    FieldRef::Key(format!("\x01bulkJob:{job}").into_bytes())
}

fn walk(
    store: &Store,
    selected: &Selected,
    cursor: Option<String>,
    limit: usize,
) -> (Vec<u64>, Option<String>) {
    let cache = StatsCache::default();
    let walked = store
        .chat_query(|view| walk_selected(view, &cache, 1, selected, cursor.as_deref(), limit, usize::MAX))
        .unwrap();
    (walked.entries, walked.next)
}

fn walk_all(store: &Store, selected: &Selected, limit: usize) -> Vec<u64> {
    let (mut all, mut cursor) = walk(store, selected, None, limit);
    while let Some(next) = cursor {
        let (more, after) = walk(store, selected, Some(next), limit);
        all.extend(more);
        cursor = after;
    }
    all
}

fn lamp() -> Selected {
    Selected::Filter {
        clauses: words("lamp", None),
        chips: Vec::new(),
    }
}

fn chunk(store: &Store, selected: Selected, action: BulkAction) -> Js {
    let cache = StatsCache::default();
    let query = BulkQuery {
        book: 1,
        selected,
        except: HashSet::new(),
        cursor: None,
        limit: 100,
        walk_steps: usize::MAX,
        action,
    };
    store
        .chat_query(|view| world_bulk::bulk_chunk(view, &cache, &query))
        .unwrap()
}

fn count(store: &Store, selected: &Selected, except: &[u64], cap: usize) -> (f64, bool) {
    count_walking(store, selected, except, cap, usize::MAX)
}

fn count_walking(store: &Store, selected: &Selected, except: &[u64], cap: usize, walk_steps: usize) -> (f64, bool) {
    let counted = store
        .world_selection_count(1, selected, &except.iter().copied().collect(), cap, walk_steps)
        .unwrap();
    let Js::Num(matching) = field(&counted, "matching") else {
        panic!("no count")
    };
    let Js::Bool(capped) = field(&counted, "capped") else {
        panic!("no capped")
    };
    (*matching, *capped)
}

fn rewrites(chunk: &Js) -> Vec<(u64, String)> {
    list(field(chunk, "rewrites"))
        .iter()
        .map(|rewrite| {
            let Js::Big(entity) = field(rewrite, "entity") else {
                panic!("no entity")
            };
            (*entity, text_of(field(rewrite, "json")))
        })
        .collect()
}


#[test]
fn running_bulk_job_found_by_marker() {
    let store = opened("marker");
    let running = || store.chat_query(world_bulk::running_jobs).unwrap();
    store
        .commit_wait(vec![
            set_text(1, job_field("3"), "{}"),
            set_text(1, job_field("03"), "{}"),
        ])
        .unwrap();
    let jobs = running();
    assert_eq!(
        list(&jobs).len(),
        1,
        "non-number job field is no job"
    );
    assert!(matches!(field(&list(&jobs)[0], "job"), Js::Num(job) if *job == 3.0));
    store
        .commit_wait(vec![set_json(1, job_field("3"), "{}")])
        .unwrap();
    assert!(
        list(&running()).is_empty(),
        "JSON value is not a job field"
    );
    store
        .commit_wait(vec![set_text(1, job_field("3"), "{}")])
        .unwrap();
    store
        .commit_wait(vec![drop_value(1, job_field("3"))])
        .unwrap();
    assert!(list(&running()).is_empty());
    store.close();
}

#[test]
fn world_walk_continues_past_changes() {
    let store = opened("world");
    assert_eq!(
        walk_all(&store, &Selected::World, 3),
        vec![101, 111, 102, 103, 104, 105, 106, 107, 108, 109],
        "key order, deleted entry excluded"
    );
    let (first, cursor) = walk(&store, &Selected::World, None, 3);
    assert_eq!(first, vec![101, 111, 102]);
    store
        .commit_wait(vec![soft_delete(104, 60), soft_delete(101, 61)])
        .unwrap();
    let (mut rest, mut cursor) = walk(&store, &Selected::World, cursor, 3);
    while let Some(next) = cursor {
        let (more, after) = walk(&store, &Selected::World, Some(next), 3);
        rest.extend(more);
        cursor = after;
    }
    assert_eq!(rest, vec![103, 105, 106, 107, 108, 109]);
    store.close();
}

#[test]
fn words_walked_in_entity_order() {
    let store = opened("words");
    assert_eq!(
        walk_all(&store, &lamp(), 2),
        vec![102, 103, 104, 105, 106, 108, 109, 111]
    );
    let (first, cursor) = walk(&store, &lamp(), None, 2);
    assert_eq!(first, vec![102, 103]);
    store
        .commit_wait(vec![
            set_code_text(108, 103, "Weak"),
            set_code_text(102, 104, "no more"),
            set_code_text(107, 103, "Loop lamp two"),
        ])
        .unwrap();
    let mut rest = Vec::new();
    let mut cursor = cursor;
    while let Some(next) = cursor {
        let (more, after) = walk(&store, &lamp(), Some(next), 2);
        rest.extend(more);
        cursor = after;
    }
    assert_eq!(rest, vec![104, 105, 106, 107, 109, 111]);
    store.close();
}

#[test]
fn picked_entries_walked_in_order() {
    let store = opened("picked");
    let picked = Selected::Entries(vec![109, 110, 201, 102, 103]);
    assert_eq!(
        walk(&store, &picked, None, 2),
        (vec![109, 102], Some("i4".to_string()))
    );
    assert_eq!(walk_all(&store, &picked, 2), vec![109, 102, 103]);
    store.close();
}

#[test]
fn move_to_replaces_and_put_in_adds() {
    let store = opened("relations");
    let picked = Selected::Entries(vec![105, 104, 109, 103, 108]);
    let moved = rewrites(&chunk(
        &store,
        picked,
        BulkAction::MoveTo {
            kind: IN,
            target: 103,
        },
    ));
    let entities: Vec<u64> = moved.iter().map(|(entity, _)| *entity).collect();
    assert_eq!(
        entities,
        vec![105, 104, 109],
        "target not put in itself; entry already only in it unchanged"
    );
    for (_, json) in &moved {
        assert_eq!(json, r#"[{"kind":1,"targetEntry":"103"}]"#);
    }

    let added = rewrites(&chunk(
        &store,
        Selected::Entries(vec![109, 105]),
        BulkAction::AlsoPutIn {
            kind: IN,
            target: 103,
        },
    ));
    assert_eq!(
        added.iter().map(|(entity, _)| *entity).collect::<Vec<_>>(),
        vec![105]
    );
    assert!(
        added[0]
            .1
            .starts_with("[{\"kind\":1,\"targetEntry\":\"103\"")
    );

    let ended = chunk(
        &store,
        Selected::World,
        BulkAction::MoveTo {
            kind: IN,
            target: 110,
        },
    );
    assert_eq!(
        text_of(field(&ended, "ended")),
        "The target isn't an entry of this world."
    );
    let ended = chunk(
        &store,
        Selected::World,
        BulkAction::AlsoPutIn {
            kind: 9,
            target: 103,
        },
    );
    assert_eq!(
        text_of(field(&ended, "ended")),
        "This world has no such relation kind."
    );
    store.close();
}

#[test]
fn a_walk_of_relations_goes_on_after_moving_what_it_walked() {
    let store = opened("moved");
    let entries: Vec<u64> = (121..=129).collect();
    let made = entries.iter().flat_map(|e| entry(*e, 1, "", "", &[(IN, 105, false)])).collect();
    store.commit_wait(made).unwrap();
    let to = |e: u64, target: u64| set_json(e, relations::relations_field(), &strong(&[(IN, target)]));
    for depth in [Depth::Directly, Depth::AnyDepth] {
        let chip = Selected::Filter { clauses: Vec::new(), chips: vec![Chip { kind: IN, target: 105, depth }] };
        let (first, cursor) = walk(&store, &chip, None, 3);
        assert_eq!(first, [121, 122, 123]);
        store.commit_wait(first.iter().map(|e| to(*e, 104)).collect()).unwrap();
        let (second, cursor) = walk(&store, &chip, cursor, 2);
        assert_eq!(second, [124, 125]);
        // The next one goes too, but not by the walk.
        store.commit_wait(second.iter().chain(&[126]).map(|e| to(*e, 104)).collect()).unwrap();
        let (third, cursor) = walk(&store, &chip, cursor, 100);
        assert_eq!((third, cursor), (vec![127, 128, 129], None));
        store.commit_wait((121..=126).rev().map(|e| to(e, 105)).collect()).unwrap();
        store.commit_wait(entries.iter().map(|e| relation_place(*e, IN, 105, Where::Last)).collect()).unwrap();
    }
    store.close();
}

#[test]
fn count_skips_exceptions_up_to_cap() {
    let store = opened("count");
    assert_eq!(count(&store, &lamp(), &[], 100), (8.0, false));
    assert_eq!(count(&store, &lamp(), &[102, 999], 100), (7.0, false));
    assert_eq!(count(&store, &lamp(), &[102], 3), (3.0, true));
    assert_eq!(
        count(&store, &Selected::World, &[101, 110, 999], 3),
        (9.0, false),
        "whole-world count kept"
    );
    let chip = Selected::Filter {
        clauses: Vec::new(),
        chips: vec![super::world_search::Chip {
            kind: IN,
            target: 101,
            depth: super::world_search::Depth::AnyDepth,
        }],
    };
    assert_eq!(
        count(&store, &chip, &[], 100),
        (5.0, false),
        "entry in two places of the region counted once"
    );
    assert_eq!(
        count_walking(&store, &chip, &[], 100, 2),
        (2.0, true),
        "walk out of steps stops below the cap, capped"
    );
    store.close();
}
