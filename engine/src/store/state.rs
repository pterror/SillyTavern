use super::StoreError;
use super::chat::{opt_id, require_message};
use super::derive::{Deriver, Loc, Out, View};
use super::kinds::{bytes, dead, field, id, key, loc_bytes, parse_loc, parse_varints, varints};
use super::sessions;
use crate::keyspace::val::{get_u64, max_value, put_u64};
use crate::log::format::{FieldRef, Record, Value};

pub const AUTHOR_USER: u64 = 0;
pub const AUTHOR_SCRIPT: u64 = 1;
pub const AUTHOR_MODEL: u64 = 2;
pub const AUTHOR_RULE: u64 = 3;
pub const AUTHOR_MIGRATION: u64 = 4;
/// Author bit of the retired chat variables. Stored changes with it still derive as before, but no read returns
/// them.
pub const VARIABLE: u64 = 8;
pub const PRODUCED: u64 = 16;

pub const CHANGE: u64 = 150;
pub const STATE_AT: u64 = 151;
pub const REVERTED_BY: u64 = 152;
pub const NEXT_CHANGE: u64 = 153;
pub const ROOT_CLEAR: u64 = 155;
pub const CHAT_BOOK: u64 = 193;

pub const CLEAR_SLICE: usize = 256;

pub const WORLD_INFO: &[u8] = b"world_info";
pub const LINK_MARK: u8 = 0x01;

pub fn is_variable(rec: &Record) -> bool {
    id(rec, 3) & VARIABLE != 0
}

pub fn linked_book(rec: &Record) -> Result<Option<u64>, StoreError> {
    if is_variable(rec) || *field(rec, 6) != FieldRef::Key(WORLD_INFO.to_vec()) {
        return Ok(None);
    }
    let Value::Text(t) = &rec.values[7] else {
        return Ok(None);
    };
    if !t.starts_with(&[LINK_MARK]) {
        return Ok(None);
    }
    link_target(t).map(Some).ok_or_else(|| {
        StoreError::Rejected(
            "bad world_info lorebook link: expected 0x01, decimal book id, optional space and name"
                .into(),
        )
    })
}

/// Book id of a well-formed world_info link.
pub fn link_target(value: &[u8]) -> Option<u64> {
    let rest = value.strip_prefix(&[LINK_MARK])?;
    let digits = rest.split(|c| *c == b' ').next().unwrap_or_default();
    let canonical = !digits.is_empty()
        && digits.iter().all(u8::is_ascii_digit)
        && (digits.len() == 1 || digits[0] != b'0');
    canonical
        .then(|| std::str::from_utf8(digits).ok()?.parse::<u64>().ok())
        .flatten()
}

fn chat_book_key(book: u64, c: u64) -> Vec<u8> {
    key::ids(CHAT_BOOK, book, c)
}

