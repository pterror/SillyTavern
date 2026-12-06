use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, Weak};

use napi::bindgen_prelude::{
    AsyncTask, BigInt, Buffer, FromNapiValue, Object, ToNapiValue, TypeName, Uint8Array, Unknown,
    Utf16String,
};
use napi::{Env, Error, Result, Status, Task, ValueType, sys};
use napi_derive::napi;

use crate::log::format::{
    FieldRef, MAX_SAFE, Record, Slot, Space, Ty, Value, kind_by_name, wtf8_from_utf16,
    wtf8_to_utf16,
};
use crate::search::Scope;
use crate::search::query::{After, Clause, Filter, Found, Limits, Order, Query};
use crate::store::kinds::key;
use crate::store::basis::{Based, Basis};
use crate::store::{
    Reads, Store as Inner, StoreConfig, StoreError, StoreResult, library, library_query, library_search,
    tags,
};

fn invalid(msg: String) -> Error {
    Error::new(Status::InvalidArg, msg)
}

fn store_error(e: StoreError) -> Error {
    match e {
        StoreError::Rejected(why) => invalid(why),
        e => Error::from_reason(e.to_string()),
    }
}

fn integer(name: &str, v: Unknown) -> Result<u64> {
    match v.get_type()? {
        ValueType::Number => {
            let n = f64::from_unknown(v)?;
            if n.fract() == 0.0 && n >= 0.0 && n <= MAX_SAFE as f64 {
                Ok(n as u64)
            } else {
                Err(invalid(format!(
                    "{name} must be a non-negative safe integer, got {n}"
                )))
            }
        }
        ValueType::BigInt => match BigInt::from_unknown(v)?.get_u64() {
            (false, n, true) => Ok(n),
            _ => Err(invalid(format!(
                "{name} must be a non-negative BigInt below 2^64"
            ))),
        },
        t => Err(invalid(format!("{name} must be an integer, got {t}"))),
    }
}

fn signed(name: &str, v: Unknown) -> Result<i64> {
    if v.get_type()? != ValueType::Number {
        return Err(invalid(format!("{name} must be a number")));
    }
    let n = f64::from_unknown(v)?;
    if n.fract() == 0.0 && n.abs() <= MAX_SAFE as f64 {
        Ok(n as i64)
    } else {
        Err(invalid(format!("{name} must be a safe integer, got {n}")))
    }
}

fn string(name: &str, v: Unknown) -> Result<Vec<u8>> {
    if v.get_type()? != ValueType::String {
        return Err(invalid(format!("{name} must be a string")));
    }
    Ok(wtf8_from_utf16(&Utf16String::from_unknown(v)?))
}

fn value_from_js(slot: &Slot, v: Option<Unknown>) -> Result<Value> {
    let name = slot.name;
    let Some(v) = v else {
        return if slot.optional {
            Ok(Value::Absent)
        } else {
            Err(invalid(format!("{name} is missing")))
        };
    };
    Ok(match slot.ty {
        Ty::Bit => {
            if v.get_type()? != ValueType::Boolean {
                return Err(invalid(format!("{name} must be a boolean")));
            }
            Value::Bit(bool::from_unknown(v)?)
        }
        Ty::UInt => Value::UInt(integer(name, v)?),
        Ty::Id(_) => Value::Id(integer(name, v)?),
        Ty::Sel(_) => unreachable!("read by sel_from_js"),
        Ty::Int => Value::Int(signed(name, v)?),
        Ty::Time => Value::Time(signed(name, v)?),
        Ty::F64 => {
            if v.get_type()? != ValueType::Number {
                return Err(invalid(format!("{name} must be a number")));
            }
            Value::F64(f64::from_unknown(v)?)
        }
        Ty::Field => match v.get_type()? {
            ValueType::String => Value::Field(FieldRef::Key(string(name, v)?)),
            _ => Value::Field(FieldRef::Code(integer(name, v)?)),
        },
        Ty::Text => Value::Text(string(name, v)?),
        Ty::Bytes => Value::Bytes(
            Uint8Array::from_unknown(v)
                .map_err(|_| invalid(format!("{name} must be a Uint8Array")))?
                .to_vec(),
        ),
    })
}

fn slot_names(slot: &Slot) -> Vec<&'static str> {
    match slot.ty {
        Ty::Sel(spaces) => spaces.iter().map(|(_, n)| *n).collect(),
        _ => vec![slot.name],
    }
}

fn sel_from_js(slot: &Slot, spaces: &[(Space, &str)], obj: &Object) -> Result<Value> {
    let mut found = None;
    for (i, (_, n)) in spaces.iter().enumerate() {
        if let Some(v) = obj.get::<Unknown>(n)? {
            if found.is_some() {
                return Err(invalid(format!(
                    "{} takes one of {}",
                    slot.name,
                    slot_names(slot).join(", ")
                )));
            }
            found = Some(Value::Sel(i as u8, integer(n, v)?));
        }
    }
    match found {
        Some(v) => Ok(v),
        None if slot.optional => Ok(Value::Absent),
        None => Err(invalid(format!(
            "{} is missing: give one of {}",
            slot.name,
            slot_names(slot).join(", ")
        ))),
    }
}

fn record_from_js(obj: &Object) -> Result<Record> {
    record_of_js(obj, false)
}

/// A record to commit, with its `basis`: the version of what it changes as its writer read it, null for absent
/// (`crate::store::basis`). A record without one is a change from whatever is there.
fn based_record_from_js(obj: &Object) -> Result<(Record, Option<Basis>)> {
    let rec = record_of_js(obj, true)?;
    let version = match obj.get::<Unknown>("basis")? {
        None => return Ok((rec, None)),
        Some(v) if v.get_type()? == ValueType::Undefined => return Ok((rec, None)),
        Some(v) if v.get_type()? == ValueType::Null => None,
        Some(v) => Some(integer("basis", v)?),
    };
    let of = Based::of(&rec)
        .map_err(store_error)?
        .ok_or_else(|| invalid(format!("a {} record changes no value a basis names", rec.kind.name)))?;
    Ok((rec, Some(Basis { of, version })))
}

fn record_of_js(obj: &Object, based: bool) -> Result<Record> {
    let kind_name: String = obj
        .get("kind")?
        .ok_or_else(|| invalid("a record needs a kind".into()))?;
    let kind = kind_by_name(&kind_name)
        .filter(|k| !k.internal)
        .ok_or_else(|| invalid(format!("no record kind {kind_name}")))?;
    for key in Object::keys(obj)? {
        if key != "kind"
            && !(based && key == "basis")
            && !kind
                .slots
                .iter()
                .any(|s| slot_names(s).contains(&key.as_str()))
        {
            return Err(invalid(format!("{kind_name} has no value {key}")));
        }
    }
    let values = kind
        .slots
        .iter()
        .map(|slot| match slot.ty {
            Ty::Sel(spaces) => sel_from_js(slot, spaces, obj),
            _ => value_from_js(slot, obj.get::<Unknown>(slot.name)?),
        })
        .collect::<Result<Vec<_>>>()?;
    Record::new(kind, values).map_err(invalid)
}

enum Committed {
    At(Vec<u64>),
    Conflict(crate::store::basis::Stale),
}

impl ToNapiValue for Committed {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        match val {
            Committed::At(positions) => unsafe { Vec::<u64>::to_napi_value(raw_env, positions) },
            Committed::Conflict(stale) => {
                let env = Env::from_raw(raw_env);
                let mut obj = Object::new(&env)?;
                obj.set("conflict", stale.to_string())?;
                obj.set("of", format!("{:?}", stale.basis.of))?;
                obj.set("basis", stale.basis.version)?;
                obj.set("now", stale.now)?;
                unsafe { Object::to_napi_value(raw_env, obj) }
            }
        }
    }
}

pub struct RecordAt(u64, Record);

impl ToNapiValue for RecordAt {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let env = Env::from_raw(raw_env);
        let mut obj = Object::new(&env)?;
        let RecordAt(position, rec) = val;
        obj.set("kind", rec.kind.name)?;
        obj.set("position", position)?;
        for (slot, value) in rec.kind.slots.iter().zip(rec.values) {
            match value {
                Value::Absent => {}
                Value::Bit(b) => obj.set(slot.name, b)?,
                Value::UInt(n) => obj.set(slot.name, n as f64)?,
                Value::Int(n) | Value::Time(n) => obj.set(slot.name, n as f64)?,
                Value::F64(n) => obj.set(slot.name, n)?,
                Value::Id(n) => obj.set(slot.name, n)?,
                Value::Sel(i, n) => obj.set(slot_names(slot)[usize::from(i)], n)?,
                Value::Field(FieldRef::Code(c)) => obj.set(slot.name, c as f64)?,
                Value::Field(FieldRef::Key(k)) | Value::Text(k) => {
                    obj.set(slot.name, text_to_js(k)?)?
                }
                Value::Bytes(b) => obj.set(slot.name, Buffer::from(b))?,
            }
        }
        unsafe { Object::to_napi_value(raw_env, obj) }
    }
}

pub struct Page(Vec<(u64, Record)>, u64);

impl ToNapiValue for Page {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let env = Env::from_raw(raw_env);
        let mut obj = Object::new(&env)?;
        obj.set(
            "records",
            val.0
                .into_iter()
                .map(|(p, r)| RecordAt(p, r))
                .collect::<Vec<_>>(),
        )?;
        obj.set("next", val.1)?;
        unsafe { Object::to_napi_value(raw_env, obj) }
    }
}

fn text_to_js(b: Vec<u8>) -> Result<JsText> {
    Ok(JsText(
        wtf8_to_utf16(&b).map_err(|e| Error::from_reason(e.to_string()))?,
    ))
}

pub struct JsText(Vec<u16>);

unsafe fn utf16_string(env: sys::napi_env, units: &[u16]) -> Result<sys::napi_value> {
    let mut out = std::ptr::null_mut();
    napi::check_status!(unsafe {
        sys::napi_create_string_utf16(env, units.as_ptr(), units.len() as isize, &mut out)
    })?;
    Ok(out)
}

#[cfg(any(target_family = "wasm", test))]
fn lone_surrogate_pieces(units: &[u16]) -> Option<Vec<usize>> {
    let mut pieces = Vec::new();
    let (mut start, mut i, mut lone) = (0, 0, false);
    while i < units.len() {
        let u = units[i];
        let paired = (0xd800..0xdc00).contains(&u)
            && units
                .get(i + 1)
                .is_some_and(|n| (0xdc00..0xe000).contains(n));
        if paired {
            i += 2;
        } else if (0xd800..0xe000).contains(&u) {
            lone = true;
            if i > start {
                pieces.push(i - start);
            }
            pieces.push(1);
            i += 1;
            start = i;
        } else {
            i += 1;
        }
    }
    if i > start {
        pieces.push(i - start);
    }
    lone.then_some(pieces)
}

impl ToNapiValue for JsText {
    unsafe fn to_napi_value(env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        #[cfg(target_family = "wasm")]
        if let Some(pieces) = lone_surrogate_pieces(&val.0) {
            unsafe {
                let mut values = Vec::with_capacity(pieces.len());
                let mut at = 0;
                for len in pieces {
                    values.push(utf16_string(env, &val.0[at..at + len])?);
                    at += len;
                }
                let mut global = std::ptr::null_mut();
                napi::check_status!(sys::napi_get_global(env, &mut global))?;
                let mut f = global;
                for name in [c"String", c"prototype", c"concat"] {
                    let mut next = std::ptr::null_mut();
                    napi::check_status!(sys::napi_get_named_property(
                        env,
                        f,
                        name.as_ptr(),
                        &mut next
                    ))?;
                    f = next;
                }
                let mut acc = values[0];
                for args in values[1..].chunks(1024) {
                    let mut out = std::ptr::null_mut();
                    napi::check_status!(sys::napi_call_function(
                        env,
                        acc,
                        f,
                        args.len(),
                        args.as_ptr(),
                        &mut out
                    ))?;
                    acc = out;
                }
                return Ok(acc);
            }
        }
        unsafe { utf16_string(env, &val.0) }
    }
}

#[cfg(test)]
#[test]
fn lone_surrogates_are_own_pieces() {
    let t = |s: &[u16]| lone_surrogate_pieces(s);
    assert_eq!(t(&[0x61, 0x62]), None);
    assert_eq!(t(&[0xd83d, 0xde00, 0x61]), None);
    assert_eq!(t(&[0x61, 0xd800, 0x62, 0x63]), Some(vec![1, 1, 2]));
    assert_eq!(t(&[0xdc00, 0xd83d, 0xde00, 0xd800]), Some(vec![1, 2, 1]));
}

struct RunTask(Option<Box<dyn FnOnce() + Send>>);

impl Task for RunTask {
    type Output = ();
    type JsValue = ();

    fn compute(&mut self) -> Result<()> {
        if let Some(f) = self.0.take() {
            f();
        }
        Ok(())
    }

    fn resolve(&mut self, _env: Env, _: ()) -> Result<()> {
        Ok(())
    }
}

fn derived<'env, T, F>(env: &'env Env, store: &Arc<Inner>, query: F) -> Result<Object<'env>>
where
    T: ToNapiValue + Send + 'static,
    F: FnOnce(&Inner) -> StoreResult<T> + Send + 'static,
{
    let (deferred, promise) = env.create_deferred()?;
    let s = store.clone();
    let job: Box<dyn FnOnce() + Send> = Box::new(move || match query(&s) {
        Ok(v) => deferred.resolve(move |_| Ok(v)),
        Err(e) => deferred.reject(store_error(e)),
    });
    if let Some(job) = store.after_replay(job) {
        env.spawn(RunTask(Some(job)))?;
    }
    Ok(promise)
}

type TreeQuery = Box<dyn FnOnce(&crate::store::Snapshot) -> StoreResult<JsTree> + Send>;

pub struct JsTree(crate::store::chat_query::Js);

impl ToNapiValue for JsTree {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        use crate::store::chat_query::Js;
        let env = Env::from_raw(raw_env);
        unsafe {
            match val.0 {
                Js::Null => <Option<bool>>::to_napi_value(raw_env, None),
                Js::Bool(b) => bool::to_napi_value(raw_env, b),
                Js::Num(n) => f64::to_napi_value(raw_env, n),
                Js::Big(n) => u64::to_napi_value(raw_env, n),
                Js::Text(t) => JsText::to_napi_value(raw_env, text_to_js(t)?),
                Js::Bytes(b) => Buffer::to_napi_value(raw_env, Buffer::from(b)),
                Js::Arr(list) => {
                    <Vec<JsTree>>::to_napi_value(raw_env, list.into_iter().map(JsTree).collect())
                }
                Js::Obj(fields) => {
                    let mut o = Object::new(&env)?;
                    for (k, v) in fields {
                        o.set(k, JsTree(v))?;
                    }
                    Object::to_napi_value(raw_env, o)
                }
            }
        }
    }
}

fn opt_integer(o: &Object, name: &str) -> Result<Option<u64>> {
    match o.get::<Unknown>(name)? {
        Some(v) if !matches!(v.get_type()?, ValueType::Null | ValueType::Undefined) => {
            Ok(Some(integer(name, v)?))
        }
        _ => Ok(None),
    }
}

fn req_integer(o: &Object, name: &str) -> Result<u64> {
    opt_integer(o, name)?.ok_or_else(|| invalid(format!("{name} is missing")))
}

fn integers(o: &Object, name: &str) -> Result<Vec<u64>> {
    let list: Vec<Unknown> = o
        .get(name)?
        .ok_or_else(|| invalid(format!("{name} is missing")))?;
    list.into_iter().map(|v| integer(name, v)).collect()
}

fn opt_buffer(o: &Object, name: &str) -> Result<Option<Vec<u8>>> {
    match o.get::<Unknown>(name)? {
        Some(v) if !matches!(v.get_type()?, ValueType::Null | ValueType::Undefined) => Ok(Some(
            Uint8Array::from_unknown(v)
                .map_err(|_| invalid(format!("{name} is a Uint8Array")))?
                .to_vec(),
        )),
        _ => Ok(None),
    }
}

fn byte_list(o: &Object, name: &str) -> Result<Vec<Vec<u8>>> {
    let list: Vec<Unknown> = o
        .get(name)?
        .ok_or_else(|| invalid(format!("{name} is missing")))?;
    list.into_iter()
        .map(|v| match v.get_type()? {
            ValueType::String => string(name, v),
            _ => Ok(Uint8Array::from_unknown(v)
                .map_err(|_| invalid(format!("{name} holds strings or Uint8Arrays")))?
                .to_vec()),
        })
        .collect()
}

fn bytes_of(o: &Object, name: &str) -> Result<Vec<u8>> {
    let v: Unknown = o
        .get(name)?
        .ok_or_else(|| invalid(format!("{name} is missing")))?;
    match v.get_type()? {
        ValueType::String => string(name, v),
        _ => Ok(Uint8Array::from_unknown(v)
            .map_err(|_| invalid(format!("{name} is a string or a Uint8Array")))?
            .to_vec()),
    }
}

fn field_arg(v: Unknown) -> Result<FieldRef> {
    match value_from_js(
        &Slot {
            name: "field",
            ty: Ty::Field,
            optional: false,
        },
        Some(v),
    )? {
        Value::Field(f) => Ok(f),
        _ => unreachable!(),
    }
}

#[napi]
pub struct Store {
    store: Arc<Inner>,
}

type OpenSlot = Arc<Mutex<Weak<Inner>>>;

static OPEN: LazyLock<Mutex<HashMap<PathBuf, OpenSlot>>> = LazyLock::new(Default::default);

