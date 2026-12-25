//! What a bulk load keeps of its records where it lays them out: whose indexes they are in, which changes there are, and
//! the values that edits change.
use std::collections::{HashMap, HashSet};

use super::books::{BOOK, ENTRY, PLACE, parse_entry_key};
use super::derive::{View, deriver};
use super::history::{self, Written};
use super::kinds::{bytes, field, id};
use super::library::{entity_info, item_field};
use super::places;
use super::{StoreError, StoreResult};
use crate::log::format::{FieldRef, Record, Space, Ty, Value};

fn rejected(why: String) -> StoreError {
    StoreError::Rejected(why)
}

/// Whether a load can't take `rec`: what is logged for it depends on the store. Changes of values are different, as
/// `Values` knows what they change and `Deriver::prepare` can check them before they are derived.
pub fn is_refused(rec: &Record) -> bool {
    let checked = matches!(rec.kind.name, "histSet" | "histEdit" | "histDelete" | "histPlace");
    rec.kind.internal || (deriver(rec.kind).prepares() && !checked)
}

fn entity_of(rec: &Record) -> Option<u64> {
    match (rec.kind.slots.first()?.ty, rec.values.first()?) {
        (Ty::Id(Space::Entity), Value::Id(e)) => Some(*e),
        (Ty::Sel(spaces), Value::Sel(i, e)) if spaces.get(usize::from(*i))?.0 == Space::Entity => Some(*e),
        _ => None,
    }
}

fn place_shown(rec: &Record) -> Option<(u64, u64)> {
    let whole = match rec.kind.name {
        "histSet" => rec.values[3] == Value::Bit(true),
        "jsonValue" => true,
        _ => false,
    };
    let json = (whole && places::is_place_field(field(rec, 1))).then(|| bytes(rec, 2))?;
    Some((entity_of(rec)?, places::shown_entry(json)?))
}

/// The lorebook in whose indexes each lorebook, entry and place of a load is. The records of all of them are derived
/// one after another, as those of one partition.
#[derive(Default)]
pub struct Lorebooks {
    of: HashMap<u64, u64>,
    /// Entities with records in the load that are something else, as far as is known.
    others: HashSet<u64>,
}

impl Lorebooks {
    pub fn is_empty(&self) -> bool {
        self.of.is_empty()
    }

    /// To be called with all `records` of an `add` before `of` is with any.
    pub fn made(&mut self, records: &[Record]) -> StoreResult<()> {
        let (mut entries, mut places) = (HashSet::new(), Vec::new());
        for rec in records.iter().filter(|r| r.kind.name == "entityCreate") {
            let e = id(rec, 0);
            match id(rec, 1) {
                BOOK => self.put(e, e)?,
                ENTRY => {
                    entries.insert(e);
                }
                PLACE => places.push((e, parse_entry_key(bytes(rec, 2))?.0)),
                _ => {}
            }
        }
        if entries.is_empty() && places.is_empty() {
            return Ok(());
        }
        let shown: HashMap<u64, u64> = records.iter().filter_map(place_shown).collect();
        for (place, book) in places {
            let entry = *shown
                .get(&place)
                .ok_or_else(|| rejected(format!("place {place} is bulk loaded without its value in the same `add`")))?;
            if !entries.remove(&entry) {
                return Err(rejected(format!(
                    "place {place}: a bulk load takes entry {entry} only with one place, both made in the same `add`; \
                     commit further ones after it"
                )));
            }
            self.put(place, book)?;
            self.put(entry, book)?;
        }
        match entries.iter().min() {
            Some(e) => Err(rejected(format!("entry {e} is bulk loaded without a place in the same `add`"))),
            None => Ok(()),
        }
    }

    fn put(&mut self, e: u64, book: u64) -> StoreResult<()> {
        if self.others.contains(&e) {
            return Err(rejected(format!("a bulk load has records of entity {e} before the `add` that makes it")));
        }
        if self.of.insert(e, book).is_some() {
            return Err(rejected(format!("entity {e} exists")));
        }
        Ok(())
    }

    /// The lorebook whose partition `rec` is in, if any.
    pub fn of(&mut self, rec: &Record, store: &View) -> StoreResult<Option<u64>> {
        let Some(e) = entity_of(rec) else {
            return Ok(None);
        };
        if let Some(book) = self.of.get(&e) {
            return Ok(Some(*book));
        }
        if !self.others.insert(e) {
            return Ok(None);
        }
        match entity_info(store, e)?.map(|(kind, _, _)| kind) {
            Some(BOOK) => {
                self.others.remove(&e);
                self.of.insert(e, e);
                Ok(Some(e))
            }
            Some(ENTRY | PLACE) => Err(rejected(format!(
                "entity {e} is an entry or its place in the store already, which a bulk load can't change"
            ))),
            _ => Ok(None),
        }
    }
}

const CHANGE_BITS: u32 = 12;

/// Ids of the changes of a load. Those of different entities are derived apart, where a second one with the same id
/// wouldn't be noticed.
#[derive(Default)]
pub struct Changes(HashMap<u64, Box<[u64; 1 << (CHANGE_BITS - 6)]>>);

impl Changes {
    pub fn add(&mut self, rec: &Record) -> StoreResult<()> {
        let Some(c) = history::change_made(rec) else {
            return Ok(());
        };
        let block = self.0.entry(c >> CHANGE_BITS).or_insert_with(|| Box::new([0; 1 << (CHANGE_BITS - 6)]));
        let (word, bit) = ((c >> 6) as usize % block.len(), 1 << (c % 64));
        if block[word] & bit != 0 {
            return Err(rejected(format!("change {c} exists")));
        }
        block[word] |= bit;
        Ok(())
    }
}

const KEPT_BYTES: usize = 64 << 20;

/// Values of the partition the load is at. An edit of one that isn't kept is logged as it is given, where a commit may
/// log the whole value.
#[derive(Default)]
pub struct Values {
    partition: Option<u64>,
    bytes: usize,
    of: HashMap<(u64, FieldRef), Written>,
}

impl Values {
    fn forget(&mut self) {
        self.of.clear();
        self.bytes = 0;
    }

    /// `rec` as a commit would log it.
    pub fn logged(&mut self, rec: Record, partition: u64) -> Record {
        if self.partition != Some(partition) {
            self.partition = Some(partition);
            self.forget();
        }
        if rec.kind.name != "histEdit" {
            return rec;
        }
        let written = self.of.get(&(id(&rec, 0), field(&rec, 1).clone()));
        written.and_then(|w| w.logged(&rec)).unwrap_or(rec)
    }

    pub fn wrote(&mut self, rec: &Record, len: u64) {
        let Some(e) = entity_of(rec) else { return };
        let at = |f: &FieldRef| (e, f.clone());
        match rec.kind.name {
            "textValue" | "jsonValue" | "histSet" => self.keep(at(field(rec, 1)), Written::whole(rec)),
            "histEdit" => {
                let at = at(field(rec, 1));
                if self.of.get_mut(&at).is_some_and(|w| !w.edited(rec, len)) {
                    self.of.remove(&at);
                }
            }
            "valueDelete" | "histDelete" => {
                self.of.remove(&at(field(rec, 1)));
            }
            "itemDelete" => {
                self.of.remove(&at(&item_field(id(rec, 1), id(rec, 2))));
            }
            _ => {}
        }
    }

    fn keep(&mut self, at: (u64, FieldRef), value: Written) {
        self.bytes += value.len();
        if self.bytes > KEPT_BYTES {
            self.forget();
        }
        self.of.insert(at, value);
    }
}
