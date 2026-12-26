use std::collections::{BTreeMap, BTreeSet};
use std::fs;

use super::bin::{self, Thing};
use super::bin_tests::{
    Rng, SMALL, actors, append, assert_same, binned, bookmark, check_faults, create, emptied, hold_background, named,
    opt, pool, rec, restored, settle, temp_dir,
};
use super::chat::{self, Speaker};
use super::ends::Cursor;
use super::kinds::{self, key};
use super::library::{self, CHARACTER, HISTORY};
use super::linked::{self, Going};
use super::state::{self, Hang, Wanted};
use super::*;
use crate::keyspace::val::get_u64;
use crate::log::format::{FieldRef, Value};

pub(super) const CHATS: std::ops::RangeInclusive<u64> = 50..=52;
pub(super) const CHARACTERS: std::ops::RangeInclusive<u64> = 1..=5;

type Set = BTreeMap<u64, bool>;
/// (key, value if any, change, point), nearest first within a key
type Found = Vec<(String, Option<Vec<u8>>, u64, Hang)>;

/// A history as its records say it is, read without the indexes.
struct Slow {
    tree: u64,
    parents: BTreeMap<u64, Option<u64>>,
}

impl Slow {
    fn of(v: &View, tree: u64) -> StoreResult<Slow> {
        let p = key::of(key::MESSAGE);
        let mut parents = BTreeMap::new();
        for (k, _) in v.scan(&p, &key::prefix_end(&p), usize::MAX)? {
            let m = get_u64(&k, &mut p.len()).unwrap();
            if chat::owner_of(v, m)? == tree {
                parents.insert(m, chat::message_entry(v, m)?.unwrap().1);
            }
        }
        Ok(Slow { tree, parents })
    }

    /// From `at` up to and including the start
    fn path(&self, at: Option<u64>) -> Vec<Hang> {
        let mut out = Vec::new();
        let mut cur = at;
        while let Some(m) = cur {
            out.push(Hang::Message(m));
            cur = self.parents[&m];
        }
        out.push(Hang::Tree(self.tree));
        out
    }

    fn who(&self, v: &View, at: Option<u64>) -> StoreResult<Set> {
        let mut set = Set::new();
        let mut add = |c: u64, played: bool| {
            let only = set.entry(c).or_insert(true);
            *only &= played;
        };
        for hang in self.path(at) {
            let mut seen = BTreeSet::new();
            for (k, (json, _, _)) in changes(v, &[hang])? {
                if let (true, Some(c), Some(_)) = (seen.insert(k.clone()), k.strip_prefix("present:"), json) {
                    add(c.parse().unwrap(), false);
                }
            }
            if let Hang::Message(m) = hang
                && let Speaker::Character(c) = chat::speaker_of(v, m, &chat::require_message(v, m)?.1)?
            {
                add(c, stats::by_user(v, m)?);
            }
        }
        Ok(set)
    }
}

