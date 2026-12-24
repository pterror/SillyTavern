//! Error correction for files that don't change, or only grow: extra blocks to rebuild damaged ones from, and what the
//! log and the keyspace share in repairing with them.

pub mod parity;
pub mod repaired;
mod rs;

/// Checksums of the blocks of a file, taken from its bytes in order. The last one covers its block only up to `len`.
#[derive(Default)]
pub struct BlockSums {
    pub len: u64,
    pub crcs: Vec<u32>,
}

impl BlockSums {
    pub fn extend(&mut self, block: u64, mut bytes: &[u8]) {
        while !bytes.is_empty() {
            let used = self.len % block;
            if used == 0 {
                self.crcs.push(0);
            }
            let n = bytes.len().min((block - used) as usize);
            let last = self.crcs.last_mut().unwrap();
            *last = crc32c::crc32c_append(*last, &bytes[..n]);
            self.len += n as u64;
            bytes = &bytes[n..];
        }
    }
}
