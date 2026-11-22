use super::*;
use crate::seal::Seal;

const CFG: LogConfig = LogConfig {
    block_size: 128,
    file_target: 1 << 20,
};

struct Rng(u64);

impl Rng {
    fn below(&mut self, n: u64) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        (z ^ (z >> 31)) % n
    }
}

struct File {
    bytes: Vec<u8>,
    nonce: Nonce,
}

impl File {
    fn new(seal: &Seal) -> File {
        let (nonce, h) = seal.header(FileKind::Log).unwrap();
        File {
            bytes: h.to_vec(),
            nonce,
        }
    }

    fn write(&mut self, runs: Vec<(u64, Vec<u8>)>) {
        for (at, b) in runs {
            let end = at as usize + b.len();
            if self.bytes.len() < end {
                self.bytes.resize(end, 0);
            }
            self.bytes[at as usize..end].copy_from_slice(&b);
        }
    }
}

fn payload(rng: &mut Rng, pos: u64) -> Vec<u8> {
    let len = match rng.below(8) {
        0 => 200 + rng.below(400),
        _ => rng.below(40),
    };
    (0..len).map(|i| (pos + i) as u8).collect()
}

/// Groups laid out into one file: the items of each, in order.
fn write_groups(seal: &Seal, rng: &mut Rng, groups: usize) -> (File, Vec<Vec<Item>>) {
    let mut f = File::new(seal);
    let mut l = Layout::new(&CFG, 0, f.nonce, 0, None);
    let mut pos = 1;
    let mut want = Vec::new();
    for _ in 0..groups {
        let mut items = Vec::new();
        for _ in 0..1 + rng.below(6) {
            let item = match rng.below(12) {
                11 => Item::Removed { file: rng.below(9) },
                0 => {
                    let file = rng.below(9);
                    Item::Cleaned {
                        file,
                        lo: file * 10,
                        hi: file * 10 + 9,
                    }
                }
                1 => Item::Record {
                    pos: rng.below(pos),
                    moved: true,
                    joined: false,
                    payload: payload(rng, pos),
                    piece: Piece::Whole,
                },
                2 => {
                    let piece = [Piece::First, Piece::Middle, Piece::Last][rng.below(3) as usize];
                    let moved = rng.below(2) == 0;
                    Item::Record {
                        pos: rng.below(pos),
                        moved,
                        joined: !moved && rng.below(2) == 0,
                        payload: payload(rng, pos),
                        piece,
                    }
                }
                _ => {
                    pos += 1;
                    Item::Record {
                        pos: pos - 1,
                        moved: false,
                        joined: rng.below(2) == 0,
                        payload: payload(rng, pos),
                        piece: Piece::Whole,
                    }
                }
            };
            match &item {
                Item::Record {
                    pos,
                    moved,
                    joined,
                    payload,
                    piece,
                } => {
                    l.piece(seal, *pos, *moved, *joined, *piece, payload);
                }
                Item::Cleaned { file, lo, hi } => {
                    l.cleaned(seal, *file, *lo, *hi);
                }
                Item::Removed { file } => {
                    l.removed(seal, *file);
                }
            }
            items.push(item);
        }
        l.close();
        if rng.below(3) == 0 {
            f.write(l.take());
        }
        want.push(items);
    }
    f.write(l.take());
    (f, want)
}

fn groups_of(seal: &Seal, f: &File, upto: usize) -> Result<(Vec<Vec<Item>>, Recovered), Damage> {
    let mut got = Vec::new();
    let r = recover(&CFG, seal, f.nonce, &f.bytes[..upto], |g, _| {
        got.push(g.into_iter().map(|(_, i)| i).collect())
    })?;
    Ok((got, r))
}

#[test]
fn groups_read_back_item_for_item() {
    let seal = Seal::plain();
    for seed in 0..20 {
        let mut rng = Rng(seed);
        let (f, want) = write_groups(&seal, &mut rng, 30);
        let (got, r) = groups_of(&seal, &f, f.bytes.len()).unwrap();
        assert_eq!(got, want, "seed {seed}");
        assert_eq!(r.end, f.bytes.len() as u64);
        assert_eq!(r.groups, 30);
    }
}

#[test]
fn every_truncation_point_recovers_to_exactly_the_whole_groups_before_it() {
    let seal = Seal::plain();
    let mut rng = Rng(7);
    let (f, want) = write_groups(&seal, &mut rng, 12);
    let mut ends = vec![HEADER_LEN as u64];
    recover(&CFG, &seal, f.nonce, &f.bytes, |_, end| ends.push(end)).unwrap();
    for cut in HEADER_LEN..=f.bytes.len() {
        let (got, r) = groups_of(&seal, &f, cut).unwrap_or_else(|d| panic!("cut {cut}: {d:?}"));
        let whole = ends.iter().filter(|&&e| e <= cut as u64).count() - 1;
        assert_eq!(got, want[..whole], "cut {cut}");
        assert_eq!(r.end, ends[whole], "cut {cut}");
    }
}

#[test]
fn damage_before_whole_groups_is_reported_and_damage_in_the_last_group_is_a_torn_write() {
    let seal = Seal::plain();
    let mut rng = Rng(3);
    let (f, want) = write_groups(&seal, &mut rng, 10);
    let mut ends = vec![HEADER_LEN as u64];
    recover(&CFG, &seal, f.nonce, &f.bytes, |_, end| ends.push(end)).unwrap();
    let last = ends[ends.len() - 2] as usize;
    for at in (HEADER_LEN..f.bytes.len()).step_by(7) {
        let mut d = File {
            bytes: f.bytes.clone(),
            nonce: f.nonce,
        };
        d.bytes[at] ^= 0x10;
        match groups_of(&seal, &d, d.bytes.len()) {
            Ok((got, _)) if got == want => {}
            Ok((got, _)) => {
                assert!(at >= last, "byte {at} of a group before the last was dropped silently");
                assert_eq!(got, want[..want.len() - 1], "byte {at}");
            }
            Err(e) => {
                assert!(at < last, "byte {at}: {e:?}");
                assert!(e.damaged_from <= at as u64 && at as u64 <= e.damaged_to, "byte {at}: {e:?}");
            }
        }
    }
}

