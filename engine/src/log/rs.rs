//! Reed-Solomon code over GF(2^8), polynomial 0x11d: `EXTRA` blocks for up to `DATA` blocks, from which any `EXTRA`
//! lost ones of them all can be rebuilt. It doesn't find damage: the caller says which blocks are lost.
//!
//! Row `r` of the extra blocks is the sum of `data[c] / ((DATA + r) ^ c)`, a Cauchy matrix, all of whose square
//! submatrices can be inverted. The matrix is part of the file format.

pub const DATA: usize = 100;
pub const EXTRA: usize = 5;

/// Bytes multiplied at a time: small enough for registers and the first cache, large enough to vectorize.
const CHUNK: usize = 256;

const fn mul(mut a: u8, mut b: u8) -> u8 {
    let mut out = 0;
    while b != 0 {
        if b & 1 != 0 {
            out ^= a;
        }
        a = double(a);
        b >>= 1;
    }
    out
}

const fn double(a: u8) -> u8 {
    (a << 1) ^ (((a as i8) >> 7) as u8 & 0x1d)
}

const fn invert(a: u8) -> u8 {
    let (mut out, mut i) = (1, 0);
    while i < 254 {
        out = mul(out, a);
        i += 1;
    }
    out
}

const COLUMNS: [[u8; EXTRA]; DATA] = {
    let mut m = [[0; EXTRA]; DATA];
    let mut c = 0;
    while c < DATA {
        let mut r = 0;
        while r < EXTRA {
            m[c][r] = invert((DATA + r) as u8 ^ c as u8);
            r += 1;
        }
        c += 1;
    }
    m
};

fn xor(to: &mut [u8], from: &[u8]) {
    for (t, f) in to.iter_mut().zip(from) {
        *t ^= f;
    }
}

/// Adds `by[r] * data` to each row `r` of `rows`, which are `width` bytes each. Shorter data counts as followed by
/// zeros.
fn add_scaled(rows: &mut [u8], width: usize, by: &[u8], data: &[u8]) {
    let mut power = [0; CHUNK];
    for (i, chunk) in data.chunks(CHUNK).enumerate() {
        let power = &mut power[..chunk.len()];
        power.copy_from_slice(chunk);
        for bit in 0..8 {
            for (r, by) in by.iter().enumerate() {
                if by >> bit & 1 != 0 {
                    xor(&mut rows[r * width + i * CHUNK..][..chunk.len()], power);
                }
            }
            for b in power.iter_mut() {
                *b = double(*b);
            }
        }
    }
}

/// Adds data block `column` to the extra blocks, which start as zeros.
pub fn add(extra: &mut [u8], column: usize, data: &[u8]) {
    let width = extra.len() / EXTRA;
    add_scaled(extra, width, &COLUMNS[column], data);
}

