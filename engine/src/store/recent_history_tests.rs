use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;

use super::chat;
use super::recent_history::{self, Entry};
use super::*;
use crate::log::format::{Value, kind_by_name, wtf8_from_utf16};

fn temp_dir(name: &str) -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    let dir = st_test_run_root::run_root().join(format!(
        "st-engine-leaves-{}-{name}-{}",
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

fn opt(v: Option<u64>) -> Value {
    v.map_or(Value::Absent, Value::Id)
}

const USER: u64 = 1;

/// A store with sessions 1 to 4 and user 1, and the messages it has written, by id: (tree, parent).
struct Chats {
    s: Store,
    dir: PathBuf,
    next: u64,
    time: i64,
    msgs: HashMap<u64, (u64, Option<u64>)>,
}

impl Chats {
    fn open(name: &str) -> Chats {
        let dir = temp_dir(name);
        let s = Store::open_in(&dir, SMALL, pool()).unwrap();
        let mut recs = Vec::new();
        for ses in 1..=4u64 {
            recs.push(rec(
                "keyMap",
                vec![
                    Value::Sel(chat::KEYED_SESSION, ses),
                    Value::Bytes(format!("session-{ses}").into_bytes()),
                ],
            ));
        }
        recs.push(rec(
            "keyMap",
            vec![
                Value::Sel(chat::KEYED_USER, USER),
                Value::Bytes(b"user".to_vec()),
            ],
        ));
        s.commit_wait(recs).unwrap();
        Chats {
            s,
            dir,
            next: 100,
            time: 1_700_000_000_000,
            msgs: HashMap::new(),
        }
    }

    fn append_rec(&mut self, ses: Option<u64>, tree: u64, parent: Option<u64>) -> (u64, Record) {
        self.append_flagged(ses, tree, parent, 0)
    }

    fn append_flagged(&mut self, ses: Option<u64>, tree: u64, parent: Option<u64>, flags: u64) -> (u64, Record) {
        let m = self.next;
        self.next += 1;
        self.time += 1;
        self.msgs.insert(m, (tree, parent));
        let text: Vec<u8> = wtf8_from_utf16(&format!("m{m}").encode_utf16().collect::<Vec<_>>());
        (
            m,
            rec(
                "messageAppend",
                vec![
                    Value::Id(m),
                    opt(parent),
                    Value::Id(tree),
                    Value::Absent,
                    Value::Absent,
                    Value::Time(self.time),
                    Value::Text(text),
                    Value::UInt(flags),
                    opt(ses),
                    Value::Id(USER),
                    Value::Absent,
                ],
            ),
        )
    }

    /// Sends a message as session `ses`, which moves there.
    fn send(&mut self, ses: u64, tree: u64, parent: Option<u64>) -> u64 {
        let (m, r) = self.append_rec(Some(ses), tree, parent);
        self.s.commit_wait(vec![r]).unwrap();
        m
    }

    /// Sends a message the user wrote as session `ses`, which moves there.
    fn send_own(&mut self, ses: u64, tree: u64, parent: Option<u64>) -> u64 {
        let (m, r) = self.append_flagged(Some(ses), tree, parent, 1 << chat::FLAG_IS_USER);
        self.s.commit_wait(vec![r]).unwrap();
        m
    }

    /// A chain of `n` messages below `parent`, sent by no session; the last of them.
    fn chain(&mut self, tree: u64, parent: Option<u64>, n: usize) -> u64 {
        let mut at = parent;
        let mut recs = Vec::new();
        for _ in 0..n {
            let (m, r) = self.append_rec(None, tree, at);
            recs.push(r);
            at = Some(m);
        }
        self.s.commit_wait(recs).unwrap();
        at.unwrap()
    }

    fn go(&self, ses: u64, m: u64) {
        self.s
            .commit_wait(vec![rec(
                "pointerMove",
                vec![Value::Id(ses), Value::Id(USER), Value::Id(m)],
            )])
            .unwrap();
    }

    fn entries(&self, tree: Option<u64>) -> Vec<Entry> {
        self.s
            .derived(|v| recent_history::entries(v, tree, None, usize::MAX))
            .unwrap()
            .into_iter()
            .map(|(_, e)| e)
            .collect()
    }

    fn leaves(&self, tree: u64, split: Option<u64>) -> Vec<u64> {
        self.s
            .derived(|v| recent_history::group_leaves(v, tree, split, None, usize::MAX))
            .unwrap()
            .into_iter()
            .map(|(_, m, _)| m)
            .collect()
    }

    fn naive_common(&self, a: u64, b: u64) -> Option<u64> {
        let mut above = Vec::new();
        let mut cur = Some(a);
        while let Some(c) = cur {
            above.push(c);
            cur = self.msgs[&c].1;
        }
        let mut cur = Some(b);
        while let Some(c) = cur {
            if above.contains(&c) {
                return Some(c);
            }
            cur = self.msgs[&c].1;
        }
        None
    }

    fn close(self) {
        drop(self.s);
        fs::remove_dir_all(&self.dir).unwrap();
    }
}

/// What an entry shows, without its activity: a message tabs are at, or a group's split, latest leaf and count.
#[derive(Debug, PartialEq)]
enum Displayed {
    At(u64, u64),
    Group(u64, Option<u64>, u64, u64),
}

fn displayed(entries: Vec<Entry>) -> Vec<Displayed> {
    entries
        .into_iter()
        .map(|e| match e {
            Entry::At { tree, at, .. } => Displayed::At(tree, at),
            Entry::Group {
                tree,
                split,
                latest,
                leaves,
                ..
            } => Displayed::Group(tree, split, latest, leaves),
        })
        .collect()
}

#[test]
fn swipe_of_last_message_is_no_tip()
 {
    let mut c = Chats::open("swipes");
    let me = 1;
    let g = c.send(1, 1, None);
    let u = c.send(1, 1, Some(g));
    let r1 = c.send(1, 1, Some(u));
    let r2 = c.send(1, 1, Some(u));
    assert_eq!(
        displayed(c.entries(Some(me))),
        vec![Displayed::At(me, r2)],
        "a swipe leaves no leaf"
    );
    c.go(1, r1);
    assert_eq!(
        displayed(c.entries(Some(me))),
        vec![Displayed::At(me, r1)],
        "nor does going back to one"
    );
    let u2 = c.send(1, 1, Some(r1));
    let r3 = c.send(1, 1, Some(u2));
    c.go(1, r2);
    assert_eq!(
        displayed(c.entries(Some(me))),
        vec![Displayed::At(me, r2), Displayed::Group(me, Some(u), r3, 1)],
        "the line left ends at r3, which branches off u"
    );
    let u3 = c.send(1, 1, Some(r2));
    let r4 = c.send(1, 1, Some(u3));
    c.go(1, r3);
    assert_eq!(
        displayed(c.entries(Some(me))),
        vec![Displayed::At(me, r3), Displayed::Group(me, Some(u), r4, 1)],
        "the place gone back to is no leaf while the chat is at it"
    );
    c.go(1, r4);
    assert_eq!(
        displayed(c.entries(Some(me))),
        vec![Displayed::At(me, r4), Displayed::Group(me, Some(u), r3, 1)]
    );
    let r5 = c.send(1, 1, Some(u2));
    assert_eq!(
        displayed(c.entries(Some(me))),
        vec![Displayed::At(me, r5), Displayed::Group(me, Some(u), r4, 2)],
        "r4 is left for r5, which branches off u too"
    );
    assert_eq!(c.leaves(me, Some(u)), vec![r4, r3]);
    c.close();
}

#[test]
fn moving_from_tip_splits_or_ends_it() {
    let mut c = Chats::open("continue");
    let me = 1;
    let g = c.send(1, 1, None);
    let a = c.send(1, 1, Some(g));
    let b = c.send(1, 1, Some(a));
    let d = c.send(1, 1, Some(b));
    c.go(1, a);
    assert_eq!(
        displayed(c.entries(Some(me))),
        vec![Displayed::At(me, a), Displayed::Group(me, Some(a), d, 1)]
    );
    c.go(1, d);
    assert_eq!(
        displayed(c.entries(Some(me))),
        vec![Displayed::At(me, d)],
        "back at the leaf, it is where the chat is"
    );
    let e = c.send(1, 1, Some(d));
    c.go(1, b);
    assert_eq!(
        displayed(c.entries(Some(me))),
        vec![Displayed::At(me, b), Displayed::Group(me, Some(b), e, 1)],
        "the line went on to e"
    );
    let x = c.send(1, 1, None);
    assert_eq!(
        displayed(c.entries(Some(me))),
        vec![
            Displayed::At(me, x),
            Displayed::Group(me, None, b, 1),
            Displayed::Group(me, Some(b), e, 1)
        ],
        "another opening splits off at the tree's root"
    );
    c.close();
}

#[test]
fn jump_splits_at_common_ancestor() {
    let mut c = Chats::open("distant");
    let me = 1;
    let fork = c.chain(1, None, 37);
    let left = c.chain(1, Some(fork), 61);
    let right = c.chain(1, Some(fork), 45);
    c.go(1, left);
    c.go(1, right);
    assert_eq!(
        displayed(c.entries(Some(me))),
        vec![Displayed::At(me, right), Displayed::Group(me, Some(fork), left, 1)]
    );
    let mut seed = 7u64;
    let mut next = |n: u64| {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (seed >> 33) % n
    };
    for _ in 0..300 {
        let ids: Vec<u64> = c.msgs.keys().copied().collect();
        let parent = ids[next(ids.len() as u64) as usize];
        c.chain(1, Some(parent), 1 + next(4) as usize);
    }
    let ids: Vec<u64> = c.msgs.keys().copied().collect();
    for _ in 0..400 {
        let (a, b) = (
            ids[next(ids.len() as u64) as usize],
            ids[next(ids.len() as u64) as usize],
        );
        let found = c.s.derived(|v| recent_history::closest_common(v, 1, a, b)).unwrap();
        assert_eq!(found, c.naive_common(a, b), "{a} and {b}");
    }
    c.close();
}

#[test]
fn deleted_tip_leaves_its_group() {
    let mut c = Chats::open("deletes");
    let me = 1;
    let g = c.send(1, 1, None);
    let u = c.send(1, 1, Some(g));
    let a = c.chain(1, Some(u), 2);
    let b = c.chain(1, Some(u), 2);
    let d = c.chain(1, Some(u), 2);
    c.go(1, a);
    c.go(1, b);
    c.go(1, d);
    assert_eq!(c.leaves(me, Some(u)), vec![b, a]);
    let delete = |m: u64| {
        rec(
            "messageDelete",
            vec![Value::Id(m), Value::Absent, Value::Absent, Value::Time(1)],
        )
    };
    c.s.commit_wait(vec![delete(b)]).unwrap();
    assert_eq!(
        displayed(c.entries(Some(me))),
        vec![Displayed::At(me, d), Displayed::Group(me, Some(u), a, 1)]
    );
    c.s.commit_wait(vec![delete(a)]).unwrap();
    assert_eq!(displayed(c.entries(Some(me))), vec![Displayed::At(me, d)]);
    let above = c.msgs[&d].1.unwrap();
    c.s.commit_wait(vec![delete(d)]).unwrap();
    assert_eq!(displayed(c.entries(Some(me))), vec![Displayed::At(me, above)]);
    c.close();
}

#[test]
fn removed_split_hands_groups_to_parent() {
    let mut c = Chats::open("degraft");
    let me = 1;
    let g = c.send(1, 1, None);
    let u = c.send(1, 1, Some(g));
    let mid = c.send(1, 1, Some(u));
    let a = c.chain(1, Some(mid), 3);
    let b = c.chain(1, Some(mid), 2);
    let elsewhere = c.chain(1, Some(u), 3);
    c.go(1, a);
    c.go(1, b);
    c.go(1, elsewhere);
    assert_eq!(
        displayed(c.entries(Some(me))),
        vec![
            Displayed::At(me, elsewhere),
            Displayed::Group(me, Some(u), b, 1),
            Displayed::Group(me, Some(mid), a, 1)
        ]
    );
    let below: Vec<u64> = c
        .msgs
        .iter()
        .filter(|(_, (_, p))| *p == Some(mid))
        .map(|(m, _)| *m)
        .collect();
    let mut recs: Vec<Record> = below
        .iter()
        .map(|m| {
            rec(
                "messageParent",
                vec![Value::Id(*m), Value::Id(u), Value::Absent, Value::Absent],
            )
        })
        .collect();
    recs.push(rec(
        "messageDelete",
        vec![Value::Id(mid), Value::Absent, Value::Absent, Value::Time(1)],
    ));
    c.s.commit_wait(recs).unwrap();
    assert_eq!(
        displayed(c.entries(Some(me))),
        vec![Displayed::At(me, elsewhere), Displayed::Group(me, Some(u), b, 2)]
    );
    assert_eq!(c.leaves(me, Some(u)), vec![b, a]);
    c.close();
}

#[test]
fn tree_entries_merge_by_activity() {
    let mut c = Chats::open("all");
    let (one, two) = (1, 2);
    let g1 = c.send(1, 1, None);
    let a1 = c.chain(1, Some(g1), 2);
    let g2 = c.send(2, 2, None);
    let a2 = c.chain(2, Some(g2), 2);
    c.go(1, a1);
    let b1 = c.send(1, 1, Some(g1));
    c.go(2, a2);
    let b2 = c.send(2, 2, Some(g2));
    assert_eq!(
        displayed(c.entries(None)),
        vec![
            Displayed::At(two, b2),
            Displayed::Group(two, Some(g2), a2, 1),
            Displayed::At(one, b1),
            Displayed::Group(one, Some(g1), a1, 1),
        ]
    );
    c.go(1, a1);
    assert_eq!(
        displayed(c.entries(None)),
        vec![
            Displayed::At(one, a1),
            Displayed::At(two, b2),
            Displayed::Group(two, Some(g2), a2, 1)
        ],
        "b1 is an alternative of where it went, and a1 no leaf while the chat is at it"
    );
    let all =
        c.s.derived(|v| recent_history::entries(v, None, None, usize::MAX))
            .unwrap();
    let mut paged = Vec::new();
    let mut before: Option<Vec<u8>> = None;
    loop {
        let page =
            c.s.derived(|v| recent_history::entries(v, None, before.as_deref(), 1))
                .unwrap();
        let Some((k, e)) = page.into_iter().next() else {
            break;
        };
        paged.push(e);
        before = Some(k);
    }
    assert_eq!(paged, all.into_iter().map(|(_, e)| e).collect::<Vec<_>>());
    let one_only =
        c.s.derived(|v| recent_history::entries(v, Some(two), None, usize::MAX))
            .unwrap();
    assert!(
        c.s.derived(|v| recent_history::entries(v, Some(one), Some(&one_only[0].0), 1))
            .is_err()
    );
    c.close();
}

#[test]
fn every_tab_ends_lines_of_its_tree() {
    let mut c = Chats::open("tabs");
    let g = c.send(1, 1, None);
    let a = c.chain(1, Some(g), 2);
    let b = c.chain(1, Some(g), 2);
    c.go(1, a);
    c.go(2, b);
    assert_eq!(
        displayed(c.entries(Some(1))),
        vec![Displayed::At(1, b), Displayed::At(1, a)],
        "each tab's place is a tip"
    );
    c.go(1, b);
    assert_eq!(
        displayed(c.entries(Some(1))),
        vec![Displayed::At(1, b), Displayed::Group(1, Some(g), a, 1)],
        "two tabs at one message are one entry"
    );
    c.go(2, a);
    assert_eq!(
        displayed(c.entries(Some(1))),
        vec![Displayed::At(1, a), Displayed::At(1, b)],
        "a message another tab is at is no leaf"
    );
    c.s.commit_wait(vec![rec("positionDelete", vec![Value::Id(2)])])
        .unwrap();
    assert_eq!(
        displayed(c.entries(Some(1))),
        vec![Displayed::Group(1, c.msgs[&a].1, a, 1), Displayed::At(1, b)],
        "a gone tab's place stays a tip"
    );
    c.close();
}

#[test]
fn a_message_the_user_wrote_is_a_tip() {
    let mut c = Chats::open("own");
    let g = c.send(1, 1, None);
    let u1 = c.send_own(1, 1, Some(g));
    let u2 = c.send_own(1, 1, Some(g));
    assert_eq!(
        displayed(c.entries(Some(1))),
        vec![Displayed::At(1, u2), Displayed::Group(1, Some(g), u1, 1)],
        "u1 has no reply, and stays a tip when its alternative is sent"
    );
    c.go(1, g);
    assert_eq!(
        displayed(c.entries(Some(1))),
        vec![Displayed::At(1, g), Displayed::Group(1, Some(g), u2, 2)],
        "nor does going back above it end it"
    );
    let r = c.send(1, 1, Some(g));
    let r2 = c.send(1, 1, Some(g));
    assert_eq!(c.leaves(1, Some(g)), vec![u2, u1], "a reply's alternative is still no tip: {r}, {r2}");
    c.close();
}

fn build(s: &Store, batch: usize) -> usize {
    let mut steps = 0;
    loop {
        let (tx, rx) = std::sync::mpsc::channel();
        s.recent_history_build_step(batch, Box::new(move |r| drop(tx.send(r))));
        steps += 1;
        if !rx.recv().unwrap().unwrap() {
            return steps;
        }
    }
}

#[test]
fn build_rebuilds_from_moves() {
    let mut c = Chats::open("conversion");
    let g = c.send(1, 1, None);
    let u = c.send(1, 1, Some(g));
    let a = c.chain(1, Some(u), 3);
    let b = c.chain(1, Some(u), 2);
    let _ = c.send(1, 1, Some(b));
    c.go(1, a);
    c.go(1, g);
    let h = c.send(2, 2, None);
    let x = c.chain(2, Some(h), 4);
    c.go(2, x);
    c.go(2, h);
    let _ = c.send(2, 2, Some(h));
    c.go(1, b);
    let read = |s: &Store| {
        s.derived(|v| {
            let all = recent_history::entries(v, None, None, usize::MAX)?;
            let mut groups = Vec::new();
            for (_, e) in &all {
                if let Entry::Group { tree, split, .. } = e {
                    groups.push(recent_history::group_leaves(v, *tree, *split, None, usize::MAX)?);
                }
            }
            Ok((all, groups))
        })
        .unwrap()
    };
    let built = read(&c.s);
    assert!(built.0.len() >= 4);
    assert!(build(&c.s, 3) > 1, "a store from before it is built in bounded steps");
    assert_eq!(read(&c.s), built, "it builds what the writes kept");
    assert_eq!(build(&c.s, 1000), 1, "a built store is not built again");
    assert_eq!(read(&c.s), built);
    c.close();
}

#[test]
fn message_and_reply_in_one_commit_continue() {
    let mut c = Chats::open("one-commit");
    let me = 1;
    let g = c.send(1, 1, None);
    let a = c.chain(1, Some(g), 2);
    c.go(1, a);
    let (u, ur) = c.append_rec(Some(1), 1, Some(g));
    let (r, rr) = c.append_rec(Some(1), 1, Some(u));
    c.s.commit_wait(vec![ur, rr]).unwrap();
    assert_eq!(
        displayed(c.entries(Some(me))),
        vec![Displayed::At(me, r), Displayed::Group(me, Some(g), a, 1)]
    );
    c.s.commit_wait(vec![rec(
        "pointerRoot",
        vec![
            Value::Id(1),
            Value::Id(USER),
            Value::Id(1),
            Value::Time(c.time),
        ],
    )])
    .unwrap();
    assert_eq!(
        displayed(c.entries(Some(me))),
        vec![
            Displayed::Group(me, None, r, 1),
            Displayed::Group(me, Some(g), a, 1)
        ],
        "at the tree's root the chat shows no message of its own"
    );
    c.close();
}

#[test]
fn a_retired_chat_record_is_refused() {
    let c = Chats::open("retired");
    let refused = c.s.commit_wait(vec![rec(
        "currentChat",
        vec![Value::Id(1), Value::Id(USER), Value::Id(1), Value::Absent],
    )]);
    assert!(refused.is_err());
    c.close();
}
