//! Where each thing the store keeps lives in the keyspace. Numbers are big-endian and names escaped, so each table
//! sorts as its reads need; index keys are value encodings, prefix-free, so they need no escaping.

use super::codec::{put_esc, put_u64};
use crate::interface::*;

pub const META: u8 = 0x01;
pub const DECL: u8 = 0x02;
pub const GNODE: u8 = 0x03;
pub const KIDS: u8 = 0x04;
pub const MERGES: u8 = 0x05;
pub const SIDE: u8 = 0x06;
pub const LOG: u8 = 0x07;
pub const CELL: u8 = 0x08;
pub const DELS: u8 = 0x09;
pub const NODECELL: u8 = 0x0c;
pub const COMPE: u8 = 0x0e;
pub const EPOS: u8 = 0x0f;
pub const REVS: u8 = 0x10;
pub const IXMETA: u8 = 0x12;
pub const ROW: u8 = 0x13;
pub const HIST: u8 = 0x14;
pub const BACK: u8 = 0x15;
pub const RHIST: u8 = 0x16;
pub const XCELL: u8 = 0x17;
pub const EXNODE: u8 = 0x18;
pub const DROPPED: u8 = 0x19;
pub const MARK: u8 = 0x1a;
pub const ENT: u8 = 0x1b;
pub const SUM: u8 = 0x1c;
pub const EMERGE: u8 = 0x1d;
pub const LID: u8 = 0x20;
pub const LMETA: u8 = 0x21;
pub const LITEM: u8 = 0x22;
pub const LLINK: u8 = 0x23;
pub const LPREV: u8 = 0x24;
pub const LLEN: u8 = 0x25;
pub const LENT: u8 = 0x26;
pub const LROWS: u8 = 0x27;
pub const LOF: u8 = 0x28;
pub const LBRANCH: u8 = 0x29;
pub const LANON: u8 = 0x2a;
pub const LNEXT: u8 = 0x2b;
pub const LPNOW: u8 = 0x2c;
pub const LLNOW: u8 = 0x2d;
pub const LBNODE: u8 = 0x2e;
pub const BLOB: u8 = 0x30;
pub const BLOBREF: u8 = 0x31;
pub const BLOBUNTIL: u8 = 0x32;
pub const HOLD: u8 = 0x33;
pub const HOLDREF: u8 = 0x34;
pub const HOLDUNTIL: u8 = 0x35;
pub const HOLDREL: u8 = 0x36;
pub const EXPIRING: u8 = 0x37;
pub const RECENT: u8 = 0x40;
pub const RELEASED: u8 = 0x41;
pub const BLOBREC: u8 = 0x42;
pub const RECLEN: u8 = 0x43;
pub const REBUILD: u8 = 0x44;
pub const CONTENT: u8 = 0x50;

/// What a key is made with room for: the longest of a few ids and a short name.
const KEY_ROOM: usize = 48;

pub struct K(pub Vec<u8>);

impl K {
    pub fn t(tag: u8) -> K {
        let mut k = Vec::with_capacity(KEY_ROOM);
        k.push(tag);
        K(k)
    }
    pub fn u(mut self, v: u64) -> K {
        put_u64(&mut self.0, v);
        self
    }
    pub fn n(mut self, name: &str) -> K {
        put_esc(&mut self.0, name.as_bytes());
        self
    }
    pub fn b(mut self, b: &[u8]) -> K {
        self.0.extend_from_slice(b);
        self
    }
    /// A component's name, or none (an entity's delete, or an order index on no component).
    pub fn on(mut self, c: Option<&str>) -> K {
        match c {
            None => self.0.push(0),
            Some(c) => {
                self.0.push(1);
                put_esc(&mut self.0, c.as_bytes());
            }
        }
        self
    }
    pub fn k(self) -> Vec<u8> {
        self.0
    }
}