#[test]
fn a_group_taken_back_after_its_bytes_were_written_leaves_a_skip_and_nothing_else() {
    let seal = Seal::plain();
    let mut f = File::new(&seal);
    let mut l = Layout::new(&CFG, 0, f.nonce, 0, None);
    l.record(&seal, 1, false, b"kept");
    let mark = l.mark();
    for pos in 2..40 {
        l.record(&seal, pos, false, &[pos as u8; 30]);
        f.write(l.take());
    }
    l.restore(mark);
    l.record(&seal, 2, false, b"after");
    l.close();
    f.write(l.take());
    let (got, _) = groups_of(&seal, &f, f.bytes.len()).unwrap();
    let rec = |pos, p: &[u8]| Item::Record {
        pos,
        moved: false,
        joined: false,
        payload: p.to_vec(),
        piece: Piece::Whole,
    };
    assert_eq!(got, vec![vec![rec(1, b"kept"), rec(2, b"after")]]);
    let mut l2 = Layout::new(&CFG, 0, f.nonce, 0, None);
    l2.record(&seal, 1, false, b"x");
    let m = l2.mark();
    l2.record(&seal, 2, false, b"y");
    l2.restore(m);
    assert_eq!(l2.pending_bytes(), l2.take().iter().map(|r| r.1.len()).sum::<usize>());
}

#[test]
fn a_block_read_alone_yields_the_records_that_start_in_it() {
    let seal = Seal::plain();
    let mut rng = Rng(11);
    let (f, _) = write_groups(&seal, &mut rng, 40);
    let mut starts = Vec::new();
    recover(&CFG, &seal, f.nonce, &f.bytes, |g, _| {
        starts.extend(g)
    })
    .unwrap();
    let mut blocks: Vec<u64> = starts.iter().map(|(at, _)| at - at % CFG.block_size).collect();
    blocks.dedup();
    for block in blocks {
        let mut s = Scanner::new(&CFG, &seal, f.nonce, &f.bytes[block as usize..], block);
        let mut got = Vec::new();
        while s.offset() < block + CFG.block_size {
            match s.step() {
                Ok(Some((at, Found::Item(i)))) => got.push((at, i)),
                Ok(Some(_)) => {}
                Ok(None) => break,
                Err(e) => panic!("block {block}: {e:?}"),
            }
        }
        let want: Vec<_> = starts
            .iter()
            .filter(|(at, _)| (block..block + CFG.block_size).contains(at))
            .cloned()
            .collect();
        assert_eq!(got, want, "block {block}");
    }
}

#[test]
fn the_position_index_names_each_block_s_first_own_record() {
    let seal = Seal::plain();
    let f = File::new(&seal);
    let mut l = Layout::new(&CFG, 0, f.nonce, 0, None);
    let mut at = Vec::new();
    for pos in 1..60 {
        if pos % 7 == 0 {
            l.record(&seal, pos - 5, true, &[0; 20]);
        }
        let (off, first) = l.record(&seal, pos, false, &[1; 25]);
        at.push((pos, off, first));
        if pos % 11 == 0 {
            l.close();
        }
    }
    let mut last = None;
    for (pos, off, first) in at {
        let b = off - off % CFG.block_size;
        assert_eq!(first, (last != Some(b)).then_some(b), "position {pos}");
        last = Some(b);
    }
}

#[test]
fn damaged_log_bytes_never_panic_a_scan_or_a_recovery() {
    let seal = Seal::plain();
    for seed in 0..300 {
        let mut rng = Rng(seed);
        let (f, _) = write_groups(&seal, &mut rng, 6);
        let mut d = f.bytes.clone();
        for _ in 0..1 + rng.below(6) {
            match rng.below(3) {
                0 => {
                    let i = rng.below(d.len() as u64) as usize;
                    d[i] = rng.below(256) as u8;
                }
                1 => {
                    let n = rng.below(d.len() as u64) as usize;
                    d.truncate(n.max(HEADER_LEN));
                }
                _ if d.len() > HEADER_LEN => {
                    let i = HEADER_LEN + rng.below((d.len() - HEADER_LEN) as u64) as usize;
                    d[i] = [PAD, TRAILER, RECORD, MOVED, CLEANED, SKIP][rng.below(6) as usize];
                }
                _ => {}
            }
        }
        let _ = recover(&CFG, &seal, f.nonce, &d, |_, _| {});
    }
}


#[test]
fn a_record_splits_into_pieces_that_cover_it_in_order() {
    for len in [0, 1, PIECE_BYTES - 1, PIECE_BYTES, PIECE_BYTES + 1, 3 * PIECE_BYTES + 5] {
        let pieces: Vec<_> = Piece::split(len).collect();
        assert!(pieces[0].0.first() && pieces.last().unwrap().0.last(), "{len}");
        assert!(pieces.iter().skip(1).take(pieces.len().saturating_sub(2)).all(|p| p.0 == Piece::Middle));
        let mut at = 0;
        for (_, r) in &pieces {
            assert_eq!(r.start, at);
            assert!(r.len() <= PIECE_BYTES);
            at = r.end;
        }
        assert_eq!(at, len);
        assert_eq!(pieces.len(), len.div_ceil(PIECE_BYTES).max(1));
    }
}
