//! Deleting and restoring what is damaged (`LogError::Damaged`). What the indexes hold of an entity is taken out by its
//! values; where one can't be read, the indexes themselves are searched for the entity, which takes as long as they are
//! big. Words can't be taken out of the search index that way: they stay, and searches leave the entity out while it
//! is in the bin or gone. For an entry all of this is about its places, which is what the indexes hold.

use super::StoreError;
use super::bin;
use super::books::{self, BOOKS, LINKED};
use super::damage::readable;
use super::derive::{Out, View};
use super::kinds::key;
use super::library::{self, CHAT_SIZE, LAST_CHAT, Listed, Scope, State};
use crate::keyspace::Entries;
use crate::keyspace::val::{get_bytes, get_u64, put_bytes, put_u64};
use crate::log::format::{Record, Value, kind_by_name};

/// Entity in the bin, or place that doesn't count → what couldn't be read when it went (`Left`)
pub const LEFT: u64 = 272;
/// How many entities and places that are hidden or gone still have words in the search index
pub const FOUND_BY_WORDS: u64 = 273;

const CHUNK: usize = 4096;

fn bad(what: &str) -> StoreError {
    StoreError::Entry(format!("bad {what}"))
}

/// What puts an entity back that had unreadable values when it was hidden.
#[derive(Debug, Default, PartialEq)]
pub struct Left {
    /// Its search fields still have their words in the index.
    pub words: bool,
    pub place: Option<State>,
    /// Of `LINKED`, `HASH_INDEX` and `BOOKS`
    pub entries: Entries,
}

impl Left {
    fn bytes(&self) -> Vec<u8> {
        let mut b = Vec::new();
        put_u64(&mut b, u64::from(self.words));
        put_u64(&mut b, self.entries.len() as u64);
        for (k, v) in &self.entries {
            put_bytes(&mut b, k);
            put_bytes(&mut b, v);
        }
        put_u64(&mut b, u64::from(self.place.is_some()));
        if let Some(st) = &self.place {
            put_u64(&mut b, st.listed as u64);
            put_u64(&mut b, u64::from(st.fav));
            for sort in 0..library::SORTS {
                put_bytes(&mut b, &st.sort_key(sort));
            }
        }
        b
    }

    fn parse(b: &[u8]) -> Option<Left> {
        let at = &mut 0;
        let words = get_u64(b, at)? == 1;
        let entries = (0..get_u64(b, at)?)
            .map(|_| Some((get_bytes(b, at)?, get_bytes(b, at)?)))
            .collect::<Option<_>>()?;
        let place = if get_u64(b, at)? == 1 {
            let mut st = State::empty(Listed::of_code(get_u64(b, at)?)?, get_u64(b, at)? == 1);
            for sort in 0..library::SORTS {
                st.set_sort_key(sort, &get_bytes(b, at)?)?;
            }
            Some(st)
        } else {
            None
        };
        Some(Left { words, place, entries })
    }

    pub fn save(&self, out: &mut Out, e: u64) {
        if *self == Left::default() {
            return;
        }
        out.put(key::id(LEFT, e), self.bytes());
        if self.words {
            out.add(key::of(FOUND_BY_WORDS), 1);
        }
    }

    pub fn of(view: &View, e: u64) -> Result<Left, StoreError> {
        match view.get(&key::id(LEFT, e))? {
            Some(b) => Left::parse(&b).ok_or_else(|| bad("entry of what couldn't be read")),
            None => Ok(Left::default()),
        }
    }

    /// `e` is back.
    pub fn over(&self, out: &mut Out, e: u64) {
        out.del(key::id(LEFT, e));
        if self.words {
            out.add(key::of(FOUND_BY_WORDS), -1);
        }
    }
}

/// `e` is gone for good. Words of it that are still in the search index stay counted.
pub fn erased(out: &mut Out, e: u64) {
    out.del(key::id(LEFT, e));
}

/// `books::linker_deleted` of a character whose links may be damaged.
pub fn links_erased(view: &View, out: &mut Out, e: u64) -> Result<(), StoreError> {
    if readable(view.log, || books::linker_deleted(view, out, e))?.is_none() {
        books::unlinked(out, e, linked_entries(view, e)?.into_iter().map(|(k, _)| k));
    }
    Ok(())
}

/// Whether a search may find entities that are in the bin or gone.
pub fn any_found(view: &View) -> Result<bool, StoreError> {
    Ok(library::counter(view, &key::of(FOUND_BY_WORDS))? != 0)
}

/// Goes through the entries under `prefix` until `f` gives something.
fn search<T>(view: &View, prefix: &[u8], mut f: impl FnMut(&[u8], &[u8]) -> Option<T>) -> Result<Option<T>, StoreError> {
    let end = key::prefix_end(prefix);
    let mut start = prefix.to_vec();
    loop {
        let chunk = view.scan(&start, &end, CHUNK)?;
        if let Some(found) = chunk.iter().find_map(|(k, v)| f(k, v)) {
            return Ok(Some(found));
        }
        match chunk.last() {
            Some((k, _)) if chunk.len() == CHUNK => {
                start.clone_from(k);
                start.push(0);
            }
            _ => return Ok(None),
        }
    }
}

/// What `f` gives for the entries under `prefix`.
pub fn collect<T>(
    view: &View,
    prefix: &[u8],
    f: impl Fn(&[u8], &[u8]) -> Option<T>,
) -> Result<Vec<T>, StoreError> {
    let mut out = Vec::new();
    search::<()>(view, prefix, |k, v| {
        out.extend(f(k, v));
        None
    })?;
    Ok(out)
}

