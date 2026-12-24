//! Repaired blocks: writing them back, and the account of them that `Store::stats` gives.

use std::collections::BTreeSet;
use std::io;
use std::path::Path;

use super::parity::Blocks;
use crate::disk;

/// Blocks listed per file.
const LISTED: usize = 64;

/// A file with damage found in it since the store was opened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DamagedFile {
    pub file: String,
    /// Records in a log file that failed its first full check. Which of them are damaged isn't known, so all are read
    /// unverified. None if the damage came later, when only the blocks at `offsets` are lost.
    pub records: Option<u64>,
    /// There may be more than `records`.
    pub at_least: bool,
    /// Where reads failed, up to a limit.
    pub offsets: Vec<u64>,
}

impl DamagedFile {
    pub fn new(file: String) -> DamagedFile {
        DamagedFile {
            file,
            records: None,
            at_least: false,
            offsets: Vec::new(),
        }
    }

    pub fn add(&mut self, offset: u64) {
        if self.offsets.len() < LISTED && !self.offsets.contains(&offset) {
            self.offsets.push(offset);
        }
    }
}

/// Blocks of a file that were rebuilt since the store was opened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepairedFile {
    pub file: String,
    pub blocks: u64,
    /// Where they are, up to a limit.
    pub offsets: Vec<u64>,
    /// All of them were written back. If not, the disk refused it or the store is open read-only, and each read of
    /// them rebuilds them.
    pub written: bool,
}

/// Offsets of a file's repaired blocks.
#[derive(Default)]
pub struct Repaired {
    all: BTreeSet<u64>,
    unwritten: BTreeSet<u64>,
}

impl Repaired {
    pub fn add(&mut self, offsets: &[u64], written: bool) {
        for at in offsets {
            self.all.insert(*at);
            if written {
                self.unwritten.remove(at);
            } else {
                self.unwritten.insert(*at);
            }
        }
    }

    pub fn report(&self, file: String) -> RepairedFile {
        RepairedFile {
            file,
            blocks: self.all.len() as u64,
            offsets: self.all.iter().copied().take(LISTED).collect(),
            written: self.unwritten.is_empty(),
        }
    }
}

/// Writes rebuilt blocks in place. Only bad blocks may be given, so that a write that is cut short loses nothing.
pub fn write_back(path: &Path, block: u64, blocks: &Blocks) -> io::Result<()> {
    let handle = std::fs::OpenOptions::new().write(true).open(path)?;
    for (b, bytes) in blocks {
        disk::write_hooked(path, &handle, bytes, b * block)?;
    }
    disk::sync(path, &handle)
}
