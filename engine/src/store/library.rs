use std::collections::BTreeSet;

use super::StoreError;
use super::background::Picking;
use super::books;
use super::derive::{Deriver, Loc, Out, View};
use super::kinds::{
    Cur, Owner, bytes, dead, drop_text, drop_text_of, drop_text_records, field, id, key,
    loc_bytes, parse_loc, text_value, version, whole_json,
};
use super::message_files;
use super::searched;
use super::tags;
use crate::keyspace::val::{Val, counter_value, get_bytes, get_u64, put_bytes, put_u64};
use crate::log::format::{FieldRef, Record, Value, get_uvarint, put_uvarint};
use unicode_normalization::UnicodeNormalization;

pub const CHARACTER: u64 = 0;
pub const HISTORY: u64 = 1;

/// Field of a character: the lists it is in, a JSON array of strings (`LISTS_FIELD` in src/library-codes.js).
/// Without it, or without a list known here, it is in Characters.
pub const LISTS_FIELD: &[u8] = b"\x01lists";

/// What an entity is listed as: its place among the orders, counts and numbers. Each is in one, so that a query of
/// several has nothing twice.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Listed {
    Character = 0,
    History = 1,
    Persona = 2,
    CharacterAndPersona = 3,
}

impl Listed {
    pub const ALL: [Listed; 4] = [Listed::Character, Listed::History, Listed::Persona, Listed::CharacterAndPersona];

    pub fn of_code(code: u64) -> Option<Listed> {
        Listed::ALL.into_iter().find(|l| *l as u64 == code)
    }

    /// The type of what is listed so.
    pub fn kind(self) -> u64 {
        if self == Listed::History { HISTORY } else { CHARACTER }
    }

    fn of_lists(json: Option<&[u8]>) -> Listed {
        let lists = json.and_then(super::relations::json_strings_of_list).unwrap_or_default();
        let has = |name: &[u8]| lists.iter().any(|l| l == name);
        match (has(b"characters"), has(b"personas")) {
            (true, true) => Listed::CharacterAndPersona,
            (false, true) => Listed::Persona,
            _ => Listed::Character,
        }
    }
}

/// None for an entity that isn't in a list by its type.
pub fn listed(view: &View, e: u64, kind: u64) -> Result<Option<Listed>, StoreError> {
    Ok(match kind {
        HISTORY => Some(Listed::History),
        CHARACTER => {
            let json = super::history::json_value(view, e, &FieldRef::Key(LISTS_FIELD.to_vec()))?;
            Some(Listed::of_lists(json.as_deref()))
        }
        _ => None,
    })
}

pub fn listed_of(view: &View, e: u64) -> Result<Option<Listed>, StoreError> {
    match entity_info(view, e)? {
        Some((kind, _, _)) => listed(view, e, kind),
        None => Ok(None),
    }
}

pub fn field_written(
    view: &View,
    out: &mut Out,
    e: u64,
    at: Loc,
    f: &FieldRef,
    new: tags::Written,
) -> Result<(), StoreError> {
    if matches!(f, FieldRef::Key(k) if k == LISTS_FIELD) {
        let listed = match &new {
            tags::Written::Json(json) => Listed::of_lists(Some(json)),
            _ => Listed::Character,
        };
        change(view, out, e, |st| {
            if st.listed != Listed::History {
                st.listed = listed;
            }
        })?;
    }
    tags::field_written(view, out, e, at, f, new)
}
pub const TAG: u64 = 2;
pub const VIEW_LIST: u64 = 7;
pub const VIEW: u64 = 8;
pub const CONDITION: u64 = 9;
pub const RANGE: u64 = 10;
pub const FIRST_SETTINGS_TYPE: u64 = 11;
pub const LAST_SETTINGS_TYPE: u64 = 34;
pub const BACKGROUND: u64 = 35;
pub const USER_IMAGE: u64 = 37;
pub const TAB_VIEW: u64 = 38;
// Name styles: a user's theme and shared styles, and a bookmark's style.
pub const NAME_STYLE: u64 = 39;
// Session a new tab without one starts from (src/tab-use.js).
pub const TAB_USE: u64 = 40;
// Account avatar as uploaded (src/account-avatar.js).
pub const ACCOUNT_IMAGE: u64 = 41;
// Message pinned to the top of recent history (src/pins.js).
pub const PIN: u64 = 42;
// Browser window's tabs, keyed by its home session (src/windows.js).
pub const WINDOW: u64 = 43;
// Per-tab area state, keyed by session (src/tab-states.js).
pub const TAB_STATE: u64 = 44;
// Preset: settings applied wherever a setting selects it (src/settings-model/presets.js).
pub const PRESET: u64 = 45;
// What a reply was requested with, keyed by its hash (src/prompt-settings.js).
pub const PROMPT_SETTINGS: u64 = 46;
// Unfinished edits of a history's messages, keyed by its id (src/message-edits.js).
pub const MESSAGE_EDITS: u64 = 47;
pub const LAST_TYPE: u64 = MESSAGE_EDITS;

pub fn has_history(kind: u64) -> bool {
    matches!(kind, books::ENTRY | books::PLACE) || (FIRST_SETTINGS_TYPE..=LAST_SETTINGS_TYPE).contains(&kind) || kind == PRESET
}

pub const NAME: u64 = 1;
pub const WORLD: u64 = 4;
pub const FOLDER_TYPE: u64 = 40;

pub const ITEM_BASE: u64 = 1024;
pub const LISTS: u64 = 8;

pub fn item_field(list: u64, item: u64) -> FieldRef {
    FieldRef::Code(ITEM_BASE + item * LISTS + list)
}

pub const BY_NAME: u64 = 0;
pub const CREATED: u64 = 1;
pub const ADDED: u64 = 2;
pub const LAST_CHAT: u64 = 3;
pub const CHAT_SIZE: u64 = 4;
pub const DATA: u64 = 5;
pub const SORTS: u64 = 6;

pub const HASH_IDENTITY: u64 = 0;
pub const HASH_CONTENT: u64 = 1;
pub const HASH_AVATAR: u64 = 2;
pub const HASH_AVATAR_IDENTITY: u64 = 3;

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub enum Scope {
    All,
    Tag(u64),
    World(Vec<u8>),
}

impl Scope {
    pub fn get(k: &[u8], at: &mut usize) -> Option<Scope> {
        Some(match get_u64(k, at)? {
            0 => Scope::All,
            1 => Scope::Tag(get_u64(k, at)?),
            2 => Scope::World(get_bytes(k, at)?),
            _ => return None,
        })
    }

