//! Library functions in Rust, for the cases where native code beats the JIT-compiled Lua in `lib.lua`. Each is
//! a `lua_CFunction` run as a closure whose first upvalue is the state's `Shared`, and charges its work with
//! `super::charge` as it goes; `lib.lua` reaches them as `raw.native`.
//!
//! The pattern functions are a port of LuaJIT's `lib_string.c` matcher (same results, errors and limits). They
//! take arguments `lib.lua` has already checked and converted, and are reached from it by tail calls, so an
//! error raised here carries the position of the module's call, as LuaJIT's own does. Each call is given the
//! fuel `lib.lua` charged for it up front (`prepaid`); the work beyond that is charged here in growing chunks,
//! so a runaway match is stopped after a bounded amount of further work and an ordinary call never calls back
//! into the kernel. Nothing in these frames has a destructor, because a charge or an error unwinds through them.

use std::ffi::{CStr, c_char, c_int, c_void};
use std::mem::MaybeUninit;
use std::ptr;

use mlua_sys as ffi;

pub(super) const FUNCTIONS: &[(&CStr, ffi::lua_CFunction)] = &[
    (c"find", find),
    (c"gmatch", gmatch),
    (c"gmatch_step", gmatch_step),
    (c"gmatch_batch", gmatch_batch),
    (c"gmatch_fill", gmatch_fill),
    (c"gsub", gsub),
    (c"plainfind", plainfind),
];

unsafe extern "C" {
    fn memchr(s: *const c_void, c: c_int, n: usize) -> *mut c_void;
}

// -- Metering ---------------------------------------------------------------------------------------------------

/// The largest chunk charged at once, in units: how far past a spent budget a native call can run.
const MAX_CHUNK: f64 = 1_048_576.0;

/// Work done (`used`, in units of about one byte examined or one matcher step) against fuel already charged.
struct Meter {
    l: *mut ffi::lua_State,
    used: f64,
    paid: f64,
}

impl Meter {
    #[inline(always)]
    fn step(&mut self, n: f64) {
        self.used += n;
        if self.used > self.paid {
            unsafe { self.pay() }
        }
    }

    #[cold]
    #[inline(never)]
    unsafe fn pay(&mut self) {
        let chunk = (self.used - self.paid).max(self.paid.clamp(256.0, MAX_CHUNK));
        unsafe { super::charge(self.l, chunk) };
        self.paid += chunk;
    }
}

// -- Errors -----------------------------------------------------------------------------------------------------

/// Raises `msg` with the caller's position, as LuaJIT's `lj_err_caller` does.
unsafe fn caller_error(l: *mut ffi::lua_State, msg: &CStr) -> ! {
    unsafe {
        ffi::luaL_where(l, 1);
        ffi::lua_pushstring(l, msg.as_ptr());
        ffi::lua_concat(l, 2);
        ffi::lua_error(l)
    }
}

// -- Character classes (lj_char.c) --------------------------------------------------------------------------------

const CNTRL: u8 = 0x01;
const SPACE: u8 = 0x02;
const PUNCT: u8 = 0x04;
const DIGIT: u8 = 0x08;
const XDIGIT: u8 = 0x10;
const UPPER: u8 = 0x20;
const LOWER: u8 = 0x40;
const ALPHA: u8 = LOWER | UPPER;
const ALNUM: u8 = ALPHA | DIGIT;
const GRAPH: u8 = ALNUM | PUNCT;

#[rustfmt::skip]
static CHAR_BITS: [u8; 256] = [
    1,  1,  1,  1,  1,  1,  1,  1,  1,  3,  3,  3,  3,  3,  1,  1,
    1,  1,  1,  1,  1,  1,  1,  1,  1,  1,  1,  1,  1,  1,  1,  1,
    2,  4,  4,  4,  4,  4,  4,  4,  4,  4,  4,  4,  4,  4,  4,  4,
  152,152,152,152,152,152,152,152,152,152,  4,  4,  4,  4,  4,  4,
    4,176,176,176,176,176,176,160,160,160,160,160,160,160,160,160,
  160,160,160,160,160,160,160,160,160,160,160,  4,  4,  4,  4,132,
    4,208,208,208,208,208,208,192,192,192,192,192,192,192,192,192,
  192,192,192,192,192,192,192,192,192,192,192,  4,  4,  4,  4,  1,
  128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,
  128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,
  128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,
  128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,
  128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,
  128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,
  128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,
  128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,
];