fn unlink(out: &mut Out, hang_value: &[u8], c: u64) -> Result<(), StoreError> {
    if !hang_value.is_empty() {
        out.del(chat_book_key(super::library::parse_uvarint(hang_value)?, c));
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hang {
    Tree(u64),
    Message(u64),
}

impl Hang {
    fn of(rec: &Record) -> Hang {
        match rec.values[1] {
            Value::Sel(1, m) => Hang::Message(m),
            Value::Sel(_, t) => Hang::Tree(t),
            _ => unreachable!("checked by Record::new"),
        }
    }

    fn which(self) -> u64 {
        match self {
            Hang::Tree(_) => 0,
            Hang::Message(_) => 1,
        }
    }

    fn id(self) -> u64 {
        match self {
            Hang::Tree(t) | Hang::Message(t) => t,
        }
    }

    fn prefix(self) -> Vec<u8> {
        let mut k = key::of(STATE_AT);
        match self {
            Hang::Tree(t) => {
                put_u64(&mut k, 0);
                put_u64(&mut k, t);
            }
            Hang::Message(m) => {
                put_u64(&mut k, 1);
                put_u64(&mut k, m);
            }
        }
        k
    }

    fn key(self, c: u64) -> Vec<u8> {
        let mut k = self.prefix();
        put_u64(&mut k, c);
        k
    }
}

pub fn change_loc(view: &View, c: u64) -> Result<Option<Loc>, StoreError> {
    view.get(&key::id(CHANGE, c))?
        .map(|b| parse_loc(&b))
        .transpose()
}

fn live_change(view: &View, c: u64, pos: u64) -> Result<bool, StoreError> {
    Ok(change_loc(view, c)?.is_some_and(|l| l.pos == pos))
}

fn repoint_change(
    view: &View,
    out: &mut Out,
    c: u64,
    from: u64,
    to: Loc,
) -> Result<(), StoreError> {
    if live_change(view, c, from)? {
        out.put(key::id(CHANGE, c), loc_bytes(to));
    }
    Ok(())
}

fn check_author(author: u64, bits: u64) -> Result<(), StoreError> {
    if author & !bits > AUTHOR_MIGRATION {
        return Err(StoreError::Rejected(format!("no author kind {author}")));
    }
    Ok(())
}

fn new_id(view: &View, c: u64) -> Result<(), StoreError> {
    if change_loc(view, c)?.is_some() {
        return Err(StoreError::Rejected(format!("change {c} exists")));
    }
    Ok(())
}

pub struct StateChange;

impl Deriver for StateChange {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let c = id(rec, 0);
        new_id(view, c)?;
        let author = id(rec, 3);
        check_author(author, VARIABLE | PRODUCED)?;
        let hang = Hang::of(rec);
        if author & PRODUCED != 0 && matches!(hang, Hang::Tree(_)) {
            return Err(StoreError::Rejected(
                "produced change can't hang on a tree root".into(),
            ));
        }
        let tree = match hang {
            Hang::Message(m) => {
                let (_, r) = require_message(view, m)?;
                let owner = super::kinds::id(&r, super::chat::APPEND_OWNER);
                super::prune::reject_doomed(view, owner, m)?;
                super::chat::shape_add(out, m, super::chat::SHAPE_EXTRA);
                owner
            }
            Hang::Tree(t) => t,
        };
        sessions::check_actor(view, opt_id(rec, 8), opt_id(rec, 9))?;
        out.put(key::id(CHANGE, c), loc_bytes(at));
        match linked_book(rec)? {
            Some(b) => {
                if !view.is_bulk() && !super::books::is_linkable(view, b)? {
                    return Err(StoreError::Rejected(format!("no book {b}")));
                }
                out.put(hang.key(c), super::library::uvarint(b));
                out.put(chat_book_key(b, c), varints(&[tree, hang.which(), hang.id()]));
            }
            None => out.put(hang.key(c), Vec::new()),
        }
        out.max(key::of(NEXT_CHANGE), c + 1);
        Ok(())
    }

    fn partition(&self, rec: &Record) -> u64 {
        id(rec, 0)
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        live_change(view, id(rec, 0), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        repoint_change(view, out, id(rec, 0), from, to)
    }
}

pub struct StateRevert;

impl Deriver for StateRevert {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let (c, target) = (id(rec, 0), id(rec, 1));
        new_id(view, c)?;
        check_author(id(rec, 3), VARIABLE)?;
        let is_state = match change_loc(view, target)? {
            Some(l) => matches!(
                view.record(l.pos)?.0.kind.name,
                "stateChange" | "stateCleared" | "stateRevert"
            ),
            None => false,
        };
        if !is_state || clearing(view, target)? {
            return Err(StoreError::Rejected(format!("no change {target}")));
        }
        sessions::check_actor(view, opt_id(rec, 5), opt_id(rec, 6))?;
        out.put(key::id(CHANGE, c), loc_bytes(at));
        out.put(key::ids(REVERTED_BY, target, c), Vec::new());
        out.max(key::of(NEXT_CHANGE), c + 1);
        Ok(())
    }

    fn partition(&self, rec: &Record) -> u64 {
        id(rec, 0)
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        live_change(view, id(rec, 0), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        repoint_change(view, out, id(rec, 0), from, to)
    }
}

const COPIED: [usize; 8] = [1, 2, 3, 4, 5, 6, 8, 9];
const VALUE: usize = 7;

fn changed_record(view: &View, c: u64) -> Result<(Loc, Record), StoreError> {
    let no_value = || StoreError::Rejected(format!("change {c} holds no value to unset"));
    let l = change_loc(view, c)?.ok_or_else(no_value)?;
    let (r, _) = view.record(l.pos)?;
    if r.kind.name != "stateChange" || !matches!(r.values[VALUE], Value::Text(_)) {
        return Err(no_value());
    }
    Ok((l, r))
}

pub struct StateUnset;

impl Deriver for StateUnset {
    fn prepares(&self) -> bool {
        true
    }

    fn prepare(&self, rec: Record, view: &View) -> Result<Record, StoreError> {
        let c = id(&rec, 0);
        let (_, was) = changed_record(view, c)?;
        let mut values = was.values.clone();
        values[VALUE] = Value::Absent;
        if !matches!(rec.values[1], Value::Absent) && rec.values[1] != was.values[1] {
            return Err(StoreError::Rejected(format!(
                "change {c} hangs elsewhere"
            )));
        }
        Record::new(
            crate::log::format::kind_by_name("stateCleared").expect("stateCleared kind"),
            values,
        )
        .map_err(|e| StoreError::Rejected(e.to_string()))
    }

    fn derive(&self, _: &Record, _: Loc, _: &View, _: &mut Out) -> Result<(), StoreError> {
        Err(StoreError::Rejected(
            "stateUnset is logged as stateCleared".into(),
        ))
    }

    fn is_live(&self, _: &Record, _: u64, _: &View) -> Result<bool, StoreError> {
        Ok(false)
    }

    fn repoint(&self, _: &Record, _: u64, _: Loc, _: &View, _: &mut Out) -> Result<(), StoreError> {
        Ok(())
    }
}

pub struct StateCleared;

impl Deriver for StateCleared {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let c = id(rec, 0);
        let (l, was) = changed_record(view, c)?;
        if COPIED.iter().any(|i| rec.values[*i] != was.values[*i])
            || !matches!(rec.values[VALUE], Value::Absent)
        {
            return Err(StoreError::Rejected(format!(
                "stateCleared must be change {c} unchanged except for its value"
            )));
        }
        dead(out, l);
        out.put(key::id(CHANGE, c), loc_bytes(at));
        if let Some(b) = linked_book(&was)? {
            out.put(Hang::of(rec).key(c), Vec::new());
            out.del(chat_book_key(b, c));
        }
        Ok(())
    }

    fn partition(&self, rec: &Record) -> u64 {
        id(rec, 0)
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        live_change(view, id(rec, 0), pos)
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        repoint_change(view, out, id(rec, 0), from, to)
    }
}

pub fn chat_links_page(
    view: &View,
    book: u64,
    after: Option<u64>,
    limit: usize,
) -> Result<super::chat_query::Js, StoreError> {
    use super::chat_query::Js;
    let prefix = key::id(CHAT_BOOK, book);
    let start = match after {
        Some(a) => chat_book_key(book, a + 1),
        None => prefix.clone(),
    };
    let found = view.scan(&start, &key::prefix_end(&prefix), limit + 1)?;
    let more = found.len() > limit;
    let mut changes = Vec::new();
    for (k, v) in found.into_iter().take(limit) {
        let mut at = prefix.len();
        let c = get_u64(&k, &mut at)
            .ok_or_else(|| StoreError::Entry("bad chat link key".into()))?;
        let [tree, which, hang] = parse_varints::<3>(&v)?;
        if super::bin::is_hidden(view, tree)? || (which == 1 && super::prune::doomed(view, tree, hang)?) {
            continue;
        }
        changes.push(Js::Obj(vec![
            ("id", Js::Big(c)),
            ("tree", Js::Big(tree)),
            ("message", if which == 1 { Js::Big(hang) } else { Js::Null }),
        ]));
    }
    Ok(Js::Obj(vec![
        ("changes", Js::Arr(changes)),
        ("more", Js::Bool(more)),
    ]))
}

/// Messages whose changes link `book` directly (not via a forwarded book).
pub fn linking_messages(view: &View, book: u64) -> Result<Vec<u64>, StoreError> {
    let prefix = key::id(CHAT_BOOK, book);
    let mut out = Vec::new();
    for (_, v) in view.scan(&prefix, &key::prefix_end(&prefix), usize::MAX)? {
        let [_, which, hang] = parse_varints::<3>(&v)?;
        if which == 1 && !out.contains(&hang) {
            out.push(hang);
        }
    }
    Ok(out)
}

/// Whether a stateChange (or the stateCleared it became) is produced by its message, i.e. part of the message.
pub fn is_produced(rec: &Record) -> bool {
    id(rec, 3) & PRODUCED != 0 && !is_variable(rec)
}

/// `(key, value)` of each change message `m` produces (`is_produced`), in order; value None once unset.
pub fn produced(view: &View, m: u64) -> Result<Vec<(FieldRef, Option<Vec<u8>>)>, StoreError> {
    let mut out = Vec::new();
    for (c, _) in changes_at(view, Hang::Message(m))? {
        let l = change_loc(view, c)?
            .ok_or_else(|| StoreError::Entry(format!("change {c} has no record")))?;
        let (r, _) = view.record(l.pos)?;
        if !is_produced(&r) {
            continue;
        }
        let value = match &r.values[VALUE] {
            Value::Text(t) => Some(t.clone()),
            _ => None,
        };
        out.push((field(&r, 6).clone(), value));
    }
    Ok(out)
}

pub fn message_deleted(view: &View, out: &mut Out, m: u64) -> Result<(), StoreError> {
    hang_deleted(view, out, Hang::Message(m))
}

pub fn start_deleted(view: &View, out: &mut Out, history: u64) -> Result<(), StoreError> {
    hang_deleted(view, out, Hang::Tree(history))
}

fn hang_deleted(view: &View, out: &mut Out, hang: Hang) -> Result<(), StoreError> {
    let p = hang.prefix();
    for (k, v) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let mut at = p.len();
        let c = get_u64(&k, &mut at)
            .ok_or_else(|| StoreError::Entry("bad state key".into()))?;
        unlink(out, &v, c)?;
        change_deleted(view, out, c)?;
        out.del(k);
    }
    Ok(())
}

