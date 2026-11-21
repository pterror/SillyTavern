//! The suite, run against the in-memory model.

use std::rc::Rc;

use st_core_store::Run;
use st_core_store::model::ModelStore;

fn open(run: Rc<dyn Run>) -> ModelStore {
    ModelStore::new(run)
}

fn seeds() -> Vec<u64> {
    let var = |name: &str| std::env::var(name).ok().and_then(|s| s.parse::<u64>().ok());
    if let Some(s) = var("ST_STORE_SEED") {
        return vec![s];
    }
    let base = var("ST_STORE_BASE").unwrap_or(1);
    (base..base + var("ST_STORE_SEEDS").unwrap_or(8)).collect()
}

#[test]
fn random_operations_read_as_the_reference_says() {
    let steps = std::env::var("ST_STORE_STEPS")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(300);
    for seed in seeds() {
        st_core_store::suite::random::run(&open, seed, steps);
    }
}