#[rustfmt::skip]
static MATCH_CLASS_MAP: [u8; 32] = [
    0, ALPHA, 0, CNTRL, DIGIT, 0, 0, GRAPH, 0, 0, 0, 0,
    LOWER, 0, 0, 0, PUNCT, 0, 0, SPACE, 0,
    UPPER, 0, ALNUM, XDIGIT, 0, 0, 0, 0, 0, 0, 0,
];

#[inline(always)]
fn match_class(c: u8, cl: u8) -> bool {
    if cl & 0xc0 == 0x40 {
        let t = MATCH_CLASS_MAP[(cl & 0x1f) as usize];
        if t != 0 {
            let m = CHAR_BITS[c as usize] & t != 0;
            return if cl & 0x20 != 0 { m } else { !m };
        }
        if cl == b'z' {
            return c == 0;
        }
        if cl == b'Z' {
            return c != 0;
        }
    }
    cl == c
}

// -- The matcher (lib_string.c) ----------------------------------------------------------------------------------

const MAXCAPTURES: usize = 32;
const MAX_XLEVEL: u32 = 200;
const CAP_UNFINISHED: isize = -1;
const CAP_POSITION: isize = -2;
const L_ESC: u8 = b'%';

/// Pointers are into NUL-terminated Lua strings, which the matcher reads one past their end as the C code does.
struct MatchState {
    src_init: *const u8,
    src_end: *const u8,
    l: *mut ffi::lua_State,
    level: usize,
    depth: u32,
    /// Only entries below `level` are initialized.
    capture: [MaybeUninit<(*const u8, isize)>; MAXCAPTURES],
    meter: Meter,
}

impl MatchState {
    unsafe fn new(l: *mut ffi::lua_State, s: *const u8, len: usize, prepaid: f64) -> MatchState {
        MatchState {
            src_init: s,
            src_end: unsafe { s.add(len) },
            l,
            level: 0,
            depth: 0,
            capture: [const { MaybeUninit::uninit() }; MAXCAPTURES],
            meter: Meter {
                l,
                used: 0.0,
                paid: prepaid,
            },
        }
    }

    #[inline(always)]
    fn cap(&self, i: usize) -> (*const u8, isize) {
        unsafe { self.capture[i].assume_init() }
    }

    #[inline(always)]
    fn set_len(&mut self, i: usize, len: isize) {
        let (init, _) = self.cap(i);
        self.capture[i].write((init, len));
    }

    unsafe fn error(&self, msg: &CStr) -> ! {
        unsafe { caller_error(self.l, msg) }
    }
}

unsafe fn check_capture(ms: &MatchState, l: u8) -> usize {
    let l = l as isize - b'1' as isize;
    if l < 0 || l >= ms.level as isize || ms.cap(l as usize).1 == CAP_UNFINISHED {
        unsafe { ms.error(c"invalid capture index") }
    }
    l as usize
}

unsafe fn capture_to_close(ms: &MatchState) -> usize {
    let mut level = ms.level;
    while level > 0 {
        level -= 1;
        if ms.cap(level).1 == CAP_UNFINISHED {
            return level;
        }
    }
    unsafe { ms.error(c"invalid pattern capture") }
}

unsafe fn classend(ms: &MatchState, mut p: *const u8) -> *const u8 {
    unsafe {
        let c = *p;
        p = p.add(1);
        match c {
            L_ESC => {
                if *p == 0 {
                    ms.error(c"malformed pattern (ends with '%')")
                }
                p.add(1)
            }
            b'[' => {
                if *p == b'^' {
                    p = p.add(1);
                }
                loop {
                    if *p == 0 {
                        ms.error(c"malformed pattern (missing ']')")
                    }
                    let c = *p;
                    p = p.add(1);
                    if c == L_ESC && *p != 0 {
                        p = p.add(1);
                    }
                    if *p == b']' {
                        break;
                    }
                }
                p.add(1)
            }
            _ => p,
        }
    }
}

