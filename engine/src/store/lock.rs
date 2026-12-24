use std::fs;
use std::path::Path;

use super::{StoreError, StoreResult};

// Never removed: a second open would lock a new file while the first still holds the old one.
pub const LOCK_FILE: &str = "lock";

pub struct DirLock {
    _file: fs::File,
}

impl DirLock {
    pub fn take(dir: &Path) -> StoreResult<DirLock> {
        if !dir.exists() {
            fs::create_dir_all(dir)?;
            if let Some(parent) = dir.parent() {
                crate::faults::op(crate::faults::Op::SyncDir, parent)?;
                #[cfg(not(windows))]
                fs::File::open(parent)?.sync_all()?;
            }
        }
        DirLock::lock(dir)
    }

    /// Like `take`, but `dir` must already hold a store; creates nothing.
    pub fn take_existing(dir: &Path) -> StoreResult<DirLock> {
        if !dir.join(LOCK_FILE).exists() {
            return Err(StoreError::Rejected(format!("no store in {}", dir.display())));
        }
        DirLock::lock(dir)
    }

    fn lock(dir: &Path) -> StoreResult<DirLock> {
        let path = dir.join(LOCK_FILE);
        let file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&path)?;
        match file.try_lock() {
            Ok(()) => Ok(DirLock { _file: file }),
            Err(fs::TryLockError::WouldBlock) => Err(StoreError::InUse(dir.to_path_buf())),
            Err(fs::TryLockError::Error(e)) => Err(std::io::Error::new(
                e.kind(),
                format!("locking {} failed: {e}", path.display()),
            )
            .into()),
        }
    }
}
