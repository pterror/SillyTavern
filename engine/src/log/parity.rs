//! Records of extra blocks (`rs`), from which damaged log blocks are rebuilt. A record covers some neighboring blocks
//! of a log file: `STRETCH` of them in the growing file's `parity-….part`, up to `SECTION` in a finished file's
//! `parity-….ecc`. Block `i` of a record is in stretch `i % stretches`, so that a finished file's neighbors are in
//! different stretches, and a run of 5 bad blocks per stretch can be rebuilt.
//!
//! A record is a table, the extra blocks, and the table again. The table holds the checksums of the log blocks and
//! the extra blocks, and one of itself. Records start at multiples of the size of a full one.

use super::rs;
use super::{Config, LogFile};

pub(super) const STRETCH: u64 = rs::DATA as u64;
/// Bounds the memory for making a record, at 1.3 MiB of extra blocks.
pub(super) const SECTION: u64 = 64 * STRETCH;

/// Blocks and their numbers.
pub(super) type Blocks = Vec<(u64, Vec<u8>)>;

const MAGIC: &[u8; 8] = b"STLOGECC";
const VERSION: u32 = 1;
const HEADER: usize = 48;

fn stretches(blocks: u64) -> u64 {
    blocks.div_ceil(STRETCH)
}

fn extra_blocks(blocks: u64) -> u64 {
    stretches(blocks) * rs::EXTRA as u64
}

fn table_size(blocks: u64) -> u64 {
    HEADER as u64 + 4 * (blocks + extra_blocks(blocks)) + 4
}

pub(super) fn record_size(cfg: &Config, blocks: u64) -> u64 {
    2 * table_size(blocks) + extra_blocks(blocks) * cfg.block_size
}

