//! Reading and writing files at an offset, through the fault hooks.

use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::Path;
#[cfg(test)]
use std::path::PathBuf;
#[cfg(not(any(unix, windows)))]
use std::sync::Mutex;

use crate::faults;

/// A file to read, or bytes that stand in for one.
pub enum DataFile {
    Disk {
        #[cfg(any(unix, windows))]
        file: File,
        #[cfg(not(any(unix, windows)))]
        file: Mutex<File>,
        #[cfg(test)]
        path: PathBuf,
    },
    Memory(Vec<u8>),
}

impl DataFile {
    pub fn open(path: &Path) -> io::Result<Self> {
        let file = File::open(path)?;
        Ok(DataFile::Disk {
            #[cfg(any(unix, windows))]
            file,
            #[cfg(not(any(unix, windows)))]
            file: Mutex::new(file),
            #[cfg(test)]
            path: path.to_path_buf(),
        })
    }

    /// The file and its length, if it can be opened.
    pub fn open_len(path: &Path) -> Option<(DataFile, u64)> {
        let f = DataFile::open(path).ok()?;
        let len = fs::metadata(path).ok()?.len();
        Some((f, len))
    }

    /// How much was read: less than asked for only at the end of the file.
    pub fn read_at(&self, mut buf: &mut [u8], mut offset: u64) -> io::Result<usize> {
        let file = match self {
            DataFile::Memory(bytes) => {
                let from = bytes.get(offset as usize..).unwrap_or_default();
                let n = from.len().min(buf.len());
                buf[..n].copy_from_slice(&from[..n]);
                return Ok(n);
            }
            DataFile::Disk { file, .. } => file,
        };
        #[cfg(test)]
        if let DataFile::Disk { path, .. } = self {
            faults::read(path, offset, buf.len())?;
        }
        let mut total = 0;
        while !buf.is_empty() {
            #[cfg(unix)]
            let n = std::os::unix::fs::FileExt::read_at(file, buf, offset)?;
            #[cfg(windows)]
            let n = std::os::windows::fs::FileExt::seek_read(file, buf, offset)?;
            #[cfg(not(any(unix, windows)))]
            let n = {
                use std::io::{Read, Seek, SeekFrom};
                let mut f = file.lock().unwrap();
                f.seek(SeekFrom::Start(offset))?;
                f.read(buf)?
            };
            if n == 0 {
                break;
            }
            total += n;
            offset += n as u64;
            buf = &mut buf[n..];
        }
        Ok(total)
    }

    pub fn read_exact_at(&self, buf: &mut [u8], offset: u64) -> io::Result<()> {
        if self.read_at(buf, offset)? < buf.len() {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        Ok(())
    }

    /// Has the system forget a range that it keeps in memory, where it lets us.
    pub fn uncache(&self, from: u64, len: u64) {
        #[cfg(any(target_os = "linux", target_os = "android"))]
        self.advise(from, len, &[libc::POSIX_FADV_DONTNEED]);
        #[cfg(not(any(target_os = "linux", target_os = "android")))]
        let _ = (from, len);
    }

    /// Has the next read of a range come from the disk and not from what the system keeps in memory, where it lets us. The
    /// system then no longer reads ahead in the file, which for a small range would double what is read.
    pub fn fetch(&self, from: u64, len: u64) {
        #[cfg(any(target_os = "linux", target_os = "android"))]
        self.advise(
            from,
            len,
            &[libc::POSIX_FADV_DONTNEED, libc::POSIX_FADV_RANDOM, libc::POSIX_FADV_WILLNEED],
        );
        #[cfg(not(any(target_os = "linux", target_os = "android")))]
        let _ = (from, len);
    }

    #[cfg(any(target_os = "linux", target_os = "android"))]
    fn advise(&self, from: u64, len: u64, hints: &[i32]) {
        use std::os::fd::AsRawFd;
        let DataFile::Disk { file, .. } = self else { return };
        for hint in hints {
            // SAFETY: the descriptor is open, and the call only gives the system a hint.
            unsafe {
                libc::posix_fadvise(file.as_raw_fd(), from as _, len as _, *hint);
            }
        }
    }
}

pub fn sync_dir(dir: &Path) -> io::Result<()> {
    faults::op(faults::Op::SyncDir, dir)?;
    #[cfg(not(windows))]
    File::open(dir)?.sync_all()?;
    #[cfg(windows)]
    let _ = dir;
    Ok(())
}

pub fn sync(path: &Path, file: &File) -> io::Result<()> {
    faults::op(faults::Op::Sync, path)?;
    file.sync_data()
}

pub fn rename(from: &Path, to: &Path) -> io::Result<()> {
    faults::rename(from, to)?;
    fs::rename(from, to)
}

/// Deletes a file, if there is one.
pub fn remove(path: &Path) -> io::Result<()> {
    faults::op(faults::Op::Remove, path)?;
    match fs::remove_file(path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// Opens a file to write to, which is made if there is none and keeps what it has.
pub fn open_to_write(path: &Path) -> io::Result<File> {
    OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
}

pub fn write_hooked(path: &Path, file: &File, bytes: &[u8], offset: u64) -> io::Result<()> {
    match faults::write(path, offset, bytes.len())? {
        None => write_all_at(file, bytes, offset),
        Some(n) => {
            write_all_at(file, &bytes[..n], offset)?;
            Err(faults::torn())
        }
    }
}

pub fn write_all_at(file: &File, bytes: &[u8], offset: u64) -> io::Result<()> {
    #[cfg(unix)]
    return std::os::unix::fs::FileExt::write_all_at(file, bytes, offset);
    #[cfg(not(unix))]
    {
        let (mut bytes, mut offset) = (bytes, offset);
        while !bytes.is_empty() {
            #[cfg(windows)]
            let n = std::os::windows::fs::FileExt::seek_write(file, bytes, offset)?;
            #[cfg(not(windows))]
            let n = {
                use std::io::{Seek, SeekFrom, Write};
                let mut f = file;
                f.seek(SeekFrom::Start(offset))?;
                f.write(bytes)?
            };
            if n == 0 {
                return Err(io::Error::from(io::ErrorKind::WriteZero));
            }
            bytes = &bytes[n..];
            offset += n as u64;
        }
        Ok(())
    }
}
