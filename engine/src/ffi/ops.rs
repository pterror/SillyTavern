//! What requests do.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex, Weak};
use std::time::Duration;

use super::args::{
    Result, based_record, bytes_of, field_arg, integer, integers, invalid, list, opt_integer, record, req_integer,
    string,
};
use super::queries::{
    TreeQuery, chat_query, clauses_from_js, library_entities_args, library_keys, library_query_from_js, query_from_js,
    resume_from_js, tag_query_from_js, weights_from_js, world_query,
};
use super::wire::{self, Arg, FromArg, Obj, Reader, Status};
use super::{Answer, Port, encoded, pool, values};
use crate::direct;
use crate::search::Scope;
use crate::store::bulk::Loader;
use crate::store::chat_query::Js;
use crate::store::kinds::key;
use crate::store::visits::{Changed, Visited};
use crate::store::{Reads, Snapshot, Store, StoreConfig, StoreError, StoreResult, library_search, tags};
use crate::sync::lock;

/// Answer in the call, however long it takes.
const NOW: u32 = 1;
/// Answer in the call if nothing has to wait.
const DIRECT: u32 = 2;
/// Keep what the request's snapshot reads, for `meets`.
const WATCHED: u32 = 4;

/// What a read answered in the call may take before an engine thread does it.
const DIRECT_TIME: Duration = Duration::from_micros(200);
const DIRECT_BYTES: usize = 256 << 10;

/// What a port's JavaScript has open, by the numbers it gave.
#[derive(Default)]
pub struct Held {
    stores: HashMap<u32, Arc<Shared>>,
    pub(super) snapshots: HashMap<u64, Taken>,
    loads: HashMap<u64, SharedLoader>,
    changes: HashMap<u64, Vec<Arc<Changed>>>,
    /// Number of the last notice.
    noticed: u64,
    dropped: bool,
}

impl Held {
    pub fn drop_all(&mut self) -> Held {
        let all = std::mem::take(self);
        self.dropped = true;
        all
    }
}

pub(super) struct Taken {
    /// None once released.
    pin: Option<Arc<Pin>>,
    visited: Option<Arc<Visited>>,
}

/// A snapshot, taken at its first read.
struct Pin {
    store: Arc<Shared>,
    at: Mutex<Option<Arc<Snapshot>>>,
    visited: Option<Arc<Visited>>,
}

impl Pin {
    fn get(&self) -> StoreResult<Arc<Snapshot>> {
        let mut at = direct::lock(&self.at)?;
        if let Some(s) = &*at {
            return Ok(s.clone());
        }
        let s = Arc::new(match &self.visited {
            Some(v) => self.store.snapshot_visiting(v.clone())?,
            None => self.store.snapshot()?,
        });
        *at = Some(s.clone());
        Ok(s)
    }
}

type SharedLoader = Arc<Mutex<Option<Loader>>>;

/// A store opened in this process, for every port that opens its directory.
pub struct Shared {
    store: Store,
    /// Closing was asked for, so opening its directory gives a new one.
    closing: AtomicBool,
    /// Bulk loads begun; closing drops those not finished, which hold the directory's lock.
    loads: Mutex<Vec<Weak<Mutex<Option<Loader>>>>>,
    /// After `store`: it says that the store is dropped, so closed.
    _gone: Gone,
}

impl std::ops::Deref for Shared {
    type Target = Store;
    fn deref(&self) -> &Store {
        &self.store
    }
}

#[derive(Default)]
struct Gate {
    gone: Mutex<bool>,
    changed: Condvar,
}

struct Gone(Arc<Gate>);

impl Drop for Gone {
    fn drop(&mut self) {
        *lock(&self.0.gone) = true;
        self.0.changed.notify_all();
    }
}

#[derive(Default)]
struct Slot {
    store: Weak<Shared>,
    gate: Option<Arc<Gate>>,
}

static OPEN: LazyLock<Mutex<HashMap<PathBuf, Arc<Mutex<Slot>>>>> = LazyLock::new(Default::default);

