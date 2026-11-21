//! The kernel: runs modules holding only the references they were given, in pluggable runtimes.

pub mod budget;
pub mod js;
pub mod js_compile;
pub mod kernel;
pub mod lua;
pub mod runtime;
pub use st_core_value as value;

/// The process's one minter of references, taken by the kernel before anything else can.
static MINTER: std::sync::LazyLock<value::Minter> =
    std::sync::LazyLock::new(|| value::Minter::take().expect("the minter of references was taken by something else"));

pub(crate) fn take_minter() {
    std::sync::LazyLock::force(&MINTER);
}

pub(crate) fn mint(id: u64) -> value::Ref {
    MINTER.mint(id)
}
pub mod wasm;
