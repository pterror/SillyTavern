#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VarintError {
    Incomplete,
    Invalid(&'static str),
}

pub fn put_uvarint(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push((v as u8) | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

pub fn get_uvarint(buf: &[u8], at: &mut usize) -> Result<u64, VarintError> {
    let mut v: u64 = 0;
    let mut shift = 0u32;
    loop {
        let Some(&b) = buf.get(*at) else {
            return Err(VarintError::Incomplete);
        };
        *at += 1;
        if shift == 63 && b > 1 {
            return Err(VarintError::Invalid("varint overflows 64 bits"));
        }
        v |= u64::from(b & 0x7f) << shift;
        if b < 0x80 {
            if b == 0 && shift > 0 {
                return Err(VarintError::Invalid("varint not minimally encoded"));
            }
            return Ok(v);
        }
        shift += 7;
        if shift > 63 {
            return Err(VarintError::Invalid("varint overflows 64 bits"));
        }
    }
}

pub fn uvarint_len(v: u64) -> usize {
    let bits = 64 - (v | 1).leading_zeros() as usize;
    bits.div_ceil(7)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn varints_round_trip_and_refuse_overlong_or_cut_encodings() {
        for v in [0u64, 1, 127, 128, 300, 1 << 35, u64::MAX] {
            let mut b = Vec::new();
            put_uvarint(&mut b, v);
            assert_eq!(b.len(), uvarint_len(v));
            let mut at = 0;
            assert_eq!(get_uvarint(&b, &mut at), Ok(v));
            assert_eq!(at, b.len());
            assert_eq!(
                get_uvarint(&b[..b.len() - 1], &mut 0),
                Err(VarintError::Incomplete)
            );
        }
        assert!(matches!(
            get_uvarint(&[0x80, 0x00], &mut 0),
            Err(VarintError::Invalid(_))
        ));
        assert!(matches!(
            get_uvarint(&[0xff; 10], &mut 0),
            Err(VarintError::Invalid(_))
        ));
    }
}
