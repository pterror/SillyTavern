//! Bytes for what the store keeps: values in an encoding whose byte order is key order ([`rules::key_cmp`]), so one
//! encoding serves stored values and index keys, and compact encodings of the store's own records.
//!
//! [`rules::key_cmp`]: crate::rules::key_cmp

use std::collections::BTreeMap;
use std::sync::Arc;

use crate::interface::*;

pub fn corrupt(what: &str) -> Error {
    Error::Storage(format!("the store's storage is damaged: {what}"))
}

pub type Dec<T> = std::result::Result<T, Error>;

/// The kind bytes of the encoding whose byte order is key order: values of different kinds sort in this order.
const NIL: u8 = 1;
const BOOL: u8 = 2;
const NUM: u8 = 3;
const STR: u8 = 4;
const BYTES: u8 = 5;
const LIST: u8 = 6;
const MAP: u8 = 7;
const REF: u8 = 8;
/// Ends a list or map: lower than every kind, so a shorter list sorts first.
const END: u8 = 0;
/// Starts each entry of a map, so an entry sorts after the end.
const ENTRY: u8 = 1;

/// Where an encoding goes: a buffer, its length counted, or the bytes the stage keeps it in.
pub trait Sink {
    fn put(&mut self, b: &[u8]);
    fn byte(&mut self, b: u8) {
        self.put(&[b]);
    }
}

impl Sink for Vec<u8> {
    #[inline]
    fn put(&mut self, b: &[u8]) {
        self.extend_from_slice(b);
    }
    #[inline]
    fn byte(&mut self, b: u8) {
        self.push(b);
    }
}

/// Counts what an encoding writes.
pub struct Count(pub usize);

impl Sink for Count {
    #[inline]
    fn put(&mut self, b: &[u8]) {
        self.0 += b.len();
    }
    #[inline]
    fn byte(&mut self, _: u8) {
        self.0 += 1;
    }
}

/// Writes an encoding into bytes as long as [`Count`] made it.
pub struct Fill<'a>(pub &'a mut [u8], pub usize);

impl Sink for Fill<'_> {
    #[inline]
    fn put(&mut self, b: &[u8]) {
        self.0[self.1..self.1 + b.len()].copy_from_slice(b);
        self.1 += b.len();
    }
    #[inline]
    fn byte(&mut self, b: u8) {
        self.0[self.1] = b;
        self.1 += 1;
    }
}

/// What the store writes as one value of the keyspace, encoded where the stage keeps it.
pub trait Enc {
    fn enc<S: Sink>(&self, w: &mut W<S>);

    fn len(&self) -> usize {
        let mut w = W(Count(0));
        self.enc(&mut w);
        w.0.0
    }

    fn to_vec(&self) -> Vec<u8> {
        let mut w = W::new();
        self.enc(&mut w);
        w.done()
    }
}

/// Bytes with every 0 written as `0 255`, then `0 0`: order-preserving and prefix-free.
pub fn put_esc<S: Sink>(out: &mut S, b: &[u8]) {
    let mut from = 0;
    for (i, &x) in b.iter().enumerate() {
        if x == 0 {
            out.put(&b[from..=i]);
            out.byte(255);
            from = i + 1;
        }
    }
    out.put(&b[from..]);
    out.put(&[0, 0]);
}

pub fn get_esc(b: &[u8], at: &mut usize) -> Dec<Vec<u8>> {
    let mut out = Vec::new();
    loop {
        let x = *b.get(*at).ok_or_else(|| corrupt("escaped bytes run out"))?;
        *at += 1;
        if x != 0 {
            out.push(x);
            continue;
        }
        match b.get(*at) {
            Some(255) => {
                out.push(0);
                *at += 1;
            }
            Some(0) => {
                *at += 1;
                return Ok(out);
            }
            _ => return Err(corrupt("escaped bytes")),
        }
    }
}

