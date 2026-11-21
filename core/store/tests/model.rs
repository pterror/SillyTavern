//! The suite, run against the in-memory model.

use std::rc::Rc;

use st_core_store::Run;
use st_core_store::model::ModelStore;

fn open(run: Rc<dyn Run>) -> ModelStore {
    ModelStore::new(run)
}

st_core_store::store_suite!(open);