fn change_deleted(view: &View, out: &mut Out, c: u64) -> Result<(), StoreError> {
    if let Some(l) = change_loc(view, c)? {
        dead(out, l);
    }
    out.del(key::id(CHANGE, c));
    let p = key::id(REVERTED_BY, c);
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let mut at = p.len();
        let r = get_u64(&k, &mut at)
            .ok_or_else(|| StoreError::Entry("bad revert key".into()))?;
        change_deleted(view, out, r)?;
        out.del(k);
    }
    Ok(())
}

fn root_clear(view: &View, tree: u64) -> Result<Option<[u64; 3]>, StoreError> {
    view.get(&key::id(ROOT_CLEAR, tree))?
        .map(|b| parse_varints::<3>(&b))
        .transpose()
}

fn clearing(view: &View, c: u64) -> Result<bool, StoreError> {
    let Some(l) = change_loc(view, c)? else {
        return Ok(false);
    };
    let (rec, _) = view.record(l.pos)?;
    if !matches!(rec.kind.name, "stateChange" | "stateCleared") {
        return Ok(false);
    }
    match Hang::of(&rec) {
        Hang::Tree(t) => Ok(root_clear(view, t)?.is_some_and(|[upto, _, _]| c < upto)),
        Hang::Message(_) => Ok(false),
    }
}

