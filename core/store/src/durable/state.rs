//! What the store keeps in memory, bounded by the number of indexes: its counters and the registry of indexes, each
//! also kept in the keyspace and written with every commit that changes it. Its position is the log's.

use std::collections::BTreeMap;

use super::codec::{Dec, Enc, R, Sink, W, corrupt};
use crate::interface::*;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Meta {
    pub next_node: u64,
    /// Entity ids below this may have been handed out.
    pub ents: u64,
    pub holds: u64,
    pub now: Time,
    pub anon: u64,
    /// Counts queries, for when a built index was last used.
    pub tick: u64,
    /// Counts the indexes started building, so the oldest builds first.
    pub since: u64,
    pub elems: u64,
    pub lists: u64,
    pub idxs: u64,
    /// The next id of a first-parent path of the graph.
    pub paths: u64,
}

impl Meta {
    pub fn new() -> Meta {
        Meta {
            next_node: 1,
            ents: 1,
            holds: 1,
            elems: 1,
            lists: 1,
            idxs: 1,
            paths: 1,
            ..Default::default()
        }
    }

    pub fn write<S: Sink>(&self, w: &mut W<S>) {
        for v in [
            self.next_node,
            self.ents,
            self.holds,
            self.now.0,
            self.anon,
            self.tick,
            self.since,
            self.elems,
            self.lists,
            self.idxs,
            self.paths,
        ] {
            w.var(v);
        }
    }