/// The size of the records of `per` blocks each, the last one possibly shorter, that cover `len` bytes.
pub(super) fn records_size(cfg: &Config, per: u64, len: u64) -> u64 {
    let blocks = len.div_ceil(cfg.block_size);
    let last = blocks % per;
    let last = if last == 0 { 0 } else { record_size(cfg, last) };
    blocks / per * record_size(cfg, per) + last
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Table {
    pub(super) file: u64,
    /// The log file's length; in a `.part` file, the end of the stretch.
    pub(super) total: u64,
    /// The bytes covered.
    pub(super) start: u64,
    pub(super) len: u64,
    /// Checksums of the log's blocks. The last one covers its block only up to the end of the file.
    pub(super) data: Vec<u32>,
    extra: Vec<u32>,
}

impl Table {
    fn encode(&self, block: u64) -> Vec<u8> {
        let mut out = MAGIC.to_vec();
        out.extend_from_slice(&VERSION.to_le_bytes());
        out.extend_from_slice(&(block as u32).to_le_bytes());
        for n in [self.file, self.total, self.start, self.len] {
            out.extend_from_slice(&n.to_le_bytes());
        }
        for c in self.data.iter().chain(&self.extra) {
            out.extend_from_slice(&c.to_le_bytes());
        }
        out.extend_from_slice(&crc32c::crc32c(&out).to_le_bytes());
        out
    }

    /// The table at the start of `bytes`.
    fn decode(block: u64, bytes: &[u8]) -> Option<Table> {
        let header = bytes.get(..HEADER)?;
        let u32_at = |i: usize| u32::from_le_bytes(bytes[i..i + 4].try_into().unwrap());
        let u64_at = |i: usize| u64::from_le_bytes(bytes[i..i + 8].try_into().unwrap());
        let len = u64_at(40);
        let blocks = len.div_ceil(block);
        if !header.starts_with(MAGIC)
            || (u32_at(8), u64::from(u32_at(12))) != (VERSION, block)
            || !(1..=SECTION).contains(&blocks)
        {
            return None;
        }
        let body = table_size(blocks) as usize - 4;
        if bytes.len() < body + 4 || u32_at(body) != crc32c::crc32c(&bytes[..body]) {
            return None;
        }
        let crcs: Vec<u32> = (HEADER..body).step_by(4).map(u32_at).collect();
        let (data, extra) = crcs.split_at(blocks as usize);
        Some(Table {
            file: u64_at(16),
            total: u64_at(24),
            start: u64_at(32),
            len,
            data: data.to_vec(),
            extra: extra.to_vec(),
        })
    }
}

pub(super) struct Record {
    pub(super) table: Table,
    /// Both of its tables are whole.
    pub(super) whole: bool,
    extra_at: u64,
}

fn read(f: &LogFile, at: u64, len: u64) -> Option<Vec<u8>> {
    let mut bytes = vec![0; len as usize];
    let n = f.read_at(&mut bytes, at).ok()?;
    bytes.truncate(n);
    Some(bytes)
}

/// Record `index` of a file of `size` bytes whose records cover `per` blocks each.
pub(super) fn read_record(
    cfg: &Config,
    f: &LogFile,
    size: u64,
    file: u64,
    per: u64,
    index: u64,
) -> Option<Record> {
    let at = index * record_size(cfg, per);
    let rest = size.checked_sub(at).filter(|n| *n > 0)?;
    let table_at = |at: u64, len: u64| {
        let table = Table::decode(cfg.block_size, &read(f, at, len)?)?;
        let ours = table.file == file && table.start == index * per * cfg.block_size;
        ours.then_some(table)
    };
    let first = table_at(at, table_size(per).min(rest));
    let blocks = match &first {
        Some(t) => t.data.len() as u64,
        None if rest >= record_size(cfg, per) => per,
        None => (1..per).find(|n| record_size(cfg, *n) == rest)?,
    };
    if blocks > per {
        return None;
    }
    let second_at = at + record_size(cfg, blocks) - table_size(blocks);
    let second = table_at(second_at, table_size(blocks));
    let whole = first.is_some() && first == second;
    let table = first.or(second)?;
    (table.data.len() as u64 == blocks).then_some(Record {
        table,
        whole,
        extra_at: at + table_size(blocks),
    })
}

impl Record {
    pub(super) fn blocks(&self) -> u64 {
        self.table.data.len() as u64
    }

    /// The blocks, counted from the record's first, that share a stretch with block `i`, in the order of `rs`.
    pub(super) fn members(&self, i: u64) -> impl Iterator<Item = u64> + use<> {
        let (n, step) = (self.blocks(), stretches(self.blocks()));
        (i % step..n).step_by(step as usize)
    }

    /// The extra blocks of the stretch of block `i`; None for those that aren't as they were written.
    fn extra(&self, cfg: &Config, f: &LogFile, i: u64) -> Vec<Option<Vec<u8>>> {
        let step = stretches(self.blocks());
        (0..rs::EXTRA as u64)
            .map(|r| {
                let e = r * step + i % step;
                let block = read(f, self.extra_at + e * cfg.block_size, cfg.block_size)?;
                (crc32c::crc32c(&block) == self.table.extra[e as usize]).then_some(block)
            })
            .collect()
    }

    pub(super) fn extra_is_whole(&self, cfg: &Config, f: &LogFile) -> bool {
        let len = self.table.extra.len() as u64 * cfg.block_size;
        read(f, self.extra_at, len).is_some_and(|b| {
            b.len() as u64 == len
                && b.chunks(cfg.block_size as usize)
                    .zip(&self.table.extra)
                    .all(|(block, crc)| crc32c::crc32c(block) == *crc)
        })
    }

    /// The bad (`None`) blocks among `members(i)`, whose bytes `data` gives, by their place in the record. Each
    /// matches the table. Also whether every extra block is good.
    pub(super) fn rebuild(
        &self,
        cfg: &Config,
        f: &LogFile,
        i: u64,
        data: &[Option<Vec<u8>>],
    ) -> (Option<Blocks>, bool) {
        let extra = self.extra(cfg, f, i);
        let whole = extra.iter().all(Option::is_some);
        let (first, step) = (i % stretches(self.blocks()), stretches(self.blocks()));
        let rebuilt = rs::rebuild(cfg.block_size as usize, data, &extra).and_then(|lost| {
            lost.into_iter()
                .map(|(column, mut block)| {
                    let i = first + column as u64 * step;
                    let len = (self.table.len - i * cfg.block_size).min(cfg.block_size);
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
pub(super) struct Builder {
    block: usize,
    table: Table,
    stretches: usize,
    /// By stretch, then row.
    extra: Vec<u8>,
}

impl Builder {
    pub(super) fn new(cfg: &Config, file: u64, total: u64, start: u64, len: u64) -> Builder {
        let blocks = len.div_ceil(cfg.block_size);
        Builder {
            block: cfg.block_size as usize,
            table: Table {
                file,
                total,
                start,
                len,
                data: Vec::with_capacity(blocks as usize),
                extra: Vec::new(),
            },
            stretches: stretches(blocks) as usize,
            extra: vec![0; (extra_blocks(blocks) * cfg.block_size) as usize],
        }
    }

    pub(super) fn push(&mut self, block: &[u8]) {
        let i = self.table.data.len();
        let width = rs::EXTRA * self.block;
        let extra = &mut self.extra[i % self.stretches * width..][..width];
        rs::add(extra, i / self.stretches, block);
        self.table.data.push(crc32c::crc32c(block));
    }

    pub(super) fn finish(mut self) -> Vec<u8> {
        let blocks: Vec<&[u8]> = (0..rs::EXTRA)
            .flat_map(|r| (0..self.stretches).map(move |s| s * rs::EXTRA + r))
            .map(|i| &self.extra[i * self.block..][..self.block])
            .collect();
        self.table.extra = blocks.iter().map(|b| crc32c::crc32c(b)).collect();
        let table = self.table.encode(self.block as u64);
        let mut out = Vec::with_capacity(2 * table.len() + self.extra.len());
        out.extend_from_slice(&table);
        for b in blocks {
            out.extend_from_slice(b);
        }
        out.extend_from_slice(&table);
        out
    }
}