/// The active changes on `path`, sorted by key.
fn changes(v: &View, path: &[Hang]) -> StoreResult<Vec<(String, (Option<Vec<u8>>, u64, Hang))>> {
    let mut out = Vec::new();
    for hang in path {
        for (c, active) in state::changes_at(v, *hang)?.into_iter().rev() {
            let r = v.record(state::change_loc(v, c)?.unwrap().pos)?.0;
            let FieldRef::Key(k) = kinds::field(&r, 6) else { panic!() };
            let json = match &r.values[7] {
                Value::Text(t) => Some(t.clone()),
                _ => None,
            };
            if active {
                out.push((String::from_utf8(k.clone()).unwrap(), (json, c, *hang)));
            }
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(out)
}

fn stated(v: &View, tree: u64, at: Option<u64>, wanted: &Wanted, every: bool) -> StoreResult<Found> {
    Ok(state::stated(v, tree, at, wanted, every)?
        .into_iter()
        .map(|s| {
            let FieldRef::Key(k) = s.key else { panic!() };
            (String::from_utf8(k).unwrap(), s.json, s.change, s.hang)
        })
        .collect())
}

fn check_state(v: &View, slow: &Slow, at: Option<u64>, when: &str) -> StoreResult<()> {
    let all: Found = changes(v, &slow.path(at))?.into_iter().map(|(k, (j, c, h))| (k, j, c, h)).collect();
    let nearest = |keep: &dyn Fn(&str) -> bool| -> Found {
        let mut seen = BTreeSet::new();
        all.iter().filter(|s| keep(&s.0) && seen.insert(s.0.clone())).cloned().collect()
    };
    let key = |k: &str| FieldRef::Key(k.as_bytes().to_vec());
    let when = format!("{when}: at {at:?} of {}", slow.tree);
    assert_eq!(stated(v, slow.tree, at, &Wanted::All, true)?, all, "{when}, every change");
    assert_eq!(stated(v, slow.tree, at, &Wanted::All, false)?, nearest(&|_| true), "{when}, all keys");
    let prefix = Wanted::Prefix(b"present:".to_vec());
    assert_eq!(stated(v, slow.tree, at, &prefix, false)?, nearest(&|k| k.starts_with("present:")), "{when}, by prefix");
    let some = ["mood", "present:2"];
    let wanted = Wanted::Keys(some.map(key).to_vec());
    assert_eq!(stated(v, slow.tree, at, &wanted, false)?, nearest(&|k| some.contains(&k)), "{when}, two keys");
    Ok(())
}

/// An end as `END` has it: m → (split, time, whether listed)
type Ends = BTreeMap<u64, (u64, u64, bool)>;

fn slow_ends(v: &View, slow: &Slow) -> StoreResult<Ends> {
    let mut replies: BTreeMap<Option<u64>, Vec<u64>> = BTreeMap::new();
    let mut live = Vec::new();
    for (m, parent) in &slow.parents {
        if !prune::doomed(v, slow.tree, *m)? {
            live.push(*m);
            replies.entry(*parent).or_default().push(*m);
        }
    }
    let mut out = Ends::new();
    for m in live.into_iter().filter(|m| !replies.contains_key(&Some(*m))) {
        let mut split = slow.parents[&m];
        while let Some(p) = split
            && replies[&Some(p)].len() < 2
        {
            split = slow.parents[&p];
        }
        let beside = &replies[&slow.parents[&m]];
        let passed_over = split == slow.parents[&m]
            && beside.iter().any(|b| replies.contains_key(&Some(*b)))
            && !stats::by_user(v, m)?;
        out.insert(m, (ends::code(split), sessions::time_key(chat::message_time(v, m)?), !passed_over));
    }
    Ok(out)
}

/// The rows of a list of `ends` from the slow reading: (time, history, message + 1, split, how many, whether only played).
fn slow_rows<'a>(ends: impl Iterator<Item = (u64, &'a Ends)>, of: impl Fn(u64) -> Option<bool>) -> Vec<(Cursor, u64, u64, bool)> {
    let mut out = Vec::new();
    for (tree, ends) in ends {
        let mut groups: BTreeMap<u64, Vec<(u64, u64, bool)>> = BTreeMap::new();
        for (m, (split, time, _)) in ends.iter().filter(|(_, e)| e.2) {
            if let Some(played) = of(*m) {
                groups.entry(*split).or_default().push((*time, *m, played));
            }
        }
        for (split, members) in groups {
            let (time, m, played) = *members.iter().max().unwrap();
            out.push(([time, tree, m + 1], split, members.len() as u64, played));
        }
    }
    out.sort_unstable_by(|a, b| b.cmp(a));
    out
}

/// A list read page by page, without the starts in it.
fn rows(v: &View, scope: ends::Scope) -> StoreResult<Vec<(Cursor, u64, u64, bool)>> {
    let mut out: Vec<ends::Row> = Vec::new();
    loop {
        let page = ends::rows(v, scope, out.last().map(|r| r.cursor), 3)?;
        if page.is_empty() {
            break;
        }
        out.extend(page);
    }
    assert!(out.is_sorted_by(|a, b| a.cursor > b.cursor));
    out.retain(|r| r.at.is_some());
    Ok(out.into_iter().map(|r| (r.cursor, ends::code(r.split), r.count, r.played)).collect())
}