fn open_shared(dir: &Path) -> StoreResult<Arc<Inner>> {
    let at = std::path::absolute(dir).unwrap_or_else(|_| dir.to_path_buf());
    let slot = OPEN.lock().unwrap().entry(at).or_default().clone();
    let mut held = slot.lock().unwrap();
    if let Some(s) = held.upgrade()
        && !s.is_closed()
    {
        return Ok(s);
    }
    let s = Arc::new(Inner::open(dir, StoreConfig::default())?);
    *held = Arc::downgrade(&s);
    Ok(s)
}

pub struct OpenTask(PathBuf);

impl Task for OpenTask {
    type Output = Arc<Inner>;
    type JsValue = Store;

    fn compute(&mut self) -> Result<Arc<Inner>> {
        open_shared(&self.0).map_err(store_error)
    }

    fn resolve(&mut self, _env: Env, store: Arc<Inner>) -> Result<Store> {
        Ok(Store { store })
    }
}

pub struct OpenReadOnlyTask(PathBuf);

impl Task for OpenReadOnlyTask {
    type Output = Arc<Inner>;
    type JsValue = Store;

    fn compute(&mut self) -> Result<Arc<Inner>> {
        Inner::open_read_only(&self.0, StoreConfig::default(), crate::store::global_pool())
            .map(Arc::new)
            .map_err(store_error)
    }

    fn resolve(&mut self, _env: Env, store: Arc<Inner>) -> Result<Store> {
        Ok(Store { store })
    }
}

pub struct ReadTask(Arc<Inner>, u64);

impl Task for ReadTask {
    type Output = Record;
    type JsValue = RecordAt;

    fn compute(&mut self) -> Result<Record> {
        self.0.read(self.1).map_err(store_error)
    }

    fn resolve(&mut self, _env: Env, rec: Record) -> Result<RecordAt> {
        Ok(RecordAt(self.1, rec))
    }
}

pub struct FeedTask(Arc<Inner>, u64, usize);

impl Task for FeedTask {
    type Output = (Vec<(u64, Record)>, u64);
    type JsValue = Page;

    fn compute(&mut self) -> Result<Self::Output> {
        self.0.feed(self.1, self.2).map_err(store_error)
    }

    fn resolve(&mut self, _env: Env, (records, next): Self::Output) -> Result<Page> {
        Ok(Page(records, next))
    }
}

pub struct CloseTask(Arc<Inner>);

impl Task for CloseTask {
    type Output = ();
    type JsValue = ();

    fn compute(&mut self) -> Result<()> {
        self.0.close();
        Ok(())
    }

    fn resolve(&mut self, _env: Env, _: ()) -> Result<()> {
        Ok(())
    }
}

macro_rules! object_type_name {
    ($t:ident) => {
        impl TypeName for $t {
            fn type_name() -> &'static str {
                "Object"
            }
            fn value_type() -> ValueType {
                ValueType::Object
            }
        }
    };
}
object_type_name!(RecordAt);
object_type_name!(Page);
object_type_name!(SearchPage);
object_type_name!(LibraryPage);
object_type_name!(LibraryEntities);
object_type_name!(TagPage);
object_type_name!(TagCounts);
object_type_name!(TagUnused);
object_type_name!(TagStatuses);
object_type_name!(TagFeed);
object_type_name!(LibraryKeys);
object_type_name!(TagAssignments);
object_type_name!(TagKeys);

fn tag_state_js(st: crate::store::TagState) -> &'static str {
    match st {
        crate::store::TagState::Live => "live",
        crate::store::TagState::Undefined => "undefined",
        crate::store::TagState::Deleted => "deleted",
    }
}

pub struct LibraryKeys(Vec<Option<(u64, Vec<u8>)>>);

impl ToNapiValue for LibraryKeys {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let env = Env::from_raw(raw_env);
        let mut list = Vec::with_capacity(val.0.len());
        for e in val.0 {
            list.push(match e {
                Some((t, k)) => {
                    let mut o = Object::new(&env)?;
                    o.set("type", t as f64)?;
                    o.set("key", text_to_js(k)?)?;
                    Some(o)
                }
                None => None,
            });
        }
        unsafe { Vec::<Option<Object>>::to_napi_value(raw_env, list) }
    }
}

pub struct OfType(Vec<(Vec<u8>, u64)>, bool);

impl ToNapiValue for OfType {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let env = Env::from_raw(raw_env);
        let mut entities = Vec::with_capacity(val.0.len());
        for (k, e) in val.0 {
            let mut o = Object::new(&env)?;
            o.set("key", text_to_js(k)?)?;
            o.set("id", e)?;
            entities.push(o);
        }
        let mut out = Object::new(&env)?;
        out.set("entities", entities)?;
        out.set("more", val.1)?;
        unsafe { Object::to_napi_value(raw_env, out) }
    }
}

pub struct TagAssignments(Vec<(u64, Vec<u64>)>, Option<u64>);

impl ToNapiValue for TagAssignments {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let env = Env::from_raw(raw_env);
        let mut entries = Vec::with_capacity(val.0.len());
        for (e, tags) in val.0 {
            let mut o = Object::new(&env)?;
            o.set("entity", e)?;
            o.set("tags", tags)?;
            entries.push(o);
        }
        let mut obj = Object::new(&env)?;
        obj.set("entries", entries)?;
        if let Some(n) = val.1 {
            obj.set("next", n)?;
        }
        unsafe { Object::to_napi_value(raw_env, obj) }
    }
}

pub struct TagKeys(Vec<Option<(Vec<u8>, crate::store::TagStatus)>>);

impl ToNapiValue for TagKeys {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let env = Env::from_raw(raw_env);
        let mut list = Vec::with_capacity(val.0.len());
        for e in val.0 {
            list.push(match e {
                Some((k, st)) => {
                    let mut o = Object::new(&env)?;
                    o.set("key", text_to_js(k)?)?;
                    o.set("state", tag_state_js(st.state))?;
                    if let Some(i) = st.into {
                        o.set("into", text_to_js(i)?)?;
                    }
                    Some(o)
                }
                None => None,
            });
        }
        unsafe { Vec::<Option<Object>>::to_napi_value(raw_env, list) }
    }
}

pub struct TagPage(tags::Page);

impl ToNapiValue for TagPage {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let env = Env::from_raw(raw_env);
        let p = val.0;
        let mut obj = Object::new(&env)?;
        obj.set("ids", p.ids)?;
        obj.set("more", p.more)?;
        if let Some(c) = p.cursor {
            obj.set("cursor", Buffer::from(c))?;
        }
        unsafe { Object::to_napi_value(raw_env, obj) }
    }
}

pub struct TagPositions(Vec<Option<Vec<u8>>>);

impl ToNapiValue for TagPositions {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let list: Vec<Option<Buffer>> = val.0.into_iter().map(|c| c.map(Buffer::from)).collect();
        unsafe { Vec::to_napi_value(raw_env, list) }
    }
}

pub struct TagQueue(Vec<tags::Queued>, bool);

impl ToNapiValue for TagQueue {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let env = Env::from_raw(raw_env);
        let mut entries = Vec::with_capacity(val.0.len());
        for e in val.0 {
            let mut o = Object::new(&env)?;
            o.set("seq", e.seq as f64)?;
            o.set("tag", e.tag)?;
            o.set("after", e.after)?;
            if let Some(a) = e.anchor {
                o.set("anchor", a)?;
            }
            if let Some(v) = e.value {
                o.set("value", text_to_js(v)?)?;
            }
            entries.push(o);
        }
        let mut obj = Object::new(&env)?;
        obj.set("entries", entries)?;
        obj.set("more", val.1)?;
        unsafe { Object::to_napi_value(raw_env, obj) }
    }
}

pub struct TagPassStatus(tags::PassStatus);

impl ToNapiValue for TagPassStatus {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let env = Env::from_raw(raw_env);
        let st = val.0;
        let mut obj = Object::new(&env)?;
        obj.set("pass", st.pass as f64)?;
        if let Some(m) = st.mode {
            obj.set("mode", m as f64)?;
        }
        if let Some(p) = st.phase {
            obj.set("phase", p as f64)?;
        }
        if let Some(n) = st.n {
            obj.set("n", n as f64)?;
        }
        if let Some(a) = st.after {
            obj.set("after", Buffer::from(a))?;
        }
        obj.set("stamped", st.stamped as f64)?;
        obj.set("live", st.live as f64)?;
        unsafe { Object::to_napi_value(raw_env, obj) }
    }
}

pub struct MetaValues(Vec<Option<Vec<u8>>>);

impl ToNapiValue for MetaValues {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let list = val
            .0
            .into_iter()
            .map(|v| v.map(text_to_js).transpose())
            .collect::<Result<Vec<Option<JsText>>>>()?;
        unsafe { Vec::to_napi_value(raw_env, list) }
    }
}

pub struct TagCounts(Vec<(i64, bool)>);

impl ToNapiValue for TagCounts {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let env = Env::from_raw(raw_env);
        let mut list = Vec::with_capacity(val.0.len());
        for (count, approximate) in val.0 {
            let mut o = Object::new(&env)?;
            o.set("count", count as f64)?;
            o.set("approximate", approximate)?;
            list.push(o);
        }
        unsafe { Vec::<Object>::to_napi_value(raw_env, list) }
    }
}

pub struct TagUnused(u64, Vec<u64>);

impl ToNapiValue for TagUnused {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let env = Env::from_raw(raw_env);
        let mut obj = Object::new(&env)?;
        obj.set("count", val.0 as f64)?;
        obj.set("ids", val.1)?;
        unsafe { Object::to_napi_value(raw_env, obj) }
    }
}

pub struct TagStatuses(Vec<Option<crate::store::TagStatus>>);

impl ToNapiValue for TagStatuses {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let env = Env::from_raw(raw_env);
        let mut list = Vec::with_capacity(val.0.len());
        for st in val.0 {
            let Some(st) = st else {
                list.push(None);
                continue;
            };
            let mut o = Object::new(&env)?;
            o.set("id", st.id)?;
            o.set("state", tag_state_js(st.state))?;
            if let Some(k) = st.into {
                o.set("into", text_to_js(k)?)?;
            }
            list.push(Some(o));
        }
        unsafe { Vec::<Option<Object>>::to_napi_value(raw_env, list) }
    }
}

pub struct TagFeed(Vec<(u64, u64)>, bool, u64);

impl ToNapiValue for TagFeed {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let env = Env::from_raw(raw_env);
        let mut entries = Vec::with_capacity(val.0.len());
        for (pos, id) in val.0 {
            let mut o = Object::new(&env)?;
            o.set("pos", pos)?;
            o.set("id", id)?;
            entries.push(o);
        }
        let mut obj = Object::new(&env)?;
        obj.set("entries", entries)?;
        obj.set("more", val.1)?;
        obj.set("end", val.2)?;
        unsafe { Object::to_napi_value(raw_env, obj) }
    }
}

fn tag_query_from_js(q: &Object) -> Result<tags::Query> {
    let sort = match q.get::<Unknown>("sort")? {
        Some(v) => integer("sort", v)?,
        None => return Err(invalid("a tag page needs a sort".into())),
    };
    if sort >= tags::SORTS {
        return Err(invalid(format!("no tag sort {sort}")));
    }
    let text = |name: &str| -> Result<Option<Vec<u8>>> {
        match q.get::<Unknown>(name)? {
            Some(v) => Ok(Some(string(name, v)?)),
            None => Ok(None),
        }
    };
    let num = |name: &str, default: u64| -> Result<u64> {
        match q.get::<Unknown>(name)? {
            Some(v) => integer(name, v),
            None => Ok(default),
        }
    };
    Ok(tags::Query {
        sort,
        folders: q.get::<bool>("folders")?.unwrap_or(false),
        used: q.get::<bool>("used")?.unwrap_or(false),
        folder_type: text("folderType")?,
        search: text("search")?,
        name: text("name")?,
        contains: text("contains")?,
        ids: ids_arg("ids", q.get("ids")?)?,
        after: q
            .get::<Uint8Array>("after")?
            .map(|c| c.to_vec())
            .filter(|c| !c.is_empty()),
        limit: num("limit", 50)? as usize,
        cap: num("cap", tags::WORK_CAP)?,
        reverse: q.get::<bool>("reverse")?.unwrap_or(false),
        ordered: q.get::<bool>("ordered")?,
        unstamped: match q.get::<Unknown>("unstamped")? {
            Some(v) => Some(integer("unstamped", v)?),
            None => None,
        },
    })
}

pub struct LibrarySearched(library_search::Searched);

impl ToNapiValue for LibrarySearched {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let env = Env::from_raw(raw_env);
        let p = val.0;
        let mut obj = Object::new(&env)?;
        obj.set("ids", p.ids)?;
        obj.set("scores", p.scores)?;
        obj.set("total", p.total as f64)?;
        obj.set("totalExact", p.total_exact)?;
        obj.set("more", p.more)?;
        if let Some(c) = p.cursor {
            obj.set("cursor", Buffer::from(c))?;
        }
        if let Some(n) = p.next {
            let mut o = Object::new(&env)?;
            match n {
                library_search::Resume::Score(score, doc) => {
                    o.set("score", score)?;
                    o.set("doc", doc)?;
                }
                library_search::Resume::Tied(score, cursor) => {
                    o.set("tied", score)?;
                    o.set("cursor", Buffer::from(cursor))?;
                }
                library_search::Resume::Below(score) => {
                    o.set("below", score)?;
                }
            }
            if let Some(w) = p.weights {
                o.set("weights", w)?;
            }
            obj.set("next", o)?;
        }
        unsafe { Object::to_napi_value(raw_env, obj) }
    }
}

pub struct LibraryPage(library_query::Page);

impl ToNapiValue for LibraryPage {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let env = Env::from_raw(raw_env);
        let p = val.0;
        let mut obj = Object::new(&env)?;
        obj.set("ids", p.ids)?;
        if let Some(t) = p.total {
            obj.set("total", t as f64)?;
        }
        obj.set("totalExact", p.total_exact)?;
        obj.set("more", p.more)?;
        if let Some(c) = p.cursor {
            obj.set("cursor", Buffer::from(c))?;
        }
        unsafe { Object::to_napi_value(raw_env, obj) }
    }
}

pub struct LibraryEntities(Vec<Option<library_query::Entity>>);

fn entity_js<'env>(env: &'env Env, e: library_query::Entity) -> Result<Object<'env>> {
    let mut o = Object::new(env)?;
    o.set("id", e.id)?;
    o.set("type", e.kind as f64)?;
    o.set("key", text_to_js(e.key)?)?;
    o.set("added", e.added)?;
    o.set("version", e.version)?;
    o.set("fav", e.fav)?;
    o.set("tags", e.tags)?;
    let mut values = Vec::with_capacity(e.values.len());
    for (f, v) in e.values {
        let mut vo = Object::new(env)?;
        match f {
            FieldRef::Code(c) => vo.set("field", c as f64)?,
            FieldRef::Key(k) => vo.set("field", text_to_js(k)?)?,
        }
        match v {
            library_query::Stored::Text(t) => vo.set("text", text_to_js(t)?)?,
            library_query::Stored::Json(j) => vo.set("json", text_to_js(j)?)?,
        }
        values.push(vo);
    }
    o.set("values", values)?;
    let mut items = Vec::with_capacity(e.items.len());
    for (list, item, position) in e.items {
        let mut io = Object::new(env)?;
        io.set("list", list as f64)?;
        io.set("item", item as f64)?;
        io.set("position", position as f64)?;
        items.push(io);
    }
    o.set("items", items)?;
    if let Some(n) = e.data_size {
        o.set("dataSize", n as f64)?;
    }
    if let Some(ms) = e.create_ms {
        o.set("createMs", ms)?;
    }
    let mut hashes = Vec::with_capacity(e.hashes.len());
    for (which, h) in e.hashes {
        let mut ho = Object::new(env)?;
        ho.set("which", which as f64)?;
        ho.set("hash", Buffer::from(h))?;
        hashes.push(ho);
    }
    o.set("hashes", hashes)?;
    if let Some(order) = e.tag_order {
        match order {
            Some(v) => o.set("tagOrder", v)?,
            None => o.set("tagOrder", napi::bindgen_prelude::Null)?,
        }
    }
    if let Some((book, k, version)) = e.link {
        let mut lo = Object::new(env)?;
        lo.set("book", book)?;
        lo.set("key", text_to_js(k)?)?;
        lo.set("version", version)?;
        o.set("link", lo)?;
    }
    if let Some(x) = e.entry_index {
        o.set("entryIndex", x)?;
    }
    Ok(o)
}

impl ToNapiValue for LibraryEntities {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let env = Env::from_raw(raw_env);
        let mut list = Vec::with_capacity(val.0.len());
        for e in val.0 {
            list.push(match e {
                Some(e) => Some(entity_js(&env, e)?),
                None => None,
            });
        }
        unsafe { Vec::<Option<Object>>::to_napi_value(raw_env, list) }
    }
}

pub struct CardPreview {
    character: Option<library_query::Entity>,
    book: Option<library_query::Entity>,
    entries: Vec<(library_query::Entity, u64)>,
}

impl ToNapiValue for CardPreview {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let env = Env::from_raw(raw_env);
        let mut o = Object::new(&env)?;
        match val.character {
            Some(e) => o.set("character", entity_js(&env, e)?)?,
            None => o.set("character", napi::bindgen_prelude::Null)?,
        }
        match val.book {
            Some(e) => o.set("book", entity_js(&env, e)?)?,
            None => o.set("book", napi::bindgen_prelude::Null)?,
        }
        let mut entries = Vec::with_capacity(val.entries.len());
        for (e, position) in val.entries {
            let mut eo = Object::new(&env)?;
            eo.set("entity", entity_js(&env, e)?)?;
            eo.set("position", position as f64)?;
            entries.push(eo);
        }
        o.set("entries", entries)?;
        unsafe { Object::to_napi_value(raw_env, o) }
    }
}

