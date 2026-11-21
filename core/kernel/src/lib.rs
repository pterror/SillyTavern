//! The kernel: runs modules holding only the references they were given, in pluggable runtimes.

pub mod budget;
pub mod js;
pub mod js_compile;
pub mod kernel;
pub mod lua;
pub mod runtime;
pub use st_core_value as value;
pub mod wasm;
