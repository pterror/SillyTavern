//! The full check of the log, and of the files that protect it (`crate::full_check`).

use std::fs;
use std::io;

use super::{Log, LogError, LogResult, Shared, file_name, parse_file_name};
use crate::disk::DataFile;
use crate::full_check::{Checked, FileId, Piece, Read};

impl Shared {
    /// Reads and repairs the blocks of a piece of a log file; how many bytes it read.
    fn check_blocks(&self, file: u64, piece: &Piece) -> LogResult<u64> {
        let sums = self.sums_to_check(file)?;
        // A file that was cut has fewer pieces than it had.
        let end = if piece.last { sums.len() } else { sums.len().min(piece.to) };
        let from = piece.from;
        if from >= end {
            return Ok(0);
        }
        let reader = DataFile::open(&self.dir.join(file_name(&self.cfg, file)))?;
        reader.fetch(from, end - from);
        let (mut at, mut buf) = (from, Vec::new());
        while at < end {
            buf.clear();
            match self.read_blocks(file, &reader, &sums, (at, end), true, &mut buf) {
                Ok(()) => break,
                Err(LogError::Damaged { offset, .. }) => at = offset + self.cfg.block_size,
                Err(e) => return Err(e),
            }
        }
        reader.uncache(from, end - from);
        Ok(end - from)
    }
}

impl Checked for Log {
    fn check_files(&self, files: &mut Vec<(FileId, u64)>) -> io::Result<()> {
        let sh = &self.shared;
        let growing = sh.growing_files(files);
        for entry in fs::read_dir(&sh.dir)? {
            let entry = entry?;
            let name = entry.file_name();
            let file = name.to_str().and_then(|n| parse_file_name(&sh.cfg, n));
            let Some(file) = file.filter(|f| *f < growing) else {
                continue;
            };
            // Cleaning may remove it meanwhile.
            let Ok(meta) = entry.metadata() else { continue };
            // An empty file was cut, so it gets a piece too.
            let len = meta.len().max(1);
            files.push((FileId::Log(file), len));
            files.push((FileId::Sums(file), sh.sums_size(len)));
            files.push((FileId::Extra(file), sh.extra_size(len)));
        }
        Ok(())
    }

    fn check_piece(&self, piece: &Piece) -> Read {
        let sh = &self.shared;
        let part = (piece.from, piece.to);
        let bytes = |bytes| Read { bytes, protect: false };
        let (file, read) = match piece.file {
            FileId::Log(file) => (file, sh.check_blocks(file, piece).map(bytes)),
            FileId::Sums(file) => (file, sh.check_sums(file).map(bytes)),
            FileId::Extra(file) => (file, sh.check_extra(file, part).map(bytes)),
            FileId::GrowingExtra(file) => return sh.check_growing_extra(file, part),
            FileId::Copy { file, stretch } => return sh.check_copy(file, stretch, part),
            FileId::Run(..) | FileId::RunExtra(..) => unreachable!("the log has no runs"),
        };
        read.unwrap_or_else(|e| {
            // Removed by cleaning if it's gone.
            if self.file_path(file).exists() {
                let name = self.file_name(file);
                eprintln!("st-engine: can't check record log file {name}: {e}");
            }
            Read::default()
        })
    }
}
