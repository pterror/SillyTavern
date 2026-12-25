use std::collections::BTreeMap;

use super::StoreError;
use super::background::Picking;
use super::chat::{self, APPEND_OWNER, parent_of, require_message};
use super::order::{self, List, Writes};
use super::derive::{Deriver, Layer, Loc, Out, View};
use super::kinds::{dead, id, key, parse_varints, varints};
use super::sessions;
use crate::keyspace::val::{Val, get_u64};
use crate::log::format::Record;

pub const PRUNE: u64 = 172;
pub const PRUNE_IN: u64 = 173;
pub const PRUNE_TREE: u64 = 174;

pub const PRUNE_SLICE: usize = 256;

fn bad(what: &str) -> StoreError {
    StoreError::Entry(format!("bad {what}"))
}

/// Whether lines of `tree` are still being deleted, hidden or restored, so that its counts aren't final.
pub fn pending_in(view: &View, tree: u64) -> Result<bool, StoreError> {
    Ok(super::hidden_lines::deleting_in(view, tree)? || super::hidden_lines::settling(view, tree)?)
}

pub fn any_pending(view: &View) -> Result<bool, StoreError> {
    let p = key::of(PRUNE);
    Ok(!view.scan(&p, &key::prefix_end(&p), 1)?.is_empty())
}

pub fn roots(view: &View, tree: u64) -> Result<Vec<u64>, StoreError> {
    let p = key::id(PRUNE_IN, tree);
    view.scan(&p, &key::prefix_end(&p), usize::MAX)?
        .into_iter()
        .map(|(k, _)| {
            let mut at = p.len();
            get_u64(&k, &mut at).ok_or_else(|| bad("pending root key"))
        })
        .collect()
}

pub fn is_root(view: &View, m: u64) -> Result<bool, StoreError> {
    Ok(view.get(&key::id(PRUNE, m))?.is_some())
}

pub fn under(view: &View, tree: u64, r: u64, m: u64) -> Result<bool, StoreError> {
    if sessions::depths_pending(view, tree)? {
        let mut cur = Some(m);
        while let Some(c) = cur {
            if c == r {
                return Ok(true);
            }
            cur = match chat::message_entry(view, c)? {
                Some((_, p)) => p,
                None => return Ok(false),
            };
        }
        return Ok(false);
    }
    let mut reads = 0;
    Ok(sessions::ancestor_or_self(view, r, m, &mut reads)?.unwrap_or(false))
}

/// Whether `m` is being deleted or is in the bin.
pub fn doomed(view: &View, tree: u64, m: u64) -> Result<bool, StoreError> {
    if !super::hidden_lines::any_in(view, tree)? {
        return Ok(false);
    }
    if super::hidden_lines::is_hidden(view, tree, m)? {
        return Ok(true);
    }
    in_any(view, tree, roots(view, tree)?, m)
}

/// Whether `m` is in a line that is being deleted or is in the bin on its own, wherever the whole history is.
pub fn line_doomed(view: &View, tree: u64, m: u64) -> Result<bool, StoreError> {
    let mut lines = super::hidden_lines::lines_in(view, tree)?;
    lines.extend(roots(view, tree)?);
    in_any(view, tree, lines, m)
}