    pub fn put(&self, k: &mut Vec<u8>) {
        match self {
            Scope::All => put_u64(k, 0),
            Scope::Tag(t) => {
                put_u64(k, 1);
                put_u64(k, *t);
            }
            Scope::World(w) => {
                put_u64(k, 2);
                put_bytes(k, w);
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct State {
    pub listed: Listed,
    pub fav: bool,
    pub name: Vec<u8>,
    pub nums: [Option<f64>; 5],
    pub tags: Vec<u64>,
    pub worlds: Vec<Vec<u8>>,
}

impl State {
    pub fn empty(listed: Listed, fav: bool) -> State {
        State { listed, fav, name: Vec::new(), nums: [None; 5], tags: Vec::new(), worlds: Vec::new() }
    }

    /// The reverse of `sort_key`.
    pub fn set_sort_key(&mut self, sort: u64, k: &[u8]) -> Option<()> {
        if sort == BY_NAME {
            self.name = get_bytes(k, &mut 0)?;
        } else {
            self.nums[(sort - 1) as usize] = match k {
                [0] => None,
                [1, b @ ..] => {
                    let b = u64::from_be_bytes(b.try_into().ok()?);
                    Some(f64::from_bits(if b >> 63 == 1 { b & !(1 << 63) } else { !b }))
                }
                _ => return None,
            };
        }
        Some(())
    }

    pub fn scopes(&self) -> Vec<Scope> {
        let mut s = vec![Scope::All];
        s.extend(self.tags.iter().map(|t| Scope::Tag(*t)));
        s.extend(self.worlds.iter().map(|w| Scope::World(w.clone())));
        s
    }

    pub fn sort_key(&self, sort: u64) -> Vec<u8> {
        let mut k = Vec::new();
        if sort == BY_NAME {
            put_bytes(&mut k, &self.name);
        } else {
            num_key(&mut k, self.nums[(sort - 1) as usize]);
        }
        k
    }
}

pub fn num_key(k: &mut Vec<u8>, v: Option<f64>) {
    match v {
        None => k.push(0),
        Some(v) => {
            k.push(1);
            let v = if v == 0.0 { 0.0 } else { v };
            let b = v.to_bits();
            let b = if b >> 63 == 1 { !b } else { b | 1 << 63 };
            k.extend_from_slice(&b.to_be_bytes());
        }
    }
}

pub fn fold_name(name: &[u8]) -> Vec<u8> {
    let s = String::from_utf8_lossy(name);
    s.to_lowercase()
        .nfkd()
        .filter(|c| !('\u{300}'..='\u{36f}').contains(c))
        .collect::<String>()
        .into_bytes()
}

pub fn order_prefix(scope: &Scope, sort: u64, listed: Listed, fav: bool) -> Vec<u8> {
    let mut k = key::of(key::ORDER);
    scope.put(&mut k);
    put_u64(&mut k, sort);
    put_u64(&mut k, listed as u64);
    put_u64(&mut k, u64::from(fav));
    k
}

fn order_key(scope: &Scope, sort: u64, st: &State, e: u64) -> Vec<u8> {
    let mut k = order_prefix(scope, sort, st.listed, st.fav);
    k.extend_from_slice(&st.sort_key(sort));
    put_u64(&mut k, e);
    k
}

pub fn split_order_key(rest: &[u8], sort: u64) -> Option<(Vec<u8>, u64)> {
    let mut at = 0;
    if sort == BY_NAME {
        get_bytes(rest, &mut at)?;
    } else {
        at = match rest.first()? {
            0 => 1,
            _ => 9,
        };
    }
    let sk = rest.get(..at)?.to_vec();
    let e = get_u64(rest, &mut at)?;
    (at == rest.len()).then_some((sk, e))
}

pub fn rand_prefix(scope: &Scope, listed: Listed, fav: bool) -> Vec<u8> {
    let mut k = key::of(key::RAND);
    scope.put(&mut k);
    put_u64(&mut k, listed as u64);
    put_u64(&mut k, u64::from(fav));
    k
}

pub fn rand_key(scope: &Scope, listed: Listed, fav: bool, n: u64) -> Vec<u8> {
    let mut k = rand_prefix(scope, listed, fav);
    put_u64(&mut k, n);
    k
}

pub fn rank_host(scope: &Scope, e: u64) -> Vec<u8> {
    match scope {
        Scope::All => key::id(key::ENTITY, e),
        Scope::Tag(t) => key::ids(key::MEMBER, *t, e),
        Scope::World(w) => key::ids(books::LINKED, world_book(w), e),
    }
}

fn world_book(w: &[u8]) -> u64 {
    parse_uvarint(w).expect("lorebook scope is a book id")
}

pub fn host_numbered(k: &[u8], v: &[u8], n: Option<u64>) -> Result<Vec<u8>, StoreError> {
    if k.starts_with(&key::of(books::LINKED)) {
        let (item, _) = books::parse_linked(v)?;
        return Ok(books::linked_bytes(item, n));
    }
    Ok(host_bytes(parse_host(v)?.0, n))
}

pub fn host_bytes(l: Loc, n: Option<u64>) -> Vec<u8> {
    let mut b = loc_bytes(l);
    if let Some(n) = n {
        put_uvarint(&mut b, n);
    }
    b
}

pub fn parse_host(b: &[u8]) -> Result<(Loc, Option<u64>), StoreError> {
    let bad = || entry_err("bad host entry");
    let mut at = 0;
    let pos = get_uvarint(b, &mut at).map_err(|_| bad())?;
    let len = get_uvarint(b, &mut at).map_err(|_| bad())?;
    let n = if at < b.len() {
        Some(get_uvarint(b, &mut at).map_err(|_| bad())?)
    } else {
        None
    };
    if at != b.len() {
        return Err(bad());
    }
    Ok((Loc { pos, len }, n))
}

pub fn rank(view: &View, scope: &Scope, e: u64) -> Result<Option<u64>, StoreError> {
    if let Scope::World(w) = scope {
        return books::world_rank(view, world_book(w), e);
    }
    Ok(match view.get(&rank_host(scope, e))? {
        Some(b) => parse_host(&b)?.1,
        None => None,
    })
}

pub(super) fn current(view: &View, out: &Out, k: &[u8]) -> Result<Option<Vec<u8>>, StoreError> {
    for (ek, v) in out.entries.iter().rev() {
        if ek.as_slice() == k {
            return match v {
                Val::Put(b) => Ok(Some(b.clone())),
                Val::Del => Ok(None),
                _ => Err(entry_err("host entry stored as a number")),
            };
        }
    }
    view.get(k)
}

fn set_rank(
    view: &View,
    out: &mut Out,
    scope: &Scope,
    e: u64,
    n: Option<u64>,
) -> Result<(), StoreError> {
    if let Scope::World(w) = scope {
        return books::set_world_rank(view, out, world_book(w), e, n);
    }
    let hk = rank_host(scope, e);
    match current(view, out, &hk)? {
        Some(b) => {
            let (l, old) = parse_host(&b)?;
            if old != n {
                out.put(hk, host_bytes(l, n));
            }
            Ok(())
        }
        None if n.is_none() => Ok(()),
        None => Err(entry_err("numbered entity has no entry for its scope")),
    }
}

pub fn count_key(scope: &Scope, listed: Listed, fav: bool) -> Vec<u8> {
    let mut k = key::of(key::COUNT);
    scope.put(&mut k);
    put_u64(&mut k, listed as u64);
    put_u64(&mut k, u64::from(fav));
    k
}

pub fn entity_key_key(kind: u64, k: &[u8]) -> Vec<u8> {
    let mut out = key::id(key::ENTITY_KEY, kind);
    put_bytes(&mut out, k);
    out
}

pub fn hash_index_prefix(which: u64, hash: &[u8]) -> Vec<u8> {
    let mut k = key::id(key::HASH_INDEX, which);
    put_bytes(&mut k, hash);
    k
}

pub fn uvarint(v: u64) -> Vec<u8> {
    let mut out = Vec::new();
    put_uvarint(&mut out, v);
    out
}

pub fn parse_uvarint(b: &[u8]) -> Result<u64, StoreError> {
    let mut at = 0;
    let v = get_uvarint(b, &mut at).map_err(|_| entry_err("bad number entry"))?;
    if at != b.len() {
        return Err(entry_err("number entry has trailing bytes"));
    }
    Ok(v)
}

fn entry_err(why: &str) -> StoreError {
    StoreError::Entry(why.into())
}

pub fn counter(view: &View, k: &[u8]) -> Result<i64, StoreError> {
    match view.get(k)? {
        Some(b) => counter_value(&b).ok_or_else(|| entry_err("bad counter")),
        None => Ok(0),
    }
}

fn pointed(view: &View, k: &[u8]) -> Result<Option<(Loc, Record)>, StoreError> {
    let Some(b) = view.get(k)? else {
        return Ok(None);
    };
    let l = parse_loc(&b)?;
    let (rec, _) = view.record(l.pos)?;
    Ok(Some((l, rec)))
}

pub fn entity_info(view: &View, e: u64) -> Result<Option<(u64, Vec<u8>, f64)>, StoreError> {
    let Some(b) = view.get(&key::id(key::ENTITY, e))? else {
        return Ok(None);
    };
    let (rec, _) = view.record(parse_host(&b)?.0.pos)?;
    let added = match rec.values[3] {
        Value::F64(t) => t,
        _ => unreachable!("checked by Record::new"),
    };
    Ok(Some((id(&rec, 1), bytes(&rec, 2).to_vec(), added)))
}

/// Refuses a history that isn't there or is in the bin. A bulk load can't see what other partitions write.
pub fn require_history(view: &View, e: u64) -> Result<(), StoreError> {
    if view.is_bulk() {
        return Ok(());
    }
    if !matches!(entity_info(view, e)?, Some((HISTORY, _, _))) {
        return Err(StoreError::Rejected(format!("no history {e}")));
    }
    if super::bin::is_hidden(view, e)? {
        return Err(StoreError::Rejected(format!("history {e} is in the bin")));
    }
    Ok(())
}

pub fn entity_by_key(view: &View, kind: u64, k: &[u8]) -> Result<Option<u64>, StoreError> {
    view.get(&entity_key_key(kind, k))?
        .map(|b| parse_uvarint(&b))
        .transpose()
}

pub fn entities_of_type(
    view: &View,
    kind: u64,
    after: Option<&[u8]>,
    limit: usize,
) -> Result<(Vec<(Vec<u8>, u64)>, bool), StoreError> {
    let prefix = key::id(key::ENTITY_KEY, kind);
    let end = key::prefix_end(&prefix);
    let mut start = match after {
        Some(k) => {
            let mut s = entity_key_key(kind, k);
            s.push(0);
            s
        }
        None => prefix.clone(),
    };
    let mut out = Vec::new();
    loop {
        let batch = view.scan(&start, &end, limit.saturating_add(1).max(16))?;
        let done = batch.len() < limit.saturating_add(1).max(16);
        for (k, b) in &batch {
            let mut at = prefix.len();
            let decoded =
                get_bytes(k, &mut at).ok_or_else(|| entry_err("bad entity key"))?;
            let e = parse_uvarint(b)?;
            if out.len() == limit {
                return Ok((out, true));
            }
            out.push((decoded, e));
        }
        match batch.last() {
            Some((k, _)) if !done => {
                start = k.clone();
                start.push(0);
            }
            _ => return Ok((out, false)),
        }
    }
}

pub fn tags_of(view: &View, e: u64) -> Result<Vec<u64>, StoreError> {
    let start = key::id(key::MEMBER_OF, e);
    let end = key::prefix_end(&start);
    let carried = view.scan(&start, &end, usize::MAX)?;
    if carried.is_empty() {
        return super::bin::hidden_tags(view, e);
    }
    carried
        .into_iter()
        .map(|(k, _)| {
            let mut at = start.len();
            get_u64(&k, &mut at).ok_or_else(|| entry_err("bad membership key"))
        })
        .collect()
}

pub fn fav_of(view: &View, e: u64) -> Result<bool, StoreError> {
    Ok(pointed(view, &key::id(key::FAV, e))?.is_some_and(|(_, r)| r.values[1] == Value::Bit(true)))
}

pub fn state(view: &View, e: u64) -> Result<Option<State>, StoreError> {
    let Some((kind, _, added)) = entity_info(view, e)? else {
        return Ok(None);
    };
    state_of(view, e, kind, added)
}

fn state_of(view: &View, e: u64, kind: u64, added: f64) -> Result<Option<State>, StoreError> {
    let Some(mut st) = place_of(view, e, kind, added)? else {
        return Ok(None);
    };
    st.tags = tags_of(view, e)?;
    if kind == CHARACTER {
        st.worlds = books::worlds(view, e)?;
    }
    Ok(Some(st))
}

fn place_of(view: &View, e: u64, kind: u64, added: f64) -> Result<Option<State>, StoreError> {
    let Some(listed) = listed(view, e, kind)? else {
        return Ok(None);
    };
    if super::bin::is_hidden(view, e)? {
        return Ok(None);
    }
    let mut nums = [None; 5];
    for (sort, n) in (CREATED..SORTS).zip(nums.iter_mut()) {
        *n = sort_num(view, e, kind, Some(added), sort)?;
    }
    Ok(Some(State {
        listed,
        fav: fav_of(view, e)?,
        name: folded_name(view, e)?,
        nums,
        tags: Vec::new(),
        worlds: Vec::new(),
    }))
}

pub fn scope_changed(view: &View, out: &mut Out, e: u64, scope: &Scope, joined: bool) -> Result<(), StoreError> {
    let Some((kind, _, added)) = entity_info(view, e)? else {
        return Ok(());
    };
    let Some(st) = place_of(view, e, kind, added)? else {
        return Ok(());
    };
    let (o, n) = if joined { (None, Some(&st)) } else { (Some(&st), None) };
    reposition_scope(view, out, e, scope, o, n)
}

fn folded_name(view: &View, e: u64) -> Result<Vec<u8>, StoreError> {
    Ok(text_value(view, e, &FieldRef::Code(NAME))?
        .map(|n| fold_name(&n))
        .unwrap_or_default())
}

pub fn sort_num(
    view: &View,
    e: u64,
    kind: u64,
    added: Option<f64>,
    sort: u64,
) -> Result<Option<f64>, StoreError> {
    let added = || -> Result<Option<f64>, StoreError> {
        Ok(match added {
            Some(a) => Some(a),
            None => entity_info(view, e)?.map(|(_, _, a)| a),
        })
    };
    // The states a character is in are in other partitions of a bulk load; `Loader::order_speakers` puts it in order.
    if view.is_bulk() && matches!(sort, LAST_CHAT | CHAT_SIZE) {
        let before = View { bulk: false, ..view.stored() };
        return sort_num(&before, e, kind, None, sort);
    }
    Ok(match sort {
        CREATED | ADDED if kind == HISTORY => added()?,
        ADDED => added()?,
        CREATED => match pointed(view, &key::id(key::CREATE_DATE, e))? {
            Some((_, r)) => match r.values[1] {
                Value::F64(v) => Some(v),
                _ => None,
            },
            None => None,
        },
        DATA if kind == HISTORY => None,
        DATA => Some(match pointed(view, &key::id(key::DATA_SIZE, e))? {
            Some((_, r)) => id(&r, 1) as f64,
            None => 0.0,
        }),
        LAST_CHAT => Some(super::stats::last_chat(view, e)?.unwrap_or(0) as f64),
        CHAT_SIZE => Some(super::stats::chat_size(view, e)? as f64),
        _ => Some(0.0),
    })
}

pub type ListedSortKey = (Listed, Vec<u8>);

pub fn listed_sort_key(view: &View, e: u64, sort: u64) -> Result<Option<ListedSortKey>, StoreError> {
    let Some((kind, _, added)) = entity_info(view, e)? else {
        return Ok(None);
    };
    let Some(listed) = listed(view, e, kind)? else {
        return Ok(None);
    };
    if super::bin::is_hidden(view, e)? {
        return Ok(None);
    }
    let mut sk = Vec::new();
    if sort == BY_NAME {
        put_bytes(&mut sk, &folded_name(view, e)?);
    } else {
        num_key(&mut sk, sort_num(view, e, kind, Some(added), sort)?);
    }
    Ok(Some((listed, sk)))
}

pub fn reposition(
    view: &View,
    out: &mut Out,
    e: u64,
    old: Option<&State>,
    new: Option<&State>,
) -> Result<(), StoreError> {
    let in_old: BTreeSet<Scope> = old.map(State::scopes).unwrap_or_default().into_iter().collect();
    let in_new: BTreeSet<Scope> = new.map(State::scopes).unwrap_or_default().into_iter().collect();
    let same_position = match (old, new) {
        (Some(o), Some(n)) => o.listed == n.listed && o.fav == n.fav && (0..SORTS).all(|sort| o.sort_key(sort) == n.sort_key(sort)),
        _ => false,
    };
    let scopes: Vec<&Scope> = if same_position {
        in_old.symmetric_difference(&in_new).collect()
    } else {
        in_old.union(&in_new).collect()
    };
    for s in scopes {
        reposition_scope(view, out, e, s, old.filter(|_| in_old.contains(s)), new.filter(|_| in_new.contains(s)))?;
    }
    Ok(())
}

fn reposition_scope(
    view: &View,
    out: &mut Out,
    e: u64,
    s: &Scope,
    o: Option<&State>,
    n: Option<&State>,
) -> Result<(), StoreError> {
    for sort in 0..SORTS {
        let ok = o.map(|st| order_key(s, sort, st, e));
        let nk = n.map(|st| order_key(s, sort, st, e));
        if ok == nk {
            continue;
        }
        if let Some(ok) = ok {
            out.del(ok);
        }
        if let Some(nk) = nk {
            out.put(nk, Vec::new());
        }
    }
    let op = o.map(|st| (st.listed, st.fav));
    let np = n.map(|st| (st.listed, st.fav));
    if op == np {
        return Ok(());
    }
    if let Some((listed, fav)) = op {
        out.add(count_key(s, listed, fav), -1);
        if !view.is_bulk() {
            unnumber(view, out, s, listed, fav, e)?;
        }
    }
    if let Some((listed, fav)) = np {
        let ck = count_key(s, listed, fav);
        if !view.is_bulk() {
            let n = counter(view, &ck)?;
            out.put(rand_key(s, listed, fav, n as u64), uvarint(e));
            set_rank(view, out, s, e, Some(n as u64))?;
        }
        out.add(ck, 1);
    }
    Ok(())
}

fn unnumber(
    view: &View,
    out: &mut Out,
    s: &Scope,
    listed: Listed,
    fav: bool,
    e: u64,
) -> Result<(), StoreError> {
    let n = rank(view, s, e)?.ok_or_else(|| entry_err("ordered entity has no number"))?;
    let size = counter(view, &count_key(s, listed, fav))?;
    let last = u64::try_from(size - 1).map_err(|_| entry_err("numbering is empty"))?;
    if n != last {
        let lk = rand_key(s, listed, fav, last);
        let moved = parse_uvarint(
            &view
                .get(&lk)?
                .ok_or_else(|| entry_err("numbering has a hole"))?,
        )?;
        out.put(rand_key(s, listed, fav, n), uvarint(moved));
        set_rank(view, out, s, moved, Some(n))?;
    }
    out.del(rand_key(s, listed, fav, last));
    set_rank(view, out, s, e, None)
}

pub fn change(
    view: &View,
    out: &mut Out,
    e: u64,
    f: impl FnOnce(&mut State),
) -> Result<(), StoreError> {
    let Some(old) = state(view, e)? else {
        return Ok(());
    };
    let mut new = old.clone();
    f(&mut new);
    if new != old {
        reposition(view, out, e, Some(&old), Some(&new))?;
    }
    Ok(())
}

pub fn places(f: &FieldRef) -> bool {
    matches!(f, FieldRef::Code(NAME)) || books::link_item(f).is_some()
}

pub fn text_changed(
    view: &View,
    out: &mut Out,
    e: u64,
    f: &FieldRef,
    new: Option<&[u8]>,
) -> Result<(), StoreError> {
    super::greeting_index::greeting_changed(view, out, e, f, new)?;
    super::item_order::value_written(view, out, e, f, new.is_some_and(|t| !t.is_empty()))?;
    super::openings::card_text_written(view, out, e, f, new)?;
    if let Some(v) = new {
        super::book_stats::value_changed(view, out, e, f, false, Some(v))?;
        message_files::text_written(out, message_files::Text::Entity(e, f), v);
    }
    match f {
        FieldRef::Code(NAME) => {
            books::name_changed(view, out, e, new)?;
            change(view, out, e, |st| {
                st.name = new.map(fold_name).unwrap_or_default();
            })
        }
        _ => match books::link_item(f) {
            Some(item) => books::link_text_changed(view, out, e, item, new),
            None => Ok(()),
        },
    }
}

pub fn resolve_tag(view: &View, tag: u64) -> Result<Option<u64>, StoreError> {
    let mut t = tag;
    for _ in 0..1024 {
        let Some((_, rec)) = pointed(view, &key::id(key::MERGE, t))? else {
            return Ok(Some(t));
        };
        match rec.values.get(1) {
            Some(Value::Id(into)) => t = *into,
            _ => return Ok(None),
        }
    }
    Err(entry_err("tag merges form a cycle"))
}

pub fn tag_sources(view: &View, tag: u64) -> Result<Vec<u64>, StoreError> {
    if view.get(&key::id(key::MERGE, tag))?.is_some() {
        return Ok(Vec::new());
    }
    let mut out = vec![tag];
    let mut i = 0;
    while i < out.len() {
        let start = key::id(key::MERGED_INTO, out[i]);
        let end = key::prefix_end(&start);
        for (k, _) in view.scan(&start, &end, usize::MAX)? {
            let mut at = start.len();
            let t = get_u64(&k, &mut at).ok_or_else(|| entry_err("bad merge key"))?;
            if !out.contains(&t) {
                out.push(t);
            }
        }
        i += 1;
    }
    Ok(out)
}

pub struct EntityCreate;

impl Deriver for EntityCreate {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (e, kind, k) = (id(rec, 0), id(rec, 1), bytes(rec, 2));
        let added = match rec.values[3] {
            Value::F64(t) => t,
            _ => unreachable!("checked by Record::new"),
        };
        if kind > LAST_TYPE {
            return Err(StoreError::Rejected(format!("no entity type {kind}")));
        }
        if view.get(&key::id(key::ENTITY, e))?.is_some() {
            return Err(StoreError::Rejected(format!("entity {e} exists")));
        }
        let kk = entity_key_key(kind, k);
        if view.get(&kk)?.is_some() {
            return Err(StoreError::Rejected(format!(
                "entity of type {kind} with that key exists"
            )));
        }
        out.put(key::id(key::ENTITY, e), host_bytes(at, None));
        if kind == CHARACTER {
            books::linker_created(view, out, e)?;
        }
        if let Some(st) = state_of(view, e, kind, added)? {
            reposition(view, out, e, None, Some(&st))?;
        }
        match kind {
            TAG => tags::created(view, out, e, at)?,
            books::BOOK => books::created(view, out, e, k)?,
            books::ENTRY => super::places::entry_created(out, e, k)?,
            HISTORY => super::who::history_created(out, e),
            _ => {}
        }
        searched::created(view, out, e, kind, k, searched::marked(view, kind, e)?)?;
        super::book_stats::created(view, out, e, kind)?;
        if kind == books::PLACE {
            super::places::created(view, out, e, k)?;
        }
        out.put(kk, uvarint(e));
        out.max(key::of(key::NEXT_ENTITY), e + 1);
        version(view, out, e, at)?;
        books::container_touched(view, out, kind, e, k, at)?;
        Ok(())
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        let e = id(rec, 0);
        Ok(live_host(view, &key::id(key::ENTITY, e), pos)?
            || super::history::is_deleted_at(view, e, pos)?)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        let e = id(rec, 0);
        repoint_host(view, out, &key::id(key::ENTITY, e), from, to)?;
        super::history::repoint_deletion(view, out, e, from, to)
    }
}

/// The record at `at` has the type, key and time of `e` from now on.
fn told_again(view: &View, out: &mut Out, e: u64, at: Loc) -> Result<(), StoreError> {
    let ek = key::id(key::ENTITY, e);
    if let Some(b) = view.get(&ek)? {
        dead(out, parse_host(&b)?.0);
    }
    let n = match current(view, out, &ek)? {
        Some(b) => parse_host(&b)?.1,
        None => None,
    };
    out.put(ek, host_bytes(at, n));
    version(view, out, e, at)
}

pub struct EntityUpdate;

impl Deriver for EntityUpdate {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (e, kind, k) = (id(rec, 0), id(rec, 1), bytes(rec, 2));
        let added = match rec.values[3] {
            Value::F64(t) => t,
            _ => unreachable!("checked by Record::new"),
        };
        let Some(old) = super::damage::readable(view.log, || entity_info(view, e))? else {
            return told_again(view, out, e, at);
        };
        let Some((old_kind, old_k, old_added)) = old else {
            return Err(StoreError::Rejected(format!("no entity {e}")));
        };
        if kind != old_kind {
            return Err(StoreError::Rejected(format!(
                "entity {e} is of type {old_kind}, not {kind}"
            )));
        }
        if k != old_k.as_slice() {
            if matches!(kind, books::BOOK | books::ENTRY | books::PLACE) {
                return Err(StoreError::Rejected(format!(
                    "entity of type {kind} can't change its key"
                )));
            }
            if !super::bin::is_hidden(view, e)? {
                let kk = entity_key_key(kind, k);
                if view.get(&kk)?.is_some() {
                    return Err(StoreError::Rejected(format!(
                        "entity of type {kind} with that key exists"
                    )));
                }
                out.del(entity_key_key(kind, &old_k));
                out.put(kk, uvarint(e));
                searched::rekeyed(view, out, e, kind, &old_k, k)?;
            }
        }
        let old = state_of(view, e, kind, old_added)?;
        let new = state_of(view, e, kind, added)?;
        if old != new {
            reposition(view, out, e, old.as_ref(), new.as_ref())?;
        }
        told_again(view, out, e, at)?;
        if kind == TAG {
            tags::touched(view, out, e, at)?;
        }
        Ok(())
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        let e = id(rec, 0);
        Ok(live_host(view, &key::id(key::ENTITY, e), pos)?
            || super::history::is_deleted_at(view, e, pos)?)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        let e = id(rec, 0);
        repoint_host(view, out, &key::id(key::ENTITY, e), from, to)?;
        super::history::repoint_deletion(view, out, e, from, to)
    }
}

fn live_at(view: &View, k: &[u8], pos: u64) -> Result<bool, StoreError> {
    Ok(view
        .get(k)?
        .map(|b| parse_loc(&b))
        .transpose()?
        .is_some_and(|l| l.pos == pos))
}

fn repoint_at(view: &View, out: &mut Out, k: &[u8], from: u64, to: Loc) -> Result<(), StoreError> {
    if live_at(view, k, from)? {
        out.put(k.to_vec(), loc_bytes(to));
    }
    Ok(())
}

pub(super) fn live_host(view: &View, k: &[u8], pos: u64) -> Result<bool, StoreError> {
    Ok(match view.get(k)? {
        Some(b) => parse_host(&b)?.0.pos == pos,
        None => false,
    })
}

pub(super) fn repoint_host(
    view: &View,
    out: &mut Out,
    k: &[u8],
    from: u64,
    to: Loc,
) -> Result<(), StoreError> {
    if let Some(b) = view.get(k)? {
        let (l, n) = parse_host(&b)?;
        if l.pos == from {
            out.put(k.to_vec(), host_bytes(to, n));
        }
    }
    Ok(())
}

fn drop_pointers(
    view: &View,
    out: &mut Out,
    prefix: &[u8],
) -> Result<Vec<(Vec<u8>, Loc)>, StoreError> {
    let end = key::prefix_end(prefix);
    let mut found = Vec::new();
    for (k, v) in view.scan(prefix, &end, usize::MAX)? {
        let l = parse_loc(&v)?;
        dead(out, l);
        out.del(k.clone());
        found.push((k, l));
    }
    Ok(found)
}

/// The records that delete `e` of type and key `info`. A character's name is kept first, for the chats that stay. An
/// entry goes with all its places, each by a record of its own, so that each record stays until the history it erases
/// is gone.
pub fn deletions(view: &View, e: u64, info: Option<(u64, Vec<u8>)>) -> Result<Vec<Record>, StoreError> {
    let mut all = match info {
        Some((books::ENTRY, _)) => super::places::holder_places(view, e)?,
        _ => Vec::new(),
    };
    all.push(e);
    let kind = crate::log::format::kind_by_name("entityDelete").expect("a kind");
    let delete = |e: u64| Record::new(kind, vec![Value::Id(e)]).map_err(|e| StoreError::Rejected(e.to_string()));
    let mut out = Vec::new();
    if let Some((CHARACTER, k)) = info {
        out.extend(super::who::erased_by_deletion(view, e, k)?);
    }
    for e in all {
        out.push(delete(e)?);
    }
    Ok(out)
}

pub struct EntityDelete;

impl Deriver for EntityDelete {
    fn prepares(&self) -> bool {
        true
    }

    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let e = id(rec, 0);
        if super::history::erase(view, out, e, at)? {
            super::bin::gone(view, out, super::bin::Thing::Entity(e))?;
            return Ok(());
        }
        let Some((kind, k, _)) = entity_info(view, e)? else {
            return Err(StoreError::Rejected(format!("no entity {e}")));
        };
        if kind == HISTORY {
            super::hidden_lines::start_gone(view, out, e, at)?;
        }
        if kind == TAG && view.get(&key::id(key::MERGE, e))?.is_none() {
            return Err(StoreError::Rejected(format!(
                "tag {e}: delete requires a tagMerge first"
            )));
        }
        if kind == books::BOOK {
            books::reject_referenced(view, e)?;
            if !super::places::book_erased(view, out, e, at)? {
                books::drop_free(view, out, e)?;
                dead(out, at);
            }
        } else {
            dead(out, at);
        }
        delete_entity(view, out, e, kind, &k, at)
    }

    fn expand(&self, rec: Record, view: &View) -> Result<Vec<Record>, StoreError> {
        let e = id(&rec, 0);
        deletions(view, e, entity_info(view, e)?.map(|(kind, k, _)| (kind, k)))
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        let e = id(rec, 0);
        Ok(super::history::erasing_at(view, e, pos)? || super::places::is_erasing_at(view, e, pos)?)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        let e = id(rec, 0);
        super::history::repoint_erasing(view, out, e, from, to)?;
        super::places::repoint_erasing(view, out, e, from, to)
    }
}

fn delete_entity(
    view: &View,
    out: &mut Out,
    e: u64,
    kind: u64,
    k: &[u8],
    at: Loc,
) -> Result<(), StoreError> {
    let hidden = super::bin::gone(view, out, super::bin::Thing::Entity(e))?;
    super::greeting_index::identity_changed(out, e, true);
    if kind == CHARACTER {
        super::openings::card_gone(view, out, e)?;
        super::greeting_index::card_gone(view, out, e)?;
    }
    if kind == TAG {
        tags::tag_deleted(view, out, e, k, at)?;
    }
    if hidden {
        super::unreadable::erased(out, e);
    } else {
        searched::entity_deleted(view, out, e, kind, k)?;
    }
    super::book_stats::entity_deleted(view, out, e, kind)?;
    tags::entity_deleted(view, out, e)?;
    super::local_import::entity_deleted(view, out, e)?;
    super::choices::owner_deleted(view, out, e)?;
    super::drafts::entity_deleted(view, out, e)?;
    message_files::entity_deleted(view, out, e)?;
    books::touched(view, out, e, at)?;
    match kind {
        CHARACTER => super::unreadable::links_erased(view, out, e)?,
        books::BOOK => books::book_deleted(view, out, e)?,
        _ => {}
    }
    if let Some(st) = state(view, e)? {
        reposition(view, out, e, Some(&st), None)?;
        let mut local = std::collections::BTreeMap::new();
        for tag in &st.tags {
            let mut o = Out::default();
            super::carriers::changed(&view.with_layer(&local), &mut o, *tag, e, -1)?;
            out.entries.extend(o.entries.iter().cloned());
            o.apply(&mut local);
            tags::carriers_changed(view, out, *tag, -1)?;
            let mk = key::ids(key::MEMBER, *tag, e);
            if let Some(b) = view.get(&mk)? {
                dead(out, parse_host(&b)?.0);
            }
            out.del(mk);
            out.del(key::ids(key::MEMBER_OF, e, *tag));
            out.add(key::id(key::MEMBER_COUNT, *tag), -1);
            out.map(key::member_block(*tag, e), vec![(key::member_slot(e), 0)]);
        }
    }
    let start = key::id(key::HEAD, e);
    let end = key::prefix_end(&start);
    for (hk, v) in view.scan(&start, &end, usize::MAX)? {
        let f = field_after(&hk, key::HEAD)?;
        match Cur::parse(&v)? {
            Cur::Text(_) => {
                drop_text_records(view, out, Owner::Entity(e), &f)?;
            }
            Cur::Json(h) => {
                for n in 1..=h.edits() {
                    out.del(super::history::json_edit_key(e, &f, n));
                }
                out.del(hk);
            }
            Cur::Whole(l) => {
                dead(out, l);
                out.del(hk);
            }
        }
    }
    for s in [key::ITEM_AT, key::DATA_SIZE, key::CREATE_DATE, key::FAV] {
        if s == key::ITEM_AT {
            let p = key::id(s, e);
            let pend = key::prefix_end(&p);
            for (ik, v) in view.scan(&p, &pend, usize::MAX)? {
                let (_, l) = parse_position(&v)?;
                dead(out, l);
                out.del(ik);
            }
            continue;
        }
        drop_pointers(view, out, &key::id(s, e))?;
    }
    let ip = key::id(key::ITEM, e);
    for (ik, _) in view.scan(&ip, &key::prefix_end(&ip), usize::MAX)? {
        out.del(ik);
    }
    super::item_order::entity_gone(view, out, e)?;
    let hp = key::id(key::HASH, e);
    for (hk, v) in view.scan(&hp, &key::prefix_end(&hp), usize::MAX)? {
        let l = parse_loc(&v)?;
        if !hidden
            && let (r, _) = view.record(l.pos)?
            && let Value::Bytes(h) = &r.values[2]
        {
            let mut ik = hash_index_prefix(id(&r, 1), h);
            put_u64(&mut ik, e);
            out.del(ik);
        }
        dead(out, l);
        out.del(hk);
    }
    let ek = key::id(key::ENTITY, e);
    if let Some(b) = view.get(&ek)? {
        dead(out, parse_host(&b)?.0);
        out.del(ek);
    }
    if !hidden {
        out.del(entity_key_key(kind, k));
        super::kinds::version_deleted(view, out, e, kind, k, at)?;
    }
    Ok(())
}

pub(super) fn field_of_key(k: &[u8], entity_end: usize) -> Result<FieldRef, StoreError> {
    let mut at = entity_end;
    let bad = || entry_err("bad field key");
    get_u64(k, &mut at).ok_or_else(bad)?;
    match k.get(at) {
        Some(1) => {
            at += 1;
            Ok(FieldRef::Code(get_u64(k, &mut at).ok_or_else(bad)?))
        }
        Some(2) => {
            at += 1;
            Ok(FieldRef::Key(get_bytes(k, &mut at).ok_or_else(bad)?))
        }
        _ => Err(bad()),
    }
}

pub fn field_after(k: &[u8], structure: u64) -> Result<FieldRef, StoreError> {
    field_of_key(k, key::of(structure).len())
}

pub struct JsonValue;

impl Deriver for JsonValue {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (h, f) = (Owner::of(rec, 0), field(rec, 1));
        let e = match h {
            Owner::Entity(e) => e,
            Owner::Message(m) => {
                super::chat::edit_activity(
                    view,
                    out,
                    m,
                    super::chat::opt_id(rec, 3),
                    super::chat::opt_id(rec, 4),
                    at,
                )?;
                drop_text_of(view, out, h, f)?;
                super::chat::drop_time(view, out, m, f)?;
                let k = h.value_key(f);
                let had = view.get(&k)?;
                super::message_files::value_written(view, out, m, f, had.is_some(), Some(bytes(rec, 2)))?;
                match had {
                    Some(b) => dead(out, parse_loc(&b)?),
                    None => super::chat::shape_add(out, m, super::chat::SHAPE_EXTRA),
                }
                out.put(k, loc_bytes(at));
                super::described::value_written(view, out, m, f, Some(bytes(rec, 2)))?;
                super::openings::message_value_written(view, out, m, f, Some(bytes(rec, 2)))?;
                if *f == FieldRef::Code(super::chat::SPEAKER) {
                    let speaker = super::chat::parse_speaker(bytes(rec, 2)).ok_or_else(|| {
                        StoreError::Rejected("a speaker is a character's id, \"nobody\" or \"unknown\"".into())
                    })?;
                    super::greeting_index::refresh_first_message(view, out, m, None, Some(speaker), None)?;
                }
                return Ok(());
            }
        };
        if drop_text(view, out, e, f)?.is_some() {
            text_changed(view, out, e, f, None)?;
        }
        super::openings::card_value_written(view, out, e, f, Some(bytes(rec, 2)))?;
        super::book_stats::value_changed(view, out, e, f, true, Some(bytes(rec, 2)))?;
        message_files::text_written(out, message_files::Text::Entity(e, f), bytes(rec, 2));
        drop_json(view, out, e, f)?;
        out.put(h.value_key(f), Cur::Whole(at).bytes());
        version(view, out, e, at)?;
        books::touched(view, out, e, at)?;
        books::field_written(view, out, e, f, true)?;
        field_written(view, out, e, at, f, tags::Written::Json(bytes(rec, 2)))
    }

