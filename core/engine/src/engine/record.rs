//! A record as its deriver reads it, and as its committer writes it: bytes in order, which need not fit in memory.

use std::fs::{File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::log;

/// The bytes a pending record keeps in memory before it writes them to its file.
const HELD: usize = 1 << 20;

/// What a record's next piece is, read on demand: none once its last was read.
pub(super) type NextPiece<'a> = &'a mut dyn FnMut() -> io::Result<Option<Vec<u8>>>;

/// A record being derived: one item's bytes, or a replay's pieces, read one at a time as they are needed.
pub struct Record<'a> {
    piece: std::borrow::Cow<'a, [u8]>,
    at: usize,
    next: Option<NextPiece<'a>>,
    read: u64,
}

impl<'a> Record<'a> {
    pub fn bytes(b: &'a [u8]) -> Record<'a> {
        Record {
            piece: std::borrow::Cow::Borrowed(b),
            at: 0,
            next: None,
            read: 0,
        }
    }

    pub(super) fn pieces(first: Vec<u8>, next: NextPiece<'a>) -> Record<'a> {
        Record {
            piece: std::borrow::Cow::Owned(first),
            at: 0,
            next: Some(next),
            read: 0,
        }
    }

    /// How many of its bytes were read.
    pub fn read_bytes(&self) -> u64 {
        self.read
    }

    /// Reads to its end; returns how many bytes it held.
    pub fn finish(&mut self) -> io::Result<u64> {
        let mut sink = [0u8; 4096];
        while io::Read::read(self, &mut sink)? > 0 {}
        Ok(self.read)
    }

    /// What is left of it, whole.
    pub fn rest(&mut self) -> io::Result<Vec<u8>> {
        let mut out = Vec::new();
        io::Read::read_to_end(self, &mut out)?;
        Ok(out)
    }
}

impl io::Read for Record<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        while self.at == self.piece.len() {
            let Some(next) = self.next.as_mut() else { return Ok(0) };
            match next()? {
                Some(p) => (self.piece, self.at) = (std::borrow::Cow::Owned(p), 0),
                None => {
                    self.next = None;
                    return Ok(0);
                }
            }
        }
        let n = buf.len().min(self.piece.len() - self.at);
        buf[..n].copy_from_slice(&self.piece[self.at..self.at + n]);
        self.at += n;
        self.read += n as u64;
        Ok(n)
    }
}

/// A record its committer writes as it goes: [`HELD`] bytes in memory, the rest in a file beside the log, removed
/// once the record is committed or dropped.
pub(super) struct Pending {
    dir: PathBuf,
    held: Vec<u8>,
    file: Option<(PathBuf, File)>,
    spilled: u64,
    pub(super) failed: Option<io::Error>,
}

/// A pending record's file a crash left, which an open removes.
pub(super) fn is_pending(name: &str) -> bool {
    name.starts_with("pend-") && name.ends_with(".rec")
}

impl Pending {
    pub(super) fn new(dir: &Path) -> Pending {
        Pending {
            dir: dir.to_path_buf(),
            held: Vec::new(),
            file: None,
            spilled: 0,
            failed: None,
        }
    }

    pub(super) fn len(&self) -> u64 {
        self.spilled + self.held.len() as u64
    }

    pub(super) fn write(&mut self, bytes: &[u8]) {
        self.held.extend_from_slice(bytes);
        if self.held.len() >= HELD
            && self.failed.is_none()
            && let Err(e) = self.spill()
        {
            self.failed = Some(e);
        }
    }

    fn spill(&mut self) -> io::Result<()> {
        if self.file.is_none() {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = self.dir.join(format!(
                "pend-{:08x}-{:016x}.rec",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            let file = OpenOptions::new().read(true).write(true).create_new(true).open(&path)?;
            self.file = Some((path, file));
        }
        let (path, file) = self.file.as_ref().unwrap();
        log::write_at(path, file, &self.held, self.spilled)?;
        self.spilled += self.held.len() as u64;
        self.held.clear();
        Ok(())
    }

    /// Calls `each` with the record's pieces in order, read back a piece at a time.
    pub(super) fn pieces<E: From<io::Error>>(
        &self,
        mut each: impl FnMut(log::Piece, &[u8]) -> Result<(), E>,
    ) -> Result<(), E> {
        let len = self.len() as usize;
        let mut buf = Vec::new();
        for (piece, r) in log::Piece::split(len) {
            let from_file = (r.start as u64) < self.spilled;
            if !from_file {
                let at = r.start - self.spilled as usize;
                each(piece, &self.held[at..at + r.len()])?;
                continue;
            }
            buf.resize(r.len(), 0);
            let file_end = (r.end as u64).min(self.spilled) as usize;
            let (path, file) = self.file.as_ref().expect("a pending record with bytes in its file has one");
            let n = log::read_at(file, &mut buf[..file_end - r.start], r.start as u64)?;
            if n != file_end - r.start {
                return Err(io::Error::other(format!("{} is shorter than was written", path.display())).into());
            }
            buf[file_end - r.start..].copy_from_slice(&self.held[..r.end - file_end]);
            each(piece, &buf)?;
        }
        Ok(())
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        if let Some((path, file)) = self.file.take() {
            drop(file);
            let _ = crate::faults::op(crate::faults::Op::Remove, &path).and_then(|()| std::fs::remove_file(&path));
        }
    }
}
