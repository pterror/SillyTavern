//! Values as trees of nodes named by content ids: the ids a stored version shares its unchanged subtrees by, and
//! the wire sends a subtree as.
//!
//! A node's encoding is its value with every child list or map whose own encoding is longer than an id, and every
//! text or bytes longer than [`LEAF_BYTES`], written as that child's id; a node's id is the hash of its encoding. A
//! list or map whose entries take more than [`CHUNK_BYTES`] is a tree of chunks: a chunk ends after an entry whose
//! hash says so once it holds a quarter of that, or once it reaches it. The same entries therefore make the same
//! chunks wherever they stand, a value of one chunk reads as one node, and a version changing a few entries of a
//! long list makes new only the chunks holding them and the path above.

use std::collections::BTreeMap;
use std::sync::Arc;

use crate::Value;

pub type Id = [u8; 32];

pub const ID_LEN: usize = 32;

/// The bytes past which a chunk ends whatever its entries' hashes; a list or map taking no more is one node.
pub const CHUNK_BYTES: usize = 1024;
/// The bytes a chunk holds before an entry's hash may end it.
const MIN_CHUNK_BYTES: usize = CHUNK_BYTES / 4;
/// A chunk ends after an entry whose hash has these low bits all set, once it holds `MIN_CHUNK_BYTES`.
const CUT: u64 = 7;
/// Text and bytes are a node of their own only past this many bytes of encoding, so a short one (a blob's hash)
/// reads with what holds it.
pub const LEAF_BYTES: usize = 64;

const NIL: u8 = 0;
const FALSE: u8 = 1;
const TRUE: u8 = 2;
const NUM: u8 = 3;
const STR: u8 = 4;
const BYTES: u8 = 5;
const LIST: u8 = 6;
const MAP: u8 = 7;
/// A child node, by id.
const REF: u8 = 8;
/// A reference (`Value::Ref`).
const VREF: u8 = 9;
const LIST_TREE: u8 = 10;
const MAP_TREE: u8 = 11;
/// A chunk of a list's or a map's tree.
const LIST_PART: u8 = 12;
const MAP_PART: u8 = 13;

pub fn id(encoding: &[u8]) -> Id {
    *blake3::hash(encoding).as_bytes()
}

/// A node, encoded, with the nodes its encoding names.
#[derive(Clone)]
pub struct Node {
    pub encoding: Vec<u8>,
    pub kids: Vec<(Id, Kid)>,
}

/// A node another names: encoded, or a value whose id was known, encoded only if it must be.
#[derive(Clone)]
pub enum Kid {
    Made(Node),
    Known(Value),
}

impl Kid {
    pub fn node(self, memo: &dyn Memo) -> Node {
        match self {
            Kid::Made(n) => n,
            Kid::Known(v) => encode(v.clone(), memo),
        }
    }
}

/// Ids of values already encoded, so encoding a value again doesn't walk what it shares with them.
pub trait Memo {
    fn id_of(&self, v: &Value) -> Option<Id>;
}

pub struct NoMemo;

impl Memo for NoMemo {
    fn id_of(&self, _: &Value) -> Option<Id> {
        None
    }
}

