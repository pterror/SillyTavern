//! The encoding of requests and answers, matched by `wire.js`. All numbers are little-endian.
//!
//! A value is one tag byte and its content: `NUMBER` f64; `BIGINT` u64; `ASCII`, `TEXT` (UTF-8), `BYTES` u32 length and
//! that many bytes; `LIST` u32 count and the values; `BIGINTS` u32 count and that many u64; `RECORD` u32 count and,
//! per property, its name's u16 number and the value. Names are numbered from 0 as they first appear in the block;
//! there the number is followed by a u16 length and the name.
//!
//! A request is f64 ticket, f64 snapshot, u32 store, u32 flags, then values: the operation's name and its arguments.
//! An answer is f64 ticket, u32 length of the value, u32 status, then the value.

use super::args::{Result, invalid};
use crate::store::chat_query::Js;

pub const NULL: u8 = 0;
pub const UNDEFINED: u8 = 1;
pub const FALSE: u8 = 2;
pub const TRUE: u8 = 3;
pub const NUMBER: u8 = 4;
pub const BIGINT: u8 = 5;
/// A bigint that isn't in 0..2^64; no content.
pub const BIGINT_OUT_OF_RANGE: u8 = 6;
pub const ASCII: u8 = 7;
pub const TEXT: u8 = 8;
pub const BYTES: u8 = 9;
pub const LIST: u8 = 10;
pub const BIGINTS: u8 = 11;
pub const RECORD: u8 = 12;

pub const REQUEST_HEAD: usize = 24;
pub const ANSWER_HEAD: usize = 16;

/// Deepest nesting of a request's values.
const DEPTH: usize = 32;

#[derive(Debug)]
pub enum Arg<'a> {
    Undefined,
    Null,
    Bool(bool),
    Num(f64),
    Big(u64),
    BigOutOfRange,
    Text(&'a str),
    Bytes(&'a [u8]),
    List(Vec<Arg<'a>>),
    Obj(Obj<'a>),
}

impl Arg<'_> {
    pub fn kind(&self) -> &'static str {
        match self {
            Arg::Undefined => "undefined",
            Arg::Null => "null",
            Arg::Bool(_) => "a boolean",
            Arg::Num(_) => "a number",
            Arg::Big(_) | Arg::BigOutOfRange => "a BigInt",
            Arg::Text(_) => "a string",
            Arg::Bytes(_) => "bytes",
            Arg::List(_) => "a list",
            Arg::Obj(_) => "an object",
        }
    }
}

/// Properties in the order JavaScript lists them, those with the value undefined too.
#[derive(Debug)]
pub struct Obj<'a>(pub Vec<(&'a str, Arg<'a>)>);

impl<'a> Obj<'a> {
    /// The property, unless it is absent or undefined.
    pub fn get<'b, T: FromArg<'b, 'a>>(&'b self, name: &str) -> Result<Option<T>> {
        match self.0.iter().find(|(n, _)| *n == name) {
            None | Some((_, Arg::Undefined)) => Ok(None),
            Some((_, v)) => T::of(name, v).map(Some),
        }
    }

    /// The property, unless it is absent, undefined or null.
    pub fn given<'b>(&'b self, name: &str) -> Result<Option<&'b Arg<'a>>> {
        Ok(self.get::<&Arg>(name)?.filter(|v| !matches!(v, Arg::Null)))
    }
}

pub trait FromArg<'b, 'a>: Sized {
    fn of(name: &str, v: &'b Arg<'a>) -> Result<Self>;
}

