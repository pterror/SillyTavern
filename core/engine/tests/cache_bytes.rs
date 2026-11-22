//! The cache charges what it allocates: after every insert, eviction and removal, the heap it holds (what the
//! allocator counts above where it started) is exactly the bytes it says it holds.
//!
//! Alone in its binary, so the allocation count it reads is the cache's.

use st_core_engine::keyspace::block::{Block, BlockBuilder, KIND_DATA};
use st_core_engine::keyspace::cache::{Cache, Shared};
use st_core_engine::keyspace::val::Val;
use st_core_engine::memory::{Counting, committed};

#[global_allocator]
static ALLOCATOR: Counting<std::alloc::System> = Counting(std::alloc::System);

fn block(n: usize, fill: u8) -> Shared<Block> {
    let mut b = BlockBuilder::default();
    for i in 0..n {
        b.add(format!("key {i:06}").as_bytes(), &Val::Put(vec![fill; 10 + i % 50]));
    }
    Shared::new(Block::parse(b.finish(KIND_DATA)).unwrap())
}

#[test]
fn the_bytes_a_cache_charges_are_the_heap_it_holds() {
    let base = committed();
    let cap = 256 << 10;
    let cache = Cache::new(cap);
    let held = || committed() - base;
    for i in 0..2000u64 {
        match i % 3 {
            0 => {
                let b = block(1 + (i as usize % 40), i as u8);
                let heap = b.heap();
                cache.insert_at((i % 7, i), b, heap);
            }
            1 => {
                let mut v = Vec::with_capacity(20 + (i as usize % 300));
                v.extend(std::iter::repeat_n(i as u8, 10 + i as usize % 200));
                let heap = v.capacity();
                let key = format!("value {}", i % 500);
                cache.insert(key.as_bytes(), Shared::new(v), heap);
            }
            _ => {
                if i % 11 == 0 {
                    cache.remove(format!("value {}", (i / 2) % 500).as_bytes());
                }
                drop(cache.get::<Vec<u8>>(format!("value {}", i % 500).as_bytes()));
                drop(cache.get_at::<Block>((i % 7, i - 2)));
            }
        }
        assert_eq!(held(), cache.bytes(), "after step {i}");
        assert!(cache.bytes() <= cap, "after step {i}");
    }
    assert!(cache.len() > 10, "the cache held entries to the end");
    drop(cache);
    assert_eq!(committed(), base, "a dropped cache leaves nothing");
}
