//! Budgets: CPU in fuel units and memory in bytes, each budget a part of the one it was split from.
//!
//! A unit of fuel is one step of a runtime's own count: an instruction for wasm, a source token's worth of work
//! for Lua (counted by the instrumented source), and `JS_FUEL_PER_MS / 1000` per microsecond of V8 running.
//! Charging a budget charges every budget above it, so a split never spends more than its parent has. Budgets
//! are shared with runtimes' own threads and stores, hence atomic; the kernel itself charges from one thread.

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};

pub const UNLIMITED: u64 = u64::MAX;

pub struct BudgetCell {
    parent: Option<Arc<BudgetCell>>,
    cpu_limit: u64,
    cpu_used: AtomicU64,
    mem_limit: u64,
    mem_used: AtomicU64,
}

impl BudgetCell {
    pub fn root(cpu: u64, memory: u64) -> Arc<BudgetCell> {
        Arc::new(BudgetCell {
            parent: None,
            cpu_limit: cpu,
            cpu_used: AtomicU64::new(0),
            mem_limit: memory,
            mem_used: AtomicU64::new(0),
        })
    }

    pub fn unlimited() -> Arc<BudgetCell> {
        Self::root(UNLIMITED, UNLIMITED)
    }

    pub fn split(self: &Arc<Self>, cpu: u64, memory: u64) -> Arc<BudgetCell> {
        Arc::new(BudgetCell {
            parent: Some(self.clone()),
            cpu_limit: cpu,
            cpu_used: AtomicU64::new(0),
            mem_limit: memory,
            mem_used: AtomicU64::new(0),
        })
    }

    fn chain(&self) -> impl Iterator<Item = &BudgetCell> {
        std::iter::successors(Some(self), |b| b.parent.as_deref())
    }

    pub fn cpu_left(&self) -> u64 {
        self.chain()
            .map(|b| b.cpu_limit.saturating_sub(b.cpu_used.load(Relaxed)))
            .min()
            .unwrap_or(0)
    }

    pub fn mem_left(&self) -> u64 {
        self.chain()
            .map(|b| b.mem_limit.saturating_sub(b.mem_used.load(Relaxed)))
            .min()
            .unwrap_or(0)
    }

    /// Whether no budget in the chain limits CPU.
    pub fn cpu_unlimited(&self) -> bool {
        self.chain().all(|b| b.cpu_limit == UNLIMITED)
    }

    pub fn cpu_out(&self) -> bool {
        self.cpu_left() == 0
    }

    /// Charges what ran; true when this budget or one above it is now spent.
    pub fn charge_cpu(&self, fuel: u64) -> bool {
        for b in self.chain() {
            if b.cpu_limit != UNLIMITED {
                let _ = b
                    .cpu_used
                    .try_update(Relaxed, Relaxed, |u| Some(u.saturating_add(fuel)));
            }
        }
        self.cpu_out()
    }

    /// Takes `bytes` of memory if every budget in the chain has them; nothing is taken otherwise.
    pub fn take_mem(&self, bytes: u64) -> bool {
        if self.mem_left() < bytes {
            return false;
        }
        for b in self.chain() {
            b.mem_used.fetch_add(bytes, Relaxed);
        }
        true
    }

    pub fn give_mem(&self, bytes: u64) {
        for b in self.chain() {
            b.mem_used.fetch_sub(bytes.min(b.mem_used.load(Relaxed)), Relaxed);
        }
    }

    pub fn mem_used(&self) -> u64 {
        self.mem_used.load(Relaxed)
    }

    pub fn cpu_used(&self) -> u64 {
        self.cpu_used.load(Relaxed)
    }

    /// Whether `other` is this budget or one above it.
    pub fn within(&self, other: &BudgetCell) -> bool {
        self.chain().any(|b| std::ptr::eq(b, other))
    }
}
