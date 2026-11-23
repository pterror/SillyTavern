//! Stored values as trees of content nodes ([`st_core_value::tree`]): a change keeps each result's root node in
//! its own entry, its argument as a node by id, and every node below them once, by id, counted by what names it
//! (changes, roots and other nodes). A version therefore costs the nodes it changed; a node nothing reaches any more
//! goes, with what it alone named.
//!
//! `C | id -> count | encoding`.

use std::rc::Rc;
use std::sync::Arc;

use st_core_value::tree::{self, Id, Kid, Memo, Node};

use super::codec::{Enc, Sink, W, corrupt};
use super::disk::{Cacheable, Keys, Staging};
use super::keys;
use super::tx::{Decoded, Tx, entry};
use crate::interface::*;
use crate::rules;

/// A value as a change keeps it: its root node's encoding, and, while it was just made, the nodes below it.
#[derive(Clone)]
pub struct Tree {
    pub enc: Arc<[u8]>,
    kids: Rc<Vec<(Id, Kid)>>,
}

impl PartialEq for Tree {
    fn eq(&self, o: &Tree) -> bool {
        self.enc == o.enc
    }
}

impl std::fmt::Debug for Tree {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "tree({} bytes)", self.enc.len())
    }
}

impl Tree {
    /// A tree read back from where it was kept: its nodes are stored.
    pub fn stored(enc: &[u8]) -> Tree {
        Tree {
            enc: enc.into(),
            kids: Rc::new(Vec::new()),
        }
    }

    /// The blobs and holds its root names itself; those below it are counted by their nodes.
    pub fn kept(&self, out: &mut impl FnMut(Kept)) {
        if let Some(v) = tree::shallow(&self.enc) {
            rules::kept_in(&v, out);
        }
    }

    fn names(&self) -> Result<Vec<Id>> {
        tree::names(&self.enc).ok_or_else(|| corrupt("a value's root node"))
    }
}

/// Where a value's subtrees are, which names it among the values one operation read back.
pub(super) fn ptr_of(v: &Value) -> Option<usize> {
    match v {
        Value::Str(s) => Some(s.as_ptr() as usize),
        Value::Bytes(b) => Some(b.as_ptr() as usize),
        Value::List(l) => Some(l.as_ptr() as usize),
        Value::Map(m) => Some(Arc::as_ptr(m) as usize),
        _ => None,
    }
}

/// The ids of the values the operation read back, as encoding asks them.
pub(super) struct Ids<'a>(pub Decoded<'a>);

impl Memo for Ids<'_> {
    fn id_of(&self, v: &Value) -> Option<Id> {
        let ids = self.0.ids.borrow();
        let held = ids.get(&ptr_of(v)?)?;
        (ptr_of(&held.1) == ptr_of(v)).then_some(held.0)
    }
}

/// A content node's encoding as the cache keeps it.
pub struct Encoded(Box<[u8]>);

impl Cacheable for Encoded {
    fn heap(&self) -> usize {
        self.0.len()
    }
}

fn node_entry(id: &Id) -> Vec<u8> {
    let mut k = vec![entry::NODE];
    k.extend_from_slice(id);
    k
}

/// Notes `id` as the content id of `v`, read back from a node of `len` bytes, for the rest of the operation. Only a
/// node an encoding of the value makes a node of its own is noted (a root, such as an argument's, can be shorter):
/// an encoding naming it by id where it would hold it inline would not be the value's own.
fn note_id(d: Decoded, id: Id, v: &Value, len: usize) {
    let bound = match v {
        Value::Str(_) | Value::Bytes(_) => tree::LEAF_BYTES,
        _ => tree::ID_LEN,
    };
    if len > bound
        && let Some(p) = ptr_of(v)
    {
        d.ids.borrow_mut().insert(p, (id, v.clone()));
    }
}

/// A node's entry: the count of what names it, and its encoding.
struct Counted<'a>(u64, &'a [u8]);

impl Enc for Counted<'_> {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        w.raw(&self.0.to_be_bytes()).raw(self.1);
    }
}

fn node_key(id: &Id) -> Vec<u8> {
    keys::K::t(keys::CONTENT).b(id).k()
}

/// Reads nodes from the keyspace, or from `extra` first (a record's own).
struct Fetcher<'t, 'a, K: Keys> {
    tx: &'t Tx<'a, K>,
    extra: Option<&'t std::collections::HashMap<Id, Arc<[u8]>>>,
}

