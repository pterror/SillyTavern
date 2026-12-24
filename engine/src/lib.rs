#[global_allocator]
static ALLOCATOR: memory::Counting<mimalloc::MiMalloc> = memory::Counting(mimalloc::MiMalloc);

pub mod direct;
mod disk;
mod ecc;
pub mod faults;
mod ffi;
mod full_check;
#[cfg(test)]
mod full_check_tests;
pub mod keyspace;
pub mod log;
pub mod memory;
pub mod search;
pub mod store;
pub mod sync;
