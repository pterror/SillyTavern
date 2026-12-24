//! Which runs there are. No file lists them: together, by their names, they must have every flush up to the last. Extra
//! blocks without their run (see `protect`) tell of a missing one.

use std::cmp::Reverse;
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::Arc;

use super::protect::{Repairs, RunId, parse_ecc_name};
use super::run::{Run, parse_run_name};
use super::{KsError, KsResult};
use crate::disk::remove;

/// The runs in a directory, newest first.
pub(super) struct Found {
    pub(super) runs: Vec<Arc<Run>>,
    /// The flush after the last that is in a run.
    pub(super) next: u64,
}

impl Found {
    pub(super) fn open(dir: &Path, repairs: &Arc<Repairs>, read_only: bool) -> KsResult<Found> {
        let mut found = Vec::new();
        let mut eccs = Vec::new();
        for entry in fs::read_dir(dir)? {
            let name = entry?.file_name();
            let Some(name) = name.to_str() else { continue };
            if name.starts_with("run-") && name.ends_with(".tmp") {
                if !read_only {
                    remove(&dir.join(name))?;
                }
            } else if let Some(id) = parse_run_name(name) {
                found.push(id);
            } else if let Some(id) = parse_ecc_name(name) {
                eccs.push(id);
            }
        }
        let widest_first = |&(lo, hi): &RunId| (lo, Reverse(hi));
        found.sort_by_key(widest_first);
        eccs.sort_by_key(widest_first);

        // Deleted once everything else could be opened.
        let mut replaced: Vec<RunId> = Vec::new();
        let mut in_memory = BTreeMap::new();
        for &id in &eccs {
            if found.contains(&id) {
                continue;
            }
            let is_covered = found.iter().any(|r| r.0 <= id.0 && id.1 <= r.1);
            if is_covered || inputs_of(&found, id).is_some() {
                replaced.push(id);
                continue;
            }
            let path = repairs.run_path(id);
            let Some(bytes) = repairs.missing_run(id) else {
                return Err(KsError::Corrupt {
                    file: path.display().to_string(),
                    why: "the file is missing, and its extra blocks aren't enough to make it again".into(),
                });
            };
            if !path.exists() {
                in_memory.insert(id, bytes);
            }
            found.push(id);
            found.sort_by_key(widest_first);
        }

        let open = |id: RunId| Run::open_with(&repairs.run_path(id), id, Some(repairs.clone()));
        let mut runs: Vec<Arc<Run>> = Vec::new();
        let mut next = 0;
        for &id in &found {
            let (lo, hi) = id;
            if hi < next {
                replaced.push(id);
                continue;
            }
            if lo != next {
                return Err(KsError::Corrupt {
                    file: repairs.run_path(id).display().to_string(),
                    why: if lo > next {
                        format!("flushes {next} to {} are in no run", lo - 1)
                    } else {
                        "partially overlaps another run's flushes".into()
                    },
                });
            }
            // A crash came between a merged run and its extra blocks. What it was made from is all there, so it is
            // merged again rather than used without them.
            if !eccs.contains(&id)
                && let Some(inputs) = inputs_of(&found, id)
                && inputs.iter().all(|i| open(*i).is_ok())
            {
                replaced.push(id);
                continue;
            }
            runs.push(Arc::new(match in_memory.remove(&id) {
                Some(bytes) => Run::in_memory(&repairs.run_path(id), bytes, lo, hi)?,
                None => open(id)?,
            }));
            next = hi + 1;
        }
        runs.reverse();
        for w in runs.windows(2) {
            if w[0].covered < w[1].covered {
                return Err(KsError::Corrupt {
                    file: w[0].path.display().to_string(),
                    why: "covers less of the log than an older run".into(),
                });
            }
        }
        if !read_only {
            for id in replaced {
                remove(&repairs.run_path(id))?;
                remove(&repairs.ecc_path(id))?;
            }
        }
        Ok(Found { runs, next })
    }
}

/// The runs among `found` that together have the flushes of `of`, if there are such. `found` is in the order of its
/// ranges, the widest first, and each two of them are apart or one is in the other.
fn inputs_of(found: &[RunId], of: RunId) -> Option<Vec<RunId>> {
    let mut inputs = Vec::new();
    let mut next = of.0;
    for &id in found {
        if id != of && id.0 == next && id.1 <= of.1 {
            inputs.push(id);
            next = id.1 + 1;
        }
    }
    (next == of.1 + 1).then_some(inputs)
}
