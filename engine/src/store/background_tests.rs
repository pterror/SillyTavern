use super::background::FailedStep;
use super::bin::Thing;
use super::bin_tests::{TREE, append, binned, create, emptied, hold_background, library, rec, temp_dir};
use super::library::HISTORY;
use super::place_records::{also_kept, placed};
use super::relations::DELETION_IN_PROGRESS;
use super::relations_tests::{IN, set_json, soft_delete, strong};
use super::sessions::DEPTH_PENDING;
use super::world_search_tests::{SMALL, pool, world};
use super::*;
use crate::log::format::Value;

const OTHER_TREE: u64 = 51;

fn subtree_delete(m: u64) -> Record {
    rec("subtreeDelete", vec![Value::Id(m), Value::Absent, Value::Absent, Value::Time(5000)])
}

fn entity_delete(e: u64) -> Record {
    rec("entityDelete", vec![Value::Id(e)])
}

fn under(s: &Store, structure: u64) -> Vec<Vec<u8>> {
    let p = key::of(structure);
    s.scan(&p, &key::prefix_end(&p), usize::MAX).unwrap().into_iter().map(|(k, _)| k).collect()
}

/// Lets the background work go on, and returns what of it failed once it stops.
fn work(s: &Store) -> Vec<FailedStep> {
    hold_background(s, false);
    let queues = [Queue::Clearing, Queue::Depths, Queue::Folds, Queue::Moves, Queue::Reside];
    queues.iter().for_each(|q| s.inner.kick(*q));
    while queues.iter().any(|q| s.inner.background.is_running(*q)) {
        s.inner.ks.pool().exec.pause(std::time::Duration::from_millis(1));
    }
    s.failed_steps()
}

fn spoil(s: &Store, key: Vec<u8>) {
    s.derive_now(move |_, out| {
        out.put(key, vec![0xff]);
        Ok(())
    })
    .unwrap();
}

fn whats(failed: &[FailedStep]) -> Vec<&str> {
    failed.iter().map(|f| f.what.as_str()).collect()
}

/// Two chats of three messages each, 1 to 3 and 11 to 13.
fn chats(s: &Store) {
    s.commit_wait(library()).unwrap();
    s.commit_wait(vec![create(OTHER_TREE, HISTORY, "other")]).unwrap();
    for (tree, first) in [(TREE, 1), (OTHER_TREE, 11)] {
        for m in first..first + 3 {
            s.commit_wait(vec![append(m, (m > first).then(|| m - 1), tree, 1, false, None)]).unwrap();
        }
    }
    assert_eq!(work(s), []);
}

#[test]
fn a_failed_step_is_reported_and_other_work_goes_on() {
    let dir = temp_dir("failed-step");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    chats(&s);
    hold_background(&s, true);
    s.commit_wait(vec![subtree_delete(2)]).unwrap();
    s.commit_wait(vec![subtree_delete(12)]).unwrap();
    spoil(&s, key::id(prune::PRUNE, 2));
    let failed = work(&s);
    assert_eq!(whats(&failed), ["deleting message 2 and those below it"]);
    assert!(failed[0].why.contains("derived entry inconsistent"), "{failed:?}");
    assert_eq!(under(&s, prune::PRUNE), [key::id(prune::PRUNE, 2)]);

    s.commit_wait(vec![subtree_delete(11), entity_delete(3)]).unwrap();
    assert_eq!(work(&s), failed, "reported once, and what is left is still done");
    assert_eq!(under(&s, prune::PRUNE), [key::id(prune::PRUNE, 2)]);
    s.close();

    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    s.wait_ready().unwrap();
    assert_eq!(work(&s), failed, "tried again at the next opening");
    s.close();
}

#[test]
fn work_waits_for_failed_work_of_its_chat_only() {
    let dir = temp_dir("failed-tree");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    chats(&s);
    hold_background(&s, true);
    // The keys hold a message + 1.
    for (tree, m) in [(TREE, 1), (TREE, 2), (OTHER_TREE, 11)] {
        let v = if (tree, m) == (TREE, 1) { vec![0xff] } else { vec![0] };
        s.derive_now(move |_, out| {
            out.put(key::ids(DEPTH_PENDING, tree, m + 1), v);
            Ok(())
        })
        .unwrap();
    }
    assert_eq!(whats(&work(&s)), [format!("counting the depths of chat {TREE}")]);
    assert_eq!(under(&s, DEPTH_PENDING), [1, 2].map(|m| key::ids(DEPTH_PENDING, TREE, m + 1)));
    s.close();
}

#[test]
fn a_lorebook_is_not_erased_before_its_histories_are() {
    let dir = temp_dir("failed-purge");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    world(&s);
    s.commit_wait(vec![soft_delete(201, 2)]).unwrap();
    hold_background(&s, true);
    for book in [1, 2].map(Thing::Entity) {
        s.commit_wait(vec![binned(book, None, 1)]).unwrap();
        s.commit_wait(vec![emptied(book)]).unwrap();
    }
    // The first step starts erasing the histories of the first lorebook's places.
    s.derive_now(|v, o| places::erase_step(v, o, &mut Default::default()).map(|_| ())).unwrap();
    let purges = under(&s, history::PURGE);
    let spoiled = purges.last().unwrap().clone();
    let of = spoiled.clone();
    s.derive_now(move |v, out| {
        let mut purge = v.get(&of)?.unwrap();
        // The key it goes on from, which follows what record began it.
        let cursor = of.len() - key::of(history::PURGE).len() + key::of(history::HIST).len();
        purge.truncate(purge.len() - cursor);
        out.put(of, purge);
        Ok(())
    })
    .unwrap();
    let failed = work(&s);
    assert_eq!(failed.len(), 1, "{failed:?}");
    assert!(failed[0].what.starts_with("erasing the history of "), "{failed:?}");
    assert_eq!(under(&s, history::PURGE), [spoiled]);
    assert_eq!(under(&s, places::BOOKS_ERASING), [key::id(places::BOOKS_ERASING, 1)]);
    s.close();
}

#[test]
fn a_failed_step_on_relations_lets_the_others_go_on() {
    let dir = temp_dir("failed-relations");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    world(&s);
    let step = || {
        let (tx, rx) = std::sync::mpsc::channel();
        s.worldbuilding_relation_step(100, Box::new(move |r| drop(tx.send(r))));
        s.inner.ks.pool().exec.recv(&rx).unwrap().unwrap().map(|step| step.entry)
    };
    let many = 1000..1003 + relations::RELATION_CHANGES_PER_STEP as u64;
    let related = |e: u64| {
        let mut made = placed(e, &format!("1:{e}"), None);
        made.extend(also_kept(e));
        made.push(set_json(e, relations::relations_field(), &strong(&[(IN, 103)])));
        made
    };
    s.commit_wait(many.flat_map(related).collect()).unwrap();
    s.commit_wait(vec![soft_delete(103, 3)]).unwrap();
    spoil(&s, key::id(DELETION_IN_PROGRESS, 101));
    assert_eq!(step(), Some(103));
    assert_eq!(whats(&s.failed_steps()), ["retaining the relations to 101"]);
    while step().is_some() {}
    assert_eq!(under(&s, DELETION_IN_PROGRESS), [key::id(DELETION_IN_PROGRESS, 101)]);
    assert_eq!(s.failed_steps().len(), 1);
    s.close();
}