impl<K: Keys> tree::Fetch for Fetcher<'_, '_, K> {
    type Err = Error;

    fn value(&mut self, id: &Id) -> Result<Value> {
        let enc = self.node(id)?;
        let v = tree::decode(&enc, self)?;
        note_id(self.tx.decoded(), *id, &v, enc.len());
        Ok(v)
    }

    fn node(&mut self, id: &Id) -> Result<Arc<[u8]>> {
        if let Some(e) = self.extra.and_then(|x| x.get(id)) {
            return Ok(e.clone());
        }
        let key = node_entry(id);
        let base = self.tx.base();
        if let Some(e) = base.cached::<Encoded>(&key) {
            return Ok(Arc::from(&e.0[..]));
        }
        let enc = self
            .tx
            .get_with(&node_key(id), |b| b.map(|b| Box::<[u8]>::from(&b[8..])))?
            .ok_or_else(|| corrupt("a value's node is missing"))?;
        let out = Arc::from(&enc[..]);
        base.cache(&key, Encoded(enc));
        Ok(out)
    }

    fn bad(&self, what: &str) -> Error {
        corrupt(what)
    }
}

impl Tree {
    /// `v`'s tree, its nodes encoded where the cache doesn't know their ids.
    pub fn of(v: &Value, decoded: Decoded) -> Tree {
        let Node { encoding, kids } = tree::encode(v.clone(), &Ids(decoded));
        Tree {
            enc: encoding.into(),
            kids: Rc::new(kids),
        }
    }

    /// The content id of its root.
    pub fn id(&self) -> Id {
        tree::id(&self.enc)
    }
}

impl<K: Keys> Tx<'_, K> {
    pub fn tree(&self, v: &Value) -> Tree {
        let Node { encoding, kids } = tree::encode(v.clone(), &Ids(self.decoded()));
        Tree {
            enc: encoding.into(),
            kids: Rc::new(kids),
        }
    }

    pub fn load(&self, t: &Tree) -> Result<Value> {
        self.load_enc(&t.enc, None)
    }

    /// The value of the stored node `id`.
    pub fn load_id(&self, id: &Id) -> Result<Value> {
        tree::Fetch::value(&mut Fetcher { tx: self, extra: None }, id)
    }

    /// The value of a root node `enc`, its nodes read from `extra` first.
    pub fn load_enc(&self, enc: &[u8], extra: Option<&std::collections::HashMap<Id, Arc<[u8]>>>) -> Result<Value> {
        tree::decode(enc, &mut Fetcher { tx: self, extra })
    }

    /// The root encoding of `t`, with every node below it that `stored` says the keyspace lacks, for a record that
    /// must read without what the write stored.
    pub fn portable_tree(
        &self,
        t: &Tree,
        nodes: &mut std::collections::BTreeMap<Id, Vec<u8>>,
        stored: &dyn Fn(&Id) -> Result<bool>,
    ) -> Result<Vec<u8>> {
        let mut todo: Vec<(Id, Kid)> = (*t.kids).clone();
        while let Some((id, kid)) = todo.pop() {
            if nodes.contains_key(&id) || stored(&id)? {
                continue;
            }
            let n = kid.node(&Ids(self.decoded()));
            nodes.insert(id, n.encoding);
            todo.extend(n.kids);
        }
        Ok(t.enc.to_vec())
    }
}

