use super::StoreError;
use super::books::ENTRY;
use super::damage::readable;
use super::derive::{Out, View};
use super::kinds::{bytes, key, parse_loc, text_value};
use super::library::{self, CHARACTER, HISTORY, ITEM_BASE, LISTS, TAG, entity_info};
use super::places::{self, Place};
use super::unreadable::Left;
use crate::log::format::FieldRef;
use crate::search::{self, Scope};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Text(u64),
    List(u64),
    Key,
    Uid,
}

#[derive(Debug, Clone, Copy)]
pub struct Def {
    pub field: u32,
    pub source: Source,
}

const fn def(field: u32, source: Source) -> Def {
    Def { field, source }
}

const NAME: u64 = 1;
const CREATOR: u64 = 2;
const DESCRIPTION: u64 = 10;
const PERSONALITY: u64 = 11;
const SCENARIO: u64 = 12;
const FIRST_MES: u64 = 13;
const MES_EXAMPLE: u64 = 14;
const CREATOR_NOTES: u64 = 15;
const ALTERNATE_GREETINGS: u64 = 0;
const CARD_TAGS: u64 = 2;
const ENTRY_COMMENT: u64 = 103;
const ENTRY_CONTENT: u64 = 104;
const ENTRY_GROUP: u64 = 127;
const ENTRY_AUTOMATION_ID: u64 = 134;
const ENTRY_KEY: u64 = 0;
const ENTRY_KEYSECONDARY: u64 = 1;

static CHARACTER_DEFS: &[Def] = &[
    def(0, Source::Text(NAME)),
    def(1, Source::Text(DESCRIPTION)),
    def(2, Source::Text(MES_EXAMPLE)),
    def(3, Source::Text(SCENARIO)),
    def(4, Source::Text(PERSONALITY)),
    def(5, Source::Text(FIRST_MES)),
    def(6, Source::Text(CREATOR_NOTES)),
    def(7, Source::Text(CREATOR)),
    def(8, Source::List(CARD_TAGS)),
    def(9, Source::List(ALTERNATE_GREETINGS)),
];

static HISTORY_DEFS: &[Def] = &[
    def(0, Source::Text(NAME)),
    def(10, Source::Key),
];

static TAG_DEFS: &[Def] = &[def(0, Source::Text(NAME))];

static ENTRY_DEFS: &[Def] = &[
    def(0, Source::List(ENTRY_KEY)),
    def(1, Source::Text(ENTRY_GROUP)),
    def(2, Source::Text(ENTRY_COMMENT)),
    def(3, Source::List(ENTRY_KEYSECONDARY)),
    def(4, Source::Text(ENTRY_CONTENT)),
    def(5, Source::Uid),
    def(6, Source::Text(ENTRY_AUTOMATION_ID)),
];

fn defs_of(kind: u64, marked: bool) -> Option<&'static [Def]> {
    match kind {
        CHARACTER => Some(CHARACTER_DEFS),
        HISTORY => Some(HISTORY_DEFS),
        TAG if marked => Some(TAG_DEFS),
        ENTRY => Some(ENTRY_DEFS),
        _ => None,
    }
}

fn library_scope(kind: u64) -> Scope {
    if kind == TAG { Scope::TAGS } else { Scope::LIBRARY }
}

struct Searched {
    kind: u64,
    key: Vec<u8>,
    defs: &'static [Def],
}

fn of(view: &View, e: u64) -> Result<Option<Searched>, StoreError> {
    if super::bin::is_hidden(view, e)? {
        return Ok(None);
    }
    let Some((kind, key, _)) = entity_info(view, e)? else {
        return Ok(None);
    };
    let marked = marked(view, kind, e)?;
    Ok(defs_of(kind, marked).map(|defs| Searched { kind, key, defs }))
}

/// What `e`'s texts are found as: an entry as each of its places, anything else as itself.
fn docs(view: &View, e: u64, kind: u64) -> Result<Vec<(Scope, u64)>, StoreError> {
    if kind != ENTRY {
        return Ok(vec![(library_scope(kind), e)]);
    }
    let places = places::places_of(view, e)?;
    Ok(places.iter().map(|p| (Scope::book(p.book), p.id)).collect())
}

