//! What a conversion of an older store writes: messages and changes in bulk, then where tabs are and were.

use std::collections::BTreeMap;
use std::fs;

use super::bin_tests::{SMALL, bookmark, check_faults, opt, pool, rec, settle, temp_dir};
use super::chat::{self, Speaker};
use super::kinds::{self, key};
use super::recent_history::{self, Entry, Listed};
use super::who_tests::{CHARACTERS, CHATS, Changes, characters_and_histories, check, say};
use super::*;
use crate::keyspace::val::get_u64;
use crate::log::format::{Value, get_uvarint};

/// `records` as they are loaded: one history after the other, without tabs. Reverts of nothing are left out.
fn by_history(records: Vec<Record>) -> BTreeMap<u64, Vec<Record>> {
    let mut messages: BTreeMap<u64, u64> = BTreeMap::new();
    let mut changes: BTreeMap<u64, u64> = BTreeMap::new();
    let mut out: BTreeMap<u64, Vec<Record>> = BTreeMap::new();
    for mut r in records {
        let tree = match (r.kind.name, &r.values[0], r.values.get(1).unwrap_or(&Value::Absent)) {
            ("messageAppend", ..) => {
                let tree = kinds::id(&r, chat::APPEND_OWNER);
                messages.insert(kinds::id(&r, 0), tree);
                r.values[chat::APPEND_SESSION] = Value::Absent;
                Some(tree)
            }
            ("stateChange", _, Value::Sel(0, t)) => Some(*t),
            ("stateChange", _, Value::Sel(_, m)) | ("jsonValue", Value::Sel(_, m), _) => messages.get(m).copied(),
            ("stateRevert", _, Value::Id(of)) => changes.get(of).copied(),
            _ => None,
        };
        let Some(tree) = tree else { continue };
        if r.kind.name.starts_with("state") {
            changes.insert(kinds::id(&r, 0), tree);
        }
        out.entry(tree).or_default().push(r);
    }
    out
}

#[test]
fn a_bulk_load_gives_the_same_indexes() {
    for seed in 0..6 {
        let dir = temp_dir("whobulk");
        let s = Store::open_in(&dir, SMALL, pool()).unwrap();
        s.commit_wait(characters_and_histories()).unwrap();
        const BEFORE: u64 = 9000;
        s.commit_wait(vec![say(BEFORE, None, 50, Speaker::Character(1), false, None)]).unwrap();
        let mut w = Changes::new(seed + 50);
        let records = (0..600).flat_map(|_| w.change()).collect();
        let mut l = s.loader_in((seed % 2 == 0).then_some(1)).unwrap();
        for records in by_history(records).into_values() {
            l.add(records).unwrap();
        }
        l.finish().unwrap();
        settle(&s);
        check(&s, &format!("bulk, seed {seed}"));
        let none = || Value::Absent;
        s.commit_wait(vec![rec("messageDelete", vec![Value::Id(BEFORE), none(), none(), Value::Time(0)])]).unwrap();
        for i in 0..100 {
            let _ = s.commit_wait(w.change());
            if i % 20 == 19 {
                settle(&s);
                check(&s, &format!("after a bulk load, seed {seed}, step {i}"));
            }
        }
        drop(s);
        fs::remove_dir_all(&dir).unwrap();
    }
}