pub struct BookWithEntriesJs(crate::store::books::BookWithEntries);

fn book_with_entries_js<'env>(env: &'env Env, b: crate::store::books::BookWithEntries) -> Result<Object<'env>> {
    let mut o = Object::new(env)?;
    o.set("id", b.id)?;
    match b.entity {
        Some(e) => o.set("entity", entity_js(env, e)?)?,
        None => o.set("entity", napi::bindgen_prelude::Null)?,
    }
    let mut entries = Vec::with_capacity(b.entries.len());
    for (e, position) in b.entries {
        let mut x = Object::new(env)?;
        x.set("entity", entity_js(env, e)?)?;
        x.set("position", position as f64)?;
        entries.push(x);
    }
    o.set("entries", entries)?;
    if let Some(original) = b.original {
        o.set("original", book_with_entries_js(env, *original)?)?;
    }
    Ok(o)
}

impl ToNapiValue for BookWithEntriesJs {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let env = Env::from_raw(raw_env);
        let o = book_with_entries_js(&env, val.0)?;
        unsafe { Object::to_napi_value(raw_env, o) }
    }
}

fn library_query_from_js(q: &Object, sorted: bool) -> Result<library_query::Query> {
    use library_query::{Filter, RangeField, Sort};
    let tags = |name: &str| ids_arg(name, q.get(name)?).map(Option::unwrap_or_default);
    let mut ranges = Vec::new();
    for r in q.get::<Vec<Object>>("ranges")?.unwrap_or_default() {
        let field = match r.get::<Unknown>("field")? {
            Some(v) if v.get_type()? == ValueType::String => {
                match String::from_unknown(v)?.as_str() {
                    "create_date" => RangeField::Created,
                    "date_last_chat" => RangeField::LastChat,
                    "chat_size" => RangeField::ChatSize,
                    "data_size" => RangeField::Data,
                    "closed_folders" => RangeField::ClosedFolders,
                    other => return Err(invalid(format!("no range field {other}"))),
                }
            }
            Some(v) => RangeField::Tag(integer("field", v)?),
            None => return Err(invalid("a range needs a field".into())),
        };
        ranges.push((field, r.get::<f64>("min")?, r.get::<f64>("max")?));
    }
    let world = match q.get::<Unknown>("world")? {
        Some(v) => Some(string("world", v)?),
        None => None,
    };
    let filter = Filter {
        characters: q.get::<bool>("characters")?.unwrap_or(false),
        groups: q.get::<bool>("groups")?.unwrap_or(false),
        fav: q.get::<bool>("fav")?,
        all_tags: tags("allTags")?,
        any_tags: tags("anyTags")?,
        no_tags: tags("noTags")?,
        world,
        ranges,
        ids: ids_arg("ids", q.get("ids")?)?,
        not_ids: tags("notIds")?,
    };
    let s: Option<Object> = q.get("sort")?;
    let Some(s) = s.filter(|_| sorted) else {
        if sorted {
            return Err(invalid("a library page needs a sort".into()));
        }
        return library_query_rest(
            q,
            filter,
            Sort::Key {
                sort: library::BY_NAME,
                desc: false,
            },
        );
    };
    let desc = s.get::<bool>("desc")?.unwrap_or(false);
    let sort = if let Some(k) = s.get::<Unknown>("key")? {
        let key = integer("key", k)?;
        if key >= library::SORTS {
            return Err(invalid(format!("no sort key {key}")));
        }
        Sort::Key { sort: key, desc }
    } else if s.get::<bool>("fav")?.unwrap_or(false) {
        Sort::Fav { desc }
    } else if let Some(seed) = s.get::<Unknown>("seed")? {
        let seed = match seed.get_type()? {
            ValueType::BigInt => BigInt::from_unknown(seed)?.get_u64().1,
            _ => f64::from_unknown(seed)?.trunc() as i64 as u64,
        };
        Sort::Random { seed, desc }
    } else {
        return Err(invalid(
            "a sort is { key }, { fav: true } or { seed }".into(),
        ));
    };
    library_query_rest(q, filter, sort)
}

fn library_query_rest(
    q: &Object,
    filter: library_query::Filter,
    sort: library_query::Sort,
) -> Result<library_query::Query> {
    let num = |name: &str, default: u64| -> Result<u64> {
        match q.get::<Unknown>(name)? {
            Some(v) => integer(name, v),
            None => Ok(default),
        }
    };
    Ok(library_query::Query {
        filter,
        sort,
        offset: num("offset", 0)?,
        limit: num("limit", 500)? as usize,
        cursor: q
            .get::<Uint8Array>("cursor")?
            .map(|c| c.to_vec())
            .filter(|c| !c.is_empty()),
        count: q.get::<bool>("count")?.unwrap_or(false),
        cap: num("cap", 20_000)?,
    })
}

fn weights_from_js(a: &Object) -> Result<Option<Vec<f64>>> {
    let Some(w) = a.get::<Vec<f64>>("weights")? else {
        return Ok(None);
    };
    if w.iter().any(|x| !x.is_finite()) {
        return Err(invalid("after.weights must be finite numbers".into()));
    }
    Ok(Some(w))
}

fn resume_from_js(a: &Object) -> Result<library_search::Resume> {
    if let Some(t) = a.get::<f64>("tied")? {
        let c: Buffer = a
            .get("cursor")?
            .ok_or_else(|| invalid("after.tied needs a cursor".into()))?;
        return Ok(library_search::Resume::Tied(t, c.to_vec()));
    }
    if let Some(b) = a.get::<f64>("below")? {
        return Ok(library_search::Resume::Below(b));
    }
    let score: f64 = a
        .get("score")?
        .ok_or_else(|| invalid("after needs a score".into()))?;
    let doc = integer(
        "doc",
        a.get::<Unknown>("doc")?
            .ok_or_else(|| invalid("after needs a doc".into()))?,
    )?;
    Ok(library_search::Resume::Score(score, doc))
}

pub struct SearchPage(Found);

impl ToNapiValue for SearchPage {
    unsafe fn to_napi_value(raw_env: sys::napi_env, val: Self) -> Result<sys::napi_value> {
        let env = Env::from_raw(raw_env);
        let f = val.0;
        let next = f.hits.last().filter(|_| f.more).map(|h| (h.rank, h.doc));
        let weights = f.weights;
        let mut hits = Vec::with_capacity(f.hits.len());
        for h in f.hits {
            let mut o = Object::new(&env)?;
            o.set("doc", h.doc)?;
            o.set("score", h.score)?;
            hits.push(o);
        }
        let mut obj = Object::new(&env)?;
        obj.set("hits", hits)?;
        obj.set("total", f.total as f64)?;
        obj.set("totalExact", f.total_exact)?;
        obj.set("pageExact", f.page_exact)?;
        obj.set("more", f.more)?;
        if let Some((score, doc)) = next {
            let mut n = Object::new(&env)?;
            n.set("score", score)?;
            n.set("doc", doc)?;
            if let Some(w) = weights {
                n.set("weights", w)?;
            }
            obj.set("next", n)?;
        }
        unsafe { Object::to_napi_value(raw_env, obj) }
    }
}

fn ids_arg(name: &str, v: Option<Vec<Unknown>>) -> Result<Option<Vec<u64>>> {
    v.map(|xs| xs.into_iter().map(|x| integer(name, x)).collect())
        .transpose()
}

fn chips_from_js(a: &Object) -> Result<Vec<crate::store::world_search::Chip>> {
    use crate::store::world_search::{Chip, Depth};
    let mut chips = Vec::new();
    for chip in a.get::<Vec<Object>>("chips")?.unwrap_or_default() {
        let depth = match chip.get::<String>("depth")?.as_deref() {
            Some("directly") => Depth::Directly,
            Some("anyDepth") => Depth::AnyDepth,
            _ => return Err(invalid("a chip's depth is directly or anyDepth".into())),
        };
        chips.push(Chip {
            kind: req_integer(&chip, "kind")?,
            target: req_integer(&chip, "target")?,
            depth,
        });
    }
    Ok(chips)
}

fn selected_from_js(a: &Object, book: u64) -> Result<crate::store::world_search::Selected> {
    use crate::store::world_search::Selected;
    Ok(match a.get::<String>("selected")?.as_deref() {
        Some("entries") => Selected::Entries(integers(a, "entries")?),
        Some("world") => Selected::World,
        Some("filter") => Selected::Filter {
            clauses: clauses_from_js(a, Scope::book(book))?,
            chips: chips_from_js(a)?,
        },
        _ => return Err(invalid("selected is entries, world or filter".into())),
    })
}

fn clauses_from_js(q: &Object, scope: Scope) -> Result<Vec<Clause>> {
    let nfields = scope.fields().len() as u64;
    let mut clauses = Vec::new();
    for c in q.get::<Vec<Object>>("clauses")?.unwrap_or_default() {
        let text = string(
            "text",
            c.get::<Unknown>("text")?
                .ok_or_else(|| invalid("a clause needs text".into()))?,
        )?;
        let fields = match c.get::<Vec<Unknown>>("fields")? {
            None => None,
            Some(fs) => Some(
                fs.into_iter()
                    .map(|f| {
                        let f = integer("field", f)?;
                        if f >= nfields {
                            return Err(invalid(format!("the scope has no field {f}")));
                        }
                        Ok(f as u32)
                    })
                    .collect::<Result<Vec<_>>>()?,
            ),
        };
        clauses.push(Clause {
            text,
            fields,
            negate: c.get::<bool>("negate")?.unwrap_or(false),
            quoted: c.get::<bool>("quoted")?.unwrap_or(false),
        });
    }
    Ok(clauses)
}

fn query_from_js(q: &Object) -> Result<Query> {
    let scope = match q.get::<Unknown>("scope")? {
        None => return Err(invalid("a search needs a scope".into())),
        Some(v) if v.get_type()? == ValueType::String => match String::from_unknown(v)?.as_str() {
            "library" => Scope::LIBRARY,
            "tags" => Scope::TAGS,
            "sessions" => Scope::SESSIONS,
            other => return Err(invalid(format!("no search scope {other}"))),
        },
        Some(v) => {
            let o = Object::from_unknown(v)?;
            if let Some(owner) = o.get::<Unknown>("chat")? {
                Scope::chat(integer("chat", owner)?)
            } else if let Some(book) = o.get::<Unknown>("book")? {
                Scope::book(integer("book", book)?)
            } else {
                return Err(invalid(
                    "a search scope is 'library', 'tags', 'sessions', { chat: owner } or { book }"
                        .into(),
                ));
            }
        }
    };
    let clauses = clauses_from_js(q, scope)?;
    let mut filters = Vec::new();
    if let Some(f) = q.get::<Object>("filters")? {
        if let Some(t) = ids_arg("allTags", f.get("allTags")?)? {
            filters.push(Filter::AllTags(t));
        }
        if let Some(t) = ids_arg("anyTag", f.get("anyTag")?)? {
            filters.push(Filter::AnyTag(t));
        }
        if let Some(t) = ids_arg("noTag", f.get("noTag")?)? {
            filters.push(Filter::NoTag(t));
        }
        if let Some(t) = ids_arg("ids", f.get("ids")?)? {
            filters.push(Filter::Ids(t));
        }
        if let Some(t) = ids_arg("notIds", f.get("notIds")?)? {
            filters.push(Filter::NotIds(t));
        }
    }
    let limit = match q.get::<Unknown>("limit")? {
        Some(v) => integer("limit", v)? as usize,
        None => return Err(invalid("a search needs a limit".into())),
    };
    let (after, weights) = match q.get::<Object>("after")? {
        None => (None, None),
        Some(a) => {
            let score: f64 = a
                .get("score")?
                .ok_or_else(|| invalid("after needs a score".into()))?;
            let doc = integer(
                "doc",
                a.get::<Unknown>("doc")?
                    .ok_or_else(|| invalid("after needs a doc".into()))?,
            )?;
            (Some(After::Score(score, doc)), weights_from_js(&a)?)
        }
    };
    Ok(Query {
        scope,
        clauses,
        filters,
        order: Order::Relevance,
        limit,
        after,
        weights,
        limits: Limits::default(),
    })
}

#[napi(object)]
pub struct StoreStats {
    pub log_rounds: f64,
    pub log_bytes: f64,
    pub runs: f64,
    pub run_bytes: f64,
    pub flushes: f64,
    pub merges: f64,
    pub flush_bytes: f64,
    pub merge_bytes: f64,
    pub replay_bytes: f64,
    pub replay_ms: f64,
    pub cleaned_files: f64,
    pub relocated_bytes: f64,
    pub removed_bytes: f64,
}

fn position_arg(p: BigInt) -> Result<u64> {
    match p.get_u64() {
        (false, n, true) => Ok(n),
        _ => Err(invalid(
            "a position is a non-negative BigInt below 2^64".into(),
        )),
    }
}

#[napi]
impl Store {
    #[napi(ts_return_type = "Promise<Store>")]
    pub fn open(dir: String) -> AsyncTask<OpenTask> {
        AsyncTask::new(OpenTask(PathBuf::from(dir)))
    }

    /// The store in `dir` for reads only (`crate::store::Store::open_read_only`)
    #[napi(ts_return_type = "Promise<Store>")]
    pub fn open_read_only(dir: String) -> AsyncTask<OpenReadOnlyTask> {
        AsyncTask::new(OpenReadOnlyTask(PathBuf::from(dir)))
    }

    #[napi]
    pub fn open_sync(dir: String) -> Result<Store> {
        Ok(Store {
            store: open_shared(Path::new(&dir)).map_err(store_error)?,
        })
    }