    pub fn decode(b: &[u8]) -> Dec<Meta> {
        let mut r = R::new(b);
        Ok(Meta {
            next_node: r.var()?,
            ents: r.var()?,
            holds: r.var()?,
            now: Time(r.var()?),
            anon: r.var()?,
            tick: r.var()?,
            since: r.var()?,
            elems: r.var()?,
            lists: r.var()?,
            idxs: r.var()?,
            paths: r.var()?,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// Where a component's value is present, kept with history.
    Presence,
    /// Declared by a schema, kept with history while declared.
    Declared,
    /// Built for queries, current rows only.
    Built,
}

#[derive(Clone, Debug, PartialEq)]
pub struct BuiltState {
    pub current: bool,
    /// The last entity read into it while building.
    pub done: Option<EntityId>,
    pub since: u64,
    pub used: u64,
    /// The rows writes changed in it since it was last used.
    pub writes: u64,
    /// What its rows take, by `rules::row_bytes`.
    pub bytes: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Ix {
    pub kind: Kind,
    /// `None` only for an order index.
    pub comp: Option<Name>,
    /// `None` only for presence.
    pub index: Option<Index>,
    pub built: Option<BuiltState>,
}

/// A component's indexes being made again in steps after the declaration at `from` changed them: queries that use
/// them answer `NotCurrent` until it is done.
#[derive(Clone, Debug, PartialEq)]
pub struct Rebuild {
    pub since: u64,
    /// The last entity stepped over.
    pub done: Option<EntityId>,
    pub from: u64,
}

impl Enc for Rebuild {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        w.var(self.since).opt(self.done.map(|e| e.0)).var(self.from);
    }
}

impl Rebuild {
    pub fn decode(b: &[u8]) -> Dec<Rebuild> {
        let mut r = R::new(b);
        Ok(Rebuild {
            since: r.var()?,
            done: r.opt()?.map(EntityId),
            from: r.var()?,
        })
    }
}

#[derive(Clone, Debug, Default)]
pub struct Registry {
    pub ix: BTreeMap<u64, Ix>,
    /// The components being made again, by name.
    pub rebuilds: BTreeMap<Name, Rebuild>,
    /// Each declared component's declarations, each from the position it was made at, in order. Every operation
    /// reads them, and nothing takes one away.
    pub decls: BTreeMap<Name, std::sync::Arc<Vec<(u64, Decl)>>>,
}

impl Registry {
    /// The registry as the keyspace holds it.
    pub fn read<K: super::disk::Keys>(k: &K) -> Dec<Registry> {
        let mut reg = Registry::default();
        let (s, e) = super::keys::table(super::keys::IXMETA);
        let mut bad = None;
        k.visit(&s, &e, false, |key, v| {
            match (super::codec::u64_of(&key[1..9]), Ix::decode(v)) {
                (Ok(id), Ok(x)) => {
                    reg.ix.insert(id, x);
                }
                (Err(e), _) | (_, Err(e)) => bad = Some(e),
            }
            bad.is_none()
        })
        .map_err(Error::Storage)?;
        if let Some(e) = bad {
            return Err(e);
        }
        let (s, e) = super::keys::table(super::keys::REBUILD);
        k.visit(&s, &e, false, |key, v| {
            let mut at = 1;
            let c =
                super::codec::get_esc(key, &mut at).and_then(|n| String::from_utf8(n).map_err(|_| corrupt("a name")));
            match (c, Rebuild::decode(v)) {
                (Ok(c), Ok(r)) => {
                    reg.rebuilds.insert(c.into(), r);
                }
                (Err(e), _) | (_, Err(e)) => bad = Some(e),
            }
            bad.is_none()
        })
        .map_err(Error::Storage)?;
        if let Some(e) = bad {
            return Err(e);
        }
        let (s, e) = super::keys::table(super::keys::DECL);
        k.visit(&s, &e, false, |key, v| {
            let mut at = 1;
            let c =
                super::codec::get_esc(key, &mut at).and_then(|n| String::from_utf8(n).map_err(|_| corrupt("a name")));
            let pos = super::codec::u64_of(&key[key.len() - 8..]);
            match (c, pos, decode_decl(v)) {
                (Ok(c), Ok(p), Ok(d)) => {
                    std::sync::Arc::make_mut(reg.decls.entry(c.into()).or_default()).push((p, d));
                }
                (Err(e), ..) | (_, Err(e), _) | (.., Err(e)) => bad = Some(e),
            }
            bad.is_none()
        })
        .map_err(Error::Storage)?;
        bad.map_or(Ok(reg), Err)
    }

    /// Whether reads of `c` that use its indexes wait for a declaration's rebuild of them.
    pub fn rebuilding(&self, c: &str) -> bool {
        self.rebuilds.contains_key(c)
    }

    pub fn find(&self, kind: Kind, comp: Option<&str>, index: Option<&Index>) -> Option<u64> {
        self.ix
            .iter()
            .find(|(_, x)| x.kind == kind && x.comp.as_deref() == comp && x.index.as_ref() == index)
            .map(|(id, _)| *id)
    }

    /// The indexes of a component's values, of each kind, in the order they were made.
    pub fn of(&self, comp: &str) -> impl Iterator<Item = (u64, &Ix)> {
        self.ix
            .iter()
            .filter(move |(_, x)| x.comp.as_deref() == Some(comp))
            .map(|(id, x)| (*id, x))
    }

    pub fn orders(&self) -> impl Iterator<Item = (u64, &Ix)> {
        self.ix.iter().filter(|(_, x)| x.comp.is_none()).map(|(id, x)| (*id, x))
    }
}

pub fn put_key<S: Sink>(w: &mut W<S>, k: &Key) {
    match k {
        Key::Path(p) => {
            w.byte(0).path(p);
        }
        Key::Computed(f) => {
            w.byte(1).bytes(&f.0);
        }
        Key::Op { func, arg } => {
            w.byte(2).bytes(&func.0).value(arg);
        }
    }
}

pub fn get_key(r: &mut R) -> Dec<Key> {
    Ok(match r.byte()? {
        0 => Key::Path(r.path()?),
        1 => Key::Computed(Func(r.bytes()?.into())),
        2 => {
            let func = Func(r.bytes()?.into());
            Key::Op { func, arg: r.value()? }
        }
        _ => return Err(corrupt("a key")),
    })
}

pub fn put_field<S: Sink>(w: &mut W<S>, f: &Field) {
    w.name(&f.component);
    put_key(w, &f.key);
}

pub fn get_field(r: &mut R) -> Dec<Field> {
    Ok(Field {
        component: r.name()?,
        key: get_key(r)?,
    })
}

pub fn put_index<S: Sink>(w: &mut W<S>, i: &Index) {
    match i {
        Index::Ordered(k) => {
            w.byte(0);
            put_key(w, k);
        }
        Index::Composite(ks) => {
            w.byte(1).var(ks.len() as u64);
            ks.iter().for_each(|k| put_key(w, k));
        }
        Index::Relation(k) => {
            w.byte(2);
            put_key(w, k);
        }
        Index::Text(k) => {
            w.byte(3);
            put_key(w, k);
        }
        Index::Order(o) => {
            w.byte(4).var(o.len() as u64);
            for s in o {
                put_field(w, &s.field);
                w.byte(s.desc as u8);
            }
        }
        Index::List { list, after } => {
            w.byte(5).path(list).path(after);
        }
    }
}

pub fn get_index(r: &mut R) -> Dec<Index> {
    Ok(match r.byte()? {
        0 => Index::Ordered(get_key(r)?),
        1 => {
            let n = r.var()?;
            Index::Composite((0..n).map(|_| get_key(r)).collect::<Dec<_>>()?)
        }
        2 => Index::Relation(get_key(r)?),
        3 => Index::Text(get_key(r)?),
        4 => {
            let n = r.var()?;
            let mut o = Vec::new();
            for _ in 0..n {
                let field = get_field(r)?;
                o.push(Sort {
                    field,
                    desc: r.byte()? != 0,
                });
            }
            Index::Order(o)
        }
        5 => {
            let list = r.path()?;
            Index::List { list, after: r.path()? }
        }
        _ => return Err(corrupt("an index")),
    })
}

impl Ix {
    pub fn write<S: Sink>(&self, w: &mut W<S>) {
        w.byte(match self.kind {
            Kind::Presence => 0,
            Kind::Declared => 1,
            Kind::Built => 2,
        });
        match &self.comp {
            None => w.byte(0),
            Some(c) => w.byte(1).name(c),
        };
        match &self.index {
            None => {
                w.byte(0);
            }
            Some(i) => {
                w.byte(1);
                put_index(w, i);
            }
        }
        match &self.built {
            None => {
                w.byte(0);
            }
            Some(b) => {
                w.byte(1)
                    .byte(b.current as u8)
                    .opt(b.done.map(|e| e.0))
                    .var(b.since)
                    .var(b.used)
                    .var(b.writes)
                    .var(b.bytes);
            }
        }
    }

    pub fn decode(b: &[u8]) -> Dec<Ix> {
        let mut r = R::new(b);
        let kind = match r.byte()? {
            0 => Kind::Presence,
            1 => Kind::Declared,
            2 => Kind::Built,
            _ => return Err(corrupt("an index's kind")),
        };
        let comp = match r.byte()? {
            0 => None,
            _ => Some(r.name()?),
        };
        let index = match r.byte()? {
            0 => None,
            _ => Some(get_index(&mut r)?),
        };
        let built = match r.byte()? {
            0 => None,
            _ => Some(BuiltState {
                current: r.byte()? != 0,
                done: r.opt()?.map(EntityId),
                since: r.var()?,
                used: r.var()?,
                writes: r.var()?,
                bytes: r.var()?,
            }),
        };
        Ok(Ix {
            kind,
            comp,
            index,
            built,
        })
    }
}

/// A declaration, as its entry keeps it.
pub struct DeclEntry<'a>(pub &'a Decl);

impl Enc for DeclEntry<'_> {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        encode_decl(self.0, w);
    }
}