pub fn marked(view: &View, kind: u64, e: u64) -> Result<bool, StoreError> {
    Ok(kind == TAG
        && super::tags::has_marker(view, e)?
        && view.get(&key::id(key::MERGE, e))?.is_none())
}

fn item_of(f: &FieldRef) -> Option<(u64, u64)> {
    match f {
        FieldRef::Code(c) if *c >= ITEM_BASE => {
            Some(((c - ITEM_BASE) % LISTS, (c - ITEM_BASE) / LISTS))
        }
        _ => None,
    }
}

fn list_items(
    view: &View,
    e: u64,
    list: u64,
    but: Option<u64>,
) -> Result<Vec<Vec<u8>>, StoreError> {
    let start = key::field(key::HEAD, e, &FieldRef::Code(ITEM_BASE));
    let end = key::prefix_end(&key::id(key::HEAD, e));
    let mut out = Vec::new();
    for (k, _) in view.scan(&start, &end, usize::MAX)? {
        let f = library::field_after(&k, key::HEAD)?;
        if let Some((l, item)) = item_of(&f)
            && l == list
            && Some(item) != but
            && let Some(t) = text_value(view, e, &f)?
        {
            out.push(t);
        }
    }
    Ok(out)
}

/// `own_key`: the entity's key, or for an entry the uid of the place it is found as.
fn current(view: &View, e: u64, own_key: &[u8], d: &Def) -> Result<Vec<Vec<u8>>, StoreError> {
    Ok(match d.source {
        Source::Text(c) => text_value(view, e, &FieldRef::Code(c))?
            .into_iter()
            .collect(),
        Source::List(l) => list_items(view, e, l, None)?,
        Source::Key | Source::Uid => vec![own_key.to_vec()],
    })
}

type FieldTexts = Vec<(u32, Vec<Vec<u8>>)>;

fn all_current(view: &View, e: u64, own_key: &[u8], defs: &[Def]) -> Result<FieldTexts, StoreError> {
    defs.iter().map(|d| Ok((d.field, current(view, e, own_key, d)?))).collect()
}

/// The place's entry goes into the index, or out of it. All of it must be readable.
pub fn place_indexed(view: &View, out: &mut Out, p: &Place, on: bool) -> Result<(), StoreError> {
    let texts = all_current(view, p.entry, &p.key.text(), ENTRY_DEFS)?;
    whole(view, out, Scope::book(p.book), p.id, &texts, on)
}

/// Puts what can be read of the place's entry into the index. What `place_left` left is in it already.
pub fn place_came(view: &View, out: &mut Out, p: &Place) -> Result<(), StoreError> {
    let left = Left::of(view, p.id)?;
    changed_if_readable(view, out, &Doc::of_place(p), left.words, true)?;
    if left.words {
        left.over(out, p.id);
    }
    Ok(())
}

/// Takes what can be read of the place's entry out of the index, and notes whether words stay in it.
pub fn place_left(view: &View, out: &mut Out, p: &Place) -> Result<(), StoreError> {
    let words = changed_if_readable(view, out, &Doc::of_place(p), false, false)?;
    Left { words, ..Left::default() }.save(out, p.id);
    Ok(())
}

fn refs(v: &[Vec<u8>]) -> Vec<&[u8]> {
    v.iter().map(Vec::as_slice).collect()
}

fn update(
    view: &View,
    out: &mut Out,
    scope: Scope,
    doc: u64,
    field: u32,
    old: &[Vec<u8>],
    new: &[Vec<u8>],
) -> Result<(), StoreError> {
    search::index::update(view, out, scope, doc, field, &refs(old), &refs(new))
}

fn whole(
    view: &View,
    out: &mut Out,
    scope: Scope,
    doc: u64,
    fields: &[(u32, Vec<Vec<u8>>)],
    on: bool,
) -> Result<(), StoreError> {
    let values: Vec<(u32, Vec<&[u8]>)> = fields
        .iter()
        .filter(|(_, v)| !v.is_empty())
        .map(|(f, v)| (*f, refs(v)))
        .collect();
    let fields: Vec<search::index::FieldValues> =
        values.iter().map(|(f, v)| (*f, v.as_slice())).collect();
    search::index::whole(view, out, scope, doc, &fields, on)
}