/// The store in `dir`, opened if this process hasn't it open. Waits for one that is still closing.
fn open_shared(dir: &Path) -> StoreResult<Arc<Shared>> {
    let at = std::path::absolute(dir).unwrap_or_else(|_| dir.to_path_buf());
    let slot = lock(&OPEN).entry(at).or_default().clone();
    let mut slot = lock(&slot);
    match (slot.store.upgrade(), slot.gate.take()) {
        (Some(s), gate) if !s.closing.load(Ordering::SeqCst) => {
            slot.gate = gate;
            return Ok(s);
        }
        (Some(s), _) => s.close(),
        (None, Some(gate)) => {
            let mut gone = lock(&gate.gone);
            while !*gone {
                gone = gate.changed.wait(gone).unwrap_or_else(|e| e.into_inner());
            }
        }
        (None, None) => {}
    }
    let s = shared(Store::open(dir, StoreConfig::default())?);
    *slot = Slot {
        store: Arc::downgrade(&s),
        gate: Some(s._gone.0.clone()),
    };
    Ok(s)
}

fn shared(store: Store) -> Arc<Shared> {
    Arc::new(Shared {
        store,
        closing: AtomicBool::new(false),
        loads: Mutex::default(),
        _gone: Gone(Arc::default()),
    })
}

/// The answer that tells of `changes`: the store's number and, for `meets`, the notice's.
pub fn notice(held: &Mutex<Held>, store: u32, changes: Vec<Arc<Changed>>) -> Vec<u8> {
    let mut held = lock(held);
    held.noticed += 1;
    let number = held.noticed;
    let value = Js::Obj(vec![
        ("number", values::num(number)),
        ("seq", values::num(changes.last().map_or(0, |c| c.seq()))),
        ("keys", Js::Num(changes.iter().map(|c| c.len()).sum::<usize>() as f64)),
    ]);
    if !held.dropped {
        held.changes.insert(number, changes);
    }
    wire::answer(f64::from(store), Status::Notice, &value)
}

/// The arguments after the operation's name; one that isn't there is undefined.
struct Args<'b, 'a>(&'b [Arg<'a>]);

impl<'b, 'a> Args<'b, 'a> {
    fn at(&self, i: usize) -> &'b Arg<'a> {
        self.0.get(i).unwrap_or(&Arg::Undefined)
    }
    fn of<T: FromArg<'b, 'a>>(&self, i: usize, name: &str) -> Result<T> {
        T::of(name, self.at(i))
    }
    fn number(&self, i: usize, name: &str) -> Result<u64> {
        integer(name, self.at(i))
    }
    fn count(&self, i: usize, name: &str) -> Result<usize> {
        Ok(self.number(i, name)? as usize)
    }
}

enum Outcome {
    Now(StoreResult<Js>),
    Later,
}

/// Runs a request. The answer, unless it comes through the queue.
pub fn call(port: &Arc<Port>, ticket: f64, request: &[u8]) -> Option<Vec<u8>> {
    match run(port, ticket, request) {
        Ok(Outcome::Now(result)) => Some(encoded(ticket, result)),
        Ok(Outcome::Later) => None,
        Err(why) => Some(wire::answer(ticket, Status::Refused, &Js::Text(why.0.into_bytes()))),
    }
}

struct Head {
    ticket: f64,
    snapshot: u64,
    store: u32,
    flags: u32,
}

fn run(port: &Arc<Port>, ticket: f64, request: &[u8]) -> Result<Outcome> {
    let (head, values) = request.split_at(wire::REQUEST_HEAD);
    let head = Head {
        ticket,
        snapshot: f64::from_le_bytes(head[8..16].try_into().unwrap()) as u64,
        store: u32::from_le_bytes(head[16..20].try_into().unwrap()),
        flags: u32::from_le_bytes(head[20..24].try_into().unwrap()),
    };
    let values = Reader::new(values).all()?;
    let Some((Arg::Text(op), args)) = values.split_first() else {
        return Err(invalid("request has no operation".into()));
    };
    let args = Args(args);
    if let Some(done) = without_store(port, &head, op, &args)? {
        return Ok(done);
    }
    let store = lock(&port.held)
        .stores
        .get(&head.store)
        .cloned()
        .ok_or_else(|| invalid("no such store".into()))?;
    if let Some(done) = on_store(port, &store, &head, op, &args)? {
        return Ok(done);
    }
    let query = on_snapshot(op, &args)?.ok_or_else(|| invalid(format!("no operation {op}")))?;
    let pin = pinned(port, &store, &head)?;
    Ok(read(port, &store, &head, move || query(&*pin.get()?)))
}