macro_rules! from_arg {
    ($t:ty, $what:literal, $pat:pat => $out:expr) => {
        impl<'b, 'a> FromArg<'b, 'a> for $t {
            fn of(name: &str, v: &'b Arg<'a>) -> Result<Self> {
                match v {
                    $pat => Ok($out),
                    v => Err(invalid(format!("{name} must be {}, got {}", $what, v.kind()))),
                }
            }
        }
    };
}
from_arg!(bool, "a boolean", Arg::Bool(b) => *b);
from_arg!(f64, "a number", Arg::Num(n) => *n);
from_arg!(String, "a string", Arg::Text(t) => (*t).to_owned());
from_arg!(&'a [u8], "a Uint8Array", Arg::Bytes(b) => b);
from_arg!(&'b Obj<'a>, "an object", Arg::Obj(o) => o);

impl<'b, 'a> FromArg<'b, 'a> for &'b Arg<'a> {
    fn of(_: &str, v: &'b Arg<'a>) -> Result<Self> {
        Ok(v)
    }
}

impl<'b, 'a, T: FromArg<'b, 'a>> FromArg<'b, 'a> for Vec<T> {
    fn of(name: &str, v: &'b Arg<'a>) -> Result<Self> {
        match v {
            Arg::List(list) => list.iter().map(|v| T::of(name, v)).collect(),
            v => Err(invalid(format!("{name} must be a list, got {}", v.kind()))),
        }
    }
}

/// Reads values off a request. A damaged request is an error, never a panic or a read outside it.
pub struct Reader<'a> {
    rest: &'a [u8],
    names: Vec<&'a str>,
}

impl<'a> Reader<'a> {
    pub fn new(values: &'a [u8]) -> Reader<'a> {
        Reader { rest: values, names: Vec::new() }
    }

    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let (out, rest) = self.rest.split_at_checked(n).ok_or_else(|| invalid("request is cut short".into()))?;
        self.rest = rest;
        Ok(out)
    }

    fn fixed<const N: usize>(&mut self) -> Result<[u8; N]> {
        Ok(self.take(N)?.try_into().unwrap())
    }

    fn length(&mut self) -> Result<usize> {
        Ok(u32::from_le_bytes(self.fixed()?) as usize)
    }

    /// A count of things of at least `size` bytes each.
    fn count(&mut self, size: usize) -> Result<usize> {
        let n = self.length()?;
        if n > self.rest.len() / size {
            return Err(invalid("request is cut short".into()));
        }
        Ok(n)
    }

    fn text(&mut self, len: usize) -> Result<&'a str> {
        std::str::from_utf8(self.take(len)?).map_err(|_| invalid("request text isn't UTF-8".into()))
    }

    fn name(&mut self) -> Result<&'a str> {
        let n = u16::from_le_bytes(self.fixed()?) as usize;
        if n == self.names.len() {
            let len = u16::from_le_bytes(self.fixed()?) as usize;
            let name = self.text(len)?;
            self.names.push(name);
        }
        self.names.get(n).copied().ok_or_else(|| invalid("request names a property it didn't list".into()))
    }

    fn value(&mut self, depth: usize) -> Result<Arg<'a>> {
        if depth > DEPTH {
            return Err(invalid("request is nested too deep".into()));
        }
        Ok(match self.fixed::<1>()?[0] {
            NULL => Arg::Null,
            UNDEFINED => Arg::Undefined,
            FALSE => Arg::Bool(false),
            TRUE => Arg::Bool(true),
            NUMBER => Arg::Num(f64::from_le_bytes(self.fixed()?)),
            BIGINT => Arg::Big(u64::from_le_bytes(self.fixed()?)),
            BIGINT_OUT_OF_RANGE => Arg::BigOutOfRange,
            ASCII | TEXT => {
                let len = self.length()?;
                Arg::Text(self.text(len)?)
            }
            BYTES => {
                let len = self.length()?;
                Arg::Bytes(self.take(len)?)
            }
            LIST => {
                let n = self.count(1)?;
                Arg::List((0..n).map(|_| self.value(depth + 1)).collect::<Result<_>>()?)
            }
            BIGINTS => {
                let n = self.count(8)?;
                let (list, _) = self.take(n * 8)?.as_chunks();
                Arg::List(list.iter().map(|b| Arg::Big(u64::from_le_bytes(*b))).collect())
            }
            RECORD => {
                let n = self.count(3)?;
                Arg::Obj(Obj((0..n).map(|_| Ok((self.name()?, self.value(depth + 1)?))).collect::<Result<_>>()?))
            }
            tag => return Err(invalid(format!("request has an unknown value tag {tag}"))),
        })
    }

    pub fn all(mut self) -> Result<Vec<Arg<'a>>> {
        let mut out = Vec::new();
        while !self.rest.is_empty() {
            out.push(self.value(0)?);
        }
        Ok(out)
    }
}

