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

fn field_js(f: &FieldRef) -> Js {
    match f {
        FieldRef::Code(c) => Js::Num(*c as f64),
        FieldRef::Key(k) => Js::Text(k.clone()),
    }
}

fn field_version(view: &View, m: u64, f: &FieldRef) -> Result<Js, StoreError> {
    Ok(super::basis::message_field_version(view, m, f)?.map_or(Js::Null, Js::Big))
}

/// Each message with its texts, values and times, each with its version (`super::basis`)
pub fn messages(view: &View, ids: &[u64]) -> Result<Js, StoreError> {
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
                StoreError::Entry("a message's shape has a key it hasn't".into())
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
                let p = prune::pending_in(view, owner)?;
                pending.insert(owner, p);
                p
            }
        };
        if p && prune::doomed(view, owner, m)? {
            continue;
        }
        let shape = shapes[j];
        let h = Owner::Message(m);
        let mut texts = Vec::new();
        let mut values = Vec::new();
        let mut times = Vec::new();
        let mut branches = Vec::new();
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
            Some(b) => Js::Big(parse_varints::<2>(b)?[0]),
            None => Js::Null,
        };
        out[i] = Js::Obj(vec![
            ("id", Js::Big(m)),
            ("parent", opt_big(locs[j].1)),
            ("owner", Js::Big(super::kinds::id(r, APPEND_OWNER))),
            ("speaker", opt_id(3)),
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
    Ok(Js::Arr(out))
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

/// Each message's 1-based place among its alternatives, and how many there are.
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

/// A tree's opening groups, ascending: each one's group, count and first opening.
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

/// A page of the trees whose openings the cutover put in group 0, and where the next page starts.
pub fn ungrouped_trees(view: &View, after: Option<u64>, limit: usize) -> Result<Js, StoreError> {
    let (trees, next) = order::trees_with_ungrouped_roots(view, after, limit)?;
    Ok(Js::Obj(vec![
        ("trees", Js::Arr(trees.into_iter().map(Js::Big).collect())),
        ("next", opt_big(next)),
    ]))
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
    let mut out = Vec::new();
    for &s in ids {
        let key = chat::key_by_id(view, chat::KEYED_SESSION, s)?;
        let Some(key) = key else {
            out.push(Js::Null);
            continue;
        };
        let (tree, at) = match sessions::session_pointer(view, s)? {
            Some((t, a)) => (Js::Big(t), opt_big(a)),
            None => (Js::Null, Js::Null),
        };
        out.push(Js::Obj(vec![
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
    Ok(Js::Arr(out))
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

pub fn greeting_choice(view: &View, s: u64, tree: u64, card: Option<u64>) -> Result<Js, StoreError> {
    Ok(sessions::greeting_choice(view, s, tree, card)?.map_or(Js::Null, |i| Js::Num(i as f64)))
}

/// The session's choice in a tree: `{ card, index }`, `card` null for the tree's own character; null for none.
pub fn greeting_chosen(view: &View, s: u64, tree: u64) -> Result<Js, StoreError> {
    Ok(
        sessions::greeting_chosen_in(view, s, tree)?.map_or(Js::Null, |(card, index)| {
            Js::Obj(vec![
                ("card", opt_big(card)),
                ("index", Js::Num(index as f64)),
            ])
        }),
    )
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

/// The tabs that chose a tree's opening, a page of them by (session, tree) after `after`: each `{ session, tree }`.
pub fn greeting_choosers(view: &View, after: Option<(u64, u64)>, limit: usize) -> Result<Js, StoreError> {
    let p = key::of(sessions::GREETING_CHOICE);
    let end = key::prefix_end(&p);
    let mut start = match after {
        Some((s, t)) => key::ids(sessions::GREETING_CHOICE, s, t + 1),
        None => p.clone(),
    };
    let mut out: Vec<(u64, u64)> = Vec::new();
    while out.len() < limit {
        let page = view.scan(&start, &end, 256)?;
        let full = page.len() == 256;
        for (k, _) in &page {
            let mut at = p.len();
            let bad = || StoreError::Entry("a greeting choice key doesn't decode".into());
            let pair = (get_u64(k, &mut at).ok_or_else(bad)?, get_u64(k, &mut at).ok_or_else(bad)?);
            if out.last() != Some(&pair) && out.len() < limit {
                out.push(pair);
            }
        }
        match page.last() {
            Some(_) if full && out.len() < limit => {
                let &(s, t) = out.last().expect("a full page holds a pair");
                start = key::ids(sessions::GREETING_CHOICE, s, t + 1);
            }
            _ => break,
        }
    }
    Ok(Js::Arr(
        out.into_iter()
            .map(|(s, t)| Js::Obj(vec![("session", Js::Big(s)), ("tree", Js::Big(t))]))
            .collect(),
    ))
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
                    ("variable", Js::Bool(e.variable)),
                    ("field", field_js(&e.key)),
                    ("json", Js::Text(e.json)),
                ])
            })
            .collect(),
    ))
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

pub fn chat_stats(view: &View, owners: &[u64]) -> Result<Js, StoreError> {
    let list = owners
        .iter()
        .map(|o| {
            Ok(stats_js(
                stats::owner_stats(view, *o)?,
                prune::pending_in(view, *o)?,
            ))
        })
        .collect::<Result<Vec<_>, StoreError>>()?;
    Ok(Js::Obj(vec![
        ("owners", Js::Arr(list)),
        (
            "totals",
            stats_js(stats::total_stats(view)?, prune::any_pending(view)?),
        ),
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

/// The draft's text and version (`super::basis`), null when there is none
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

/// The first message of the part of the line ending at `at` that only that line holds: going up from `at`, it stops
/// below a message with another reply, a bookmark, or a tip of its own.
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
        let (key, variable) = change_key(view, c)?;
        cs.push(Js::Obj(vec![
            ("id", Js::Big(c)),
            ("message", m.map_or(Js::Null, Js::Big)),
            ("key", key),
            ("variable", Js::Bool(variable)),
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
    let shapes = chat::shapes(view, ms)?;
    let mut out = Vec::with_capacity(ms.len());
    for (m, shape) in ms.iter().zip(shapes) {
        let mut cs = Vec::new();
        if shape.extras > 0 {
            for (c, _) in state::changes_at(view, state::Hang::Message(*m))? {
                let l = state::change_loc(view, c)?
                    .ok_or_else(|| StoreError::Entry(format!("change {c} has no record")))?;
                let (r, _) = view.record(l.pos)?;
                let author = super::kinds::id(&r, 3);
                if author & state::PRODUCED == 0 {
                    continue;
                }
                cs.push(Js::Obj(vec![
                    (
                        "key",
                        match &r.values[6] {
                            Value::Field(f) => field_js(f),
                            _ => unreachable!("checked by Record::new"),
                        },
                    ),
                    ("variable", Js::Bool(author & state::VARIABLE != 0)),
                    (
                        "value",
                        match &r.values[7] {
                            Value::Text(t) => Js::Text(t.clone()),
                            _ => Js::Null,
                        },
                    ),
                ]));
            }
        }
        out.push(Js::Arr(cs));
    }
    Ok(Js::Arr(out))
}

fn change_key(view: &View, c: u64) -> Result<(Js, bool), StoreError> {
    let l = state::change_loc(view, c)?
        .ok_or_else(|| StoreError::Entry(format!("change {c} has no record")))?;
    let (r, _) = view.record(l.pos)?;
    let key = match &r.values[6] {
        Value::Field(f) => field_js(f),
        _ => unreachable!("checked by Record::new"),
    };
    Ok((key, super::kinds::id(&r, 3) & state::VARIABLE != 0))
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

pub fn library_named(view: &View, kind: u64, name: &[u8], limit: usize) -> Result<Js, StoreError> {
    use super::library::{BY_NAME, Scope, fold_name, order_prefix};
    let folded = fold_name(name);
    let mut out = Vec::new();
    for fav in [false, true] {
        let mut p = order_prefix(&Scope::All, BY_NAME, kind, fav);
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

/// A tree's openings in card order (`openings::Openings`), `cards` its member cards: how many there are and are
/// stored, each member card's greeting count, default and default epoch; the place of each stored opening of `ids`
/// (null for none of the tree's); where `greeting` begins and the opening that stands in for it; and `limit` openings
/// from place `from`.
pub fn openings(
    view: &View,
    tree: u64,
    cards: &[u64],
    ids: &[u64],
    greeting: Option<(u64, u64)>,
    from: u64,
    limit: usize,
) -> Result<Js, StoreError> {
    super::openings::with_built(view, tree, cards, |view| openings_of(view, tree, cards, ids, greeting, from, limit))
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