unsafe fn matchbracketclass(c: u8, mut p: *const u8, ec: *const u8) -> bool {
    unsafe {
        let mut sig = true;
        if *p.add(1) == b'^' {
            sig = false;
            p = p.add(1);
        }
        loop {
            p = p.add(1);
            if p >= ec {
                break;
            }
            if *p == L_ESC {
                p = p.add(1);
                if match_class(c, *p) {
                    return sig;
                }
            } else if *p.add(1) == b'-' && p.add(2) < ec {
                p = p.add(2);
                if *p.sub(2) <= c && c <= *p {
                    return sig;
                }
            } else if *p == c {
                return sig;
            }
        }
        !sig
    }
}

#[inline(always)]
unsafe fn singlematch(c: u8, p: *const u8, ep: *const u8) -> bool {
    unsafe {
        match *p {
            b'.' => true,
            L_ESC => match_class(c, *p.add(1)),
            b'[' => matchbracketclass(c, p, ep.sub(1)),
            pc => pc == c,
        }
    }
}

unsafe fn matchbalance(ms: &mut MatchState, mut s: *const u8, p: *const u8) -> *const u8 {
    unsafe {
        if *p == 0 || *p.add(1) == 0 {
            ms.error(c"unbalanced pattern")
        }
        if *s != *p {
            return ptr::null();
        }
        let b = *p;
        let e = *p.add(1);
        let mut cont = 1;
        let start = s;
        loop {
            s = s.add(1);
            if s >= ms.src_end {
                break;
            }
            if *s == e {
                cont -= 1;
                if cont == 0 {
                    ms.meter.step(s.offset_from(start) as f64);
                    return s.add(1);
                }
            } else if *s == b {
                cont += 1;
            }
        }
        ms.meter.step(s.offset_from(start) as f64);
        ptr::null()
    }
}

unsafe fn max_expand(ms: &mut MatchState, s: *const u8, p: *const u8, ep: *const u8) -> *const u8 {
    unsafe {
        let avail = ms.src_end.offset_from(s) as usize;
        let mut i = 0usize;
        while i < avail && singlematch(*s.add(i), p, ep) {
            i += 1;
        }
        ms.meter.step(i as f64);
        loop {
            let res = do_match(ms, s.add(i), ep.add(1));
            if !res.is_null() {
                return res;
            }
            if i == 0 {
                return ptr::null();
            }
            i -= 1;
        }
    }
}

unsafe fn min_expand(ms: &mut MatchState, mut s: *const u8, p: *const u8, ep: *const u8) -> *const u8 {
    unsafe {
        loop {
            let res = do_match(ms, s, ep.add(1));
            if !res.is_null() {
                return res;
            }
            if s < ms.src_end && singlematch(*s, p, ep) {
                s = s.add(1);
            } else {
                return ptr::null();
            }
        }
    }
}

unsafe fn start_capture(ms: &mut MatchState, s: *const u8, p: *const u8, what: isize) -> *const u8 {
    unsafe {
        let level = ms.level;
        if level >= MAXCAPTURES {
            ms.error(c"too many captures")
        }
        ms.capture[level].write((s, what));
        ms.level = level + 1;
        let res = do_match(ms, s, p);
        if res.is_null() {
            ms.level -= 1;
        }
        res
    }
}

unsafe fn end_capture(ms: &mut MatchState, s: *const u8, p: *const u8) -> *const u8 {
    unsafe {
        let l = capture_to_close(ms);
        let len = s.offset_from(ms.cap(l).0);
        ms.set_len(l, len);
        let res = do_match(ms, s, p);
        if res.is_null() {
            ms.set_len(l, CAP_UNFINISHED);
        }
        res
    }
}

unsafe fn match_capture(ms: &mut MatchState, s: *const u8, l: u8) -> *const u8 {
    unsafe {
        let l = check_capture(ms, l);
        // A position capture's length is -2, which compares as a huge size.
        let len = ms.cap(l).1 as usize;
        if (ms.src_end.offset_from(s) as usize) >= len {
            ms.meter.step(len as f64);
            let a = std::slice::from_raw_parts(ms.cap(l).0, len);
            let b = std::slice::from_raw_parts(s, len);
            if a == b {
                return s.add(len);
            }
        }
        ptr::null()
    }
}