fn without_store(port: &Arc<Port>, head: &Head, op: &str, args: &Args) -> Result<Option<Outcome>> {
    let opened = |dir: PathBuf, open: fn(&Path) -> StoreResult<Arc<Shared>>| {
        let (port, number) = (port.clone(), head.store);
        move || {
            let s = open(&dir)?;
            let mut held = lock(&port.held);
            if !held.dropped {
                held.stores.insert(number, s);
            }
            Ok(Js::Null)
        }
    };
    let done = || Ok(Some(Outcome::Now(Ok(Js::Null))));
    match op {
        "open" | "openReadOnly" => {
            let dir = PathBuf::from(args.of::<String>(0, "dir")?);
            let open = opened(
                dir,
                match op {
                    "open" => open_shared,
                    _ => |dir| Store::open_read_only(dir, StoreConfig::default(), crate::store::global_pool()).map(shared),
                },
            );
            if head.flags & NOW != 0 {
                return Ok(Some(Outcome::Now(open())));
            }
            let answer = Answer::new(port, head.ticket);
            pool::alone("st-open", Box::new(move || answer.give(open())));
            Ok(Some(Outcome::Later))
        }
        "release" => {
            let mut held = lock(&port.held);
            let watched = held.snapshots.get_mut(&head.snapshot).and_then(|s| {
                let pin = s.pin.take();
                s.visited.is_some().then_some(pin)
            });
            let pin = match watched {
                Some(pin) => pin,
                None => held.snapshots.remove(&head.snapshot).and_then(|s| s.pin),
            };
            drop(held);
            if let Some(pin) = pin {
                unpin(pin);
            }
            done()
        }
        "forgetSnapshot" => {
            let gone = lock(&port.held).snapshots.remove(&head.snapshot);
            if let Some(pin) = gone.and_then(|s| s.pin) {
                unpin(pin);
            }
            done()
        }
        "forgetChanges" => {
            let number = args.number(0, "changes")?;
            let gone = lock(&port.held).changes.remove(&number);
            drop(gone);
            done()
        }
        "forgetStore" => {
            let gone = lock(&port.held).stores.remove(&head.store);
            pool::alone("st-close", Box::new(move || drop(gone)));
            done()
        }
        "meets" => {
            let number = args.number(0, "changes")?;
            let held = lock(&port.held);
            let visited = held.snapshots.get(&head.snapshot).and_then(|s| s.visited.clone());
            let changes = held.changes.get(&number).cloned();
            drop(held);
            let changes = changes.ok_or_else(|| invalid("no such changes".into()))?;
            // A snapshot without reads depends on nothing.
            let meets = visited.is_some_and(|v| changes.iter().any(|c| v.meets(c)));
            Ok(Some(Outcome::Now(Ok(Js::Bool(meets)))))
        }
        "loadAdd" | "loadFinish" | "loadAbandon" => {
            let number = args.number(0, "load")?;
            if op == "loadAbandon" {
                if let Some(loader) = lock(&port.held).loads.remove(&number) {
                    pool::alone("st-load", Box::new(move || drop(lock(&loader).take())));
                }
                return done();
            }
            let finished = || StoreError::Rejected("load already finished".into());
            let loader = lock(&port.held).loads.get(&number).cloned();
            let answer = Answer::new(port, head.ticket);
            if op == "loadAdd" {
                let records = list("records", args.at(1), |name, v| record(<&Obj>::of(name, v)?))?;
                pool::alone(
                    "st-load",
                    Box::new(move || {
                        let added = loader.ok_or_else(finished).and_then(|l| {
                            lock(&l).as_mut().ok_or_else(finished)?.add(records)?;
                            Ok(Js::Null)
                        });
                        answer.give(added);
                    }),
                );
            } else {
                pool::alone(
                    "st-load",
                    Box::new(move || {
                        let stats = loader.ok_or_else(finished).and_then(|l| {
                            // Held to the end: closing the store waits for it.
                            let mut held = lock(&l);
                            held.take().ok_or_else(finished)?.finish()
                        });
                        answer.give(stats.map(values::load_stats));
                    }),
                );
            }
            Ok(Some(Outcome::Later))
        }
        "textMatches" => {
            let clauses = list("clauses", args.at(0), |name, v| {
                let c = <&Obj>::of(name, v)?;
                Ok(crate::search::text::MatchClause {
                    text: c.get("text")?.ok_or_else(|| invalid("clause text is missing".into()))?,
                    prefix: c.get("prefix")?.unwrap_or(false),
                    negate: c.get("negate")?.unwrap_or(false),
                })
            })?;
            let texts = args.of::<Vec<String>>(1, "texts")?;
            Ok(Some(Outcome::Now(Ok(values::arr(texts, |text| {
                match crate::search::text::match_spans(&text, &clauses) {
                    Some(spans) => {
                        values::arr(spans.into_iter().flat_map(|(start, end)| [start, end]), |n| Js::Num(f64::from(n)))
                    }
                    None => Js::Null,
                }
            })))))
        }
        "forgetRecords" => {
            crate::log::records::forget_all();
            done()
        }
        "memoryCommitted" => Ok(Some(Outcome::Now(Ok(Js::Num(crate::memory::committed() as f64))))),
        _ => Ok(None),
    }
}

