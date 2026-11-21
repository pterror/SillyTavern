//! How an encrypted store's data key is kept: in the store's `key` file, sealed by a key that comes from the
//! user's credential or from a keystore of the host's, so changing either rewrites only that file.

use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::Path;
use std::sync::Arc;

use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{AeadInPlace, KeyInit};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};

use crate::seal::Seal;

pub const KEY_FILE: &str = "key";
const MAGIC: &[u8; 7] = b"stkey\0\x01";
const CREDENTIAL: u8 = 1;
const KEYSTORE: u8 = 2;

/// Keys kept outside the store, such as an operating system's keystore, which the host hands in.
pub trait Keystore: Send + Sync {
    fn get(&self, name: &str) -> io::Result<Option<[u8; 32]>>;
    fn put(&self, name: &str, key: &[u8; 32]) -> io::Result<()>;
}

/// What opens a store: nothing for one that isn't encrypted, or what its data key is sealed with. Opening a
/// new store with a credential or a keystore makes it encrypted.
#[derive(Clone)]
pub enum Unlock {
    Plain,
    Credential(Vec<u8>),
    Keystore(Arc<dyn Keystore>),
}

#[derive(Debug)]
pub enum UnlockError {
    Io(io::Error),
    /// The store is encrypted and was opened without what unlocks it, or the other way round.
    Mismatch(&'static str),
    /// What was given doesn't unlock the store.
    Wrong,
    Damaged(String),
}

impl From<io::Error> for UnlockError {
    fn from(e: io::Error) -> Self {
        UnlockError::Io(e)
    }
}

impl std::fmt::Display for UnlockError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            UnlockError::Io(e) => write!(f, "reading the store's key: {e}"),
            UnlockError::Mismatch(why) => write!(f, "{why}"),
            UnlockError::Wrong => write!(f, "that doesn't unlock the store"),
            UnlockError::Damaged(why) => write!(f, "the store's key file is damaged: {why}"),
        }
    }
}

fn random<const N: usize>() -> io::Result<[u8; N]> {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).map_err(|e| io::Error::other(format!("no randomness: {e}")))?;
    Ok(b)
}

/// Argon2id with OWASP's lowest recommended cost: 19 MiB, two passes, one lane.
const ARGON2_KIB: u32 = 19 * 1024;
const ARGON2_PASSES: u32 = 2;

fn from_credential(secret: &[u8], salt: &[u8], kib: u32, passes: u32, lanes: u32) -> Result<[u8; 32], UnlockError> {
    let params = Params::new(kib, passes, lanes, Some(32))
        .map_err(|e| UnlockError::Damaged(format!("its key derivation costs: {e}")))?;
    let mut out = [0u8; 32];
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(secret, salt, &mut out)
        .map_err(|e| UnlockError::Damaged(format!("deriving the key: {e}")))?;
    Ok(out)
}

/// The key that seals the data key, writing to `head` how an open finds it again.
fn sealing_key(unlock: &Unlock, head: &mut Vec<u8>) -> Result<[u8; 32], UnlockError> {
    match unlock {
        Unlock::Plain => Err(UnlockError::Mismatch("a plain store has no key to seal")),
        Unlock::Credential(secret) => {
            let salt: [u8; 16] = random()?;
            head.push(CREDENTIAL);
            for v in [ARGON2_KIB, ARGON2_PASSES, 1] {
                head.extend_from_slice(&v.to_le_bytes());
            }
            head.extend_from_slice(&salt);
            from_credential(secret, &salt, ARGON2_KIB, ARGON2_PASSES, 1)
        }
        Unlock::Keystore(ks) => {
            let id: [u8; 16] = random()?;
            let name: String = id.iter().map(|b| format!("{b:02x}")).collect();
            let name = format!("st-core-engine/{name}");
            let key: [u8; 32] = random()?;
            ks.put(&name, &key)?;
            head.push(KEYSTORE);
            head.push(name.len() as u8);
            head.extend_from_slice(name.as_bytes());
            Ok(key)
        }
    }
}