pub fn text_written(
    view: &View,
    out: &mut Out,
    e: u64,
    f: &FieldRef,
    old: Option<&[u8]>,
    new: Option<&[u8]>,
) -> Result<(), StoreError> {
    let Some(s) = of(view, e)? else {
        #[cfg(any(test, feature = "measure"))]
        if let Some(sf) = super::kinds::test_codes::field(f) {
            return super::kinds::index_test_text(
                view,
                out,
                sf,
                e,
                old.unwrap_or_default(),
                new.unwrap_or_default(),
            );
        }
        return Ok(());
    };
    let one = |t: Option<&[u8]>| t.map(<[u8]>::to_vec).into_iter().collect::<Vec<_>>();
    for d in s.defs {
        let others = match d.source {
            Source::Text(c) if *f == FieldRef::Code(c) => Vec::new(),
            Source::List(l) => match item_of(f) {
                Some((list, item)) if list == l => list_items(view, e, l, Some(item))?,
                _ => continue,
            },
            _ => continue,
        };
        let with = |t: Option<&[u8]>| {
            let mut v = others.clone();
            v.extend(one(t));
            v
        };
        let (old, new) = (with(old), with(new));
        for (scope, doc) in docs(view, e, s.kind)? {
            update(view, out, scope, doc, d.field, &old, &new)?;
        }
        return Ok(());
    }
    Ok(())
}

pub fn wants(view: &View, e: u64, f: &FieldRef) -> Result<bool, StoreError> {
    let Some(s) = of(view, e)? else {
        #[cfg(any(test, feature = "measure"))]
        return Ok(super::kinds::test_codes::field(f).is_some());
        #[cfg(not(any(test, feature = "measure")))]
        return Ok(false);
    };
    Ok(s.defs.iter().any(|d| match d.source {
        Source::Text(c) => *f == FieldRef::Code(c),
        Source::List(l) => item_of(f).is_some_and(|(list, _)| list == l),
        _ => false,
    }))
}

/// An entry isn't found as itself but as its places, which `place_came` and `place_left` index.
fn indexed_as_itself(
    view: &View,
    out: &mut Out,
    e: u64,
    kind: u64,
    k: &[u8],
    marked: bool,
    on: bool,
) -> Result<(), StoreError> {
    match defs_of(kind, marked) {
        Some(defs) if kind != ENTRY => {
            whole(view, out, library_scope(kind), e, &all_current(view, e, k, defs)?, on)
        }
        _ => Ok(()),
    }
}

pub fn created(
    view: &View,
    out: &mut Out,
    e: u64,
    kind: u64,
    k: &[u8],
    marked: bool,
) -> Result<(), StoreError> {
    indexed_as_itself(view, out, e, kind, k, marked, true)
}

pub fn entity_deleted(view: &View, out: &mut Out, e: u64, kind: u64, k: &[u8]) -> Result<(), StoreError> {
    indexed_as_itself(view, out, e, kind, k, marked(view, kind, e)?, false)
}

/// Takes what can be read of `e` out of the index, as it goes to the bin. Returns whether words stay in it.
pub fn hidden(view: &View, out: &mut Out, e: u64, kind: u64, k: &[u8]) -> Result<bool, StoreError> {
    match Doc::of_itself(view, e, kind, k)? {
        Some(doc) => changed_if_readable(view, out, &doc, false, false),
        None => Ok(false),
    }
}

/// Puts what can be read of `e` into the index, as it comes back. What `hidden` left is in it already.
pub fn shown(view: &View, out: &mut Out, e: u64, kind: u64, k: &[u8]) -> Result<(), StoreError> {
    if let Some(doc) = Doc::of_itself(view, e, kind, k)? {
        changed_if_readable(view, out, &doc, Left::of(view, e)?.words, true)?;
    }
    Ok(())
}

/// What the index holds as one document: the texts that `defs` finds of `entity`.
struct Doc {
    scope: Scope,
    id: u64,
    entity: u64,
    own_key: Vec<u8>,
    defs: &'static [Def],
}