/// The lost (`None`) blocks of `data`, by column, or None if more are lost than there are extra blocks left.
pub fn rebuild(
    width: usize,
    data: &[Option<Vec<u8>>],
    extra: &[Option<Vec<u8>>],
) -> Option<Vec<(usize, Vec<u8>)>> {
    let lost: Vec<usize> = (0..data.len()).filter(|c| data[*c].is_none()).collect();
    let rows: Vec<usize> = (0..EXTRA)
        .filter(|r| extra[*r].is_some())
        .take(lost.len())
        .collect();
    if rows.len() < lost.len() {
        return None;
    }
    let mut sums = vec![0; EXTRA * width];
    for (c, block) in data.iter().enumerate() {
        if let Some(block) = block {
            add(&mut sums, c, block);
        }
    }
    let n = lost.len();
    let mut m: Vec<Vec<u8>> = rows
        .iter()
        .map(|&r| lost.iter().map(|&c| COLUMNS[c][r]).collect())
        .collect();
    let mut inverse: Vec<Vec<u8>> = (0..n)
        .map(|i| (0..n).map(|j| u8::from(i == j)).collect())
        .collect();
    for i in 0..n {
        let pivot = (i..n).find(|&r| m[r][i] != 0)?;
        m.swap(i, pivot);
        inverse.swap(i, pivot);
        let by = invert(m[i][i]);
        for x in m[i].iter_mut().chain(&mut inverse[i]) {
            *x = mul(*x, by);
        }
        let (row, inverse_row) = (m[i].clone(), inverse[i].clone());
        for r in (0..n).filter(|&r| r != i) {
            let by = m[r][i];
            for (x, y) in m[r].iter_mut().zip(&row) {
                *x ^= mul(*y, by);
            }
            for (x, y) in inverse[r].iter_mut().zip(&inverse_row) {
                *x ^= mul(*y, by);
            }
        }
    }
    let mut out = vec![0; n * width];
    for (j, &r) in rows.iter().enumerate() {
        let sum = &mut sums[r * width..][..width];
        xor(sum, extra[r].as_ref().unwrap());
        let by: Vec<u8> = inverse.iter().map(|row| row[j]).collect();
        add_scaled(&mut out, width, &by, sum);
    }
    Some(
        lost.into_iter()
            .zip(out.chunks(width).map(<[u8]>::to_vec))
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const WIDTH: usize = 16;

    fn blocks(n: usize) -> (Vec<Option<Vec<u8>>>, Vec<Option<Vec<u8>>>) {
        let mut state = 7u32;
        let mut extra = vec![0; EXTRA * WIDTH];
        let data: Vec<_> = (0..n)
            .map(|c| {
                let block: Vec<u8> = (0..WIDTH)
                    .map(|_| {
                        state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                        (state >> 24) as u8
                    })
                    .collect();
                add(&mut extra, c, &block);
                Some(block)
            })
            .collect();
        (
            data,
            extra.chunks(WIDTH).map(|b| Some(b.to_vec())).collect(),
        )
    }

    /// Loses `lost`, by index into the data blocks and then the extra ones.
    fn check(n: usize, lost: &[usize]) {
        let (data, extra) = blocks(n);
        let (mut some_data, mut some_extra) = (data.clone(), extra);
        for &i in lost {
            match i.checked_sub(n) {
                None => some_data[i] = None,
                Some(r) => some_extra[r] = None,
            }
        }
        let got = rebuild(WIDTH, &some_data, &some_extra);
        if lost.len() > EXTRA && lost.iter().any(|i| *i < n) {
            assert_eq!(got, None, "{lost:?}");
            return;
        }
        let got = got.unwrap_or_else(|| panic!("{lost:?} not rebuilt"));
        assert_eq!(got.len(), lost.iter().filter(|i| **i < n).count());
        for (c, block) in got {
            assert_eq!(Some(block), data[c], "{lost:?}");
        }
    }

    #[test]
    fn multiplies_in_the_field() {
        assert_eq!((mul(2, 0x80), mul(0x53, 1), mul(7, 9)), (0x1d, 0x53, 63));
        for a in 1..=255 {
            assert_eq!(mul(a, invert(a)), 1);
        }
    }

    #[test]
    fn rebuilds_any_lost_pair_and_neighbors() {
        let all = DATA + EXTRA;
        for a in 0..all {
            check(DATA, &[a]);
            for b in a + 1..all {
                check(DATA, &[a, b]);
            }
            let run: Vec<usize> = (a..all.min(a + EXTRA)).collect();
            check(DATA, &run);
        }
    }

    #[test]
    fn rebuilds_any_five_and_refuses_six() {
        let mut state = 1u64;
        for n in [1, 2, 7, DATA] {
            for _ in 0..3000 {
                let mut lost: Vec<usize> = Vec::new();
                while lost.len() < (EXTRA + 1).min(n + EXTRA) {
                    state = state
                        .wrapping_mul(6_364_136_223_846_793_005)
                        .wrapping_add(1);
                    let i = (state >> 40) as usize % (n + EXTRA);
                    if !lost.contains(&i) {
                        lost.push(i);
                    }
                }
                check(n, &lost[..EXTRA]);
                if lost.len() > EXTRA {
                    check(n, &lost);
                }
            }
        }
    }

    /// Files on disk hold these bytes, so they may never change.
    #[test]
    fn the_code_stays_the_same() {
        let mut extra = vec![0; EXTRA];
        for c in 0..DATA {
            add(&mut extra, c, &[c as u8 + 1]);
        }
        let expected: Vec<u8> = (0..EXTRA)
            .map(|r| {
                (0..DATA).fold(0, |sum, c| {
                    let by = (1..=255).find(|x| mul(*x, (DATA + r) as u8 ^ c as u8) == 1);
                    sum ^ mul(by.unwrap(), c as u8 + 1)
                })
            })
            .collect();
        assert_eq!(extra, expected);
    }

    #[test]
    #[ignore]
    fn measure_speed() {
        let data = vec![0x5a; 4096];
        let mut extra = vec![0; EXTRA * 4096];
        let t = std::time::Instant::now();
        let n = 1 << 18;
        for i in 0..n {
            add(&mut extra, i % DATA, std::hint::black_box(&data));
        }
        std::hint::black_box(&extra);
        eprintln!("{:.2} GiB/s", 1.0 / t.elapsed().as_secs_f64());
    }
}