fn unpin(pin: Arc<Pin>) {
    let quickly = Arc::strong_count(&pin) > 1
        || pin.at.try_lock().is_ok_and(|at| {
            at.as_ref().is_none_or(|s| Arc::strong_count(s) > 1 || s.drops_quickly())
        });
    if quickly {
        drop(pin);
    } else {
        pool::spawn(Box::new(move || drop(pin)));
    }
}

/// The request's snapshot, or one for this read alone if it names none.
fn pinned(port: &Port, store: &Arc<Shared>, head: &Head) -> Result<Arc<Pin>> {
    let pin = |visited: Option<Arc<Visited>>| {
        Arc::new(Pin {
            store: store.clone(),
            at: Mutex::new(None),
            visited,
        })
    };
    if head.snapshot == 0 {
        return Ok(pin(None));
    }
    let mut held = lock(&port.held);
    let taken = held.snapshots.entry(head.snapshot).or_insert_with(|| {
        let visited = (head.flags & WATCHED != 0).then(|| Arc::new(store.visits()));
        Taken {
            pin: Some(pin(visited.clone())),
            visited,
        }
    });
    taken.pin.clone().ok_or_else(|| invalid("snapshot released".into()))
}

/// Answers with `query`: in the call if the request asks for that and it needn't wait, else from an engine thread.
fn read(
    port: &Arc<Port>,
    store: &Arc<Shared>,
    head: &Head,
    query: impl Fn() -> StoreResult<Js> + Send + 'static,
) -> Outcome {
    if head.flags & NOW != 0 {
        return Outcome::Now(query());
    }
    if head.flags & DIRECT != 0
        && let Some(result) = direct::without_waiting(DIRECT_TIME, DIRECT_BYTES, &query)
    {
        return Outcome::Now(result);
    }
    let answer = Answer::new(port, head.ticket);
    let job: pool::Job = Box::new(move || answer.give(query()));
    // Not on the store's thread, which runs what waited for the replay.
    if let Some(job) = store.after_replay(Box::new(move || pool::spawn(job))) {
        job();
    }
    Outcome::Later
}