impl Enc for Meta {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        self.write(w);
    }
}

impl Enc for Ix {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        self.write(w);
    }
}

fn encode_decl<S: Sink>(d: &Decl, w: &mut W<S>) {
    w.byte(match d.retention {
        Retention::Full => 0,
        Retention::Current => 1,
        Retention::Expiring => 2,
    });
    match &d.schema {
        None => {
            w.byte(0);
        }
        Some(s) => {
            w.byte(1).var(u64::from(s.version));
            match &s.reads {
                None => w.byte(0),
                Some(f) => w.byte(1).bytes(&f.0),
            };
            w.var(s.indexes.len() as u64);
            for i in &s.indexes {
                put_index(w, i);
            }
        }
    }
}

pub fn decode_decl(b: &[u8]) -> Dec<Decl> {
    let mut r = R::new(b);
    let retention = match r.byte()? {
        0 => Retention::Full,
        1 => Retention::Current,
        2 => Retention::Expiring,
        _ => return Err(corrupt("a retention")),
    };
    let schema = match r.byte()? {
        0 => None,
        _ => {
            let version = r.var()? as u32;
            let reads = match r.byte()? {
                0 => None,
                _ => Some(Func(r.bytes()?.into())),
            };
            let n = r.var()?;
            let indexes = (0..n).map(|_| get_index(&mut r)).collect::<Dec<_>>()?;
            Some(Schema {
                version,
                reads,
                indexes,
            })
        }
    };
    Ok(Decl { retention, schema })
}