fn var(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push((v as u8) | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

fn fnv(b: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for x in b {
        h ^= u64::from(*x);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

/// A value's root node. A reference encodes as its id in the kernel's table, and doesn't decode.
pub fn encode(v: Value, memo: &dyn Memo) -> Node {
    let mut out = Vec::new();
    let mut kids = Vec::new();
    match v {
        Value::Nil => out.push(NIL),
        Value::Bool(b) => out.push(if b { TRUE } else { FALSE }),
        Value::Num(n) => {
            out.push(NUM);
            out.extend_from_slice(&n.to_bits().to_be_bytes());
        }
        Value::Str(s) => {
            out.push(STR);
            var(&mut out, s.len() as u64);
            out.extend_from_slice(s.as_bytes());
        }
        Value::Bytes(b) => {
            out.push(BYTES);
            var(&mut out, b.len() as u64);
            out.extend_from_slice(&b);
        }
        Value::Ref(r) => {
            out.push(VREF);
            out.extend_from_slice(&r.id().to_be_bytes());
        }
        Value::List(l) => {
            let entries = l
                .iter()
                .map(|x| {
                    let mut e = Vec::new();
                    let mut k = Vec::new();
                    child(x, memo, &mut e, &mut k);
                    (e, k)
                })
                .collect();
            return chunked(LIST, LIST_TREE, entries);
        }
        Value::Map(m) => {
            let entries = m
                .iter()
                .map(|(key, x)| {
                    let mut e = Vec::new();
                    var(&mut e, key.len() as u64);
                    e.extend_from_slice(key.as_bytes());
                    let mut k = Vec::new();
                    child(x, memo, &mut e, &mut k);
                    (e, k)
                })
                .collect();
            return chunked(MAP, MAP_TREE, entries);
        }
    }
    kids.shrink_to_fit();
    Node { encoding: out, kids }
}

fn child(v: &Value, memo: &dyn Memo, out: &mut Vec<u8>, kids: &mut Vec<(Id, Kid)>) {
    let composite = matches!(v, Value::Str(_) | Value::Bytes(_) | Value::List(_) | Value::Map(_));
    if composite && let Some(i) = memo.id_of(v) {
        out.push(REF);
        out.extend_from_slice(&i);
        kids.push((i, Kid::Known(v.clone())));
        return;
    }
    let n = encode(v.clone(), memo);
    let bound = if matches!(v, Value::Str(_) | Value::Bytes(_)) {
        LEAF_BYTES
    } else {
        ID_LEN
    };
    if n.encoding.len() > bound {
        let i = id(&n.encoding);
        out.push(REF);
        out.extend_from_slice(&i);
        kids.push((i, Kid::Made(n)));
    } else {
        out.extend_from_slice(&n.encoding);
        kids.extend(n.kids);
    }
}

/// Where the entries' chunks end: after the last, and, when they take more than [`CHUNK_BYTES`] together, after
/// each entry the hash rule cuts at once its chunk holds [`MIN_CHUNK_BYTES`], or once it reaches `CHUNK_BYTES`.
fn cuts(entries: &[Vec<u8>]) -> Vec<usize> {
    let mut out = Vec::new();
    if entries.iter().map(Vec::len).sum::<usize>() > CHUNK_BYTES {
        let mut bytes = 0;
        for (i, e) in entries.iter().enumerate() {
            bytes += e.len();
            if (bytes >= MIN_CHUNK_BYTES && fnv(e) & CUT == CUT) || bytes >= CHUNK_BYTES {
                out.push(i + 1);
                bytes = 0;
            }
        }
    }
    if out.last() != Some(&entries.len()) {
        out.push(entries.len());
    }
    out
}

type Kids = Vec<(Id, Kid)>;
type Entry = (Vec<u8>, Kids);

fn chunked(flat: u8, tree: u8, entries: Vec<Entry>) -> Node {
    let part = if flat == LIST { LIST_PART } else { MAP_PART };
    let (bytes, kids): (Vec<Vec<u8>>, Vec<Kids>) = entries.into_iter().unzip();
    let ends = cuts(&bytes);
    let group = |tag: u8, bytes: &[Vec<u8>], kids: Vec<Kids>| {
        let mut out = vec![tag];
        var(&mut out, bytes.len() as u64);
        bytes.iter().for_each(|b| out.extend_from_slice(b));
        Node {
            encoding: out,
            kids: kids.into_iter().flatten().collect(),
        }
    };
    if ends.len() == 1 {
        return group(flat, &bytes, kids);
    }
    let mut level: Vec<(Id, Node)> = Vec::new();
    let mut kids = kids.into_iter();
    let mut from = 0;
    for &end in &ends {
        let n = group(part, &bytes[from..end], kids.by_ref().take(end - from).collect());
        level.push((id(&n.encoding), n));
        from = end;
    }
    loop {
        let ids: Vec<Vec<u8>> = level.iter().map(|(i, _)| i.to_vec()).collect();
        let ends = cuts(&ids);
        let mut nodes = level.into_iter();
        let mut up = Vec::new();
        let mut from = 0;
        for &end in &ends {
            let below: Vec<(Id, Node)> = nodes.by_ref().take(end - from).collect();
            let mut out = vec![tree];
            var(&mut out, below.len() as u64);
            below.iter().for_each(|(i, _)| out.extend_from_slice(i));
            let n = Node {
                encoding: out,
                kids: below.into_iter().map(|(i, n)| (i, Kid::Made(n))).collect(),
            };
            up.push((id(&n.encoding), n));
            from = end;
        }
        if up.len() == 1 {
            return up.pop().unwrap().1;
        }
        level = up;
    }
}

/// Where decoding gets the nodes an encoding names.
pub trait Fetch {
    type Err;
    /// The value of the node `id`.
    fn value(&mut self, id: &Id) -> Result<Value, Self::Err>;
    /// The encoding of the node `id`, a chunk or a tree of a list or map.
    fn node(&mut self, id: &Id) -> Result<Arc<[u8]>, Self::Err>;
    fn bad(&self, what: &str) -> Self::Err;
}

struct Rd<'a> {
    b: &'a [u8],
    at: usize,
}

impl<'a> Rd<'a> {
    fn byte(&mut self) -> Option<u8> {
        let x = *self.b.get(self.at)?;
        self.at += 1;
        Some(x)
    }

    fn var(&mut self) -> Option<u64> {
        let mut v = 0u64;
        let mut shift = 0;
        loop {
            let x = self.byte()?;
            if shift > 63 {
                return None;
            }
            v |= u64::from(x & 0x7f) << shift;
            if x < 0x80 {
                return Some(v);
            }
            shift += 7;
        }
    }

    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let s = self.b.get(self.at..self.at.checked_add(n)?)?;
        self.at += n;
        Some(s)
    }

    fn id(&mut self) -> Option<Id> {
        self.take(ID_LEN)?.try_into().ok()
    }
}

/// How a decoding meets what an encoding names: fetched, or (for a shallow read) left out.
trait Names {
    type Err;
    fn value(&mut self, id: &Id) -> Result<Value, Self::Err>;
    /// The entries of the tree node `id`, appended to `out`; for a map, the keys with them.
    fn entries(&mut self, id: &Id, map: bool, out: &mut Vec<(Option<Arc<str>>, Value)>) -> Result<(), Self::Err>;
    fn bad(&self, what: &str) -> Self::Err;
}

struct Fetching<'a, F: Fetch>(&'a mut F);

impl<F: Fetch> Names for Fetching<'_, F> {
    type Err = F::Err;
    fn value(&mut self, id: &Id) -> Result<Value, F::Err> {
        self.0.value(id)
    }
    fn entries(&mut self, id: &Id, map: bool, out: &mut Vec<(Option<Arc<str>>, Value)>) -> Result<(), F::Err> {
        let enc = self.0.node(id)?;
        let mut r = Rd { b: &enc, at: 0 };
        match r.byte() {
            Some(LIST_PART | MAP_PART) => read_entries(&mut r, map, self, out),
            Some(t) if t == LIST_TREE || t == MAP_TREE => read_tree(&mut r, map, self, out),
            _ => Err(self.0.bad("a node of a tree")),
        }
    }
    fn bad(&self, what: &str) -> F::Err {
        self.0.bad(what)
    }
}

