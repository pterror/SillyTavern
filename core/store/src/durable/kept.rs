//! Blobs and holds. Each keeps a count of the kept values naming it (every result and argument of a change in
//! history, and for blobs every hold's data), so collecting checks only what a step left unnamed and what the
//! clock passed. A blob's bytes are in one place, the record that first put them; its entry holds its lease and
//! where that record is.

use super::codec::{Enc, R, Sink, W, corrupt, u64_of};
use super::disk::{Keys, RecordAt, Staging};
use super::keys;
use super::tx::{Holder, Tx};
use crate::interface::*;
use crate::rules;

pub struct BlobRec {
    pub until: Time,
    /// The record holding its bytes, of no position, and the record's length.
    pub at: RecordAt,
    pub len: u64,
}

#[derive(Clone)]
pub struct HoldRec {
    pub kind: Name,
    pub data: Value,
    pub until: Time,
    pub released: bool,
}

impl HoldRec {
    fn write<S: Sink>(&self, w: &mut W<S>) {
        w.name(&self.kind)
            .value(&self.data)
            .var(self.until.0)
            .byte(self.released as u8);
    }

    fn decode(b: &[u8]) -> Result<HoldRec> {
        let mut r = R::new(b);
        Ok(HoldRec {
            kind: r.name()?,
            data: r.value()?,
            until: Time(r.var()?),
            released: r.byte()? != 0,
        })
    }
}

impl Enc for HoldRec {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        self.write(w);
    }
}

impl Enc for BlobRec {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        w.var(self.until.0).var(self.at.pos).var(u64::from(self.at.nth)).var(self.len);
    }
}

fn count_key(k: Kept) -> Vec<u8> {
    match k {
        Kept::Blob(h) => keys::blobref(&h),
        Kept::Hold(h) => keys::holdref(h),
    }
}