fn on_store(
    port: &Arc<Port>,
    store: &Arc<Shared>,
    head: &Head,
    op: &str,
    args: &Args,
) -> Result<Option<Outcome>> {
    let s = store.clone();
    Ok(Some(match op {
        "commit" => {
            let Arg::List(items) = args.at(0) else {
                return Err(invalid("records must be a list".into()));
            };
            let mut records = Vec::with_capacity(items.len());
            let mut bases = Vec::new();
            for v in items {
                let (rec, basis) = based_record(<&Obj>::of("record", v)?)?;
                records.push(rec);
                bases.extend(basis);
            }
            let answer = Answer::new(port, head.ticket);
            store.commit_from(
                records,
                bases,
                Box::new(move |result| {
                    answer.give(match result {
                        Err(StoreError::Conflict(stale)) => Ok(values::conflict(&stale)),
                        result => result.map(values::bigs),
                    })
                }),
            );
            Outcome::Later
        }
        "tokenCachePut" => {
            let puts = list("puts", args.at(0), |name, v| {
                let o = <&Obj>::of(name, v)?;
                Ok(crate::store::token_cache::Put {
                    table: req_integer(o, "table")?,
                    identity: bytes_of(o, "identity")?,
                    hash: bytes_of(o, "hash")?,
                    value: bytes_of(o, "value")?,
                    replace: o.get("replace")?.unwrap_or(false),
                })
            })?;
            let (now, granularity) = (args.of::<f64>(1, "now")?, args.of::<f64>(2, "granularity")?);
            let answer = Answer::new(port, head.ticket);
            let done = Box::new(move |r: StoreResult<()>| answer.give(r.map(|()| Js::Null)));
            store.token_cache_put(puts, now as u64, granularity as u64, done);
            Outcome::Later
        }
        "tokenCacheEvict" => {
            let (table, cap, batch) = (args.number(0, "table")?, args.of::<f64>(1, "cap")?, args.count(2, "batch")?);
            let answer = Answer::new(port, head.ticket);
            store.token_cache_evict(table, cap as u64, batch, Box::new(move |r| answer.give(r.map(Js::Bool))));
            Outcome::Later
        }
        "pairsStep" => {
            let answer = Answer::new(port, head.ticket);
            store.pairs_step(Box::new(move |r| answer.give(r.map(Js::Bool))));
            Outcome::Later
        }
        "worldbuildingRelationStep" => {
            let limit = args.count(0, "limit")?.max(1);
            let answer = Answer::new(port, head.ticket);
            store.worldbuilding_relation_step(
                limit,
                Box::new(move |r| {
                    answer.give(r.map(|step| match step {
                        None => Js::Null,
                        Some(step) => Js::Obj(vec![
                            ("book", Js::Big(step.book)),
                            ("entry", Js::Big(step.entry)),
                            ("changedSources", values::bigs(step.changed_sources)),
                            ("more", Js::Bool(step.more)),
                        ]),
                    }))
                }),
            );
            Outcome::Later
        }
        "ready" => read(port, store, head, move || s.wait_ready().map(|()| Js::Null)),
        "read" => {
            let position = args.number(0, "position")?;
            read(port, store, head, move || Ok(values::record(position, s.read(position)?, s.is_unverified(position)?)))
        }
        "feed" => {
            let (from, limit) = (args.number(0, "position")?, args.count(1, "limit")?);
            read(port, store, head, move || {
                let (records, next) = s.feed(from, limit)?;
                let mut out = Vec::with_capacity(records.len());
                for (p, r) in records {
                    out.push(values::record(p, r, s.is_unverified(p)?));
                }
                Ok(Js::Obj(vec![("records", Js::Arr(out)), ("next", Js::Big(next))]))
            })
        }
        // The character and its owned book for `slot` as they would be after committing `records`; bases are ignored.
        "cardPreview" => {
            let records = list("records", args.at(0), |name, v| Ok(based_record(<&Obj>::of(name, v)?)?.0))?;
            let character = args.number(1, "character")?;
            let slot = args.of::<String>(2, "slot")?;
            read(port, store, head, move || {
                use crate::store::{books, library, library_query};
                s.preview(records.clone(), |v| {
                    let owner = library_query::entity(v, character)?;
                    let book_key = format!("{character}:{slot}");
                    let Some(book) = library::entity_by_key(v, books::OWNED, book_key.as_bytes())? else {
                        return Ok(values::card(owner, None, Vec::new()));
                    };
                    let mut entries = Vec::new();
                    for (id, position) in books::all_entries(v, book)? {
                        if let Some(e) = books::entry_entity(v, id)? {
                            entries.push((e, position));
                        }
                    }
                    Ok(values::card(owner, library_query::entity(v, book)?, entries))
                })
            })
        }
        "durableEnd" => Outcome::Now(Ok(Js::Big(store.durable_end()))),
        "stats" => Outcome::Now(Ok(values::stats(store))),
        "load" => {
            let number = args.number(0, "load")?;
            let budget = match args.at(1) {
                Arg::Undefined | Arg::Null => None,
                Arg::Num(b) if b.is_finite() && *b >= 1.0 => Some(*b as usize),
                _ => return Err(invalid("load budget must be at least 1 byte".into())),
            };
            Outcome::Now(store.loader_in(budget).map(|loader| {
                let loader = Arc::new(Mutex::new(Some(loader)));
                let mut loads = lock(&store.loads);
                loads.retain(|l| l.strong_count() > 0);
                loads.push(Arc::downgrade(&loader));
                drop(loads);
                let mut held = lock(&port.held);
                if !held.dropped {
                    held.loads.insert(number, loader);
                }
                Js::Null
            }))
        }
        "watch" => {
            let (port, number) = (Arc::downgrade(port), head.store);
            store.watch(Box::new(move |changed| {
                if let Some(port) = port.upgrade() {
                    port.changed(number, changed);
                }
            }));
            Outcome::Now(Ok(Js::Null))
        }
        "close" => {
            s.closing.store(true, Ordering::SeqCst);
            let answer = Answer::new(port, head.ticket);
            pool::alone(
                "st-close",
                Box::new(move || {
                    let loads: Vec<SharedLoader> = lock(&s.loads).drain(..).filter_map(|l| l.upgrade()).collect();
                    for load in loads {
                        drop(lock(&load).take());
                    }
                    s.close();
                    answer.give(Ok(Js::Null));
                }),
            );
            Outcome::Later
        }
        _ => return Ok(None),
    }))
}

