//! Records of extra blocks (`rs`), from which damaged blocks of a data file are rebuilt. A record covers some neighboring
//! blocks of the file, up to `Shape::per`. Block `i` of a record is in stretch `i % stretches`, so that neighbors are in
//! different stretches if there are several, and a run of 5 bad blocks per stretch can be rebuilt.
//!
//! A record is a table, the extra blocks, and the table again. The table holds the checksums of the data blocks and
//! the extra blocks, and one of itself. Records start at multiples of the size of a full one.

use super::rs;
use crate::disk::DataFile;

pub const STRETCH: u64 = rs::DATA as u64;
/// Bounds the memory for making a record, at 1.3 MiB of extra blocks for blocks of 4 KiB.
pub const SECTION: u64 = 64 * STRETCH;

/// Blocks and their numbers.
pub type Blocks = Vec<(u64, Vec<u8>)>;

const VERSION: u32 = 1;
const HEADER: usize = 48;

/// Blocks read at a time to make a record.
const READ_BLOCKS: u64 = 64;

/// What the records of a kind of file have in common. Part of the file format.
#[derive(Debug, Clone, Copy)]
pub struct Shape {
    pub magic: &'static [u8; 8],
    /// Bytes in a block.
    pub block: u64,
    /// Blocks a record covers. Only a file's last one covers fewer. At most `SECTION`.
    pub per: u64,
    /// Stretches that even a small record has.
    pub least_stretches: u64,
}

impl Shape {
    fn stretches(&self, blocks: u64) -> u64 {
        blocks.div_ceil(STRETCH).max(self.least_stretches)
    }

    fn extra_blocks(&self, blocks: u64) -> u64 {
        self.stretches(blocks) * rs::EXTRA as u64
    }

    /// A record has two tables of this size.
    pub fn table_size(&self, blocks: u64) -> u64 {
        HEADER as u64 + 4 * (blocks + self.extra_blocks(blocks)) + 4
    }

    pub fn record_size(&self, blocks: u64) -> u64 {
        2 * self.table_size(blocks) + self.extra_blocks(blocks) * self.block
    }

    /// Bytes of the data file that a full record covers.
    pub fn section(&self) -> u64 {
        self.per * self.block
    }

    pub fn full_record(&self) -> u64 {
        self.record_size(self.per)
    }

    /// The size of the records that cover `len` bytes.
    pub fn records_size(&self, len: u64) -> u64 {
        let blocks = len.div_ceil(self.block);
        let last = blocks % self.per;
        let last = if last == 0 { 0 } else { self.record_size(last) };
        blocks / self.per * self.full_record() + last
    }
}

/// What a record covers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Covers {
    /// Which data file, if its name doesn't say it.
    pub file: u64,
    /// The data file's length. What stands for one that isn't known yet is up to the kind of file.
    pub total: u64,
    pub start: u64,
    pub len: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Table {
    pub covers: Covers,
    /// Checksums of the data blocks. The last one covers its block only up to the end of the file.
    pub data: Vec<u32>,
    extra: Vec<u32>,
}

impl Table {
    fn encode(&self, shape: &Shape) -> Vec<u8> {
        let mut out = shape.magic.to_vec();
        out.extend_from_slice(&VERSION.to_le_bytes());
        out.extend_from_slice(&(shape.block as u32).to_le_bytes());
        let c = &self.covers;
        for n in [c.file, c.total, c.start, c.len] {
            out.extend_from_slice(&n.to_le_bytes());
        }
        for c in self.data.iter().chain(&self.extra) {
            out.extend_from_slice(&c.to_le_bytes());
        }
        out.extend_from_slice(&crc32c::crc32c(&out).to_le_bytes());
        out
    }

    /// The table at the start of `bytes`.
    fn decode(shape: &Shape, bytes: &[u8]) -> Option<Table> {
        let header = bytes.get(..HEADER)?;
        let u32_at = |i: usize| u32::from_le_bytes(bytes[i..i + 4].try_into().unwrap());
        let u64_at = |i: usize| u64::from_le_bytes(bytes[i..i + 8].try_into().unwrap());
        let len = u64_at(40);
        let blocks = len.div_ceil(shape.block);
        if !header.starts_with(shape.magic)
            || (u32_at(8), u64::from(u32_at(12))) != (VERSION, shape.block)
            || !(1..=SECTION).contains(&blocks)
        {
            return None;
        }
        let body = shape.table_size(blocks) as usize - 4;
        if bytes.len() < body + 4 || u32_at(body) != crc32c::crc32c(&bytes[..body]) {
            return None;
        }
        let crcs: Vec<u32> = (HEADER..body).step_by(4).map(u32_at).collect();
        let (data, extra) = crcs.split_at(blocks as usize);
        Some(Table {
            covers: Covers {
                file: u64_at(16),
                total: u64_at(24),
                start: u64_at(32),
                len,
            },
            data: data.to_vec(),
            extra: extra.to_vec(),
        })
    }
}