    #[napi(ts_return_type = "Promise<void>")]
    pub fn ready<'env>(&self, env: &'env Env) -> Result<Object<'env>> {
        derived(env, &self.store, |s| s.wait_ready())
    }

    #[napi(
        ts_args_type = "records: object[]",
        ts_return_type = "Promise<bigint[] | { conflict: string, of: string, basis: bigint | null, now: bigint | null }>"
    )]
    /// Resolves to the records' positions, or to `{ conflict }` when a basis is stale (`crate::store::basis`)
    pub fn commit<'env>(&self, env: &'env Env, records: Vec<Object>) -> Result<Object<'env>> {
        let (records, bases): (Vec<Record>, Vec<Option<Basis>>) = records
            .iter()
            .map(based_record_from_js)
            .collect::<Result<Vec<_>>>()?
            .into_iter()
            .unzip();
        let (deferred, promise) = env.create_deferred()?;
        self.store.commit_from(
            records,
            bases.into_iter().flatten().collect(),
            Box::new(move |result| {
                let committed = match result {
                    Ok(positions) => Ok(Committed::At(positions)),
                    Err(StoreError::Conflict(stale)) => Ok(Committed::Conflict(stale)),
                    Err(e) => Err(store_error(e)),
                };
                match committed {
                    Ok(c) => deferred.resolve(move |_| Ok(c)),
                    Err(e) => deferred.reject(e),
                }
            }),
        );
        Ok(promise)
    }

    #[napi(
        ts_args_type = "puts: object[], now: number, granularity: number",
        ts_return_type = "Promise<void>"
    )]
    pub fn token_cache_put<'env>(
        &self,
        env: &'env Env,
        puts: Vec<Object>,
        now: f64,
        granularity: f64,
    ) -> Result<Object<'env>> {
        let puts = puts
            .iter()
            .map(|o| {
                Ok(crate::store::token_cache::Put {
                    table: req_integer(o, "table")?,
                    identity: bytes_of(o, "identity")?,
                    hash: bytes_of(o, "hash")?,
                    value: bytes_of(o, "value")?,
                    replace: o.get::<bool>("replace")?.unwrap_or(false),
                })
            })
            .collect::<Result<Vec<_>>>()?;
        let (deferred, promise) = env.create_deferred()?;
        self.store.token_cache_put(
            puts,
            now as u64,
            granularity as u64,
            Box::new(move |r| match r {
                Ok(()) => deferred.resolve(|_| Ok(())),
                Err(e) => deferred.reject(store_error(e)),
            }),
        );
        Ok(promise)
    }

    #[napi(ts_return_type = "Promise<boolean>")]
    pub fn token_cache_evict<'env>(
        &self,
        env: &'env Env,
        table: u32,
        cap: f64,
        batch: u32,
    ) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        self.store.token_cache_evict(
            u64::from(table),
            cap as u64,
            batch as usize,
            Box::new(move |r| match r {
                Ok(more) => deferred.resolve(move |_| Ok(more)),
                Err(e) => deferred.reject(store_error(e)),
            }),
        );
        Ok(promise)
    }

    #[napi(ts_return_type = "Promise<boolean>")]
    pub fn pairs_step<'env>(&self, env: &'env Env) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        self.store.pairs_step(Box::new(move |r| match r {
            Ok(more) => deferred.resolve(move |_| Ok(more)),
            Err(e) => deferred.reject(store_error(e)),
        }));
        Ok(promise)
    }

    #[napi(ts_args_type = "batch: number", ts_return_type = "Promise<boolean>")]
    pub fn greeting_index_step<'env>(&self, env: &'env Env, batch: u32) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        self.store.greeting_index_step(batch.max(1) as usize, Box::new(move |r| match r {
            Ok(more) => deferred.resolve(move |_| Ok(more)),
            Err(e) => deferred.reject(store_error(e)),
        }));
        Ok(promise)
    }

    #[napi(ts_args_type = "batch: number", ts_return_type = "Promise<boolean>")]
    pub fn identity_index_step<'env>(&self, env: &'env Env, batch: u32) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        self.store.identity_index_step(batch.max(1) as usize, Box::new(move |r| match r {
            Ok(more) => deferred.resolve(move |_| Ok(more)),
            Err(e) => deferred.reject(store_error(e)),
        }));
        Ok(promise)
    }

    #[napi(ts_args_type = "batch: number", ts_return_type = "Promise<boolean>")]
    pub fn opening_index_step<'env>(&self, env: &'env Env, batch: u32) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        self.store.opening_index_step(batch.max(1) as usize, Box::new(move |r| match r {
            Ok(more) => deferred.resolve(move |_| Ok(more)),
            Err(e) => deferred.reject(store_error(e)),
        }));
        Ok(promise)
    }

    #[napi(ts_args_type = "batch: number", ts_return_type = "Promise<boolean>")]
    pub fn opening_order_step<'env>(&self, env: &'env Env, batch: u32) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        self.store.opening_order_step(batch.max(1) as usize, Box::new(move |r| match r {
            Ok(more) => deferred.resolve(move |_| Ok(more)),
            Err(e) => deferred.reject(store_error(e)),
        }));
        Ok(promise)
    }

    #[napi(ts_args_type = "batch: number", ts_return_type = "Promise<boolean>")]
    pub fn message_order_conversion_step<'env>(&self, env: &'env Env, batch: u32) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        self.store.message_order_conversion_step(
            batch.max(1) as usize,
            Box::new(move |r| match r {
                Ok(more) => deferred.resolve(move |_| Ok(more)),
                Err(e) => deferred.reject(store_error(e)),
            }),
        );
        Ok(promise)
    }

    #[napi(ts_args_type = "batch: number", ts_return_type = "Promise<boolean>")]
    pub fn recent_history_build_step<'env>(&self, env: &'env Env, batch: u32) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        self.store.recent_history_build_step(batch.max(1) as usize, Box::new(move |r| match r {
            Ok(more) => deferred.resolve(move |_| Ok(more)),
            Err(e) => deferred.reject(store_error(e)),
        }));
        Ok(promise)
    }

    #[napi(
        ts_args_type = "after: Buffer | null, batch: number",
        ts_return_type = "Promise<Buffer | null>"
    )]
    pub fn book_stats_recount_step<'env>(
        &self,
        env: &'env Env,
        after: Option<Buffer>,
        batch: u32,
    ) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        self.store.book_stats_recount_step(
            after.map(|b| b.to_vec()),
            batch.max(1) as usize,
            Box::new(move |r| match r {
                Ok(next) => deferred.resolve(move |_| Ok(next.map(Buffer::from))),
                Err(e) => deferred.reject(store_error(e)),
            }),
        );
        Ok(promise)
    }

    #[napi(
        ts_args_type = "after: bigint | null, batch: number",
        ts_return_type = "Promise<bigint | null>"
    )]
    pub fn sets_and_versions_conversion_step<'env>(
        &self,
        env: &'env Env,
        after: Option<BigInt>,
        batch: u32,
    ) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        self.store.sets_and_versions_conversion_step(
            after.map(|b| b.get_u64().1),
            batch.max(1) as usize,
            Box::new(move |r| match r {
                Ok(next) => deferred.resolve(move |_| Ok(next.map(BigInt::from))),
                Err(e) => deferred.reject(store_error(e)),
            }),
        );
        Ok(promise)
    }

    #[napi(
        ts_args_type = "after: Buffer | null, batch: number",
        ts_return_type = "Promise<Buffer | null>"
    )]
    pub fn world_order_conversion_step<'env>(
        &self,
        env: &'env Env,
        after: Option<Buffer>,
        batch: u32,
    ) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        self.store.world_order_conversion_step(
            after.map(|b| b.to_vec()),
            batch.max(1) as usize,
            Box::new(move |r| match r {
                Ok(next) => deferred.resolve(move |_| Ok(next.map(Buffer::from))),
                Err(e) => deferred.reject(store_error(e)),
            }),
        );
        Ok(promise)
    }

    #[napi(
        ts_args_type = "limit: number",
        ts_return_type = "Promise<{ book: bigint, entry: bigint, changedSources: bigint[], more: boolean } | null>"
    )]
    pub fn worldbuilding_relation_step<'env>(&self, env: &'env Env, limit: u32) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        self.store.worldbuilding_relation_step(
            limit.max(1) as usize,
            Box::new(move |r| match r {
                Ok(step) => deferred.resolve(move |_| {
                    use crate::store::chat_query::Js;
                    Ok(JsTree(match step {
                        None => Js::Null,
                        Some(step) => Js::Obj(vec![
                            ("book", Js::Big(step.book)),
                            ("entry", Js::Big(step.entry)),
                            (
                                "changedSources",
                                Js::Arr(step.changed_sources.into_iter().map(Js::Big).collect()),
                            ),
                            ("more", Js::Bool(step.more)),
                        ]),
                    }))
                }),
                Err(e) => deferred.reject(store_error(e)),
            }),
        );
        Ok(promise)
    }

    #[napi(ts_return_type = "Promise<object>")]
    pub fn read(&self, position: BigInt) -> Result<AsyncTask<ReadTask>> {
        Ok(AsyncTask::new(ReadTask(
            self.store.clone(),
            position_arg(position)?,
        )))
    }

    #[napi(ts_return_type = "Promise<{ records: object[], next: bigint }>")]
    pub fn feed(&self, from: BigInt, limit: u32) -> Result<AsyncTask<FeedTask>> {
        Ok(AsyncTask::new(FeedTask(
            self.store.clone(),
            position_arg(from)?,
            limit as usize,
        )))
    }

    /// A character and its own book of `slot` as they will be once `records` are committed, their bases aside.
    #[napi(
        ts_args_type = "records: object[], character: bigint | number, slot: string",
        ts_return_type = "Promise<{ character: object | null, book: object | null, entries: { entity: object, position: number }[] }>"
    )]
    pub fn card_preview<'env>(
        &self,
        env: &'env Env,
        records: Vec<Object>,
        character: Unknown,
        slot: String,
    ) -> Result<Object<'env>> {
        let records = records
            .iter()
            .map(|r| based_record_from_js(r).map(|(rec, _)| rec))
            .collect::<Result<Vec<_>>>()?;
        let character = integer("character", character)?;
        derived(env, &self.store, move |s| {
            s.preview(records, |v| {
                use crate::store::{books, library};
                let owner = library_query::entity(v, character)?;
                let book_key = format!("{character}:{slot}");
                let Some(book) = library::entity_by_key(v, books::OWNED, book_key.as_bytes())?
                else {
                    return Ok(CardPreview {
                        character: owner,
                        book: None,
                        entries: Vec::new(),
                    });
                };
                let mut entries = Vec::new();
                for (id, position) in books::all_entries(v, book)? {
                    if let Some(e) = library_query::entity(v, id)? {
                        entries.push((e, position));
                    }
                }
                Ok(CardPreview {
                    character: owner,
                    book: library_query::entity(v, book)?,
                    entries,
                })
            })
        })
    }

}

fn library_entities_args(
    ids: Vec<Unknown>,
    only: Option<Object>,
) -> Result<(Vec<u64>, Option<library_query::Only>)> {
    let ids = ids
        .into_iter()
        .map(|v| integer("id", v))
        .collect::<Result<Vec<_>>>()?;
    let only = match only {
        None => None,
        Some(o) => {
            let mut fields = Vec::new();
            for v in o.get::<Vec<Unknown>>("fields")?.unwrap_or_default() {
                fields.push(match v.get_type()? {
                    ValueType::String => FieldRef::Key(string("field", v)?),
                    _ => FieldRef::Code(integer("field", v)?),
                });
            }
            let lists = o
                .get::<Vec<Unknown>>("lists")?
                .unwrap_or_default()
                .into_iter()
                .map(|v| integer("list", v))
                .collect::<Result<Vec<_>>>()?;
            Some(library_query::Only { fields, lists })
        }
    };
    Ok((ids, only))
}

fn library_keys(keys: Vec<Vec<Unknown>>) -> Result<Vec<(u64, Vec<u8>)>> {
    keys.into_iter()
        .map(|pair| {
            let mut it = pair.into_iter();
            let (Some(t), Some(k), None) = (it.next(), it.next(), it.next()) else {
                return Err(invalid("a key is [type, key]".into()));
            };
            Ok((integer("type", t)?, string("key", k)?))
        })
        .collect()
}

#[napi]
impl Store {

    #[napi]
    pub fn durable_end(&self) -> u64 {
        self.store.durable_end()
    }

    #[napi]
    pub fn stats(&self) -> StoreStats {
        let s = self.store.stats();
        StoreStats {
            log_rounds: s.log_rounds as f64,
            log_bytes: s.log_bytes as f64,
            runs: s.ks.runs as f64,
            run_bytes: s.ks.run_bytes as f64,
            flushes: s.ks.flushes as f64,
            merges: s.ks.merges as f64,
            flush_bytes: s.ks.flush_bytes as f64,
            merge_bytes: s.ks.merge_bytes as f64,
            replay_bytes: s.replay_bytes as f64,
            replay_ms: s.replay_micros as f64 / 1000.0,
            cleaned_files: s.cleaned_files as f64,
            relocated_bytes: s.relocated_bytes as f64,
            removed_bytes: s.removed_bytes as f64,
        }
    }

    #[napi]
    pub fn load(&self, budget: Option<f64>) -> Result<Load> {
        let budget = match budget {
            Some(b) if b.is_finite() && b >= 1.0 => Some(b as usize),
            Some(_) => {
                return Err(invalid(
                    "a load's budget is a number of bytes, at least 1".into(),
                ));
            }
            None => None,
        };
        let loader = self.store.loader_in(budget).map_err(store_error)?;
        Ok(Load {
            loader: Arc::new(std::sync::Mutex::new(Some(loader))),
        })
    }

    #[napi]
    pub fn snapshot(&self) -> Snapshot {
        Snapshot {
            pin: Some(Arc::new(Pin {
                store: self.store.clone(),
                at: Mutex::new(None),
            })),
        }
    }

    #[napi(ts_return_type = "Promise<void>")]
    pub fn close(&self) -> AsyncTask<CloseTask> {
        AsyncTask::new(CloseTask(self.store.clone()))
    }
}

/// The store at one state, for reads: every read through one snapshot sees the state it was taken at, which is the
/// state when its first read runs. `release` lets the store drop what only it still holds; reads already started
/// finish at its state.
#[napi]
pub struct Snapshot {
    pin: Option<Arc<Pin>>,
}

struct Pin {
    store: Arc<Inner>,
    at: Mutex<Option<Arc<crate::store::Snapshot>>>,
}

impl Pin {
    fn get(&self) -> StoreResult<Arc<crate::store::Snapshot>> {
        let mut at = self.at.lock().unwrap();
        if let Some(s) = &*at {
            return Ok(s.clone());
        }
        let s = Arc::new(self.store.snapshot()?);
        *at = Some(s.clone());
        Ok(s)
    }
}

impl Snapshot {
    fn pin(&self) -> Result<Arc<Pin>> {
        self.pin
            .clone()
            .ok_or_else(|| invalid("this snapshot was released".into()))
    }

    fn reading<'env, T, F>(&self, env: &'env Env, query: F) -> Result<Object<'env>>
    where
        T: ToNapiValue + Send + 'static,
        F: FnOnce(&crate::store::Snapshot) -> StoreResult<T> + Send + 'static,
    {
        let pin = self.pin()?;
        let store = pin.store.clone();
        derived(env, &store, move |_| query(&*pin.get()?))
    }

    fn now(&self) -> Result<Arc<crate::store::Snapshot>> {
        self.pin()?.get().map_err(store_error)
    }
}

#[napi]
impl Snapshot {
    #[napi]
    pub fn release(&mut self) {
        self.pin = None;
    }

    #[napi(ts_args_type = "key: string", ts_return_type = "any")]
    pub fn world_book_sync(&self, key: Unknown) -> Result<Option<BookWithEntriesJs>> {
        let key = string("key", key)?;
        Ok(self.now()?
            .world_book(&key)
            .map_err(store_error)?
            .map(BookWithEntriesJs))
    }

    #[napi(ts_args_type = "key: string")]
    pub fn world_book_exists_sync(&self, key: Unknown) -> Result<bool> {
        let key = string("key", key)?;
        self.now()?.world_book_exists(&key).map_err(store_error)
    }

