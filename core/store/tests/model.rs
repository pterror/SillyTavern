//! The suite, run against the in-memory model.

use std::rc::Rc;

use st_core_store::model::ModelStore;
use st_core_store::{Config, Run};

fn open(run: Rc<dyn Run>, config: Config) -> ModelStore {
    ModelStore::with(run, config)
}

st_core_store::store_suite!(open);