pub struct Record {
    shape: Shape,
    pub table: Table,
    /// Both of its tables are whole.
    pub whole: bool,
    extra_at: u64,
}

fn read(f: &DataFile, at: u64, len: u64) -> Option<Vec<u8>> {
    let mut bytes = vec![0; len as usize];
    let n = f.read_at(&mut bytes, at).ok()?;
    bytes.truncate(n);
    Some(bytes)
}

/// Record `index` of a file of `size` bytes, if it covers a part of data file `file`.
pub fn read_record(shape: &Shape, f: &DataFile, size: u64, file: u64, index: u64) -> Option<Record> {
    let at = index * shape.full_record();
    let rest = size.checked_sub(at).filter(|n| *n > 0)?;
    let table_at = |at: u64, len: u64| {
        let table = Table::decode(shape, &read(f, at, len)?)?;
        let ours = table.covers.file == file && table.covers.start == index * shape.section();
        ours.then_some(table)
    };
    let first = table_at(at, shape.table_size(shape.per).min(rest));
    let blocks = match &first {
        Some(t) => t.data.len() as u64,
        None if rest >= shape.full_record() => shape.per,
        None => (1..shape.per).find(|n| shape.record_size(*n) == rest)?,
    };
    if blocks > shape.per {
        return None;
    }
    let second_at = at + shape.record_size(blocks) - shape.table_size(blocks);
    let second = table_at(second_at, shape.table_size(blocks));
    let whole = first.is_some() && first == second;
    let table = first.or(second)?;
    (table.data.len() as u64 == blocks).then_some(Record {
        shape: *shape,
        table,
        whole,
        extra_at: at + shape.table_size(blocks),
    })
}

/// Whether a file of `size` bytes has the records that cover `len` bytes, each with both tables and passing `check`.
pub fn are_whole(
    shape: &Shape,
    f: &DataFile,
    size: u64,
    file: u64,
    len: u64,
    check: impl Fn(&Record) -> bool,
) -> bool {
    size == shape.records_size(len)
        && (0..len.div_ceil(shape.section()))
            .all(|index| read_record(shape, f, size, file, index).is_some_and(|r| r.whole && check(&r)))
}

/// Reads the bytes `from..to` of a file of `size` bytes that should have the records covering `len` bytes; whether they
/// are good and the tables of the records they are in pass `check`, and how many bytes were read for that.
pub fn check_part(
    shape: &Shape,
    f: &DataFile,
    size: u64,
    file: u64,
    len: u64,
    (from, to): (u64, u64),
    check: impl Fn(&Record) -> bool,
) -> (bool, u64) {
    if size != shape.records_size(len) {
        return (false, 0);
    }
    // Blocks that are in the part only partly are read whole.
    let around = from.saturating_sub(shape.block);
    let around = (around, to + shape.block - around);
    let full = shape.full_record();
    let records = from / full..to.div_ceil(full).min(len.div_ceil(shape.section()));
    let read = to - from + records.clone().count() as u64 * 2 * shape.table_size(shape.per);
    f.fetch(around.0, around.1);
    let good = records.into_iter().all(|index| {
        let record = read_record(shape, f, size, file, index);
        record.is_some_and(|r| r.whole && check(&r) && r.extra_is_whole_in(f, from, to))
    });
    f.uncache(around.0, around.1);
    (good, read)
}

impl Record {
    pub fn blocks(&self) -> u64 {
        self.table.data.len() as u64
    }

    fn stretches(&self) -> u64 {
        self.shape.stretches(self.blocks())
    }

    /// The extra blocks of the stretch of block `i`; None for those that aren't as they were written.
    fn extra(&self, f: &DataFile, i: u64) -> Vec<Option<Vec<u8>>> {
        let (step, size) = (self.stretches(), self.shape.block);
        (0..rs::EXTRA as u64)
            .map(|r| {
                let e = r * step + i % step;
                let block = read(f, self.extra_at + e * size, size)?;
                (crc32c::crc32c(&block) == self.table.extra[e as usize]).then_some(block)
            })
            .collect()
    }