    fn partition(&self, rec: &Record) -> u64 {
        Owner::of(rec, 0).id()
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        Ok(match Owner::of(rec, 0) {
            Owner::Entity(e) => whole_json(view, e, field(rec, 1))?.is_some_and(|l| l.pos == pos),
            h => live_at(view, &h.value_key(field(rec, 1)), pos)?,
        })
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        let (h, f) = (Owner::of(rec, 0), field(rec, 1));
        match h {
            Owner::Entity(e) => {
                if whole_json(view, e, f)?.is_some_and(|l| l.pos == from) {
                    out.put(h.value_key(f), Cur::Whole(to).bytes());
                }
                Ok(())
            }
            Owner::Message(_) => repoint_at(view, out, &h.value_key(f), from, to),
        }
    }
}

pub fn drop_json(view: &View, out: &mut Out, e: u64, f: &FieldRef) -> Result<(), StoreError> {
    drop_json_of(view, out, Owner::Entity(e), f)
}

pub fn drop_json_of(view: &View, out: &mut Out, h: Owner, f: &FieldRef) -> Result<(), StoreError> {
    let k = h.value_key(f);
    match h {
        Owner::Entity(e) => match Cur::get(view, e, f)? {
            Some(Cur::Whole(l)) => {
                dead(out, l);
                out.del(k);
            }
            Some(Cur::Json(head)) => {
                for n in 1..=head.edits() {
                    out.del(super::history::json_edit_key(e, f, n));
                }
                out.del(k);
            }
            Some(Cur::Text(_)) | None => {}
        },
        Owner::Message(m) => {
            if let Some(b) = view.get(&k)? {
                super::message_files::value_written(view, out, m, f, true, None)?;
                dead(out, parse_loc(&b)?);
                out.del(k);
                super::chat::shape_add(out, m, -super::chat::SHAPE_EXTRA);
            }
        }
    }
    Ok(())
}

