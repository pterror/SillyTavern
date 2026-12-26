//! Reads single values and log records from request arguments.

use super::wire::{Arg, FromArg, Obj};
use crate::log::format::{FieldRef, MAX_SAFE, Record, Slot, Space, Ty, Value, kind_by_name};
use crate::store::basis::{Based, Basis};

/// Why a request was refused before anything ran.
#[derive(Debug)]
pub struct Refused(pub String);

pub type Result<T> = std::result::Result<T, Refused>;

pub fn invalid(msg: String) -> Refused {
    Refused(msg)
}

pub fn integer(name: &str, v: &Arg) -> Result<u64> {
    match v {
        Arg::Num(n) if n.fract() == 0.0 && *n >= 0.0 && *n <= MAX_SAFE as f64 => Ok(*n as u64),
        Arg::Num(n) => Err(invalid(format!("{name} must be a non-negative safe integer, got {n}"))),
        Arg::Big(n) => Ok(*n),
        Arg::BigOutOfRange => Err(invalid(format!("{name} must be a non-negative BigInt below 2^64"))),
        v => Err(invalid(format!("{name} must be an integer, got {}", v.kind()))),
    }
}

pub fn signed(name: &str, v: &Arg) -> Result<i64> {
    match v {
        Arg::Num(n) if n.fract() == 0.0 && n.abs() <= MAX_SAFE as f64 => Ok(*n as i64),
        Arg::Num(n) => Err(invalid(format!("{name} must be a safe integer, got {n}"))),
        _ => Err(invalid(format!("{name} must be a number"))),
    }
}

pub fn string(name: &str, v: &Arg) -> Result<Vec<u8>> {
    match v {
        Arg::Text(t) => Ok(t.as_bytes().to_vec()),
        _ => Err(invalid(format!("{name} must be a string"))),
    }
}

pub fn list<T>(name: &str, v: &Arg, each: impl Fn(&str, &Arg) -> Result<T>) -> Result<Vec<T>> {
    match v {
        Arg::List(list) => list.iter().map(|v| each(name, v)).collect(),
        v => Err(invalid(format!("{name} must be a list, got {}", v.kind()))),
    }
}

pub fn opt_integer(o: &Obj, name: &str) -> Result<Option<u64>> {
    o.given(name)?.map(|v| integer(name, v)).transpose()
}

pub fn req_integer(o: &Obj, name: &str) -> Result<u64> {
    opt_integer(o, name)?.ok_or_else(|| missing(name))
}

fn missing(name: &str) -> Refused {
    invalid(format!("{name} is missing"))
}

pub fn integers(o: &Obj, name: &str) -> Result<Vec<u64>> {
    list(name, o.get::<&Arg>(name)?.ok_or_else(|| missing(name))?, integer)
}

/// A place in a list, as the row there gave it.
pub fn cursor<const N: usize>(o: &Obj, name: &str) -> Result<Option<[u64; N]>> {
    if o.given(name)?.is_none() {
        return Ok(None);
    }
    let bad = |_| invalid(format!("{name} must be a row's cursor"));
    integers(o, name)?.try_into().map(Some).map_err(bad)
}

pub fn opt_buffer(o: &Obj, name: &str) -> Result<Option<Vec<u8>>> {
    match o.given(name)? {
        Some(v) => Ok(Some(<&[u8]>::of(name, v)?.to_vec())),
        None => Ok(None),
    }
}

fn text_or_bytes(name: &str, v: &Arg) -> Result<Vec<u8>> {
    match v {
        Arg::Text(t) => Ok(t.as_bytes().to_vec()),
        Arg::Bytes(b) => Ok(b.to_vec()),
        _ => Err(invalid(format!("{name} must be a string or Uint8Array"))),
    }
}

pub fn byte_list(o: &Obj, name: &str) -> Result<Vec<Vec<u8>>> {
    list(name, o.get::<&Arg>(name)?.ok_or_else(|| missing(name))?, text_or_bytes)
}

pub fn bytes_of(o: &Obj, name: &str) -> Result<Vec<u8>> {
    text_or_bytes(name, o.get::<&Arg>(name)?.ok_or_else(|| missing(name))?)
}

