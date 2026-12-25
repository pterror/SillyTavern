//! What the states some characters are in have to do with others, asked before those characters are deleted.
//!
//! Someone is in a state if they are or were present on its line or spoke there, and is out of it again once they have
//! left. Those only the user played, and those whose card is gone, are nobody else.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use super::StoreError;
use super::chat_query::Js;
use super::derive::View;
use super::library::{self, CHARACTER};
use super::state::{self, Hang, Wanted};
use super::{bin, ends, prune, sessions, stats, who};
use crate::log::format::FieldRef;

/// More ends than this below one state are counted by where they split off only.
const COUNTED: usize = 64;

/// States that can go without taking any that someone else is in: whole histories, and states with all that follows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Going {
    pub histories: Vec<u64>,
    pub states: Vec<u64>,
    pub count: u64,
    /// Whether there may be more than `count`
    pub at_least: bool,
    /// Bytes, of the whole histories only
    pub size: i64,
}

impl Default for Going {
    fn default() -> Going {
        Going { histories: Vec::new(), states: Vec::new(), count: 0, at_least: false, size: 0 }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Linked {
    /// Nobody else was ever in them
    pub alone: Going,
    /// Nobody else is in them, but they follow from states someone else was in
    pub after_others: Going,
    /// Histories with states that others are in too, or that are followed by such
    pub shared: Vec<u64>,
    /// False while who is where is still being worked out in some history, which is then in `shared`
    pub settled: bool,
}

struct Others<'a, 'v> {
    view: &'a View<'v>,
    asked: &'a BTreeSet<u64>,
    there: HashMap<u64, bool>,
}

impl Others<'_, '_> {
    fn were_in(&mut self, tree: u64, at: Option<u64>) -> Result<Vec<u64>, StoreError> {
        let mut out = Vec::new();
        for (c, played) in who::who(self.view, tree, at)? {
            if played || self.asked.contains(&c) {
                continue;
            }
            let there = match self.there.get(&c) {
                Some(there) => *there,
                None => {
                    let card = matches!(library::entity_info(self.view, c)?, Some((CHARACTER, _, _)));
                    let there = card && !bin::is_hidden(self.view, c)?;
                    self.there.insert(c, there);
                    there
                }
            };
            if there {
                out.push(c);
            }
        }
        Ok(out)
    }

    fn are_in(&mut self, tree: u64, at: Option<u64>) -> Result<bool, StoreError> {
        let were = self.were_in(tree, at)?;
        let keys: Vec<FieldRef> = were.iter().map(|c| who::present_field(*c)).collect();
        if keys.is_empty() {
            return Ok(false);
        }
        let stated = state::stated(self.view, tree, at, &Wanted::Keys(keys), false)?;
        let left = stated.iter().filter(|s| s.json.is_none()).count();
        Ok(left < were.len())
    }
}

fn depth(view: &View, m: u64) -> Result<u64, StoreError> {
    Ok(sessions::depth_jump(view, m)?.ok_or_else(|| StoreError::Entry(format!("message {m} has no depth")))?.0)
}

/// The state at depth `d` on `m`'s line.
fn at_depth(view: &View, m: u64, d: u64) -> Result<u64, StoreError> {
    let missing = || StoreError::Entry(format!("message {m} has no depth"));
    let (from, jump) = sessions::depth_jump(view, m)?.ok_or_else(missing)?;
    Ok(sessions::climb(view, m, from, jump, d, &mut 0)?.ok_or_else(missing)?.0)
}

/// How many states there are from `first` down the lines to `ends`, and whether there may be more.
fn count_below(view: &View, tree: u64, first: u64, ends: &[u64]) -> Result<(u64, bool), StoreError> {
    let above = depth(view, first)? - 1;
    let mut n = 0;
    for (i, e) in ends.iter().enumerate() {
        let mut shared = above;
        if i < COUNTED {
            for other in &ends[..i] {
                if let Some(common) = ends::closest_common(view, tree, *e, *other)? {
                    shared = shared.max(depth(view, common)?);
                }
            }
        } else if let Some(Some(split)) = ends::split_of(view, *e)? {
            shared = shared.max(depth(view, split)?);
        }
        n += depth(view, *e)? - shared;
    }
    Ok((n, ends.len() > COUNTED))
}

pub fn linked(view: &View, characters: &[u64]) -> Result<Linked, StoreError> {
    let asked: BTreeSet<u64> = characters.iter().copied().collect();
    let mut trees = BTreeSet::new();
    for c in &asked {
        trees.extend(who::histories_of(view, *c)?);
    }
    let mut others = Others { view, asked: &asked, there: HashMap::new() };
    let mut out = Linked { settled: true, ..Linked::default() };
    for tree in trees {
        if bin::is_hidden(view, tree)? {
            continue;
        }
        if sessions::depths_pending(view, tree)? {
            out.settled = false;
            out.shared.push(tree);
            continue;
        }
        let mut points: BTreeSet<Option<u64>> = who::points(view, tree)?.into_iter().map(ends::uncode).collect();
        points.extend(state::points(view, tree, who::PRESENT)?.into_iter().map(|h| match h {
            Hang::Tree(_) => None,
            Hang::Message(m) => Some(m),
        }));
        points.insert(None);
        // Where someone else comes in or stays when another leaves: every state someone else is in is one, or below one.
        let mut within = BTreeSet::new();
        for p in &points {
            if let Some(m) = p
                && prune::doomed(view, tree, *m)?
            {
                continue;
            }
            if others.are_in(tree, *p)? {
                within.insert(*p);
            }
        }
        if within.is_empty() {
            out.alone.histories.push(tree);
            out.alone.count += stats::states(view, tree)?;
            out.alone.size += stats::chat_size(view, tree)?;
            continue;
        }
        out.shared.push(tree);
        let mut firsts: BTreeMap<u64, (bool, Vec<u64>)> = BTreeMap::new();
        for e in ends::ends_in(view, tree)? {
            if prune::doomed(view, tree, e)? || !who::who(view, tree, Some(e))?.keys().any(|c| asked.contains(c)) {
                continue;
            }
            if others.are_in(tree, Some(e))? {
                continue;
            }
            let mut from = 1;
            for p in within.iter().flatten() {
                if let Some(common) = ends::closest_common(view, tree, e, *p)? {
                    from = from.max(depth(view, common)? + 1);
                }
            }
            let line = state::on_line(view, tree, Some(e), points.iter().copied().flatten())?;
            let mut line: Vec<(usize, u64)> = line.into_iter().map(|(m, far)| (far, m)).collect();
            line.sort_unstable();
            let mut left = None;
            let mut bounded = within.contains(&None);
            for (_, m) in line {
                if within.contains(&Some(m)) {
                    bounded = true;
                    break;
                }
                left = Some(m);
            }
            if let (true, Some(m)) = (bounded, left) {
                from = from.max(depth(view, m)?);
            }
            if from > depth(view, e)? {
                continue;
            }
            let after = !others.were_in(tree, Some(e))?.is_empty();
            let first = firsts.entry(at_depth(view, e, from)?).or_insert((after, Vec::new()));
            first.0 |= after;
            first.1.push(e);
        }
        for (first, (after, ends)) in firsts {
            let to = if after { &mut out.after_others } else { &mut out.alone };
            let (n, at_least) = count_below(view, tree, first, &ends)?;
            to.states.push(first);
            to.count += n;
            to.at_least |= at_least;
        }
    }
    Ok(out)
}

pub fn linked_js(view: &View, characters: &[u64]) -> Result<Js, StoreError> {
    let list = |v: Vec<u64>| Js::Arr(v.into_iter().map(Js::Big).collect());
    let going = |g: Going| {
        Js::Obj(vec![
            ("histories", list(g.histories)),
            ("states", list(g.states)),
            ("count", Js::Num(g.count as f64)),
            ("atLeast", Js::Bool(g.at_least)),
            ("size", Js::Num(g.size as f64)),
        ])
    };
    let mut total = 0;
    for c in characters.iter().collect::<BTreeSet<_>>() {
        total += stats::states(view, *c)?;
    }
    let l = linked(view, characters)?;
    Ok(Js::Obj(vec![
        ("alone", going(l.alone)),
        ("afterOthers", going(l.after_others)),
        ("shared", list(l.shared)),
        // Counts states more than one of them is in once for each.
        ("total", Js::Num(total as f64)),
        ("settled", Js::Bool(l.settled)),
    ]))
}
