use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;

use super::bin::{self, Thing};
use super::chat;
use super::chat_query::Js;
use super::kinds::{key, parse_loc};
use super::library::{self, CHARACTER, HISTORY, NAME, TAG};
use super::order::{self, List};
use super::{hidden_lines, prune, sessions, stats};
use super::*;
use crate::keyspace::val::get_u64;
use crate::log::format::{Value, kind_by_name};

pub(super) fn temp_dir(name: &str) -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    let dir = st_test_run_root::run_root().join(format!(
        "st-engine-bin-{}-{name}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&dir);
    dir
}

pub(super) const SMALL: StoreConfig = StoreConfig {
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

pub(super) fn pool() -> Arc<Pool> {
    Pool::new(16 << 10, 64 << 10, 4, 1, 2, 2)
}

pub(super) fn rec(kind: &str, values: Vec<Value>) -> Record {
    Record::new(kind_by_name(kind).unwrap(), values).unwrap()
}

pub(super) fn opt(v: Option<u64>) -> Value {
    v.map_or(Value::Absent, Value::Id)
}

pub(super) fn create(e: u64, kind: u64, k: &str) -> Record {
    let k = Value::Text(k.as_bytes().to_vec());
    rec("entityCreate", vec![Value::Id(e), Value::UInt(kind), k, Value::F64(e as f64)])
}

pub(super) fn named(e: u64, name: &str) -> Record {
    rec(
        "textValue",
        vec![
            Value::Sel(0, e),
            Value::Field(FieldRef::Code(NAME)),
            Value::Text(name.as_bytes().to_vec()),
            Value::Absent,
            Value::Absent,
        ],
    )
}

fn tag(e: u64, t: u64, on: bool) -> Record {
    rec("tagAssign", vec![Value::Id(e), Value::Id(t), Value::Bit(on)])
}

pub(super) fn append(m: u64, parent: Option<u64>, history: u64, speaker: u64, user: bool, session: Option<u64>) -> Record {
    rec(
        "messageAppend",
        vec![
            Value::Id(m),
            opt(parent),
            Value::Id(history),
            Value::Id(speaker),
            Value::Absent,
            Value::Time(1000 + m as i64),
            Value::Text(format!("word{} common text", m % 7).into_bytes()),
            Value::UInt(u64::from(user) << chat::FLAG_IS_USER),
            opt(session),
            Value::Id(1),
            Value::Absent,
        ],
    )
}

fn thing(t: Thing) -> Value {
    match t {
        Thing::Entity(e) => Value::Sel(0, e),
        Thing::Line(m) => Value::Sel(1, m),
    }
}

pub(super) fn binned(t: Thing, with: Option<Thing>, time: i64) -> Record {
    let with = with.map_or(Value::Absent, thing);
    rec("binned", vec![thing(t), with, Value::Time(time), Value::Absent, Value::Absent])
}

pub(super) fn restored(t: Thing) -> Record {
    rec("binRestored", vec![thing(t)])
}

pub(super) fn emptied(t: Thing) -> Record {
    rec("binEmptied", vec![thing(t), Value::Time(5000)])
}

pub(super) fn bookmark(b: u64, at: u64) -> Record {
    rec(
        "positionCreate",
        vec![Value::Id(b), Value::UInt(chat::PINNED), Value::Id(1), Value::Id(1), Value::Id(at)],
    )
}

pub(super) fn actors() -> Vec<Record> {
    let mut out: Vec<Record> = (1..=3)
        .map(|s| {
            let k = Value::Bytes(format!("s{s}").into_bytes());
            rec("keyMap", vec![Value::Sel(chat::KEYED_SESSION, s), k])
        })
        .collect();
    out.push(rec("keyMap", vec![Value::Sel(chat::KEYED_USER, 1), Value::Bytes(b"u".to_vec())]));
    out
}

/// Waits for the background work, and fails with what is left of it if it doesn't end.
pub(super) fn settle(s: &Store) {
    const LONGEST: std::time::Duration = std::time::Duration::from_secs(60);
    let pending = || {
        s.derived(|v| {
            Ok([
                ("hiding and restoring", hidden_lines::any_pending(v)?),
                ("deleting lines", prune::any_pending(v)?),
                ("depths", sessions::any_pending(v)?),
                ("erasing histories of edits", history::any_purge_pending(v)?),
                ("erasing lorebooks", places::any_erasing(v)?),
            ]
            .into_iter()
            .filter_map(|(what, pending)| pending.then_some(what))
            .collect::<Vec<_>>())
        })
        .unwrap()
    };
    s.inner.kick(Queue::Clearing);
    s.inner.kick(Queue::Depths);
    let started = std::time::Instant::now();
    loop {
        let left = pending();
        assert_eq!(s.failed_steps(), [], "of {left:?}");
        if left.is_empty() {
            return;
        }
        if started.elapsed() > LONGEST {
            let entries = |structure: u64| {
                let p = key::of(structure);
                s.scan(&p, &key::prefix_end(&p), 20).unwrap()
            };
            let waiting = [hidden_lines::HIDE_STEP, prune::PRUNE, sessions::DEPTH_PENDING].map(entries);
            let next = s.derive_now(|v, o| {
                let p = &mut Default::default();
                let _ = prune::step(v, o, p)? || hidden_lines::step(v, o, p)? || sessions::depth_step(v, o, p)?;
                Ok(())
            });
            panic!("background work never ends: {left:?}; hide steps, prunes and depths {waiting:?}; another step: {next:?}");
        }
        s.inner.ks.pool().exec.pause(std::time::Duration::from_millis(1));
    }
}

/// Keeps the background work of hiding, deleting and depths from running, or lets it go on. `settle` starts it again.
pub(super) fn hold_background(s: &Store, hold: bool) {
    for queue in [Queue::Clearing, Queue::Depths] {
        s.inner.background.pause(queue, hold);
        while hold && s.inner.background.is_running(queue) {
            s.inner.ks.pool().exec.pause(std::time::Duration::from_millis(1));
        }
    }
}

/// Every derived entry, except those that say when something last changed, what the log no longer needs, where tabs are and were,
/// which chats a character has, or which random slot an entity has.
pub(super) fn entries(s: &Store) -> BTreeMap<Vec<u8>, Vec<u8>> {
    const LEFT_OUT: [u64; 15] = [
        key::CLEAN,
        key::DEAD,
        key::RAND,
        key::RESIDE,
        key::VERSION,
        key::ENTITY_CHANGE,
        key::ENTITY_TAGS_CHANGED,
        key::ENTITY_TAG_CHANGE,
        key::MESSAGE_PARENT,
        sessions::SESSION_PTR,
        sessions::SESSIONS_AT,
        sessions::SESSION_TREE,
        sessions::USER_TREE,
        sessions::REMEMBERED_AT,
        sessions::PTR_IN_TREE,
    ];
    let skip: BTreeSet<u64> = LEFT_OUT
        .into_iter()
        .chain([sessions::REMEMBERED_IN, who::LISTED, who::LINES])
        .chain(super::recent_history::LEAF_AT..=super::recent_history::LEAF_ALL)
        .collect();
    let end = vec![0xff; 12];
    s.scan(&[], &end, usize::MAX)
        .unwrap()
        .into_iter()
        .filter(|(k, _)| !skip.contains(&get_u64(k, &mut 0).unwrap()))
        .map(|(k, v)| {
            let slotted = matches!(get_u64(&k, &mut 0), Some(key::MEMBER | key::ENTITY));
            let v = if slotted { library::uvarint(library::parse_host(&v).unwrap().0.pos) } else { v };
            (k, v)
        })
        .filter(|(_, v)| crate::keyspace::val::counter_value(v) != Some(0) || v.is_empty())
        .collect()
}

pub(super) fn assert_same(before: &BTreeMap<Vec<u8>, Vec<u8>>, after: &BTreeMap<Vec<u8>, Vec<u8>>, when: &str) {
    let mut wrong = Vec::new();
    for k in before.keys().chain(after.keys()).collect::<BTreeSet<_>>() {
        if before.get(k) != after.get(k) {
            let mut at = 0;
            let s = get_u64(k, &mut at).unwrap();
            wrong.push(format!("{s} {:?}: {:?} is now {:?}", &k[at..], before.get(k), after.get(k)));
        }
    }
    assert!(wrong.is_empty(), "{when}: {} entries differ:\n{}", wrong.len(), wrong[..wrong.len().min(20)].join("\n"));
}

pub(super) struct Rng(pub(super) u64);

impl Rng {
    pub(super) fn below(&mut self, n: u64) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        (z ^ (z >> 31)) % n
    }
}

pub(super) const TREE: u64 = 50;

/// Characters 1 to 3, tags 10 and 11, and history 50 with `n` messages.
pub(super) fn library() -> Vec<Record> {
    let mut out = actors();
    out.extend([create(10, TAG, "a"), create(11, TAG, "b")]);
    for c in 1..=3 {
        out.extend([create(c, CHARACTER, &format!("c{c}.png")), named(c, &format!("Name {c}"))]);
    }
    out.extend([tag(1, 10, true), tag(1, 11, true), tag(2, 10, true)]);
    out.extend([create(TREE, HISTORY, "h"), named(TREE, "Chat")]);
    out
}

fn js_count(j: &Js) -> usize {
    match j {
        Js::Arr(a) => a.len(),
        _ => panic!("not a list: {j:?}"),
    }
}

#[test]
fn a_character_vanishes_and_comes_back_the_same() {
    let dir = temp_dir("character");
    let s = Store::open_in(&dir, StoreConfig::default(), pool()).unwrap();
    s.commit_wait(library()).unwrap();
    let before = entries(&s);
    s.commit_wait(vec![binned(Thing::Entity(1), None, 7)]).unwrap();
    s.derived(|v| {
        assert!(bin::is_hidden(v, 1)?);
        assert_eq!(library::entity_by_key(v, CHARACTER, b"c1.png")?, None);
        assert_eq!(library::counter(v, &key::id(key::MEMBER_COUNT, 10))?, 1);
        assert_eq!(library::counter(v, &key::id(key::MEMBER_COUNT, 11))?, 0);
        assert_eq!(library::counter(v, &library::count_key(&library::Scope::All, library::Listed::Character, false))?, 2);
        assert!(super::library_query::entity(v, 1)?.unwrap().binned);
        assert_eq!(super::library_query::entity(v, 1)?.unwrap().tags, vec![10, 11]);
        assert!(!super::tags::unused(v, 11)?);
        assert_eq!(js_count(&bin::page(v, None, 10)?), 1);
        Ok(())
    })
    .unwrap();
    assert!(s.commit_wait(vec![binned(Thing::Entity(1), None, 8)]).is_err());
    s.commit_wait(vec![restored(Thing::Entity(1))]).unwrap();
    assert_same(&before, &entries(&s), "after restoring");
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn writes_to_a_hidden_character_count_once_it_is_back() {
    let dir = temp_dir("writes");
    let open = |changes: &dyn Fn(&Store)| {
        let s = Store::open_in(&dir, StoreConfig::default(), pool()).unwrap();
        s.commit_wait(library()).unwrap();
        changes(&s);
        let found = entries(&s);
        drop(s);
        fs::remove_dir_all(&dir).unwrap();
        found
    };
    let change = || {
        vec![
            named(1, "Other"),
            tag(1, 10, false),
            tag(1, 11, true),
            rec("fav", vec![Value::Id(1), Value::Bit(true)]),
            rec(
                "entityUpdate",
                vec![Value::Id(1), Value::UInt(CHARACTER), Value::Text(b"new.png".to_vec()), Value::F64(9.0)],
            ),
        ]
    };
    let located = |all: BTreeMap<Vec<u8>, Vec<u8>>| -> BTreeSet<Vec<u8>> { all.into_keys().collect() };
    let direct = open(&|s| {
        s.commit_wait(change()).unwrap();
    });
    let hidden = open(&|s| {
        s.commit_wait(vec![binned(Thing::Entity(1), None, 7)]).unwrap();
        s.commit_wait(change()).unwrap();
        s.commit_wait(vec![create(4, CHARACTER, "c1.png")]).unwrap();
        s.commit_wait(vec![restored(Thing::Entity(1))]).unwrap();
        s.commit_wait(vec![rec("entityDelete", vec![Value::Id(4)])]).unwrap();
    });
    let (direct, hidden) = (located(direct), located(hidden));
    let next = key::of(key::NEXT_ENTITY);
    assert_eq!(
        direct.symmetric_difference(&hidden).filter(|k| **k != next).collect::<Vec<_>>(),
        Vec::<&Vec<u8>>::new()
    );
}

#[test]
fn a_taken_key_refuses_the_restore_until_it_is_changed() {
    let dir = temp_dir("key");
    let s = Store::open_in(&dir, StoreConfig::default(), pool()).unwrap();
    s.commit_wait(library()).unwrap();
    s.commit_wait(vec![binned(Thing::Entity(1), None, 7), create(4, CHARACTER, "c1.png")]).unwrap();
    assert!(s.commit_wait(vec![restored(Thing::Entity(1))]).is_err());
    let rekey = rec(
        "entityUpdate",
        vec![Value::Id(1), Value::UInt(CHARACTER), Value::Text(b"c1b.png".to_vec()), Value::F64(1.0)],
    );
    s.commit_wait(vec![rekey, restored(Thing::Entity(1))]).unwrap();
    s.derived(|v| {
        assert_eq!(library::entity_by_key(v, CHARACTER, b"c1b.png")?, Some(1));
        assert_eq!(library::entity_by_key(v, CHARACTER, b"c1.png")?, Some(4));
        Ok(())
    })
    .unwrap();
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

/// The lists of the history as a slow reading of `all` (every list as it was, in order) finds them.
fn check_lines(s: &Store, all: &BTreeMap<Option<u64>, Vec<u64>>, hidden: &BTreeSet<u64>, when: &str) {
    s.derived(|v| {
        let (mut words, mut users, mut size) = (0, 0, 0);
        let mut stack = vec![None];
        while let Some(p) = stack.pop() {
            let want: Vec<u64> = all.get(&p).into_iter().flatten().copied().filter(|m| !hidden.contains(m)).collect();
            let list = p.map_or(List::roots(TREE, 0), List::children);
            assert_eq!(order::all(v, list)?, want, "{when}: replies to {p:?}");
            for m in want {
                assert!(!prune::doomed(v, TREE, m)?, "{when}: {m}");
                users += i64::from(m % 2 == 0);
                words += i64::from(m % 2 == 0) * 3;
                size += 17;
                stack.push(Some(m));
            }
        }
        for h in hidden {
            assert!(prune::doomed(v, TREE, *h)?, "{when}: {h} isn't hidden");
        }
        let st = stats::total_stats(v)?;
        assert_eq!(st.counters[stats::USER_MSGS as usize], users, "{when}");
        assert_eq!(st.counters[stats::USER_WORDS as usize], words, "{when}");
        assert_eq!(st.counters[stats::SIZE as usize], size, "{when}");
        Ok(())
    })
    .unwrap();
}

#[test]
fn lines_come_back_in_place_in_any_order() {
    for seed in 0..25 {
        let mut rng = Rng(seed);
        let dir = temp_dir("lines");
        let s = Store::open_in(&dir, StoreConfig::default(), pool()).unwrap();
        s.commit_wait(library()).unwrap();
        let mut all: BTreeMap<Option<u64>, Vec<u64>> = BTreeMap::new();
        let mut parents = BTreeMap::new();
        let n = 40;
        for m in 1..=n {
            let parent = (m > 3).then(|| 1 + rng.below(m - 1));
            all.entry(parent).or_default().push(m);
            parents.insert(m, parent);
            let session = (rng.below(3) == 0).then(|| 1 + rng.below(3));
            s.commit_wait(vec![append(m, parent, TREE, 1, m % 2 == 0, session)]).unwrap();
            if rng.below(5) == 0 {
                s.commit_wait(vec![bookmark(100 + m, m)]).unwrap();
            }
        }
        settle(&s);
        let before = entries(&s);
        let mut lines: Vec<u64> = Vec::new();
        for i in 0..60 {
            let outer = |m: u64, lines: &[u64]| {
                let mut cur = parents[&m];
                while let Some(p) = cur {
                    if lines.contains(&p) {
                        return true;
                    }
                    cur = parents[&p];
                }
                false
            };
            let when = format!("seed {seed}, step {i}");
            if rng.below(2) == 0 {
                let m = 1 + rng.below(n);
                let refused = lines.contains(&m) || outer(m, &lines);
                let r = s.commit_wait(vec![binned(Thing::Line(m), None, i)]);
                assert_eq!(r.is_err(), refused, "{when}: hiding {m}: {r:?}");
                if !refused {
                    lines.push(m);
                }
            } else if !lines.is_empty() {
                let at = rng.below(lines.len() as u64) as usize;
                let m = lines[at];
                let refused = outer(m, &lines);
                let r = s.commit_wait(vec![restored(Thing::Line(m))]);
                assert_eq!(r.is_err(), refused, "{when}: restoring {m}: {r:?}");
                if !refused {
                    lines.remove(at);
                }
            }
            if rng.below(3) == 0 {
                settle(&s);
                let hidden = (1..=n).filter(|m| lines.contains(m) || outer(*m, &lines)).collect();
                check_lines(&s, &all, &hidden, &when);
            }
        }
        while let Some(m) = lines.pop() {
            if s.commit_wait(vec![restored(Thing::Line(m))]).is_err() {
                lines.insert(0, m);
            }
        }
        settle(&s);
        check_lines(&s, &all, &BTreeSet::new(), &format!("seed {seed}, all back"));
        assert_same(&before, &entries(&s), &format!("seed {seed}, all back"));
        drop(s);
        fs::remove_dir_all(&dir).unwrap();
    }
}

#[test]
fn a_history_goes_with_its_character_and_comes_back_with_it() {
    let dir = temp_dir("history");
    let s = Store::open_in(&dir, StoreConfig::default(), pool()).unwrap();
    s.commit_wait(library()).unwrap();
    for m in 1..=600 {
        let parent = (m > 2).then(|| m - 1 - m % 2);
        s.commit_wait(vec![append(m, parent, TREE, 1, m % 2 == 0, (m % 50 == 0).then_some(1 + m / 50 % 3))]).unwrap();
    }
    s.commit_wait(vec![bookmark(900, 300)]).unwrap();
    settle(&s);
    let before = entries(&s);
    let (who, chat) = (Thing::Entity(1), Thing::Entity(TREE));
    s.commit_wait(vec![binned(who, None, 7), binned(chat, Some(who), 7)]).unwrap();
    s.derived(|v| {
        assert!(prune::doomed(v, TREE, 5)?);
        Ok(())
    })
    .unwrap();
    assert!(s.commit_wait(vec![append(700, Some(5), TREE, 1, false, None)]).is_err());
    settle(&s);
    s.derived(|v| {
        assert_eq!(stats::total_stats(v)?.counters, [0; stats::COUNTERS]);
        assert_eq!(js_count(&bin::contents(v, who, None, 10)?), 1);
        let Js::Arr(items) = bin::page(v, None, 10)? else { panic!() };
        let Js::Obj(item) = &items[0] else { panic!() };
        let bytes = item.iter().find(|(k, _)| *k == "bytes").unwrap();
        assert!(matches!(bytes.1, Js::Num(n) if n > 600.0 * 17.0), "{bytes:?}");
        Ok(())
    })
    .unwrap();
    s.commit_wait(vec![restored(who)]).unwrap();
    settle(&s);
    assert_same(&before, &entries(&s), "after restoring");

    s.commit_wait(vec![binned(who, None, 8), binned(chat, Some(who), 8)]).unwrap();
    s.commit_wait(vec![emptied(who)]).unwrap();
    settle(&s);
    let left = entries(&s);
    let of_messages = [key::MESSAGE, key::MSG_TEXT, stats::OWNER_TIME, sessions::DEPTH, bin::HIDDEN, bin::BIN_ITEM]
        .into_iter()
        .chain([hidden_lines::HIDDEN_MESSAGE, hidden_lines::HIDE_STEP, prune::PRUNE_TREE, key::POSITION])
        .chain([sessions::PTR_IN_TREE, sessions::REMEMBERED_IN, sessions::SESSION_TREE, sessions::USER_TREE])
        .chain([sessions::SESSION_PTR, sessions::TREE_ACTIVITY, sessions::TREE_ACTIVITY_AT])
        .chain(super::recent_history::LEAF_AT..=super::recent_history::LEAF_ALL);
    for structure in of_messages {
        let p = key::of(structure);
        assert_eq!(left.keys().filter(|k| k.starts_with(&p)).count(), 0, "structure {structure}");
    }
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_message_in_the_bin_is_read_only_when_asked_for() {
    let dir = temp_dir("read");
    let s = Store::open_in(&dir, StoreConfig::default(), pool()).unwrap();
    s.commit_wait(library()).unwrap();
    for m in 1..=3 {
        s.commit_wait(vec![append(m, (m > 1).then(|| m - 1), TREE, 1, false, None)]).unwrap();
    }
    s.commit_wait(vec![binned(Thing::Line(2), None, 1)]).unwrap();
    let there = |binned| {
        let Js::Arr(got) = s.derived(|v| super::chat_query::messages_with(v, &[1, 2, 3, 4], binned)).unwrap() else {
            panic!("a list")
        };
        got.iter().map(|m| matches!(m, Js::Obj(_))).collect::<Vec<_>>()
    };
    assert_eq!(there(false), [true, false, false, false]);
    assert_eq!(there(true), [true, true, true, false]);
    s.commit_wait(vec![emptied(Thing::Line(2))]).unwrap();
    assert_eq!(there(true), [true, false, false, false]);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn lines_in_the_bin_are_found_by_what_they_were_right_below() {
    let dir = temp_dir("below");
    let s = Store::open_in(&dir, StoreConfig::default(), pool()).unwrap();
    s.commit_wait(library()).unwrap();
    for (m, p) in [(1, None), (2, Some(1)), (3, Some(1)), (4, Some(1)), (5, Some(2)), (6, Some(5))] {
        s.commit_wait(vec![append(m, p, TREE, 1, false, None)]).unwrap();
    }
    let below = |m| s.derived(|v| hidden_lines::below(v, m)).unwrap().into_iter().collect::<BTreeSet<_>>();
    let (first, second, inner) = (Thing::Line(3), Thing::Line(4), Thing::Line(6));
    s.commit_wait(vec![binned(first, None, 1), binned(second, Some(first), 1)]).unwrap();
    s.commit_wait(vec![binned(inner, None, 2)]).unwrap();
    assert_eq!([below(1), below(2), below(5)], [[3, 4].into(), [].into(), [6].into()]);
    let under = |m, p| rec("messageParent", vec![Value::Id(m), Value::Id(p), Value::Absent, Value::Absent]);
    s.commit_wait(vec![under(6, 2)]).unwrap();
    assert_eq!([below(2), below(5)], [[6].into(), [].into()]);
    s.commit_wait(vec![restored(first)]).unwrap();
    assert_eq!(below(1), [].into());
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

fn moved_to(s: u64, m: u64) -> Record {
    rec("pointerMove", vec![Value::Id(s), Value::Id(1), Value::Id(m)])
}

/// Where session `s` is, and whether that history is in the bin.
fn place(store: &Store, s: u64) -> (Option<(u64, Option<u64>)>, bool) {
    let Js::Arr(got) = store.derived(|v| super::chat_query::sessions(v, &[s])).unwrap() else { panic!("a list") };
    let Js::Obj(o) = &got[0] else { panic!("a session") };
    let binned = o.iter().any(|(k, v)| *k == "binned" && matches!(v, Js::Bool(true)));
    (store.derived(|v| sessions::session_pointer(v, s)).unwrap(), binned)
}

#[test]
fn a_fork_of_a_tab_in_a_binned_history_is_there_with_it() {
    let fork = |len: u64, at: u64| {
        rec("sessionFork", vec![Value::Id(3), Value::Id(1), Value::Id(1), Value::UInt(len), Value::UInt(at), Value::Time(9)])
    };
    let other = TREE + 1;
    // Settled before the fork or not
    for settled in [true, false] {
        // The line of the last message is deleted before the history or not
        for line in [false, true] {
            let dir = temp_dir("fork");
            let s = Store::open_in(&dir, StoreConfig::default(), pool()).unwrap();
            s.commit_wait(library()).unwrap();
            s.commit_wait(vec![create(other, HISTORY, "other"), append(10, None, other, 1, false, None)]).unwrap();
            s.commit_wait((1..=3).map(|m| append(m, (m > 1).then(|| m - 1), TREE, 1, false, None)).collect()).unwrap();
            for m in [10, 2, 3] {
                s.commit_wait(vec![moved_to(1, m)]).unwrap();
            }
            settle(&s);
            hold_background(&s, !settled);
            if line {
                s.commit_wait(vec![binned(Thing::Line(3), None, 1)]).unwrap();
            }
            let chat = Thing::Entity(TREE);
            s.commit_wait(vec![binned(chat, None, 2)]).unwrap();
            if settled {
                settle(&s);
            }
            let at = Some((TREE, Some(if line { 2 } else { 3 })));
            assert_eq!(place(&s, 1), (at, true));
            s.commit_wait(vec![fork(3, 3)]).unwrap();
            assert_eq!(place(&s, 3), (at, true), "settled {settled}, line {line}");
            hold_background(&s, false);
            settle(&s);
            check_tips(&s, "in the bin");
            s.commit_wait(vec![restored(chat)]).unwrap();
            settle(&s);
            check_tips(&s, "restored");
            assert_eq!(place(&s, 3), (at, false));
            let tabs = |v: &View| Ok(v.get(&key::id(super::recent_history::AT_ENTRY, at.unwrap().1.unwrap()))?.is_some());
            assert!(s.derived(tabs).unwrap());
            let step = |s: &Store| s.derived(|v| sessions::step_target(v, 3, true)).unwrap().map(|(n, _)| n);
            assert_eq!(step(&s), Some(if line { 1 } else { 2 }));
            drop(s);
            fs::remove_dir_all(&dir).unwrap();
        }
    }
}

#[test]
fn a_fork_from_another_history_than_the_binned_one_is_where_that_step_was() {
    let dir = temp_dir("fork-other");
    let s = Store::open_in(&dir, StoreConfig::default(), pool()).unwrap();
    s.commit_wait(library()).unwrap();
    let other = TREE + 1;
    s.commit_wait(vec![create(other, HISTORY, "other"), append(10, None, other, 1, false, None), append(1, None, TREE, 1, false, None)]).unwrap();
    for m in [1, 10] {
        s.commit_wait(vec![moved_to(1, m)]).unwrap();
    }
    s.commit_wait(vec![binned(Thing::Entity(TREE), None, 1)]).unwrap();
    let fork = |f, at| rec("sessionFork", vec![Value::Id(f), Value::Id(1), Value::Id(1), Value::UInt(2), Value::UInt(at), Value::Time(9)]);
    s.commit_wait(vec![fork(2, 2), fork(3, 1)]).unwrap();
    assert_eq!(place(&s, 2), (Some((other, Some(10))), false));
    assert_eq!(place(&s, 3), (Some((TREE, Some(1))), true));
    settle(&s);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn emptying_refuses_to_take_other_items_along() {
    let dir = temp_dir("inside");
    let s = Store::open_in(&dir, StoreConfig::default(), pool()).unwrap();
    s.commit_wait(library()).unwrap();
    for m in 1..=6 {
        s.commit_wait(vec![append(m, (m > 1).then(|| m - 1), TREE, 1, false, None)]).unwrap();
    }
    s.commit_wait(vec![binned(Thing::Line(5), None, 1)]).unwrap();
    s.commit_wait(vec![binned(Thing::Line(3), None, 2)]).unwrap();
    assert!(s.commit_wait(vec![restored(Thing::Line(5))]).is_err());
    assert!(s.commit_wait(vec![emptied(Thing::Line(3))]).is_err());
    s.commit_wait(vec![emptied(Thing::Line(5)), emptied(Thing::Line(3))]).unwrap();
    settle(&s);
    s.derived(|v| {
        for m in 1..=6 {
            assert_eq!(chat::message_loc(v, m)?.is_some(), m < 3, "{m}");
        }
        assert_eq!(js_count(&bin::page(v, None, 10)?), 0);
        Ok(())
    })
    .unwrap();
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_hidden_line_moves_up_when_the_message_above_it_is_deleted() {
    let dir = temp_dir("up");
    let s = Store::open_in(&dir, StoreConfig::default(), pool()).unwrap();
    s.commit_wait(library()).unwrap();
    for (m, p) in [(1, None), (2, Some(1)), (3, Some(2)), (4, Some(3)), (5, Some(1))] {
        s.commit_wait(vec![append(m, p, TREE, 1, false, None)]).unwrap();
    }
    s.commit_wait(vec![binned(Thing::Line(3), None, 1)]).unwrap();
    let delete = rec("messageDelete", vec![Value::Id(2), Value::Absent, Value::Absent, Value::Time(9)]);
    s.commit_wait(vec![delete]).unwrap();
    s.commit_wait(vec![restored(Thing::Line(3))]).unwrap();
    settle(&s);
    s.derived(|v| {
        assert_eq!(order::all(v, List::children(1))?, vec![3, 5]);
        assert_eq!(sessions::depth(v, 4)?, Some(3));
        assert_eq!(stats::total_stats(v)?.counters[stats::SIZE as usize], 4 * 17);
        Ok(())
    })
    .unwrap();
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn the_bin_survives_cleaning_and_reopening() {
    let dir = temp_dir("clean");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    s.commit_wait(library()).unwrap();
    for m in 1..=60 {
        s.commit_wait(vec![append(m, (m > 1).then(|| m - 1), TREE, 1, false, None)]).unwrap();
    }
    s.commit_wait(vec![
        binned(Thing::Line(30), None, 1),
        binned(Thing::Entity(2), Some(Thing::Line(30)), 1),
    ])
    .unwrap();
    for i in 0..300 {
        s.commit_wait(vec![named(3, &format!("Name {i}"))]).unwrap();
    }
    settle(&s);
    s.clean().unwrap();
    drop(s);
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    s.commit_wait(vec![restored(Thing::Line(30))]).unwrap();
    settle(&s);
    s.derived(|v| {
        assert_eq!(order::all(v, List::children(29))?, vec![30]);
        assert_eq!(library::tags_of(v, 2)?, vec![10]);
        let host = v.get(&key::ids(key::MEMBER, 10, 2))?.unwrap();
        let at = library::parse_host(&host)?.0;
        assert_eq!(v.record(at.pos)?.0, tag(2, 10, true));
        let l = parse_loc(&v.get(&key::id(key::HASH, 1))?.unwrap_or(vec![0, 0]))?;
        assert_eq!(l.pos, 0);
        assert_eq!(stats::total_stats(v)?.counters[stats::SIZE as usize], 60 * 17);
        Ok(())
    })
    .unwrap();
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

/// Commits of messages, lines and histories going to the bin, coming back and leaving for good; all are accepted.
fn bin_commits(seed: u64) -> Vec<Vec<Record>> {
    let mut rng = Rng(seed);
    let mut out = vec![library()];
    let (who, chat) = (Thing::Entity(1), Thing::Entity(TREE));
    let mut next = 1;
    let mut parents: BTreeMap<u64, Option<u64>> = BTreeMap::new();
    for round in 0..3 {
        let mut grown = Vec::new();
        for _ in 0..12 {
            let kept: Vec<u64> = parents.keys().copied().collect();
            let parent = (kept.len() > 2).then(|| kept[rng.below(kept.len() as u64) as usize]);
            grown.push(append(next, parent, TREE, 1, next % 2 == 0, Some(1 + rng.below(3))));
            if next % 5 == 0 {
                grown.push(bookmark(100 + next, next));
            }
            parents.insert(next, parent);
            next += 1;
        }
        out.push(grown);
        let kept: Vec<u64> = parents.keys().copied().collect();
        let at = |rng: &mut Rng| kept[rng.below(kept.len() as u64) as usize];
        let line = at(&mut rng);
        out.push(vec![binned(Thing::Line(line), None, round)]);
        out.push(vec![restored(Thing::Line(line))]);
        out.push(vec![binned(who, None, round), binned(chat, Some(who), round)]);
        out.push(vec![restored(who)]);
        let line = at(&mut rng);
        out.push(vec![binned(Thing::Line(line), None, round)]);
        out.push(vec![emptied(Thing::Line(line))]);
        let mut gone = BTreeSet::from([line]);
        parents.retain(|m, p| {
            let goes = *m == line || p.is_some_and(|p| gone.contains(&p));
            if goes {
                gone.insert(*m);
            }
            !goes
        });
    }
    out.push(vec![binned(who, None, 9), binned(chat, Some(who), 9)]);
    out.push(vec![emptied(who)]);
    out
}

/// Makes `commits` with a fault at sampled operations (`ST_FAULT_POINTS` of each kind for each seed): after reopening,
/// `read` gives what it does for a store without a fault after the same commits, once both have finished their
/// background work, and the store passes `check`.
pub(super) fn check_faults(
    name: &str,
    commits: impl Fn(u64) -> Vec<Vec<Record>>,
    read: impl Fn(&Store) -> BTreeMap<Vec<u8>, Vec<u8>>,
    check: impl Fn(&Store, &str),
) {
    use crate::faults::{Fault, Faults, catch_crash};
    let points = std::env::var("ST_FAULT_POINTS").map_or(25, |n| n.parse().unwrap());
    let run = |dir: &std::path::Path, commits: &[Vec<Record>], seed: u64| {
        let mut acked = 0;
        let mut leaked = None;
        catch_crash(|| {
            let Ok(s) = Store::open_in(dir, SMALL, Pool::simulated(16 << 10, 64 << 10, 2, 2, seed)) else { return };
            leaked = Some(s.inner.clone());
            let s = std::mem::ManuallyDrop::new(s);
            for c in commits {
                if s.commit_wait(c.clone()).is_err() {
                    break;
                }
                acked += 1;
                if acked % 5 == 0 {
                    s.inner.ks.freeze_at(s.durable_end());
                    let _ = s.inner.ks.wait_flushed();
                }
            }
            std::mem::ManuallyDrop::into_inner(s).abandon();
        });
        if let Some(inner) = leaked {
            inner.lock.lock().unwrap().take();
        }
        acked
    };
    for seed in crate::keyspace::exec::sim_seeds(2) {
        let commits = commits(seed);
        let mut wanted = Vec::new();
        for n in 0..=commits.len() {
            let dir = temp_dir(name);
            let s = Store::open_in(&dir, SMALL, pool()).unwrap();
            for (i, c) in commits[..n].iter().enumerate() {
                s.commit_wait(c.clone()).unwrap_or_else(|e| panic!("{name}, seed {seed}, commit {i}: {e}"));
            }
            settle(&s);
            wanted.push(read(&s));
            drop(s);
            fs::remove_dir_all(&dir).unwrap();
        }
        let dir = temp_dir(name);
        let faults = Faults::install(&dir, None, seed);
        assert_eq!(run(&dir, &commits, seed), commits.len());
        let ops = faults.ops();
        drop(faults);
        fs::remove_dir_all(&dir).unwrap();
        for (fault, cut) in [(Fault::Crash, true), (Fault::Torn, true), (Fault::Eio, false)] {
            let points = points.min(ops);
            for n in (0..points).map(|i| 1 + i * ops / points) {
                let at = format!("{name}, seed {seed}, {fault:?} at operation {n} of {ops}");
                let dir = temp_dir(name);
                let faults = Faults::install(&dir, Some((n, fault)), seed ^ n);
                let acked = run(&dir, &commits, seed);
                if cut {
                    faults.crash_cut();
                }
                drop(faults);
                let s = Store::open_in(&dir, SMALL, pool()).unwrap_or_else(|e| panic!("{at}: {e}"));
                settle(&s);
                let found = read(&s);
                if wanted.get(acked + 1) != Some(&found) {
                    assert_same(&wanted[acked], &found, &at);
                }
                check(&s, &at);
                drop(s);
                fs::remove_dir_all(&dir).unwrap();
            }
        }
    }
}

/// Nothing in the bin is a tip or the message a tab is at.
fn check_tips(s: &Store, when: &str) {
    s.derived(|v| {
        for structure in [super::recent_history::LEAF, super::recent_history::AT_ENTRY] {
            let p = key::of(structure);
            for (k, _) in v.scan(&p, &key::prefix_end(&p), usize::MAX)? {
                let m = get_u64(&k, &mut p.len()).unwrap();
                assert!(!hidden_lines::is_marked(v, m)?, "{when}: message {m} in the bin is in structure {structure}");
            }
        }
        Ok(())
    })
    .unwrap();
}

#[test]
fn hiding_again_before_restoring_is_done_is_like_after() {
    for seed in 0..12 {
        let mut results = Vec::new();
        for settled in [true, false] {
            let dir = temp_dir("again");
            let s = Store::open_in(&dir, SMALL, Pool::simulated(16 << 10, 64 << 10, 2, 2, seed)).unwrap();
            let mut rng = Rng(seed);
            s.commit_wait(library()).unwrap();
            let grow = |m: u64, rng: &mut Rng| {
                append(m, (m > 1).then(|| 1 + rng.below(m - 1)), TREE, 1, m % 2 == 0, Some(1 + rng.below(3)))
            };
            for m in 1..=30 {
                s.commit_wait(vec![grow(m, &mut rng)]).unwrap();
            }
            let (chat, line) = (Thing::Entity(TREE), Thing::Line(2 + rng.below(20)));
            let mut parts = vec![
                vec![binned(chat, None, 1)],
                vec![restored(chat)],
                vec![grow(31, &mut rng)],
                vec![grow(32, &mut rng)],
                vec![binned(line, None, 2)],
                vec![restored(line)],
                vec![binned(line, None, 3)],
                vec![binned(chat, None, 4)],
                vec![restored(chat)],
                vec![binned(chat, None, 5)],
            ];
            if rng.below(2) == 0 {
                parts.extend([vec![restored(chat)], vec![restored(line)]]);
            }
            settle(&s);
            for p in parts {
                s.commit_wait(p).unwrap();
                if settled {
                    settle(&s);
                    check_tips(&s, "settled");
                }
            }
            settle(&s);
            check_tips(&s, &format!("seed {seed}"));
            results.push(entries(&s));
            drop(s);
            fs::remove_dir_all(&dir).unwrap();
        }
        assert_same(&results[0], &results[1], &format!("seed {seed}"));
    }
}

/// The message a restoring step was to go on with moves, goes to the bin or is deleted before the step runs.
#[test]
fn lists_changing_while_restoring_are_like_after() {
    let last = hidden_lines::HIDE_SLICE as u64 + 60;
    let place_last = |m| {
        let no = Value::Absent;
        let v = vec![Value::Id(m), no.clone(), Value::Bit(false), no.clone(), no.clone(), no.clone(), no];
        rec("messagePlace", v)
    };
    let under = |m, p| rec("messageParent", vec![Value::Id(m), opt(p), Value::Absent, Value::Absent]);
    let (chat, line) = (Thing::Entity(TREE), Thing::Line);
    let deleted = |m| rec("subtreeDelete", vec![Value::Id(m), Value::Absent, Value::Absent, Value::Time(5000)]);
    let next = hidden_lines::HIDE_SLICE as u64 + 1;
    let gone = rec("messageDelete", vec![Value::Id(next), Value::Absent, Value::Absent, Value::Time(9)]);
    // 1 and 2 are openings; 3 and 4 are replies to 1; the rest is one line below 3, and the first slice ends in it.
    // Or all are replies to 1.
    let cases: Vec<(&str, Thing, Vec<Record>)> = vec![
        ("a line binned from the history", chat, vec![binned(line(3), None, 2)]),
        ("an opening binned", chat, vec![binned(line(1), None, 2)]),
        ("a line binned and restored", chat, vec![binned(line(3), None, 2), restored(line(3))]),
        ("a line binned from a line", line(1), vec![binned(line(10), None, 2)]),
        ("a line deleted", chat, vec![deleted(3)]),
        ("a line deleted from a line", line(1), vec![deleted(10)]),
        ("a reply placed last", chat, vec![place_last(3)]),
        ("a reply placed last in a line", line(1), vec![place_last(3)]),
        ("an opening placed last", chat, vec![place_last(1)]),
        ("a line moved", chat, vec![under(3, Some(2))]),
        ("a line moved out of a line", line(1), vec![under(10, Some(2))]),
        ("the line of a line moved", line(1), vec![under(1, Some(2))]),
        ("the next message deleted", chat, vec![gone.clone()]),
        ("the next message of a line deleted", line(1), vec![gone]),
    ];
    for (name, thing, change) in cases {
        let flat = name.starts_with("the next");
        let mut results = Vec::new();
        for midway in [false, true] {
            let dir = temp_dir("midway");
            // Records that cleaning moves have other positions in the entries.
            let uncleaned = StoreConfig { live_fraction: 0.0, ..SMALL };
            let s = Store::open_in(&dir, uncleaned, pool()).unwrap();
            s.commit_wait(library()).unwrap();
            let parent = |m| match m {
                2.. if flat => Some(1),
                1 | 2 => None,
                3 | 4 => Some(1),
                5 => Some(3),
                _ => Some(m - 1),
            };
            s.commit_wait((1..=last).map(|m| append(m, parent(m), TREE, 1, m % 2 == 0, None)).collect()).unwrap();
            settle(&s);
            s.commit_wait(vec![binned(thing, None, 1)]).unwrap();
            settle(&s);
            hold_background(&s, true);
            s.commit_wait(vec![restored(thing)]).unwrap();
            s.derive_now(|v, o| hidden_lines::step(v, o, &mut Default::default()).map(|_| ())).unwrap();
            if !midway {
                hold_background(&s, false);
                settle(&s);
            }
            assert_eq!(s.derived(hidden_lines::any_pending).unwrap(), midway, "{name}");
            s.commit_wait(change.clone()).unwrap();
            hold_background(&s, false);
            settle(&s);
            check_tips(&s, name);
            results.push(entries(&s));
            drop(s);
            fs::remove_dir_all(&dir).unwrap();
        }
        assert_same(&results[0], &results[1], name);
    }
}

#[test]
fn the_bin_survives_faults() {
    check_faults("binfault", bin_commits, entries, check_tips);
}

/// `s` with a history under each of `ids` that is missing.
pub(super) fn with_histories(s: Store, ids: impl IntoIterator<Item = u64>) -> Store {
    let missing = |e: &u64| s.derived(|v| library::entity_info(v, *e)).unwrap().is_none();
    let new: Vec<Record> = ids
        .into_iter()
        .filter(missing)
        .map(|e| {
            rec(
                "entityCreate",
                vec![
                    Value::Id(e),
                    Value::UInt(library::HISTORY),
                    Value::Text(format!("history {e}").into_bytes()),
                    Value::F64(0.0),
                ],
            )
        })
        .collect();
    if !new.is_empty() {
        s.commit_wait(new).unwrap();
    }
    s
}

#[test]
fn files_that_messages_name_are_known_until_the_messages_are_erased() {
    files_are_known(false);
    files_are_known(true);
}

fn files_are_known(bulk: bool) {
    use crate::log::format::FieldRef;
    use super::message_files;
    let media = |m: u64, urls: &[&str]| {
        let list = urls.iter().map(|u| format!("{{\"url\":\"{u}\",\"type\":\"image\"}}")).collect::<Vec<_>>().join(",");
        rec(
            "jsonValue",
            vec![
                Value::Sel(1, m),
                Value::Field(FieldRef::Key(b"media".to_vec())),
                Value::Text(format!("[{list}]").into_bytes()),
                Value::Absent,
                Value::Absent,
            ],
        )
    };
    let text = |m: u64, t: &str| {
        let field = Value::Field(FieldRef::Code(chat::MES));
        rec("textValue", vec![Value::Sel(1, m), field, Value::Text(t.into()), Value::Absent, Value::Absent])
    };
    let texts = |j: Js| match j {
        Js::Arr(a) => a.into_iter().map(|f| if let Js::Text(t) = f { String::from_utf8(t).unwrap() } else { panic!("{f:?}") }).collect::<Vec<_>>(),
        _ => panic!("{j:?}"),
    };
    let (a, b, c) = ("user/images/Name 1/a.png", "user/files/b.txt", "user/images/c.png");
    let all = [a, b, c].map(|f| f.as_bytes().to_vec());
    let dir = temp_dir("files");
    let s = Store::open_in(&dir, StoreConfig::default(), pool()).unwrap();
    s.commit_wait(library()).unwrap();
    s.commit_wait(vec![create(60, HISTORY, "other")]).unwrap();
    let said = vec![
        append(1, None, TREE, 1, false, None),
        media(1, &["user/images/Name%201/a.png", "https://example.com/user/images/x.png", "user/files/"]),
        append(2, Some(1), TREE, 1, false, None),
        media(2, &["/user/files/b.txt", "/user/images/Name 1/a.png"]),
        append(3, Some(1), TREE, 1, false, None),
        append(4, None, 60, 1, false, None),
        media(4, &["/user/images/c.png", "/user/images/old.png"]),
        media(4, &["/user/images/c.png", "/user/files/b.txt"]),
    ];
    if bulk {
        let mut l = s.loader_in(None).unwrap();
        l.add(said).unwrap();
        l.finish().unwrap();
        settle(&s);
    } else {
        s.commit_wait(said).unwrap();
    }
    let in_store = |histories: &[u64], messages: &[u64]| texts(s.derived(|v| message_files::named(v, histories, messages)).unwrap());
    let still = || texts(s.derived(|v| message_files::still_named(v, &all)).unwrap());
    assert_eq!(in_store(&[TREE], &[]), [b, a]);
    assert_eq!(in_store(&[60], &[]), [b, c]);
    assert_eq!(in_store(&[], &[2]), [b, a]);
    assert_eq!(in_store(&[], &[3]), Vec::<&str>::new());

    s.commit_wait(vec![binned(Thing::Line(2), None, 7)]).unwrap();
    settle(&s);
    assert_eq!(still(), [a, b, c], "a line in the bin still uses its files");
    assert_eq!(in_store(&[], &[2]), [b, a]);
    hold_background(&s, true);
    s.commit_wait(vec![emptied(Thing::Line(2))]).unwrap();
    assert_eq!(still(), [a, b, c]);
    s.commit_wait(vec![binned(Thing::Entity(60), None, 8)]).unwrap();
    s.commit_wait(vec![emptied(Thing::Entity(60))]).unwrap();
    assert_eq!(still(), [a], "before the messages are erased");
    hold_background(&s, false);
    settle(&s);
    assert_eq!(still(), [a]);
    assert_eq!(in_store(&[60], &[]), Vec::<&str>::new());
    s.commit_wait(vec![rec(
        "valueDelete",
        vec![Value::Sel(1, 1), Value::Field(FieldRef::Key(b"media".to_vec())), Value::Absent, Value::Absent],
    )])
    .unwrap();
    assert_eq!(still(), Vec::<&str>::new());

    let change = rec(
        "stateChange",
        vec![
            Value::Id(900),
            Value::Sel(0, TREE),
            Value::Time(5),
            Value::UInt(0),
            Value::Absent,
            Value::Absent,
            Value::Field(FieldRef::Key(b"note".to_vec())),
            Value::Text(br#""see /user/files/b.txt.""#.to_vec()),
            Value::Absent,
            Value::Absent,
        ],
    );
    s.commit_wait(vec![named(2, "![](user/images/Name%201/a.png)"), change]).unwrap();
    s.commit_wait(vec![append(5, Some(3), TREE, 1, false, None), text(5, "<img src=\"/user/images/c.png\">")]).unwrap();
    assert_eq!(still(), [a, b, c], "in a card, a point's state and a message's text");
    s.commit_wait(vec![named(2, "Two"), text(5, "no image")]).unwrap();
    assert_eq!(still(), [b], "texts changed since");

    let draft = |at: Value, text: &str| rec("draftValue", vec![at, Value::Absent, Value::Text(text.into()), Value::Absent, Value::Absent]);
    let begun = format!("{}/user/images/c.p", "Unsent. ".repeat(20));
    let more = vec![
        Value::Sel(1, 5),
        Value::Absent,
        Value::UInt(begun.len() as u64),
        Value::UInt(0),
        Value::Text(b"ng".to_vec()),
        Value::Absent,
        Value::Absent,
    ];
    s.commit_wait(vec![draft(Value::Sel(1, 5), &begun), draft(Value::Sel(0, TREE), "![](user/images/Name%201/a.png)")]).unwrap();
    assert_eq!(still(), [a, b], "in a draft at the start of a chat");
    s.commit_wait_current(vec![rec("draftEdit", more)]).unwrap();
    assert_eq!(still(), [a, b, c], "in an edited draft");
    s.commit_wait(vec![binned(Thing::Line(5), None, 9)]).unwrap();
    settle(&s);
    assert_eq!(still(), [a, b, c]);
    hold_background(&s, true);
    s.commit_wait(vec![emptied(Thing::Line(5))]).unwrap();
    assert_eq!(still(), [a, b], "a draft goes with the message it is after");
    hold_background(&s, false);
    settle(&s);
    s.commit_wait(vec![draft(Value::Sel(0, TREE), "")]).unwrap();
    assert_eq!(still(), [b]);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}