impl Doc {
    fn of_place(p: &Place) -> Doc {
        Doc { scope: Scope::book(p.book), id: p.id, entity: p.entry, own_key: p.key.text(), defs: ENTRY_DEFS }
    }

    /// None for what isn't found as itself.
    fn of_itself(view: &View, e: u64, kind: u64, k: &[u8]) -> Result<Option<Doc>, StoreError> {
        let defs = defs_of(kind, marked(view, kind, e)?).filter(|_| kind != ENTRY);
        Ok(defs.map(|defs| Doc { scope: library_scope(kind), id: e, entity: e, own_key: k.to_vec(), defs }))
    }
}

/// `has_words`: the index already has some of the document. Returns whether something couldn't be read.
fn changed_if_readable(view: &View, out: &mut Out, doc: &Doc, has_words: bool, on: bool) -> Result<bool, StoreError> {
    let Doc { scope, id, entity, own_key, defs } = doc;
    if !(on && has_words)
        && let Some(texts) = readable(view.log, || all_current(view, *entity, own_key, defs))?
    {
        whole(view, out, *scope, *id, &texts, on)?;
        return Ok(false);
    }
    let mut texts = Vec::new();
    for d in *defs {
        if let Some(t) = readable(view.log, || current(view, *entity, own_key, d))? {
            texts.push((d.field, t));
        }
    }
    let values: Vec<(u32, Vec<&[u8]>)> = texts.iter().map(|(f, v)| (*f, refs(v))).collect();
    let changes: Vec<search::index::FieldChange> =
        values.iter().map(|(f, v)| if on { (*f, &[][..], &v[..]) } else { (*f, &v[..], &[][..]) }).collect();
    search::index::update_fields(view, out, *scope, *id, &changes)?;
    Ok(texts.len() < defs.len())
}

pub fn rekeyed(
    view: &View,
    out: &mut Out,
    e: u64,
    kind: u64,
    old: &[u8],
    new: &[u8],
) -> Result<(), StoreError> {
    let Some(defs) = defs_of(kind, marked(view, kind, e)?) else {
        return Ok(());
    };
    for d in defs.iter().filter(|d| d.source == Source::Key) {
        update(
            view,
            out,
            library_scope(kind),
            e,
            d.field,
            &[old.to_vec()],
            &[new.to_vec()],
        )?;
    }
    Ok(())
}

pub fn session_named(
    view: &View,
    out: &mut Out,
    session: u64,
    old: Option<&[u8]>,
    new: Option<&[u8]>,
) -> Result<(), StoreError> {
    let one = |t: Option<&[u8]>| t.map(<[u8]>::to_vec).into_iter().collect::<Vec<_>>();
    update(view, out, Scope::SESSIONS, session, 0, &one(old), &one(new))
}

pub fn position_name(view: &View, p: u64) -> Result<Option<Vec<u8>>, StoreError> {
    let Some(b) = view.get(&key::id(key::POSITION_NAME, p))? else {
        return Ok(None);
    };
    let (rec, _) = view.record(parse_loc(&b)?.pos)?;
    Ok(Some(bytes(&rec, 1).to_vec()))
}

pub fn texts(view: &View, scope: Scope, doc: u64, field: u32) -> Result<Vec<Vec<u8>>, StoreError> {
    if scope.kind == search::SESSIONS {
        return Ok(position_name(view, doc)?.into_iter().collect());
    }
    let one_of = |defs: &'static [Def]| defs.iter().find(|d| d.field == field);
    if let Some(p) = places::place(view, doc)? {
        return match one_of(ENTRY_DEFS) {
            Some(d) if Scope::book(p.book) == scope => current(view, p.entry, &p.key.text(), d),
            _ => Ok(Vec::new()),
        };
    }
    let Some(s) = of(view, doc)? else {
        #[cfg(any(test, feature = "measure"))]
        return super::kinds::test_texts(view, scope, doc, field);
        #[cfg(not(any(test, feature = "measure")))]
        return Ok(Vec::new());
    };
    match one_of(s.defs) {
        Some(d) if s.kind != ENTRY && library_scope(s.kind) == scope => current(view, doc, &s.key, d),
        _ => Ok(Vec::new()),
    }
}