fn all(view: &View, prefix: &[u8], is: impl Fn(&[u8], &[u8]) -> bool) -> Result<Entries, StoreError> {
    collect(view, prefix, |k, v| is(k, v).then(|| (k.to_vec(), v.to_vec())))
}

/// The `HASH_INDEX` keys of `e`.
pub fn hash_entries(view: &View, e: u64) -> Result<Entries, StoreError> {
    let p = key::of(key::HASH_INDEX);
    all(view, &p, |k, _| {
        let at = &mut p.len();
        get_u64(k, at).is_some() && get_bytes(k, at).is_some() && get_u64(k, at) == Some(e)
    })
}

/// The `BOOKS` entry of `e`.
pub fn book_entries(view: &View, e: u64) -> Result<Entries, StoreError> {
    let p = key::of(BOOKS);
    all(view, &p, |k, _| {
        let at = &mut p.len();
        get_bytes(k, at).is_some() && get_u64(k, at) == Some(e)
    })
}

/// The `LINKED` entries of `e`, without its numbers in their orders.
pub fn linked_entries(view: &View, e: u64) -> Result<Entries, StoreError> {
    let p = key::of(LINKED);
    all(view, &p, |k, _| {
        let at = &mut p.len();
        get_u64(k, at).is_some() && get_u64(k, at) == Some(e)
    })?
    .into_iter()
    .map(|(k, v)| Ok((k, books::linked_bytes(books::parse_linked(&v)?.0, None))))
    .collect()
}

fn linked_scopes(view: &View, e: u64) -> Result<Vec<Vec<u8>>, StoreError> {
    linked_entries(view, e)?
        .iter()
        .map(|(k, _)| get_u64(k, &mut key::of(LINKED).len()).map(library::uvarint).ok_or_else(|| bad("link")))
        .collect()
}

fn listed_state(view: &View, e: u64) -> Result<Option<State>, StoreError> {
    let at = |listed: Listed, fav: bool, sort: u64| {
        let p = library::order_prefix(&Scope::All, sort, listed, fav);
        search(view, &p, |k, _| {
            library::split_order_key(&k[p.len()..], sort).filter(|(_, x)| *x == e).map(|(sk, _)| sk)
        })
    };
    for listed in Listed::ALL {
        for fav in [false, true] {
            if at(listed, fav, library::ADDED)?.is_none() {
                continue;
            }
            let mut st = State::empty(listed, fav);
            for sort in 0..library::SORTS {
                let sk = at(listed, fav, sort)?.ok_or_else(|| bad("order"))?;
                st.set_sort_key(sort, &sk).ok_or_else(|| bad("order key"))?;
            }
            st.tags = library::tags_of(view, e)?;
            st.worlds = linked_scopes(view, e)?;
            return Ok(Some(st));
        }
    }
    Ok(None)
}

/// `library::state` of an entity that is about to be hidden, and whether it had to be searched for.
pub fn state(view: &View, e: u64) -> Result<(Option<State>, bool), StoreError> {
    match readable(view.log, || library::state(view, e))? {
        Some(st) => Ok((st, false)),
        None => Ok((listed_state(view, e)?, true)),
    }
}

/// `library::state` of an entity that comes back, its tags and links in `view`.
pub fn state_again(view: &View, e: u64, left: Option<State>) -> Result<Option<State>, StoreError> {
    if let Some(st) = readable(view.log, || library::state(view, e))? {
        return Ok(st);
    }
    let Some(mut st) = left else {
        return Err(StoreError::Rejected(format!("entity {e} can't come back: it was damaged while it was in the bin")));
    };
    for sort in [LAST_CHAT, CHAT_SIZE] {
        st.nums[(sort - 1) as usize] = library::sort_num(view, e, st.listed.kind(), Some(0.0), sort)?;
    }
    st.tags = library::tags_of(view, e)?;
    st.worlds = linked_scopes(view, e)?;
    Ok(Some(st))
}

/// The `entityUpdate` that stores the type and key of `e` again, if the record that has them can't be read. Without
/// them nothing can be done with `e`.
pub fn told_again(view: &View, e: u64) -> Result<Option<Record>, StoreError> {
    if readable(view.log, || library::entity_info(view, e))?.is_some() {
        return Ok(None);
    }
    let found = if bin::is_hidden(view, e)? {
        // The change that hid it has them, the last if it was hidden before.
        let p = key::of(key::ENTITY_CHANGE);
        let hidden = all(view, &p, |k, v| {
            let at = &mut p.len();
            get_u64(k, at).is_some() && get_u64(k, at) == Some(e) && !v.is_empty()
        })?;
        hidden.last().map(|(_, v)| super::kinds::deleted_entity(v)).transpose()?
    } else {
        let p = key::of(key::ENTITY_KEY);
        let own = library::uvarint(e);
        search(view, &p, |k, v| {
            let at = &mut p.len();
            (v == own).then(|| Some((get_u64(k, at)?, get_bytes(k, at)?)))?
        })?
    };
    let Some((kind, k)) = found else {
        return Ok(None);
    };
    let place = match Left::of(view, e)?.place {
        Some(st) => Some(st),
        None => listed_state(view, e)?,
    };
    let added = place.and_then(|st| st.nums[(library::ADDED - 1) as usize]).unwrap_or(0.0);
    let values = vec![Value::Id(e), Value::UInt(kind), Value::Text(k), Value::F64(added)];
    Record::new(kind_by_name("entityUpdate").expect("a kind"), values)
        .map(Some)
        .map_err(|why| StoreError::Rejected(why.to_string()))
}