impl<K: Keys> Tx<'_, K> {
    pub fn keep_count(&mut self, k: Kept, delta: i64) -> Result<()>
    where
        K: Staging,
    {
        let key = count_key(k);
        let n = match self.get(&key)? {
            Some(b) => u64_of(&b)? as i64,
            None => 0,
        } + delta;
        if n < 0 {
            return Err(corrupt("a kept count below zero"));
        }
        if n == 0 {
            self.del(key);
            self.unkept.push(k);
        } else {
            self.put(key, &(n as u64).to_be_bytes());
        }
        Ok(())
    }

    fn named(&self, k: Kept) -> Result<bool> {
        self.has(&count_key(k))
    }

    pub fn blob_rec(&self, h: &Hash) -> Result<Option<BlobRec>> {
        let Some(b) = self.get(&keys::blob(h))? else {
            return Ok(None);
        };
        let mut r = R::new(&b);
        let until = Time(r.var()?);
        let pos = r.var()?;
        let nth = u32::try_from(r.var()?).map_err(|_| corrupt("a blob's record"))?;
        Ok(Some(BlobRec {
            until,
            at: RecordAt { pos, nth },
            len: r.var()?,
        }))
    }

    /// A blob's bytes, from the record holding them.
    pub fn blob_bytes(&self, h: &Hash) -> Result<Option<Vec<u8>>> {
        let Some(b) = self.blob_rec(h)? else {
            return Ok(None);
        };
        let rec = self.base().read_held(b.at).map_err(super::tx::storage)?;
        let rec = rec.ok_or_else(|| corrupt("a blob's record is missing"))?;
        match super::ops::read_at(&rec)? {
            super::ops::At::Op(super::ops::Op::Blob { bytes, .. }, _) => Ok(Some(bytes)),
            _ => Err(corrupt("a blob's record holds no blob")),
        }
    }

    fn put_blob_rec(&mut self, h: &Hash, b: &BlobRec)
    where
        K: Staging,
    {
        self.put_enc(keys::blob(h), b);
        self.put(keys::blobuntil(b.until, h), &[]);
    }

    /// Keeps the blob `h`, whose bytes the record being written holds, until `until`.
    pub fn put_blob(&mut self, h: Hash, until: Time) -> Result<Hash>
    where
        K: Staging,
    {
        match self.blob_rec(&h)? {
            Some(mut b) => {
                if until > b.until {
                    self.del(keys::blobuntil(b.until, &h));
                    b.until = until;
                    self.put_blob_rec(&h, &b);
                }
            }
            None => {
                let at = self.own_record();
                self.put_blob_rec(&h, &BlobRec { until, at, len: 0 });
                self.hold(Holder::Blob(h));
            }
        }
        self.unkept.push(Kept::Blob(h));
        Ok(h)
    }

    /// Gives the blob whose bytes this write's record at `at` holds that record's length; whether it is kept.
    pub fn blob_len(&mut self, h: &Hash, at: RecordAt, len: u64) -> Result<bool>
    where
        K: Staging,
    {
        match self.blob_rec(h)? {
            Some(mut b) if b.at == at => {
                b.len = len;
                self.put_enc(keys::blob(h), &b);
                Ok(true)
            }
            _ => Ok(false),
        }
    }

    pub fn hold_rec(&self, h: HoldId) -> Result<Option<HoldRec>> {
        self.get(&keys::hold(h))?.map(|b| HoldRec::decode(&b)).transpose()
    }

    fn put_hold_rec(&mut self, h: HoldId, r: &HoldRec)
    where
        K: Staging,
    {
        self.put_enc(keys::hold(h), r);
    }

    pub fn new_hold(&mut self, h: HoldId, kind: &str, data: Value, until: Time) -> Result<()>
    where
        K: Staging,
    {
        let mut named = Vec::new();
        rules::kept_in(&data, &mut |k| {
            if let Kept::Blob(_) = k {
                named.push(k)
            }
        });
        for k in named {
            self.keep_count(k, 1)?;
        }
        let r = HoldRec {
            kind: kind.into(),
            data,
            until,
            released: false,
        };
        self.put_hold_rec(h, &r);
        self.put(keys::holduntil(until, h), &[]);
        self.unkept.push(Kept::Hold(h));
        Ok(())
    }

    pub fn keep_until(&mut self, what: Kept, until: Time, components: &Option<Vec<Name>>) -> Result<()>
    where
        K: Staging,
    {
        match what {
            Kept::Blob(h) => {
                if let Some(mut b) = self.blob_rec(&h)?
                    && until > b.until
                {
                    self.del(keys::blobuntil(b.until, &h));
                    b.until = until;
                    self.put_blob_rec(&h, &b);
                }
            }
            Kept::Hold(h) => {
                if let Some(mut x) = self.hold_rec(h)?
                    && !x.released
                    && rules::covers(components, &x.kind)
                    && until > x.until
                {
                    self.del(keys::holduntil(x.until, h));
                    x.until = until;
                    self.put(keys::holduntil(until, h), &[]);
                    self.put_hold_rec(h, &x);
                }
            }
        }
        Ok(())
    }

    /// Takes a released hold off its kind's list, and out of the store.
    pub fn remove_hold(&mut self, kind: &str, h: HoldId) -> Result<bool>
    where
        K: Staging,
    {
        let Some(x) = self.hold_rec(h)? else { return Ok(false) };
        if !x.released || &*x.kind != kind {
            return Ok(false);
        }
        let mut named = Vec::new();
        rules::kept_in(&x.data, &mut |k| {
            if let Kept::Blob(_) = k {
                named.push(k)
            }
        });
        for k in named {
            self.keep_count(k, -1)?;
        }
        self.del(keys::hold(h));
        self.del(keys::holduntil(x.until, h));
        self.del(keys::holdrel(kind, h));
        self.collect()?;
        Ok(true)
    }

    pub fn releases(&self, kind: &str) -> Result<Vec<(HoldId, Value)>> {
        let mut out = Vec::new();
        for (k, _) in self.all(&keys::holdrels(kind))? {
            let h = HoldId(u64_of(&k[k.len() - 8..])?);
            if let Some(x) = self.hold_rec(h)? {
                out.push((h, x.data));
            }
        }
        Ok(out)
    }

    /// Queues for collecting what has a lease that ended after `from` and by `to`.
    pub fn passed(&mut self, from: Time, to: Time) -> Result<()> {
        let (lo, hi) = (from.0.saturating_add(1), to.0.saturating_add(1));
        let range = |tag| (keys::K::t(tag).u(lo).k(), keys::K::t(tag).u(hi).k());
        let (s, e) = range(keys::BLOBUNTIL);
        for (k, _) in self.scan(&s, &e, usize::MAX, false)? {
            let h: [u8; 32] = k[9..41].try_into().map_err(|_| corrupt("a blob's hash"))?;
            self.unkept.push(Kept::Blob(Hash(h)));
        }
        let (s, e) = range(keys::HOLDUNTIL);
        for (k, _) in self.scan(&s, &e, usize::MAX, false)? {
            self.unkept.push(Kept::Hold(HoldId(u64_of(&k[9..17])?)));
        }
        Ok(())
    }

    /// Deletes blobs nothing keeps, and puts holds nothing keeps on their kind's release list, of those a step left
    /// unnamed or whose lease passed.
    pub fn collect(&mut self) -> Result<()>
    where
        K: Staging,
    {
        let now = self.meta.now;
        let mut todo = std::mem::take(&mut self.unkept);
        todo.sort_by_key(|k| match k {
            Kept::Blob(h) => (0, h.0.to_vec()),
            Kept::Hold(h) => (1, h.0.to_be_bytes().to_vec()),
        });
        todo.dedup();
        for k in todo {
            if self.named(k)? {
                continue;
            }
            match k {
                Kept::Hold(h) => {
                    if let Some(mut x) = self.hold_rec(h)?
                        && !x.released
                        && x.until <= now
                    {
                        x.released = true;
                        self.put(keys::holdrel(&x.kind, h), &[]);
                        self.put_hold_rec(h, &x);
                    }
                }
                Kept::Blob(h) => {
                    if let Some(b) = self.blob_rec(&h)?
                        && b.until <= now
                    {
                        self.del(keys::blob(&h));
                        self.del(keys::blobuntil(b.until, &h));
                        self.base_mut().release_held(b.at, b.len);
                    }
                }
            }
        }
        Ok(())
    }
}