/// How long the escaped bytes `b` starts with are, their end included.
pub fn esc_len(b: &[u8]) -> Option<usize> {
    let mut at = 0;
    loop {
        let x = *b.get(at)?;
        at += 1;
        if x == 0 {
            match *b.get(at)? {
                0 => return Some(at + 1),
                255 => at += 1,
                _ => return None,
            }
        }
    }
}

fn num_bits(n: f64) -> u64 {
    let b = n.to_bits();
    if b >> 63 == 1 { !b } else { b ^ (1 << 63) }
}

fn bits_num(b: u64) -> f64 {
    f64::from_bits(if b >> 63 == 1 { b ^ (1 << 63) } else { !b })
}

/// A value in key order: by kind, then numbers by IEEE total order, text and bytes by bytes, lists and maps element
/// by element, shorter first.
pub fn put_value<S: Sink>(out: &mut S, v: &Value) {
    match v {
        Value::Nil => out.byte(NIL),
        Value::Bool(b) => out.put(&[BOOL, *b as u8]),
        Value::Num(n) => {
            out.byte(NUM);
            out.put(&num_bits(*n).to_be_bytes());
        }
        Value::Str(s) => {
            out.byte(STR);
            put_esc(out, s.as_bytes());
        }
        Value::Bytes(b) => {
            out.byte(BYTES);
            put_esc(out, b);
        }
        Value::List(l) => {
            out.byte(LIST);
            for x in l.iter() {
                put_value(out, x);
            }
            out.byte(END);
        }
        Value::Map(m) => {
            out.byte(MAP);
            for (k, x) in m.iter() {
                out.byte(ENTRY);
                put_esc(out, k.as_bytes());
                put_value(out, x);
            }
            out.byte(END);
        }
        Value::Ref(r) => {
            out.byte(REF);
            out.put(&r.id().to_be_bytes());
        }
    }
}

pub fn value_bytes(v: &Value) -> Vec<u8> {
    let mut out = Vec::new();
    put_value(&mut out, v);
    out
}

/// The bytes every list starting with `items` begins with.
pub fn list_prefix(items: &[Value]) -> Vec<u8> {
    let mut out = vec![LIST];
    for x in items {
        put_value(&mut out, x);
    }
    out
}

pub fn get_value(b: &[u8], at: &mut usize) -> Dec<Value> {
    let tag = *b.get(*at).ok_or_else(|| corrupt("a value runs out"))?;
    *at += 1;
    Ok(match tag {
        NIL => Value::Nil,
        BOOL => {
            let x = *b.get(*at).ok_or_else(|| corrupt("a boolean"))?;
            *at += 1;
            Value::Bool(x != 0)
        }
        NUM => Value::Num(bits_num(get_u64(b, at)?)),
        STR => {
            let s = get_esc(b, at)?;
            Value::Str(String::from_utf8(s).map_err(|_| corrupt("text"))?.into())
        }
        BYTES => Value::Bytes(get_esc(b, at)?.into()),
        LIST => {
            let mut l = Vec::new();
            while *b.get(*at).ok_or_else(|| corrupt("a list"))? != END {
                l.push(get_value(b, at)?);
            }
            *at += 1;
            Value::List(l.into())
        }
        MAP => {
            let mut m = BTreeMap::new();
            loop {
                match *b.get(*at).ok_or_else(|| corrupt("a map"))? {
                    END => break,
                    ENTRY => {
                        *at += 1;
                        let k = String::from_utf8(get_esc(b, at)?).map_err(|_| corrupt("a key"))?;
                        let v = get_value(b, at)?;
                        m.insert(Arc::from(k), v);
                    }
                    _ => return Err(corrupt("a map entry")),
                }
            }
            *at += 1;
            Value::Map(Arc::new(m))
        }
        _ => return Err(corrupt("a value's kind")),
    })
}

pub fn value_of(b: &[u8]) -> Dec<Value> {
    let mut at = 0;
    get_value(b, &mut at)
}