fn in_any(view: &View, tree: u64, lines: Vec<u64>, m: u64) -> Result<bool, StoreError> {
    for r in lines {
        if under(view, tree, r, m)? {
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn reject_doomed(view: &View, tree: u64, m: u64) -> Result<(), StoreError> {
    if doomed(view, tree, m)? {
        return Err(StoreError::Rejected(format!("message {m} is deleted")));
    }
    Ok(())
}

pub(super) fn destination(
    view: &View,
    tree: u64,
    r: u64,
    parent: Option<u64>,
) -> Result<Option<u64>, StoreError> {
    if parent.is_some() {
        return Ok(parent);
    }
    sessions::newest_root_but(view, tree, r)
}

pub fn bookmarks_below(
    view: &View,
    tree: u64,
    r: u64,
    parent: Option<u64>,
) -> Result<Vec<(u64, u64, bool)>, StoreError> {
    let p = key::id(key::TREE_BOOKMARK, tree);
    let mut out = Vec::new();
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let mut at = p.len();
        let b = get_u64(&k, &mut at).ok_or_else(|| bad("bookmark key"))?;
        let Some(m) = chat::bookmark_at(view, b)? else {
            continue;
        };
        if !under(view, tree, r, m)? {
            continue;
        }
        let mode = chat::bookmark_mode(view, b)?.unwrap_or(chat::FOLLOWING);
        out.push((b, m, mode == chat::PINNED || parent.is_none()));
    }
    Ok(out)
}

/// Moves the tabs in `r`'s line, and the places in it that tabs and users come back to, to `to`.
pub(super) fn tabs_leave(
    view: &View,
    out: &mut Out,
    tree: u64,
    r: u64,
    to: Option<u64>,
    time: i64,
) -> Result<(), StoreError> {
    for ses in sessions::pointers_in(view, tree)? {
        if let Some((_, Some(p))) = sessions::session_pointer(view, ses)?
            && under(view, tree, r, p)?
        {
            sessions::set_pointer(view, out, ses, tree, to)?;
        }
    }
    for (which, a) in sessions::remembered_in(view, tree)? {
        if which == 0 {
            if let Some(Some(p)) = sessions::session_in_tree(view, a, tree)?
                && under(view, tree, r, p)?
            {
                sessions::set_session_tree(view, out, a, tree, sessions::Spot::of(to, time))?;
            }
        } else if let Some((us, Some(p))) = sessions::user_in_tree(view, a, tree)?
            && under(view, tree, r, p)?
        {
            sessions::set_user_tree(view, out, a, tree, us, to)?;
        }
    }
    Ok(())
}

pub struct SubtreeDelete;

impl Deriver for SubtreeDelete {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let r = id(rec, 0);
        let (s, u) = (chat::opt_id(rec, 1), chat::opt_id(rec, 2));
        sessions::check_actor(view, s, u)?;
        let (_, append) = require_message(view, r)?;
        let tree = id(&append, APPEND_OWNER);
        if !super::hidden_lines::is_line(view, r)? {
            if !super::bin::is_hidden(view, tree)? {
                reject_doomed(view, tree, r)?;
            }
            // Of a history in the bin, any message can be deleted but those in lines that are out of it already.
            for line in super::hidden_lines::lines_in(view, tree)?.into_iter().chain(roots(view, tree)?) {
                if under(view, tree, line, r)? {
                    return Err(StoreError::Rejected(format!("message {r} is deleted")));
                }
            }
        }
        let pending = |out: &mut Out| {
            out.put(key::id(PRUNE, r), varints(&[tree, r + 1, at.pos, at.len]));
            out.put(key::ids(PRUNE_IN, tree, r), Vec::new());
            out.add(key::id(PRUNE_TREE, tree), 1);
        };
        sessions::restart_walks(view, out, tree)?;
        if super::hidden_lines::line_gone(view, out, r, tree, at)? {
            pending(out);
            return Ok(());
        }
        let parent = parent_of(view, r, &append)?;
        let to = destination(view, tree, r, parent)?;
        let listed_at = if super::bin::is_hidden(view, tree)? { None } else { to };
        super::hidden_lines::tabs_leave_line(view, out, tree, r, listed_at)?;
        tabs_leave(view, out, tree, r, to, chat::time_at(rec, 3))?;
        for (b, m, goes) in bookmarks_below(view, tree, r, parent)? {
            if goes {
                let Some(v) = view.get(&key::id(key::POSITION, b))? else {
                    continue;
                };
                chat::bookmark_deleted(view, out, b, super::kinds::parse_loc(&v)?, at)?;
            } else if let Some(p) = parent {
                chat::bookmark_entries(out, b, tree, m, false);
                chat::bookmark_entries(out, b, tree, p, true);
                chat::bookmark_time_del(view, out, b, tree)?;
                chat::bookmark_time_put(view, out, b, tree, chat::message_time(view, p)?, at.pos)?;
            }
        }
        let mut w = Writes::new(view);
        let list = chat::list_of(view, r)?;
        order::remove(&mut w, list, r)?;
        w.finish(out);
        super::identity::removed(view, out, r)?;
        if parent.is_none() {
            super::openings::opening_moved(view, out, tree, r, Some(list.group()), None)?;
        }
        if let Some(s) = s {
            sessions::activity(view, out, s, tree, at.pos)?;
        }
        pending(out);
        Ok(())
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        Ok(view
            .get(&key::id(PRUNE, id(rec, 0)))?
            .map(|b| parse_varints::<4>(&b))
            .transpose()?
            .is_some_and(|[_, _, rp, _]| rp == pos))
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        let k = key::id(PRUNE, id(rec, 0));
        if let Some(b) = view.get(&k)? {
            let [tree, cur, rp, _] = parse_varints::<4>(&b)?;
            if rp == from {
                out.put(k, varints(&[tree, cur, to.pos, to.len]));
            }
        }
        Ok(())
    }
}

/// The line to delete next. One inside another goes first, since its messages are deleted by the messages above them.
fn next_root(view: &View, picking: &mut Picking) -> Result<Option<(u64, [u64; 4])>, StoreError> {
    let tree_of = |v: &[u8]| parse_varints::<4>(v).ok().map(|[tree, ..]| tree);
    let waits = |_: &[u8], v: &[u8]| tree_of(v).is_some_and(|tree| picking.is_tree_held(PRUNE, tree));
    let Some((pk, v)) = picking.first(view, PRUNE, waits)? else {
        return Ok(None);
    };
    picking.pick(&pk, tree_of(&v), "deleting messages".into());
    let mut r = get_u64(&pk, &mut key::of(PRUNE).len()).ok_or_else(|| bad("pending root key"))?;
    let what = |r: u64| format!("deleting message {r} and those below it");
    picking.pick(&pk, tree_of(&v), what(r));
    let mut at = parse_varints::<4>(&v)?;
    let tree = at[0];
    // None comes to be inside a line whose deletion has begun.
    if at[1] == r + 1 {
        for inner in roots(view, tree)? {
            if inner != r && under(view, tree, r, inner)? {
                r = inner;
            }
        }
        picking.pick(&key::id(PRUNE, r), Some(tree), what(r));
        let v = view.get(&key::id(PRUNE, r))?.ok_or_else(|| bad("pending root"))?;
        at = parse_varints::<4>(&v)?;
    }
    Ok(Some((r, at)))
}

fn first_reply(view: &View, m: u64) -> Result<Option<u64>, StoreError> {
    order::first(view, List::children(m))
}

pub fn step(view: &View, out: &mut Out, picking: &mut Picking) -> Result<bool, StoreError> {
    let Some((r, [tree, cur, rp, rl])) = next_root(view, picking)? else {
        return Ok(false);
    };
    let time = chat::time_at(&view.record(rp)?.0, 3);
    let mut local: BTreeMap<Vec<u8>, Val> = BTreeMap::new();
    let mut c = cur.checked_sub(1).ok_or_else(|| bad("pending delete"))?;
    let mut done = false;
    for _ in 0..PRUNE_SLICE {
        let mut layers = vec![Layer::Sorted(&local)];
        layers.extend(view.layers.iter().copied());
        let lv = View {
            layers,
            pending: view.pending.clone(),
            staged: view.staged,
            bulk: view.bulk,
            ks: view.ks,
            snap: view.snap,
            log: view.log,
            memo: view.memo,
            visited: view.visited,
        };
        let mut o = Out::default();
        match first_reply(&lv, c)? {
            Some(x) => c = x,
            None => {
                let (l, rec) = require_message(&lv, c)?;
                let parent = parent_of(&lv, c, &rec)?;
                if !super::hidden_lines::is_marked(&lv, c)? {
                    super::stats::removed(&lv, &mut o, c)?;
                }
                chat::delete_message(&lv, &mut o, c, (l, rec), time)?;
                if c == r {
                    done = true;
                } else {
                    c = parent.ok_or_else(|| bad("pending delete message"))?;
                }
            }
        }
        drop(lv);
        o.apply(&mut local);
        if done {
            break;
        }
    }
    let mut o = Out::default();
    if done {
        o.del(key::id(PRUNE, r));
        o.del(key::ids(PRUNE_IN, tree, r));
        o.add(key::id(PRUNE_TREE, tree), -1);
        dead(&mut o, Loc { pos: rp, len: rl });
    } else {
        o.put(key::id(PRUNE, r), varints(&[tree, c + 1, rp, rl]));
    }
    o.apply(&mut local);
    out.entries.extend(local);
    Ok(true)
}

#[allow(clippy::type_complexity)]
pub fn drops(
    view: &View,
    tree: u64,
    roots: &[u64],
    keep: &[u64],
) -> Result<(Vec<(u64, u64)>, Vec<(u64, u64)>), StoreError> {
    let kept = |m: u64| -> Result<bool, StoreError> {
        for &k in keep {
            if under(view, tree, k, m)? {
                return Ok(true);
            }
        }
        Ok(false)
    };
    let mut bookmarks = Vec::new();
    let mut changes = Vec::new();
    for &r in roots {
        let (_, append) = require_message(view, r)?;
        if id(&append, APPEND_OWNER) != tree {
            return Err(StoreError::Rejected(format!(
                "message {r} isn't in tree {tree}"
            )));
        }
        let parent = parent_of(view, r, &append)?;
        for (b, m, goes) in bookmarks_below(view, tree, r, parent)? {
            if goes && !kept(m)? {
                bookmarks.push((b, m));
            }
        }
        let mut stack = vec![r];
        while let Some(m) = stack.pop() {
            if keep.contains(&m) {
                continue;
            }
            let shape = chat::shapes(view, &[m])?[0];
            if shape.extras > 0 {
                for (c, _) in super::state::changes_at(view, super::state::Hang::Message(m))? {
                    changes.push((c, m));
                }
            }
            if shape.replies > 0 {
                stack.extend(order::all(view, List::children(m))?);
            }
        }
    }
    Ok((bookmarks, changes))
}