/// Compares what the indexes say with a slow reading of the same data. Background work must be done.
pub(super) fn check(s: &Store, when: &str) {
    s.derived(|v| {
        let mut all_ends: BTreeMap<u64, Ends> = BTreeMap::new();
        let mut all_sets: BTreeMap<u64, Set> = BTreeMap::new();
        let mut sizes: BTreeMap<u64, i64> = BTreeMap::new();
        let mut counts: BTreeMap<(u64, u64), i64> = BTreeMap::new();
        let mut starts: Vec<(Found, Option<u64>, u64)> = Vec::new();
        for tree in CHATS {
            let slow = Slow::of(v, tree)?;
            let there = library::entity_info(v, tree)?.is_some();
            let hidden = bin::is_hidden(v, tree)?;
            if !there {
                assert!(slow.parents.is_empty(), "{when}: messages of a deleted history");
            }
            for at in std::iter::once(None).chain(slow.parents.keys().map(|m| Some(*m))) {
                check_state(v, &slow, at, when)?;
                let want = slow.who(v, at)?;
                assert_eq!(who::who(v, tree, at)?, want, "{when}: who is in {tree} at {at:?}");
                if let Some(m) = at {
                    assert_eq!(sessions::depth(v, m)?, Some(slow.path(at).len() as u64 - 1), "{when}: depth of {m}");
                    if !prune::doomed(v, tree, m)? {
                        for c in want.keys() {
                            *sizes.entry(*c).or_default() += stats::size(v, m)?;
                        }
                    }
                    all_sets.insert(m, want.clone());
                }
            }
            let p = key::id(who::WHO, tree);
            for (_, b) in v.scan(&p, &key::prefix_end(&p), usize::MAX)? {
                let mut at = 0;
                while at < b.len() {
                    let code = crate::log::format::get_uvarint(&b, &mut at).unwrap();
                    *counts.entry((code / 2, tree)).or_default() += 1;
                }
            }
            let ends = slow_ends(v, &slow)?;
            let mut got = Ends::new();
            for m in slow.parents.keys() {
                if let Some([t, split, time, listed]) = kinds::get_vals::<4>(v, &key::id(ends::END, *m))? {
                    assert_eq!(t, tree);
                    got.insert(*m, (split, time, listed == 1));
                }
            }
            assert_eq!(got, ends, "{when}: ends in {tree}");
            assert_eq!(ends::ends_in(v, tree)?, ends.keys().copied().collect::<Vec<_>>(), "{when}: ends of {tree}");
            let only = std::iter::once((tree, &ends));
            assert_eq!(rows(v, ends::Scope::History(tree))?, slow_rows(only, |_| Some(false)), "{when}: list of {tree}");
            for first in slow.parents.iter().filter(|(_, p)| p.is_none()).map(|(m, _)| *m) {
                let through = |m| slow.path(Some(m)).contains(&Hang::Message(first)).then_some(false);
                let want = slow_rows(std::iter::once((tree, &ends)), through);
                assert_eq!(rows(v, ends::Scope::Line(tree, first))?, want, "{when}: list through {first}");
            }
            for at in std::iter::once(None).chain(slow.parents.keys().map(|m| Some(*m))) {
                let through = |m: u64| at.is_none_or(|at| slow.path(Some(m)).contains(&Hang::Message(at)));
                let lines = ends.iter().filter(|(m, e)| e.2 && through(**m)).count() as u64;
                assert_eq!(ends::other_lines(v, tree, at, None)?, lines, "{when}: lines through {at:?} of {tree}");
            }
            all_ends.insert(tree, ends);
            if there && !hidden {
                let held = stated(v, tree, None, &Wanted::All, false)?.into_iter().filter(|s| s.1.is_some());
                let held = held.map(|(k, j, _, _)| (k, j, 0, Hang::Tree(0))).collect();
                starts.push((held, sessions::in_tree(v, tree, None, 1)?.first().map(|x| x.0), tree));
            }
        }
        let every = || all_ends.iter().map(|(t, e)| (*t, e));
        assert_eq!(rows(v, ends::Scope::All)?, slow_rows(every(), |_| Some(false)), "{when}: the list of everything");
        for c in CHARACTERS {
            let want = slow_rows(every(), |m| all_sets[&m].get(&c).copied());
            assert_eq!(rows(v, ends::Scope::Character(c))?, want, "{when}: list of {c}");
            assert_eq!(
                stats::character_stats(v, c)?.counters[stats::SIZE as usize],
                sizes.get(&c).copied().unwrap_or(0),
                "{when}: size of what {c} is in"
            );
            for sort in [library::LAST_CHAT, library::CHAT_SIZE] {
                let Some((kind, place)) = library::listed_sort_key(v, c, sort)? else { continue };
                let p = library::order_prefix(&library::Scope::All, sort, kind, false);
                let mut own = Vec::new();
                for (k, _) in v.scan(&p, &key::prefix_end(&p), usize::MAX)? {
                    let (at, e) = library::split_order_key(&k[p.len()..], sort).unwrap();
                    if e == c {
                        own.push(at);
                    }
                }
                assert_eq!(own, vec![place], "{when}: place of {c} in order {sort}");
            }
            for tree in CHATS {
                assert_eq!(
                    library::counter(v, &key::ids(who::WHO_IN, c, tree))?,
                    counts.get(&(c, tree)).copied().unwrap_or(0),
                    "{when}: points of {tree} with {c}"
                );
            }
        }
        for (held, _, _) in &starts {
            let want = starts.iter().filter(|s| s.0 == *held).map(|s| (s.1, s.2)).max().map(|s| s.1);
            let wanted: Vec<(FieldRef, Vec<u8>)> =
                held.iter().map(|s| (FieldRef::Key(s.0.clone().into_bytes()), s.1.clone().unwrap())).collect();
            assert_eq!(who::matching_starts(v, &wanted, false)?.first().copied(), want,"{when}: the start that holds {held:?}");
        }
        let unlike = [(FieldRef::Key(b"mood".to_vec()), b"\"unlike any\"".to_vec())];
        assert!(who::matching_starts(v, &unlike, false)?.is_empty());
        Ok(())
    })
    .unwrap();
}

