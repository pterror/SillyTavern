//! The file that names the format a store is in. A store in another one is refused before anything in it is touched: an
//! engine that doesn't know a record can't tell it from one that was cut short, and would cut the log there.

use std::fs;
use std::io::{ErrorKind, Write};
use std::path::Path;

use super::{StoreError, StoreResult, bulk};
use crate::disk;
use crate::keyspace::run::{self, FORMAT};

const FILE: &str = "format";

enum Found {
    Nothing,
    Format(u8),
    Unnamed,
}

/// What format the files in `dir` are in, by its runs.
fn of_files(dir: &Path) -> StoreResult<Found> {
    let runs = match fs::read_dir(dir.join("runs")) {
        Ok(files) => files.collect::<Result<Vec<_>, _>>()?,
        Err(e) if e.kind() == ErrorKind::NotFound => Vec::new(),
        Err(e) => return Err(e.into()),
    };
    if let Some(format) = runs.iter().find_map(|f| run::format_of(&f.path())) {
        return Ok(Found::Format(format));
    }
    let of_a_store = |name: &str| name.starts_with("log-") || name == bulk::LOAD_DIR;
    for f in fs::read_dir(dir)? {
        if f?.file_name().to_str().is_some_and(of_a_store) {
            return Ok(Found::Unnamed);
        }
    }
    Ok(if runs.is_empty() { Found::Nothing } else { Found::Unnamed })
}

fn write(dir: &Path) -> StoreResult<()> {
    let tmp = dir.join(format!("{FILE}.tmp"));
    let mut file = fs::File::create(&tmp)?;
    writeln!(file, "{FORMAT}")?;
    disk::sync(&tmp, &file)?;
    disk::rename(&tmp, &dir.join(FILE))?;
    disk::sync_dir(dir)?;
    Ok(())
}

/// Refuses the store in `dir` if it is in another format than this engine's, and names the format of a new one. To be
/// called with its lock held.
pub fn check(dir: &Path, read_only: bool) -> StoreResult<()> {
    let refused = |what: String| {
        Err(StoreError::Rejected(format!(
            "the store in {} is {what}, and this version reads only format {FORMAT}; nothing in it was changed",
            dir.display()
        )))
    };
    let named = match fs::read(dir.join(FILE)) {
        Ok(b) => std::str::from_utf8(&b).ok().and_then(|t| t.trim().parse::<u8>().ok()),
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    let found = match named {
        Some(FORMAT) => return Ok(()),
        Some(format) => Found::Format(format),
        None => of_files(dir)?,
    };
    match found {
        Found::Nothing | Found::Format(FORMAT) if read_only => Ok(()),
        Found::Nothing | Found::Format(FORMAT) => write(dir),
        Found::Format(format) => refused(format!("in format {format}")),
        Found::Unnamed => refused("in a format it doesn't name, as formats before 6 are".into()),
    }
}