    #[napi(ts_return_type = "Promise<number>")]
    pub fn pairs_mode<'env>(&self, env: &'env Env) -> Result<Object<'env>> {
        self.reading(env, |s| s.pairs_mode().map(|m| m as u32))
    }

    #[napi(ts_return_type = "Promise<boolean | null>")]
    pub fn fav<'env>(&self, env: &'env Env, entity: Unknown) -> Result<Object<'env>> {
        let e = integer("entity", entity)?;
        self.reading(env, move |s| s.fav(e))
    }

    #[napi(
        ts_args_type = "entity: bigint | number, field: number | string",
        ts_return_type = "Promise<string | null>"
    )]
    pub fn text<'env>(
        &self,
        env: &'env Env,
        entity: Unknown,
        field: Unknown,
    ) -> Result<Object<'env>> {
        let e = integer("entity", entity)?;
        let f = field_arg(field)?;
        self.reading(env, move |s| {
            s.text(e, &f)?
                .map(|b| text_to_js(b).map_err(|e| StoreError::Entry(e.to_string())))
                .transpose()
        })
    }

    #[napi(
        ts_args_type = "op: string, args: object",
        ts_return_type = "Promise<any>"
    )]
    pub fn chat_query<'env>(
        &self,
        env: &'env Env,
        op: String,
        args: Object,
    ) -> Result<Object<'env>> {
        let query = chat_query_job(op, &args)?;
        self.reading(env, query)
    }

    #[napi(ts_args_type = "op: string, args: object", ts_return_type = "any")]
    pub fn chat_query_sync(&self, op: String, args: Object) -> Result<JsTree> {
        chat_query_job(op, &args)?(&*self.now()?).map_err(store_error)
    }

    #[napi(
        ts_args_type = "query: object",
        ts_return_type = "Promise<{ hits: { message: bigint, score: number }[], scanned: bigint[], more: boolean, next?: { score: number, doc: bigint, weights?: number[] }, total: number, totalExact: boolean, scan?: bigint }>"
    )]
    pub fn chat_search_messages<'env>(
        &self,
        env: &'env Env,
        query: Object,
    ) -> Result<Object<'env>> {
        use crate::store::chat_query::Js;
        use crate::store::chat_search::{SCAN_BYTES, Start};
        let tree = req_integer(&query, "tree")?;
        let limit = req_integer(&query, "limit")? as usize;
        let clauses = clauses_from_js(&query, Scope::LIBRARY)?;
        let scan_bytes = opt_integer(&query, "scanBytes")?.unwrap_or(SCAN_BYTES);
        let start = match opt_integer(&query, "scanBelow")? {
            Some(m) => Start::ScanBelow(m),
            None => match query.get::<Object>("after")? {
                None => Start::Index {
                    after: None,
                    weights: None,
                },
                Some(a) => {
                    let score: f64 = a
                        .get("score")?
                        .ok_or_else(|| invalid("after needs a score".into()))?;
                    Start::Index {
                        after: Some((score, req_integer(&a, "doc")?)),
                        weights: weights_from_js(&a)?,
                    }
                }
            },
        };
        self.reading(env, move |s| {
            let m = s.chat_search_messages(tree, &clauses, start, limit, scan_bytes)?;
            let hits = m
                .hits
                .into_iter()
                .map(|(message, score)| {
                    Js::Obj(vec![
                        ("message", Js::Big(message)),
                        ("score", Js::Num(score)),
                    ])
                })
                .collect();
            let mut o = vec![
                ("hits", Js::Arr(hits)),
                (
                    "scanned",
                    Js::Arr(m.scanned.into_iter().map(Js::Big).collect()),
                ),
                ("more", Js::Bool(m.more)),
                ("total", Js::Num(m.total as f64)),
                ("totalExact", Js::Bool(m.total_exact)),
            ];
            if let Some((score, doc)) = m.next {
                let mut n = vec![("score", Js::Num(score)), ("doc", Js::Big(doc))];
                if let Some(w) = m.weights {
                    n.push(("weights", Js::Arr(w.into_iter().map(Js::Num).collect())));
                }
                o.push(("next", Js::Obj(n)));
            }
            if let Some(c) = m.scan {
                o.push(("scan", Js::Big(c)));
            }
            Ok(JsTree(Js::Obj(o)))
        })
    }

    /// A tree's list (`recent_history::listed`), searched: `hits` the rows that match, `scanned` those whose messages'
    /// text matches past the index; a row's `key` is its place in the list, `next` the row to go on after.
    #[napi(
        ts_args_type = "query: object",
        ts_return_type = "Promise<{ hits: { kind: 'at' | 'group' | 'bookmark', message: bigint | null, split: bigint | null, leaves: number, bookmark: bigint | null, key: [bigint, bigint, bigint] }[], scanned: { kind: 'at' | 'group' | 'bookmark', message: bigint | null, split: bigint | null, leaves: number, bookmark: bigint | null, key: [bigint, bigint, bigint] }[], more: boolean, next?: [bigint, bigint, bigint], exact: boolean, scan?: bigint }>"
    )]
    pub fn chat_search_list<'env>(&self, env: &'env Env, query: Object) -> Result<Object<'env>> {
        use crate::store::chat_query::Js;
        use crate::store::chat_search::{self, ListScan, ListStart, SCAN_BYTES};
        use crate::store::recent_history::{Entry, Listed};
        let tree = req_integer(&query, "tree")?;
        let limit = req_integer(&query, "limit")? as usize;
        let after = match query.get::<Vec<Unknown>>("after")? {
            None => None,
            Some(key) => {
                let mut it = key.into_iter();
                let (Some(a), Some(k), Some(x), None) = (it.next(), it.next(), it.next(), it.next()) else {
                    return Err(invalid("after is a row's key".into()));
                };
                Some((integer("after", a)?, integer("after", k)?, integer("after", x)?))
            }
        };
        let clauses = clauses_from_js(&query, Scope::LIBRARY)?;
        let scan = if query.get::<bool>("scan")?.unwrap_or(false) {
            Some(ListScan {
                bytes: opt_integer(&query, "scanBytes")?.unwrap_or(SCAN_BYTES),
            })
        } else {
            None
        };
        let bookmarks_only = query.get::<bool>("bookmarksOnly")?.unwrap_or(false);
        let start = match opt_integer(&query, "scanBelow")? {
            Some(m) => ListStart::ScanBelow(m),
            None => ListStart::Items { after },
        };
        let key_js = |(a, k, x): (u64, u64, u64)| Js::Arr(vec![Js::Big(a), Js::Big(k), Js::Big(x)]);
        self.reading(env, move |s| {
            let p = s.chat_search_list(tree, &clauses, start, limit, scan, bookmarks_only)?;
            let items = |items: Vec<chat_search::Item>| {
                Js::Arr(
                    items
                        .into_iter()
                        .map(|h| {
                            let (kind, split, leaves): (&[u8], Js, f64) = match h.listed {
                                Listed::Tip(Entry::At { .. }) => (b"at", Js::Null, 0.0),
                                Listed::Tip(Entry::Group { split, leaves, .. }) => {
                                    (b"group", split.map_or(Js::Null, Js::Big), leaves as f64)
                                }
                                Listed::Bookmark { .. } => (b"bookmark", Js::Null, 0.0),
                            };
                            Js::Obj(vec![
                                ("kind", Js::Text(kind.to_vec())),
                                ("message", h.at().map_or(Js::Null, Js::Big)),
                                ("split", split),
                                ("leaves", Js::Num(leaves)),
                                ("bookmark", h.bookmark.map_or(Js::Null, Js::Big)),
                                ("key", key_js(h.listed.key())),
                            ])
                        })
                        .collect(),
                )
            };
            let mut o = vec![
                ("hits", items(p.hits)),
                ("scanned", items(p.scanned)),
                ("more", Js::Bool(p.more)),
                ("exact", Js::Bool(p.exact)),
            ];
            if let Some(c) = p.scan {
                o.push(("scan", Js::Big(c)));
            }
            if let Some(k) = p.next {
                o.push(("next", key_js(k)));
            }
            Ok(JsTree(Js::Obj(o)))
        })
    }

    #[napi(
        ts_args_type = "op: string, args: object",
        ts_return_type = "Promise<any>"
    )]
    pub fn world_query<'env>(
        &self,
        env: &'env Env,
        op: String,
        args: Object,
    ) -> Result<Object<'env>> {
        let query = world_query_job(op, &args)?;
        self.reading(env, query)
    }

    #[napi(ts_args_type = "op: string, args: object", ts_return_type = "any")]
    pub fn world_query_sync(&self, op: String, args: Object) -> Result<JsTree> {
        world_query_job(op, &args)?(&*self.now()?).map_err(store_error)
    }

    #[napi(
        ts_args_type = "entity: bigint | number",
        ts_return_type = "Promise<bigint | null>"
    )]
    pub fn version<'env>(&self, env: &'env Env, entity: Unknown) -> Result<Object<'env>> {
        let e = integer("entity", entity)?;
        self.reading(env, move |s| s.version(e))
    }

    #[napi(
        ts_args_type = "query: object",
        ts_return_type = "Promise<{ hits: { doc: bigint, score: number }[], total: number, totalExact: boolean, pageExact: boolean, more: boolean, next?: { score: number, doc: bigint, weights?: number[] } }>"
    )]
    pub fn search<'env>(&self, env: &'env Env, query: Object) -> Result<Object<'env>> {
        let q = query_from_js(&query)?;
        self.reading(env, move |s| s.search(&q).map(SearchPage))
    }

    #[napi(
        ts_args_type = "query: object",
        ts_return_type = "Promise<{ ids: bigint[], total?: number, totalExact: boolean, more: boolean, cursor?: Buffer }>"
    )]
    pub fn library_page<'env>(&self, env: &'env Env, query: Object) -> Result<Object<'env>> {
        let q = library_query_from_js(&query, true)?;
        self.reading(env, move |s| {
            s.library_page(&q).map(LibraryPage)
        })
    }

    #[napi(
        ts_args_type = "query: object",
        ts_return_type = "{ ids: bigint[], total?: number, totalExact: boolean, more: boolean, cursor?: Buffer }"
    )]
    pub fn library_page_sync(&self, query: Object) -> Result<LibraryPage> {
        let q = library_query_from_js(&query, true)?;
        self.now()?
            .library_page(&q)
            .map(LibraryPage)
            .map_err(store_error)
    }

    #[napi(
        ts_args_type = "query: object",
        ts_return_type = "Promise<{ ids: bigint[], scores: number[], total: number, totalExact: boolean, more: boolean, cursor?: Buffer, next?: ({ score: number, doc: bigint } | { tied: number, cursor: Buffer } | { below: number }) & { weights?: number[] } }>"
    )]
    pub fn library_search<'env>(&self, env: &'env Env, query: Object) -> Result<Object<'env>> {
        let relevance = query.get::<bool>("relevance")?.unwrap_or(false);
        let sorted = !relevance || query.get::<Object>("sort")?.is_some();
        let q = library_query_from_js(&query, sorted)?;
        let clauses = clauses_from_js(&query, Scope::LIBRARY)?;
        let ordered = if relevance {
            let (after, weights) = match query.get::<Object>("after")? {
                None => (None, None),
                Some(a) => (Some(resume_from_js(&a)?), weights_from_js(&a)?),
            };
            library_search::Ordered::Relevance { after, weights }
        } else {
            library_search::Ordered::List
        };
        self.reading(env, move |s| {
            s.library_search(&q, &clauses, ordered).map(LibrarySearched)
        })
    }

    #[napi(
        ts_args_type = "ids: (bigint | number)[], only?: { fields: (number | string)[], lists: number[] }",
        ts_return_type = "Promise<(object | null)[]>"
    )]
    pub fn library_entities<'env>(
        &self,
        env: &'env Env,
        ids: Vec<Unknown>,
        only: Option<Object>,
    ) -> Result<Object<'env>> {
        let (ids, only) = library_entities_args(ids, only)?;
        self.reading(env, move |s| {
            s.library_entities_with(&ids, only.as_ref())
                .map(LibraryEntities)
        })
    }

    #[napi(
        ts_args_type = "ids: (bigint | number)[], only?: { fields: (number | string)[], lists: number[] }",
        ts_return_type = "(object | null)[]"
    )]
    pub fn library_entities_sync(
        &self,
        ids: Vec<Unknown>,
        only: Option<Object>,
    ) -> Result<LibraryEntities> {
        let (ids, only) = library_entities_args(ids, only)?;
        self.now()?
            .library_entities_with(&ids, only.as_ref())
            .map(LibraryEntities)
            .map_err(store_error)
    }

    #[napi(
        ts_args_type = "keys: [number, string][]",
        ts_return_type = "(bigint | null)[]"
    )]
    pub fn library_ids_sync(&self, keys: Vec<Vec<Unknown>>) -> Result<Vec<Option<u64>>> {
        let keys = library_keys(keys)?;
        self.now()?.library_ids(&keys).map_err(store_error)
    }

    #[napi(
        ts_args_type = "keys: [number, string][]",
        ts_return_type = "Promise<(bigint | null)[]>"
    )]
    pub fn library_ids<'env>(
        &self,
        env: &'env Env,
        keys: Vec<Vec<Unknown>>,
    ) -> Result<Object<'env>> {
        let keys = library_keys(keys)?;
        self.reading(env, move |s| s.library_ids(&keys))
    }

    #[napi(ts_return_type = "Promise<bigint>")]
    pub fn library_next_id<'env>(&self, env: &'env Env) -> Result<Object<'env>> {
        self.reading(env, |s| s.library_next_id())
    }

    #[napi(ts_return_type = "Promise<bigint[]>")]
    pub fn library_by_hash<'env>(
        &self,
        env: &'env Env,
        which: u32,
        hash: Uint8Array,
        limit: u32,
    ) -> Result<Object<'env>> {
        let hash = hash.to_vec();
        self.reading(env, move |s| {
            s.library_by_hash(u64::from(which), &hash, limit as usize)
        })
    }

    #[napi(ts_return_type = "Promise<bigint[]>")]
    pub fn library_by_hashes<'env>(
        &self,
        env: &'env Env,
        which_a: u32,
        hash_a: Uint8Array,
        which_b: u32,
        hash_b: Uint8Array,
        limit: u32,
    ) -> Result<Object<'env>> {
        let (hash_a, hash_b) = (hash_a.to_vec(), hash_b.to_vec());
        self.reading(env, move |s| {
            s.library_by_hashes(
                (u64::from(which_a), &hash_a),
                (u64::from(which_b), &hash_b),
                limit as usize,
            )
        })
    }

    #[napi(
        ts_args_type = "query: object",
        ts_return_type = "Promise<{ ids: bigint[], more: boolean, cursor?: Buffer }>"
    )]
    pub fn tag_page<'env>(&self, env: &'env Env, query: Object) -> Result<Object<'env>> {
        let q = tag_query_from_js(&query)?;
        self.reading(env, move |s| s.tag_page(&q).map(TagPage))
    }

    #[napi(
        ts_args_type = "ids: (bigint | number)[]",
        ts_return_type = "Promise<{ count: number, approximate: boolean }[]>"
    )]
    pub fn tag_counts<'env>(&self, env: &'env Env, ids: Vec<Unknown>) -> Result<Object<'env>> {
        let ids = ids
            .into_iter()
            .map(|v| integer("id", v))
            .collect::<Result<Vec<_>>>()?;
        self.reading(env, move |s| s.tag_counts(&ids).map(TagCounts))
    }

    #[napi(
        ts_args_type = "sort: number, items: { id: bigint | number, order?: number | null }[]",
        ts_return_type = "Promise<(Buffer | null)[]>"
    )]
    pub fn tag_positions<'env>(
        &self,
        env: &'env Env,
        sort: u32,
        items: Vec<Object>,
    ) -> Result<Object<'env>> {
        if u64::from(sort) >= tags::SORTS {
            return Err(invalid(format!("no tag sort {sort}")));
        }
        let items = items
            .into_iter()
            .map(|o| {
                let id = match o.get::<Unknown>("id")? {
                    Some(v) => integer("id", v)?,
                    None => return Err(invalid("an item needs an id".into())),
                };
                let order = match o.get::<Unknown>("order")? {
                    None => None,
                    Some(v) if v.get_type()? == ValueType::Null => Some(None),
                    Some(v) => Some(Some(f64::from_unknown(v)?)),
                };
                Ok((id, order))
            })
            .collect::<Result<Vec<_>>>()?;
        self.reading(env, move |s| {
            s.tag_positions(u64::from(sort), &items).map(TagPositions)
        })
    }

    #[napi(
        ts_return_type = "Promise<{ entries: { seq: number, tag: bigint, after: boolean, anchor?: bigint, value?: string }[], more: boolean }>"
    )]
    pub fn tag_queue<'env>(&self, env: &'env Env, after: u32, limit: u32) -> Result<Object<'env>> {
        self.reading(env, move |s| {
            s.tag_queue(u64::from(after), limit as usize)
                .map(|(e, more)| TagQueue(e, more))
        })
    }

    #[napi(
        ts_return_type = "Promise<{ pass: number, mode?: number, phase?: number, n?: number, after?: Buffer, stamped: number, live: number }>"
    )]
    pub fn tag_pass<'env>(&self, env: &'env Env) -> Result<Object<'env>> {
        self.reading(env, |s| s.tag_pass().map(TagPassStatus))
    }

    #[napi(
        ts_args_type = "names: string[]",
        ts_return_type = "Promise<(string | null)[]>"
    )]
    pub fn meta<'env>(&self, env: &'env Env, names: Vec<Unknown>) -> Result<Object<'env>> {
        let names = names
            .into_iter()
            .map(|v| string("name", v))
            .collect::<Result<Vec<_>>>()?;
        self.reading(env, move |s| s.meta(&names).map(MetaValues))
    }

    #[napi(ts_return_type = "Promise<{ count: number, ids: bigint[] }>")]
    pub fn tag_unused<'env>(&self, env: &'env Env, limit: u32) -> Result<Object<'env>> {
        self.reading(env, move |s| {
            s.tag_unused(limit as usize)
                .map(|(n, ids)| TagUnused(n, ids))
        })
    }

    #[napi(
        ts_args_type = "names: string[]",
        ts_return_type = "Promise<(bigint | null)[]>"
    )]
    pub fn tag_by_names<'env>(&self, env: &'env Env, names: Vec<Unknown>) -> Result<Object<'env>> {
        let names = names
            .into_iter()
            .map(|v| string("name", v))
            .collect::<Result<Vec<_>>>()?;
        self.reading(env, move |s| s.tag_by_names(&names))
    }

    #[napi(
        ts_args_type = "names: string[]",
        ts_return_type = "Promise<(bigint | null)[]>"
    )]
    pub fn deleted_tag_by_names<'env>(
        &self,
        env: &'env Env,
        names: Vec<Unknown>,
    ) -> Result<Object<'env>> {
        let names = names
            .into_iter()
            .map(|v| string("name", v))
            .collect::<Result<Vec<_>>>()?;
        self.reading(env, move |s| s.deleted_tag_by_names(&names))
    }

    #[napi(
        ts_args_type = "type: number, after: string | null | undefined, limit: number",
        ts_return_type = "Promise<{ entities: { key: string, id: bigint }[], more: boolean }>"
    )]
    pub fn library_of_type<'env>(
        &self,
        env: &'env Env,
        kind: u32,
        after: Option<String>,
        limit: u32,
    ) -> Result<Object<'env>> {
        let after = after.map(String::into_bytes);
        self.reading(env, move |s| {
            s.library_of_type(u64::from(kind), after, limit as usize)
                .map(|(e, more)| OfType(e, more))
        })
    }

    #[napi(
        ts_args_type = "ids: (bigint | number)[]",
        ts_return_type = "Promise<({ type: number, key: string } | null)[]>"
    )]
    pub fn library_keys<'env>(&self, env: &'env Env, ids: Vec<Unknown>) -> Result<Object<'env>> {
        let ids = ids
            .into_iter()
            .map(|v| integer("id", v))
            .collect::<Result<Vec<_>>>()?;
        self.reading(env, move |s| {
            s.library_keys(&ids).map(LibraryKeys)
        })
    }

    #[napi(
        ts_args_type = "ids: (bigint | number)[]",
        ts_return_type = "Promise<bigint[][]>"
    )]
    pub fn library_tag_ids<'env>(&self, env: &'env Env, ids: Vec<Unknown>) -> Result<Object<'env>> {
        let ids = ids
            .into_iter()
            .map(|v| integer("id", v))
            .collect::<Result<Vec<_>>>()?;
        self.reading(env, move |s| s.library_tag_ids(&ids))
    }

    #[napi(
        ts_args_type = "from: bigint | number, limit: number",
        ts_return_type = "Promise<{ entries: { entity: bigint, tags: bigint[] }[], next?: bigint }>"
    )]
    pub fn tag_assignments<'env>(
        &self,
        env: &'env Env,
        from: Unknown,
        limit: u32,
    ) -> Result<Object<'env>> {
        let from = integer("from", from)?;
        self.reading(env, move |s| {
            s.tag_assignments(from, limit as usize)
                .map(|(e, next)| TagAssignments(e, next))
        })
    }

    #[napi(
        ts_args_type = "ids: (bigint | number)[]",
        ts_return_type = "Promise<({ key: string, state: 'live' | 'undefined' | 'deleted', into?: string } | null)[]>"
    )]
    pub fn tag_keys<'env>(&self, env: &'env Env, ids: Vec<Unknown>) -> Result<Object<'env>> {
        let ids = ids
            .into_iter()
            .map(|v| integer("id", v))
            .collect::<Result<Vec<_>>>()?;
        self.reading(env, move |s| s.tag_keys(&ids).map(TagKeys))
    }

    #[napi(ts_return_type = "Promise<number | null>")]
    pub fn tag_max_order<'env>(&self, env: &'env Env) -> Result<Object<'env>> {
        self.reading(env, |s| s.tag_max_order())
    }

    #[napi(
        ts_args_type = "keys: string[]",
        ts_return_type = "Promise<({ id: bigint, state: 'live' | 'undefined' | 'deleted', into?: string } | null)[]>"
    )]
    pub fn tag_status<'env>(&self, env: &'env Env, keys: Vec<Unknown>) -> Result<Object<'env>> {
        let keys = keys
            .into_iter()
            .map(|v| string("key", v))
            .collect::<Result<Vec<_>>>()?;
        self.reading(env, move |s| {
            s.tag_status(&keys).map(TagStatuses)
        })
    }

    #[napi(
        ts_args_type = "which: 'tags' | 'entities', after: bigint, limit: number",
        ts_return_type = "Promise<{ entries: { pos: bigint, id: bigint }[], more: boolean, end: bigint }>"
    )]
    pub fn tag_feed<'env>(
        &self,
        env: &'env Env,
        which: String,
        after: BigInt,
        limit: u32,
    ) -> Result<Object<'env>> {
        let structure = match which.as_str() {
            "tags" => key::TAG_CHANGE,
            "entities" => key::ENTITY_TAG_CHANGE,
            other => return Err(invalid(format!("no tag feed {other}"))),
        };
        let after = position_arg(after)?;
        self.reading(env, move |s| {
            s.tag_feed(structure, after, limit as usize)
                .map(|(e, more, end)| TagFeed(e, more, end))
        })
    }
}