pub struct ValueDelete;

impl Deriver for ValueDelete {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (h, f) = (Owner::of(rec, 0), field(rec, 1));
        dead(out, at);
        let e = match h {
            Owner::Entity(e) => e,
            Owner::Message(m) => {
                super::chat::edit_activity(
                    view,
                    out,
                    m,
                    super::chat::opt_id(rec, 2),
                    super::chat::opt_id(rec, 3),
                    at,
                )?;
                drop_text_of(view, out, h, f)?;
                super::chat::drop_time(view, out, m, f)?;
                super::described::value_written(view, out, m, f, None)?;
                super::openings::message_value_written(view, out, m, f, None)?;
                if *f == FieldRef::Code(super::chat::SPEAKER) {
                    let (_, append) = super::chat::require_message(view, m)?;
                    let speaker = super::chat::speaker_in(&append)?;
                    super::greeting_index::refresh_first_message(view, out, m, None, Some(speaker), None)?;
                }
                return drop_json_of(view, out, h, f);
            }
        };
        if drop_text(view, out, e, f)?.is_some() {
            text_changed(view, out, e, f, None)?;
        }
        super::openings::card_value_written(view, out, e, f, None)?;
        super::book_stats::value_changed(view, out, e, f, true, None)?;
        drop_json(view, out, e, f)?;
        version(view, out, e, at)?;
        books::touched(view, out, e, at)?;
        books::field_written(view, out, e, f, false)?;
        field_written(view, out, e, at, f, tags::Written::Deleted)
    }

    fn partition(&self, rec: &Record) -> u64 {
        Owner::of(rec, 0).id()
    }

    fn is_live(&self, _: &Record, _: u64, _: &View) -> Result<bool, StoreError> {
        Ok(false)
    }

    fn repoint(&self, _: &Record, _: u64, _: Loc, _: &View, _: &mut Out) -> Result<(), StoreError> {
        Ok(())
    }
}