#[test]
fn a_character_may_speak_elsewhere_during_a_bulk_load() {
    let dir = temp_dir("bulkmeanwhile");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    s.commit_wait(characters_and_histories()).unwrap();
    let mut l = s.loader().unwrap();
    l.add(vec![say(1, None, 50, Speaker::Character(1), false, None)]).unwrap();
    s.commit_wait(vec![say(2, None, 51, Speaker::Character(1), false, None)]).unwrap();
    l.finish().unwrap();
    check(&s, "after the load");
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

/// What tabs show: where they are, what is back and forward, and the lists, without activities.
fn shown(s: &Store) -> Vec<String> {
    s.derived(|v| {
        let mut out = Vec::new();
        for session in 1..=3 {
            let step = |back| -> StoreResult<_> { Ok(sessions::step_target(v, session, back)?.map(|(_, t)| t)) };
            let now = sessions::session_pointer(v, session)?;
            out.push(format!("{session}: {now:?}, back {:?}, forward {:?}", step(true)?, step(false)?));
            for t in CHATS {
                out.push(format!("{session} in {t}: {:?}", sessions::session_in_tree(v, session, t)?));
            }
        }
        for t in CHATS {
            for row in recent_history::listed(v, t, None, usize::MAX, false)? {
                let row = match row {
                    Listed::Tip(Entry::At { at, .. }) => format!("tab at {at}"),
                    Listed::Tip(Entry::Group { split, latest, leaves, .. }) => {
                        format!("{leaves} from {split:?}, latest {latest}")
                    }
                    Listed::Bookmark { bookmark, at, .. } => format!("bookmark {bookmark} at {at:?}"),
                };
                out.push(format!("{t}: {row}"));
            }
        }
        for c in CHARACTERS {
            let mut chats: Vec<_> = who::lines(v, c, None, 1000)?.iter().map(|l| (l.history, l.at)).collect();
            out.push(format!("{c}: {:?}", chats.iter().map(|c| c.0).collect::<Vec<_>>()));
            // A move that made a leaf gave it the activity of the tab.
            chats.sort_unstable();
            out.push(format!("{c}: {chats:?}"));
        }
        Ok(out)
    })
    .unwrap()
}

/// The numbers in the keys and values of a structure.
fn rows(v: &View, structure: u64) -> StoreResult<Vec<(Vec<u64>, Vec<u64>)>> {
    let p = key::of(structure);
    let all = v.scan(&p, &key::prefix_end(&p), usize::MAX)?;
    Ok(all
        .iter()
        .map(|(k, b)| {
            let (mut ids, mut numbers) = (Vec::new(), Vec::new());
            let mut at = p.len();
            while at < k.len() {
                ids.push(get_u64(k, &mut at).unwrap());
            }
            at = 0;
            while at < b.len() {
                numbers.push(get_uvarint(b, &mut at).unwrap());
            }
            (ids, numbers)
        })
        .collect())
}

/// The records that put the tabs, leaves and bookmarks of `s` in a store with the same messages.
fn placing(s: &Store) -> Vec<Record> {
    let uncode = |c: u64| opt(c.checked_sub(1));
    s.derived(|v| {
        let mut out = Vec::new();
        for session in 1..=3 {
            for (_, target, _) in sessions::history(v, session, 0, usize::MAX)? {
                let (tree, m) = match target {
                    sessions::Target::Message(m) => (sessions::tree_of(v, m)?, Some(m)),
                    sessions::Target::Root(t) => (t, None),
                };
                out.push(rec("sessionStep", vec![Value::Id(session), Value::Id(tree), opt(m)]));
            }
        }
        let mut by_activity: BTreeMap<(u64, bool), Record> = BTreeMap::new();
        for (k, b) in rows(v, recent_history::LEAF)? {
            by_activity.insert((b[2], false), rec("leaf", vec![Value::Id(k[0]), uncode(b[1])]));
        }
        for (k, b) in rows(v, recent_history::BOOKMARK_ENTRY)? {
            by_activity.insert((b[1], true), bookmark(k[0], chat::bookmark_at(v, k[0])?.unwrap()));
        }
        let mut latest: BTreeMap<u64, u64> = BTreeMap::new();
        for (k, b) in rows(v, recent_history::LEAF_AT)? {
            let (session, tree, at, activity) = (k[0], k[1], b[0], b[1]);
            let values = vec![Value::Id(session), Value::Id(1), Value::Id(tree), uncode(at), Value::Time(0), Value::Absent];
            by_activity.insert((activity, true), rec("sessionPlace", values));
            let l = latest.entry(session).or_default();
            *l = activity.max(*l);
        }
        for (session, activity) in latest {
            let cursor = sessions::cursor(v, session)?.unwrap();
            let step = sessions::history(v, session, 0, usize::MAX)?.iter().filter(|(n, ..)| *n <= cursor).count();
            by_activity.get_mut(&(activity, true)).unwrap().values[5] = Value::UInt(step as u64);
        }
        out.extend(by_activity.into_values());
        Ok(out)
    })
    .unwrap()
}

/// Makes changes in `s` that move tabs about, and returns them.
fn move_about(s: &Store, seed: u64, changes: usize) -> Vec<Record> {
    s.commit_wait(characters_and_histories()).unwrap();
    let mut w = Changes::new(seed);
    let mut written = Vec::new();
    for _ in 0..changes {
        let changes = w.change();
        let kept = ["messageAppend", "pointerMove", "positionCreate", "stateChange"];
        if changes.iter().all(|r| kept.contains(&r.kind.name)) && s.commit_wait(changes.clone()).is_ok() {
            written.extend(changes);
        }
    }
    written
}

#[test]
fn placing_survives_faults() {
    let commits = |seed: u64| {
        let dir = temp_dir("placefrom");
        let from = Store::open_in(&dir, SMALL, pool()).unwrap();
        let written = move_about(&from, seed + 70, 80);
        let mut out = vec![characters_and_histories()];
        out.extend(by_history(written).into_values());
        out.extend(placing(&from).chunks(4).map(<[Record]>::to_vec));
        drop(from);
        fs::remove_dir_all(&dir).unwrap();
        out
    };
    check_faults("placefault", commits, super::bin_tests::entries, check);
}

#[test]
fn placed_tabs_and_leaves_are_where_moves_left_them() {
    for seed in 0..10 {
        let dirs = [temp_dir("placing"), temp_dir("placed")];
        let [from, to] = [0, 1].map(|i| Store::open_in(&dirs[i], SMALL, pool()).unwrap());
        let written = move_about(&from, seed + 30, 250);
        to.commit_wait(characters_and_histories()).unwrap();
        for records in by_history(written).into_values() {
            to.commit_wait(records).unwrap();
        }
        to.commit_wait(placing(&from)).unwrap();
        settle(&from);
        settle(&to);
        assert_eq!(shown(&to), shown(&from), "seed {seed}");
        check(&to, &format!("placed, seed {seed}"));
        drop((from, to));
        for d in dirs {
            fs::remove_dir_all(d).unwrap();
        }
    }
}