unsafe fn do_match(ms: &mut MatchState, mut s: *const u8, mut p: *const u8) -> *const u8 {
    unsafe {
        ms.depth += 1;
        if ms.depth > MAX_XLEVEL {
            ms.error(c"pattern too complex")
        }
        ms.meter.step(1.0);
        'init: loop {
            match *p {
                b'(' => {
                    s = if *p.add(1) == b')' {
                        start_capture(ms, s, p.add(2), CAP_POSITION)
                    } else {
                        start_capture(ms, s, p.add(1), CAP_UNFINISHED)
                    };
                    break 'init;
                }
                b')' => {
                    s = end_capture(ms, s, p.add(1));
                    break 'init;
                }
                0 => break 'init,
                b'$' if *p.add(1) == 0 => {
                    if s != ms.src_end {
                        s = ptr::null();
                    }
                    break 'init;
                }
                L_ESC if *p.add(1) == b'b' => {
                    s = matchbalance(ms, s, p.add(2));
                    if s.is_null() {
                        break 'init;
                    }
                    p = p.add(4);
                    continue 'init;
                }
                L_ESC if *p.add(1) == b'f' => {
                    p = p.add(2);
                    if *p != b'[' {
                        ms.error(c"missing '[' after '%f' in pattern")
                    }
                    let ep = classend(ms, p);
                    let previous = if s == ms.src_init { 0 } else { *s.sub(1) };
                    if matchbracketclass(previous, p, ep.sub(1)) || !matchbracketclass(*s, p, ep.sub(1)) {
                        s = ptr::null();
                        break 'init;
                    }
                    p = ep;
                    continue 'init;
                }
                L_ESC if CHAR_BITS[*p.add(1) as usize] & DIGIT != 0 => {
                    s = match_capture(ms, s, *p.add(1));
                    if s.is_null() {
                        break 'init;
                    }
                    p = p.add(2);
                    continue 'init;
                }
                _ => {
                    let ep = classend(ms, p);
                    let m = s < ms.src_end && singlematch(*s, p, ep);
                    match *ep {
                        b'?' => {
                            if m {
                                let res = do_match(ms, s.add(1), ep.add(1));
                                if !res.is_null() {
                                    s = res;
                                    break 'init;
                                }
                            }
                            p = ep.add(1);
                            continue 'init;
                        }
                        b'*' => {
                            s = max_expand(ms, s, p, ep);
                            break 'init;
                        }
                        b'+' => {
                            s = if m {
                                max_expand(ms, s.add(1), p, ep)
                            } else {
                                ptr::null()
                            };
                            break 'init;
                        }
                        b'-' => {
                            s = min_expand(ms, s, p, ep);
                            break 'init;
                        }
                        _ => {
                            if m {
                                s = s.add(1);
                                p = ep;
                                continue 'init;
                            }
                            s = ptr::null();
                            break 'init;
                        }
                    }
                }
            }
        }
        ms.depth -= 1;
        s
    }
}

unsafe fn push_onecapture(ms: &MatchState, i: usize, s: *const u8, e: *const u8) {
    unsafe {
        if i >= ms.level {
            if i == 0 {
                ffi::lua_pushlstring(ms.l, s as *const c_char, e.offset_from(s) as usize);
            } else {
                ms.error(c"invalid capture index")
            }
        } else {
            let (init, l) = ms.cap(i);
            if l == CAP_UNFINISHED {
                ms.error(c"unfinished capture")
            }
            if l == CAP_POSITION {
                ffi::lua_pushinteger(ms.l, (init.offset_from(ms.src_init) + 1) as ffi::lua_Integer);
            } else {
                ffi::lua_pushlstring(ms.l, init as *const c_char, l as usize);
            }
        }
    }
}

unsafe fn push_captures(ms: &mut MatchState, s: *const u8, e: *const u8) -> c_int {
    unsafe {
        let nlevels = if ms.level == 0 && !s.is_null() { 1 } else { ms.level };
        ffi::luaL_checkstack(ms.l, nlevels as c_int, c"too many captures".as_ptr());
        for i in 0..nlevels {
            push_onecapture(ms, i, s, e);
        }
        nlevels as c_int
    }
}