/// Leaves out what an encoding names: each child node reads as nil, each tree as empty.
struct Shallow;

impl Names for Shallow {
    type Err = ();
    fn value(&mut self, _: &Id) -> Result<Value, ()> {
        Ok(Value::Nil)
    }
    fn entries(&mut self, _: &Id, _: bool, _: &mut Vec<(Option<Arc<str>>, Value)>) -> Result<(), ()> {
        Ok(())
    }
    fn bad(&self, _: &str) {}
}

fn read_entries<N: Names>(
    r: &mut Rd,
    map: bool,
    n: &mut N,
    out: &mut Vec<(Option<Arc<str>>, Value)>,
) -> Result<(), N::Err> {
    let count = r.var().ok_or_else(|| n.bad("a count"))?;
    out.reserve(usize::try_from(count).unwrap_or(usize::MAX).min(r.b.len() - r.at));
    for _ in 0..count {
        let key = if map {
            let len = r.var().ok_or_else(|| n.bad("a key"))? as usize;
            let k = r.take(len).ok_or_else(|| n.bad("a key"))?;
            Some(Arc::from(std::str::from_utf8(k).map_err(|_| n.bad("a key"))?))
        } else {
            None
        };
        out.push((key, read_value(r, n)?));
    }
    Ok(())
}

fn read_tree<N: Names>(
    r: &mut Rd,
    map: bool,
    n: &mut N,
    out: &mut Vec<(Option<Arc<str>>, Value)>,
) -> Result<(), N::Err> {
    let count = r.var().ok_or_else(|| n.bad("a count"))?;
    for _ in 0..count {
        let i = r.id().ok_or_else(|| n.bad("an id"))?;
        n.entries(&i, map, out)?;
    }
    Ok(())
}

