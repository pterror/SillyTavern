//! Work that commits leave to do after them, in bounded steps. Every piece of it has an entry in the keyspace while it
//! is waiting, so it goes on after a restart.
//!
//! A piece whose step fails is held until the store is opened again: its entry stays, and only work that needs it done
//! waits with it. `Store::failed_steps` says what failed and why.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use super::derive::{Out, View};
use super::kinds::key;
use super::{Inner, Job, StoreError, StoreResult};
use super::{carriers, ends, hidden_lines, history, library, places, prune, relations, sessions};
use crate::keyspace::val::get_u64;

/// Steps of one queue run one after another. The queues don't wait for each other.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Queue {
    Folds,
    Depths,
    /// Deleting and hiding lines, erasing histories and lorebooks.
    Clearing,
    Moves,
    Reside,
    /// Starts to put in the lists of `ends`
    Starts,
    /// Steps of this one run when the server asks for them.
    Relations,
}

const QUEUES: usize = Queue::Relations as usize + 1;

impl Queue {
    fn step(self, view: &View, out: &mut Out, picking: &mut Picking) -> StoreResult<bool> {
        match self {
            Queue::Folds => library::fold_step(view, out, picking),
            Queue::Depths => sessions::depth_step(view, out, picking),
            Queue::Clearing => Ok(prune::step(view, out, picking)?
                || hidden_lines::step(view, out, picking)?
                || history::purge_step(view, out, picking)?
                || places::erase_step(view, out, picking)?),
            Queue::Moves => carriers::move_step(view, out, picking),
            Queue::Reside => carriers::reside_step(view, out, picking),
            Queue::Starts => ends::list_step(view, out, picking),
            Queue::Relations => unreachable!("the server runs these"),
        }
    }
}

/// `key`: the piece's entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Piece {
    pub key: Vec<u8>,
    pub what: String,
    /// The chat or character whose other pieces in the queue need this one done.
    pub tree: Option<u64>,
}

/// What failed in a queue.
#[derive(Debug, Default, Clone)]
struct Held {
    keys: HashSet<Vec<u8>>,
    /// (structure, chat or character)
    trees: HashSet<(u64, u64)>,
}

/// What a step may work on, and what it chose.
#[derive(Default)]
pub struct Picking {
    held: Arc<Held>,
    piece: Option<Piece>,
    /// Where `next` goes on. Finished pieces leave markers that a scan from the front would read each time.
    from: Option<Vec<u8>>,
}

impl Picking {
    /// Errors from here on are those of this piece.
    pub fn pick(&mut self, key: &[u8], tree: Option<u64>, what: String) {
        self.piece = Some(Piece { key: key.to_vec(), what, tree });
    }

    pub fn is_held(&self, key: &[u8]) -> bool {
        self.held.keys.contains(key)
    }

    /// Whether a piece of `structure` in `tree` failed.
    pub fn is_tree_held(&self, structure: u64, tree: u64) -> bool {
        self.held.trees.contains(&(structure, tree))
    }

    /// The chats or characters where a piece of `structure` failed.
    pub fn trees_held(&self, structure: u64) -> HashSet<u64> {
        self.held
            .trees
            .iter()
            .filter(|(s, _)| *s == structure)
            .map(|(_, tree)| *tree)
            .collect()
    }

    pub fn held_under(&self, structure: u64) -> impl Iterator<Item = &Vec<u8>> {
        let prefix = key::of(structure);
        self.held.keys.iter().filter(move |key| key.starts_with(&prefix))
    }

    /// Up to `limit` entries of `structure` that aren't held, after those of the last call; once it is through, those
    /// put before them since. `waits` as in `first`. For queues that work on one structure only.
    pub fn next(
        &mut self,
        view: &View,
        structure: u64,
        limit: usize,
        waits: impl Fn(&[u8], &[u8]) -> bool,
    ) -> StoreResult<Vec<(Vec<u8>, Vec<u8>)>> {
        let start = key::of(structure);
        let end = key::prefix_end(&start);
        loop {
            let from = self.from.take();
            let whole = from.is_none();
            let mut at = from.unwrap_or_else(|| start.clone());
            loop {
                let mut found = view.scan(&at, &end, limit)?;
                let Some((last, _)) = found.last() else { break };
                at.clone_from(last);
                at.push(0);
                found.retain(|(key, value)| !self.is_held(key) && !waits(key, value));
                if !found.is_empty() {
                    self.from = Some(at);
                    return Ok(found);
                }
            }
            if whole {
                return Ok(Vec::new());
            }
        }
    }

    /// The first entry of `structure` that isn't held. `waits`, given key and value: whether it waits for one that is.
    pub fn first(
        &self,
        view: &View,
        structure: u64,
        waits: impl Fn(&[u8], &[u8]) -> bool,
    ) -> StoreResult<Option<(Vec<u8>, Vec<u8>)>> {
        let mut from = key::of(structure);
        let end = key::prefix_end(&from);
        while let Some((key, value)) = view.scan(&from, &end, 1)?.pop() {
            if !self.is_held(&key) && !waits(&key, &value) {
                return Ok(Some((key, value)));
            }
            from = key;
            from.push(0);
        }
        Ok(None)
    }

    /// `first` of an entry whose key is its one id, chosen as `what` of that id.
    pub fn pick_first(
        &mut self,
        view: &View,
        structure: u64,
        what: &str,
    ) -> StoreResult<Option<(u64, Vec<u8>, Vec<u8>)>> {
        let Some((key, value)) = self.first(view, structure, |_, _| false)? else {
            return Ok(None);
        };
        self.pick(&key, None, what.into());
        let id = get_u64(&key, &mut key::of(structure).len())
            .ok_or_else(|| StoreError::Entry("a key of waiting work doesn't decode".into()))?;
        self.pick(&key, None, format!("{what} {id}"));
        Ok(Some((id, key, value)))
    }
}