fn item_key(e: u64, list: u64, position: u64) -> Vec<u8> {
    let mut k = key::ids(key::ITEM, e, list);
    put_u64(&mut k, position);
    k
}

fn item_at_key(e: u64, list: u64, item: u64) -> Vec<u8> {
    let mut k = key::ids(key::ITEM_AT, e, list);
    put_u64(&mut k, item);
    k
}

pub(super) fn position_bytes(position: u64, l: Loc) -> Vec<u8> {
    let mut b = uvarint(position);
    b.extend_from_slice(&loc_bytes(l));
    b
}

pub(super) fn parse_position(b: &[u8]) -> Result<(u64, Loc), StoreError> {
    let mut at = 0;
    let bad = || entry_err("bad item place");
    let p = get_uvarint(b, &mut at).map_err(|_| bad())?;
    Ok((p, parse_loc(b.get(at..).ok_or_else(bad)?)?))
}

pub struct ItemPlace;

impl Deriver for ItemPlace {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (e, list, item, position) = (id(rec, 0), id(rec, 1), id(rec, 2), id(rec, 3));
        if list >= LISTS {
            return Err(StoreError::Rejected(format!("no list {list}")));
        }
        let ik = item_key(e, list, position);
        if let Some(b) = view.get(&ik)?
            && parse_uvarint(&b)? != item
        {
            return Err(StoreError::Rejected(format!(
                "position {position} of list {list} holds another item"
            )));
        }
        let ak = item_at_key(e, list, item);
        let was = view.get(&ak)?;
        let kind_was = super::openings::kind_before(view, e, list, item)?;
        if list == books::LINKS {
            books::link_placed(view, out, e, item, was.is_some())?;
        }
        let mut from = None;
        if let Some(b) = was {
            let (p, l) = parse_position(&b)?;
            dead(out, l);
            out.del(item_key(e, list, p));
            from = Some(p);
        }
        out.put(ik, uvarint(item));
        out.put(ak, position_bytes(position, at));
        super::item_order::placed(view, out, e, list, item, from, Some(position))?;
        super::openings::item_placed(view, out, e, list, item, kind_was)?;
        version(view, out, e, at)?;
        books::touched(view, out, e, at)?;
        Ok(())
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        let ak = item_at_key(id(rec, 0), id(rec, 1), id(rec, 2));
        Ok(match view.get(&ak)? {
            Some(b) => parse_position(&b)?.1.pos == pos,
            None => false,
        })
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        let ak = item_at_key(id(rec, 0), id(rec, 1), id(rec, 2));
        if let Some(b) = view.get(&ak)? {
            let (p, l) = parse_position(&b)?;
            if l.pos == from {
                out.put(ak, position_bytes(p, to));
            }
        }
        Ok(())
    }
}