    pub fn extra_is_whole(&self, f: &DataFile) -> bool {
        self.extra_is_whole_in(f, 0, u64::MAX)
    }

    /// Whether the extra blocks that have any of the bytes `from..to` of the file are as they were written.
    fn extra_is_whole_in(&self, f: &DataFile, from: u64, to: u64) -> bool {
        let size = self.shape.block;
        let first = from.saturating_sub(self.extra_at) / size;
        let end = to.saturating_sub(self.extra_at).div_ceil(size).min(self.table.extra.len() as u64);
        if first >= end {
            return true;
        }
        let len = (end - first) * size;
        read(f, self.extra_at + first * size, len).is_some_and(|b| {
            b.len() as u64 == len
                && b.chunks(size as usize)
                    .zip(&self.table.extra[first as usize..])
                    .all(|(block, crc)| crc32c::crc32c(block) == *crc)
        })
    }

    /// The bad blocks in the stretch of block `i`, by their place in the record, where `good` gives a block unless it is
    /// bad. Each matches the table. Also whether every extra block is good.
    pub fn rebuild(
        &self,
        f: &DataFile,
        i: u64,
        good: impl FnMut(u64) -> Option<Vec<u8>>,
    ) -> (Option<Blocks>, bool) {
        let (step, size) = (self.stretches(), self.shape.block);
        let first = i % step;
        let data: Vec<Option<Vec<u8>>> = (first..self.blocks())
            .step_by(step as usize)
            .map(good)
            .collect();
        let extra = self.extra(f, i);
        let whole = extra.iter().all(Option::is_some);
        let rebuilt = rs::rebuild(size as usize, &data, &extra).and_then(|lost| {
            lost.into_iter()
                .map(|(column, mut block)| {
                    let i = first + column as u64 * step;
                    let len = (self.table.covers.len - i * size).min(size);
                    block.truncate(len as usize);
                    let matches = crc32c::crc32c(&block) == self.table.data[i as usize];
                    matches.then_some((i, block))
                })
                .collect()
        });
        (rebuilt, whole)
    }
}

/// Makes a record from its blocks, given in order.
struct Builder {
    shape: Shape,
    table: Table,
    stretches: usize,
    /// By stretch, then row.
    extra: Vec<u8>,
}

impl Builder {
    fn new(shape: &Shape, covers: Covers) -> Builder {
        let blocks = covers.len.div_ceil(shape.block);
        Builder {
            shape: *shape,
            table: Table {
                covers,
                data: Vec::with_capacity(blocks as usize),
                extra: Vec::new(),
            },
            stretches: shape.stretches(blocks) as usize,
            extra: vec![0; (shape.extra_blocks(blocks) * shape.block) as usize],
        }
    }

    fn push(&mut self, block: &[u8]) {
        let i = self.table.data.len();
        let width = rs::EXTRA * self.shape.block as usize;
        let extra = &mut self.extra[i % self.stretches * width..][..width];
        rs::add(extra, i / self.stretches, block);
        self.table.data.push(crc32c::crc32c(block));
    }

    fn finish(mut self) -> Vec<u8> {
        let size = self.shape.block as usize;
        let blocks: Vec<&[u8]> = (0..rs::EXTRA)
            .flat_map(|r| (0..self.stretches).map(move |s| s * rs::EXTRA + r))
            .map(|i| &self.extra[i * size..][..size])
            .collect();
        self.table.extra = blocks.iter().map(|b| crc32c::crc32c(b)).collect();
        let table = self.table.encode(&self.shape);
        let mut out = Vec::with_capacity(2 * table.len() + self.extra.len());
        out.extend_from_slice(&table);
        for b in blocks {
            out.extend_from_slice(b);
        }
        out.extend_from_slice(&table);
        out
    }
}

/// Makes a record. `read` appends the bytes between two offsets of the data file, which must be good, to a buffer.
pub fn make_record<E>(
    shape: &Shape,
    covers: Covers,
    mut read: impl FnMut((u64, u64), &mut Vec<u8>) -> Result<(), E>,
) -> Result<Vec<u8>, E> {
    let mut b = Builder::new(shape, covers);
    let mut buf = Vec::new();
    let (mut from, end) = (covers.start, covers.start + covers.len);
    while from < end {
        let to = end.min(from + READ_BLOCKS * shape.block);
        buf.clear();
        read((from, to), &mut buf)?;
        for block in buf.chunks(shape.block as usize) {
            b.push(block);
        }
        from = to;
    }
    Ok(b.finish())
}