/// How an answer came out; `Notice` entries tell of changes.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Status {
    Done = 0,
    /// The store refused it.
    Rejected = 1,
    Failed = 2,
    Notice = 3,
    /// The request itself is wrong; nothing ran.
    Refused = 4,
}

#[derive(Default)]
struct Writer {
    out: Vec<u8>,
    /// By address and length: names are constants.
    names: Vec<(*const u8, usize)>,
}

impl Writer {
    fn length(&mut self, n: usize) {
        // An answer whose value passes 4 GiB is refused by `answer`; the lengths in it don't matter.
        self.out.extend((n as u32).to_le_bytes());
    }

    fn text(&mut self, t: &[u8]) {
        if t.is_ascii() {
            self.out.push(ASCII);
        } else {
            self.out.push(TEXT);
        }
        self.length(t.len());
        let at = self.out.len();
        self.out.extend_from_slice(t);
        if std::str::from_utf8(t).is_err() {
            replace_lone_surrogates(&mut self.out[at..]);
        }
    }

    fn value(&mut self, v: &Js) {
        match v {
            Js::Null => self.out.push(NULL),
            Js::Bool(b) => self.out.push(if *b { TRUE } else { FALSE }),
            Js::Num(n) => {
                self.out.push(NUMBER);
                self.out.extend(n.to_le_bytes());
            }
            Js::Big(n) => {
                self.out.push(BIGINT);
                self.out.extend(n.to_le_bytes());
            }
            Js::Text(t) => self.text(t),
            Js::Bytes(b) => {
                self.out.push(BYTES);
                self.length(b.len());
                self.out.extend_from_slice(b);
            }
            Js::Arr(list) if !list.is_empty() && list.iter().all(|v| matches!(v, Js::Big(_))) => {
                self.out.push(BIGINTS);
                self.length(list.len());
                for v in list {
                    if let Js::Big(n) = v {
                        self.out.extend(n.to_le_bytes());
                    }
                }
            }
            Js::Arr(list) => {
                self.out.push(LIST);
                self.length(list.len());
                for v in list {
                    self.value(v);
                }
            }
            Js::Obj(fields) => {
                self.out.push(RECORD);
                self.length(fields.len());
                for (name, v) in fields {
                    let key = (name.as_ptr(), name.len());
                    let known = self.names.iter().position(|n| *n == key);
                    let n = known.unwrap_or(self.names.len());
                    self.out.extend((n as u16).to_le_bytes());
                    if known.is_none() {
                        self.names.push(key);
                        self.out.extend((name.len() as u16).to_le_bytes());
                        self.out.extend_from_slice(name.as_bytes());
                    }
                    self.value(v);
                }
            }
        }
    }
}

/// Stored text is UTF-8 that may hold lone surrogates, 3 bytes each; so has U+FFFD, and both are one UTF-16 unit, so
/// offsets into the text stay right.
fn replace_lone_surrogates(t: &mut [u8]) {
    let mut at = 0;
    while at + 2 < t.len() {
        if t[at] == 0xed && t[at + 1] >= 0xa0 {
            t[at..at + 3].copy_from_slice("\u{fffd}".as_bytes());
            at += 3;
        } else {
            at += 1;
        }
    }
}

