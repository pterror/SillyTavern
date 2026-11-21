//! The suite every store must pass, run against any implementation of [`Store`](crate::Store).
//!
//! [`store_suite!`](crate::store_suite) makes a test of each case for a store that the given function opens empty,
//! handed the [`Run`](crate::Run) its functions run on.

pub mod cases;
pub mod oracle;
pub mod random;
pub mod toys;