pub struct RootStateClear;

impl Deriver for RootStateClear {
    fn derive(&self, rec: &Record, at: Loc, view: &View, out: &mut Out) -> Result<(), StoreError> {
        let tree = id(rec, 0);
        let upto = view
            .get(&key::of(NEXT_CHANGE))?
            .and_then(|b| max_value(&b))
            .unwrap_or(0);
        if let Some([_, pos, len]) = root_clear(view, tree)? {
            dead(out, Loc { pos, len });
        }
        out.put(key::id(ROOT_CLEAR, tree), varints(&[upto, at.pos, at.len]));
        Ok(())
    }

    fn is_live(&self, rec: &Record, pos: u64, view: &View) -> Result<bool, StoreError> {
        Ok(root_clear(view, id(rec, 0))?.is_some_and(|[_, rp, _]| rp == pos))
    }

    fn repoint(
        &self,
        rec: &Record,
        from: u64,
        to: Loc,
        view: &View,
        out: &mut Out,
    ) -> Result<(), StoreError> {
        let tree = id(rec, 0);
        if let Some([upto, rp, _]) = root_clear(view, tree)?
            && rp == from
        {
            out.put(key::id(ROOT_CLEAR, tree), varints(&[upto, to.pos, to.len]));
        }
        Ok(())
    }
}

pub fn any_clear_pending(view: &View) -> Result<bool, StoreError> {
    let p = key::of(ROOT_CLEAR);
    Ok(!view.scan(&p, &key::prefix_end(&p), 1)?.is_empty())
}

