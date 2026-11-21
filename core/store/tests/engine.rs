//! The suite, run against the store on the engine: on threads, and under the engine's seeded simulation.

mod common;

use std::rc::Rc;

use st_core_store::{Config, Run};

mod threaded {
    use super::*;

    fn open(run: Rc<dyn Run>, config: Config) -> st_core_store::durable::DurableStore<common::EngineLog> {
        common::fresh(run, config, None)
    }

    st_core_store::store_suite!(open);
}

mod simulated {
    use super::*;

    fn seed() -> u64 {
        std::env::var("ST_SIM_SEED")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(7)
    }

    fn open(run: Rc<dyn Run>, config: Config) -> st_core_store::durable::DurableStore<common::EngineLog> {
        common::fresh(run, config, Some(seed()))
    }

    st_core_store::store_suite!(open);
}
