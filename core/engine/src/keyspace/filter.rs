//! Bloom filters: over the keys of one data block, kept in the block's index entry, and over the prefixes of a
//! run's keys, kept in a block of its own.

const BITS_PER_KEY: usize = 10;
const PROBES: u8 = 7;

fn hash(key: &[u8]) -> (u32, u32) {
    let mut z = u64::from(crc32c::crc32c(key)) | (key.len() as u64) << 32;
    z = z.wrapping_add(0x9e37_79b9_7f4a_7c15);
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^= z >> 31;
    (z as u32, (z >> 32) as u32 | 1)
}

#[derive(Default)]
pub struct FilterBuilder {
    hashes: Vec<(u32, u32)>,
}

impl FilterBuilder {
    pub fn add(&mut self, key: &[u8]) {
        self.hashes.push(hash(key));
    }

    pub fn finish(&mut self, out: &mut Vec<u8>) {
        let bytes = (self.hashes.len() * BITS_PER_KEY).div_ceil(8).max(1);
        let bits = bytes as u32 * 8;
        let from = out.len();
        out.resize(from + bytes, 0);
        for (h1, h2) in self.hashes.drain(..) {
            let mut h = h1;
            for _ in 0..PROBES {
                let b = h % bits;
                out[from + (b / 8) as usize] |= 1 << (b % 8);
                h = h.wrapping_add(h2);
            }
        }
        out.push(PROBES);
    }
}

/// Bits a prefix filter keeps for each prefix it was made for.
const PREFIX_BITS: usize = 8;
const PREFIX_PROBES: u8 = 6;
/// A prefix filter's bytes are a multiple of this when made, so it can be halved this many times over.
const PREFIX_HALVINGS: u32 = 6;

fn prefix_bytes(prefixes: u64) -> usize {
    (prefixes as usize).saturating_mul(PREFIX_BITS).div_ceil(8).max(8)
}

/// A filter over distinct prefixes, made for at most `expect` of them and halved at the end while it still has
/// [`PREFIX_BITS`] for each it holds: a probe of the halved filter lands where it did, folded. [`may_hold`] reads it.
pub struct PrefixFilter {
    bits: Vec<u8>,
    prefixes: u64,
    last: Vec<u8>,
}

impl PrefixFilter {
    pub fn new(expect: u64) -> PrefixFilter {
        PrefixFilter {
            bits: vec![0; prefix_bytes(expect).next_multiple_of(1 << PREFIX_HALVINGS)],
            prefixes: 0,
            last: Vec::new(),
        }
    }

    /// Adds `prefix`; one equal to the last added is the same prefix, and isn't counted again.
    pub fn add(&mut self, prefix: &[u8]) {
        if self.prefixes > 0 && self.last == prefix {
            return;
        }
        self.last.clear();
        self.last.extend_from_slice(prefix);
        self.prefixes += 1;
        let bits = self.bits.len() as u32 * 8;
        let (mut h, h2) = hash(prefix);
        for _ in 0..PREFIX_PROBES {
            let b = h % bits;
            self.bits[(b / 8) as usize] |= 1 << (b % 8);
            h = h.wrapping_add(h2);
        }
    }

    /// How many distinct prefixes were added.
    pub fn prefixes(&self) -> u64 {
        self.prefixes
    }

    pub fn finish(mut self, out: &mut Vec<u8>) {
        let need = prefix_bytes(self.prefixes);
        while self.bits.len().is_multiple_of(2) && self.bits.len() / 2 >= need {
            let half = self.bits.len() / 2;
            let (lo, hi) = self.bits.split_at_mut(half);
            for (a, b) in lo.iter_mut().zip(hi.iter()) {
                *a |= *b;
            }
            self.bits.truncate(half);
        }
        out.extend_from_slice(&self.bits);
        out.push(PREFIX_PROBES);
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
    fn a_prefix_filter_holds_every_prefix_added_however_far_it_was_halved() {
        for (n, expect) in [(0u64, 0u64), (1, 1), (100, 100), (100, 6400), (5000, 5000), (5000, 70_000)] {
            let mut b = PrefixFilter::new(expect);
            for i in 0..n {
                b.add(format!("p{i}").as_bytes());
                b.add(format!("p{i}").as_bytes());
            }
            assert_eq!(b.prefixes(), n);
            let mut f = Vec::new();
            b.finish(&mut f);
            let bytes = f.len() - 1;
            assert!(bytes >= prefix_bytes(n) && bytes < prefix_bytes(n).max(64) * 2, "{n} in {bytes} bytes");
            for i in 0..n {
                assert!(may_hold(&f, format!("p{i}").as_bytes()));
            }
            let wrong = (0..20_000).filter(|i| may_hold(&f, format!("q{i}").as_bytes())).count();
            if n >= 100 {
                assert!(wrong < 20_000 / 10, "{n} prefixes: {wrong} of 20000 others pass");
            }
        }
    }
}
