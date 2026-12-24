#[global_allocator]
static ALLOCATOR: memory::Counting<mimalloc::MiMalloc> = memory::Counting(mimalloc::MiMalloc);

pub mod direct;
pub mod faults;
mod ffi;
pub mod keyspace;
pub mod log;
pub mod memory;
pub mod search;
pub mod store;
pub mod sync;