/// The first key above every key that starts with `prefix`.
pub fn prefix_end(prefix: &[u8]) -> Vec<u8> {
    let mut end = prefix.to_vec();
    while let Some(last) = end.pop() {
        if last < 255 {
            end.push(last + 1);
            return end;
        }
    }
    vec![255; prefix.len() + 1]
}

/// The bytes of an order's keys: each in key order, complemented where it goes down. Each encoding is prefix-free, so
/// complementing reverses its order.
pub fn sort_key(keys: &[Value], desc: &[bool]) -> Vec<u8> {
    let mut out = Vec::new();
    for (k, d) in keys.iter().zip(desc) {
        let at = out.len();
        put_value(&mut out, k);
        if *d {
            for b in &mut out[at..] {
                *b = !*b;
            }
        }
    }
    out
}

/// The keys [`sort_key`] encoded.
pub fn sort_keys_of(b: &[u8], desc: &[bool]) -> Dec<Vec<Value>> {
    let mut out = Vec::new();
    let mut at = 0;
    for d in desc {
        let rest: Vec<u8> = if *d { b[at..].iter().map(|x| !x).collect() } else { b[at..].to_vec() };
        let mut p = 0;
        out.push(get_value(&rest, &mut p)?);
        at += p;
    }
    Ok(out)
}

pub fn put_u64(out: &mut Vec<u8>, v: u64) {
    out.extend_from_slice(&v.to_be_bytes());
}

pub fn get_u64(b: &[u8], at: &mut usize) -> Dec<u64> {
    let s = b.get(*at..*at + 8).ok_or_else(|| corrupt("a number runs out"))?;
    *at += 8;
    Ok(u64::from_be_bytes(s.try_into().unwrap()))
}

/// `v` as a varint, alone.
pub fn var_bytes(v: u64) -> Vec<u8> {
    let mut w = W::new();
    w.var(v);
    w.0
}

/// The varint that is the whole of `b`.
pub fn var_of(b: &[u8]) -> Dec<u64> {
    let mut r = R::new(b);
    let v = r.var()?;
    if !r.end() {
        return Err(corrupt("a number runs on"));
    }
    Ok(v)
}

/// A count the engine folded: a zigzag varint.
pub fn counter_of(b: &[u8]) -> Dec<i64> {
    let mut r = R::new(b);
    let v = r.var()?;
    if !r.end() {
        return Err(corrupt("a count"));
    }
    Ok(((v >> 1) as i64) ^ -((v & 1) as i64))
}

pub fn u64_of(b: &[u8]) -> Dec<u64> {
    get_u64(b, &mut 0)
}

/// Writes the compact encodings of the store's records.
#[derive(Default)]
pub struct W<S: Sink = Vec<u8>>(pub S);

impl W {
    pub fn new() -> W {
        W(Vec::new())
    }

    pub fn done(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.0)
    }
}

impl<S: Sink> W<S> {
    pub fn var(&mut self, mut v: u64) -> &mut Self {
        while v >= 0x80 {
            self.0.byte((v as u8) | 0x80);
            v >>= 7;
        }
        self.0.byte(v as u8);
        self
    }

    pub fn byte(&mut self, b: u8) -> &mut Self {
        self.0.byte(b);
        self
    }

    /// Bytes as they are, with no length: for the last field of an encoding, or one of a known length.
    pub fn raw(&mut self, b: &[u8]) -> &mut Self {
        self.0.put(b);
        self
    }

    pub fn bytes(&mut self, b: &[u8]) -> &mut Self {
        self.var(b.len() as u64);
        self.0.put(b);
        self
    }

    pub fn name(&mut self, n: &str) -> &mut Self {
        self.bytes(n.as_bytes())
    }

    pub fn value(&mut self, v: &Value) -> &mut Self {
        put_value(&mut self.0, v);
        self
    }

    pub fn path(&mut self, p: &[Name]) -> &mut Self {
        self.var(p.len() as u64);
        for k in p {
            self.name(k);
        }
        self
    }