fn hang(at: Hang) -> Value {
    match at {
        Hang::Tree(t) => Value::Sel(0, t),
        Hang::Message(m) => Value::Sel(1, m),
    }
}

fn change(c: u64, at: Hang, k: &str, json: Option<&str>) -> Record {
    rec(
        "stateChange",
        vec![
            Value::Id(c),
            hang(at),
            Value::Time(0),
            Value::UInt(state::AUTHOR_USER),
            Value::Absent,
            Value::Absent,
            Value::Field(FieldRef::Key(k.as_bytes().to_vec())),
            json.map_or(Value::Absent, |j| Value::Text(j.as_bytes().to_vec())),
            Value::Absent,
            Value::Absent,
        ],
    )
}

fn revert(c: u64, of: u64) -> Record {
    let none = || Value::Absent;
    rec("stateRevert", vec![Value::Id(c), Value::Id(of), Value::Time(0), Value::UInt(0), none(), none(), none()])
}

pub(super) fn say(m: u64, parent: Option<u64>, history: u64, speaker: Speaker, user: bool, session: Option<u64>) -> Record {
    let mut r = append(m, parent, history, 0, user, session);
    let (id, bit) = match speaker {
        Speaker::Character(c) => (Value::Id(c), 0),
        Speaker::Nobody => (Value::Absent, 1 << chat::FLAG_NOBODY),
        Speaker::Unknown => (Value::Absent, 1 << chat::FLAG_UNKNOWN),
    };
    r.values[chat::APPEND_SPEAKER] = id;
    if let Value::UInt(flags) = &mut r.values[chat::APPEND_FLAGS] {
        *flags |= bit;
    }
    r
}

pub(super) fn characters_and_histories() -> Vec<Record> {
    let mut out = actors();
    for c in CHARACTERS {
        out.extend([create(c, CHARACTER, &format!("c{c}.png")), named(c, &format!("Name {c}"))]);
    }
    out.extend(CHATS.map(|t| create(t, HISTORY, &format!("h{t}"))));
    out
}

pub(super) struct Changes {
    rng: Rng,
    next_message: u64,
    next_change: u64,
    next_bookmark: u64,
    messages: Vec<(u64, u64)>,
    binned: Vec<u64>,
}

impl Changes {
    pub(super) fn new(seed: u64) -> Changes {
        Changes { rng: Rng(seed), next_message: 1, next_change: 0, next_bookmark: 100, messages: Vec::new(), binned: Vec::new() }
    }

    fn forget_missing(&mut self, s: &Store) {
        let there = |(m, t): &(u64, u64)| {
            s.derived(|v| Ok(chat::message_entry(v, *m)?.is_some() && (*m % 9 == 0 || !prune::doomed(v, *t, *m)?))).unwrap()
        };
        self.messages.retain(there);
    }

    fn below(&mut self, n: u64) -> u64 {
        self.rng.below(n)
    }

    fn message(&mut self) -> Option<(u64, u64)> {
        let n = self.messages.len() as u64;
        // Mostly recent ones, so that lines get long
        let back = if self.below(3) > 0 { self.below(n.clamp(1, 4)) } else { self.below(n.max(1)) };
        self.messages.get((n.checked_sub(1 + back)?) as usize).copied()
    }