pub struct ItemDelete;

impl Deriver for ItemDelete {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (e, list, item) = (id(rec, 0), id(rec, 1), id(rec, 2));
        dead(out, at);
        let kind_was = super::openings::kind_before(view, e, list, item)?;
        if list == books::LINKS {
            books::link_deleted(view, out, e, item)?;
        }
        let ak = item_at_key(e, list, item);
        if let Some(b) = view.get(&ak)? {
            let (p, l) = parse_position(&b)?;
            dead(out, l);
            out.del(item_key(e, list, p));
            out.del(ak);
            super::item_order::placed(view, out, e, list, item, Some(p), None)?;
        }
        drop_text(view, out, e, &item_field(list, item))?;
        super::openings::item_placed(view, out, e, list, item, kind_was)?;
        version(view, out, e, at)?;
        books::touched(view, out, e, at)?;
        Ok(())
    }

    fn is_live(&self, _: &Record, _: u64, _: &View) -> Result<bool, StoreError> {
        Ok(false)
    }

    fn repoint(&self, _: &Record, _: u64, _: Loc, _: &View, _: &mut Out) -> Result<(), StoreError> {
        Ok(())
    }
}

pub struct SortValue(pub u64);

impl SortValue {
    fn key(&self, e: u64) -> Vec<u8> {
        key::id(
            if self.0 == DATA {
                key::DATA_SIZE
            } else {
                key::CREATE_DATE
            },
            e,
        )
    }
}