pub fn field_arg(v: &Arg) -> Result<FieldRef> {
    Ok(match v {
        Arg::Text(t) => FieldRef::Key(t.as_bytes().to_vec()),
        v => FieldRef::Code(integer("field", v)?),
    })
}

fn slot_value(slot: &Slot, v: Option<&Arg>) -> Result<Value> {
    let name = slot.name;
    let Some(v) = v else {
        return if slot.optional { Ok(Value::Absent) } else { Err(missing(name)) };
    };
    Ok(match slot.ty {
        Ty::Bit => Value::Bit(bool::of(name, v)?),
        Ty::UInt | Ty::Group => Value::UInt(integer(name, v)?),
        Ty::Id(_) => Value::Id(integer(name, v)?),
        Ty::Sel(_) => unreachable!("read by selected"),
        Ty::Int => Value::Int(signed(name, v)?),
        Ty::Time => Value::Time(signed(name, v)?),
        Ty::F64 => Value::F64(f64::of(name, v)?),
        Ty::Field => Value::Field(match v {
            Arg::Text(t) => FieldRef::Key(t.as_bytes().to_vec()),
            v => FieldRef::Code(integer(name, v)?),
        }),
        Ty::Text => Value::Text(string(name, v)?),
        Ty::Bytes => Value::Bytes(<&[u8]>::of(name, v)?.to_vec()),
    })
}

/// The properties a slot is read from: one per kind of owner if it selects one.
pub fn slot_names(slot: &Slot) -> Vec<&'static str> {
    match slot.ty {
        Ty::Sel(spaces) => spaces.iter().map(|(_, n)| *n).collect(),
        _ => vec![slot.name],
    }
}

fn selected(slot: &Slot, spaces: &[(Space, &str)], obj: &Obj) -> Result<Value> {
    let mut found = None;
    for (i, (_, n)) in spaces.iter().enumerate() {
        if let Some(v) = obj.get::<&Arg>(n)? {
            if found.is_some() {
                return Err(invalid(format!("{} takes only one of {}", slot.name, slot_names(slot).join(", "))));
            }
            found = Some(Value::Sel(i as u8, integer(n, v)?));
        }
    }
    match found {
        Some(v) => Ok(v),
        None if slot.optional => Ok(Value::Absent),
        None => {
            Err(invalid(format!("{} is missing; expected one of {}", slot.name, slot_names(slot).join(", "))))
        }
    }
}

pub fn record(obj: &Obj) -> Result<Record> {
    parse_record(obj, false)
}

/// Parses a record plus its optional `basis`: the version of what it changes as the writer read it, null for absent
/// (`crate::store::basis`). Without `basis` the record applies unconditionally.
pub fn based_record(obj: &Obj) -> Result<(Record, Option<Basis>)> {
    let rec = parse_record(obj, true)?;
    let version = match obj.get::<&Arg>("basis")? {
        None => return Ok((rec, None)),
        Some(Arg::Null) => None,
        Some(v) => Some(integer("basis", v)?),
    };
    let of = Based::of(&rec)
        .map_err(|e| invalid(e.to_string()))?
        .ok_or_else(|| invalid(format!("{} records take no basis", rec.kind.name)))?;
    Ok((rec, Some(Basis { of, version })))
}

fn parse_record(obj: &Obj, based: bool) -> Result<Record> {
    let kind_name: String = obj.get("kind")?.ok_or_else(|| invalid("record kind is missing".into()))?;
    let kind = kind_by_name(&kind_name)
        .filter(|k| !k.internal)
        .ok_or_else(|| invalid(format!("unknown record kind {kind_name}")))?;
    for (key, _) in &obj.0 {
        let known = |s: &Slot| match s.ty {
            Ty::Sel(spaces) => spaces.iter().any(|(_, n)| n == key),
            _ => s.name == *key,
        };
        if *key != "kind" && !(based && *key == "basis") && !kind.slots.iter().any(known) {
            return Err(invalid(format!("{kind_name}: unknown property {key}")));
        }
    }
    let values = kind
        .slots
        .iter()
        .map(|slot| match slot.ty {
            Ty::Sel(spaces) => selected(slot, spaces, obj),
            _ => slot_value(slot, obj.get::<&Arg>(slot.name)?),
        })
        .collect::<Result<Vec<_>>>()?;
    Record::new(kind, values).map_err(invalid)
}