/// For a pattern whose first item can only match one byte (`Some(Ok(b))`) or one class (`Some(Err(p))`, the
/// item at `p`), what finds the next position a match can start at. Skipping the positions in between is exact:
/// there the matcher fails on the first item without reading the rest of the pattern.
unsafe fn first_item(p: *const u8) -> Option<Result<u8, *const u8>> {
    unsafe {
        let (item, next) = match *p {
            L_ESC => {
                let d = *p.add(1);
                if d == 0 || d == b'b' || d == b'f' || CHAR_BITS[d as usize] & DIGIT != 0 {
                    return None;
                }
                let class = d & 0xc0 == 0x40 && (MATCH_CLASS_MAP[(d & 0x1f) as usize] != 0 || d == b'z' || d == b'Z');
                (if class { Err(p) } else { Ok(d) }, p.add(2))
            }
            0 | b'(' | b')' | b'[' | b'.' => return None,
            b'$' if *p.add(1) == 0 => return None,
            c => (Ok(c), p.add(1)),
        };
        match *next {
            b'?' | b'*' | b'-' => None,
            _ => Some(item),
        }
    }
}

/// The first position in `[s, end)` where `probe` can match, or null; charges the bytes skipped.
#[inline(always)]
unsafe fn skip(meter: &mut Meter, s: *const u8, end: *const u8, probe: Result<u8, *const u8>) -> *const u8 {
    unsafe {
        if s < end
            && match probe {
                Ok(b) => *s == b,
                Err(p) => match_class(*s, *p.add(1)),
            }
        {
            return s;
        }
        skip_far(meter, s, end, probe)
    }
}

unsafe fn skip_far(meter: &mut Meter, s: *const u8, end: *const u8, probe: Result<u8, *const u8>) -> *const u8 {
    unsafe {
        let n = end.offset_from(s) as usize;
        let q = match probe {
            Ok(b) => memchr(s as *const c_void, b as c_int, n) as *const u8,
            Err(p) => {
                let cl = *p.add(1);
                let mut i = 0;
                while i < n && !match_class(*s.add(i), cl) {
                    i += 1;
                }
                if i < n { s.add(i) } else { ptr::null() }
            }
        };
        meter.step(if q.is_null() { n } else { q.offset_from(s) as usize } as f64);
        q
    }
}

unsafe fn arg_str(l: *mut ffi::lua_State, i: c_int) -> (*const u8, usize) {
    let mut len = 0;
    let s = unsafe { ffi::lua_tolstring(l, i, &mut len) } as *const u8;
    (s, len)
}

/// `find(s, p, start, isfind, prepaid)`: `string.find` (with `isfind`) or `string.match` for a pattern, from the
/// 0-based `start` already clamped to `[0, #s]`.
unsafe extern "C-unwind" fn find(l: *mut ffi::lua_State) -> c_int {
    unsafe {
        let (s, slen) = arg_str(l, 1);
        let (mut p, _) = arg_str(l, 2);
        let st = ffi::lua_tonumber(l, 3) as usize;
        let isfind = ffi::lua_toboolean(l, 4) != 0;
        let mut ms = MatchState::new(l, s, slen, ffi::lua_tonumber(l, 5));
        let mut sstr = s.add(st);
        let anchor = *p == b'^';
        if anchor {
            p = p.add(1);
        }
        let probe = if anchor { None } else { first_item(p) };
        loop {
            if let Some(probe) = probe {
                sstr = skip(&mut ms.meter, sstr, ms.src_end, probe);
                if sstr.is_null() {
                    break;
                }
            }
            ms.level = 0;
            ms.depth = 0;
            let e = do_match(&mut ms, sstr, p);
            if !e.is_null() {
                if isfind {
                    ffi::lua_pushinteger(l, (sstr.offset_from(s) + 1) as ffi::lua_Integer);
                    ffi::lua_pushinteger(l, e.offset_from(s) as ffi::lua_Integer);
                    return push_captures(&mut ms, ptr::null(), ptr::null()) + 2;
                }
                return push_captures(&mut ms, sstr, e);
            }
            if sstr >= ms.src_end || anchor {
                break;
            }
            sstr = sstr.add(1);
        }
        ffi::lua_pushnil(l);
        1
    }
}