fn write_key_file(dir: &Path, unlock: &Unlock, data_key: &[u8; 32]) -> Result<(), UnlockError> {
    let mut b = MAGIC.to_vec();
    let kek = sealing_key(unlock, &mut b)?;
    let nonce: [u8; 24] = random()?;
    let mut wrapped = data_key.to_vec();
    XChaCha20Poly1305::new((&kek).into())
        .encrypt_in_place(&XNonce::from(nonce), &b, &mut wrapped)
        .map_err(|_| UnlockError::Damaged("sealing the data key".into()))?;
    b.extend_from_slice(&nonce);
    b.extend_from_slice(&wrapped);
    let crc = crc32c::crc32c(&b);
    b.extend_from_slice(&crc.to_le_bytes());
    let path = dir.join(KEY_FILE);
    let tmp = dir.join(format!("{KEY_FILE}.tmp"));
    let _ = fs::remove_file(&tmp);
    {
        let f = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        crate::log::write_at(&tmp, &f, &b, 0)?;
        crate::faults::op(crate::faults::Op::Sync, &tmp)?;
        f.sync_data()?;
    }
    crate::faults::rename(&tmp, &path)?;
    fs::rename(&tmp, &path)?;
    crate::faults::op(crate::faults::Op::SyncDir, dir)?;
    #[cfg(not(windows))]
    File::open(dir)?.sync_all()?;
    Ok(())
}

fn read_key_file(dir: &Path, unlock: &Unlock) -> Result<[u8; 32], UnlockError> {
    let b = fs::read(dir.join(KEY_FILE))?;
    let damaged = |why: &str| UnlockError::Damaged(why.into());
    let (body, crc) = b.split_at_checked(b.len().saturating_sub(4)).ok_or_else(|| damaged("too short"))?;
    if crc32c::crc32c(body).to_le_bytes() != crc || !body.starts_with(MAGIC) {
        return Err(damaged("it doesn't check out"));
    }
    let mut at = MAGIC.len();
    let kind = *body.get(at).ok_or_else(|| damaged("too short"))?;
    at += 1;
    let kek = match (kind, unlock) {
        (_, Unlock::Plain) => {
            return Err(UnlockError::Mismatch(
                "the store is encrypted and was opened without what unlocks it",
            ));
        }
        (CREDENTIAL, Unlock::Credential(secret)) => {
            let p = body.get(at..at + 28).ok_or_else(|| damaged("too short"))?;
            let u = |i: usize| u32::from_le_bytes(p[i..i + 4].try_into().unwrap());
            at += 28;
            from_credential(secret, &p[12..28], u(0), u(4), u(8))?
        }
        (KEYSTORE, Unlock::Keystore(ks)) => {
            let n = *body.get(at).ok_or_else(|| damaged("too short"))? as usize;
            let name = body.get(at + 1..at + 1 + n).ok_or_else(|| damaged("too short"))?;
            at += 1 + n;
            let name = std::str::from_utf8(name).map_err(|_| damaged("its keystore name"))?;
            ks.get(name)?.ok_or(UnlockError::Wrong)?
        }
        (CREDENTIAL | KEYSTORE, _) => {
            return Err(UnlockError::Mismatch(
                "the store's key is sealed another way than the one given",
            ));
        }
        _ => return Err(damaged("an unknown way of sealing the key")),
    };
    let (head, rest) = body.split_at(at);
    let (nonce, wrapped) = rest.split_at_checked(24).ok_or_else(|| damaged("too short"))?;
    let mut key = wrapped.to_vec();
    XChaCha20Poly1305::new((&kek).into())
        .decrypt_in_place(&XNonce::from_slice(nonce).to_owned(), head, &mut key)
        .map_err(|_| UnlockError::Wrong)?;
    key.try_into().map_err(|_| damaged("a data key of the wrong length"))
}