    pub(super) fn change(&mut self) -> Vec<Record> {
        let tree = CHATS.start() + self.below(3);
        let session = 1 + self.below(3);
        let at = self.message();
        match (self.below(40), at) {
            // Also when everything is in the bin, or nothing would be accepted anymore
            (37, _) => vec![restored(Thing::Entity(tree))],
            (0..=11, _) | (_, None) => {
                let m = self.next_message;
                self.next_message += 1;
                let parent = at.filter(|_| self.below(12) > 0);
                let tree = parent.map_or(tree, |(_, t)| t);
                self.messages.push((m, tree));
                let speaker = match self.below(12) {
                    0 => Speaker::Nobody,
                    1 => Speaker::Unknown,
                    n => Speaker::Character(1 + n % 5),
                };
                let sent = (self.below(3) > 0).then_some(session);
                let user = self.below(3) == 0;
                vec![say(m, parent.map(|p| p.0), tree, speaker, user, sent)]
            }
            (12..=20, Some((m, _))) => {
                let c = self.next_change;
                self.next_change += 1;
                let hang = if self.below(4) == 0 { Hang::Tree(tree) } else { Hang::Message(m) };
                let k = match self.below(3) {
                    0 => "mood".to_string(),
                    1 => format!("4:{}", self.below(2)),
                    _ => format!("present:{}", 1 + self.below(5)),
                };
                let json = ["\"a\"", "\"b\"", "1"][self.below(3) as usize];
                vec![change(c, hang, &k, (self.below(4) > 0).then_some(json))]
            }
            (21..=23, _) if self.next_change > 0 => {
                let of = self.below(self.next_change);
                let c = self.next_change;
                self.next_change += 1;
                vec![revert(c, of)]
            }
            (24, _) if self.next_change > 0 => {
                let of = self.below(self.next_change);
                vec![rec("stateUnset", vec![Value::Id(of), Value::Absent])]
            }
            (25 | 26, Some((m, _))) => {
                let json = match self.below(4) {
                    0 => "\"nobody\"".to_string(),
                    _ => format!("\"{}\"", 1 + self.below(5)),
                };
                let none = || Value::Absent;
                vec![rec(
                    "jsonValue",
                    vec![Value::Sel(1, m), Value::Field(FieldRef::Code(chat::SPEAKER)), Value::Text(json.into_bytes()), none(), none()],
                )]
            }
            (27 | 28, Some((m, t))) => {
                let to = self.message().filter(|(p, pt)| *pt == t && *p != m).map(|(p, _)| p);
                vec![rec("messageParent", vec![Value::Id(m), opt(to), Value::Absent, Value::Absent])]
            }
            (29, Some((m, _))) => {
                vec![rec("messageDelete", vec![Value::Id(m), Value::Absent, Value::Absent, Value::Time(9)])]
            }
            (30, Some((m, _))) if self.below(3) == 0 => {
                vec![rec("subtreeDelete", vec![Value::Id(m), Value::Absent, Value::Absent, Value::Time(9)])]
            }
            (31 | 32, Some((m, _))) => {
                self.next_bookmark += 1;
                vec![bookmark(self.next_bookmark, m)]
            }
            (33 | 34, Some((m, _))) => {
                vec![rec("pointerMove", vec![Value::Id(session), Value::Id(1), Value::Id(m)])]
            }
            (35, Some((m, _))) => {
                self.binned.push(m);
                vec![binned(Thing::Line(m), None, 1)]
            }
            (36, _) if self.below(3) == 0 => vec![binned(Thing::Entity(tree), None, 1)],
            (_, Some((m, _))) => {
                let pick = self.below(self.binned.len().max(1) as u64) as usize;
                let m = self.binned.get(pick).copied().unwrap_or(m);
                vec![restored(Thing::Line(m))]
            }
        }
    }
}

#[test]
fn the_indexes_say_what_a_slow_reading_does() {
    for seed in 0..12 {
        let dir = temp_dir("who");
        let mut s = Store::open_in(&dir, SMALL, pool()).unwrap();
        s.commit_wait(characters_and_histories()).unwrap();
        let mut w = Changes::new(seed);
        let mut accepted = 0;
        for i in 0..500 {
            accepted += u32::from(s.commit_wait(w.change()).is_ok());
            w.forget_missing(&s);
            if i % 20 == 19 {
                settle(&s);
                check(&s, &format!("seed {seed}, step {i}"));
            }
            if i % 170 == 169 {
                drop(s);
                s = Store::open_in(&dir, SMALL, pool()).unwrap();
            }
        }
        assert!(accepted > 300, "only {accepted} changes were accepted");
        drop(s);
        fs::remove_dir_all(&dir).unwrap();
    }
}