impl Deriver for SortValue {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let e = id(rec, 0);
        let v = match rec.values[1] {
            Value::UInt(n) => Some(n as f64),
            Value::F64(x) => Some(x),
            _ => None,
        };
        let sort = self.0;
        change(view, out, e, |st| {
            if st.listed != Listed::History {
                st.nums[(sort - 1) as usize] = v;
            }
        })?;
        let k = self.key(e);
        if let Some(b) = view.get(&k)? {
            dead(out, parse_loc(&b)?);
        }
        out.put(k, loc_bytes(at));
        version(view, out, e, at)?;
        Ok(())
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        live_at(view, &self.key(id(rec, 0)), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        repoint_at(view, out, &self.key(id(rec, 0)), from, to)
    }
}

pub struct CardHash;

fn hash_of(rec: &Record) -> Option<&[u8]> {
    match &rec.values[2] {
        Value::Bytes(h) => Some(h),
        _ => None,
    }
}

impl Deriver for CardHash {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (e, which) = (id(rec, 0), id(rec, 1));
        if which == HASH_IDENTITY {
            super::greeting_index::identity_changed(out, e, hash_of(rec).is_some());
        }
        let k = key::ids(key::HASH, e, which);
        if let Some((l, old)) = pointed(view, &k)? {
            dead(out, l);
            if let Some(h) = hash_of(&old) {
                let mut ik = hash_index_prefix(which, h);
                put_u64(&mut ik, e);
                out.del(ik);
            }
        }
        if let Some(h) = hash_of(rec)
            && !super::bin::is_hidden(view, e)?
        {
            let mut ik = hash_index_prefix(which, h);
            put_u64(&mut ik, e);
            out.put(ik, Vec::new());
        }
        out.put(k, loc_bytes(at));
        version(view, out, e, at)?;
        Ok(())
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        live_at(view, &key::ids(key::HASH, id(rec, 0), id(rec, 1)), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        repoint_at(
            view,
            out,
            &key::ids(key::HASH, id(rec, 0), id(rec, 1)),
            from,
            to,
        )
    }
}

