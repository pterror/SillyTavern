use super::chat::{self, APPEND_OWNER};
use super::order::{self, List};
use super::derive::{Loc, View};
use super::kinds::{Owner, bytes, key, parse_loc, parse_varints, text_value_of};
use super::library::field_after;
use super::sessions::{self, Fork};
use super::{StoreError, prune, state, stats};
use crate::keyspace::val::{get_u64, max_value};
use crate::log::format::{FieldRef, Value};

#[derive(Debug, Clone, PartialEq)]
pub enum Js {
    Null,
    Bool(bool),
    Num(f64),
    Big(u64),
    Text(Vec<u8>),
    Bytes(Vec<u8>),
    Arr(Vec<Js>),
    Obj(Vec<(&'static str, Js)>),
}

fn opt_big(v: Option<u64>) -> Js {
    v.map_or(Js::Null, Js::Big)
}

pub(super) fn field_js(f: &FieldRef) -> Js {
    match f {
        FieldRef::Code(c) => Js::Num(*c as f64),
        FieldRef::Key(k) => Js::Text(k.clone()),
    }
}

fn field_version(view: &View, m: u64, f: &FieldRef) -> Result<Js, StoreError> {
    Ok(super::basis::message_field_version(view, m, f)?.map_or(Js::Null, Js::Big))
}

/// Each message's texts, values and times, each with its `super::basis` version. A damaged one still has its place:
/// `owner` (null if no message of its line can be read), `parent` and `replies`.
pub fn messages(view: &View, ids: &[u64]) -> Result<Js, StoreError> {
    messages_with(view, ids, false)
}

/// `binned`: also those in the bin.
pub fn messages_with(view: &View, ids: &[u64], binned: bool) -> Result<Js, StoreError> {
    let items = super::damage::each_js(view.log, ids, &|ids| messages_batch(view, ids, binned))?;
    let Js::Arr(mut items) = items else {
        unreachable!("a batch is a list")
    };
    for (item, &m) in items.iter_mut().zip(ids) {
        let Js::Obj(fields) = item else { continue };
        if !fields.iter().any(|(name, _)| *name == "damaged") {
            continue;
        }
        let owner = super::damage::readable(view.log, || chat::owner_of(view, m))?;
        let parent = chat::message_entry(view, m)?.and_then(|(_, parent)| parent);
        fields.push(("owner", opt_big(owner)));
        fields.push(("parent", opt_big(parent)));
        fields.push(("replies", Js::Num(order::count(view, List::children(m))? as f64)));
    }
    Ok(Js::Arr(items))
}

fn messages_batch(view: &View, ids: &[u64], binned: bool) -> Result<Vec<Js>, StoreError> {
    let entries = chat::message_entries(view, ids)?;
    let found: Vec<usize> = (0..ids.len()).filter(|&i| entries[i].is_some()).collect();
    let fids: Vec<u64> = found.iter().map(|&i| ids[i]).collect();
    let locs: Vec<(Loc, Option<u64>)> = found.iter().map(|&i| entries[i].unwrap()).collect();
    let shapes = chat::shapes(view, &fids)?;
    let records = view.records(&locs.iter().map(|(l, _)| l.pos).collect::<Vec<_>>())?;
    let depth_keys: Vec<Vec<u8>> = fids.iter().map(|m| key::id(sessions::DEPTH, *m)).collect();
    let depths = view.get_many(&depth_keys)?;
    let keyed: Vec<usize> = (0..fids.len()).filter(|&j| shapes[j].keyed).collect();
    let key_locs = view.get_many(
        &keyed
            .iter()
            .map(|&j| chat::key_of_key(chat::KEYED_MESSAGE, fids[j]))
            .collect::<Vec<_>>(),
    )?;
    let key_positions = key_locs
        .iter()
        .map(|b| {
            Ok(parse_loc(b.as_deref().ok_or_else(|| {
                StoreError::Entry("message shape says it has a key, but none is stored".into())
            })?)?
            .pos)
        })
        .collect::<Result<Vec<_>, StoreError>>()?;
    let key_records = view.records(&key_positions)?;
    let mut old_keys: Vec<Option<Vec<u8>>> = vec![None; fids.len()];
    for (n, &j) in keyed.iter().enumerate() {
        old_keys[j] = Some(bytes(&key_records[n], 1).to_vec());
    }
    let mut out: Vec<Js> = vec![Js::Null; ids.len()];
    let mut pending = std::collections::HashMap::new();
    for (j, &i) in found.iter().enumerate() {
        let m = fids[j];
        let r = &records[j];
        let owner = super::kinds::id(r, APPEND_OWNER);
        let p = match pending.get(&owner) {
            Some(p) => *p,
            None => {
                let p = super::hidden_lines::any_in(view, owner)?;
                pending.insert(owner, p);
                p
            }
        };
        let shown = binned && super::hidden_lines::is_hidden(view, owner, m)?;
        if p && !shown && prune::doomed(view, owner, m)? {
            continue;
        }
        let shape = shapes[j];
        let h = Owner::Message(m);
        let mut texts = Vec::new();
        let mut values = Vec::new();
        let mut times = Vec::new();
        let mut branches = Vec::new();
        let mut speaker = chat::speaker_in(r)?;
        if shape.extras == 0 {
            if chat::text_in_append(super::kinds::id(r, chat::APPEND_FLAGS)) {
                texts.push(Js::Obj(vec![
                    ("field", Js::Num(chat::MES as f64)),
                    ("text", Js::Text(bytes(r, chat::APPEND_TEXT).to_vec())),
                    ("version", Js::Big(locs[j].0.pos)),
                ]));
            }
        } else {
            let tp = key::id(key::MSG_TEXT, m);
            for (k, _) in view.scan(&tp, &key::prefix_end(&tp), usize::MAX)? {
                let f = field_after(&k, key::MSG_TEXT)?;
                let t = text_value_of(view, h, &f)?.unwrap_or_default();
                texts.push(Js::Obj(vec![
                    ("field", field_js(&f)),
                    ("text", Js::Text(t)),
                    ("version", field_version(view, m, &f)?),
                ]));
            }
            let vp = key::id(key::MSG_VALUE, m);
            let vs = view.scan(&vp, &key::prefix_end(&vp), usize::MAX)?;
            let vrecs = view.records(
                &vs.iter()
                    .map(|(_, v)| parse_loc(v).map(|l| l.pos))
                    .collect::<Result<Vec<_>, _>>()?,
            )?;
            for ((k, _), vr) in vs.iter().zip(vrecs) {
                let f = field_after(k, key::MSG_VALUE)?;
                if f == FieldRef::Code(chat::SPEAKER)
                    && let Some(s) = chat::parse_speaker(bytes(&vr, 2))
                {
                    speaker = s;
                }
                values.push(Js::Obj(vec![
                    ("field", field_js(&f)),
                    ("json", Js::Text(bytes(&vr, 2).to_vec())),
                    ("version", field_version(view, m, &f)?),
                ]));
            }
            let mp = key::id(key::MSG_TIME, m);
            let ts = view.scan(&mp, &key::prefix_end(&mp), usize::MAX)?;
            let trecs = view.records(
                &ts.iter()
                    .map(|(_, v)| parse_loc(v).map(|l| l.pos))
                    .collect::<Result<Vec<_>, _>>()?,
            )?;
            for ((k, _), tr) in ts.iter().zip(trecs) {
                let f = field_after(k, key::MSG_TIME)?;
                let d = match tr.values[2] {
                    Value::Int(d) => d,
                    _ => unreachable!("checked by Record::new"),
                };
                times.push(Js::Obj(vec![
                    ("field", field_js(&f)),
                    ("delta", Js::Num(d as f64)),
                    ("version", field_version(view, m, &f)?),
                ]));
            }
            branches = sessions::branches_from(view, m)?
                .into_iter()
                .map(Js::Big)
                .collect();
        }
        let itemized = if shape.itemized {
            match chat::itemization(view, m)? {
                Some((raw, _)) => Js::Obj(vec![("raw", Js::Bool(raw))]),
                None => Js::Null,
            }
        } else {
            Js::Null
        };
        let opt_id = |i: usize| match r.values[i] {
            Value::Id(v) => Js::Big(v),
            _ => Js::Null,
        };
        let opt_text = |i: usize| match &r.values[i] {
            Value::Text(t) => Js::Text(t.clone()),
            _ => Js::Null,
        };
        let time = match r.values[chat::APPEND_TIME] {
            Value::Time(t) => t,
            _ => unreachable!("checked by Record::new"),
        };
        let depth = match &depths[j] {
            Some(b) => Js::Big(parse_varints::<3>(b)?[0]),
            None => Js::Null,
        };
        out[i] = Js::Obj(vec![
            ("id", Js::Big(m)),
            ("parent", opt_big(locs[j].1)),
            ("owner", Js::Big(super::kinds::id(r, APPEND_OWNER))),
            ("speaker", speaker_js(speaker)),
            ("name", opt_text(4)),
            ("time", Js::Num(time as f64)),
            (
                "flags",
                Js::Num(super::kinds::id(r, chat::APPEND_FLAGS) as f64),
            ),
            ("session", opt_id(chat::APPEND_SESSION)),
            ("user", Js::Big(super::kinds::id(r, chat::APPEND_USER))),
            (
                "sendKey",
                match &r.values[chat::APPEND_SEND_KEY] {
                    Value::Bytes(b) => Js::Bytes(b.clone()),
                    _ => Js::Null,
                },
            ),
            ("depth", depth),
            ("texts", Js::Arr(texts)),
            ("values", Js::Arr(values)),
            ("times", Js::Arr(times)),
            ("itemized", itemized),
            ("branches", Js::Arr(branches)),
            ("oldKey", old_keys[j].take().map_or(Js::Null, Js::Text)),
            ("replies", Js::Num(shape.replies as f64)),
        ]);
    }
    Ok(out)
}

pub fn children(
    view: &View,
    parent: Option<u64>,
    tree: u64,
    group: u64,
    after: Option<u64>,
    from: Option<u64>,
    limit: usize,
) -> Result<Js, StoreError> {
    let list = match parent {
        Some(p) => List::children(p),
        None => List::roots(tree, group),
    };
    let start = match (after, from) {
        (Some(a), _) => {
            if !order::contains(view, list, a)? {
                return Err(StoreError::Rejected(format!("message {a} isn't among these")));
            }
            order::next(view, list, a)?
        }
        (None, Some(rank)) => order::at_rank(view, list, rank)?,
        (None, None) => order::first(view, list)?,
    };
    let mut ids = match start {
        Some(s) => order::page_from(view, list, s, limit + 1)?,
        None => Vec::new(),
    };
    let more = ids.len() > limit;
    ids.truncate(limit);
    Ok(Js::Obj(vec![
        ("ids", Js::Arr(ids.into_iter().map(Js::Big).collect())),
        ("more", Js::Bool(more)),
        ("total", Js::Num(order::count(view, list)? as f64)),
    ]))
}

/// Per message: 1-based rank among its alternatives, and the alternative count. Null for a missing message.
pub fn ranks(view: &View, ids: &[u64]) -> Result<Js, StoreError> {
    let mut out = Vec::new();
    for &m in ids {
        if chat::message_entry(view, m)?.is_none() {
            out.push(Js::Null);
            continue;
        }
        let list = chat::list_of(view, m)?;
        if !order::contains(view, list, m)? {
            out.push(Js::Null);
            continue;
        }
        out.push(Js::Obj(vec![
            ("rank", Js::Num(order::rank(view, list, m)? as f64)),
            ("total", Js::Num(order::count(view, list)? as f64)),
            ("group", Js::Big(list.group())),
        ]));
    }
    Ok(Js::Arr(out))
}

/// `tree`'s opening groups, ascending, as `{ group, count, first }`.
pub fn root_groups(view: &View, tree: u64) -> Result<Js, StoreError> {
    let mut out = Vec::new();
    for g in order::root_groups(view, tree)? {
        let list = List::roots(tree, g);
        out.push(Js::Obj(vec![
            ("group", Js::Big(g)),
            ("count", Js::Num(order::count(view, list)? as f64)),
            ("first", opt_big(order::first(view, list)?)),
        ]));
    }
    Ok(Js::Arr(out))
}

pub fn path(view: &View, at: Option<u64>) -> Result<Js, StoreError> {
    Ok(Js::Arr(
        chat::path_to(view, at)?.into_iter().map(Js::Big).collect(),
    ))
}

pub fn landing(view: &View, tree: u64, s: Option<u64>, u: Option<u64>) -> Result<Js, StoreError> {
    Ok(opt_big(sessions::landing(view, s, u, tree)?))
}

pub fn followed(
    view: &View,
    tree: u64,
    at: Option<u64>,
    s: Option<u64>,
    u: Option<u64>,
) -> Result<Js, StoreError> {
    let f = match at {
        Some(m) => Fork::Message(m),
        None => Fork::Root(tree),
    };
    Ok(opt_big(sessions::followed(view, s, u, f)?))
}

fn position_name(view: &View, p: u64) -> Result<Js, StoreError> {
    match view.get(&key::id(key::POSITION_NAME, p))? {
        Some(b) => Ok(Js::Text(
            bytes(&view.record(parse_loc(&b)?.pos)?.0, 1).to_vec(),
        )),
        None => Ok(Js::Null),
    }
}

pub fn sessions(view: &View, ids: &[u64]) -> Result<Js, StoreError> {
    super::damage::each_js(view.log, ids, &|ids| sessions_batch(view, ids))
}

fn sessions_batch(view: &View, ids: &[u64]) -> Result<Vec<Js>, StoreError> {
    let mut out = Vec::new();
    for &s in ids {
        let key = chat::key_by_id(view, chat::KEYED_SESSION, s)?;
        let Some(key) = key else {
            out.push(Js::Null);
            continue;
        };
        let (tree, at, binned) = match sessions::session_pointer(view, s)? {
            Some((t, a)) => (Js::Big(t), opt_big(a), super::bin::is_hidden(view, t)?),
            None => (Js::Null, Js::Null, false),
        };
        out.push(Js::Obj(vec![
            ("binned", Js::Bool(binned)),
            ("id", Js::Big(s)),
            ("key", Js::Text(key)),
            ("name", position_name(view, s)?),
            ("tree", tree),
            ("at", at),
            (
                "cursor",
                sessions::cursor(view, s)?.map_or(Js::Null, |n| Js::Num(n as f64)),
            ),
            ("length", Js::Num(sessions::history_len(view, s)? as f64)),
        ]))
    }
    Ok(out)
}

pub fn session_in_tree(view: &View, s: u64, tree: u64) -> Result<Js, StoreError> {
    Ok(match sessions::session_in_tree(view, s, tree)? {
        Some(at) => Js::Obj(vec![("at", opt_big(at))]),
        None => Js::Null,
    })
}

pub fn user_in_tree(view: &View, u: u64, tree: u64) -> Result<Js, StoreError> {
    Ok(match sessions::user_in_tree(view, u, tree)? {
        Some((s, at)) => Js::Obj(vec![
            (
                "session",
                if s == sessions::NO_SESSION {
                    Js::Null
                } else {
                    Js::Big(s)
                },
            ),
            ("at", opt_big(at)),
        ]),
        None => Js::Null,
    })
}

pub fn history(view: &View, s: u64, from: u64, limit: usize) -> Result<Js, StoreError> {
    Ok(Js::Arr(
        sessions::history(view, s, from, limit)?
            .into_iter()
            .map(|(n, t, deleted)| {
                let (target, tree) = match t {
                    sessions::Target::Message(m) => (Js::Big(m), Js::Null),
                    sessions::Target::Root(t) => (Js::Null, Js::Big(t)),
                };
                Js::Obj(vec![
                    ("n", Js::Num(n as f64)),
                    ("target", target),
                    ("tree", tree),
                    ("deleted", Js::Bool(deleted)),
                ])
            })
            .collect(),
    ))
}

pub fn history_step(view: &View, s: u64, back: bool) -> Result<Js, StoreError> {
    Ok(match sessions::step_target(view, s, back)? {
        Some((n, t)) => {
            let (target, tree) = match t {
                sessions::Target::Message(m) => (Js::Big(m), Js::Null),
                sessions::Target::Root(t) => (Js::Null, Js::Big(t)),
            };
            Js::Obj(vec![
                ("n", Js::Num(n as f64)),
                ("target", target),
                ("tree", tree),
            ])
        }
        None => Js::Null,
    })
}

/// The card greeting selected at `tree`'s root for session `s` and user `u` (`sessions::selected`) as
/// `{ card, index }`; null when what holds there is a stored opening, or nothing does.
pub fn root_greeting(view: &View, tree: u64, s: Option<u64>, u: Option<u64>) -> Result<Js, StoreError> {
    Ok(match sessions::selected(view, s, u, Fork::Root(tree))? {
        Some(sessions::Chosen::Greeting { card, index }) => {
            Js::Obj(vec![("card", Js::Big(card)), ("index", Js::Num(index as f64))])
        }
        _ => Js::Null,
    })
}

fn order_page(list: Vec<(u64, u64)>) -> Js {
    Js::Arr(
        list.into_iter()
            .map(|(pos, s)| Js::Obj(vec![("position", Js::Big(pos)), ("session", Js::Big(s))]))
            .collect(),
    )
}

pub fn recent(view: &View, before: Option<u64>, limit: usize) -> Result<Js, StoreError> {
    Ok(order_page(sessions::recent(view, before, limit)?))
}

pub fn in_tree(
    view: &View,
    tree: u64,
    before: Option<u64>,
    limit: usize,
) -> Result<Js, StoreError> {
    Ok(order_page(sessions::in_tree(view, tree, before, limit)?))
}

pub fn message_count(view: &View, tree: u64, at: Option<u64>) -> Result<Js, StoreError> {
    let (n, estimate) = sessions::message_count(view, tree, at)?;
    Ok(Js::Obj(vec![
        ("count", Js::Num(n as f64)),
        ("estimate", Js::Bool(estimate)),
    ]))
}

pub fn within(view: &View, message: u64, at: u64) -> Result<Js, StoreError> {
    if chat::message_entry(view, at)?.is_none() || chat::message_entry(view, message)?.is_none() {
        return Ok(Js::Bool(false));
    }
    let tree = sessions::tree_of(view, at)?;
    Ok(Js::Bool(prune::under(view, tree, message, at)?))
}

pub fn ids_by_keys(view: &View, space: u8, keys: &[Vec<u8>]) -> Result<Js, StoreError> {
    Ok(Js::Arr(
        keys.iter()
            .map(|k| chat::id_by_key(view, space, k).map(opt_big))
            .collect::<Result<_, _>>()?,
    ))
}

pub fn key_states(view: &View, space: u8, keys: &[Vec<u8>]) -> Result<Js, StoreError> {
    Ok(Js::Arr(
        keys.iter()
            .map(|k| {
                Ok(match chat::key_state(view, space, k)? {
                    chat::KeyState::Live(i) => Js::Obj(vec![("id", Js::Big(i))]),
                    chat::KeyState::Deleted => Js::Text(b"deleted".to_vec()),
                    chat::KeyState::None => Js::Null,
                })
            })
            .collect::<Result<_, StoreError>>()?,
    ))
}

pub fn next_ids(view: &View) -> Result<Js, StoreError> {
    let get = |s: u64| -> Result<Js, StoreError> {
        Ok(Js::Big(
            view.get(&key::of(s))?
                .and_then(|b| max_value(&b))
                .unwrap_or(0),
        ))
    };
    Ok(Js::Obj(vec![
        ("message", get(key::NEXT_MESSAGE)?),
        ("position", get(key::NEXT_POSITION)?),
        ("user", get(key::NEXT_USER)?),
        ("change", get(state::NEXT_CHANGE)?),
    ]))
}

fn bookmark(view: &View, b: u64) -> Result<Js, StoreError> {
    let Some(v) = view.get(&key::id(key::POSITION, b))? else {
        return Ok(Js::Null);
    };
    let (r, _) = view.record(parse_loc(&v)?.pos)?;
    let id = |i| super::kinds::id(&r, i);
    let created_at = (r.kind.name == "positionCreate").then(|| id(4));
    Ok(Js::Obj(vec![
        ("id", Js::Big(b)),
        ("at", opt_big(chat::bookmark_at(view, b)?)),
        ("root", opt_big(chat::bookmark_root(view, b)?)),
        (
            "mode",
            Js::Num(chat::bookmark_mode(view, b)?.unwrap_or(0) as f64),
        ),
        ("name", position_name(view, b)?),
        ("createdAt", opt_big(created_at)),
        (
            "time",
            match view.get(&key::id(key::BOOKMARK_TIME, b))? {
                Some(t) => Js::Num((parse_varints::<1>(&t)?[0] as i64 - (1 << 53)) as f64),
                None => Js::Null,
            },
        ),
        ("session", Js::Big(id(2))),
        ("user", Js::Big(id(3))),
    ]))
}

pub fn tree_bookmarks(
    view: &View,
    tree: u64,
    after: Option<u64>,
    limit: usize,
) -> Result<Js, StoreError> {
    let p = key::id(key::TREE_BOOKMARK, tree);
    let start = match after {
        Some(a) => key::ids(key::TREE_BOOKMARK, tree, a + 1),
        None => p.clone(),
    };
    let mut out = Vec::new();
    for (k, _) in view.scan(&start, &key::prefix_end(&p), limit)? {
        let mut at = p.len();
        let b = get_u64(&k, &mut at)
            .ok_or_else(|| StoreError::Entry("a bookmark key doesn't decode".into()))?;
        out.push(bookmark(view, b)?);
    }
    Ok(Js::Arr(out))
}

pub fn tree_bookmarks_newest(
    view: &View,
    tree: u64,
    before: Option<(u64, u64)>,
    limit: usize,
) -> Result<Js, StoreError> {
    let p = key::id(key::TREE_BOOKMARK_TIME, tree);
    let end = match before {
        Some((tk, b)) => {
            let mut k = key::ids(key::TREE_BOOKMARK_TIME, tree, tk);
            crate::keyspace::val::put_u64(&mut k, b);
            k
        }
        None => key::prefix_end(&p),
    };
    let mut out = Vec::new();
    for (k, _) in view.scan_vals_rev(&p, &end, limit)? {
        let mut at = p.len();
        let bad = || StoreError::Entry("a bookmark time key doesn't decode".into());
        let tk = get_u64(&k, &mut at).ok_or_else(bad)?;
        let b = get_u64(&k, &mut at).ok_or_else(bad)?;
        out.push(Js::Obj(vec![
            ("bookmark", bookmark(view, b)?),
            ("timeKey", Js::Big(tk)),
        ]));
    }
    Ok(Js::Arr(out))
}

pub fn bookmarks(view: &View, ids: &[u64]) -> Result<Js, StoreError> {
    Ok(Js::Arr(
        ids.iter()
            .map(|b| bookmark(view, *b))
            .collect::<Result<_, _>>()?,
    ))
}

pub fn pinned_above(view: &View, tree: u64, at: Option<u64>) -> Result<Js, StoreError> {
    Ok(Js::Arr(
        chat::pinned_above(view, tree, at)?
            .into_iter()
            .map(Js::Big)
            .collect(),
    ))
}

pub fn bookmarks_at(view: &View, m: u64) -> Result<Js, StoreError> {
    Ok(Js::Arr(
        chat::bookmarks_at(view, m)?
            .into_iter()
            .map(Js::Big)
            .collect(),
    ))
}

pub fn state_at(view: &View, tree: u64, at: Option<u64>) -> Result<Js, StoreError> {
    Ok(Js::Arr(
        state::state_at(view, tree, at)?
            .into_iter()
            .map(|e| {
                Js::Obj(vec![
                    ("field", field_js(&e.key)),
                    ("json", Js::Text(e.json)),
                ])
            })
            .collect(),
    ))
}

/// The changes to the keys `wanted` above `at`, as `state::stated_in_order`. `change` names one, to revert or unset it.
pub fn stated(view: &View, tree: u64, at: Option<u64>, wanted: &state::Wanted, every: bool) -> Result<Js, StoreError> {
    let list = state::stated_in_order(view, tree, at, wanted, every)?.into_iter().map(|s| {
        Js::Obj(vec![
            ("field", field_js(&s.key)),
            ("json", s.json.map_or(Js::Null, Js::Text)),
            ("change", Js::Big(s.change)),
            (
                "message",
                match s.hang {
                    state::Hang::Message(m) => Js::Big(m),
                    state::Hang::Tree(_) => Js::Null,
                },
            ),
        ])
    });
    Ok(Js::Arr(list.collect()))
}

pub fn matching_start(view: &View, wanted: &[(FieldRef, Vec<u8>)]) -> Result<Js, StoreError> {
    Ok(opt_big(super::who::matching_start(view, wanted)?))
}

fn stats_js(s: stats::Stats, estimate: bool) -> Js {
    let c = |i: u64| Js::Num(s.counters[i as usize] as f64);
    Js::Obj(vec![
        ("userMsgs", c(stats::USER_MSGS)),
        ("charMsgs", c(stats::CHAR_MSGS)),
        ("userWords", c(stats::USER_WORDS)),
        ("charWords", c(stats::CHAR_WORDS)),
        ("swipes", c(stats::SWIPES)),
        ("genMs", c(stats::GEN_MS)),
        ("genUnknown", c(stats::GEN_UNKNOWN)),
        ("chatSize", c(stats::SIZE)),
        (
            "firstUserAt",
            s.first_user_at.map_or(Js::Null, |t| Js::Num(t as f64)),
        ),
        ("lastAt", s.last_at.map_or(Js::Null, |t| Js::Num(t as f64))),
        ("estimate", Js::Bool(estimate)),
    ])
}

fn speaker_js(s: chat::Speaker) -> Js {
    match s {
        chat::Speaker::Character(c) => Js::Big(c),
        chat::Speaker::Nobody => Js::Text(b"nobody".to_vec()),
        chat::Speaker::Unknown => Js::Text(b"unknown".to_vec()),
    }
}

pub fn chat_stats(view: &View, characters: &[u64]) -> Result<Js, StoreError> {
    let estimate = prune::any_pending(view)? || super::hidden_lines::any_pending(view)?;
    let list = characters
        .iter()
        .map(|o| {
            Ok(stats_js(stats::character_stats(view, *o)?, estimate))
        })
        .collect::<Result<Vec<_>, StoreError>>()?;
    Ok(Js::Obj(vec![
        ("characters", Js::Arr(list)),
        ("totals", stats_js(stats::total_stats(view)?, estimate)),
    ]))
}

pub fn itemization(view: &View, m: u64) -> Result<Js, StoreError> {
    Ok(match chat::itemization(view, m)? {
        Some((raw, data)) => Js::Obj(vec![("raw", Js::Bool(raw)), ("data", Js::Bytes(data))]),
        None => Js::Null,
    })
}

pub fn itemized(view: &View, after: Option<u64>, limit: usize) -> Result<Js, StoreError> {
    let p = key::of(chat::ITEMIZED);
    let start = match after {
        Some(a) => key::id(chat::ITEMIZED, a + 1),
        None => p.clone(),
    };
    let found = view.scan(&start, &key::prefix_end(&p), limit + 1)?;
    let more = found.len() > limit;
    let ids = found
        .iter()
        .take(limit)
        .map(|(k, _)| {
            let mut at = p.len();
            get_u64(k, &mut at)
                .map(Js::Big)
                .ok_or_else(|| StoreError::Entry("an itemization key doesn't decode".into()))
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Js::Obj(vec![
        ("ids", Js::Arr(ids)),
        ("more", Js::Bool(more)),
    ]))
}

pub fn sent(view: &View, owner: u64, keys: &[Vec<u8>]) -> Result<Js, StoreError> {
    let mut out = Vec::new();
    for k in keys {
        out.push(chat::sent_message(view, owner, k)?.map_or(Js::Null, Js::Big));
    }
    Ok(Js::Arr(out))
}

/// `{ text, version }` (version per `super::basis`); null if there is no draft.
pub fn draft(view: &View, o: super::drafts::Owner) -> Result<Js, StoreError> {
    let (Some(text), Some(version)) = (super::drafts::draft(view, o)?, super::drafts::version(view, o)?) else {
        return Ok(Js::Null);
    };
    Ok(Js::Obj(vec![("text", Js::Text(text)), ("version", Js::Big(version))]))
}

pub fn bookmarks_named(view: &View, tree: u64, name: &[u8]) -> Result<Js, StoreError> {
    Ok(Js::Arr(
        chat::bookmarks_named(view, tree, name)?
            .into_iter()
            .map(Js::Big)
            .collect(),
    ))
}

/// First message of the stretch of `at`'s line that no other line shares: walks up from `at`, stopping below a
/// message that has another reply, a bookmark, or its own tip.
pub fn line_start(view: &View, at: u64) -> Result<Js, StoreError> {
    use super::order::{self, List};
    chat::require_message(view, at)?;
    let mut cur = at;
    while let Some((_, Some(p))) = chat::message_entry(view, cur)? {
        if order::count(view, List::children(p))? > 1
            || !chat::bookmarks_at(view, p)?.is_empty()
            || super::recent_history::is_tip(view, p)?
        {
            break;
        }
        cur = p;
    }
    Ok(Js::Big(cur))
}

pub fn branch_end(
    view: &View,
    tree: u64,
    at: Option<u64>,
    s: Option<u64>,
    u: Option<u64>,
) -> Result<Js, StoreError> {
    Ok(opt_big(
        sessions::path_below(view, s, u, tree, at)?
            .last()
            .copied()
            .or(at),
    ))
}

pub fn subtree_drops(
    view: &View,
    tree: u64,
    roots: &[u64],
    keep: &[u64],
    root: bool,
) -> Result<Js, StoreError> {
    let (bookmarks, changes) = prune::drops(view, tree, roots, keep)?;
    let at_root = if root {
        state::changes_at(view, state::Hang::Tree(tree))?
    } else {
        Vec::new()
    };
    let mut cs = Vec::new();
    for (c, m) in at_root
        .into_iter()
        .map(|(c, _)| (c, None))
        .chain(changes.into_iter().map(|(c, m)| (c, Some(m))))
    {
        let key = change_key(view, c)?;
        cs.push(Js::Obj(vec![
            ("id", Js::Big(c)),
            ("message", m.map_or(Js::Null, Js::Big)),
            ("key", key),
        ]));
    }
    Ok(Js::Obj(vec![
        (
            "bookmarks",
            Js::Arr(
                bookmarks
                    .into_iter()
                    .map(|(b, at)| Js::Obj(vec![("id", Js::Big(b)), ("at", Js::Big(at))]))
                    .collect(),
            ),
        ),
        ("changes", Js::Arr(cs)),
    ]))
}

pub fn produced(view: &View, ms: &[u64]) -> Result<Js, StoreError> {
    let mut out = Vec::with_capacity(ms.len());
    for m in ms {
        let cs = state::produced(view, *m)?
            .into_iter()
            .map(|(k, v)| Js::Obj(vec![("key", field_js(&k)), ("value", v.map_or(Js::Null, Js::Text))]))
            .collect();
        out.push(Js::Arr(cs));
    }
    Ok(Js::Arr(out))
}

fn change_key(view: &View, c: u64) -> Result<Js, StoreError> {
    let l = state::change_loc(view, c)?
        .ok_or_else(|| StoreError::Entry(format!("change {c} has no record")))?;
    let (r, _) = view.record(l.pos)?;
    Ok(match &r.values[6] {
        Value::Field(f) => field_js(f),
        _ => unreachable!("checked by Record::new"),
    })
}

pub fn active_changes(view: &View, m: u64) -> Result<Js, StoreError> {
    let mut out = Vec::new();
    for (c, active) in state::changes_at(view, state::Hang::Message(m))? {
        if !active {
            continue;
        }
        let l = state::change_loc(view, c)?
            .ok_or_else(|| StoreError::Entry(format!("change {c} has no record")))?;
        let (r, _) = view.record(l.pos)?;
        let text = |i: usize| match &r.values[i] {
            Value::Text(t) => Js::Text(t.clone()),
            _ => Js::Null,
        };
        out.push(Js::Obj(vec![
            ("id", Js::Big(c)),
            (
                "time",
                match r.values[2] {
                    Value::Time(t) => Js::Num(t as f64),
                    _ => Js::Null,
                },
            ),
            ("author", Js::Num(super::kinds::id(&r, 3) as f64)),
            ("ref", text(4)),
            (
                "confidence",
                match r.values[5] {
                    Value::F64(f) => Js::Num(f),
                    _ => Js::Null,
                },
            ),
            (
                "key",
                match &r.values[6] {
                    Value::Field(f) => field_js(f),
                    _ => Js::Null,
                },
            ),
            ("value", text(7)),
        ]));
    }
    Ok(Js::Arr(out))
}

pub fn entity_changes(view: &View, after: u64, limit: usize) -> Result<Js, StoreError> {
    let p = key::of(key::ENTITY_CHANGE);
    let found = view.scan(
        &key::id(key::ENTITY_CHANGE, after.saturating_add(1)),
        &key::prefix_end(&p),
        limit + 1,
    )?;
    let more = found.len() > limit;
    let bad = || StoreError::Entry("an entity change key doesn't decode".into());
    let mut entries = Vec::new();
    for (k, v) in found.into_iter().take(limit) {
        let mut at = p.len();
        let pos = get_u64(&k, &mut at).ok_or_else(bad)?;
        let id = get_u64(&k, &mut at).ok_or_else(bad)?;
        let deleted_entity = if v.is_empty() {
            Js::Null
        } else {
            let mut i = 0;
            let kind = crate::log::format::get_uvarint(&v, &mut i).map_err(|_| bad())?;
            Js::Obj(vec![
                ("kind", Js::Num(kind as f64)),
                ("key", Js::Text(v[i..].to_vec())),
            ])
        };
        entries.push(Js::Obj(vec![
            ("pos", Js::Big(pos)),
            ("id", Js::Big(id)),
            ("deletedEntity", deleted_entity),
        ]));
    }
    let end = match view
        .scan_vals_rev(&p, &key::prefix_end(&p), 1)?
        .into_iter()
        .next()
    {
        Some((k, _)) => {
            let mut at = p.len();
            get_u64(&k, &mut at).ok_or_else(bad)?
        }
        None => 0,
    };
    Ok(Js::Obj(vec![
        ("entries", Js::Arr(entries)),
        ("more", Js::Bool(more)),
        ("end", Js::Big(end)),
    ]))
}

pub fn library_named(view: &View, listed: &[super::library::Listed], name: &[u8], limit: usize) -> Result<Js, StoreError> {
    use super::library::{BY_NAME, Scope, fold_name, order_prefix};
    let folded = fold_name(name);
    let mut out = Vec::new();
    for (listed, fav) in listed.iter().flat_map(|l| [(*l, false), (*l, true)]) {
        let mut p = order_prefix(&Scope::All, BY_NAME, listed, fav);
        crate::keyspace::val::put_bytes(&mut p, &folded);
        for (k, _) in view.scan(&p, &key::prefix_end(&p), limit.saturating_sub(out.len()))? {
            let mut at = p.len();
            let id = get_u64(&k, &mut at)
                .filter(|_| at == k.len())
                .ok_or_else(|| StoreError::Entry("a name order key doesn't decode".into()))?;
            out.push(Js::Obj(vec![("id", Js::Big(id))]));
        }
    }
    Ok(Js::Arr(out))
}

pub fn local_import_mtimes(view: &View, paths: &[Vec<u8>]) -> Result<Js, StoreError> {
    Ok(Js::Arr(
        paths
            .iter()
            .map(|p| {
                Ok(match super::local_import::mtime(view, p)? {
                    Some((m, d)) => {
                        Js::Obj(vec![("mtime", Js::Num(m)), ("duplicateOf", opt_big(d))])
                    }
                    None => Js::Null,
                })
            })
            .collect::<Result<Vec<_>, StoreError>>()?,
    ))
}

pub fn local_import_skip(view: &View, path: &[u8]) -> Result<Js, StoreError> {
    Ok(match super::local_import::skip(view, path)? {
        Some((m, r)) => Js::Obj(vec![("mtime", Js::Num(m)), ("reason", Js::Text(r))]),
        None => Js::Null,
    })
}

pub fn local_import_paths(
    view: &View,
    after: Option<&[u8]>,
    limit: usize,
) -> Result<Js, StoreError> {
    Ok(Js::Arr(
        super::local_import::mtime_paths_after(view, after, limit)?
            .into_iter()
            .map(Js::Text)
            .collect(),
    ))
}

pub fn recent_history(
    view: &View,
    tree: Option<u64>,
    before: Option<&[u8]>,
    limit: usize,
) -> Result<Js, StoreError> {
    let mut out = Vec::new();
    for (cursor, e) in super::recent_history::entries(view, tree, before, limit)? {
        out.push(Js::Obj(match e {
            super::recent_history::Entry::At { tree, at, activity } => vec![
                ("tree", Js::Big(tree)),
                ("cursor", Js::Bytes(cursor)),
                ("kind", Js::Text(b"at".to_vec())),
                ("message", Js::Big(at)),
                ("activity", Js::Big(activity)),
                ("split", Js::Null),
                ("leaves", Js::Num(0.0)),
            ],
            super::recent_history::Entry::Group {
                tree,
                split,
                latest,
                activity,
                leaves,
            } => vec![
                ("tree", Js::Big(tree)),
                ("cursor", Js::Bytes(cursor)),
                ("kind", Js::Text(b"group".to_vec())),
                ("message", Js::Big(latest)),
                ("activity", Js::Big(activity)),
                ("split", opt_big(split)),
                ("leaves", Js::Num(leaves as f64)),
            ],
        }));
    }
    Ok(Js::Arr(out))
}

pub fn history_leaves(
    view: &View,
    tree: u64,
    split: Option<u64>,
    before: Option<&[u8]>,
    limit: usize,
) -> Result<Js, StoreError> {
    Ok(Js::Arr(
        super::recent_history::group_leaves(view, tree, split, before, limit)?
            .into_iter()
            .map(|(cursor, m, activity)| {
                Js::Obj(vec![
                    ("cursor", Js::Bytes(cursor)),
                    ("message", Js::Big(m)),
                    ("activity", Js::Big(activity)),
                ])
            })
            .collect(),
    ))
}

fn greeting_js(view: &View, c: u64, i: u64) -> Result<Js, StoreError> {
    let kind = super::openings::kind_of(view, c, i, &super::openings::Written::default())?;
    let text = super::openings::text_of(view, c, i, kind)?.unwrap_or_default();
    Ok(Js::Obj(vec![("card", Js::Big(c)), ("id", Js::Num(i as f64)), ("text", Js::Text(text))]))
}

/// `tree`'s openings in card order (`openings::Openings`); `cards` are its member cards. Returns `total` and `stored`
/// counts; per card its greeting count, default and default epoch; `places`, the place of each of `ids` (null if not a
/// stored opening of the tree); where `greeting` starts and the opening standing in for it; and up to `limit`
/// openings from place `from`.
pub fn openings(
    view: &View,
    tree: u64,
    cards: &[u64],
    ids: &[u64],
    greeting: Option<(u64, u64)>,
    from: u64,
    limit: usize,
) -> Result<Js, StoreError> {
    openings_of(view, tree, cards, ids, greeting, from, limit)
}

fn openings_of(
    view: &View,
    tree: u64,
    cards: &[u64],
    ids: &[u64],
    greeting: Option<(u64, u64)>,
    from: u64,
    limit: usize,
) -> Result<Js, StoreError> {
    use super::openings::{Opening, Openings};
    let all = Openings::of(view, tree, cards)?;
    let total = all.total();
    let card_rows = all
        .cards()
        .map(|c| {
            Js::Obj(vec![
                ("card", Js::Big(c.id)),
                ("greetings", Js::Num(c.greetings() as f64)),
                ("default", c.default.map_or(Js::Null, |d| Js::Num(d as f64))),
                ("epoch", Js::Num(c.epoch as f64)),
            ])
        })
        .collect();
    let mut places = Vec::with_capacity(ids.len());
    for &m in ids {
        places.push(all.place_of(view, m)?.map_or(Js::Null, |p| Js::Num(p as f64)));
    }
    let start = match greeting {
        Some((c, i)) => match all.greeting_start(view, c, i)? {
            Some((index, standin)) => Js::Obj(vec![("index", Js::Num(index as f64)), ("standin", opt_big(standin))]),
            None => Js::Null,
        },
        None => Js::Null,
    };
    let mut entries = Vec::new();
    let mut index = from;
    while entries.len() < limit && index < total {
        let entry = match all.at(view, index)? {
            Some(Opening::Greeting { card, id }) => {
                Js::Obj(vec![("index", Js::Num(index as f64)), ("greeting", greeting_js(view, card, id)?)])
            }
            Some(Opening::Stored { id, holds }) => Js::Obj(vec![
                ("index", Js::Num(index as f64)),
                ("node", Js::Big(id)),
                ("holds", match holds {
                    Some((c, i)) => greeting_js(view, c, i)?,
                    None => Js::Null,
                }),
            ]),
            None => break,
        };
        entries.push(entry);
        index += 1;
    }
    Ok(Js::Obj(vec![
        ("total", Js::Num(total as f64)),
        ("stored", Js::Num(all.stored(view)? as f64)),
        ("cards", Js::Arr(card_rows)),
        ("places", Js::Arr(places)),
        ("greeting", start),
        ("entries", Js::Arr(entries)),
    ]))
}