pub fn meta(name: &str) -> Vec<u8> {
    K::t(META).n(name).k()
}
pub fn decl(c: &str, pos: u64) -> Vec<u8> {
    K::t(DECL).n(c).u(pos).k()
}
pub fn decls(c: &str) -> Vec<u8> {
    K::t(DECL).n(c).k()
}
pub fn gnode(n: NodeId) -> Vec<u8> {
    K::t(GNODE).u(n.0).k()
}
pub fn kid(n: NodeId, c: NodeId) -> Vec<u8> {
    K::t(KIDS).u(n.0).u(c.0).k()
}
pub fn kids(n: NodeId) -> Vec<u8> {
    K::t(KIDS).u(n.0).k()
}
pub fn merge(n: NodeId) -> Vec<u8> {
    K::t(MERGES).u(n.0).k()
}
pub fn side(s: NodeId, m: NodeId) -> Vec<u8> {
    K::t(SIDE).u(s.0).u(m.0).k()
}
pub fn sides(s: NodeId) -> Vec<u8> {
    K::t(SIDE).u(s.0).k()
}
pub fn log(pos: u64) -> Vec<u8> {
    K::t(LOG).u(pos).k()
}
pub fn cell(e: EntityId, c: &str, x: NodeId, pos: u64) -> Vec<u8> {
    K::t(CELL).u(e.0).n(c).u(x.0).u(pos).k()
}
pub fn cell_at(e: EntityId, c: &str, x: NodeId) -> Vec<u8> {
    K::t(CELL).u(e.0).n(c).u(x.0).k()
}
pub fn del(e: EntityId, x: NodeId, pos: u64) -> Vec<u8> {
    K::t(DELS).u(e.0).u(x.0).u(pos).k()
}
pub fn dels_at(e: EntityId, x: NodeId) -> Vec<u8> {
    K::t(DELS).u(e.0).u(x.0).k()
}
pub fn nodecell(x: NodeId, e: EntityId, c: Option<&str>) -> Vec<u8> {
    K::t(NODECELL).u(x.0).u(e.0).on(c).k()
}
pub fn nodecells(x: NodeId) -> Vec<u8> {
    K::t(NODECELL).u(x.0).k()
}
pub fn compe(c: &str, e: EntityId) -> Vec<u8> {
    K::t(COMPE).n(c).u(e.0).k()
}
pub fn compes(c: &str) -> Vec<u8> {
    K::t(COMPE).n(c).k()
}
pub fn epos(e: EntityId, pos: u64) -> Vec<u8> {
    K::t(EPOS).u(e.0).u(pos).k()
}
pub fn eposes(e: EntityId) -> Vec<u8> {
    K::t(EPOS).u(e.0).k()
}
pub fn rev(target: u64, r: u64) -> Vec<u8> {
    K::t(REVS).u(target).u(r).k()
}
pub fn revs(target: u64) -> Vec<u8> {
    K::t(REVS).u(target).k()
}
pub fn ixmeta(id: u64) -> Vec<u8> {
    K::t(IXMETA).u(id).k()
}
pub fn row(id: u64, key: &[u8], e: EntityId, x: NodeId) -> Vec<u8> {
    K::t(ROW).u(id).b(key).u(e.0).u(x.0).k()
}
pub fn rows(id: u64) -> Vec<u8> {
    K::t(ROW).u(id).k()
}
pub fn hist(id: u64, key: &[u8], e: EntityId, x: NodeId, from: u64) -> Vec<u8> {
    K::t(HIST).u(id).b(key).u(e.0).u(x.0).u(from).k()
}
pub fn back(id: u64, e: EntityId, x: NodeId) -> Vec<u8> {
    K::t(BACK).u(id).u(e.0).u(x.0).k()
}
pub fn backs_of(id: u64, e: EntityId) -> Vec<u8> {
    K::t(BACK).u(id).u(e.0).k()
}
pub fn backs(id: u64) -> Vec<u8> {
    K::t(BACK).u(id).k()
}
/// A closed row by its cell and the position it held until, so the rows a rewrite from a position closed after it
/// are one range.
pub fn rhist(id: u64, e: EntityId, x: NodeId, to: u64, from: u64, key: &[u8]) -> Vec<u8> {
    K::t(RHIST).u(id).u(e.0).u(x.0).u(to).u(from).b(key).k()
}
pub fn rhists(id: u64, e: EntityId, x: NodeId) -> Vec<u8> {
    K::t(RHIST).u(id).u(e.0).u(x.0).k()
}
pub fn xcell(x: NodeId, e: EntityId) -> Vec<u8> {
    K::t(XCELL).u(x.0).u(e.0).k()
}
pub fn xcells(x: NodeId) -> Vec<u8> {
    K::t(XCELL).u(x.0).k()
}
pub fn exnodes(e: EntityId) -> Vec<u8> {
    K::t(EXNODE).u(e.0).k()
}
pub fn exnode(e: EntityId, x: NodeId) -> Vec<u8> {
    K::t(EXNODE).u(e.0).u(x.0).k()
}
/// What changes an entity has: per component, the nodes with changes to it; and the nodes with deletes of it.
pub fn sum(e: EntityId) -> Vec<u8> {
    K::t(SUM).u(e.0).k()
}
/// A merge with a side where the entity has a change to `c` (a delete of it, for none): the merges whose rows
/// for it a change of it may change.
pub fn emerge(e: EntityId, c: Option<&str>, m: NodeId) -> Vec<u8> {
    K::t(EMERGE).u(e.0).on(c).u(m.0).k()
}
pub fn emerges(e: EntityId, c: Option<&str>) -> Vec<u8> {
    K::t(EMERGE).u(e.0).on(c).k()
}
pub fn emerges_all(e: EntityId) -> Vec<u8> {
    K::t(EMERGE).u(e.0).k()
}
/// An entity some change has been made to.
pub fn ent(e: EntityId) -> Vec<u8> {
    K::t(ENT).u(e.0).k()
}
pub fn mark(x: NodeId, pos: u64) -> Vec<u8> {
    K::t(MARK).u(x.0).u(pos).k()
}
pub fn marks(x: NodeId) -> Vec<u8> {
    K::t(MARK).u(x.0).k()
}
pub fn dropped(id: u64) -> Vec<u8> {
    K::t(DROPPED).u(id).k()
}
pub fn lid(c: &str, generation: u64, key: &[u8]) -> Vec<u8> {
    K::t(LID).n(c).u(generation).b(key).k()
}
pub fn lmeta(list: u64) -> Vec<u8> {
    K::t(LMETA).u(list).k()
}
pub fn litem(elem: u64) -> Vec<u8> {
    K::t(LITEM).u(elem).k()
}
/// What an element's link at a level was until `until`, when a write replaced it then; empty where it didn't
/// exist yet. [`lnext`] is what it is now.
pub fn llink(elem: u64, level: usize, until: u64) -> Vec<u8> {
    K::t(LLINK).u(elem).b(&[level as u8]).u(until).k()
}
pub fn llinks(elem: u64, level: usize) -> Vec<u8> {
    K::t(LLINK).u(elem).b(&[level as u8]).k()
}
pub fn lprev(elem: u64, level: usize, until: u64) -> Vec<u8> {
    K::t(LPREV).u(elem).b(&[level as u8]).u(until).k()
}
pub fn lprevs(elem: u64, level: usize) -> Vec<u8> {
    K::t(LPREV).u(elem).b(&[level as u8]).k()
}
pub fn llen(list: u64, until: u64) -> Vec<u8> {
    K::t(LLEN).u(list).u(until).k()
}
pub fn llens(list: u64) -> Vec<u8> {
    K::t(LLEN).u(list).k()
}
pub fn lent(list: u64, e: EntityId, elem: u64) -> Vec<u8> {
    K::t(LENT).u(e.0).u(list).u(elem).k()
}
pub fn lents(list: u64, e: EntityId) -> Vec<u8> {
    K::t(LENT).u(e.0).u(list).k()
}
pub fn lents_all(e: EntityId) -> Vec<u8> {
    K::t(LENT).u(e.0).k()
}
pub fn lrows(c: &str, e: EntityId, x: NodeId) -> Vec<u8> {
    K::t(LROWS).n(c).u(e.0).u(x.0).k()
}
pub fn lrows_of(c: &str, e: EntityId) -> Vec<u8> {
    K::t(LROWS).n(c).u(e.0).k()
}
pub fn lof(c: &str, e: EntityId, list: u64) -> Vec<u8> {
    K::t(LOF).n(c).u(e.0).u(list).k()
}
pub fn lofs(c: &str, e: EntityId) -> Vec<u8> {
    K::t(LOF).n(c).u(e.0).k()
}
/// An entity with a row or a change at `x` away from the list's base, or rewritten history there.
pub fn lbranch(list: u64, x: NodeId, e: EntityId) -> Vec<u8> {
    K::t(LBRANCH).u(list).u(x.0).u(e.0).k()
}
pub fn lbranches(list: u64, x: NodeId) -> Vec<u8> {
    K::t(LBRANCH).u(list).u(x.0).k()
}
/// A node some entity of the list has a mark at.
pub fn lbnode(list: u64, x: NodeId) -> Vec<u8> {
    K::t(LBNODE).u(list).u(x.0).k()
}
pub fn lbnodes(list: u64) -> Vec<u8> {
    K::t(LBNODE).u(list).k()
}
/// An element's link at a level now; [`llink`] keeps what it was before.
pub fn lnext(elem: u64, level: usize) -> Vec<u8> {
    K::t(LNEXT).u(elem).b(&[level as u8]).k()
}
pub fn lpnow(elem: u64, level: usize) -> Vec<u8> {
    K::t(LPNOW).u(elem).b(&[level as u8]).k()
}
pub fn llnow(list: u64) -> Vec<u8> {
    K::t(LLNOW).u(list).k()
}
pub fn lanon(list: u64, elem: u64) -> Vec<u8> {
    K::t(LANON).u(list).u(elem).k()
}
pub fn lanons(list: u64) -> Vec<u8> {
    K::t(LANON).u(list).k()
}
pub fn blob(h: &Hash) -> Vec<u8> {
    K::t(BLOB).b(&h.0).k()
}
pub fn blobref(h: &Hash) -> Vec<u8> {
    K::t(BLOBREF).b(&h.0).k()
}
pub fn blobuntil(t: Time, h: &Hash) -> Vec<u8> {
    K::t(BLOBUNTIL).u(t.0).b(&h.0).k()
}
pub fn hold(h: HoldId) -> Vec<u8> {
    K::t(HOLD).u(h.0).k()
}
pub fn holdref(h: HoldId) -> Vec<u8> {
    K::t(HOLDREF).u(h.0).k()
}
pub fn holduntil(t: Time, h: HoldId) -> Vec<u8> {
    K::t(HOLDUNTIL).u(t.0).u(h.0).k()
}
pub fn holdrel(kind: &str, h: HoldId) -> Vec<u8> {
    K::t(HOLDREL).n(kind).u(h.0).k()
}
pub fn holdrels(kind: &str) -> Vec<u8> {
    K::t(HOLDREL).n(kind).k()
}
pub fn expiring(t: Time, pos: u64) -> Vec<u8> {
    K::t(EXPIRING).u(t.0).u(pos).k()
}
/// The tag naming the records that wrote what an entity holds.
pub fn recent(e: EntityId) -> Vec<u8> {
    K::t(RECENT).u(e.0).k()
}
pub fn released(pos: u64) -> Vec<u8> {
    K::t(RELEASED).u(pos).k()
}
/// A component's indexes or history a declaration started making again.
pub fn rebuild(c: &str) -> Vec<u8> {
    K::t(REBUILD).n(c).k()
}
/// The length of a record some tag names.
pub fn reclen(pos: u64) -> Vec<u8> {
    K::t(RECLEN).u(pos).k()
}
/// The tag naming the record that holds a blob's bytes.
pub fn blobrec(h: &Hash) -> Vec<u8> {
    K::t(BLOBREC).b(&h.0).k()
}
/// How long the prefix of `k` is: the table and the fields naming the one thing its reads read the keys of (a node,
/// an entity's summary or cells, an entity's rows of an index, a list, a list element and its links), for a table
/// whose keys are few for each such thing. A key's prefix is decided by the prefix's own bytes. 0 for a table read across such
/// things, or whose keys are many for one (a node's, a list's, an index key's), and for a key too short to hold one.
pub fn prefix(k: &[u8]) -> usize {
    let Some(&tag) = k.first() else { return 0 };
    let name = |at: usize| Some(at + super::codec::esc_len(k.get(at..)?)?);
    let n = match tag {
        GNODE | MERGES | SUM | CELL | DELS | EPOS | EMERGE | EXNODE | LENT | RECENT | REVS | LMETA | LITEM | LNEXT
        | LPNOW | LLNOW | LBNODE => Some(9),
        LLINK | LPREV => Some(10),
        BACK | RHIST => Some(17),
        BLOBREC => Some(33),
        LROWS | LOF | LID => name(1).map(|n| n + 8),
        _ => None,
    };
    n.filter(|n| *n <= k.len()).unwrap_or(0)
}