    pub fn opt(&mut self, v: Option<u64>) -> &mut Self {
        match v {
            None => self.byte(0),
            Some(x) => self.byte(1).var(x),
        }
    }
}

/// Reads what [`W`] wrote.
pub struct R<'a> {
    pub b: &'a [u8],
    pub at: usize,
}

impl<'a> R<'a> {
    pub fn new(b: &'a [u8]) -> R<'a> {
        R { b, at: 0 }
    }

    pub fn var(&mut self) -> Dec<u64> {
        let mut v = 0u64;
        let mut shift = 0;
        loop {
            let x = *self.b.get(self.at).ok_or_else(|| corrupt("a number runs out"))?;
            self.at += 1;
            if shift > 63 {
                return Err(corrupt("a number"));
            }
            v |= u64::from(x & 0x7f) << shift;
            if x < 0x80 {
                return Ok(v);
            }
            shift += 7;
        }
    }

    pub fn byte(&mut self) -> Dec<u8> {
        let x = *self.b.get(self.at).ok_or_else(|| corrupt("a byte runs out"))?;
        self.at += 1;
        Ok(x)
    }

    pub fn bytes(&mut self) -> Dec<&'a [u8]> {
        let n = self.var()? as usize;
        let s = self
            .b
            .get(self.at..self.at + n)
            .ok_or_else(|| corrupt("bytes run out"))?;
        self.at += n;
        Ok(s)
    }

    pub fn name(&mut self) -> Dec<Name> {
        Ok(std::str::from_utf8(self.bytes()?)
            .map_err(|_| corrupt("a name"))?
            .into())
    }

    pub fn value(&mut self) -> Dec<Value> {
        get_value(self.b, &mut self.at)
    }

    pub fn path(&mut self) -> Dec<Path> {
        let n = self.var()?;
        (0..n).map(|_| self.name()).collect()
    }

    pub fn opt(&mut self) -> Dec<Option<u64>> {
        Ok(match self.byte()? {
            0 => None,
            _ => Some(self.var()?),
        })
    }

    pub fn end(&self) -> bool {
        self.at >= self.b.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rules::key_cmp;

    fn vals() -> Vec<Value> {
        vec![
            Value::Nil,
            Value::Bool(false),
            Value::Bool(true),
            Value::Num(-1.5),
            Value::Num(-0.0),
            Value::Num(0.0),
            Value::Num(3.0),
            Value::Num(f64::INFINITY),
            Value::str(""),
            Value::str("a"),
            Value::str("a\0"),
            Value::str("ab"),
            Value::Bytes(vec![0u8, 1].into()),
            Value::list(vec![]),
            Value::list(vec![Value::Num(1.0)]),
            Value::list(vec![Value::Num(1.0), Value::Nil]),
            Value::list(vec![Value::Num(2.0)]),
            Value::map([]),
            Value::map([("a", Value::Num(1.0))]),
            Value::map([("a", Value::Num(1.0)), ("b", Value::Nil)]),
            Value::map([("b", Value::Nil)]),
        ]
    }

    #[test]
    fn bytes_sort_as_keys_do_and_read_back() {
        let vs = vals();
        for a in &vs {
            assert_eq!(value_of(&value_bytes(a)).unwrap(), *a);
            for b in &vs {
                assert_eq!(value_bytes(a).cmp(&value_bytes(b)), key_cmp(a, b), "{a:?} {b:?}");
            }
        }
    }

    #[test]
    fn a_descending_key_sorts_the_other_way() {
        let vs = vals();
        for a in &vs {
            for b in &vs {
                let x = sort_key(std::slice::from_ref(a), &[true]);
                let y = sort_key(std::slice::from_ref(b), &[true]);
                assert_eq!(x.cmp(&y), key_cmp(a, b).reverse(), "{a:?} {b:?}");
            }
        }
    }
}