fn collect(entries: Vec<(Option<Arc<str>>, Value)>, map: bool) -> Value {
    if map {
        let m: BTreeMap<Arc<str>, Value> = entries.into_iter().map(|(k, v)| (k.unwrap(), v)).collect();
        Value::Map(Arc::new(m))
    } else {
        Value::List(entries.into_iter().map(|e| e.1).collect())
    }
}

fn read_value<N: Names>(r: &mut Rd, n: &mut N) -> Result<Value, N::Err> {
    let tag = r.byte().ok_or_else(|| n.bad("a value"))?;
    Ok(match tag {
        NIL => Value::Nil,
        FALSE => Value::Bool(false),
        TRUE => Value::Bool(true),
        NUM => {
            let b = r.take(8).ok_or_else(|| n.bad("a number"))?;
            Value::Num(f64::from_bits(u64::from_be_bytes(b.try_into().unwrap())))
        }
        STR | BYTES => {
            let len = r.var().ok_or_else(|| n.bad("a length"))? as usize;
            let b = r.take(len).ok_or_else(|| n.bad("text"))?;
            if tag == STR {
                Value::Str(Arc::from(std::str::from_utf8(b).map_err(|_| n.bad("text"))?))
            } else {
                Value::Bytes(b.into())
            }
        }
        REF => {
            let i = r.id().ok_or_else(|| n.bad("an id"))?;
            n.value(&i)?
        }
        VREF => return Err(n.bad("a reference, which only the kernel's minter makes")),
        LIST | MAP | LIST_TREE | MAP_TREE | LIST_PART | MAP_PART => {
            let map = matches!(tag, MAP | MAP_TREE | MAP_PART);
            let mut out = Vec::new();
            if matches!(tag, LIST | MAP | LIST_PART | MAP_PART) {
                read_entries(r, map, n, &mut out)?;
            } else {
                read_tree(r, map, n, &mut out)?;
            }
            collect(out, map)
        }
        _ => return Err(n.bad("a value's kind")),
    })
}

/// The value a node's encoding holds, the nodes it names fetched.
pub fn decode<F: Fetch>(encoding: &[u8], f: &mut F) -> Result<Value, F::Err> {
    let mut r = Rd { b: encoding, at: 0 };
    let mut n = Fetching(f);
    let v = read_value(&mut r, &mut n)?;
    if r.at != encoding.len() {
        return Err(n.bad("a node runs on"));
    }
    Ok(v)
}

/// What a node's encoding holds itself: each node it names reads as nil, each tree as empty, a chunk as the list or
/// map of its entries. `None` when it doesn't decode.
pub fn shallow(encoding: &[u8]) -> Option<Value> {
    let mut r = Rd { b: encoding, at: 0 };
    read_value(&mut r, &mut Shallow).ok()
}

/// The ids a node's encoding names. `None` when it doesn't decode.
pub fn names(encoding: &[u8]) -> Option<Vec<Id>> {
    let mut out = Vec::new();
    let mut r = Rd { b: encoding, at: 0 };
    names_in(&mut r, &mut out)?;
    Some(out)
}