impl<K: Keys> Tx<'_, K> {
    /// Whether the keyspace holds the node `id`.
    pub fn stored(&self, id: &Id) -> Result<bool> {
        self.get_with(&node_key(id), |b| b.is_some())
    }

    /// Whether the keyspace held the node `id` before this write.
    pub fn stored_before(&self, id: &Id) -> Result<bool>
    where
        K: Staging,
    {
        self.base()
            .before(&node_key(id), |b| b.is_some())
            .map_err(super::tx::storage)
    }

    pub fn content_counts_hold(&self) -> Result<bool> {
        let mut want: std::collections::HashMap<Id, u64> = std::collections::HashMap::new();
        let mut have: std::collections::HashMap<Id, u64> = std::collections::HashMap::new();
        let (s, e) = keys::table(keys::CHG);
        for (_, v) in self.scan(&s, &e, usize::MAX, false)? {
            let r = super::cells::Rec::decode_stored(&v)?;
            for t in r.trees() {
                for id in t.names()? {
                    *want.entry(id).or_default() += 1;
                }
            }
            if let Some(a) = r.arg() {
                *want.entry(*a).or_default() += 1;
            }
        }
        let (s, e) = keys::table(keys::CV);
        for (_, v) in self.scan(&s, &e, usize::MAX, false)? {
            for t in super::cells::Cell::decode_stored(&v)?.trees() {
                for id in t.names()? {
                    *want.entry(id).or_default() += 1;
                }
            }
        }
        let (s, e) = keys::table(keys::CONTENT);
        for (k, v) in self.scan(&s, &e, usize::MAX, false)? {
            let id: Id = k[1..].try_into().map_err(|_| corrupt("a node's id"))?;
            have.insert(id, u64::from_be_bytes(v[..8].try_into().unwrap()));
            for c in tree::names(&v[8..]).ok_or_else(|| corrupt("a node"))? {
                *want.entry(c).or_default() += 1;
            }
        }
        Ok(want == have)
    }
}

impl<K: Staging> Tx<'_, K> {
    /// Counts a root's naming of the nodes below it, storing those not stored.
    pub fn link_tree(&mut self, t: &Tree) -> Result<()> {
        for id in t.names()? {
            let kid = t.kids.iter().find(|k| k.0 == id).map(|k| &k.1);
            self.link_node(id, kid)?;
        }
        Ok(())
    }

    /// Stores `t`'s root as a node, counting this naming of it.
    pub fn link_root(&mut self, t: &Tree) -> Result<()> {
        let root = Kid::Made(Node {
            encoding: t.enc.to_vec(),
            kids: (*t.kids).clone(),
        });
        self.link_node(t.id(), Some(&root))
    }

    /// Takes a root's naming of its nodes away.
    pub fn unlink_tree(&mut self, t: &Tree) -> Result<()> {
        for id in t.names()? {
            self.unlink_node(id)?;
        }
        Ok(())
    }

    /// Notes, the first time a frame's stretch of the write touches the node `id`, whether it was stored.
    fn note_touch(&mut self, id: Id, stored: bool) {
        if let Some(t) = &mut self.touched {
            t.entry(id).or_insert(stored);
        }
    }

    fn link_node(&mut self, id: Id, kid: Option<&Kid>) -> Result<()> {
        let key = node_key(&id);
        let got = self.get(&key)?;
        self.note_touch(id, got.is_some());
        if let Some(mut b) = got {
            let n = u64::from_be_bytes(b[..8].try_into().unwrap()) + 1;
            b[..8].copy_from_slice(&n.to_be_bytes());
            self.put(key, &b);
            return Ok(());
        }
        let made;
        let node = match kid {
            Some(Kid::Made(n)) => n,
            Some(Kid::Known(v)) => {
                made = tree::encode(v.clone(), &Ids(self.decoded()));
                &made
            }
            None => return Err(corrupt("a value names a node that isn't stored")),
        };
        self.put_enc(key, &Counted(1, &node.encoding));
        if let Some(v) = tree::shallow(&node.encoding) {
            let mut named = Vec::new();
            rules::kept_in(&v, &mut |k| named.push(k));
            for k in named {
                self.keep_count(k, 1)?;
            }
        }
        for (cid, ck) in &node.kids {
            self.link_node(*cid, Some(ck))?;
        }
        Ok(())
    }

    pub fn unlink_node(&mut self, id: Id) -> Result<()> {
        let key = node_key(&id);
        let Some(mut b) = self.get(&key)? else {
            return Err(corrupt("a value names a node that isn't stored"));
        };
        self.note_touch(id, true);
        let n = u64::from_be_bytes(b[..8].try_into().unwrap());
        if n > 1 {
            b[..8].copy_from_slice(&(n - 1).to_be_bytes());
            self.put(key, &b);
            return Ok(());
        }
        self.del(key);
        let enc = &b[8..];
        if let Some(v) = tree::shallow(enc) {
            let mut named = Vec::new();
            rules::kept_in(&v, &mut |k| named.push(k));
            for k in named {
                self.keep_count(k, -1)?;
            }
        }
        for cid in tree::names(enc).ok_or_else(|| corrupt("a value's node"))? {
            self.unlink_node(cid)?;
        }
        Ok(())
    }
}