pub fn clear_step(view: &View, out: &mut Out) -> Result<bool, StoreError> {
    let cp = key::of(ROOT_CLEAR);
    let Some((ck, v)) = view.scan(&cp, &key::prefix_end(&cp), 1)?.into_iter().next() else {
        return Ok(false);
    };
    let mut at = cp.len();
    let tree = get_u64(&ck, &mut at)
        .ok_or_else(|| StoreError::Entry("bad root clear key".into()))?;
    let [upto, rp, rl] = parse_varints::<3>(&v)?;
    let p = Hang::Tree(tree).prefix();
    let mut left = false;
    for (n, (k, v)) in view
        .scan(&p, &key::prefix_end(&p), CLEAR_SLICE + 1)?
        .into_iter()
        .enumerate()
    {
        let mut at = p.len();
        let c = get_u64(&k, &mut at)
            .ok_or_else(|| StoreError::Entry("bad state key".into()))?;
        if c >= upto {
            break;
        }
        if n == CLEAR_SLICE {
            left = true;
            break;
        }
        unlink(out, &v, c)?;
        change_deleted(view, out, c)?;
        out.del(k);
    }
    if !left {
        out.del(ck);
        dead(out, Loc { pos: rp, len: rl });
    }
    Ok(true)
}

pub fn active(view: &View, c: u64) -> Result<bool, StoreError> {
    let p = key::id(REVERTED_BY, c);
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let mut at = p.len();
        let r = get_u64(&k, &mut at)
            .ok_or_else(|| StoreError::Entry("bad revert key".into()))?;
        if active(view, r)? {
            return Ok(false);
        }
    }
    Ok(true)
}

#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub key: FieldRef,
    pub json: Vec<u8>,
}

pub fn state_at(view: &View, tree: u64, at: Option<u64>) -> Result<Vec<Entry>, StoreError> {
    let path = super::chat::path_to(view, at)?;
    let shapes = super::chat::shapes(view, &path)?;
    let mut out: Vec<Entry> = Vec::new();
    let with_extras = path
        .iter()
        .zip(shapes)
        .filter(|(_, s)| s.extras > 0)
        .map(|(m, _)| Hang::Message(*m));
    let hangs = std::iter::once(Hang::Tree(tree)).chain(with_extras);
    let cleared = root_clear(view, tree)?.map_or(0, |[upto, _, _]| upto);
    for hang in hangs {
        let p = hang.prefix();
        for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
            let mut at = p.len();
            let c = get_u64(&k, &mut at)
                .ok_or_else(|| StoreError::Entry("bad state key".into()))?;
            if matches!(hang, Hang::Tree(_)) && c < cleared {
                continue;
            }
            let Some(l) = change_loc(view, c)? else {
                continue;
            };
            if !active(view, c)? {
                continue;
            }
            let (rec, _) = view.record(l.pos)?;
            if is_variable(&rec) {
                continue;
            }
            let key = field(&rec, 6).clone();
            let found = out.iter().position(|e| e.key == key);
            match (&rec.values[7], found) {
                (Value::Text(_), Some(i)) => out[i].json = bytes(&rec, 7).to_vec(),
                (Value::Text(_), None) => out.push(Entry {
                    key,
                    json: bytes(&rec, 7).to_vec(),
                }),
                (_, Some(i)) => {
                    out.remove(i);
                }
                (_, None) => {}
            }
        }
    }
    Ok(out)
}

pub fn changes_at(view: &View, hang: Hang) -> Result<Vec<(u64, bool)>, StoreError> {
    let cleared = match hang {
        Hang::Tree(t) => root_clear(view, t)?.map_or(0, |[upto, _, _]| upto),
        Hang::Message(_) => 0,
    };
    let p = hang.prefix();
    let mut out = Vec::new();
    for (k, _) in view.scan(&p, &key::prefix_end(&p), usize::MAX)? {
        let mut at = p.len();
        let c = get_u64(&k, &mut at)
            .ok_or_else(|| StoreError::Entry("bad state key".into()))?;
        if c < cleared {
            continue;
        }
        out.push((c, active(view, c)?));
    }
    Ok(out)
}

static STATE_CHANGE: super::identity::Indexed = super::identity::Indexed(&StateChange);
static STATE_CLEARED: super::identity::Indexed = super::identity::Indexed(&StateCleared);

pub fn deriver(kind: &str) -> Option<&'static dyn Deriver> {
    Some(match kind {
        "stateChange" => &STATE_CHANGE,
        "stateRevert" => &StateRevert,
        "rootStateClear" => &RootStateClear,
        "stateUnset" => &StateUnset,
        "stateCleared" => &STATE_CLEARED,
        _ => return None,
    })
}