fn names_in(r: &mut Rd, out: &mut Vec<Id>) -> Option<()> {
    match r.byte()? {
        NIL | FALSE | TRUE => {}
        NUM | VREF => {
            r.take(8)?;
        }
        STR | BYTES => {
            let len = r.var()? as usize;
            r.take(len)?;
        }
        REF => out.push(r.id()?),
        t @ (LIST | MAP | LIST_PART | MAP_PART) => {
            for _ in 0..r.var()? {
                if t == MAP || t == MAP_PART {
                    let len = r.var()? as usize;
                    r.take(len)?;
                }
                names_in(r, out)?;
            }
        }
        LIST_TREE | MAP_TREE => {
            for _ in 0..r.var()? {
                out.push(r.id()?);
            }
        }
        _ => return None,
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    #[derive(Default)]
    struct Store(HashMap<Id, Vec<u8>>);

    impl Store {
        /// Keeps the nodes below `n`, counting those it didn't have.
        fn keep(&mut self, n: Node) -> usize {
            let mut made = 0;
            for (i, k) in n.kids {
                if !self.0.contains_key(&i) {
                    let n = k.node(&NoMemo);
                    self.0.insert(i, n.encoding.clone());
                    made += 1 + self.keep(n);
                }
            }
            made
        }
    }

    impl Fetch for Store {
        type Err = String;
        fn value(&mut self, id: &Id) -> Result<Value, String> {
            let e = self.0.get(id).cloned().ok_or("missing")?;
            decode(&e, self)
        }
        fn node(&mut self, id: &Id) -> Result<Arc<[u8]>, String> {
            Ok(self.0.get(id).ok_or("missing")?.as_slice().into())
        }
        fn bad(&self, what: &str) -> String {
            what.into()
        }
    }

    fn msg(i: usize) -> Value {
        Value::map([
            ("n", Value::Num(i as f64)),
            ("t", Value::str(&format!("message number {i} of a long chat"))),
        ])
    }

    #[test]
    fn a_value_reads_back_from_its_nodes() {
        let vs = vec![
            Value::Nil,
            Value::Bool(true),
            Value::Num(-2.5),
            Value::str("short"),
            Value::str(&"long text ".repeat(20)),
            Value::Bytes(vec![0u8, 1, 2].into()),
            Value::list((0..500).map(msg).collect()),
            Value::map((0..300).map(|i| (Box::leak(format!("k{i}").into_boxed_str()) as &str, msg(i)))),
            Value::list(vec![Value::list(vec![]), Value::map([])]),
        ];
        for v in vs {
            let mut s = Store::default();
            let root = encode(v.clone(), &NoMemo);
            let enc = root.encoding.clone();
            s.keep(root);
            assert_eq!(decode(&enc, &mut s).unwrap(), v);
            assert!(enc.len() <= CHUNK_BYTES + 64, "a root node is a chunk at most");
        }
    }

    #[test]
    fn the_same_value_has_the_same_id_however_it_was_made() {
        let a: Vec<Value> = (0..400).map(msg).collect();
        let mut b: Vec<Value> = (0..200).map(msg).collect();
        b.extend((200..400).map(msg));
        let ea = encode(Value::list(a), &NoMemo).encoding;
        let eb = encode(Value::list(b), &NoMemo).encoding;
        assert_eq!(id(&ea), id(&eb));
    }

    #[test]
    fn an_append_makes_new_only_the_chunks_it_changes() {
        let mut s = Store::default();
        let mut items = Vec::new();
        let mut most = 0;
        let mut half = 0;
        for i in 0..2000 {
            items.push(msg(i));
            let n = encode(Value::list(items.clone()), &NoMemo);
            let made = s.keep(n);
            if i > 100 {
                most = most.max(made);
            }
            if i == 999 {
                half = s.0.values().map(|e| e.len()).sum();
            }
        }
        assert!(most <= 16, "an append to a list of 2000 made {most} nodes");
        let bytes: usize = s.0.values().map(|e| e.len()).sum();
        assert!(
            bytes * 10 < half * 25,
            "1000 appends keep {half} bytes, 2000 keep {bytes}"
        );
    }

    #[test]
    fn a_list_or_map_of_one_chunk_is_one_node() {
        for i in 0..2000 {
            let n = encode(msg(i), &NoMemo);
            assert!(n.kids.is_empty(), "message {i} is {} nodes", 1 + n.kids.len());
        }
        let long = encode(Value::list((0..200).map(msg).collect()), &NoMemo);
        assert!(long.kids.len() > 1);
        for (_, k) in long.kids {
            let chunk = k.node(&NoMemo);
            assert!(chunk.encoding.len() >= MIN_CHUNK_BYTES || chunk.kids.len() > 1);
        }
    }

    #[test]
    fn a_node_names_its_kids() {
        let v = Value::list((0..300).map(msg).collect());
        let n = encode(v, &NoMemo);
        let ids: Vec<Id> = n.kids.iter().map(|k| k.0).collect();
        assert_eq!(names(&n.encoding).unwrap(), ids);
        let blob = Value::map([("$blob", Value::Bytes(vec![9u8; 32].into()))]);
        let holder = encode(Value::list(vec![blob.clone()]), &NoMemo);
        assert_eq!(shallow(&holder.encoding), Some(Value::list(vec![Value::Nil])));
        assert_eq!(shallow(&encode(blob.clone(), &NoMemo).encoding), Some(blob));
    }
}