#[napi(object)]
pub struct LoadStats {
    pub records: f64,
    pub log_bytes: f64,
    pub layout_ms: f64,
    pub derive_wait_ms: f64,
    pub derive_ms: f64,
    pub spill_ms: f64,
    pub budget_bytes: f64,
    pub peak_bytes: f64,
    pub peak_resident_bytes: f64,
    pub revisits: f64,
    pub spills: f64,
    pub spill_bytes: f64,
    pub memory_runs: f64,
    pub merge_ms: f64,
    pub run_bytes: f64,
    pub run_entries: f64,
    pub numbers_ms: f64,
    pub number_entries: f64,
    pub install_ms: f64,
    pub total_ms: f64,
}

impl From<crate::store::bulk::LoadStats> for LoadStats {
    fn from(s: crate::store::bulk::LoadStats) -> LoadStats {
        let ms = |us: u64| us as f64 / 1000.0;
        LoadStats {
            records: s.records as f64,
            log_bytes: s.log_bytes as f64,
            layout_ms: ms(s.layout_micros),
            derive_wait_ms: ms(s.derive_wait_micros),
            derive_ms: ms(s.derive_micros),
            spill_ms: ms(s.spill_micros),
            budget_bytes: s.budget_bytes as f64,
            peak_bytes: s.peak_bytes as f64,
            peak_resident_bytes: s.peak_resident_bytes as f64,
            revisits: s.revisits as f64,
            spills: s.spills as f64,
            spill_bytes: s.spill_bytes as f64,
            memory_runs: s.memory_runs as f64,
            merge_ms: ms(s.merge_micros),
            run_bytes: s.run_bytes as f64,
            run_entries: s.run_entries as f64,
            numbers_ms: ms(s.numbers_micros),
            number_entries: s.number_entries as f64,
            install_ms: ms(s.install_micros),
            total_ms: ms(s.total_micros),
        }
    }
}

type SharedLoader = Arc<std::sync::Mutex<Option<crate::store::bulk::Loader>>>;

#[napi]
pub struct Load {
    loader: SharedLoader,
}

pub struct LoadAddTask(SharedLoader, Option<Vec<Record>>);

impl Task for LoadAddTask {
    type Output = ();
    type JsValue = ();

    fn compute(&mut self) -> Result<()> {
        let records = self.1.take().unwrap_or_default();
        let mut held = self.0.lock().unwrap();
        let loader = held
            .as_mut()
            .ok_or_else(|| invalid("the load is finished".into()))?;
        loader.add(records).map_err(store_error)
    }

    fn resolve(&mut self, _env: Env, _: ()) -> Result<()> {
        Ok(())
    }
}

pub struct LoadFinishTask(SharedLoader);

impl Task for LoadFinishTask {
    type Output = crate::store::bulk::LoadStats;
    type JsValue = LoadStats;

    fn compute(&mut self) -> Result<crate::store::bulk::LoadStats> {
        let loader = self
            .0
            .lock()
            .unwrap()
            .take()
            .ok_or_else(|| invalid("the load is finished".into()))?;
        loader.finish().map_err(store_error)
    }

    fn resolve(&mut self, _env: Env, s: crate::store::bulk::LoadStats) -> Result<LoadStats> {
        Ok(s.into())
    }
}

#[napi]
impl Load {
    #[napi(ts_args_type = "records: object[]", ts_return_type = "Promise<void>")]
    pub fn add(&self, records: Vec<Object>) -> Result<AsyncTask<LoadAddTask>> {
        let records = records
            .iter()
            .map(record_from_js)
            .collect::<Result<Vec<_>>>()?;
        Ok(AsyncTask::new(LoadAddTask(
            self.loader.clone(),
            Some(records),
        )))
    }

    #[napi(ts_return_type = "Promise<LoadStats>")]
    pub fn finish(&self) -> AsyncTask<LoadFinishTask> {
        AsyncTask::new(LoadFinishTask(self.loader.clone()))
    }

    #[napi]
    pub fn abandon(&self) {
        drop(self.loader.lock().unwrap().take());
    }
}

/// `{ message }` names a stored message; otherwise the parts of an encoded one (`encodeMessage` in src/chat-codec.js):
/// `flags`, `text`, `speaker`, `values` (`{ field, json }`), the changes it makes, `produced` (`{ key, value }`, a
/// null value one unset), after those stored message `changesOf` makes, when given
fn identity_probe(p: &Object) -> Result<crate::store::identity::Probe> {
    use crate::store::identity::{Parts, Probe};
    if let Some(m) = opt_integer(p, "message")? {
        return Ok(Probe::Message(m));
    }
    let mut values = Vec::new();
    for v in p.get::<Vec<Object>>("values")?.unwrap_or_default() {
        let f = field_arg(v.get::<Unknown>("field")?.ok_or_else(|| invalid("a value's field is missing".into()))?)?;
        if let FieldRef::Code(c) = f {
            values.push((c, bytes_of(&v, "json")?));
        }
    }
    let mut produced = Vec::new();
    for c in p.get::<Vec<Object>>("produced")?.unwrap_or_default() {
        let key = field_arg(c.get::<Unknown>("key")?.ok_or_else(|| invalid("a change's key is missing".into()))?)?;
        let value = match c.get::<Unknown>("value")? {
            Some(v) if !matches!(v.get_type()?, ValueType::Null | ValueType::Undefined) => Some(string("value", v)?),
            _ => None,
        };
        produced.push((key, value));
    }
    let text = match p.get::<Unknown>("text")? {
        Some(v) if !matches!(v.get_type()?, ValueType::Null | ValueType::Undefined) => Some(string("text", v)?),
        _ => None,
    };
    Ok(Probe::Content {
        parts: Parts {
            flags: req_integer(p, "flags")?,
            speaker: opt_integer(p, "speaker")?,
            text,
            values,
            produced,
        },
        changes_of: opt_integer(p, "changesOf")?,
    })
}

fn chat_query_job(op: String, args: &Object) -> Result<TreeQuery> {
    use crate::store::chat_query as cr;
    let a = &args;
    let limit = |a: &Object| -> Result<usize> { Ok(req_integer(a, "limit")? as usize) };
    let query: TreeQuery = match op.as_str() {
        "messages" => {
            let ids = integers(a, "ids")?;
            Box::new(move |s| s.chat_query(|v| cr::messages(v, &ids)).map(JsTree))
        }
        "children" => {
            let (parent, tree, group, after, from, limit) = (
                opt_integer(a, "parent")?,
                req_integer(a, "tree")?,
                opt_integer(a, "group")?.unwrap_or(0),
                opt_integer(a, "after")?,
                opt_integer(a, "from")?,
                limit(a)?,
            );
            Box::new(move |s| {
                s.chat_query(|v| cr::children(v, parent, tree, group, after, from, limit))
                    .map(JsTree)
            })
        }
        "rootGroups" => {
            let tree = req_integer(a, "tree")?;
            Box::new(move |s| s.chat_query(|v| cr::root_groups(v, tree)).map(JsTree))
        }
        "ungroupedTrees" => {
            let (after, limit) = (opt_integer(a, "after")?, limit(a)?);
            Box::new(move |s| s.chat_query(|v| cr::ungrouped_trees(v, after, limit)).map(JsTree))
        }
        "ranks" => {
            let ids = integers(a, "ids")?;
            Box::new(move |s| s.chat_query(|v| cr::ranks(v, &ids)).map(JsTree))
        }
        "path" | "followed" | "landing" | "branchEnd" => {
            let (tree, at, ses, user) = (
                req_integer(a, "tree")?,
                opt_integer(a, "at")?,
                opt_integer(a, "session")?,
                opt_integer(a, "user")?,
            );
            let op = op.clone();
            Box::new(move |s| {
                s.chat_query(|v| match op.as_str() {
                    "path" => cr::path(v, at),
                    "followed" => cr::followed(v, tree, at, ses, user),
                    "branchEnd" => cr::branch_end(v, tree, at, ses, user),
                    _ => cr::landing(v, tree, ses, user),
                })
                .map(JsTree)
            })
        }
        "lineStart" => {
            let at = req_integer(a, "at")?;
            Box::new(move |s| s.chat_query(|v| cr::line_start(v, at)).map(JsTree))
        }
        "rootGroup" => {
            let tree = req_integer(a, "tree")?;
            let group = req_integer(a, "group")?;
            Box::new(move |s| s.chat_query(|v| {
                use crate::store::order::{self, List};
                let list = List::roots(tree, group);
                Ok(cr::Js::Obj(vec![("count", cr::Js::Num(order::count(v, list)? as f64)), ("last", order::last(v, list)?.map_or(cr::Js::Null, cr::Js::Big))]))
            }).map(JsTree))
        }
        "standin" => {
            let (tree, group) = (req_integer(a, "tree")?, req_integer(a, "group")?);
            Box::new(move |s| {
                s.chat_query(|v| {
                    use crate::store::openings;
                    let held = openings::with_built(v, tree, &[], |v| openings::standin(v, tree, group))?;
                    Ok(held.map_or(cr::Js::Null, cr::Js::Big))
                })
                    .map(JsTree)
            })
        }
        "openings" => {
            let tree = req_integer(a, "tree")?;
            let cards = integers(a, "cards")?;
            let ids = match a.get::<Unknown>("ids")? {
                Some(_) => integers(a, "ids")?,
                None => Vec::new(),
            };
            let greeting = match opt_integer(a, "greetingCard")? {
                Some(c) => Some((c, req_integer(a, "greetingId")?)),
                None => None,
            };
            let from = opt_integer(a, "from")?.unwrap_or(0);
            let limit = opt_integer(a, "limit")?.unwrap_or(0) as usize;
            Box::new(move |s| s.chat_query(|v| cr::openings(v, tree, &cards, &ids, greeting, from, limit)).map(JsTree))
        }
        "dirtyCardIdentities" => {
            Box::new(move |s| s.chat_query(|v| {
                Ok(cr::Js::Arr(crate::store::greeting_index::dirty_identities(v)?.into_iter().map(cr::Js::Big).collect()))
            }).map(JsTree))
        }
        "greetingField" => {
            let card = req_integer(a, "card")?;
            let id = req_integer(a, "id")?;
            Box::new(move |s| s.chat_query(|v| {
                crate::store::greeting_index::greeting_field_of(v, card, id).map(|f| f.map_or(cr::Js::Null, |f| cr::Js::Num(f as f64)))
            }).map(JsTree))
        }
        "greetingsMatchingText" | "firstMessagesMatchingText" => {
            let card = req_integer(a, "card")?;
            let text = string("text", a.get::<Unknown>("text")?.ok_or_else(|| invalid("text is required".into()))?)?;
            let first_messages = op == "firstMessagesMatchingText";
            Box::new(move |s| s.chat_query(|v| {
                use crate::store::greeting_index as gi;
                Ok(if first_messages {
                    cr::Js::Arr(gi::matching_first_messages(v, card, &text)?.into_iter().map(|(tree, m)| cr::Js::Obj(vec![("tree", cr::Js::Big(tree)), ("id", cr::Js::Big(m))])).collect())
                } else {
                    cr::Js::Arr(gi::matching_greetings(v, card, &text)?.into_iter().map(|f| cr::Js::Num(f as f64)).collect())
                })
            }).map(JsTree))
        }
        "sessions" => {
            let ids = integers(a, "ids")?;
            Box::new(move |s| s.chat_query(|v| cr::sessions(v, &ids)).map(JsTree))
        }
        "sessionInTree" => {
            let (ses, tree) = (req_integer(a, "session")?, req_integer(a, "tree")?);
            Box::new(move |s| {
                s.chat_query(|v| cr::session_in_tree(v, ses, tree))
                    .map(JsTree)
            })
        }
        "sessionsNamed" => {
            let name = string(
                "name",
                a.get::<Unknown>("name")?
                    .ok_or_else(|| invalid("sessionsNamed needs a name".into()))?,
            )?;
            Box::new(move |s| {
                s.chat_query(|v| {
                    Ok(cr::Js::Arr(
                        crate::store::sessions::by_name(v, &name)?
                            .into_iter()
                            .map(cr::Js::Big)
                            .collect(),
                    ))
                })
                .map(JsTree)
            })
        }
        "userInTree" => {
            let (user, tree) = (req_integer(a, "user")?, req_integer(a, "tree")?);
            Box::new(move |s| s.chat_query(|v| cr::user_in_tree(v, user, tree)).map(JsTree))
        }
        "history" => {
            let (ses, from, limit) = (
                req_integer(a, "session")?,
                opt_integer(a, "from")?.unwrap_or(0),
                limit(a)?,
            );
            Box::new(move |s| {
                s.chat_query(|v| cr::history(v, ses, from, limit))
                    .map(JsTree)
            })
        }
        "historyStep" => {
            let ses = req_integer(a, "session")?;
            let back: bool = a.get("back")?.unwrap_or(false);
            Box::new(move |s| s.chat_query(|v| cr::history_step(v, ses, back)).map(JsTree))
        }
        "draft" => {
            use crate::store::drafts::Owner;
            let owner = match (opt_integer(a, "message")?, opt_integer(a, "tree")?, opt_integer(a, "greeting")?) {
                (Some(m), None, None) => Owner::Message(m),
                (None, Some(t), None) => Owner::Root(t),
                (None, Some(t), Some(g)) => Owner::Greeting(t, g),
                _ => return Err(invalid("a draft is read by message, or by tree with or without greeting".into())),
            };
            Box::new(move |s| s.chat_query(|v| cr::draft(v, owner)).map(JsTree))
        }
        "greetingChoosers" => {
            let after = match (opt_integer(a, "afterSession")?, opt_integer(a, "afterTree")?) {
                (Some(s), Some(t)) => Some((s, t)),
                _ => None,
            };
            let limit = limit(a)?;
            Box::new(move |s| s.chat_query(|v| cr::greeting_choosers(v, after, limit)).map(JsTree))
        }
        "greetingChoice" => {
            let (ses, tree, card) = (req_integer(a, "session")?, req_integer(a, "tree")?, opt_integer(a, "card")?);
            Box::new(move |s| {
                s.chat_query(|v| cr::greeting_choice(v, ses, tree, card))
                    .map(JsTree)
            })
        }
        "greetingChosen" => {
            let (ses, tree) = (req_integer(a, "session")?, req_integer(a, "tree")?);
            Box::new(move |s| s.chat_query(|v| cr::greeting_chosen(v, ses, tree)).map(JsTree))
        }
        "recent" => {
            let (before, limit) = (opt_integer(a, "before")?, limit(a)?);
            Box::new(move |s| s.chat_query(|v| cr::recent(v, before, limit)).map(JsTree))
        }
        "libraryNamed" => {
            let (kind, limit) = (req_integer(a, "type")?, limit(a)?);
            let name = string(
                "name",
                a.get::<Unknown>("name")?
                    .ok_or_else(|| invalid("libraryNamed needs a name".into()))?,
            )?;
            Box::new(move |s| {
                s.chat_query(|v| cr::library_named(v, kind, &name, limit))
                    .map(JsTree)
            })
        }
        "localImportMtimes" => {
            let paths = a
                .get::<Vec<Unknown>>("paths")?
                .ok_or_else(|| invalid("localImportMtimes needs paths".into()))?
                .into_iter()
                .map(|v| string("path", v))
                .collect::<Result<Vec<_>>>()?;
            Box::new(move |s| {
                s.chat_query(|v| cr::local_import_mtimes(v, &paths))
                    .map(JsTree)
            })
        }
        "localImportSkip" => {
            let path = string(
                "path",
                a.get::<Unknown>("path")?
                    .ok_or_else(|| invalid("localImportSkip needs a path".into()))?,
            )?;
            Box::new(move |s| s.chat_query(|v| cr::local_import_skip(v, &path)).map(JsTree))
        }
        "localImportPaths" => {
            let after = match a.get::<Unknown>("after")? {
                Some(v) => Some(string("after", v)?),
                None => None,
            };
            let limit = limit(a)?;
            Box::new(move |s| {
                s.chat_query(|v| cr::local_import_paths(v, after.as_deref(), limit))
                    .map(JsTree)
            })
        }
        "entityChanges" => {
            let (after, limit) = (opt_integer(a, "after")?.unwrap_or(0), limit(a)?);
            Box::new(move |s| {
                s.chat_query(|v| cr::entity_changes(v, after, limit))
                    .map(JsTree)
            })
        }
        "inTree" => {
            let (tree, before, limit) = (
                req_integer(a, "tree")?,
                opt_integer(a, "before")?,
                limit(a)?,
            );
            Box::new(move |s| {
                s.chat_query(|v| cr::in_tree(v, tree, before, limit))
                    .map(JsTree)
            })
        }
        "messageCount" => {
            let (tree, at) = (req_integer(a, "tree")?, opt_integer(a, "at")?);
            Box::new(move |s| s.chat_query(|v| cr::message_count(v, tree, at)).map(JsTree))
        }
        "within" => {
            let (message, at) = (req_integer(a, "message")?, req_integer(a, "at")?);
            Box::new(move |s| s.chat_query(|v| cr::within(v, message, at)).map(JsTree))
        }
        "ids" => {
            let space = req_integer(a, "space")?;
            if space > 2 {
                return Err(invalid(format!("no key space {space}")));
            }
            let keys = byte_list(a, "keys")?;
            Box::new(move |s| {
                s.chat_query(|v| cr::ids_by_keys(v, space as u8, &keys))
                    .map(JsTree)
            })
        }
        "keyStates" => {
            let space = req_integer(a, "space")?;
            if space > 2 {
                return Err(invalid(format!("no key space {space}")));
            }
            let keys = byte_list(a, "keys")?;
            Box::new(move |s| {
                s.chat_query(|v| cr::key_states(v, space as u8, &keys))
                    .map(JsTree)
            })
        }
        "nextIds" => Box::new(|s| s.chat_query(cr::next_ids).map(JsTree)),
        "bookmarks" => {
            let ids = integers(a, "ids")?;
            Box::new(move |s| s.chat_query(|v| cr::bookmarks(v, &ids)).map(JsTree))
        }
        "treeBookmarks" => {
            let (tree, after, limit) =
                (req_integer(a, "tree")?, opt_integer(a, "after")?, limit(a)?);
            Box::new(move |s| {
                s.chat_query(|v| cr::tree_bookmarks(v, tree, after, limit))
                    .map(JsTree)
            })
        }
        "treeBookmarksNewest" => {
            let (tree, limit) = (req_integer(a, "tree")?, limit(a)?);
            let before = match a.get::<Vec<Unknown>>("before")? {
                None => None,
                Some(pair) => {
                    let mut it = pair.into_iter();
                    let (Some(tk), Some(b), None) = (it.next(), it.next(), it.next()) else {
                        return Err(invalid("before is [timeKey, bookmark]".into()));
                    };
                    Some((integer("before", tk)?, integer("before", b)?))
                }
            };
            Box::new(move |s| {
                s.chat_query(|v| cr::tree_bookmarks_newest(v, tree, before, limit))
                    .map(JsTree)
            })
        }
        "bookmarksAt" => {
            let m = req_integer(a, "message")?;
            Box::new(move |s| s.chat_query(|v| cr::bookmarks_at(v, m)).map(JsTree))
        }
        "state" => {
            let (tree, at) = (req_integer(a, "tree")?, opt_integer(a, "at")?);
            Box::new(move |s| s.chat_query(|v| cr::state_at(v, tree, at)).map(JsTree))
        }
        "stats" => {
            let owners = integers(a, "owners")?;
            Box::new(move |s| s.chat_query(|v| cr::chat_stats(v, &owners)).map(JsTree))
        }
        "itemization" => {
            let m = req_integer(a, "message")?;
            Box::new(move |s| s.chat_query(|v| cr::itemization(v, m)).map(JsTree))
        }
        "itemized" => {
            let (after, limit) = (opt_integer(a, "after")?, limit(a)?);
            Box::new(move |s| s.chat_query(|v| cr::itemized(v, after, limit)).map(JsTree))
        }
        "tokenCache" => {
            let (table, identity, hashes) = (
                req_integer(a, "table")?,
                bytes_of(a, "identity")?,
                byte_list(a, "hashes")?,
            );
            Box::new(move |s| {
                s.chat_query(|v| {
                    Ok(cr::Js::Arr(
                        crate::store::token_cache::get(v, table, &identity, &hashes)?
                            .into_iter()
                            .map(|found| match found {
                                Some((used, value)) => cr::Js::Obj(vec![
                                    ("used", cr::Js::Num(used as f64)),
                                    ("value", cr::Js::Bytes(value)),
                                ]),
                                None => cr::Js::Null,
                            })
                            .collect(),
                    ))
                })
                .map(JsTree)
            })
        }
        "tokenCacheCount" => {
            let table = req_integer(a, "table")?;
            Box::new(move |s| {
                s.chat_query(|v| {
                    Ok(cr::Js::Num(
                        crate::store::token_cache::count(v, table)? as f64
                    ))
                })
                .map(JsTree)
            })
        }
        "bookmarksNamed" => {
            let tree = req_integer(a, "tree")?;
            let name = string(
                "name",
                a.get::<Unknown>("name")?
                    .ok_or_else(|| invalid("bookmarksNamed needs a name".into()))?,
            )?;
            Box::new(move |s| {
                s.chat_query(|v| cr::bookmarks_named(v, tree, &name))
                    .map(JsTree)
            })
        }
        "subtreeDrops" => {
            let (tree, roots) = (req_integer(a, "tree")?, integers(a, "roots")?);
            let keep = match a.get::<Vec<Unknown>>("keep")? {
                Some(list) => list
                    .into_iter()
                    .map(|v| integer("keep", v))
                    .collect::<Result<Vec<_>>>()?,
                None => Vec::new(),
            };
            let root = a.get::<bool>("root")?.unwrap_or(false);
            Box::new(move |s| {
                s.chat_query(|v| cr::subtree_drops(v, tree, &roots, &keep, root))
                    .map(JsTree)
            })
        }
        "identities" => {
            let mut probes = Vec::new();
            for p in a.get::<Vec<Object>>("probes")?.ok_or_else(|| invalid("probes is missing".into()))? {
                probes.push(identity_probe(&p)?);
            }
            Box::new(move |s| {
                s.chat_query(|v| crate::store::identity::identities(v, probes)).map(JsTree)
            })
        }
        "sameMessages" => {
            let (tree, parent, identity) = (req_integer(a, "tree")?, opt_integer(a, "parent")?, bytes_of(a, "identity")?);
            Box::new(move |s| {
                s.chat_query(|v| {
                    Ok(cr::Js::Arr(
                        crate::store::identity::same(v, tree, parent, &identity)?
                            .into_iter()
                            .map(cr::Js::Big)
                            .collect(),
                    ))
                })
                .map(JsTree)
            })
        }
        "produced" => {
            let ms = integers(a, "messages")?;
            Box::new(move |s| s.chat_query(|v| cr::produced(v, &ms)).map(JsTree))
        }
        "activeChanges" => {
            let m = req_integer(a, "message")?;
            Box::new(move |s| s.chat_query(|v| cr::active_changes(v, m)).map(JsTree))
        }
        "pendingDelete" => {
            let tree = req_integer(a, "tree")?;
            Box::new(move |s| {
                s.chat_query(|v| Ok(cr::Js::Bool(crate::store::prune::pending_in(v, tree)?)))
                    .map(JsTree)
            })
        }
        "recentHistory" => {
            let (tree, before, limit) = (opt_integer(a, "tree")?, opt_buffer(a, "before")?, limit(a)?);
            Box::new(move |s| {
                s.chat_query(|v| cr::recent_history(v, tree, before.as_deref(), limit))
                    .map(JsTree)
            })
        }
        "historyLeaves" => {
            let tree = req_integer(a, "tree")?;
            let (split, before, limit) = (opt_integer(a, "split")?, opt_buffer(a, "before")?, limit(a)?);
            Box::new(move |s| {
                s.chat_query(|v| cr::history_leaves(v, tree, split, before.as_deref(), limit))
                    .map(JsTree)
            })
        }
        "sent" => {
            let (owner, keys) = (req_integer(a, "owner")?, byte_list(a, "keys")?);
            Box::new(move |s| s.chat_query(|v| cr::sent(v, owner, &keys)).map(JsTree))
        }
        other => return Err(invalid(format!("no chat read {other}"))),
    };
    Ok(query)
}