/// `what` reads on from "failed: ", as in "erasing the history of entity 7".
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FailedStep {
    pub what: String,
    pub why: String,
}

#[derive(Default)]
struct State {
    running: bool,
    /// Asked for since the running step began.
    again: bool,
    #[cfg(test)]
    paused: bool,
    held: Arc<Held>,
    /// `Picking::from` after the last step
    from: Option<Vec<u8>>,
}

#[derive(Default)]
pub struct Background {
    queues: [Mutex<State>; QUEUES],
    failed: Mutex<Vec<FailedStep>>,
}

/// Whether the store, rather than a piece of work, is what failed. It says so itself.
fn is_store_stopped(e: &StoreError) -> bool {
    matches!(
        e,
        StoreError::Failed(_) | StoreError::Broken(_) | StoreError::Closed | StoreError::Replay(_) | StoreError::InUse(_)
    )
}

impl Background {
    fn queue(&self, queue: Queue) -> std::sync::MutexGuard<'_, State> {
        self.queues[queue as usize].lock().unwrap()
    }

    pub fn picking(&self, queue: Queue) -> Picking {
        let state = self.queue(queue);
        Picking {
            held: state.held.clone(),
            piece: None,
            from: state.from.clone(),
        }
    }

    pub fn failed(&self) -> Vec<FailedStep> {
        self.failed.lock().unwrap().clone()
    }

    /// `what` failed for good, or until the store is opened again.
    pub fn note(&self, what: String, e: &StoreError) {
        if is_store_stopped(e) {
            return;
        }
        let step = FailedStep { what, why: e.to_string() };
        let mut failed = self.failed.lock().unwrap();
        if !failed.contains(&step) {
            failed.push(step);
        }
    }

    /// Holds the piece whose step failed; whether the queue can go on without it.
    pub fn step_failed(&self, queue: Queue, picking: Picking, e: &StoreError) -> bool {
        if is_store_stopped(e) {
            return false;
        }
        let Some(piece) = picking.piece else {
            self.note(format!("finding waiting work ({queue:?})"), e);
            return false;
        };
        self.note(piece.what, e);
        let mut state = self.queue(queue);
        let held = Arc::make_mut(&mut state.held);
        held.trees.extend(get_u64(&piece.key, &mut 0).zip(piece.tree));
        held.keys.insert(piece.key)
    }

    #[cfg(test)]
    pub fn is_running(&self, queue: Queue) -> bool {
        self.queue(queue).running
    }

    /// Whether the queue was paused.
    #[cfg(test)]
    pub fn pause(&self, queue: Queue, paused: bool) -> bool {
        std::mem::replace(&mut self.queue(queue).paused, paused)
    }
}

impl Inner {
    pub(crate) fn kick(&self, queue: Queue) {
        {
            let mut state = self.background.queue(queue);
            #[cfg(test)]
            if state.paused {
                return;
            }
            if state.running {
                state.again = true;
                return;
            }
            state.running = true;
            state.again = false;
        }
        self.queue_step(queue);
    }

    fn queue_step(&self, queue: Queue) {
        let more = Arc::new(AtomicBool::new(false));
        let picked = Arc::new(Mutex::new(self.background.picking(queue)));
        let (found, picking) = (more.clone(), picked.clone());
        let me = self.me.clone();
        self.submit(Job::Derive(
            Box::new(move |view, out| {
                found.store(queue.step(view, out, &mut picking.lock().unwrap())?, Ordering::Relaxed);
                Ok(())
            }),
            Box::new(move |r| {
                let Some(i) = me.upgrade() else { return };
                let go_on = match r {
                    Ok(()) => more.load(Ordering::Relaxed),
                    Err(e) => {
                        let picking = std::mem::take(&mut *picked.lock().unwrap());
                        if !i.background.step_failed(queue, picking, &e) {
                            i.background.queue(queue).running = false;
                            return;
                        }
                        true
                    }
                };
                let again = {
                    let mut state = i.background.queue(queue);
                    #[cfg(test)]
                    let paused = state.paused;
                    #[cfg(not(test))]
                    let paused = false;
                    state.running = !paused && (go_on || state.again);
                    state.again = false;
                    state.from = picked.lock().unwrap().from.take();
                    state.running
                };
                if again {
                    i.queue_step(queue);
                }
            }),
        ));
    }

    /// Work on relations that the store was closed with, or that a commit left, a step of it. None: there is none, or
    /// it has failed.
    pub(super) fn relation_step(
        &self,
        limit: usize,
        done: Box<dyn FnOnce(StoreResult<Option<relations::RelationStep>>) + Send>,
    ) {
        let next = Arc::new(Mutex::new(None));
        let picked = Arc::new(Mutex::new(self.background.picking(Queue::Relations)));
        let (found, picking) = (next.clone(), picked.clone());
        let me = self.me.clone();
        self.submit(Job::Derive(
            Box::new(move |view, out| {
                *found.lock().unwrap() = relations::relation_step(view, out, limit, &mut picking.lock().unwrap())?;
                Ok(())
            }),
            Box::new(move |r| {
                let e = match r {
                    Ok(()) => return done(Ok(next.lock().unwrap().take())),
                    Err(e) => e,
                };
                let picking = std::mem::take(&mut *picked.lock().unwrap());
                match me.upgrade() {
                    Some(i) if i.background.step_failed(Queue::Relations, picking, &e) => i.relation_step(limit, done),
                    _ => done(Err(e)),
                }
            }),
        ));
    }
}