pub struct TagMerge;

impl Deriver for TagMerge {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let tag = id(rec, 0);
        let mk = key::id(key::MERGE, tag);
        if view.get(&mk)?.is_some() {
            return Err(StoreError::Rejected(format!("tag {tag} already merged")));
        }
        let target = match rec.values[1] {
            Value::Id(into) => resolve_tag(view, into)?,
            _ => None,
        };
        if target == Some(tag) {
            return Err(StoreError::Rejected(format!(
                "tag {tag} can't merge into itself"
            )));
        }
        out.put(mk, loc_bytes(at));
        if let Some((TAG, k, _)) = entity_info(view, tag)? {
            let mut moving = Out::default();
            super::carriers::merging(view, &mut moving, tag)?;
            let mut layer = std::collections::BTreeMap::new();
            for (mk, v) in &moving.entries {
                super::derive::apply(&mut layer, mk.clone(), v.clone());
            }
            out.entries.extend(moving.entries);
            searched::entity_deleted(&view.with_layer(&layer), out, tag, TAG, &k)?;
        }
        if counter(view, &key::id(key::MEMBER_COUNT, tag))? > 0 {
            out.put(key::id(key::FOLD, tag), Vec::new());
            if let Some(t) = target {
                out.put(key::ids(key::MERGED_INTO, t, tag), Vec::new());
            }
        }
        let start = key::id(key::MERGED_INTO, tag);
        for (k, _) in view.scan(&start, &key::prefix_end(&start), usize::MAX)? {
            let mut a = start.len();
            let from =
                get_u64(&k, &mut a).ok_or_else(|| entry_err("bad merge key"))?;
            out.del(k);
            if let Some(t) = target {
                out.put(key::ids(key::MERGED_INTO, t, from), Vec::new());
            }
        }
        tags::touched(view, out, tag, at)
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        live_at(view, &key::id(key::MERGE, id(rec, 0)), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        repoint_at(view, out, &key::id(key::MERGE, id(rec, 0)), from, to)
    }
}

pub const FOLD_SLICE: usize = 256;

pub fn fold_step(view: &View, out: &mut Out, picking: &mut Picking) -> Result<bool, StoreError> {
    let Some((tag, fk, _)) = picking.pick_first(view, key::FOLD, "merging tag")? else {
        return Ok(false);
    };
    let target = resolve_tag(view, tag)?;
    let start = key::id(key::MEMBER, tag);
    let carriers = view.scan(&start, &key::prefix_end(&start), FOLD_SLICE)?;
    let mut local = std::collections::BTreeMap::new();
    for (mk, v) in &carriers {
        let mut at = start.len();
        let e = get_u64(mk, &mut at).ok_or_else(|| entry_err("bad membership key"))?;
        let l = parse_host(v)?.0;
        let mut layers = vec![super::derive::Layer::Sorted(&local)];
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
        let mut leaving = Out::default();
        super::carriers::changed(&lv, &mut leaving, tag, e, -1)?;
        let mut left = std::collections::BTreeMap::new();
        for (k, v) in &leaving.entries {
            super::derive::apply(&mut left, k.clone(), v.clone());
        }
        o.entries.extend(leaving.entries);
        let old = state(&lv, e)?;
        tags::carriers_changed(&lv, &mut o, tag, -1)?;
        o.del(mk.clone());
        o.del(key::ids(key::MEMBER_OF, e, tag));
        o.add(key::id(key::MEMBER_COUNT, tag), -1);
        o.map(key::member_block(tag, e), vec![(key::member_slot(e), 0)]);
        let mut added = None;
        match target {
            Some(t) if lv.get(&key::ids(key::MEMBER, t, e))?.is_none() => {
                tags::carriers_changed(&lv, &mut o, t, 1)?;
                super::carriers::changed(&lv.with_layer(&left), &mut o, t, e, 1)?;
                super::kinds::assign(&mut o, e, t, l, false, None);
                added = Some(t);
            }
            _ => dead(&mut o, l),
        }
        if let Some(old) = old {
            let mut new = old.clone();
            new.tags.retain(|t| *t != tag);
            if let Some(t) = added {
                new.tags.push(t);
                new.tags.sort_unstable();
            }
            reposition(&lv, &mut o, e, Some(&old), Some(&new))?;
        }
        drop(lv);
        o.apply(&mut local);
    }
    if carriers.len() < FOLD_SLICE {
        let mut ended = Out::default();
        super::carriers::folded(view, &mut ended, tag)?;
        ended.apply(&mut local);
        local.insert(fk, crate::keyspace::val::Val::Del);
        if let Some(t) = target {
            local.insert(
                key::ids(key::MERGED_INTO, t, tag),
                crate::keyspace::val::Val::Del,
            );
        }
    }
    out.entries.extend(local);
    Ok(true)
}

pub struct TagPrune;

impl Deriver for TagPrune {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let tag = id(rec, 0);
        let mk = key::id(key::MERGE, tag);
        let k = match entity_info(view, tag)? {
            Some((TAG, k, _)) if view.get(&mk)?.is_none() && tags::unused(view, tag)? => k,
            _ => {
                dead(out, at);
                return Ok(());
            }
        };
        out.put(mk, loc_bytes(at));
        delete_entity(view, out, tag, TAG, &k, at)
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        live_at(view, &key::id(key::MERGE, id(rec, 0)), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        repoint_at(view, out, &key::id(key::MERGE, id(rec, 0)), from, to)
    }
}

pub fn deriver(kind: &str) -> Option<&'static dyn Deriver> {
    Some(match kind {
        "entityCreate" => &EntityCreate,
        "entityDelete" => &EntityDelete,
        "jsonValue" => &JsonValue,
        "valueDelete" => &ValueDelete,
        "itemPlace" => &ItemPlace,
        "itemDelete" => &ItemDelete,
        "dataSize" => &SortValue(DATA),
        "createDate" => &SortValue(CREATED),
        "cardHash" => &CardHash,
        "tagMerge" => &TagMerge,
        "entityUpdate" => &EntityUpdate,
        "tagPrune" => &TagPrune,
        _ => return None,
    })
}
