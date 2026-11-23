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

/// What a group holds, record by record: a record's head and payload whole, or a mark.
#[derive(Debug, Clone, PartialEq)]
enum Laid {
    Record(Head, Vec<u8>),
    Cleaned(u64),
    Removed(u64),
}

fn lay(l: &mut Layout, seal: &Seal, x: &Laid) {
    match x {
        Laid::Record(h, p) => {
            let mut w = RecordWriter::new(*h);
            let cut = p.len() / 3;
            w.write(l, seal, &p[..cut]);
            w.write(l, seal, &p[cut..]);
            w.finish(l, seal);
        }
        Laid::Cleaned(f) => {
            l.cleaned(seal, *f);
        }
        Laid::Removed(f) => {
            l.removed(seal, *f);
        }
    }
}

/// The records and marks of scanned items, each record's pieces put together.
fn laid_of(items: Vec<Item>) -> Vec<Laid> {
    let mut out = Vec::new();
    for i in items {
        match i {
            Item::Head {
                pos,
                nth,
                count,
                joined,
                moved,
                payload,
                ..
            } => out.push(Laid::Record(
                Head {
                    pos,
                    nth,
                    count,
                    joined,
                    moved,
                },
                payload,
            )),
            Item::Piece { pos, payload, .. } => match out.last_mut() {
                Some(Laid::Record(h, p)) if h.pos == pos => p.extend_from_slice(&payload),
                _ => panic!("a piece of no record before it"),
            },
            Item::Cleaned { file } => out.push(Laid::Cleaned(file)),
            Item::Removed { file } => out.push(Laid::Removed(file)),
        }
    }
    out
}

/// Groups laid out into one file: the records and marks of each, in order.
fn write_groups(seal: &Seal, rng: &mut Rng, groups: usize) -> (File, Vec<Vec<Laid>>) {
    let mut f = File::new(seal);
    let mut l = Layout::new(&CFG, 0, f.nonce, 0);
    let mut pos = 1;
    let mut want = Vec::new();
    for _ in 0..groups {
        let mut items = Vec::new();
        for _ in 0..1 + rng.below(6) {
            let item = match rng.below(12) {
                11 => Laid::Removed(rng.below(9)),
                0 => Laid::Cleaned(rng.below(9)),
                1 => Laid::Record(
                    Head {
                        pos: rng.below(pos),
                        nth: 0,
                        count: rng.below(3),
                        joined: false,
                        moved: true,
                    },
                    payload(rng, pos),
                ),
                2 => Laid::Record(
                    Head {
                        pos,
                        nth: rng.below(3) as u32,
                        count: 0,
                        joined: false,
                        moved: false,
                    },
                    payload(rng, pos),
                ),
                _ => {
                    let count = 1 + rng.below(3);
                    pos += count;
                    Laid::Record(
                        Head {
                            pos: pos - count,
                            nth: 0,
                            count,
                            joined: rng.below(2) == 0,
                            moved: false,
                        },
                        payload(rng, pos),
                    )
                }
            };
            lay(&mut l, seal, &item);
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

fn groups_of(seal: &Seal, f: &File, upto: usize) -> Result<(Vec<Vec<Laid>>, Recovered), Damage> {
    let mut got = Vec::new();
    let r = recover(&CFG, seal, f.nonce, &f.bytes[..upto], |g, _| {
        got.push(laid_of(g.into_iter().map(|(_, i)| i).collect()))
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
    let mut l = Layout::new(&CFG, 0, f.nonce, 0);
    let rec = |pos, p: &[u8]| {
        Laid::Record(
            Head {
                pos,
                nth: 0,
                count: 1,
                joined: false,
                moved: false,
            },
            p.to_vec(),
        )
    };
    lay(&mut l, &seal, &rec(1, b"kept"));
    let mark = l.mark();
    for pos in 2..40 {
        lay(&mut l, &seal, &rec(pos, &[pos as u8; 30]));
        f.write(l.take());
    }
    l.restore(mark);
    lay(&mut l, &seal, &rec(2, b"after"));
    l.close();
    f.write(l.take());
    let (got, _) = groups_of(&seal, &f, f.bytes.len()).unwrap();
    assert_eq!(got, vec![vec![rec(1, b"kept"), rec(2, b"after")]]);
    let mut l2 = Layout::new(&CFG, 0, f.nonce, 0);
    lay(&mut l2, &seal, &rec(1, b"x"));
    let m = l2.mark();
    lay(&mut l2, &seal, &rec(2, b"y"));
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
fn every_byte_of_a_record_is_where_its_head_and_the_piece_room_say() {
    for seal in [Seal::plain(), Seal::encrypted(&[7; 32])] {
        let mut rng = Rng(5);
        let mut f = File::new(&seal);
        let mut l = Layout::new(&CFG, 0, f.nonce, 0);
        let mut laid = Vec::new();
        for i in 0..60u64 {
            let len = [0, 1, 50, 127, 128, 129, 400, 1000][rng.below(8) as usize] + rng.below(3) as usize;
            let p: Vec<u8> = (0..len).map(|j| (i as usize * 31 + j) as u8).collect();
            let pos = 1_000_000 * i + 1;
            let mut w = RecordWriter::new(Head {
                pos,
                nth: 0,
                count: 1,
                joined: false,
                moved: false,
            });
            w.write(&mut l, &seal, &p);
            let (at, head_len) = w.finish(&mut l, &seal);
            laid.push((pos, at, head_len, p));
            if rng.below(4) == 0 {
                l.close();
            }
        }
        l.close();
        f.write(l.take());
        let piece = |block: u64, at: u64, pos: u64| -> Vec<u8> {
            let mut s = Scanner::new(&CFG, &seal, f.nonce, &f.bytes[block as usize..], block);
            loop {
                match s.step().unwrap() {
                    Some((o, Found::Item(Item::Head { pos: p, payload, .. } | Item::Piece { pos: p, payload, .. })))
                        if o == at && p == pos =>
                    {
                        return payload;
                    }
                    Some(_) => {}
                    None => panic!("no piece of {pos} at {at}"),
                }
            }
        };
        for (pos, at, head_len, p) in laid {
            for x in 0..p.len() as u64 {
                let (block, within) = locate(&CFG, &seal, pos, at, head_len, x);
                let start = if x < head_len as u64 { at } else { block };
                assert_eq!(piece(block, start, pos)[within as usize], p[x as usize], "{pos} byte {x}");
            }
        }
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
                    d[i] = [PAD, TRAILER, HEAD, MOVED, PIECE, CLEANED, SKIP][rng.below(7) as usize];
                }
                _ => {}
            }
        }
        let _ = recover(&CFG, &seal, f.nonce, &d, |_, _| {});
    }
}