pub fn table(tag: u8) -> (Vec<u8>, Vec<u8>) {
    (vec![tag], vec![tag + 1])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_has_the_prefix_of_every_range_read_of_its_thing() {
        let (e, x) = (EntityId(5), NodeId(3));
        for (whole, read) in [
            (cell(e, "m\0x", x, 9), cell_at(e, "m\0x", x)),
            (epos(e, 9), eposes(e)),
            (rhist(4, e, x, 7, 2, &[1, 2]), rhists(4, e, x)),
            (back(4, e, x), backs_of(4, e)),
            (llink(8, 2, 11), llinks(8, 2)),
            (lrows("m\0x", e, x), lrows_of("m\0x", e)),
            (lof("m", e, 6), lofs("m", e)),
            (lnext(8, 2), lnext(8, 0)),
            (lid("m", 2, &[4, 1]), lid("m", 2, &[3])),
            (lbnode(4, x), lbnodes(4)),
        ] {
            let n = prefix(&whole);
            assert!(n > 0 && n <= read.len(), "{whole:?}");
            assert_eq!(prefix(&read), n);
            assert_eq!(&whole[..n], &read[..n]);
        }
        for k in [
            log(3),
            row(1, &[4], e, x),
            kids(x),
            llen(4, 9),
            vec![CELL, 1, 2],
            lrows_of("m", e)[..4].to_vec(),
        ] {
            assert_eq!(prefix(&k), 0, "{k:?}");
        }
    }
}