fn world_query_job(op: String, args: &Object) -> Result<TreeQuery> {
    use crate::store::books as b;
    use crate::store::history as h;
    let a = &args;
    let query: TreeQuery = match op.as_str() {
        "books" => {
            let after = match a.get::<Unknown>("after")? {
                Some(v) if !matches!(v.get_type()?, ValueType::Null | ValueType::Undefined) => {
                    Some(string("after", v)?)
                }
                _ => None,
            };
            let limit = req_integer(a, "limit")? as usize;
            Box::new(move |s| {
                s.chat_query(|v| b::books_page(v, after.as_deref(), limit))
                    .map(JsTree)
            })
        }
        "entries" => {
            let (book, after, before, limit) = (
                req_integer(a, "book")?,
                opt_integer(a, "after")?,
                opt_integer(a, "before")?,
                req_integer(a, "limit")? as usize,
            );
            Box::new(move |s| {
                s.chat_query(|v| b::entries_page(v, book, after, before, limit))
                    .map(JsTree)
            })
        }
        "itemPositions" => {
            let (entity, list, items) = (
                req_integer(a, "entity")?,
                req_integer(a, "list")?,
                integers(a, "items")?,
            );
            Box::new(move |s| {
                s.chat_query(|v| b::item_positions(v, entity, list, &items))
                    .map(JsTree)
            })
        }
        "resolved" => {
            let ids = integers(a, "ids")?;
            Box::new(move |s| s.chat_query(|v| b::resolved(v, &ids)).map(JsTree))
        }
        "multiLinks" => {
            let (after, limit) = (opt_integer(a, "after")?, req_integer(a, "limit")? as usize);
            Box::new(move |s| {
                s.chat_query(|v| b::multi_links_page(v, after, limit))
                    .map(JsTree)
            })
        }
        "numbers" => {
            let book = req_integer(a, "book")?;
            Box::new(move |s| s.chat_query(|v| b::book_numbers(v, book)).map(JsTree))
        }
        "linkers" => {
            let (book, after, limit) = (
                req_integer(a, "book")?,
                opt_integer(a, "after")?,
                req_integer(a, "limit")? as usize,
            );
            Box::new(move |s| {
                s.chat_query(|v| b::linkers_page(v, book, after, limit))
                    .map(JsTree)
            })
        }
        "chatLinks" => {
            let (book, after, limit) = (
                req_integer(a, "book")?,
                opt_integer(a, "after")?,
                req_integer(a, "limit")? as usize,
            );
            Box::new(move |s| {
                s.chat_query(|v| crate::store::state::chat_links_page(v, book, after, limit))
                    .map(JsTree)
            })
        }
        "choosers" => {
            let (book, after, limit) = (
                req_integer(a, "book")?,
                opt_integer(a, "after")?,
                req_integer(a, "limit")? as usize,
            );
            Box::new(move |s| {
                s.chat_query(|v| crate::store::choices::choosers_page(v, book, after, limit))
                    .map(JsTree)
            })
        }
        "choices" => {
            let owners = integers(a, "owners")?;
            Box::new(move |s| {
                s.chat_query(|v| crate::store::choices::choices(v, &owners))
                    .map(JsTree)
            })
        }
        "worldbuildingOverview" | "worldbuildingStep" | "worldbuildingBacklinks" => {
            use crate::store::overview;
            let book = req_integer(a, "book")?;
            let kind = opt_integer(a, "groupBy")?;
            let backlinked_entry = opt_integer(a, "entry")?;
            let text = |name: &str| -> Result<Option<String>> {
                match a.get::<Unknown>(name)? {
                    Some(js_value)
                        if !matches!(js_value.get_type()?, ValueType::Null | ValueType::Undefined) =>
                    {
                        String::from_utf8(string(name, js_value)?)
                            .map(Some)
                            .map_err(|_| invalid(format!("{name} isn't text")))
                    }
                    _ => Ok(None),
                }
            };
            let (columns, rows) = (integers(a, "regionColumns")?, integers(a, "regionRows")?);
            if columns.len() != rows.len() {
                return Err(invalid(
                    "regionColumns and regionRows give one number per nesting level each".into(),
                ));
            }
            let regions: Vec<overview::RegionLayout> = columns
                .into_iter()
                .zip(rows)
                .map(|(columns, rows)| overview::RegionLayout { columns, rows })
                .collect();
            if op == "worldbuildingBacklinks" {
                let Some(entry) = backlinked_entry else {
                    return Err(invalid("worldbuildingBacklinks takes the entry".into()));
                };
                let characters = req_integer(a, "cardTextCharacters")? as usize;
                let (default_end_rank, max_cards) = (req_integer(a, "defaultEndRank")?, req_integer(a, "maxCards")?);
                let mut loaded_ranges = Vec::new();
                for range in a.get::<Vec<Object>>("loadedRanges")?.unwrap_or_default() {
                    loaded_ranges.push(overview::LoadedRange {
                        kind: req_integer(&range, "kind")?,
                        first_rank: req_integer(&range, "firstRank")?,
                        end_rank: req_integer(&range, "endRank")?,
                        step_landed_on: match range.get::<Unknown>("stepLandedOn")? {
                            Some(js_value)
                                if !matches!(js_value.get_type()?, ValueType::Null | ValueType::Undefined) =>
                            {
                                Some(
                                    String::from_utf8(string("stepLandedOn", js_value)?)
                                        .map_err(|_| invalid("stepLandedOn isn't text".into()))?,
                                )
                            }
                            _ => None,
                        },
                    });
                }
                Box::new(move |store| {
                    store
                        .chat_query(|view| {
                            let layout = overview::OverviewLayout {
                                regions_by_nesting_level: &regions,
                                card_text_characters: characters,
                            };
                            overview::read_backlinks(view, book, entry, &layout, &loaded_ranges, default_end_rank, max_cards)
                        })
                        .map(JsTree)
                })
            } else {
                let grouping = match (backlinked_entry, kind) {
                    (None, kind) => overview::Grouping::World { book, kind },
                    (Some(entry), Some(kind)) => overview::Grouping::Backlinks { book, kind, entry },
                    (Some(_), None) => {
                        return Err(invalid("what points at an entry is read by a kind (groupBy)".into()));
                    }
                };
                if op == "worldbuildingOverview" {
                    let (first_rank, end_rank, step_landed_on) = (
                        req_integer(a, "firstRank")?,
                        req_integer(a, "endRank")?,
                        text("stepLandedOn")?,
                    );
                    let characters = req_integer(a, "cardTextCharacters")? as usize;
                    let sort = match text("sort")? {
                        None => None,
                        Some(name) => {
                            let sort = crate::store::sorts::Sort::named(&name)
                                .ok_or_else(|| invalid(format!("no sort is called {name}")))?;
                            if !matches!(grouping, overview::Grouping::World { kind: None, .. }) {
                                return Err(invalid("a sort reads the world ungrouped".into()));
                            }
                            Some((sort, a.get::<bool>("descending")?.unwrap_or(false)))
                        }
                    };
                    Box::new(move |store| {
                        store
                            .chat_query(|view| {
                                let layout = overview::OverviewLayout {
                                    regions_by_nesting_level: &regions,
                                    card_text_characters: characters,
                                };
                                if let Some((sort, descending)) = sort {
                                    return overview::read_sorted_overview(
                                        view, book, &layout, sort, descending, first_rank, end_rank,
                                    );
                                }
                                overview::read_overview(
                                    view,
                                    grouping,
                                    &layout,
                                    first_rank,
                                    end_rank,
                                    step_landed_on.as_deref(),
                                )
                            })
                            .map(JsTree)
                    })
                } else {
                    let from = text("from")?;
                    let by = match a.get::<Unknown>("by")? {
                        Some(js_value)
                            if !matches!(js_value.get_type()?, ValueType::Null | ValueType::Undefined) =>
                        {
                            Some(signed("by", js_value)?)
                        }
                        _ => None,
                    };
                    let step = match (by, text("to")?.as_deref()) {
                        (Some(steps), None) => overview::OverviewStep::InReadingOrder(steps),
                        (None, Some("parent")) => overview::OverviewStep::ToParent,
                        (None, Some("firstChild")) => overview::OverviewStep::ToFirstChild,
                        _ => {
                            return Err(invalid(
                                "worldbuildingStep takes `by` (a whole number) or `to` (parent or firstChild)"
                                    .into(),
                            ));
                        }
                    };
                    Box::new(move |store| {
                        store
                            .chat_query(|view| {
                                overview::step_in_reading_order(view, grouping, &regions, from.as_deref(), step)
                            })
                            .map(JsTree)
                    })
                }
            }
        }
        "worldbuildingRelationEdit" => {
            use crate::store::relations;
            let book = req_integer(a, "book")?;
            let change: Option<String> = a.get("change")?;
            let weak: Option<bool> = a.get("weak")?;
            let change = match change.as_deref() {
                Some("add") => relations::RelationChange::Add {
                    weak: weak.unwrap_or(false),
                },
                Some("move") => relations::RelationChange::Move {
                    new_target: req_integer(a, "newTarget")?,
                },
                Some("remove") => relations::RelationChange::Remove,
                Some("setWeak") => relations::RelationChange::SetWeak(
                    weak.ok_or_else(|| invalid("setWeak takes `weak`".into()))?,
                ),
                _ => return Err(invalid("change is add, move, remove or setWeak".into())),
            };
            let edit = relations::RelationEdit {
                entry: req_integer(a, "entry")?,
                kind: req_integer(a, "kind")?,
                target: req_integer(a, "target")?,
                change,
                after: opt_integer(a, "after")?,
                before: opt_integer(a, "before")?,
            };
            let over: Option<String> = a.get("over")?;
            Box::new(move |store| {
                store
                    .chat_query(|view| {
                        relations::relation_edit(view, book, &edit, over.as_deref().map(str::as_bytes))
                    })
                    .map(JsTree)
            })
        }
        "worldbuildingUnreachableAmong" => {
            use crate::store::chat_query::Js;
            use crate::store::relations;
            let (book, changed, limit) = (
                req_integer(a, "book")?,
                integers(a, "entries")?,
                req_integer(a, "limit")? as usize,
            );
            let id_text = |entity: u64| Js::Text(entity.to_string().into_bytes());
            Box::new(move |store| {
                store
                    .chat_query(|view| {
                        let found = relations::unreachable_among(view, book, &changed, limit)?;
                        Ok(Js::Arr(
                            found
                                .into_iter()
                                .map(|unreachable| {
                                    Js::Obj(vec![
                                        ("entry", id_text(unreachable.entry)),
                                        ("kind", id_text(unreachable.kind)),
                                        (
                                            "entries",
                                            Js::Arr(unreachable.entries.into_iter().map(id_text).collect()),
                                        ),
                                    ])
                                })
                                .collect(),
                        ))
                    })
                    .map(JsTree)
            })
        }
        "worldbuildingRelationKindRetained" => {
            use crate::store::chat_query::Js;
            use crate::store::relations;
            let (book, kind) = (req_integer(a, "book")?, req_integer(a, "kind")?);
            Box::new(move |store| {
                store
                    .chat_query(|view| Ok(Js::Bool(relations::relation_kind_retained(view, book, kind)?)))
                    .map(JsTree)
            })
        }
        "worldbuildingRelationKindInUse" => {
            use crate::store::chat_query::Js;
            use crate::store::relations;
            let (book, kind) = (req_integer(a, "book")?, req_integer(a, "kind")?);
            Box::new(move |store| {
                store
                    .chat_query(|view| Ok(Js::Bool(relations::relation_kind_in_use(view, book, kind)?)))
                    .map(JsTree)
            })
        }
        "worldbuildingSourcesTargeting" | "worldbuildingLiveEntriesOf" => {
            use crate::store::relations;
            let (book, entities) = (req_integer(a, "book")?, integers(a, "entities")?);
            if op == "worldbuildingSourcesTargeting" {
                let limit = req_integer(a, "limit")? as usize;
                Box::new(move |store| {
                    store
                        .chat_query(|view| relations::sources_targeting(view, book, &entities, limit))
                        .map(JsTree)
                })
            } else {
                Box::new(move |store| {
                    store
                        .chat_query(|view| relations::live_entries_of_world(view, book, &entities))
                        .map(JsTree)
                })
            }
        }
        "worldbuildingKindMergeRewrites" => {
            use crate::store::relations;
            let (book, merged, into, limit) = (
                req_integer(a, "book")?,
                req_integer(a, "kind")?,
                req_integer(a, "into")?,
                req_integer(a, "limit")? as usize,
            );
            Box::new(move |store| {
                store
                    .chat_query(|view| {
                        relations::rewrites_merging_relation_kind(view, book, merged, into, limit)
                    })
                    .map(JsTree)
            })
        }
        "worldbuildingNameSuggestion" | "worldbuildingNameSuggestionChunk" => {
            use crate::store::name_suggestion;
            let book = req_integer(a, "book")?;
            if op == "worldbuildingNameSuggestion" {
                Box::new(move |store| {
                    store
                        .chat_query(|view| name_suggestion::read_suggestion(view, book))
                        .map(JsTree)
                })
            } else {
                let limit = req_integer(a, "limit")? as usize;
                Box::new(move |store| {
                    store
                        .chat_query(|view| name_suggestion::job_chunk(view, book, limit))
                        .map(JsTree)
                })
            }
        }
        "worldbuildingPendingJobs" => {
            use crate::store::relations;
            Box::new(move |store| {
                store
                    .chat_query(relations::pending_worldbuilding_jobs)
                    .map(JsTree)
            })
        }
        "worldbuildingBulkChunk" => {
            use crate::store::world_bulk::{BulkAction, BulkQuery};
            let book = req_integer(a, "book")?;
            let kind_and_target = || -> Result<(u64, u64)> { Ok((req_integer(a, "kind")?, req_integer(a, "target")?)) };
            let action = match a.get::<String>("action")?.as_deref() {
                Some("delete") => BulkAction::Delete,
                Some("set") => BulkAction::Set,
                Some("moveTo") => {
                    let (kind, target) = kind_and_target()?;
                    BulkAction::MoveTo { kind, target }
                }
                Some("alsoPutIn") => {
                    let (kind, target) = kind_and_target()?;
                    BulkAction::AlsoPutIn { kind, target }
                }
                _ => return Err(invalid("a bulk action is delete, set, moveTo or alsoPutIn".into())),
            };
            let query = BulkQuery {
                book,
                selected: selected_from_js(a, book)?,
                except: integers(a, "except")?.into_iter().collect(),
                cursor: match a.get::<Unknown>("cursor")? {
                    Some(v) if !matches!(v.get_type()?, ValueType::Null | ValueType::Undefined) => Some(
                        String::from_utf8(string("cursor", v)?).map_err(|_| invalid("a cursor is text".into()))?,
                    ),
                    _ => None,
                },
                limit: req_integer(a, "limit")? as usize,
                walk_steps: req_integer(a, "walkSteps")? as usize,
                action,
            };
            Box::new(move |store| store.world_bulk_chunk(&query).map(JsTree))
        }
        "worldbuildingSelectionCount" => {
            let book = req_integer(a, "book")?;
            let selected = selected_from_js(a, book)?;
            let except: std::collections::HashSet<u64> = integers(a, "except")?.into_iter().collect();
            let cap = req_integer(a, "cap")? as usize;
            let walk_steps = req_integer(a, "walkSteps")? as usize;
            Box::new(move |store| store.world_selection_count(book, &selected, &except, cap, walk_steps).map(JsTree))
        }
        "worldbuildingResults" => {
            use crate::store::world_search::ResultsQuery;
            let book = req_integer(a, "book")?;
            let chips = chips_from_js(a)?;
            let from = match a.get::<Unknown>("from")? {
                Some(cursor) if cursor.get_type()? != ValueType::Null => Some(
                    String::from_utf8(string("cursor", cursor)?)
                        .map_err(|_| invalid("a cursor is text".into()))?,
                ),
                _ => None,
            };
            let query = ResultsQuery {
                book,
                grouping_kind: opt_integer(a, "groupBy")?,
                card_text_characters: req_integer(a, "cardTextCharacters")? as usize,
                clauses: clauses_from_js(a, Scope::book(book))?,
                chips,
                from,
                pages: req_integer(a, "pages")? as usize,
                limit: req_integer(a, "limit")? as usize,
                walk_steps: req_integer(a, "walkSteps")? as usize,
            };
            Box::new(move |store| store.world_results(&query).map(JsTree))
        }
        "worldbuildingCells" => {
            use crate::store::world_cells::{AxisFilter, CellAsk, CellsQuery, Is};
            use crate::store::world_search::Depth;
            let book = req_integer(a, "book")?;
            let mut cells = Vec::new();
            for cell in a.get::<Vec<Object>>("cells")?.unwrap_or_default() {
                let mut filters = Vec::new();
                for filter in cell.get::<Vec<Object>>("filters")?.unwrap_or_default() {
                    let is = match filter.get::<String>("is")?.as_deref() {
                        Some("any") => Is::Any,
                        Some("none") => Is::No,
                        Some("directly") => Is::Target(req_integer(&filter, "target")?, Depth::Directly),
                        Some("anyDepth") => Is::Target(req_integer(&filter, "target")?, Depth::AnyDepth),
                        _ => return Err(invalid("a cell's filter is any, none, directly or anyDepth".into())),
                    };
                    filters.push(AxisFilter {
                        kind: req_integer(&filter, "kind")?,
                        is,
                    });
                }
                cells.push(CellAsk {
                    filters,
                    limit: req_integer(&cell, "limit")? as usize,
                });
            }
            let query = CellsQuery {
                book,
                grouping_kind: opt_integer(a, "groupBy")?,
                card_text_characters: req_integer(a, "cardTextCharacters")? as usize,
                clauses: clauses_from_js(a, Scope::book(book))?,
                chips: chips_from_js(a)?,
                cells,
                count_up_to: req_integer(a, "countUpTo")? as usize,
                walk_steps: req_integer(a, "walkSteps")? as usize,
            };
            Box::new(move |store| store.world_cells(&query).map(JsTree))
        }
        "worldbuildingFind" => {
            let (book, limit) = (req_integer(a, "book")?, req_integer(a, "limit")? as usize);
            let clauses = clauses_from_js(a, Scope::book(book))?;
            Box::new(move |store| store.world_find(book, &clauses, limit).map(JsTree))
        }
        "worldbuildingRelationsRetained" => {
            use crate::store::relations;
            let (book, entity) = (req_integer(a, "book")?, req_integer(a, "entity")?);
            Box::new(move |store| {
                store
                    .chat_query(|view| relations::relations_retained(view, book, entity))
                    .map(JsTree)
            })
        }
        "worldbuildingEntry" => {
            let (book, entity) = (req_integer(a, "book")?, req_integer(a, "entry")?);
            Box::new(move |store| {
                store
                    .chat_query(|view| crate::store::entry_page::read_entry(view, book, entity))
                    .map(JsTree)
            })
        }
        "worldbuildingLabels" => {
            let (book, entities) = (req_integer(a, "book")?, integers(a, "entities")?);
            Box::new(move |store| {
                store
                    .chat_query(|view| crate::store::entry_page::labels(view, book, &entities))
                    .map(JsTree)
            })
        }
        "worldbuildingPictures" => {
            let (book, entities) = (req_integer(a, "book")?, integers(a, "entities")?);
            Box::new(move |store| {
                store
                    .chat_query(|view| crate::store::entry_page::pictures(view, book, &entities))
                    .map(JsTree)
            })
        }
        "worldbuildingPositionAfter" => {
            let (book, after) = (req_integer(a, "book")?, opt_integer(a, "after")?);
            let first = a.get::<bool>("first")?.unwrap_or(false);
            Box::new(move |store| {
                store
                    .chat_query(|view| match (first, after) {
                        (true, _) => crate::store::entry_page::position_first(view, book),
                        (false, after) => crate::store::entry_page::position_after(view, book, after),
                    })
                    .map(JsTree)
            })
        }
        "worldbuildingSorted" => {
            let (book, first_rank, limit) = (
                req_integer(a, "book")?,
                req_integer(a, "firstRank")?,
                req_integer(a, "limit")? as usize,
            );
            let name = a.get::<String>("sort")?.ok_or_else(|| invalid(format!("{op} needs a sort")))?;
            let sort = crate::store::sorts::Sort::named(&name).ok_or_else(|| invalid(format!("no sort is called {name}")))?;
            let descending = a.get::<bool>("descending")?.unwrap_or(false);
            Box::new(move |store| {
                store
                    .chat_query(|view| {
                        let found =
                            crate::store::sorts::from_rank(view, book, sort, descending, first_rank, limit)?;
                        Ok(crate::store::chat_query::Js::Arr(
                            found.into_iter().map(crate::store::chat_query::Js::Big).collect(),
                        ))
                    })
                    .map(JsTree)
            })
        }
        "worldbuildingRelationsOfNewEntry" => {
            let (book, kind, target) = (
                req_integer(a, "book")?,
                req_integer(a, "kind")?,
                req_integer(a, "target")?,
            );
            Box::new(move |store| {
                store
                    .chat_query(|view| {
                        crate::store::relations::relations_of_new_entry(view, book, kind, target)
                    })
                    .map(JsTree)
            })
        }
        "resolving" => {
            let book = req_integer(a, "book")?;
            Box::new(move |s| s.chat_query(|v| b::resolving_page(v, book)).map(JsTree))
        }
        "textLinkCandidates" => {
            let (book, entry, max_reads) = (
                req_integer(a, "book")?,
                req_integer(a, "entry")?,
                req_integer(a, "maxReads")? as usize,
            );
            let text = a
                .get::<String>("text")?
                .ok_or_else(|| invalid(format!("{op} needs a text")))?;
            Box::new(move |s| {
                s.chat_query(|v| {
                    crate::store::references::link_candidates(v, book, entry, &text, max_reads)
                })
                .map(JsTree)
            })
        }
        "worldbuildingKeySuggestions" => {
            let (book, limit) = (req_integer(a, "book")?, req_integer(a, "limit")? as usize);
            let typed = string(
                "typed",
                a.get::<Unknown>("typed")?
                    .ok_or_else(|| invalid(format!("{op} needs a typed")))?,
            )?;
            Box::new(move |s| {
                s.chat_query(|v| crate::store::references::key_suggestions(v, book, &typed, limit))
                    .map(JsTree)
            })
        }
        "worldbuildingKeyEntries" => {
            let (book, entry, limit) = (
                req_integer(a, "book")?,
                req_integer(a, "entry")?,
                req_integer(a, "limit")? as usize,
            );
            let key_text = string(
                "key",
                a.get::<Unknown>("key")?
                    .ok_or_else(|| invalid(format!("{op} needs a key")))?,
            )?;
            Box::new(move |s| {
                s.chat_query(|v| crate::store::references::entries_with_key(v, book, entry, &key_text, limit))
                    .map(JsTree)
            })
        }
        "mentionCandidates" => {
            use crate::store::references as r;
            let (book, after, limit) = (
                req_integer(a, "book")?,
                opt_integer(a, "after")?,
                req_integer(a, "limit")? as usize,
            );
            let mut names = Vec::new();
            for name in a
                .get::<Vec<Object>>("names")?
                .ok_or_else(|| invalid(format!("{op} needs names")))?
            {
                let text = string(
                    "text",
                    name.get::<Unknown>("text")?
                        .ok_or_else(|| invalid("a name needs a text".into()))?,
                )?;
                let regex_flags = name.get::<String>("regexFlags")?;
                names.push(r::MentionName { text, regex_flags });
            }
            Box::new(move |s| {
                s.chat_query(|v| r::mention_candidates(v, book, &names, after, limit))
                    .map(JsTree)
            })
        }
        "entryTexts" => {
            let (book, entries) = (req_integer(a, "book")?, integers(a, "entries")?);
            Box::new(move |s| {
                s.chat_query(|v| crate::store::references::entry_texts(v, book, &entries))
                    .map(JsTree)
            })
        }
        "bookStats" => {
            let (book, entries) = (req_integer(a, "book")?, integers(a, "entries")?);
            Box::new(move |s| {
                s.chat_query(|v| crate::store::references::stats(v, book, &entries))
                    .map(JsTree)
            })
        }
        "history" => {
            let (entity, before, limit) = (
                req_integer(a, "entity")?,
                opt_integer(a, "before")?,
                req_integer(a, "limit")? as usize,
            );
            let slot = match a.get::<Unknown>("field")? {
                Some(v) if !matches!(v.get_type()?, ValueType::Null | ValueType::Undefined) => {
                    Some(field_arg(v)?)
                }
                _ => None,
            };
            Box::new(move |s| {
                s.chat_query(|v| h::history_page(v, entity, slot.as_ref(), before, limit))
                    .map(JsTree)
            })
        }
        "historyValue" => {
            let (entity, id) = (req_integer(a, "entity")?, req_integer(a, "id")?);
            let f = field_arg(
                a.get::<Unknown>("field")?
                    .ok_or_else(|| invalid("historyValue needs a field".into()))?,
            )?;
            Box::new(move |s| {
                s.chat_query(|v| h::history_value(v, entity, &f, id))
                    .map(JsTree)
            })
        }
        "entryChangesSince" => {
            let (entity, since) = (req_integer(a, "entity")?, req_integer(a, "since")?);
            let session = opt_integer(a, "session")?;
            Box::new(move |s| {
                s.chat_query(|v| h::changes_since(v, entity, since, session))
                    .map(JsTree)
            })
        }
        "deletedIn" => {
            let (book, set) = (req_integer(a, "book")?, req_integer(a, "set")?);
            let limit = req_integer(a, "limit")? as usize;
            Box::new(move |s| s.chat_query(|v| h::deleted_in(v, book, set, limit)).map(JsTree))
        }
        "lastChanges" => {
            let entities = integers(a, "entities")?;
            Box::new(move |s| {
                s.chat_query(|v| {
                    let mut out = Vec::with_capacity(entities.len());
                    for &e in &entities {
                        out.push(crate::store::chat_query::Js::Big(h::last_change(v, e)?));
                    }
                    Ok(crate::store::chat_query::Js::Arr(out))
                })
                .map(JsTree)
            })
        }
        "historyFields" => {
            let (entity, limit) = (req_integer(a, "entity")?, req_integer(a, "limit")? as usize);
            let after = match a.get::<Unknown>("after")? {
                Some(v) => match v.get_type()? {
                    ValueType::Undefined => None,
                    ValueType::Null => Some(None),
                    _ => Some(Some(field_arg(v)?)),
                },
                None => None,
            };
            Box::new(move |s| {
                s.chat_query(|v| h::history_fields(v, entity, after.clone(), limit))
                    .map(JsTree)
            })
        }
        "deleted" => {
            let (book, after, limit) = (
                req_integer(a, "book")?,
                opt_integer(a, "after")?,
                req_integer(a, "limit")? as usize,
            );
            Box::new(move |s| {
                s.chat_query(|v| h::deleted_page(v, book, after, limit))
                    .map(JsTree)
            })
        }
        other => return Err(invalid(format!("no world read {other}"))),
    };
    Ok(query)
}

#[napi(object)]
pub struct TextMatchClause {
    pub text: String,
    pub prefix: bool,
    pub negate: bool,
}

#[napi]
pub fn text_matches(clauses: Vec<TextMatchClause>, texts: Vec<String>) -> Vec<Option<Vec<u32>>> {
    let clauses: Vec<crate::search::text::MatchClause> = clauses
        .into_iter()
        .map(|c| crate::search::text::MatchClause { text: c.text, prefix: c.prefix, negate: c.negate })
        .collect();
    texts
        .iter()
        .map(|text| {
            crate::search::text::match_spans(text, &clauses)
                .map(|spans| spans.into_iter().flat_map(|(start, end)| [start, end]).collect())
        })
        .collect()
}
