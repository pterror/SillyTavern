//! Checks on every unit the engine writes (a log record, a run block, a file header), and encryption at rest.
//!
//! Every unit is sealed with the file it is in and its offset there: a plain store appends a crc32c seeded with
//! both, so a unit read from another file or another place fails its check as damage does. Every file starts
//! with a header holding a random nonce of its own; nothing is ever written twice at one offset of one file, so
//! an encrypted store never reuses a (nonce, offset) pair.

use std::io;

use chacha20poly1305::aead::{AeadInPlace, KeyInit};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};

pub const NONCE_LEN: usize = 16;
pub const HEADER_LEN: usize = 32;
const MAGIC: &[u8; 6] = b"stcore";
const VERSION: u8 = 1;
const ENCRYPTED: u8 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileKind {
    Log = b'L' as isize,
    Run = b'R' as isize,
}

pub type Nonce = [u8; NONCE_LEN];

/// How every unit is checked: a crc32c, or authenticated encryption with the store's data key.
pub struct Seal {
    cipher: Option<XChaCha20Poly1305>,
}

const TAG: usize = 16;

fn xnonce(nonce: &Nonce, at: u64) -> XNonce {
    let mut n = [0u8; 24];
    n[..NONCE_LEN].copy_from_slice(nonce);
    n[NONCE_LEN..].copy_from_slice(&at.to_le_bytes());
    XNonce::from(n)
}

impl Seal {
    pub fn plain() -> Seal {
        Seal { cipher: None }
    }

    /// A seal encrypting with `key`, the store's data key.
    pub fn encrypted(key: &[u8; 32]) -> Seal {
        Seal {
            cipher: Some(XChaCha20Poly1305::new(key.into())),
        }
    }

    pub fn is_encrypted(&self) -> bool {
        self.cipher.is_some()
    }

    /// Bytes a sealed unit adds to what it holds.
    pub fn overhead(&self) -> usize {
        if self.is_encrypted() { TAG } else { 4 }
    }

    fn seed(nonce: &Nonce, at: u64) -> u32 {
        let mut b = [0u8; NONCE_LEN + 8];
        b[..NONCE_LEN].copy_from_slice(nonce);
        b[NONCE_LEN..].copy_from_slice(&at.to_le_bytes());
        crc32c::crc32c(&b)
    }

    /// Seals `data` in place as the unit at offset `at` of the file with `nonce`; `aad` is checked with it but
    /// neither stored nor hidden.
    pub fn seal(&self, nonce: &Nonce, at: u64, aad: &[u8], data: &mut Vec<u8>) {
        if let Some(c) = &self.cipher {
            c.encrypt_in_place(&xnonce(nonce, at), aad, data)
                .expect("a unit is far below what XChaCha20-Poly1305 can seal");
            return;
        }
        let crc = crc32c::crc32c_append(crc32c::crc32c_append(Seal::seed(nonce, at), aad), data);
        data.extend_from_slice(&crc.to_le_bytes());
    }

    /// Checks and opens a unit `seal` made; on success `data` holds what was sealed.
    pub fn open(&self, nonce: &Nonce, at: u64, aad: &[u8], data: &mut Vec<u8>) -> bool {
        if let Some(c) = &self.cipher {
            return c.decrypt_in_place(&xnonce(nonce, at), aad, data).is_ok();
        }
        let Some(body) = data.len().checked_sub(4) else {
            return false;
        };
        let crc = crc32c::crc32c_append(
            crc32c::crc32c_append(Seal::seed(nonce, at), aad),
            &data[..body],
        );
        if data[body..] != crc.to_le_bytes() {
            return false;
        }
        data.truncate(body);
        true
    }

    pub fn header(&self, kind: FileKind) -> io::Result<(Nonce, [u8; HEADER_LEN])> {
        let mut nonce = [0u8; NONCE_LEN];
        getrandom::fill(&mut nonce).map_err(|e| io::Error::other(format!("no randomness: {e}")))?;
        let mut h = [0u8; HEADER_LEN];
        h[..6].copy_from_slice(MAGIC);
        h[6] = kind as u8;
        h[7] = VERSION;
        h[8] = if self.is_encrypted() { ENCRYPTED } else { 0 };
        h[12..28].copy_from_slice(&nonce);
        let crc = crc32c::crc32c(&h[..28]);
        h[28..].copy_from_slice(&crc.to_le_bytes());
        Ok((nonce, h))
    }

    /// The nonce of a file whose first bytes are `h`, or why the file can't be read with this seal.
    pub fn read_header(&self, kind: FileKind, h: &[u8]) -> Result<Nonce, String> {
        if h.len() < HEADER_LEN
            || &h[..6] != MAGIC
            || crc32c::crc32c(&h[..28]).to_le_bytes() != h[28..32]
        {
            return Err("its header doesn't check out".into());
        }
        if h[6] != kind as u8 {
            return Err("its header names another kind of file".into());
        }
        if h[7] != VERSION {
            return Err(format!("its format version is {}, not {VERSION}", h[7]));
        }
        match (h[8] & ENCRYPTED != 0, self.is_encrypted()) {
            (true, false) => return Err("it is encrypted and the store was opened without a key".into()),
            (false, true) => return Err("it isn't encrypted and the store was opened with a key".into()),
            _ => {}
        }
        Ok(h[12..28].try_into().unwrap())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_unit_opens_only_in_its_own_file_and_place() {
        for seal in [Seal::plain(), Seal::encrypted(&[7; 32])] {
            one_seal(seal);
        }
        let (n, _) = Seal::plain().header(FileKind::Run).unwrap();
        let mut unit = b"secret".to_vec();
        Seal::encrypted(&[7; 32]).seal(&n, 0, b"", &mut unit);
        assert!(!unit.windows(6).any(|w| w == b"secret"));
        assert!(!Seal::encrypted(&[8; 32]).open(&n, 0, b"", &mut unit.clone()));
        let (_, h) = Seal::encrypted(&[7; 32]).header(FileKind::Log).unwrap();
        assert!(Seal::plain().read_header(FileKind::Log, &h).is_err());
    }

    fn one_seal(seal: Seal) {
        let (n, h) = seal.header(FileKind::Run).unwrap();
        assert_eq!(seal.read_header(FileKind::Run, &h), Ok(n));
        assert!(seal.read_header(FileKind::Log, &h).is_err());
        let (other, _) = seal.header(FileKind::Run).unwrap();
        let mut unit = b"some bytes".to_vec();
        seal.seal(&n, 4096, b"k", &mut unit);
        assert_eq!(unit.len(), 10 + seal.overhead());
        for (nonce, at, aad) in [(&other, 4096, &b"k"[..]), (&n, 4097, b"k"), (&n, 4096, b"j")] {
            assert!(!seal.open(nonce, at, aad, &mut unit.clone()));
        }
        for i in 0..unit.len() {
            let mut d = unit.clone();
            d[i] ^= 4;
            assert!(!seal.open(&n, 4096, b"k", &mut d), "byte {i}");
        }
        assert!(seal.open(&n, 4096, b"k", &mut unit));
        assert_eq!(unit, b"some bytes");
        let mut empty = Vec::new();
        seal.seal(&n, 9, &[], &mut empty);
        assert!(seal.open(&n, 9, &[], &mut empty) && empty.is_empty());
        for i in 0..HEADER_LEN {
            let mut d = h;
            d[i] ^= 1;
            assert!(seal.read_header(FileKind::Run, &d).is_err(), "header byte {i}");
        }
    }
}