fn on_snapshot(op: &str, args: &Args) -> Result<Option<TreeQuery>> {
    let ids = || list("id", args.at(0), integer);
    let names = |name: &'static str| list(name, args.at(0), string);
    let object = |i: usize, name: &str| args.of::<&Obj>(i, name);
    Ok(Some(match op {
        "worldBook" => {
            let key = string("key", args.at(0))?;
            Box::new(move |s| Ok(s.world_book(&key)?.map_or(Js::Null, values::book_with_entries)))
        }
        "worldBookExists" => {
            let key = string("key", args.at(0))?;
            Box::new(move |s| s.world_book_exists(&key).map(Js::Bool))
        }
        "pairsMode" => Box::new(|s| s.pairs_mode().map(|m| Js::Num(m as u32 as f64))),
        "fav" => {
            let e = args.number(0, "entity")?;
            Box::new(move |s| Ok(s.fav(e)?.map_or(Js::Null, Js::Bool)))
        }
        "text" => {
            let (e, f) = (args.number(0, "entity")?, field_arg(args.at(1))?);
            Box::new(move |s| s.text(e, &f).map(values::text))
        }
        "version" => {
            let e = args.number(0, "entity")?;
            Box::new(move |s| s.version(e).map(values::big))
        }
        "chatQuery" => chat_query(&args.of::<String>(0, "op")?, object(1, "args")?)?,
        "worldQuery" => world_query(&args.of::<String>(0, "op")?, object(1, "args")?)?,
        "chatSearchMessages" => {
            use crate::store::chat_search::{SCAN_BYTES, Start};
            let q = object(0, "query")?;
            let (tree, limit) = (req_integer(q, "tree")?, req_integer(q, "limit")? as usize);
            let clauses = clauses_from_js(q, Scope::LIBRARY)?;
            let scan_bytes = opt_integer(q, "scanBytes")?.unwrap_or(SCAN_BYTES);
            let below = opt_integer(q, "scanBelow")?;
            let (after, weights) = match q.get::<&Obj>("after")? {
                Some(a) if below.is_none() => {
                    let score: f64 = a.get("score")?.ok_or_else(|| invalid("after.score is missing".into()))?;
                    (Some((score, req_integer(a, "doc")?)), weights_from_js(a)?)
                }
                _ => (None, None),
            };
            Box::new(move |s| {
                let start = match below {
                    Some(m) => Start::ScanBelow(m),
                    None => Start::Index { after, weights: weights.clone() },
                };
                s.chat_search_messages(tree, &clauses, start, limit, scan_bytes).map(values::found_messages)
            })
        }
        // Searches a tree's list (`recent_history::listed`). `hits`: matching rows; `scanned`: rows whose message text
        // was matched beyond the index. A row's `key` is its list position; `next` is the row to resume after.
        "chatSearchList" => {
            use crate::store::chat_search::{ListScan, ListStart, SCAN_BYTES};
            let q = object(0, "query")?;
            let (tree, limit) = (req_integer(q, "tree")?, req_integer(q, "limit")? as usize);
            let after = match q.get::<&Arg>("after")? {
                None => None,
                Some(_) => match integers(q, "after")?[..] {
                    [a, k, x] => Some((a, k, x)),
                    _ => return Err(invalid("after must be a row key".into())),
                },
            };
            let clauses = clauses_from_js(q, Scope::LIBRARY)?;
            let scan = match q.get::<bool>("scan")?.unwrap_or(false) {
                true => Some(opt_integer(q, "scanBytes")?.unwrap_or(SCAN_BYTES)),
                false => None,
            };
            let bookmarks_only = q.get::<bool>("bookmarksOnly")?.unwrap_or(false);
            let below = opt_integer(q, "scanBelow")?;
            Box::new(move |s| {
                let start = below.map_or(ListStart::Items { after }, ListStart::ScanBelow);
                let scan = scan.map(|bytes| ListScan { bytes });
                s.chat_search_list(tree, &clauses, start, limit, scan, bookmarks_only).map(values::found_in_list)
            })
        }
        "search" => {
            let q = query_from_js(object(0, "query")?)?;
            Box::new(move |s| s.search(&q).map(values::found))
        }
        "libraryPage" => {
            let q = library_query_from_js(object(0, "query")?, true)?;
            Box::new(move |s| s.library_page(&q).map(values::library_page))
        }
        "libraryPages" => {
            let qs = list("queries", args.at(0), |name, q| library_query_from_js(<&Obj>::of(name, q)?, true))?;
            Box::new(move |s| {
                let pages = qs.iter().map(|q| s.library_page(q).map(values::library_page));
                Ok(Js::Arr(pages.collect::<StoreResult<_>>()?))
            })
        }
        "librarySearch" => {
            let query = object(0, "query")?;
            let relevance = query.get::<bool>("relevance")?.unwrap_or(false);
            let sorted = !relevance || query.get::<&Obj>("sort")?.is_some();
            let q = library_query_from_js(query, sorted)?;
            let clauses = clauses_from_js(query, Scope::LIBRARY)?;
            let ordered = if relevance {
                let (after, weights) = match query.get::<&Obj>("after")? {
                    None => (None, None),
                    Some(a) => (Some(resume_from_js(a)?), weights_from_js(a)?),
                };
                library_search::Ordered::Relevance { after, weights }
            } else {
                library_search::Ordered::List
            };
            Box::new(move |s| s.library_search(&q, &clauses, ordered.clone()).map(values::library_searched))
        }
        "libraryEntities" => {
            let only = match args.at(1) {
                Arg::Undefined | Arg::Null => None,
                v => Some(<&Obj>::of("only", v)?),
            };
            let (ids, only) = library_entities_args(args.of(0, "ids")?, only)?;
            Box::new(move |s| s.library_entities_with(&ids, only.as_ref()).map(values::entities))
        }
        "libraryIds" => {
            let keys = library_keys(args.of(0, "keys")?)?;
            Box::new(move |s| Ok(values::arr(s.library_ids(&keys)?, values::big)))
        }
        "libraryNextId" => Box::new(|s| s.library_next_id().map(Js::Big)),
        "libraryByHash" => {
            let (which, limit) = (args.number(0, "which")?, args.count(2, "limit")?);
            let hash = args.of::<&[u8]>(1, "hash")?.to_vec();
            Box::new(move |s| s.library_by_hash(which, &hash, limit).map(values::bigs))
        }
        "tagPage" => {
            let q = tag_query_from_js(object(0, "query")?)?;
            Box::new(move |s| s.tag_page(&q).map(values::tag_page))
        }
        "tagCounts" => {
            let ids = ids()?;
            Box::new(move |s| s.tag_counts(&ids).map(values::tag_counts))
        }
        "tagPositions" => {
            let sort = args.number(0, "sort")?;
            if sort >= tags::SORTS {
                return Err(invalid(format!("no tag sort {sort}")));
            }
            let items = list("items", args.at(1), |name, v| {
                let o = <&Obj>::of(name, v)?;
                let id = integer("id", o.get("id")?.ok_or_else(|| invalid("item id is missing".into()))?)?;
                let order = match o.get::<&Arg>("order")? {
                    None => None,
                    Some(Arg::Null) => Some(None),
                    Some(v) => Some(Some(f64::of("order", v)?)),
                };
                Ok((id, order))
            })?;
            Box::new(move |s| {
                Ok(values::arr(s.tag_positions(sort, &items)?, |c| c.map_or(Js::Null, Js::Bytes)))
            })
        }
        "tagQueue" => {
            let (after, limit) = (args.number(0, "after")?, args.count(1, "limit")?);
            Box::new(move |s| s.tag_queue(after, limit).map(values::tag_queue))
        }
        "tagPass" => Box::new(|s| s.tag_pass().map(values::tag_pass)),
        "meta" => {
            let names = names("name")?;
            Box::new(move |s| Ok(values::arr(s.meta(&names)?, values::text)))
        }
        "tagUnused" => {
            let limit = args.count(0, "limit")?;
            Box::new(move |s| s.tag_unused(limit).map(values::tag_unused))
        }
        "tagByNames" => {
            let names = names("name")?;
            Box::new(move |s| Ok(values::arr(s.tag_by_names(&names)?, values::big)))
        }
        "deletedTagByNames" => {
            let names = names("name")?;
            Box::new(move |s| Ok(values::arr(s.deleted_tag_by_names(&names)?, values::big)))
        }
        "libraryOfType" => {
            let (kind, limit) = (args.number(0, "type")?, args.count(2, "limit")?);
            let after = match args.at(1) {
                Arg::Undefined | Arg::Null => None,
                v => Some(string("after", v)?),
            };
            Box::new(move |s| s.library_of_type(kind, after.clone(), limit).map(values::of_type))
        }
        "libraryKeys" => {
            let ids = ids()?;
            Box::new(move |s| s.library_keys(&ids).map(values::library_keys))
        }
        "libraryTagIds" => {
            let ids = ids()?;
            Box::new(move |s| Ok(values::arr(s.library_tag_ids(&ids)?, values::bigs)))
        }
        "tagAssignments" => {
            let (from, limit) = (args.number(0, "from")?, args.count(1, "limit")?);
            Box::new(move |s| s.tag_assignments(from, limit).map(values::tag_assignments))
        }
        "tagKeys" => {
            let ids = ids()?;
            Box::new(move |s| s.tag_keys(&ids).map(values::tag_keys))
        }
        "tagMaxOrder" => Box::new(|s| Ok(s.tag_max_order()?.map_or(Js::Null, Js::Num))),
        "tagStatus" => {
            let keys = names("key")?;
            Box::new(move |s| s.tag_status(&keys).map(values::tag_statuses))
        }
        "tagFeed" => {
            let structure = match args.of::<String>(0, "which")?.as_str() {
                "tags" => key::TAG_CHANGE,
                "entities" => key::ENTITY_TAG_CHANGE,
                other => return Err(invalid(format!("no tag feed {other}"))),
            };
            let (after, limit) = (args.number(1, "position")?, args.count(2, "limit")?);
            Box::new(move |s| s.tag_feed(structure, after, limit).map(values::tag_feed))
        }
        _ => return Ok(None),
    }))
}