pub fn answer(ticket: f64, status: Status, value: &Js) -> Vec<u8> {
    let mut w = Writer::default();
    w.out.resize(ANSWER_HEAD, 0);
    w.value(value);
    let Ok(len) = u32::try_from(w.out.len() - ANSWER_HEAD) else {
        return answer(ticket, Status::Failed, &Js::Text(b"the answer is over 4 GiB".to_vec()));
    };
    w.out[..8].copy_from_slice(&ticket.to_le_bytes());
    w.out[8..12].copy_from_slice(&len.to_le_bytes());
    w.out[12..16].copy_from_slice(&(status as u32).to_le_bytes());
    w.out
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    /// A request holding `values`, as `wire.js` writes it.
    pub fn request(ticket: f64, snapshot: f64, store: u32, flags: u32, values: &[Js]) -> Vec<u8> {
        let mut w = Writer::default();
        w.out.extend(ticket.to_le_bytes());
        w.out.extend(snapshot.to_le_bytes());
        w.out.extend(store.to_le_bytes());
        w.out.extend(flags.to_le_bytes());
        for v in values {
            w.value(v);
        }
        w.out
    }

    fn js(v: &Arg) -> Js {
        match v {
            Arg::Null | Arg::Undefined | Arg::BigOutOfRange => Js::Null,
            Arg::Bool(b) => Js::Bool(*b),
            Arg::Num(n) => Js::Num(*n),
            Arg::Big(n) => Js::Big(*n),
            Arg::Text(t) => Js::Text(t.as_bytes().to_vec()),
            Arg::Bytes(b) => Js::Bytes(b.to_vec()),
            Arg::List(l) => Js::Arr(l.iter().map(js).collect()),
            Arg::Obj(o) => Js::Obj(o.0.iter().map(|(n, v)| (&*n.to_string().leak(), js(v))).collect()),
        }
    }

    /// An answer's ticket, status and value.
    pub fn parse(answer: &[u8]) -> (f64, u32, Js) {
        let len = u32::from_le_bytes(answer[8..12].try_into().unwrap()) as usize;
        assert_eq!(answer.len(), ANSWER_HEAD + len);
        let values = Reader::new(&answer[ANSWER_HEAD..]).all().unwrap();
        assert_eq!(values.len(), 1);
        let status = u32::from_le_bytes(answer[12..16].try_into().unwrap());
        (f64::from_le_bytes(answer[..8].try_into().unwrap()), status, js(&values[0]))
    }

    fn tree() -> Js {
        Js::Arr(vec![
            Js::Null,
            Js::Bool(true),
            Js::Bool(false),
            Js::Num(-0.5),
            Js::Big(u64::MAX),
            Js::Text("ascii".into()),
            Js::Text("caf\u{e9} \u{1f600}".into()),
            Js::Text(Vec::new()),
            Js::Bytes(vec![0, 255]),
            Js::Arr(vec![]),
            Js::Arr(vec![Js::Big(1), Js::Big(2)]),
            Js::Arr(vec![Js::Big(1), Js::Null]),
            Js::Obj(vec![("a", Js::Num(1.0)), ("b", Js::Obj(vec![("a", Js::Null)]))]),
            Js::Obj(vec![("b", Js::Num(2.0)), ("a", Js::Num(3.0))]),
        ])
    }

    #[test]
    fn values_come_back() {
        assert_eq!(parse(&answer(7.0, Status::Rejected, &tree())), (7.0, 1, tree()));
    }

    #[test]
    fn lone_surrogates_are_replaced() {
        let half = [b"a".as_slice(), &[0xed, 0xa0, 0xbd], b"b", &[0xed, 0xb8, 0x80], "\u{d7ff}".as_bytes()].concat();
        let (_, _, v) = parse(&answer(0.0, Status::Done, &Js::Text(half)));
        assert_eq!(v, Js::Text("a\u{fffd}b\u{fffd}\u{d7ff}".into()));
    }

    #[test]
    fn damaged_requests_are_refused() {
        let whole = request(1.0, 0.0, 0, 0, &[tree()])[REQUEST_HEAD..].to_vec();
        for n in 1..whole.len() {
            assert!(Reader::new(&whole[..n]).all().is_err(), "{n}");
        }
        let mut state = 1u64;
        for _ in 0..20_000 {
            state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            let mut bad = whole.clone();
            let n = bad.len();
            bad[(state >> 33) as usize % n] = (state >> 20) as u8;
            let _ = Reader::new(&bad).all();
        }
        let deep = [LIST, 1, 0, 0, 0].repeat(100_000);
        assert!(Reader::new(&deep).all().is_err());
    }
}
