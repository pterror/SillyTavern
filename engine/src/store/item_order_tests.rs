use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;

use super::item_order::{self, ALL, WITH_VALUE};
use super::*;
use crate::log::format::{FieldRef, Value, kind_by_name};

fn temp_dir(name: &str) -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    let dir = st_test_run_root::run_root().join(format!(
        "st-engine-item-order-{}-{name}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&dir);
    dir
}

fn rec(kind: &str, values: Vec<Value>) -> Record {
    Record::new(kind_by_name(kind).unwrap(), values).unwrap()
}

fn query<T: Send + 'static>(s: &Store, f: impl FnOnce(&View) -> StoreResult<T> + Send + 'static) -> T {
    s.derived(f).unwrap()
}

fn item_place(e: u64, item: u64, position: u64) -> Record {
    rec("itemPlace", vec![Value::Id(e), Value::UInt(0), Value::UInt(item), Value::UInt(position)])
}

fn item_delete(e: u64, item: u64) -> Record {
    rec("itemDelete", vec![Value::Id(e), Value::UInt(0), Value::UInt(item)])
}

fn item_text(e: u64, item: u64, t: &str) -> Record {
    rec(
        "textValue",
        vec![Value::Sel(0, e), Value::Field(library::item_field(0, item)), Value::Text(t.as_bytes().to_vec()), Value::Absent, Value::Absent],
    )
}

fn value_delete(e: u64, f: FieldRef) -> Record {
    rec("valueDelete", vec![Value::Sel(0, e), Value::Field(f), Value::Absent, Value::Absent])
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
}

#[test]
fn the_item_index_follows_places_deletes_and_values() {
    let dir = temp_dir("items");
    let s = Store::open(&dir, StoreConfig::default()).unwrap();
    s.commit_wait(vec![rec("entityCreate", vec![Value::Id(1), Value::UInt(0), Value::Text(b"a.png".to_vec()), Value::F64(0.0)])]).unwrap();
    let mut places: BTreeMap<u64, u64> = BTreeMap::new();
    let mut valued: BTreeMap<u64, bool> = BTreeMap::new();
    let mut rng = Rng(0x9e37_79b9_7f4a_7c15);
    for step in 0..1500 {
        let item = rng.below(60);
        let r = match rng.below(5) {
            0 | 1 => {
                let mut position = rng.below(1 << 40);
                while places.values().any(|p| *p == position) {
                    position += 1;
                }
                places.insert(item, position);
                item_place(1, item, position)
            }
            2 => {
                places.remove(&item);
                valued.remove(&item);
                item_delete(1, item)
            }
            3 => {
                let t = if rng.below(3) == 0 { "" } else { "x" };
                valued.insert(item, !t.is_empty());
                item_text(1, item, t)
            }
            _ => {
                valued.remove(&item);
                value_delete(1, library::item_field(0, item))
            }
        };
        let model: BTreeMap<u64, (u64, bool)> =
            places.iter().map(|(i, p)| (*i, (*p, valued.get(i).copied().unwrap_or(false)))).collect();
        s.commit_wait(vec![r]).unwrap();
        if step % 50 != 49 {
            continue;
        }
        let mut by_position: Vec<(u64, u64, bool)> = model.iter().map(|(i, (p, v))| (*p, *i, *v)).collect();
        by_position.sort();
        let expected = by_position.clone();
        query(&s, move |v| {
            assert_eq!(item_order::count(v, 1, 0, ALL)?, expected.len() as u64);
            assert_eq!(item_order::count(v, 1, 0, WITH_VALUE)?, expected.iter().filter(|e| e.2).count() as u64);
            assert_eq!(item_order::all(v, 1, 0)?, expected.iter().map(|e| (e.0, e.1)).collect::<Vec<_>>());
            let valued: Vec<_> = expected.iter().filter(|e| e.2).collect();
            for (r, (p, i, _)) in expected.iter().enumerate() {
                assert_eq!(item_order::rank_before(v, 1, 0, *p, *i, ALL)?, r as u64);
                assert_eq!(item_order::select(v, 1, 0, ALL, r as u64)?, Some((*p, *i)));
                let before = valued.iter().filter(|e| (e.0, e.1) < (*p, *i)).count();
                assert_eq!(item_order::rank_before(v, 1, 0, *p, *i, WITH_VALUE)?, before as u64);
                let next = item_order::select(v, 1, 0, ALL, r as u64 + 1)?;
                assert_eq!(next, expected.get(r + 1).map(|e| (e.0, e.1)));
            }
            for (r, (p, i, _)) in valued.iter().enumerate() {
                assert_eq!(item_order::select(v, 1, 0, WITH_VALUE, r as u64)?, Some((*p, *i)));
            }
            assert_eq!(item_order::select(v, 1, 0, ALL, expected.len() as u64)?, None);
            Ok(())
        });
    }
    drop(s);
    fs::remove_dir_all(dir).unwrap();
}