/// A `gmatch` iterator's state. The subject and pattern are kept alive by the iterator, which passes them to
/// every call; Lua strings don't move.
struct GmatchState {
    s: *const u8,
    slen: usize,
    p: *const u8,
    probe: Option<Result<u8, *const u8>>,
    /// The 0-based position the next search starts from.
    pos: usize,
    /// Fuel charged and not yet used.
    credit: f64,
    /// `pos` and `credit` before the search in progress, restored when it fails with an error.
    attempt: (usize, f64),
    /// How many matches the next `gmatch_fill` looks for.
    batch: u32,
    /// Matches the last `gmatch_fill` stored, and the values each has.
    filled: u32,
    ncap: u32,
    /// The search after the stored matches raised an error, which `gmatch_step` must raise again.
    rerun: bool,
}

/// The largest batch `gmatch_fill` looks for.
const MAX_BATCH: u32 = 32;

/// `gmatch(s, p, prepaid)`: a new iterator state.
unsafe extern "C-unwind" fn gmatch(l: *mut ffi::lua_State) -> c_int {
    unsafe {
        let (s, slen) = arg_str(l, 1);
        let (p, _) = arg_str(l, 2);
        let credit = ffi::lua_tonumber(l, 3);
        let gs = ffi::lua_newuserdata(l, std::mem::size_of::<GmatchState>()) as *mut GmatchState;
        gs.write(GmatchState {
            s,
            slen,
            p,
            probe: first_item(p),
            pos: 0,
            credit,
            attempt: (0, credit),
            batch: MAX_BATCH,
            filled: 0,
            ncap: 1,
            rerun: false,
        });
        1
    }
}

/// Finds the iterator's next match and pushes its captures (returning how many), or returns `None` at the end.
unsafe fn gmatch_next(l: *mut ffi::lua_State, gs: &mut GmatchState) -> Option<c_int> {
    unsafe {
        gs.attempt = (gs.pos, gs.credit);
        let (s, p) = (gs.s, gs.p);
        let mut ms = MatchState::new(l, s, gs.slen, gs.credit);
        let mut src = s.add(gs.pos);
        while src <= ms.src_end {
            if let Some(probe) = gs.probe {
                src = skip(&mut ms.meter, src, ms.src_end, probe);
                if src.is_null() {
                    break;
                }
            }
            ms.level = 0;
            ms.depth = 0;
            let e = do_match(&mut ms, src, p);
            if !e.is_null() {
                gs.pos = e.offset_from(s) as usize + (e == src) as usize;
                gs.credit = (ms.meter.paid - ms.meter.used).max(0.0);
                return Some(push_captures(&mut ms, src, e));
            }
            src = src.add(1);
        }
        gs.pos = gs.slen + 1;
        gs.credit = (ms.meter.paid - ms.meter.used).max(0.0);
        None
    }
}

/// `gmatch_step(state, s, p)`: the iterator's next match, as `string.gmatch`'s iterator returns it.
unsafe extern "C-unwind" fn gmatch_step(l: *mut ffi::lua_State) -> c_int {
    unsafe {
        let gs = &mut *(ffi::lua_touserdata(l, 1) as *mut GmatchState);
        gmatch_next(l, gs).unwrap_or(0)
    }
}

/// `gmatch_batch(state, buf)`: stores up to `batch` next matches' values in `buf[1..]`, flattened.
unsafe extern "C-unwind" fn gmatch_batch(l: *mut ffi::lua_State) -> c_int {
    unsafe {
        let gs = &mut *(ffi::lua_touserdata(l, 1) as *mut GmatchState);
        let mut slot = 0;
        while gs.filled < gs.batch {
            let Some(n) = gmatch_next(l, gs) else { break };
            for k in (1..=n).rev() {
                ffi::lua_rawseti(l, 2, (slot + k) as ffi::lua_Integer);
            }
            slot += n;
            gs.ncap = n as u32;
            gs.filled += 1;
        }
        0
    }
}