#[test]
fn changes_in_the_middle_reach_everything_below_in_steps() {
    let dir = temp_dir("walk");
    let s = Store::open_in(&dir, StoreConfig::default(), pool()).unwrap();
    s.commit_wait(characters_and_histories()).unwrap();
    let n = 4 * sessions::DEPTH_SLICE as u64;
    for m in 1..=n {
        let sent = (m % 50 == 0).then_some(1);
        s.commit_wait(vec![say(m, (m > 1).then(|| m - 1), 50, Speaker::Character(1), false, sent)]).unwrap();
    }
    s.commit_wait(vec![binned(Thing::Line(n - 5), None, 1)]).unwrap();
    s.commit_wait(vec![change(0, Hang::Message(3), "present:2", Some("true"))]).unwrap();
    s.commit_wait(vec![say(n + 1, Some(4), 50, Speaker::Character(3), false, None)]).unwrap();
    s.commit_wait(vec![rec("messageParent", vec![Value::Id(n / 2), Value::Id(n + 1), Value::Absent, Value::Absent])])
        .unwrap();
    s.commit_wait(vec![change(1, Hang::Tree(50), "present:4", Some("true"))]).unwrap();
    settle(&s);
    let everyone = |v: &View, m: u64| -> StoreResult<Vec<u64>> { Ok(who::who(v, 50, Some(m))?.into_keys().collect()) };
    s.derived(|v| {
        assert_eq!(everyone(v, n)?, vec![1, 2, 3, 4]);
        assert_eq!(everyone(v, n / 2 - 1)?, vec![1, 2, 4]);
        Ok(())
    })
    .unwrap();
    check(&s, "after the walks");
    s.commit_wait(vec![revert(2, 0)]).unwrap();
    settle(&s);
    check(&s, "after the revert");
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_key_changed_by_every_reply_is_found_by_walking_up() {
    let dir = temp_dir("often");
    let s = Store::open_in(&dir, StoreConfig::default(), pool()).unwrap();
    s.commit_wait(characters_and_histories()).unwrap();
    let mut records = Vec::new();
    for m in 1..=1500 {
        records.push(say(m, (m > 1).then(|| m - 1), 50, Speaker::Character(1), false, None));
        if m <= 400 {
            records.push(change(m, Hang::Message(m), "mood", Some("1")));
        }
    }
    s.commit_wait(records).unwrap();
    let wanted = Wanted::Keys(vec![FieldRef::Key(b"mood".to_vec())]);
    s.derived(|v| {
        for (at, found) in [(1, 1), (300, 300), (401, 400), (1500, 400)] {
            let got = stated(v, 50, Some(at), &wanted, false)?;
            assert_eq!(got, vec![("mood".to_string(), Some(b"1".to_vec()), found, Hang::Message(found))], "at {at}");
        }
        assert_eq!(stated(v, 50, None, &wanted, false)?, Vec::new());
        assert_eq!(stated(v, 50, Some(1500), &wanted, true)?.len(), 400);
        Ok(())
    })
    .unwrap();
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn what_is_stated_comes_nearest_first_across_keys() {
    let dir = temp_dir("across");
    let s = Store::open_in(&dir, StoreConfig::default(), pool()).unwrap();
    s.commit_wait(characters_and_histories()).unwrap();
    let mut records: Vec<_> = (1..=3).map(|m| say(m, (m > 1).then(|| m - 1), 50, Speaker::Character(1), false, None)).collect();
    records.extend([
        change(1, Hang::Message(3), "note:z", Some("1")),
        change(2, Hang::Message(1), "note:a", Some("1")),
        change(3, Hang::Message(2), "note:m", Some("1")),
        change(4, Hang::Message(2), "note:b", Some("1")),
        change(5, Hang::Tree(50), "note:0", Some("1")),
        change(6, Hang::Tree(50), "note:z", Some("0")),
    ]);
    s.commit_wait(records).unwrap();
    s.derived(|v| {
        let wanted = Wanted::Prefix(b"note:".to_vec());
        let order = |every| -> StoreResult<Vec<u64>> {
            Ok(state::stated_in_order(v, 50, Some(3), &wanted, every)?.into_iter().map(|s| s.change).collect())
        };
        assert_eq!(order(false)?, vec![1, 4, 3, 2, 5]);
        assert_eq!(order(true)?, vec![1, 4, 3, 2, 6, 5]);
        Ok(())
    })
    .unwrap();
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn what_is_linked_to_a_character_is_told_apart_by_who_else_is_there() {
    let dir = temp_dir("linked");
    let s = Store::open_in(&dir, StoreConfig::default(), pool()).unwrap();
    s.commit_wait(characters_and_histories()).unwrap();
    let (a, b, me) = (Speaker::Character(1), Speaker::Character(2), Speaker::Character(5));
    s.commit_wait(vec![
        change(1, Hang::Tree(51), "present:1", Some("1")),
        change(2, Hang::Tree(51), "present:2", Some("1")),
        say(1, None, 50, a, false, Some(1)),
        say(2, Some(1), 50, me, true, Some(1)),
        say(3, Some(2), 50, a, false, Some(1)),
        // The other one leaves at 5; at 8, in an alternative, they come back.
        say(4, None, 51, b, false, Some(1)),
        say(5, Some(4), 51, me, true, Some(1)),
        change(3, Hang::Message(5), "present:2", None),
        say(6, Some(5), 51, a, false, Some(1)),
        say(7, Some(6), 51, me, true, Some(1)),
        say(8, Some(5), 51, a, false, Some(1)),
        change(4, Hang::Message(8), "present:2", Some("1")),
        say(9, Some(6), 51, me, true, Some(1)),
        // An alternative without the other one from the beginning
        say(10, None, 52, a, false, Some(1)),
        say(11, Some(10), 52, b, false, Some(1)),
        say(12, Some(10), 52, a, false, Some(1)),
        say(13, Some(12), 52, me, true, Some(1)),
    ])
    .unwrap();
    let going = |histories: &[u64], states: &[u64], count| Going {
        histories: histories.to_vec(),
        states: states.to_vec(),
        count,
        ..Going::default()
    };
    let linked = |of: &[u64]| {
        settle(&s);
        let mut l = s.derived(|v| linked::linked(v, of)).unwrap();
        assert!(l.settled && (l.alone.histories.is_empty() || l.alone.size > 0));
        (l.alone.size, l.after_others.size) = (0, 0);
        (l.alone, l.after_others, l.shared)
    };
    assert_eq!(linked(&[1]), (going(&[50], &[12], 5), going(&[], &[6], 3), vec![51, 52]));
    assert_eq!(linked(&[1, 2]), (going(&[50, 51, 52], &[], 13), Going::default(), vec![]));
    assert_eq!(linked(&[2]), (Going::default(), Going::default(), vec![51, 52]));
    assert_eq!(linked(&[5]).2, vec![50, 51, 52], "the one the user plays is with others");
    s.commit_wait(vec![binned(Thing::Entity(2), None, 1)]).unwrap();
    assert_eq!(linked(&[1]).0, going(&[50, 51, 52], &[], 13), "the other one is deleted already");
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn the_name_of_an_erased_character_stays_while_messages_need_it() {
    let dir = temp_dir("erased");
    let s = Store::open_in(&dir, StoreConfig::default(), pool()).unwrap();
    s.commit_wait(characters_and_histories()).unwrap();
    let (a, b, me) = (Speaker::Character(1), Speaker::Character(2), Speaker::Character(5));
    s.commit_wait(vec![
        say(1, None, 50, a, false, Some(1)),
        say(2, Some(1), 50, me, true, Some(1)),
        say(3, Some(2), 50, a, false, Some(1)),
        say(4, None, 51, a, false, Some(1)),
        say(5, Some(4), 51, me, true, Some(1)),
        say(6, Some(5), 51, b, false, Some(1)),
        say(7, Some(5), 51, a, false, Some(2)),
        say(8, Some(7), 51, me, true, Some(2)),
    ])
    .unwrap();
    let one = Thing::Entity(1);
    s.commit_wait(vec![
        binned(one, None, 1),
        binned(Thing::Entity(50), Some(one), 1),
        binned(Thing::Line(7), Some(one), 1),
    ])
    .unwrap();
    s.commit_wait(vec![emptied(one)]).unwrap();
    settle(&s);
    let erased = |s: &Store| {
        s.derived(|v| {
            let l = v.get(&key::id(who::ERASED, 1))?.map(|b| kinds::parse_loc(&b)).transpose()?;
            l.map(|l| Ok(v.record(l.pos)?.0.values)).transpose()
        })
        .unwrap()
    };
    let text = |t: &str| Value::Text(t.as_bytes().to_vec());
    assert_eq!(erased(&s), Some(vec![Value::Id(1), text("c1.png"), text("Name 1")]));
    s.commit_wait(vec![rec("subtreeDelete", vec![Value::Id(4), Value::Absent, Value::Absent, Value::Time(9)])]).unwrap();
    settle(&s);
    assert_eq!(erased(&s), None, "a name no message needs anymore");
    check(&s, "after emptying");
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

/// 60 commits of changes, and the emptying of what is in the bin after them; all are accepted when what came before is
/// settled.
fn commits(seed: u64) -> Vec<Vec<Record>> {
    let dir = temp_dir("whofault-plan");
    let s = Store::open_in(&dir, SMALL, pool()).unwrap();
    let mut out = vec![characters_and_histories()];
    s.commit_wait(out[0].clone()).unwrap();
    let mut w = Changes::new(seed + 100);
    while out.len() < 60 {
        let mut group = Vec::new();
        for _ in 0..3 {
            let c = w.change();
            settle(&s);
            // Lines of a history in the bin are only deleted with it.
            if c[0].kind.name == "subtreeDelete"
                && let Value::Id(m) = c[0].values[0]
                && s.derived(|v| Ok(chat::message_entry(v, m)?.is_some() && bin::is_hidden(v, chat::owner_of(v, m)?)?)).unwrap()
            {
                continue;
            }
            if s.commit_wait(c.clone()).is_ok() {
                group.extend(c);
            }
            w.forget_missing(&s);
        }
        if !group.is_empty() {
            out.push(group);
        }
    }
    for t in CHATS {
        let e = emptied(Thing::Entity(t));
        if s.derived(|v| bin::is_hidden(v, t)).unwrap() && s.commit_wait(vec![e.clone()]).is_ok() {
            out.push(vec![e]);
        }
    }
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
    out
}

/// What is stored once `commits` are made and the background work is done: after each of them, or, if not `at_once`,
/// only a step now and then until the end.
fn finished(commits: &[Vec<Record>], at_once: bool, seed: u64) -> StoreResult<BTreeMap<Vec<u8>, Vec<u8>>> {
    let dir = temp_dir("late");
    let pool = Pool::simulated(16 << 10, 64 << 10, 2, 2, seed);
    // Records that cleaning moves have other positions in the entries.
    let s = Store::open_in(&dir, StoreConfig { live_fraction: 0.0, ..SMALL }, pool).unwrap();
    if !at_once {
        hold_background(&s, true);
    }
    let mut rng = Rng(seed);
    let mut step = || {
        let depths = rng.below(2) == 0;
        s.derive_now(move |v, o| {
            let p = &mut Default::default();
            let _ = if depths { sessions::depth_step(v, o, p)? } else { prune::step(v, o, p)? || hidden_lines::step(v, o, p)? };
            Ok(())
        })
        .unwrap();
    };
    for c in commits {
        s.commit_wait(c.clone())?;
        if at_once {
            settle(&s);
        } else if c.len() % 2 == 0 {
            step();
        }
    }
    hold_background(&s, false);
    settle(&s);
    let out = super::bin_tests::entries(&s);
    check(&s, &format!("seed {seed}, at once: {at_once}"));
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
    Ok(out)
}

#[test]
fn background_work_that_is_late_ends_the_same() {
    for seed in crate::keyspace::exec::sim_seeds(20) {
        let commits = commits(seed);
        let wanted = finished(&commits, true, seed).unwrap();
        assert_same(&wanted, &finished(&commits, false, seed).unwrap(), &format!("seed {seed}"));
    }
}

#[test]
fn the_indexes_survive_faults() {
    check_faults("whofault", commits, super::bin_tests::entries, check);
}

/// A store from before the lists of starts gets them once opened, and answers the same before that.
#[test]
fn a_store_without_lists_of_starts_gets_them() {
    for seed in crate::keyspace::exec::sim_seeds(10) {
        let dir = temp_dir("starts");
        let pool = Pool::simulated(16 << 10, 64 << 10, 2, 2, seed);
        let s = Store::open_in(&dir, SMALL, pool).unwrap();
        for c in commits(seed) {
            s.commit_wait(c).unwrap();
        }
        settle(&s);
        let wanted = super::bin_tests::entries(&s);
        hold_background(&s, true);
        s.derive_now(|v, o| {
            use super::ends::{START_LINES, START_LISTED, START_ORDER, START_WAITING, STARTS_FROM};
            for list in [
                START_LISTED,
                START_ORDER,
                START_LINES,
                STARTS_FROM,
                START_WAITING,
            ] {
                let p = key::of(list);
                for (k, _) in v.scan(&p, &key::prefix_end(&p), usize::MAX)? {
                    o.del(k);
                }
            }
            Ok(())
        })
        .unwrap();
        check(&s, &format!("seed {seed}, without the lists"));
        hold_background(&s, false);
        settle(&s);
        check(&s, &format!("seed {seed}, with the lists"));
        assert_same(
            &wanted,
            &super::bin_tests::entries(&s),
            &format!("seed {seed}"),
        );
        drop(s);
        fs::remove_dir_all(&dir).unwrap();
    }
}
