//! The store: everything with history, under capability scopes.
//!
//! [`Store`] is what every store gives, and its documentation and [`rules`] are the rules every store keeps.
//! [`model::ModelStore`] keeps them in memory; [`durable::DurableStore`] keeps them on the engine, through the
//! [`durable::Log`] it needs. [`suite`] is the test suite every store must pass: targeted cases, and seeded random
//! operations checked against a simple reference.

mod interface;
pub mod durable;
pub mod model;
pub mod rules;
pub mod suite;

pub use interface::*;