/// The seal of the store in `dir`: plain, or encrypting with its data key. A store with no files yet that is
/// given a credential or a keystore gets a new data key.
pub fn seal_for(dir: &Path, unlock: &Unlock, new: bool) -> Result<Seal, UnlockError> {
    let has_key = dir.join(KEY_FILE).exists();
    match (has_key, unlock) {
        (false, Unlock::Plain) => Ok(Seal::plain()),
        (false, _) if new => {
            let key: [u8; 32] = random()?;
            write_key_file(dir, unlock, &key)?;
            Ok(Seal::encrypted(&key))
        }
        (false, _) => Err(UnlockError::Mismatch(
            "the store isn't encrypted; it was opened with a key",
        )),
        (true, _) => Ok(Seal::encrypted(&read_key_file(dir, unlock)?)),
    }
}

/// Seals the data key of the closed store in `dir` with `new` in place of `old`.
pub fn change(dir: &Path, old: &Unlock, new: &Unlock) -> Result<(), UnlockError> {
    if matches!(new, Unlock::Plain) {
        return Err(UnlockError::Mismatch(
            "an encrypted store can't be unlocked with nothing",
        ));
    }
    let key = read_key_file(dir, old)?;
    write_key_file(dir, new, &key)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::sync::Mutex;

    #[derive(Default)]
    pub struct Memory(Mutex<BTreeMap<String, [u8; 32]>>);

    impl Keystore for Memory {
        fn get(&self, name: &str) -> io::Result<Option<[u8; 32]>> {
            Ok(self.0.lock().unwrap().get(name).copied())
        }
        fn put(&self, name: &str, key: &[u8; 32]) -> io::Result<()> {
            self.0.lock().unwrap().insert(name.into(), *key);
            Ok(())
        }
    }

    #[test]
    fn a_data_key_opens_with_what_sealed_it_and_nothing_else() {
        let dir = crate::engine::tests::temp_dir("key");
        fs::create_dir_all(&dir).unwrap();
        let pw = Unlock::Credential(b"correct horse".to_vec());
        let s = seal_for(&dir, &pw, true).unwrap();
        assert!(s.is_encrypted());
        let (n, _) = s.header(crate::seal::FileKind::Run).unwrap();
        let mut unit = b"x".to_vec();
        s.seal(&n, 1, b"", &mut unit);
        assert!(matches!(seal_for(&dir, &Unlock::Credential(b"wrong".to_vec()), false), Err(UnlockError::Wrong)));
        assert!(matches!(seal_for(&dir, &Unlock::Plain, false), Err(UnlockError::Mismatch(_))));
        let ks: Arc<dyn Keystore> = Arc::new(Memory::default());
        change(&dir, &pw, &Unlock::Keystore(ks.clone())).unwrap();
        assert!(matches!(seal_for(&dir, &pw, false), Err(UnlockError::Mismatch(_))));
        let again = seal_for(&dir, &Unlock::Keystore(ks.clone()), false).unwrap();
        assert!(again.open(&n, 1, b"", &mut unit.clone()));
        assert!(matches!(
            seal_for(&dir, &Unlock::Keystore(Arc::new(Memory::default())), false),
            Err(UnlockError::Wrong)
        ));
        let mut b = fs::read(dir.join(KEY_FILE)).unwrap();
        b[10] ^= 1;
        fs::write(dir.join(KEY_FILE), &b).unwrap();
        assert!(matches!(seal_for(&dir, &Unlock::Keystore(ks), false), Err(UnlockError::Damaged(_))));
        let plain = crate::engine::tests::temp_dir("nokey");
        fs::create_dir_all(&plain).unwrap();
        assert!(matches!(seal_for(&plain, &pw, false), Err(UnlockError::Mismatch(_))));
        assert!(!seal_for(&plain, &Unlock::Plain, false).unwrap().is_encrypted());
        fs::remove_dir_all(&dir).unwrap();
        fs::remove_dir_all(&plain).unwrap();
    }
}
