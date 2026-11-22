//! Bloom filters: over the keys of one data block, kept in the block's index entry, and over the prefixes of a
//! run's keys, a block for each stretch of them.

/// Bits and probes for each key of a data block's filter, and for each prefix of a prefix filter.
const BITS_PER_KEY: usize = 10;
const PROBES: u8 = 7;
const PREFIX_BITS: usize = 8;
const PREFIX_PROBES: u8 = 6;
/// The distinct prefixes one block of a prefix filter holds at most.
pub const PREFIXES_PER_BLOCK: usize = 4096;

fn hash(key: &[u8]) -> (u32, u32) {
    let mut z = u64::from(crc32c::crc32c(key)) | (key.len() as u64) << 32;
    z = z.wrapping_add(0x9e37_79b9_7f4a_7c15);
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^= z >> 31;
    (z as u32, (z >> 32) as u32 | 1)
}

pub struct FilterBuilder {
    hashes: Vec<(u32, u32)>,
    bits: usize,
    probes: u8,
}

impl Default for FilterBuilder {
    fn default() -> FilterBuilder {
        FilterBuilder {
            hashes: Vec::new(),
            bits: BITS_PER_KEY,
            probes: PROBES,
        }
    }
}

impl FilterBuilder {
    /// A builder of one block of a prefix filter.
    pub fn prefixes() -> FilterBuilder {
        FilterBuilder {
            hashes: Vec::with_capacity(PREFIXES_PER_BLOCK),
            bits: PREFIX_BITS,
            probes: PREFIX_PROBES,
        }
    }

    pub fn add(&mut self, key: &[u8]) {
        self.hashes.push(hash(key));
    }

    /// How many keys were added since it last finished.
    pub fn len(&self) -> usize {
        self.hashes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.hashes.is_empty()
    }

    pub fn finish(&mut self, out: &mut Vec<u8>) {
        let bytes = (self.hashes.len() * self.bits).div_ceil(8).max(1);
        let bits = bytes as u32 * 8;
        let from = out.len();
        out.resize(from + bytes, 0);
        for (h1, h2) in self.hashes.drain(..) {
            let mut h = h1;
            for _ in 0..self.probes {
                let b = h % bits;
                out[from + (b / 8) as usize] |= 1 << (b % 8);
                h = h.wrapping_add(h2);
            }
        }
        out.push(self.probes);
    }
}

/// Whether a filter `finish` wrote may hold `key`; damaged filters say yes.
pub fn may_hold(filter: &[u8], key: &[u8]) -> bool {
    let Some((&probes, set)) = filter.split_last() else {
        return true;
    };
    if set.is_empty() || probes == 0 || probes > 30 {
        return true;
    }
    let bits = set.len() as u64 * 8;
    let (mut h, h2) = hash(key);
    for _ in 0..probes {
        let b = u64::from(h) % bits;
        if set[(b / 8) as usize] & (1 << (b % 8)) == 0 {
            return false;
        }
        h = h.wrapping_add(h2);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_filter_holds_every_key_added_and_few_others() {
        for n in [0usize, 1, 7, 100, 5000] {
            let mut b = FilterBuilder::default();
            for i in 0..n {
                b.add(format!("key{i}").as_bytes());
            }
            let mut f = Vec::new();
            b.finish(&mut f);
            for i in 0..n {
                assert!(may_hold(&f, format!("key{i}").as_bytes()));
            }
            let wrong = (0..20_000)
                .filter(|i| may_hold(&f, format!("other{i}").as_bytes()))
                .count();
            if n >= 100 {
                assert!(wrong < 20_000 / 50, "{n} keys: {wrong} of 20000 others pass");
            }
        }
        assert!(may_hold(&[], b"x"));
    }

    #[test]
    fn a_prefix_filter_block_holds_every_prefix_added_and_few_others() {
        for n in [1usize, 100, PREFIXES_PER_BLOCK] {
            let mut b = FilterBuilder::prefixes();
            for i in 0..n {
                b.add(format!("p{i}").as_bytes());
            }
            let mut f = Vec::new();
            b.finish(&mut f);
            assert_eq!(f.len() - 1, (n * PREFIX_BITS).div_ceil(8));
            for i in 0..n {
                assert!(may_hold(&f, format!("p{i}").as_bytes()));
            }
            let wrong = (0..20_000).filter(|i| may_hold(&f, format!("q{i}").as_bytes())).count();
            if n >= 100 {
                assert!(wrong < 20_000 / 25, "{n} prefixes: {wrong} of 20000 others pass");
            }
        }
    }
}