/// `gmatch_fill(state, buf, gmatch_batch)`: runs `gmatch_batch` and returns how many matches it stored and
/// the values per match; -1 when the next search raises an error, which `gmatch_step` then raises in turn, so
/// that matches are returned and errors raised at the same iterations as LuaJIT's iterator does.
unsafe extern "C-unwind" fn gmatch_fill(l: *mut ffi::lua_State) -> c_int {
    unsafe {
        let gs = &mut *(ffi::lua_touserdata(l, 1) as *mut GmatchState);
        if gs.rerun {
            gs.rerun = false;
            ffi::lua_pushnumber(l, -1.0);
            return 1;
        }
        gs.filled = 0;
        ffi::lua_settop(l, 3);
        ffi::lua_insert(l, 1);
        if ffi::lua_pcall(l, 2, 0, 0) != 0 {
            (gs.pos, gs.credit) = gs.attempt;
            if gs.filled == 0 {
                ffi::lua_pushnumber(l, -1.0);
                return 1;
            }
            gs.rerun = true;
        }
        gs.batch = (gs.batch * 2).min(MAX_BATCH);
        ffi::lua_pushnumber(l, gs.filled as f64);
        ffi::lua_pushnumber(l, gs.ncap as f64);
        2
    }
}

unsafe fn add_s(ms: &mut MatchState, b: *mut ffi::luaL_Buffer, s: *const u8, e: *const u8) {
    unsafe {
        let (news, l) = arg_str(ms.l, 3);
        let mut i = 0;
        while i < l {
            let c = *news.add(i);
            if c != L_ESC {
                ffi::luaL_addchar(b, c as c_char);
            } else {
                i += 1;
                let d = *news.add(i);
                if CHAR_BITS[d as usize] & DIGIT == 0 {
                    ffi::luaL_addchar(b, d as c_char);
                } else if d == b'0' {
                    ffi::luaL_addlstring(b, s as *const c_char, e.offset_from(s) as usize);
                } else {
                    push_onecapture(ms, (d - b'1') as usize, s, e);
                    ffi::luaL_addvalue(b);
                }
            }
            i += 1;
        }
    }
}

unsafe fn add_value(ms: &mut MatchState, b: *mut ffi::luaL_Buffer, s: *const u8, e: *const u8) {
    unsafe {
        let l = ms.l;
        match ffi::lua_type(l, 3) {
            ffi::LUA_TNUMBER | ffi::LUA_TSTRING => {
                add_s(ms, b, s, e);
                return;
            }
            ffi::LUA_TFUNCTION => {
                ffi::lua_pushvalue(l, 3);
                let n = push_captures(ms, s, e);
                ffi::lua_call(l, n, 1);
            }
            _ => {
                push_onecapture(ms, 0, s, e);
                ffi::lua_gettable(l, 3);
            }
        }
        if ffi::lua_toboolean(l, -1) == 0 {
            ffi::lua_settop(l, -2);
            ffi::lua_pushlstring(l, s as *const c_char, e.offset_from(s) as usize);
        } else if ffi::lua_isstring(l, -1) == 0 {
            ffi::luaL_where(l, 1);
            ffi::lua_pushstring(l, c"invalid replacement value (a ".as_ptr());
            ffi::lua_pushstring(l, ffi::luaL_typename(l, -3));
            ffi::lua_pushstring(l, c")".as_ptr());
            ffi::lua_concat(l, 4);
            ffi::lua_error(l);
        }
        ffi::luaL_addvalue(b);
    }
}

/// `gsub(s, p, repl, max_s, prepaid)`: `string.gsub` with `repl` of a valid type and `max_s` already converted.
unsafe extern "C-unwind" fn gsub(l: *mut ffi::lua_State) -> c_int {
    unsafe {
        let (src0, srcl) = arg_str(l, 1);
        let (mut p, _) = arg_str(l, 2);
        let max_s = ffi::lua_tonumber(l, 4);
        let prepaid = ffi::lua_tonumber(l, 5);
        ffi::lua_settop(l, 3);
        let anchor = *p == b'^';
        if anchor {
            p = p.add(1);
        }
        // Only a byte is skipped to (with memchr): testing a class ahead of the matcher, which tests it again,
        // costs gsub more than it saves.
        let probe = if anchor {
            None
        } else {
            first_item(p).filter(|p| p.is_ok())
        };
        let mut n = 0.0;
        let mut ms = MatchState::new(l, src0, srcl, prepaid);
        // luaL_buffinit sets the fields; the buffer's bytes are written before they are read.
        let mut buf = MaybeUninit::<ffi::luaL_Buffer>::uninit();
        ffi::luaL_buffinit(l, buf.as_mut_ptr());
        let b = &mut *buf.as_mut_ptr();
        let mut src = src0;
        while n < max_s {
            if let Some(probe) = probe {
                let q = skip(&mut ms.meter, src, ms.src_end, probe);
                let to = if q.is_null() { ms.src_end } else { q };
                if to > src {
                    ffi::luaL_addlstring(b, src as *const c_char, to.offset_from(src) as usize);
                    src = to;
                }
            }
            ms.level = 0;
            ms.depth = 0;
            let e = do_match(&mut ms, src, p);
            if !e.is_null() {
                n += 1.0;
                add_value(&mut ms, b, src, e);
            }
            if !e.is_null() && e > src {
                src = e;
            } else if src < ms.src_end {
                ffi::luaL_addchar(b, *src as c_char);
                src = src.add(1);
            } else {
                break;
            }
            if anchor {
                break;
            }
        }
        ffi::luaL_addlstring(b, src as *const c_char, ms.src_end.offset_from(src) as usize);
        ffi::luaL_pushresult(b);
        // Copying the output is charged once it is known; one call's output is bounded by the memory cap.
        ms.meter.step(ffi::lua_objlen(l, -1) as f64);
        ffi::lua_pushnumber(l, n);
        2
    }
}

/// `plainfind(s, p, start, prepaid)`: the first occurrence of `p` in `s` at or after the 0-based `start`, as
/// `string.find` with `plain` returns it. memchr for `p`'s first byte and a compare at each hit, as LuaJIT does,
/// until the compares outweigh the bytes scanned; then Knuth-Morris-Pratt, so the work stays linear.
unsafe extern "C-unwind" fn plainfind(l: *mut ffi::lua_State) -> c_int {
    unsafe {
        let (s, slen) = arg_str(l, 1);
        let (p, plen) = arg_str(l, 2);
        let st = ffi::lua_tonumber(l, 3) as usize;
        let mut meter = Meter {
            l,
            used: 0.0,
            paid: ffi::lua_tonumber(l, 4),
        };
        let found = |q: usize| -> c_int {
            ffi::lua_pushinteger(l, (q + 1) as ffi::lua_Integer);
            ffi::lua_pushinteger(l, (q + plen) as ffi::lua_Integer);
            2
        };
        if plen > slen - st {
            ffi::lua_pushnil(l);
            return 1;
        }
        if plen == 0 {
            return found(st);
        }
        let hay = std::slice::from_raw_parts(s, slen);
        let pat = std::slice::from_raw_parts(p, plen);
        let last = slen - plen;
        let mut pos = st;
        let mut compared = 0usize;
        while pos <= last {
            let q = memchr(s.add(pos) as *const c_void, pat[0] as c_int, last + 1 - pos) as *const u8;
            if q.is_null() {
                meter.step((last + 1 - pos) as f64);
                ffi::lua_pushnil(l);
                return 1;
            }
            let q = q.offset_from(s) as usize;
            let mut k = 1;
            while k < plen && hay[q + k] == pat[k] {
                k += 1;
            }
            meter.step((q - pos + k) as f64);
            if k == plen {
                return found(q);
            }
            compared += k;
            pos = q + 1;
            if compared > 4 * (pos - st) + 64 {
                break;
            }
        }
        if pos > last {
            ffi::lua_pushnil(l);
            return 1;
        }
        // Failure links: links[j] is the longest proper border of pat[..=j].
        let links = std::slice::from_raw_parts_mut(
            ffi::lua_newuserdata(l, plen * std::mem::size_of::<u32>()) as *mut u32,
            plen,
        );
        links[0] = 0;
        let mut k = 0usize;
        for j in 1..plen {
            while k > 0 && pat[j] != pat[k] {
                k = links[k - 1] as usize;
            }
            if pat[j] == pat[k] {
                k += 1;
            }
            links[j] = k as u32;
        }
        meter.step(2.0 * plen as f64);
        let mut j = 0usize;
        let mut i = pos;
        let mut counted = i;
        while i < slen {
            let c = hay[i];
            while j > 0 && c != pat[j] {
                j = links[j - 1] as usize;
            }
            if c == pat[j] {
                j += 1;
            }
            i += 1;
            if j == plen {
                meter.step((i - counted) as f64);
                return found(i - plen);
            }
            if i - counted >= 4096 {
                meter.step((i - counted) as f64);
                counted = i;
            }
        }
        meter.step((i - counted) as f64);
        ffi::lua_pushnil(l);
        1
    }
}
