//! Rewrites Lua module source so CPU budgets hold while LuaJIT runs it with the JIT on.
//!
//! LuaJIT's debug hooks don't fire inside compiled traces, so budget checks are written into
//! the source before it is loaded. A check subtracts a cost (in tokens) from a counter held in
//! an upvalue and asks the host for more when the counter goes negative. Checks sit at:
//! - the entry of every function that can run again before it returns or that is reached other
//!   than by a direct call from known code: functions whose value escapes, local functions in a
//!   cycle of direct calls, and the chunk body. A local function used only as the callee of
//!   direct calls and in no such cycle gets no entry check; its cost is charged by its callers
//!   with the rest of the calling code;
//! - once before each numeric `for` whose trip count can be computed from its bounds, charging
//!   trips × body cost; counted loops nested inside it whose bounds are unchanged since the
//!   enclosing charge point fold into that one charge;
//! - once before each `while v < e` (or `<=`, `>`, `>=`) loop whose only change to `v` is an
//!   unconditional `v = v + k` in its body, charging the computed trips when `v` and `e` are
//!   numbers at entry and falling back to a check every pass otherwise;
//! - at the top of every other loop body;
//! - before every backward `goto`, charging the cost of the region the label is in.
//!
//! A call whose callee is expected (a local function, or a field or method name that functions
//! of this chunk are defined under) gives that callee a credit: the caller's charge includes
//! the callee's entry cost, the call stores it in `__k_x` just before the call (wrapping the
//! last argument in `__k_gv(credit, ...)`), and the callee's entry check charges only what the
//! credit doesn't cover and clears it. Credits are always prepaid, so a credit spent by a
//! different function (or never spent) only shifts or overcharges cost; callees on a cycle of
//! calls get none, so recursion is charged every round.
//!
//! The output is the input with text inserted: inserted text never contains a newline (except
//! after the prelude when the source starts with a line directive, which renumbers the lines
//! after it anyway) and no original byte is removed or moved, so LuaJIT numbers every original
//! token as it would in the original.
//!
//! Main mode output, loaded as a text chunk and called with `(refill)`, returns `get, set, body`:
//! `get()` reads the counter, `set(v)` writes it, and `body(...)` runs the original chunk with
//! `...` as given, returning its results. When a check drives the counter negative it calls
//! `refill(counter)` and stores the result. The cost may be `math.huge` (a loop that never
//! ends), so `refill` receives `-math.huge`; `refill` must raise unless it returns a value
//! >= 0, because code charged in advance runs without further checks.
//!
//! Nested mode output, called with `(tick)`, returns `body`; each check calls `tick(cost)`.
//!
//! [`instrument_with_library`] adds a fourth result `lib`, a function holding the library
//! source charging the same counter.
//!
//! The preludes read `math.floor`, `math.ceil`, `math.huge`, `tonumber`, `type`, `rawget`,
//! `getfenv` and `ipairs` from the chunk's environment when the chunk itself is called (before
//! the original code runs) and use only those captures afterwards. The environment at that
//! moment must hold the genuine functions.

use std::collections::HashMap;
use std::fmt;

/// Which loader contract the output follows; see the module documentation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Main,
    Nested,
}

#[derive(Clone, PartialEq, Eq)]
pub struct InstrumentError {
    /// 1-based line as LuaJIT numbers it in the source the error is in.
    pub line: u32,
    pub message: String,
    /// The error is in the library source of [`instrument_with_library`], not the module.
    pub in_library: bool,
}

impl fmt::Display for InstrumentError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let what = if self.in_library { "library line" } else { "line" };
        write!(f, "{what} {}: {}", self.line, self.message)
    }
}

impl fmt::Debug for InstrumentError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "InstrumentError {{ line: {}, message: {:?}, in_library: {} }}",
            self.line, self.message, self.in_library
        )
    }
}

impl std::error::Error for InstrumentError {}

type Res<T> = Result<T, InstrumentError>;

fn fail<T>(line: u32, message: impl Into<String>) -> Res<T> {
    Err(InstrumentError {
        line,
        message: message.into(),
        in_library: false,
    })
}

/// `__k_n(a, b, c)`: how many times `for i = a, b, c` runs. Bounds are coerced the way the
/// `for` statement coerces them (both use `lj_strscan_numberobj`); a bound the statement
/// would reject yields 0 and the statement raises its own error. A zero step loops forever
/// while the loop condition holds; LuaJIT takes the direction from the step's sign bit, so a
/// `-0` step runs while `a >= b` (the system binary's JIT disagrees with its interpreter
/// there, so `-0` is charged as unbounded in both directions). A NaN step runs the body at
/// most once. When the step is at most 2^-53 of the largest bound magnitude, `i + c` can
/// round back to `i` before the limit is reached, so the loop may never end.
///
/// `__k_m(n, w)`: `n * w` except that zero trips cost zero even when `w` is `math.huge`
/// (an unbounded inner loop of an outer loop that never runs), keeping costs free of NaN.
///
/// `__k_wh(v, e, k, strict, down, w)`: charges `w` per trip of `while v < e` (`<=` unless
/// `strict`; `>`/`>=` when `down`) stepping `v` by `k`, and returns `false, w`; returns
/// `true, w` without charging when `v` or `e` isn't a number, so the loop checks every pass.
///
/// `__k_p(x)`: a library charge, clamped so a negative, NaN or non-number cost charges 0.
fn helpers(mode: Mode) -> String {
    let charge = |x: &str| match mode {
        Mode::Main => format!("__k_c = __k_c - {x} if __k_c < 0 then __k_c = __k_r(__k_c) end"),
        Mode::Nested => format!("__k_t({x})"),
    };
    format!(
        "local __k_floor, __k_ceil, __k_huge, __k_tonumber, __k_type, __k_rawget, __k_getfenv, \
         __k_ipairs = math.floor, math.ceil, math.huge, tonumber, type, rawget, getfenv, ipairs; \
         local function __k_n(a, b, c) a, b, c = __k_tonumber(a), __k_tonumber(b), __k_tonumber(c) \
         if not (a and b and c) then return 0 end local d \
         if c > 0 then if not (a <= b) then return 0 end d = b - a \
         elseif c < 0 then if not (a >= b) then return 0 end d = a - b c = -c \
         elseif c == 0 then if a <= b or (1 / c < 0 and a >= b) then return __k_huge end return 0 \
         else if a <= b or a >= b then return 1 end return 0 end \
         if a < 0 then a = -a end if b < 0 then b = -b end if b > a then a = b end \
         if c <= a * 0x1p-53 then return __k_huge end return __k_floor(d / c) + 1 end; \
         local function __k_m(n, w) if n == 0 then return 0 end return n * w end; \
         local function __k_wh(v, e, k, s, dn, w) \
         if __k_type(v) ~= \"number\" or __k_type(e) ~= \"number\" then return true, w end \
         if dn then v, e = -v, -e end local n = 0 \
         if v < e or (not s and v == e) then local m, me = v < 0 and -v or v, e < 0 and -e or e \
         if me > m then m = me end if k <= m * 0x1p-53 then n = __k_huge \
         elseif s then n = __k_ceil((e - v) / k) else n = __k_floor((e - v) / k) + 1 end \
         if n < 1 then n = 1 end end {} return false, w end; \
         local function __k_p(x) if __k_type(x) == \"number\" and x > 0 then return x end \
         return 0 end; local __k_x = 0; local function __k_g0(c) __k_x = c end; \
         local function __k_gv(c, ...) __k_x = c return ... end; ",
        charge("__k_m(n, w)")
    )
}

fn prelude(mode: Mode) -> String {
    let helpers = helpers(mode);
    match mode {
        Mode::Main => format!(
            "local __k_c, __k_r = 0, ...; {helpers}return function() return __k_c end, \
             function(v) __k_c = v end, function(...)"
        ),
        Mode::Nested => format!("local __k_t = ...; {helpers}return function(...)"),
    }
}

/// A statement charging `expr`. Leading and trailing spaces keep it from merging with
/// neighbouring tokens; the nested form ends in `;` so a following `(` can't continue the call.
fn check(mode: Mode, expr: &str, atomic: bool) -> String {
    let e = if atomic { expr.to_string() } else { format!("({expr})") };
    match mode {
        Mode::Main => format!(" __k_c=__k_c-{e} if __k_c<0 then __k_c=__k_r(__k_c) end "),
        Mode::Nested => format!(" __k_t({expr}); "),
    }
}

pub fn instrument(source: &str, mode: Mode) -> Result<String, InstrumentError> {
    let module = Unit::analyze(source, mode, false)?;
    let mut out = String::with_capacity(source.len() + 2048);
    out.push_str(&prelude(mode));
    module.emit(source, &mut out);
    Ok(out)
}

/// Main mode with a library: the chunk, called with `(refill)`, returns `get, set, body, lib`.
/// `lib` is a function holding `library`, instrumented and charging the same counter as `body`.
/// The library follows the module in the chunk, so the module's lines are numbered as in
/// [`instrument`]; a line directive before the library gives it chunk name `library` and
/// numbers its lines from 1. In the library only, `__k_entry(expr)` as the first statement of
/// a function body replaces that function's entry check with one charge of its entry cost plus
/// `expr`; `__k_entry(false)` removes the entry check (accepted only for bodies that can't run
/// Lua code they don't contain; see `check_no_entry`); and the statement `__k_charge(expr)` charges `expr` (in both, a negative, NaN or
/// non-number cost charges nothing).
pub fn instrument_with_library(module: &str, library: &str) -> Result<String, InstrumentError> {
    let m = Unit::analyze(module, Mode::Main, false)?;
    let library = library.strip_prefix('\u{feff}').unwrap_or(library);
    let l = Unit::analyze(library, Mode::Main, true).map_err(|e| InstrumentError { in_library: true, ..e })?;
    let mut out = String::with_capacity(module.len() + library.len() + 4096);
    out.push_str(&prelude(Mode::Main));
    m.emit(module, &mut out);
    out.push_str(", function(...)");
    out.push_str(&l.main_check);
    out.push_str("\n#1 \"=library\"\n");
    l.emit_after_check(library, &mut out);
    Ok(out)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Lead {
    None,
    Shebang,
    /// The source starts with a line directive, which must stay at the start of a line.
    Directive,
}

/// (byte offset, bytes replaced, text).
type Edit = (usize, usize, String);

/// One source, analysed: the check for its top level and the edits to its text.
struct Unit {
    code_start: usize,
    lead: Lead,
    main_check: String,
    /// Sorted by offset.
    edits: Vec<Edit>,
}

impl Unit {
    fn analyze(source: &str, mode: Mode, lib: bool) -> Res<Unit> {
        let s = source.as_bytes();
        // LuaJIT skips a UTF-8 BOM only as the very first bytes, so the prelude goes after it.
        let code_start = if s.starts_with(b"\xEF\xBB\xBF") { 3 } else { 0 };
        if s.get(code_start) == Some(&0x1b) {
            return fail(1, "precompiled bytecode is not accepted");
        }
        let mut lexer = Lexer {
            s,
            i: code_start,
            line: 1,
            toks: Vec::new(),
            lib,
        };
        let lead = if s[code_start..].starts_with(b"#!") {
            while lexer.peek(0).is_some_and(|c| c != b'\n' && c != b'\r') {
                lexer.i += 1;
            }
            Lead::Shebang
        } else if lexer.directives()? {
            Lead::Directive
        } else {
            Lead::None
        };
        let toks = lexer.run()?;
        let mut parser = Parser::new(source, toks, lib);
        parser.chunk(code_start)?;
        let (main_check, edits) = parser.plan(mode)?;
        Ok(Unit {
            code_start,
            lead,
            main_check,
            edits,
        })
    }

    /// Appends the source with its edits, the top-level check first, closing the body function.
    fn emit(&self, source: &str, out: &mut String) {
        out.push_str(&self.main_check);
        if self.lead == Lead::Directive {
            out.push('\n');
        }
        self.emit_after_check(source, out);
    }

    fn emit_after_check(&self, source: &str, out: &mut String) {
        // The original BOM can't follow the prelude; it carries no tokens, so it is dropped.
        if self.lead == Lead::Shebang {
            // The shebang line is no longer first, so it is commented out instead of skipped.
            out.push_str("--");
        }
        let mut last = self.code_start;
        for (pos, len, text) in &self.edits {
            out.push_str(&source[last..*pos]);
            out.push_str(text);
            last = pos + len;
        }
        out.push_str(&source[last..]);
        // On its own line so a trailing `--` comment can't swallow it.
        out.push_str("\nend");
    }
}

// -- Lexer ---------------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum T {
    And,
    Break,
    Do,
    Else,
    Elseif,
    End,
    False,
    For,
    Function,
    If,
    In,
    Local,
    Nil,
    Not,
    Or,
    Repeat,
    Return,
    Then,
    True,
    Until,
    While,
    Name,
    Number,
    Str,
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
    Caret,
    Hash,
    Amp,
    Pipe,
    Tilde,
    Shl,
    Shr,
    Sar,
    AndAnd,
    OrOr,
    Bang,
    Question,
    Nav,
    Coal,
    Arrow,
    Eq,
    Ne,
    NeBang,
    Le,
    Ge,
    Lt,
    Gt,
    Assign,
    LParen,
    RParen,
    LBrace,
    RBrace,
    LBracket,
    RBracket,
    Semi,
    Colon,
    DColon,
    Comma,
    Dot,
    Concat,
    Dots,
    Eof,
}

/// Hard keywords only: `goto`, `continue` and `const` are soft keywords and lex as names, as
/// in LuaJIT.
fn keyword(w: &[u8]) -> Option<T> {
    Some(match w {
        b"and" => T::And,
        b"break" => T::Break,
        b"do" => T::Do,
        b"else" => T::Else,
        b"elseif" => T::Elseif,
        b"end" => T::End,
        b"false" => T::False,
        b"for" => T::For,
        b"function" => T::Function,
        b"if" => T::If,
        b"in" => T::In,
        b"local" => T::Local,
        b"nil" => T::Nil,
        b"not" => T::Not,
        b"or" => T::Or,
        b"repeat" => T::Repeat,
        b"return" => T::Return,
        b"then" => T::Then,
        b"true" => T::True,
        b"until" => T::Until,
        b"while" => T::While,
        _ => return None,
    })
}

#[derive(Clone, Copy)]
struct Tok {
    t: T,
    /// Byte range in the source.
    start: usize,
    end: usize,
    line: u32,
    end_line: u32,
}

/// LuaJIT's identifier class: ASCII alphanumerics, `_`, and every byte >= 0x80.
fn is_ident(c: u8) -> bool {
    c.is_ascii_alphanumeric() || c == b'_' || c >= 0x80
}

/// `LJ_MAX_LINE`.
const MAX_LINE: u32 = 0x7fff_ff00;

struct Lexer<'a> {
    s: &'a [u8],
    i: usize,
    line: u32,
    toks: Vec<Tok>,
    /// Library source: the names `__k_charge` and `__k_entry` are allowed.
    lib: bool,
}

impl Lexer<'_> {
    fn peek(&self, k: usize) -> Option<u8> {
        self.s.get(self.i + k).copied()
    }

    fn fail<X>(&self, msg: impl Into<String>) -> Res<X> {
        fail(self.line, msg)
    }

    /// At `\n` or `\r`; `\r\n` and `\n\r` count as one line break, as in LuaJIT.
    fn newline(&mut self) {
        let c = self.s[self.i];
        self.i += 1;
        if let Some(d) = self.peek(0)
            && (d == b'\n' || d == b'\r')
            && d != c
        {
            self.i += 1;
        }
        self.line += 1;
    }

    fn push(&mut self, t: T, start: usize, line: u32) {
        self.toks.push(Tok {
            t,
            start,
            end: self.i,
            line,
            end_line: self.line,
        });
    }

    /// At the start of a line: consumes line directives (`#<line> ["name"]`), as LuaJIT's
    /// `lex_linedir` does. Returns whether there was one; a `#` that isn't one stays.
    fn directives(&mut self) -> Res<bool> {
        let mut any = false;
        while self.peek(0) == Some(b'#') {
            let mut j = self.i + 1;
            while matches!(self.s.get(j), Some(b' ' | b'\t')) {
                j += 1;
            }
            if !self.s.get(j).is_some_and(u8::is_ascii_digit) {
                break;
            }
            let mut line: u32 = 0;
            while let Some(&c) = self.s.get(j)
                && c.is_ascii_digit()
            {
                if line >= (MAX_LINE - 9) / 10 {
                    return self.fail("line directive number too large");
                }
                line = line * 10 + u32::from(c - b'0');
                j += 1;
            }
            while matches!(self.s.get(j), Some(b' ' | b'\t')) {
                j += 1;
            }
            if self.s.get(j) == Some(&b'"') {
                self.i = j;
                let before = self.line;
                self.string(b'"')?;
                if self.line != before {
                    return self.fail("malformed line directive");
                }
                j = self.i;
                while matches!(self.s.get(j), Some(b' ' | b'\t')) {
                    j += 1;
                }
            }
            self.i = j;
            match self.peek(0) {
                Some(b'\n' | b'\r') => self.newline(),
                None => {}
                Some(_) => return self.fail("malformed line directive"),
            }
            self.line = line;
            any = true;
        }
        Ok(any)
    }

    fn run(mut self) -> Res<Vec<Tok>> {
        loop {
            let start = self.i;
            let line = self.line;
            let Some(c) = self.peek(0) else {
                self.push(T::Eof, start, line);
                return Ok(self.toks);
            };
            let t = match c {
                b'\n' | b'\r' => {
                    self.newline();
                    self.directives()?;
                    continue;
                }
                b' ' | b'\t' | 0x0b | 0x0c => {
                    self.i += 1;
                    continue;
                }
                b'0'..=b'9' => {
                    self.number(start)?;
                    T::Number
                }
                _ if is_ident(c) => {
                    while self.peek(0).is_some_and(is_ident) {
                        self.i += 1;
                    }
                    let w = &self.s[start..self.i];
                    match keyword(w) {
                        Some(k) => k,
                        None if w.starts_with(b"__k_") && !(self.lib && (w == b"__k_charge" || w == b"__k_entry")) => {
                            return self.fail(format!(
                                "identifier '{}' uses the reserved prefix __k_",
                                String::from_utf8_lossy(w)
                            ));
                        }
                        None => T::Name,
                    }
                }
                b'-' => match self.peek(1) {
                    Some(b'-') => {
                        self.i += 2;
                        if let (_, Some(level)) = self.long_open() {
                            self.long_body(level, true)?;
                        } else {
                            while self.peek(0).is_some_and(|d| d != b'\n' && d != b'\r') {
                                self.i += 1;
                            }
                        }
                        continue;
                    }
                    Some(b'>') => self.take(2, T::Arrow),
                    _ => self.take(1, T::Minus),
                },
                b'[' => match self.long_open() {
                    (_, Some(level)) => {
                        self.long_body(level, false)?;
                        T::Str
                    }
                    (0, None) => self.take(1, T::LBracket),
                    _ => return self.fail("invalid long string delimiter"),
                },
                b'"' | b'\'' => {
                    self.string(c)?;
                    T::Str
                }
                b'.' => {
                    if self.peek(1) == Some(b'.') {
                        if self.peek(2) == Some(b'.') {
                            self.take(3, T::Dots)
                        } else {
                            self.take(2, T::Concat)
                        }
                    } else if self.peek(1).is_some_and(|d| d.is_ascii_digit()) {
                        self.i += 1;
                        self.number(start)?;
                        T::Number
                    } else {
                        self.take(1, T::Dot)
                    }
                }
                b'=' => self.pair(b'=', T::Eq, T::Assign),
                b'<' => match self.peek(1) {
                    Some(b'=') => self.take(2, T::Le),
                    Some(b'<') => self.take(2, T::Shl),
                    _ => self.take(1, T::Lt),
                },
                b'>' => match self.peek(1) {
                    Some(b'=') => self.take(2, T::Ge),
                    Some(b'>') => self.take(2, T::Shr),
                    _ => self.take(1, T::Gt),
                },
                b'~' => match (self.peek(1), self.peek(2)) {
                    (Some(b'='), _) => self.take(2, T::Ne),
                    (Some(b'>'), Some(b'>')) => self.take(3, T::Sar),
                    (Some(b'>'), _) => return self.fail("unexpected symbol near '~'"),
                    _ => self.take(1, T::Tilde),
                },
                b'!' => self.pair(b'=', T::NeBang, T::Bang),
                b':' => self.pair(b':', T::DColon, T::Colon),
                b'?' => match self.peek(1) {
                    Some(b'.') => self.take(2, T::Nav),
                    Some(b'?') => self.take(2, T::Coal),
                    _ => self.take(1, T::Question),
                },
                b'&' => self.pair(b'&', T::AndAnd, T::Amp),
                b'|' => self.pair(b'|', T::OrOr, T::Pipe),
                _ => {
                    let t = match c {
                        b'+' => T::Plus,
                        b'*' => T::Star,
                        b'/' => T::Slash,
                        b'%' => T::Percent,
                        b'^' => T::Caret,
                        b'#' => T::Hash,
                        b'(' => T::LParen,
                        b')' => T::RParen,
                        b'{' => T::LBrace,
                        b'}' => T::RBrace,
                        b']' => T::RBracket,
                        b';' => T::Semi,
                        b',' => T::Comma,
                        _ if c.is_ascii_graphic() => {
                            return self.fail(format!("unexpected symbol near '{}'", c as char));
                        }
                        _ => return self.fail(format!("unexpected symbol near char({c})")),
                    };
                    self.take(1, t)
                }
            };
            self.push(t, start, line);
        }
    }

    fn take(&mut self, n: usize, t: T) -> T {
        self.i += n;
        t
    }

    /// `second` after the current char gives `two` (both consumed), otherwise `one`.
    fn pair(&mut self, second: u8, two: T, one: T) -> T {
        if self.peek(1) == Some(second) {
            self.take(2, two)
        } else {
            self.take(1, one)
        }
    }

    /// At `[`: the number of `=` after it, and the level if `[=*[` opens a long bracket
    /// (then consumed).
    fn long_open(&mut self) -> (usize, Option<usize>) {
        if self.peek(0) != Some(b'[') {
            return (0, None);
        }
        let mut j = self.i + 1;
        while self.s.get(j) == Some(&b'=') {
            j += 1;
        }
        let level = j - self.i - 1;
        if self.s.get(j) == Some(&b'[') {
            self.i = j + 1;
            (level, Some(level))
        } else {
            (level, None)
        }
    }

    fn long_body(&mut self, level: usize, comment: bool) -> Res<()> {
        loop {
            match self.peek(0) {
                None => {
                    return self.fail(if comment {
                        "unfinished long comment"
                    } else {
                        "unfinished long string"
                    });
                }
                Some(b']') => {
                    let mut j = self.i + 1;
                    while self.s.get(j) == Some(&b'=') {
                        j += 1;
                    }
                    if self.s.get(j) == Some(&b']') && j - self.i - 1 == level {
                        self.i = j + 1;
                        return Ok(());
                    }
                    self.i = j;
                }
                Some(b'\n' | b'\r') => self.newline(),
                Some(_) => self.i += 1,
            }
        }
    }

    fn string(&mut self, delim: u8) -> Res<()> {
        self.i += 1;
        loop {
            match self.peek(0) {
                None | Some(b'\n' | b'\r') => return self.fail("unfinished string"),
                Some(c) if c == delim => {
                    self.i += 1;
                    return Ok(());
                }
                Some(b'\\') => {
                    self.i += 1;
                    self.escape()?;
                }
                Some(_) => self.i += 1,
            }
        }
    }

    /// After a backslash; the escapes LuaJIT accepts.
    fn escape(&mut self) -> Res<()> {
        let bad = |l: &Self| l.fail("invalid escape sequence");
        let Some(c) = self.peek(0) else { return Ok(()) };
        match c {
            b'a' | b'b' | b'f' | b'n' | b'r' | b't' | b'v' | b'\\' | b'"' | b'\'' => self.i += 1,
            b'x' => {
                if !(1..=2).all(|k| self.peek(k).is_some_and(|d| d.is_ascii_hexdigit())) {
                    return bad(self);
                }
                self.i += 3;
            }
            b'u' => {
                if self.peek(1) != Some(b'{') {
                    return bad(self);
                }
                self.i += 2;
                let mut v: u32 = 0;
                loop {
                    let Some(d) = self.peek(0).and_then(|d| (d as char).to_digit(16)) else {
                        return bad(self);
                    };
                    v = (v << 4) | d;
                    if v >= 0x110000 {
                        return bad(self);
                    }
                    self.i += 1;
                    if self.peek(0) == Some(b'}') {
                        self.i += 1;
                        break;
                    }
                }
                if (0xd800..0xe000).contains(&v) {
                    return bad(self);
                }
            }
            b'z' => {
                self.i += 1;
                while let Some(d) = self.peek(0) {
                    match d {
                        b'\n' | b'\r' => self.newline(),
                        b' ' | b'\t' | 0x0b | 0x0c => self.i += 1,
                        _ => break,
                    }
                }
            }
            b'\n' | b'\r' => self.newline(),
            b'0'..=b'9' => {
                let mut v = 0u32;
                let mut k = 0;
                while k < 3 && self.peek(0).is_some_and(|d| d.is_ascii_digit()) {
                    v = v * 10 + u32::from(self.s[self.i] - b'0');
                    self.i += 1;
                    k += 1;
                }
                if v > 255 {
                    return bad(self);
                }
            }
            _ => return bad(self),
        }
        Ok(())
    }

    /// At the first digit; `start` is the token start (a preceding `.` included). Consumes
    /// the same characters as LuaJIT's `lex_number` (which drops `_` separators), then
    /// validates the text.
    fn number(&mut self, start: usize) -> Res<()> {
        let mut exp_letter = b'e';
        let mut last;
        if self.s[self.i] == b'0' {
            self.i += 1;
            while self.peek(0) == Some(b'_') {
                self.i += 1;
            }
            last = self.peek(0).unwrap_or(0);
            if last | 0x20 == b'x' {
                exp_letter = b'p';
            }
        } else {
            last = self.s[self.i];
        }
        while let Some(d) = self.peek(0) {
            if is_ident(d) || d == b'.' || ((d == b'-' || d == b'+') && last | 0x20 == exp_letter) {
                if d != b'_' {
                    last = d;
                }
                self.i += 1;
            } else {
                break;
            }
        }
        let text: Vec<u8> = self.s[start..self.i].iter().copied().filter(|&c| c != b'_').collect();
        if plain_number(&text) {
            return Ok(());
        }
        let lower = text.to_ascii_lowercase();
        for suffix in [&b"ull"[..], b"ll", b"i"] {
            if lower.ends_with(suffix) && plain_number(&text[..text.len() - suffix.len()]) {
                return self.fail("cdata literals are not part of the dialect");
            }
        }
        self.fail(format!(
            "malformed number near '{}'",
            String::from_utf8_lossy(&self.s[start..self.i])
        ))
    }
}

/// A numeric literal LuaJIT reads as a plain number: decimal, hexadecimal (optionally with a
/// fraction and binary exponent) or binary.
fn plain_number(t: &[u8]) -> bool {
    fn mantissa(t: &[u8], digit: fn(&u8) -> bool) -> (usize, usize) {
        let mut i = 0;
        let mut n = 0;
        while i < t.len() && digit(&t[i]) {
            i += 1;
            n += 1;
        }
        if i < t.len() && t[i] == b'.' {
            i += 1;
            while i < t.len() && digit(&t[i]) {
                i += 1;
                n += 1;
            }
        }
        (i, n)
    }
    fn exponent(t: &[u8], letter: u8) -> bool {
        if t.is_empty() {
            return true;
        }
        if t[0] | 0x20 != letter {
            return false;
        }
        let digits = match t.get(1) {
            Some(b'+' | b'-') => &t[2..],
            _ => &t[1..],
        };
        !digits.is_empty() && digits.iter().all(u8::is_ascii_digit)
    }
    if t.len() > 2 && t[0] == b'0' && t[1] | 0x20 == b'x' {
        let (i, n) = mantissa(&t[2..], u8::is_ascii_hexdigit);
        n > 0 && exponent(&t[2 + i..], b'p')
    } else if t.len() > 2 && t[0] == b'0' && t[1] | 0x20 == b'b' {
        t[2..].iter().all(|&c| c == b'0' || c == b'1')
    } else {
        let (i, n) = mantissa(t, u8::is_ascii_digit);
        n > 0 && exponent(&t[i..], b'e')
    }
}

// -- Parser --------------------------------------------------------------------------------

/// LuaJIT's limit on nested syntax levels (`LJ_MAX_XLEVEL`); also bounds recursion here.
const MAX_DEPTH: u32 = 200;

/// Expression flags of LuaJIT's parser (`EXPR_F_*`).
const NORES: u8 = 1;
const NOCOLON: u8 = 2;
const NONAV: u8 = 4;

struct Decl {
    /// Byte offset of the declaring name.
    pos: usize,
    assigned: bool,
    /// Used other than as the callee of a direct call or an assignment target.
    escapes: bool,
    /// The function declared by `local function` / `const function` with this name.
    func: Option<usize>,
    /// The function whose body declares it.
    home: usize,
    /// (function, byte offset of the target name) of every assignment to it.
    assign_sites: Vec<(usize, usize)>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum BoundKind {
    /// A numeric literal, possibly negated.
    Lit,
    Local(usize),
    /// `#` applied to a local.
    Len,
    Complex,
}

#[derive(Clone)]
struct Bound {
    /// The expression rebuilt from its tokens (no comments or line breaks).
    text: String,
    kind: BoundKind,
}

#[derive(PartialEq, Eq)]
enum LoopKind {
    Numeric,
    Generic,
    While,
    Repeat,
}

/// `v = v + k` (or `- k`, `+= k`, `-= k`) directly in a loop body.
struct Increment {
    decl: usize,
    down: bool,
    step: String,
    site: usize,
}

struct Loop {
    kind: LoopKind,
    /// Byte offset of the `for`/`while`/`repeat` keyword.
    stmt_pos: usize,
    /// Byte offset just after the loop statement.
    end_pos: usize,
    func: usize,
    bounds: Vec<Bound>,
    /// `while` condition `lhs op rhs` with simple operands.
    cond: Option<(Bound, T, Bound)>,
    increments: Vec<Increment>,
    body_block: usize,
    /// A `break` at this loop's level, or any `goto`/`return` in its body.
    exits_early: bool,
    /// A `continue` at this loop's level.
    continues: bool,
    body: usize,
}

enum Child {
    Func(usize),
    Loop(usize),
}

/// A function body or loop body: the unit whose straight cost is charged together.
struct Region {
    func: usize,
    tok_start: usize,
    tok_end: usize,
    /// Tokens inside regions nested directly in this one.
    excluded: usize,
    /// Tokens outside the region that run once per pass over it (a `while` condition).
    extra: usize,
    /// Functions and loops directly inside (not inside a nested region).
    children: Vec<Child>,
    /// Callee declarations of the direct calls directly inside.
    calls: Vec<usize>,
    /// Call sites outside the region that run once per pass over it (in a `while` condition).
    extra_sites: Vec<usize>,
    /// Byte offset where this region's check goes.
    insert: usize,
    /// Locals declared before this offset are in scope with their value wherever this
    /// region's charge is evaluated.
    frontier: usize,
}

struct Func {
    body: usize,
    decl: Option<usize>,
    /// Token index of the closing `end`.
    end_tok: usize,
    /// For a short function with an expression body, the byte offset after the expression.
    expr_end: Option<usize>,
    /// Library `__k_entry(cost)` as the first statement.
    entry: Option<Entry>,
    /// A function literal written directly in the chunk's outermost block and called where it
    /// is written: `(function(...) ... end)(...)`.
    called_at_top: bool,
}

#[derive(Clone, Copy)]
struct Entry {
    name_start: usize,
    name_end: usize,
    /// The offset after the closing `)`.
    close: usize,
    /// `__k_entry(false)`: no entry check at all.
    none: bool,
}

/// What a call site is expected to call.
#[derive(Clone, Copy)]
enum Callee<'a> {
    /// A local, by declaration and name.
    Local(usize, &'a str),
    /// A global or a field or method name.
    Name(&'a str),
}

/// Where a call site's argument list can take the credit wrapper.
#[derive(Clone, Copy)]
enum Wrap {
    /// `f()`: the offset after `(`.
    Empty(usize),
    /// The byte range of the last argument inside `( )`.
    Last(usize, usize),
    /// The byte range of a string or table argument written without parentheses.
    Bare(usize, usize),
}

struct Site<'a> {
    region: usize,
    callee: Callee<'a>,
    wrap: Wrap,
}

enum Suffixed {
    Name(Option<usize>),
    Index,
    Call,
    Other,
}

struct Goto<'a> {
    block: usize,
    label: &'a str,
    pos: usize,
}

struct Parser<'a> {
    src: &'a str,
    toks: Vec<Tok>,
    p: usize,
    depth: u32,
    lib: bool,
    decls: Vec<Decl>,
    scopes: Vec<Vec<(&'a str, usize)>>,
    regions: Vec<Region>,
    region_stack: Vec<usize>,
    loops: Vec<Loop>,
    /// Loops enclosing the current position within the current function.
    loop_stack: Vec<usize>,
    funcs: Vec<Func>,
    func_stack: Vec<usize>,
    /// Parent of each block within its function; `None` for a function's outermost block.
    block_parent: Vec<Option<usize>>,
    block_stack: Vec<usize>,
    /// (block, label) -> (byte offset of `::`, region).
    labels: HashMap<(usize, &'a str), (usize, usize)>,
    gotos: Vec<Goto<'a>>,
    /// Library `__k_charge(` name token ranges and the offset after the closing `)`.
    charges: Vec<(usize, usize, usize)>,
    sites: Vec<Site<'a>>,
    /// Declaration of each declaring name, by its byte offset.
    decl_at: HashMap<usize, usize>,
    /// Declaration each name token in an expression resolves to, by token index.
    resolved_at: HashMap<usize, usize>,
    /// Library `local raw = ...` in a function's outermost block.
    raws: Vec<usize>,
    /// Library locals `local name = raw.a[.b]` beside such a `raw`, naming a C function of
    /// `NOCHECK_CALLS`, with that path.
    captures: HashMap<usize, &'static str>,
    /// Library locals `local name = <numeric literal>` (possibly negated) in a function's
    /// outermost block.
    numeric: Vec<usize>,
    /// Functions defined under a name: function statements (last name component), table
    /// fields `name = function`, and `t.name = function`.
    named: Vec<(&'a str, usize)>,
}

fn is_block_end(t: T) -> bool {
    matches!(t, T::Else | T::Elseif | T::End | T::Until | T::Eof)
}

/// LuaJIT's binary operator priorities (left, right).
fn binop(t: T) -> Option<(u8, u8)> {
    Some(match t {
        T::Or | T::OrOr | T::Coal => (1, 1),
        T::And | T::AndAnd => (2, 2),
        T::Eq | T::Ne | T::NeBang | T::Lt | T::Le | T::Gt | T::Ge => (3, 3),
        T::Pipe => (4, 4),
        T::Tilde => (5, 5),
        T::Amp => (6, 6),
        T::Shl | T::Shr | T::Sar => (7, 7),
        T::Concat => (9, 8),
        T::Plus | T::Minus => (10, 10),
        T::Star | T::Slash | T::Percent => (11, 11),
        T::Caret => (14, 13),
        _ => return None,
    })
}

const UNARY_PRIORITY: u8 = 12;

impl<'a> Parser<'a> {
    fn new(src: &'a str, toks: Vec<Tok>, lib: bool) -> Self {
        Parser {
            src,
            toks,
            p: 0,
            depth: 0,
            lib,
            decls: Vec::new(),
            scopes: Vec::new(),
            regions: Vec::new(),
            region_stack: Vec::new(),
            loops: Vec::new(),
            loop_stack: Vec::new(),
            funcs: Vec::new(),
            func_stack: Vec::new(),
            block_parent: Vec::new(),
            block_stack: Vec::new(),
            labels: HashMap::new(),
            gotos: Vec::new(),
            charges: Vec::new(),
            sites: Vec::new(),
            decl_at: HashMap::new(),
            resolved_at: HashMap::new(),
            raws: Vec::new(),
            captures: HashMap::new(),
            numeric: Vec::new(),
            named: Vec::new(),
        }
    }

    fn t(&self) -> T {
        self.toks[self.p].t
    }

    fn tok(&self) -> Tok {
        self.toks[self.p]
    }

    fn peek_t(&self, k: usize) -> T {
        self.toks.get(self.p + k).map_or(T::Eof, |t| t.t)
    }

    fn text(&self, k: Tok) -> &'a str {
        &self.src[k.start..k.end]
    }

    fn is_name(&self, word: &str) -> bool {
        self.t() == T::Name && self.text(self.tok()) == word
    }

    fn advance(&mut self) -> Tok {
        let k = self.toks[self.p];
        if k.t != T::Eof {
            self.p += 1;
        }
        k
    }

    fn near(&self) -> String {
        let k = self.tok();
        if k.t == T::Eof {
            return "<eof>".into();
        }
        let text: String = self.text(k).chars().take(40).collect();
        format!("'{text}'")
    }

    fn error<X>(&self, msg: impl Into<String>) -> Res<X> {
        fail(self.tok().line, msg)
    }

    fn expect(&mut self, t: T, what: &str) -> Res<Tok> {
        if self.t() == t {
            Ok(self.advance())
        } else {
            self.error(format!("'{what}' expected near {}", self.near()))
        }
    }

    fn enter(&mut self) -> Res<()> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return self.error("chunk has too many syntax levels");
        }
        Ok(())
    }

    fn leave(&mut self) {
        self.depth -= 1;
    }

    fn cur_func(&self) -> usize {
        *self.func_stack.last().expect("a function is open")
    }

    fn cur_block(&self) -> usize {
        *self.block_stack.last().expect("a block is open")
    }

    fn open_block(&mut self, function_top: bool) {
        let parent = if function_top {
            None
        } else {
            self.block_stack.last().copied()
        };
        self.block_stack.push(self.block_parent.len());
        self.block_parent.push(parent);
        self.scopes.push(Vec::new());
    }

    fn close_block(&mut self) {
        self.block_stack.pop();
        self.scopes.pop();
    }

    fn declare(&mut self, name: &'a str, pos: usize) -> usize {
        let id = self.decls.len();
        self.decl_at.insert(pos, id);
        let home = self.cur_func();
        self.decls.push(Decl {
            pos,
            assigned: false,
            escapes: false,
            func: None,
            home,
            assign_sites: Vec::new(),
        });
        self.scopes.last_mut().expect("a block is open").push((name, id));
        id
    }

    fn resolve(&self, name: &str) -> Option<usize> {
        self.scopes
            .iter()
            .rev()
            .flat_map(|s| s.iter().rev())
            .find(|(n, _)| *n == name)
            .map(|&(_, id)| id)
    }

    fn assign(&mut self, d: usize, pos: usize) {
        let f = self.cur_func();
        let decl = &mut self.decls[d];
        decl.assigned = true;
        decl.assign_sites.push((f, pos));
    }

    fn current_region(&self) -> usize {
        *self.region_stack.last().expect("a region is open")
    }

    fn open_region(&mut self, insert: usize, frontier: usize) -> usize {
        let id = self.regions.len();
        self.regions.push(Region {
            func: self.func_stack.last().copied().unwrap_or(0),
            tok_start: self.p,
            tok_end: self.p,
            excluded: 0,
            extra: 0,
            children: Vec::new(),
            calls: Vec::new(),
            extra_sites: Vec::new(),
            insert,
            frontier,
        });
        self.region_stack.push(id);
        id
    }

    fn close_region(&mut self) {
        let id = self.region_stack.pop().expect("a region is open");
        let r = &mut self.regions[id];
        r.tok_end = self.p;
        let n = r.tok_end - r.tok_start;
        if let Some(&parent) = self.region_stack.last() {
            self.regions[parent].excluded += n;
        }
    }

    fn exit_all_loops(&mut self) {
        for &l in &self.loop_stack {
            self.loops[l].exits_early = true;
        }
    }

    fn chunk(&mut self, code_start: usize) -> Res<()> {
        self.funcs.push(Func {
            body: 0,
            decl: None,
            end_tok: 0,
            entry: None,
            expr_end: None,
            called_at_top: false,
        });
        self.func_stack.push(0);
        self.open_block(true);
        self.open_region(code_start, 0);
        self.block()?;
        if self.t() != T::Eof {
            return self.error(format!("'<eof>' expected near {}", self.near()));
        }
        self.close_region();
        self.close_block();
        Ok(())
    }

    /// LuaJIT's `parse_chunk`: statements until a block end or a statement that must be last.
    fn block(&mut self) -> Res<()> {
        while !is_block_end(self.t()) {
            let last = self.statement()?;
            while self.t() == T::Semi {
                self.advance();
            }
            if last {
                break;
            }
        }
        Ok(())
    }

    fn scoped_block(&mut self) -> Res<()> {
        self.open_block(false);
        self.block()?;
        self.close_block();
        Ok(())
    }

    /// Returns whether the statement must be the last in its block.
    fn statement(&mut self) -> Res<bool> {
        self.enter()?;
        let mut last = false;
        match self.t() {
            T::If => {
                self.advance();
                self.expr(0)?;
                self.expect(T::Then, "then")?;
                self.scoped_block()?;
                while self.t() == T::Elseif {
                    self.advance();
                    self.expr(0)?;
                    self.expect(T::Then, "then")?;
                    self.scoped_block()?;
                }
                if self.t() == T::Else {
                    self.advance();
                    self.scoped_block()?;
                }
                self.expect(T::End, "end")?;
            }
            T::While => self.while_statement()?,
            T::Do => {
                self.advance();
                self.scoped_block()?;
                self.expect(T::End, "end")?;
            }
            T::For => self.for_statement()?,
            T::Repeat => {
                let kw = self.advance();
                let l = self.begin_loop(LoopKind::Repeat, kw.start, kw.end, Vec::new());
                self.block()?;
                self.expect(T::Until, "until")?;
                self.expr(0)?;
                self.end_loop();
                self.loops[l].end_pos = self.toks[self.p - 1].end;
            }
            T::Function => {
                self.advance();
                let name = self.expect(T::Name, "<name>")?;
                let mut last = name;
                let mut plain = true;
                let mut method = false;
                while self.t() == T::Dot {
                    self.advance();
                    last = self.expect(T::Name, "<name>")?;
                    plain = false;
                }
                if self.t() == T::Colon {
                    self.advance();
                    last = self.expect(T::Name, "<name>")?;
                    plain = false;
                    method = true;
                }
                if let Some(d) = self.resolve(self.text(name)) {
                    if plain {
                        self.assign(d, name.start);
                    } else {
                        self.decls[d].escapes = true;
                    }
                }
                let f = self.func_body(None, method)?;
                self.named.push((self.text(last), f));
            }
            T::Local => self.local_statement()?,
            T::Name if self.is_name("const") && matches!(self.peek_t(1), T::Name | T::Function) => {
                self.local_statement()?
            }
            T::Return => {
                self.advance();
                self.exit_all_loops();
                if !(is_block_end(self.t()) || self.t() == T::Semi) {
                    self.explist()?;
                }
                last = true;
            }
            T::Break => {
                self.advance();
                if let Some(&l) = self.loop_stack.last() {
                    self.loops[l].exits_early = true;
                }
                last = true;
            }
            T::Name if self.is_name("continue") && (is_block_end(self.peek_t(1)) || self.peek_t(1) == T::Semi) => {
                self.advance();
                if let Some(&l) = self.loop_stack.last() {
                    self.loops[l].continues = true;
                }
                last = true;
            }
            T::Semi => {
                self.advance();
            }
            T::DColon => {
                let open = self.advance();
                let name = self.expect(T::Name, "<name>")?;
                self.expect(T::DColon, "::")?;
                let block = self.cur_block();
                let region = self.current_region();
                self.labels
                    .entry((block, self.text(name)))
                    .or_insert((open.start, region));
            }
            T::Name if self.is_name("goto") && self.peek_t(1) == T::Name => {
                let kw = self.advance();
                let label = self.advance();
                let block = self.cur_block();
                self.gotos.push(Goto {
                    block,
                    label: self.text(label),
                    pos: kw.start,
                });
                self.exit_all_loops();
            }
            T::Name if self.lib && self.is_name("__k_charge") => {
                let name = self.advance();
                if self.t() != T::LParen || self.tok().line != name.end_line {
                    return self.error("__k_charge must be called as `__k_charge(cost)`");
                }
                self.advance();
                self.expr(0)?;
                let close = self.expect(T::RParen, ")")?;
                self.charges.push((name.start, name.end, close.end));
            }
            T::Name if self.lib && self.is_name("__k_entry") => {
                let f = self.cur_func();
                let body = self.funcs[f].body;
                if f == 0 || self.current_region() != body || self.p != self.regions[body].tok_start {
                    return self.error("__k_entry must be the first statement of a function body");
                }
                let name = self.advance();
                if self.t() != T::LParen || self.tok().line != name.end_line {
                    return self.error("__k_entry must be called as `__k_entry(cost)`");
                }
                self.advance();
                let none = self.t() == T::False && self.peek_t(1) == T::RParen;
                self.expr(0)?;
                let close = self.expect(T::RParen, ")")?;
                self.funcs[f].entry = Some(Entry {
                    name_start: name.start,
                    name_end: name.end,
                    close: close.end,
                    none,
                });
            }
            _ => self.expr_statement()?,
        }
        self.leave();
        Ok(last)
    }

    fn local_statement(&mut self) -> Res<()> {
        self.advance();
        if self.t() == T::Function {
            self.advance();
            let name = self.expect(T::Name, "<name>")?;
            let d = self.declare(self.text(name), name.start);
            self.func_body(Some(d), false)?;
        } else {
            let mut names = vec![self.expect(T::Name, "<name>")?];
            while self.t() == T::Comma {
                self.advance();
                names.push(self.expect(T::Name, "<name>")?);
            }
            let rhs = self.p;
            if self.t() == T::Assign {
                self.advance();
                self.explist()?;
            }
            let at_top = self.block_parent[self.cur_block()].is_none();
            let capture = if self.lib && at_top && names.len() == 1 {
                self.raw_capture(rhs + 1)
            } else {
                None
            };
            let value = &self.toks[(rhs + 1).min(self.p)..self.p];
            let numeric = self.lib
                && at_top
                && names.len() == 1
                && (matches!(value, [n] if n.t == T::Number)
                    || matches!(value, [m, n] if m.t == T::Minus && n.t == T::Number));
            for n in names {
                let d = self.declare(self.text(n), n.start);
                if numeric {
                    self.numeric.push(d);
                }
                match capture {
                    Some(None) => self.raws.push(d),
                    Some(Some(path)) => {
                        self.captures.insert(d, path);
                    }
                    None => {}
                }
            }
        }
        Ok(())
    }

    /// For the expression from token `start` to the current position: `Some(None)` if it is
    /// `...`, `Some(Some(path))` if it is `raw.a` or `raw.a.b` naming one of `NOCHECK_CALLS`.
    fn raw_capture(&self, start: usize) -> Option<Option<&'static str>> {
        let toks = &self.toks[start.min(self.p)..self.p];
        if matches!(toks, [k] if k.t == T::Dots) {
            return Some(None);
        }
        let raw = self.resolve(self.text(*toks.first()?))?;
        if !self.raws.contains(&raw) || self.decls[raw].home != self.cur_func() {
            return None;
        }
        let names: Vec<&str> = match toks {
            [r, d, a] if d.t == T::Dot && a.t == T::Name => vec![self.text(*r), self.text(*a)],
            [r, d, a, e, b] if d.t == T::Dot && e.t == T::Dot && a.t == T::Name && b.t == T::Name => {
                vec![self.text(*r), self.text(*a), self.text(*b)]
            }
            _ => return None,
        };
        if toks[0].t != T::Name {
            return None;
        }
        let path = names[1..].join(".");
        NOCHECK_CALLS.iter().find(|&&(p, _)| p == path).map(|&(p, _)| Some(p))
    }

    fn while_statement(&mut self) -> Res<()> {
        let kw = self.advance();
        let parent = self.current_region();
        let (cond_start, calls_before, sites_before) = (self.p, self.regions[parent].calls.len(), self.sites.len());
        self.expr(0)?;
        let cond_calls = self.regions[parent].calls[calls_before..].to_vec();
        let cond_sites: Vec<usize> = (sites_before..self.sites.len()).collect();
        let cond = self.condition(cond_start, self.p);
        let cond_tokens = self.p - cond_start;
        let d = self.expect(T::Do, "do")?;
        let l = self.begin_loop(LoopKind::While, kw.start, d.end, Vec::new());
        let body = self.loops[l].body;
        self.regions[body].extra = cond_tokens;
        self.regions[body].calls.extend(cond_calls);
        self.regions[body].extra_sites = cond_sites;
        self.loops[l].cond = cond;
        self.block()?;
        self.end_loop_with(l, T::End, "end")
    }

    /// A `while` condition `a op b` whose operands are simple bounds.
    fn condition(&self, start: usize, end: usize) -> Option<(Bound, T, Bound)> {
        let toks = &self.toks[start..end];
        let i = toks.iter().position(|k| matches!(k.t, T::Lt | T::Le | T::Gt | T::Ge))?;
        let lhs = self.bound_of(&toks[..i]);
        let rhs = self.bound_of(&toks[i + 1..]);
        (lhs.kind != BoundKind::Complex && rhs.kind != BoundKind::Complex).then_some((lhs, toks[i].t, rhs))
    }

    fn for_statement(&mut self) -> Res<()> {
        let kw = self.advance();
        let first = self.expect(T::Name, "<name>")?;
        if self.t() == T::Assign {
            self.advance();
            let mut bounds = vec![self.bound()?];
            self.expect(T::Comma, ",")?;
            bounds.push(self.bound()?);
            if self.t() == T::Comma {
                self.advance();
                bounds.push(self.bound()?);
            }
            let d = self.expect(T::Do, "do")?;
            let l = self.begin_loop(LoopKind::Numeric, kw.start, d.end, bounds);
            self.declare(self.text(first), first.start);
            self.block()?;
            self.end_loop_with(l, T::End, "end")?;
        } else {
            let mut names = vec![first];
            while self.t() == T::Comma {
                self.advance();
                names.push(self.expect(T::Name, "<name>")?);
            }
            if self.t() != T::In {
                return self.error(format!("'=' or 'in' expected near {}", self.near()));
            }
            self.advance();
            self.explist()?;
            let d = self.expect(T::Do, "do")?;
            let l = self.begin_loop(LoopKind::Generic, kw.start, d.end, Vec::new());
            for n in names {
                self.declare(self.text(n), n.start);
            }
            self.block()?;
            self.end_loop_with(l, T::End, "end")?;
        }
        Ok(())
    }

    fn bound(&mut self) -> Res<Bound> {
        let s = self.p;
        self.expr(0)?;
        Ok(self.bound_of(&self.toks[s..self.p]))
    }

    fn bound_of(&self, toks: &[Tok]) -> Bound {
        let text = |k: &Tok| self.text(*k);
        match toks {
            [n] if n.t == T::Number => Bound {
                text: text(n).into(),
                kind: BoundKind::Lit,
            },
            [m, n] if m.t == T::Minus && n.t == T::Number => Bound {
                text: format!("-{}", text(n)),
                kind: BoundKind::Lit,
            },
            [n] if n.t == T::Name => Bound {
                text: text(n).into(),
                kind: self.resolve(text(n)).map_or(BoundKind::Complex, BoundKind::Local),
            },
            [h, n] if h.t == T::Hash && n.t == T::Name => Bound {
                text: format!("#{}", text(n)),
                kind: if self.resolve(text(n)).is_some() {
                    BoundKind::Len
                } else {
                    BoundKind::Complex
                },
            },
            _ => Bound {
                text: String::new(),
                kind: BoundKind::Complex,
            },
        }
    }

    /// Opens the loop body region and its block.
    fn begin_loop(&mut self, kind: LoopKind, stmt_pos: usize, insert: usize, bounds: Vec<Bound>) -> usize {
        let parent = self.current_region();
        let body = self.open_region(insert, stmt_pos);
        self.open_block(false);
        let id = self.loops.len();
        self.loops.push(Loop {
            kind,
            stmt_pos,
            end_pos: 0,
            func: self.cur_func(),
            bounds,
            cond: None,
            increments: Vec::new(),
            body_block: self.cur_block(),
            exits_early: false,
            continues: false,
            body,
        });
        self.regions[parent].children.push(Child::Loop(id));
        self.loop_stack.push(id);
        id
    }

    /// Closes the loop body (before its `end`, or after a `repeat` condition).
    fn end_loop(&mut self) {
        self.loop_stack.pop();
        self.close_block();
        self.close_region();
    }

    fn end_loop_with(&mut self, l: usize, closer: T, what: &str) -> Res<()> {
        self.end_loop();
        let end = self.expect(closer, what)?;
        self.loops[l].end_pos = end.end;
        Ok(())
    }

    fn params(&mut self, close: T, close_text: &str) -> Res<()> {
        if self.t() != close {
            loop {
                match self.t() {
                    T::Name => {
                        let k = self.advance();
                        self.declare(self.text(k), k.start);
                    }
                    T::Dots => {
                        self.advance();
                        break;
                    }
                    _ => return self.error(format!("<name> expected near {}", self.near())),
                }
                if self.t() != T::Comma {
                    break;
                }
                self.advance();
            }
        }
        self.expect(close, close_text)?;
        Ok(())
    }

    fn func_body(&mut self, decl: Option<usize>, method: bool) -> Res<usize> {
        self.enter()?;
        let lp = self.expect(T::LParen, "(")?;
        let outer_loops = std::mem::take(&mut self.loop_stack);
        let id = self.funcs.len();
        self.funcs.push(Func {
            body: 0,
            decl,
            end_tok: 0,
            entry: None,
            expr_end: None,
            called_at_top: false,
        });
        self.func_stack.push(id);
        self.open_block(true);
        if method {
            self.declare("self", lp.start);
        }
        self.params(T::RParen, ")")?;
        if let Some(d) = decl {
            self.decls[d].func = Some(id);
        }
        let rp = self.toks[self.p - 1];
        let parent = self.current_region();
        let body = self.open_region(rp.end, rp.end);
        self.funcs[id].body = body;
        self.regions[parent].children.push(Child::Func(id));
        self.block()?;
        self.close_region();
        self.expect(T::End, "end")?;
        self.funcs[id].end_tok = self.p - 1;
        self.close_block();
        self.func_stack.pop();
        self.loop_stack = outer_loops;
        self.leave();
        Ok(id)
    }

    /// The function literal `function ... end` spanning the tokens from `start` to the
    /// current position, if that is what they are.
    fn literal_func(&self, start: usize, first_new: usize) -> Option<usize> {
        (self.toks[start].t == T::Function
            && first_new < self.funcs.len()
            && self.funcs[first_new].end_tok == self.p - 1)
            .then_some(first_new)
    }

    /// `|params| -> body`, `|| -> body` or (with `name`) `name -> body`, where body is
    /// `do block end` or one expression parsed with the enclosing expression's flags.
    fn short_func(&mut self, name: Option<Tok>, flags: u8) -> Res<()> {
        self.enter()?;
        let outer_loops = std::mem::take(&mut self.loop_stack);
        let id = self.funcs.len();
        self.funcs.push(Func {
            body: 0,
            decl: None,
            end_tok: 0,
            entry: None,
            expr_end: None,
            called_at_top: false,
        });
        self.func_stack.push(id);
        self.open_block(true);
        if let Some(n) = name {
            self.declare(self.text(n), n.start);
        } else if self.t() == T::OrOr {
            self.advance();
        } else {
            self.expect(T::Pipe, "|")?;
            self.params(T::Pipe, "|")?;
        }
        let arrow = self.expect(T::Arrow, "->")?;
        let parent = self.current_region();
        if self.t() == T::Do {
            let d = self.advance();
            let body = self.open_region(d.end, d.end);
            self.funcs[id].body = body;
            self.regions[parent].children.push(Child::Func(id));
            self.block()?;
            self.close_region();
            self.expect(T::End, "end")?;
        } else {
            let body = self.open_region(arrow.end, arrow.end);
            self.funcs[id].body = body;
            self.regions[parent].children.push(Child::Func(id));
            self.expr(flags)?;
            self.funcs[id].expr_end = Some(self.toks[self.p - 1].end);
            self.close_region();
        }
        self.close_block();
        self.func_stack.pop();
        self.loop_stack = outer_loops;
        self.leave();
        Ok(())
    }

    fn expr_statement(&mut self) -> Res<()> {
        let target_start = self.tok();
        let (first, nav, field) = self.primary(NORES)?;
        if matches!(first, Suffixed::Call) {
            return Ok(());
        }
        let target = match first {
            Suffixed::Name(d) => Some(d),
            Suffixed::Index => None,
            _ => return self.error(format!("syntax error near {}", self.near())),
        };
        let op = self.tok();
        let compound = matches!(
            op.t,
            T::Plus
                | T::Minus
                | T::Star
                | T::Slash
                | T::Percent
                | T::Amp
                | T::Pipe
                | T::Tilde
                | T::Shl
                | T::Shr
                | T::Sar
                | T::Concat
                | T::Ne
                | T::NeBang
        );
        if compound {
            if op.t == T::NeBang {
                return self.error("'=' expected near '!'");
            }
            self.advance();
            if op.t != T::Ne {
                // Only `+=`, not `+ =`; the `=` (or `==`) after the operator is skipped.
                if self.src.as_bytes().get(op.end) != Some(&b'=') {
                    return self.error(format!("'=' expected near {}", self.near()));
                }
                self.advance();
            }
            let rhs = self.p;
            self.expr(0)?;
            if let Some(Some(d)) = target {
                self.assign(d, target_start.start);
                let rhs = &self.toks[rhs..self.p];
                if matches!(op.t, T::Plus | T::Minus) && matches!(rhs, [k] if k.t == T::Number) {
                    let step = self.text(rhs[0]).to_string();
                    self.note_increment(d, op.t == T::Minus, step, target_start.start);
                }
            }
            return Ok(());
        }
        if nav && self.t() == T::Comma {
            return self.error(format!("syntax error near {}", self.near()));
        }
        let mut targets = vec![(target, target_start.start)];
        while self.t() == T::Comma {
            self.advance();
            let start = self.tok().start;
            match self.primary(NONAV)?.0 {
                Suffixed::Name(d) => targets.push((Some(d), start)),
                Suffixed::Index => targets.push((None, start)),
                _ => return self.error(format!("syntax error near {}", self.near())),
            }
        }
        self.expect(T::Assign, "=")?;
        let (rhs, first_new) = (self.p, self.funcs.len());
        self.explist()?;
        if let ([_], Some(name)) = (&targets[..], field)
            && let Some(f) = self.literal_func(rhs, first_new)
        {
            self.named.push((name, f));
        }
        for &(t, pos) in &targets {
            if let Some(Some(d)) = t {
                self.assign(d, pos);
            }
        }
        if let [(Some(Some(d)), pos)] = targets[..] {
            let rhs = &self.toks[rhs..self.p];
            let same = |k: &Tok| k.t == T::Name && self.resolve(self.text(*k)) == Some(d);
            let step = match rhs {
                [v, o, k] if same(v) && matches!(o.t, T::Plus | T::Minus) && k.t == T::Number => {
                    Some((o.t == T::Minus, self.text(*k).to_string()))
                }
                [k, o, v] if same(v) && o.t == T::Plus && k.t == T::Number => Some((false, self.text(*k).to_string())),
                _ => None,
            };
            if let Some((down, step)) = step {
                self.note_increment(d, down, step, pos);
            }
        }
        Ok(())
    }

    /// Records `v = v ± k` when it sits directly in the innermost loop's body.
    fn note_increment(&mut self, decl: usize, down: bool, step: String, site: usize) {
        if let Some(&l) = self.loop_stack.last()
            && self.loops[l].body_block == self.cur_block()
        {
            self.loops[l].increments.push(Increment { decl, down, step, site });
        }
    }

    fn explist(&mut self) -> Res<()> {
        self.expr(0)?;
        while self.t() == T::Comma {
            self.advance();
            self.expr(0)?;
        }
        Ok(())
    }

    /// LuaJIT's `expr`: a binary expression, optionally `cond ? a : b`.
    fn expr(&mut self, flags: u8) -> Res<()> {
        self.binary(0, flags)?;
        if self.t() == T::Question {
            self.advance();
            self.enter()?;
            self.expr(NOCOLON)?;
            self.expect(T::Colon, ":")?;
            self.expr(0)?;
            self.leave();
        }
        Ok(())
    }

    fn binary(&mut self, limit: u8, flags: u8) -> Res<()> {
        self.enter()?;
        if matches!(self.t(), T::Not | T::Bang | T::Minus | T::Hash | T::Tilde) {
            self.advance();
            self.binary(UNARY_PRIORITY, flags)?;
        } else {
            self.simple(flags)?;
        }
        while let Some((left, right)) = binop(self.t()) {
            if left <= limit {
                break;
            }
            self.advance();
            self.binary(right, flags)?;
        }
        self.leave();
        Ok(())
    }

    fn simple(&mut self, flags: u8) -> Res<()> {
        match self.t() {
            T::Number | T::Str | T::Nil | T::True | T::False | T::Dots => {
                self.advance();
            }
            T::LBrace => self.table()?,
            T::Function => {
                self.advance();
                self.func_body(None, false)?;
            }
            T::Pipe | T::OrOr => self.short_func(None, flags)?,
            _ => {
                self.primary(flags)?;
            }
        }
        Ok(())
    }

    /// LuaJIT's `expr_primary_nav`: the kind of the last suffix and whether `?.` was used.
    /// LuaJIT's `expr_primary_nav`: the kind of the last suffix, whether `?.` was used, and
    /// the field name when the last suffix is `.name`.
    fn primary(&mut self, flags: u8) -> Res<(Suffixed, bool, Option<&'a str>)> {
        let mut used_nav = false;
        let mut callee: Option<Callee<'a>> = None;
        let mut field = None;
        let mut kind = match self.t() {
            T::LParen => {
                self.advance();
                let (start, first_new) = (self.p, self.funcs.len());
                let at_top = self.cur_func() == 0 && self.block_stack.len() == 1;
                self.expr(0)?;
                let literal = self.literal_func(start, first_new);
                self.expect(T::RParen, ")")?;
                if let Some(f) = literal
                    && at_top
                    && matches!(self.t(), T::LParen | T::Str | T::LBrace)
                {
                    self.funcs[f].called_at_top = true;
                }
                Suffixed::Other
            }
            T::Name => {
                let k = self.advance();
                if flags & NORES == 0 && self.t() == T::Arrow {
                    self.short_func(Some(k), flags)?;
                    return Ok((Suffixed::Other, false, None));
                }
                if self.lib && matches!(self.text(k), "__k_charge" | "__k_entry") {
                    return fail(k.line, format!("{} must be called as a statement", self.text(k)));
                }
                let d = self.resolve(self.text(k));
                if let Some(d) = d {
                    self.resolved_at.insert(self.p - 1, d);
                }
                callee = Some(match d {
                    Some(d) => Callee::Local(d, self.text(k)),
                    None => Callee::Name(self.text(k)),
                });
                if let Some(d) = d {
                    if matches!(self.t(), T::LParen | T::Str | T::LBrace) {
                        let r = self.current_region();
                        self.regions[r].calls.push(d);
                    } else {
                        self.decls[d].escapes = true;
                    }
                }
                Suffixed::Name(d)
            }
            _ => return self.error(format!("unexpected symbol near {}", self.near())),
        };
        loop {
            let mut nav = false;
            if flags & NONAV == 0 && self.t() == T::Nav {
                self.advance();
                nav = true;
                used_nav = true;
                callee = None;
            }
            match self.t() {
                T::LBracket => {
                    self.advance();
                    self.expr(0)?;
                    self.expect(T::RBracket, "]")?;
                    kind = Suffixed::Index;
                    callee = None;
                    field = None;
                }
                T::Colon => {
                    if flags & NOCOLON != 0 {
                        if nav {
                            return self.error(format!("unexpected symbol near {}", self.near()));
                        }
                        break;
                    }
                    self.advance();
                    let method = self.expect(T::Name, "<name>")?;
                    callee = Some(Callee::Name(self.text(method)));
                    if flags & NONAV == 0 && self.t() == T::Nav {
                        self.advance();
                        used_nav = true;
                        callee = None;
                    }
                    self.call(callee.take())?;
                    kind = Suffixed::Call;
                    field = None;
                }
                T::LParen | T::Str | T::LBrace => {
                    self.call(callee.take())?;
                    kind = Suffixed::Call;
                    field = None;
                }
                T::Dot if !nav => {
                    self.advance();
                    let name = self.expect(T::Name, "<name>")?;
                    callee = Some(Callee::Name(self.text(name)));
                    field = Some(self.text(name));
                    kind = Suffixed::Index;
                }
                _ if nav => {
                    self.expect(T::Name, "<name>")?;
                    kind = Suffixed::Index;
                    field = None;
                }
                _ => break,
            }
        }
        Ok((kind, used_nav, field))
    }

    /// Call arguments, recording the call site when its callee is expected.
    fn call(&mut self, callee: Option<Callee<'a>>) -> Res<()> {
        let region = self.current_region();
        let wrap = self.call_args()?;
        if let (Some(callee), Some(wrap)) = (callee, wrap) {
            self.sites.push(Site { region, callee, wrap });
        }
        Ok(())
    }

    /// Where the arguments can take a wrapper; a string or table argument on a later line
    /// than the callee can't (`(` there would start a new statement).
    fn call_args(&mut self) -> Res<Option<Wrap>> {
        let same_line = self.tok().line == self.toks[self.p - 1].end_line;
        Ok(match self.t() {
            T::LParen => {
                if !same_line {
                    return self.error("ambiguous syntax (function call x new statement) near '('");
                }
                let open = self.advance();
                if self.t() == T::RParen {
                    self.advance();
                    Some(Wrap::Empty(open.end))
                } else {
                    let mut last = self.p;
                    self.expr(0)?;
                    while self.t() == T::Comma {
                        self.advance();
                        last = self.p;
                        self.expr(0)?;
                    }
                    let range = (self.toks[last].start, self.toks[self.p - 1].end);
                    self.expect(T::RParen, ")")?;
                    Some(Wrap::Last(range.0, range.1))
                }
            }
            T::LBrace => {
                let start = self.tok().start;
                self.table()?;
                same_line.then(|| Wrap::Bare(start, self.toks[self.p - 1].end))
            }
            T::Str => {
                let k = self.advance();
                same_line.then_some(Wrap::Bare(k.start, k.end))
            }
            _ => return self.error(format!("function arguments expected near {}", self.near())),
        })
    }

    fn table(&mut self) -> Res<()> {
        self.expect(T::LBrace, "{")?;
        while self.t() != T::RBrace {
            match self.t() {
                T::LBracket => {
                    self.advance();
                    self.expr(0)?;
                    self.expect(T::RBracket, "]")?;
                    self.expect(T::Assign, "=")?;
                    self.expr(0)?;
                }
                T::Name if self.peek_t(1) == T::Assign => {
                    let key = self.advance();
                    self.advance();
                    let (start, first_new) = (self.p, self.funcs.len());
                    self.expr(0)?;
                    if let Some(f) = self.literal_func(start, first_new) {
                        self.named.push((self.text(key), f));
                    }
                }
                _ => self.expr(0)?,
            }
            if matches!(self.t(), T::Comma | T::Semi) {
                self.advance();
            } else {
                break;
            }
        }
        self.expect(T::RBrace, "}")?;
        Ok(())
    }
}

// -- Charges -------------------------------------------------------------------------------

/// `k` plus, per term, trips × per-trip cost.
#[derive(Clone)]
struct Cost {
    k: u64,
    iters: Vec<(Vec<String>, Cost)>,
}

impl Cost {
    fn constant(&self) -> bool {
        self.iters.is_empty()
    }

    fn render(&self) -> String {
        let mut terms = Vec::new();
        if self.k > 0 || self.iters.is_empty() {
            terms.push(self.k.to_string());
        }
        for (args, body) in &self.iters {
            terms.push(format!("__k_m(__k_n({}),{})", args.join(","), body.render()));
        }
        terms.join("+")
    }
}

/// A `while` loop charged at entry.
struct Induction {
    var: String,
    bound: String,
    step: String,
    strict: bool,
    down: bool,
}

struct Charges {
    /// Cost charged at the start of each region that is a charge point.
    region: Vec<Option<Cost>>,
    /// Checks before counted loops not folded into an enclosing charge.
    before_loop: Vec<(usize, Cost)>,
    /// `while` loops charged at entry, with their per-pass cost.
    induction: Vec<(usize, Induction, Cost)>,
}

struct Analysis {
    /// Functions with an entry check.
    checked: Vec<bool>,
    /// Credit each call site gives its callee (0: no wrapper).
    credits: Vec<u64>,
    /// Functions some call site credits, whose entry check takes the credit.
    credited: Vec<bool>,
    /// Cost of one pass over each region's own code, direct calls to unchecked functions
    /// included.
    straight: Vec<u64>,
}

impl Parser<'_> {
    /// A function is a candidate for no entry check when it is declared by `local function`
    /// and its name is never assigned and used only as the callee of direct calls; a candidate
    /// in a cycle of direct calls among candidates can recurse and keeps its check.
    fn analysis(&self) -> Analysis {
        let n = self.funcs.len();
        let candidate: Vec<bool> = self
            .funcs
            .iter()
            .enumerate()
            .map(|(i, f)| {
                i != 0
                    && f.decl
                        .is_some_and(|d| !self.decls[d].assigned && !self.decls[d].escapes)
            })
            .collect();
        let callee = |d: usize| self.decls[d].func.filter(|&g| candidate[g]);
        let mut edges: Vec<Vec<usize>> = vec![Vec::new(); n];
        for r in &self.regions {
            if candidate[r.func] {
                edges[r.func].extend(r.calls.iter().filter_map(|&d| callee(d)));
            }
        }
        let cyclic = cyclic_nodes(&edges, &candidate);
        let checked: Vec<bool> = (0..n).map(|i| !candidate[i] || cyclic[i]).collect();

        // A call site credits its expected callee with that callee's entry cost, prepaid by the
        // region holding the site; the callee charges only what the credit doesn't cover. A
        // callee on a cycle of entries gets no credit, so a recursion charges every round.
        let mut by_name: HashMap<&str, Vec<usize>> = HashMap::new();
        let creditable = |f: usize| checked[f] && self.funcs[f].entry.is_none();
        for &(name, f) in &self.named {
            if creditable(f) {
                by_name.entry(name).or_default().push(f);
            }
        }
        let named = |name: &str| by_name.get(name).cloned().unwrap_or_default();
        let expected: Vec<Vec<usize>> = self
            .sites
            .iter()
            .map(|site| match site.callee {
                Callee::Local(d, name) => match self.decls[d].func {
                    Some(g) => {
                        if creditable(g) {
                            vec![g]
                        } else {
                            Vec::new()
                        }
                    }
                    None => named(name),
                },
                Callee::Name(name) => named(name),
            })
            .collect();
        let nr = self.regions.len();
        let mut sites_in: Vec<Vec<usize>> = vec![Vec::new(); nr];
        for (i, site) in self.sites.iter().enumerate() {
            sites_in[site.region].push(i);
        }
        for (r, region) in self.regions.iter().enumerate() {
            sites_in[r].extend(&region.extra_sites);
        }
        let body = |f: usize| self.funcs[f].body;
        let inline_callees = |r: usize| {
            self.regions[r]
                .calls
                .iter()
                .filter_map(|&d| callee(d))
                .filter(|&g| !checked[g])
                .map(body)
        };
        let mut region_edges: Vec<Vec<usize>> = vec![Vec::new(); nr];
        for r in 0..nr {
            region_edges[r].extend(inline_callees(r));
            for &i in &sites_in[r] {
                region_edges[r].extend(expected[i].iter().map(|&g| body(g)));
            }
        }
        let cyclic_region = cyclic_nodes(&region_edges, &vec![true; nr]);
        let credits_ok: Vec<bool> = expected
            .iter()
            .map(|cands| !cands.is_empty() && cands.iter().all(|&g| !cyclic_region[body(g)]))
            .collect();
        let own = |r: &Region| (r.tok_end - r.tok_start - r.excluded + r.extra).max(1) as u64;
        let deps = |r: usize| {
            let credited = sites_in[r]
                .iter()
                .filter(|&&i| credits_ok[i])
                .flat_map(|&i| expected[i].iter().map(|&g| body(g)));
            inline_callees(r).chain(credited).collect::<Vec<_>>()
        };
        let mut full: Vec<Option<u64>> = vec![None; nr];
        for root in 0..nr {
            let mut stack = vec![(root, false)];
            while let Some((r, expanded)) = stack.pop() {
                if full[r].is_some() {
                    continue;
                }
                if !expanded {
                    stack.push((r, true));
                    stack.extend(deps(r).into_iter().filter(|&d| full[d].is_none()).map(|d| (d, false)));
                    continue;
                }
                let get = |r: usize| full[r].expect("dependencies first");
                let mut total = inline_callees(r).fold(own(&self.regions[r]), |acc, b| acc.saturating_add(get(b)));
                for &i in &sites_in[r] {
                    if credits_ok[i] {
                        let credit = expected[i].iter().map(|&g| get(body(g))).min().unwrap_or(0);
                        total = total.saturating_add(credit);
                    }
                }
                full[r] = Some(total);
            }
        }
        let straight: Vec<u64> = full.into_iter().map(|c| c.expect("all computed")).collect();
        let credits: Vec<u64> = (0..self.sites.len())
            .map(|i| {
                if credits_ok[i] {
                    expected[i].iter().map(|&g| straight[body(g)]).min().unwrap_or(0)
                } else {
                    0
                }
            })
            .collect();
        let mut credited = vec![false; n];
        for (i, cands) in expected.iter().enumerate() {
            if credits_ok[i] {
                for &g in cands {
                    credited[g] = true;
                }
            }
        }
        Analysis {
            checked,
            straight,
            credits,
            credited,
        }
    }

    fn counted(&self, l: &Loop) -> bool {
        l.kind == LoopKind::Numeric && !l.exits_early && l.bounds.iter().all(|b| b.kind != BoundKind::Complex)
    }

    /// The local is in scope with an unchanging value at `frontier`.
    fn stable_local(&self, d: usize, frontier: usize) -> bool {
        self.decls[d].pos < frontier && !self.decls[d].assigned
    }

    /// Every bound has the same value at `frontier` as when the loop starts.
    fn stable(&self, l: &Loop, frontier: usize) -> bool {
        l.bounds.iter().all(|b| match b.kind {
            BoundKind::Lit => true,
            BoundKind::Local(d) => self.stable_local(d, frontier),
            BoundKind::Len | BoundKind::Complex => false,
        })
    }

    fn trip_args(l: &Loop) -> Vec<String> {
        let mut args: Vec<String> = l.bounds.iter().map(|b| b.text.clone()).collect();
        if args.len() == 2 {
            args.push("1".into());
        }
        args
    }

    /// A `while v op e` loop whose trips are known at entry: `v` is a local of the loop's
    /// function changed during the loop only by one `v = v ± k` directly in the body, `e` is
    /// a literal or an unchanging local, and the body has no `break`, `goto`, `return` or
    /// `continue` of its own.
    fn induction(&self, l: &Loop) -> Option<Induction> {
        if l.kind != LoopKind::While || l.exits_early || l.continues {
            return None;
        }
        let (lhs, op, rhs) = l.cond.as_ref()?;
        let body = &self.regions[l.body];
        let (from, to) = (self.toks[body.tok_start].start, self.toks[body.tok_end].start);
        let flip = |t: T| match t {
            T::Lt => T::Gt,
            T::Le => T::Ge,
            T::Gt => T::Lt,
            _ => T::Le,
        };
        for (v, e, op) in [(lhs, rhs, *op), (rhs, lhs, flip(*op))] {
            let BoundKind::Local(dv) = v.kind else { continue };
            let bound_ok = match e.kind {
                BoundKind::Lit => true,
                BoundKind::Local(de) => de != dv && self.stable_local(de, l.stmt_pos),
                _ => false,
            };
            let down = matches!(op, T::Gt | T::Ge);
            let mut incs = l.increments.iter().filter(|i| i.decl == dv);
            let (Some(inc), None) = (incs.next(), incs.next()) else {
                continue;
            };
            let decl = &self.decls[dv];
            let others_outside = decl
                .assign_sites
                .iter()
                .filter(|&&(_, pos)| pos != inc.site)
                .all(|&(f, pos)| f == decl.home && !(from..to).contains(&pos));
            if bound_ok && inc.down == down && decl.home == l.func && others_outside {
                return Some(Induction {
                    var: v.text.clone(),
                    bound: e.text.clone(),
                    step: inc.step.clone(),
                    strict: matches!(op, T::Lt | T::Gt),
                    down,
                });
            }
        }
        None
    }

    /// The cost of one pass over region `r`, evaluated where locals declared before
    /// `frontier` are visible (no folding when `None`); schedules the checks of everything
    /// inside it that isn't folded.
    fn region_cost(&self, a: &Analysis, r: usize, frontier: Option<usize>, out: &mut Charges) -> Cost {
        let reg = &self.regions[r];
        let mut cost = Cost {
            k: a.straight[r],
            iters: Vec::new(),
        };
        for child in &reg.children {
            match *child {
                Child::Func(f) => {
                    let body = self.funcs[f].body;
                    if a.checked[f] {
                        let c = self.region_cost(a, body, Some(self.regions[body].frontier), out);
                        out.region[body] = Some(c);
                    } else {
                        self.region_cost(a, body, None, out);
                    }
                }
                Child::Loop(l) => {
                    let lp = &self.loops[l];
                    let folds_here = frontier.filter(|&fr| self.counted(lp) && self.stable(lp, fr));
                    let body = self.region_cost(a, lp.body, Some(folds_here.unwrap_or(lp.stmt_pos)), out);
                    if folds_here.is_some() {
                        cost.iters.push((Self::trip_args(lp), body));
                    } else if self.counted(lp) {
                        out.before_loop.push((
                            lp.stmt_pos,
                            Cost {
                                k: 0,
                                iters: vec![(Self::trip_args(lp), body)],
                            },
                        ));
                    } else if let Some(ind) = self.induction(lp) {
                        out.induction.push((l, ind, body));
                    } else {
                        out.region[lp.body] = Some(body);
                    }
                }
            }
        }
        cost
    }

    fn find_label(&self, g: &Goto<'_>) -> Option<(usize, usize)> {
        let mut block = Some(g.block);
        while let Some(b) = block {
            if let Some(&found) = self.labels.get(&(b, g.label)) {
                return Some(found);
            }
            block = self.block_parent[b];
        }
        None
    }

    /// The check for the top level and the edits to the source.
    fn plan(&self, mode: Mode) -> Res<(String, Vec<Edit>)> {
        for (f, func) in self.funcs.iter().enumerate() {
            if func.entry.is_some_and(|e| e.none) {
                self.check_no_entry(f)?;
            }
        }
        let a = self.analysis();
        let mut charges = Charges::sink(self);
        let main = self.region_cost(&a, 0, Some(0), &mut charges);
        charges.region[0] = Some(main);
        let unchecked_body = |r: usize| {
            self.funcs
                .iter()
                .enumerate()
                .any(|(f, func)| func.body == r && !a.checked[f])
        };

        // A backward goto re-runs part of the label's region, so it charges that region's
        // cost again. A non-constant cost is computed once at the region's start and kept in
        // a local: at the goto the bound names may be shadowed by locals declared since.
        let mut cached: Vec<Option<String>> = vec![None; self.regions.len()];
        let mut edits: Vec<Edit> = Vec::new();
        let mut names = 0;
        for g in &self.gotos {
            let Some((label_pos, region)) = self.find_label(g) else {
                continue;
            };
            if label_pos > g.pos {
                continue;
            }
            let cost = match &charges.region[region] {
                Some(cost) => cost.clone(),
                None if unchecked_body(region) => Cost {
                    k: a.straight[region],
                    iters: Vec::new(),
                },
                None => return fail(1, "internal error: goto target outside a charged region"),
            };
            if cost.constant() {
                edits.push((g.pos, 0, check(mode, &cost.render(), true)));
            } else {
                let var = cached[region]
                    .get_or_insert_with(|| {
                        names += 1;
                        format!("__k_g{names}")
                    })
                    .clone();
                edits.push((g.pos, 0, check(mode, &var, true)));
            }
        }

        let takes_credit = |r: usize| {
            self.funcs
                .iter()
                .enumerate()
                .any(|(f, func)| func.body == r && a.credited[f])
        };
        let region_check = |r: usize, cost: &Cost| {
            if takes_credit(r) {
                let (pre, v) = match &cached[r] {
                    Some(var) => (format!(" local {var}={}", cost.render()), var.clone()),
                    None if cost.constant() => (String::new(), cost.render()),
                    None => (format!(" local __k_y={}", cost.render()), "__k_y".to_string()),
                };
                let charge = match mode {
                    Mode::Main => format!("__k_c=__k_c-({v}-__k_x) if __k_c<0 then __k_c=__k_r(__k_c) end"),
                    Mode::Nested => format!("__k_t({v}-__k_x)"),
                };
                return format!("{pre} if __k_x<{v} then {charge} end __k_x=0; ");
            }
            match &cached[r] {
                Some(var) => format!(" local {var}={}{}", cost.render(), check(mode, var, true)),
                None => check(mode, &cost.render(), cost.constant()),
            }
        };
        let mut main_check = String::new();
        for (r, cost) in charges.region.iter().enumerate() {
            let Some(cost) = cost else { continue };
            if r == 0 {
                main_check = region_check(0, cost);
                continue;
            }
            if let Some(Entry {
                none: true,
                name_start,
                name_end,
                ..
            }) = self.funcs.iter().find(|f| f.body == r).and_then(|f| f.entry)
            {
                edits.push((name_start, name_end - name_start, "__k_p".into()));
                continue;
            }
            if let Some(Entry {
                name_start,
                name_end,
                close,
                ..
            }) = self.funcs.iter().find(|f| f.body == r).and_then(|f| f.entry)
            {
                let v = match &cached[r] {
                    Some(var) => {
                        edits.push((self.regions[r].insert, 0, format!(" local {var}={} ", cost.render())));
                        var.clone()
                    }
                    None => cost.render(),
                };
                edits.push((name_start, name_end - name_start, format!("__k_c=__k_c-({v})-__k_p")));
                edits.push((close, 0, " if __k_c<0 then __k_c=__k_r(__k_c) end ".into()));
                continue;
            }
            let text = region_check(r, cost);
            match self.funcs.iter().find(|f| f.body == r && f.expr_end.is_some()) {
                Some(f) => {
                    edits.push((self.regions[r].insert, 0, format!(" do{text}return ")));
                    edits.push((f.expr_end.expect("checked"), 0, " end".into()));
                }
                None => edits.push((self.regions[r].insert, 0, text)),
            }
        }
        for (pos, cost) in &charges.before_loop {
            edits.push((*pos, 0, check(mode, &cost.render(), false)));
        }
        for (i, (l, ind, cost)) in charges.induction.iter().enumerate() {
            let lp = &self.loops[*l];
            let (f, w) = (format!("__k_f{i}"), format!("__k_w{i}"));
            edits.push((
                lp.stmt_pos,
                0,
                format!(
                    " do local {f},{w}=__k_wh({},{},{},{},{},{}) ",
                    ind.var,
                    ind.bound,
                    ind.step,
                    ind.strict,
                    ind.down,
                    cost.render()
                ),
            ));
            edits.push((
                self.regions[lp.body].insert,
                0,
                format!(" if {f} then{}end ", check(mode, &w, true)),
            ));
            edits.push((lp.end_pos, 0, " end ".into()));
        }
        let unchecked_entries = self
            .funcs
            .iter()
            .filter(|f| charges.region[f.body].is_none())
            .filter_map(|f| f.entry);
        for Entry {
            name_start,
            name_end,
            close,
            none,
        } in unchecked_entries
        {
            if none {
                edits.push((name_start, name_end - name_start, "__k_p".into()));
            } else {
                edits.push((name_start, name_end - name_start, "__k_c=__k_c-__k_p".into()));
                edits.push((close, 0, " if __k_c<0 then __k_c=__k_r(__k_c) end ".into()));
            }
        }
        for &(name_start, name_end, close) in &self.charges {
            edits.push((name_start, name_end - name_start, "__k_c=__k_c-__k_p".into()));
            edits.push((close, 0, " if __k_c<0 then __k_c=__k_r(__k_c) end ".into()));
        }
        // After every other edit, so at a shared offset a closing `)` follows what closes
        // inside the argument (a short function's `end`, an inner wrapper's `)`).
        for (site, &credit) in self.sites.iter().zip(&a.credits) {
            if credit == 0 {
                continue;
            }
            match site.wrap {
                Wrap::Empty(at) => edits.push((at, 0, format!("__k_g0({credit})"))),
                Wrap::Last(start, end) => {
                    edits.push((start, 0, format!("__k_gv({credit},")));
                    edits.push((end, 0, ")".into()));
                }
                Wrap::Bare(start, end) => {
                    edits.push((start, 0, format!("(__k_gv({credit},")));
                    edits.push((end, 0, "))".into()));
                }
            }
        }
        edits.sort_by_key(|(pos, _, _)| *pos);
        Ok((main_check, edits))
    }
}

/// The C functions a `__k_entry(false)` function may call (as `raw.<path>` captured in a
/// library top-level local), with the type of their first result. None calls back into Lua:
/// they coerce numbers and strings, raise on other types without consulting `__tostring` or
/// `__index`, and touch tables with raw access.
const NOCHECK_CALLS: &[(&str, Ty)] = &[
    ("table.insert", Ty::Nil),
    ("table.remove", Ty::Any),
    ("table.maxn", Ty::Num),
    ("table.concat", Ty::Str),
    ("unpack", Ty::Any),
    ("select", Ty::Any),
    ("tonumber", Ty::Num),
    ("string.sub", Ty::Str),
    ("string.byte", Ty::Num),
    ("string.upper", Ty::Str),
    ("string.lower", Ty::Str),
    ("string.reverse", Ty::Str),
    ("string.rep", Ty::Str),
    ("type", Ty::Str),
];

/// What a value in a `__k_entry(false)` body is known to be (library top-level locals set
/// once from a numeric literal and never assigned are numbers). `Num` also covers the `nil` that
/// `tonumber` and `string.byte` can return: arithmetic on it raises without a metamethod.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Ty {
    Num,
    Str,
    Bool,
    Nil,
    Any,
}

impl Parser<'_> {
    /// Locals of this function's outermost block are set up once per chunk run: the chunk
    /// itself, or a function literal at its top level called where it is written.
    fn runs_once(&self, f: usize) -> bool {
        f == 0 || self.funcs[f].called_at_top
    }

    /// A function without an entry check must not run Lua code it doesn't contain: its body
    /// has no loops, labels, gotos or functions, calls only `NOCHECK_CALLS` (by a captured
    /// local) and `__k_charge`, indexes nothing, and applies metamethod-capable operators only
    /// to values known to be numbers (arithmetic, bitwise, unary minus), numbers or strings
    /// (`..`, both of one kind for `<` `<=` `>` `>=`), and to at most one unknown operand
    /// for `==` `~=`. `#` takes any operand: tables (5.1 mode) and strings have raw lengths;
    /// only userdata and cdata can carry `__len`.
    fn check_no_entry(&self, f: usize) -> Res<()> {
        let body = &self.regions[self.funcs[f].body];
        let mut v = NoEntry {
            p: self,
            f,
            i: body.tok_start + 4,
            end: body.tok_end,
            types: HashMap::new(),
        };
        v.block()?;
        if v.i != v.end {
            return v.fail("unexpected statement");
        }
        let unchanged = |d: usize| !self.decls[d].assigned;
        if !self.raws.iter().all(|&d| unchanged(d)) || !self.captures.keys().all(|&d| unchanged(d)) {
            return fail(
                self.toks[body.tok_start].line,
                "__k_entry(false): raw or a captured C function is reassigned",
            );
        }
        Ok(())
    }
}

/// Checks a `__k_entry(false)` body token by token (see `check_no_entry`).
struct NoEntry<'p, 'a> {
    p: &'p Parser<'a>,
    f: usize,
    i: usize,
    end: usize,
    /// Types of the body's own locals.
    types: HashMap<usize, Ty>,
}

impl NoEntry<'_, '_> {
    fn t(&self) -> T {
        if self.i < self.end {
            self.p.toks[self.i].t
        } else {
            T::Eof
        }
    }

    fn fail<X>(&self, what: &str) -> Res<X> {
        let k = self.p.toks[self.i.min(self.end)];
        fail(k.line, format!("__k_entry(false): {what} near '{}'", self.p.text(k)))
    }

    fn eat(&mut self, t: T) -> Res<()> {
        if self.t() != t {
            return self.fail("unexpected token");
        }
        self.i += 1;
        Ok(())
    }

    fn block(&mut self) -> Res<()> {
        while !matches!(self.t(), T::End | T::Else | T::Elseif | T::Eof) {
            self.statement()?;
        }
        Ok(())
    }

    fn statement(&mut self) -> Res<()> {
        let k = self.p.toks[self.i];
        match k.t {
            T::Semi => self.i += 1,
            T::Local => {
                self.i += 1;
                let mut names = Vec::new();
                loop {
                    if self.t() != T::Name {
                        return self.fail("only local variables may be declared");
                    }
                    names.push(self.p.decl_at[&self.p.toks[self.i].start]);
                    self.i += 1;
                    if self.t() != T::Comma {
                        break;
                    }
                    self.i += 1;
                }
                let types = if self.t() == T::Assign {
                    self.i += 1;
                    self.explist()?
                } else {
                    Vec::new()
                };
                for (n, d) in names.into_iter().enumerate() {
                    self.types.insert(
                        d,
                        types
                            .get(n)
                            .copied()
                            .unwrap_or(if types.is_empty() { Ty::Nil } else { Ty::Any }),
                    );
                }
            }
            T::Return => {
                self.i += 1;
                if !matches!(self.t(), T::End | T::Else | T::Elseif | T::Eof | T::Semi) {
                    self.explist()?;
                }
            }
            T::If => {
                self.i += 1;
                self.expr()?;
                self.eat(T::Then)?;
                self.block()?;
                while self.t() == T::Elseif {
                    self.i += 1;
                    self.expr()?;
                    self.eat(T::Then)?;
                    self.block()?;
                }
                if self.t() == T::Else {
                    self.i += 1;
                    self.block()?;
                }
                self.eat(T::End)?;
            }
            T::Do => {
                self.i += 1;
                self.block()?;
                self.eat(T::End)?;
            }
            T::Name if self.p.text(k) == "__k_charge" => {
                self.i += 1;
                self.eat(T::LParen)?;
                self.expr()?;
                self.eat(T::RParen)?;
            }
            T::Name => {
                if matches!(
                    self.p.toks.get(self.i + 1).map(|t| t.t),
                    Some(T::LParen | T::Str | T::LBrace)
                ) {
                    self.i += 1;
                    self.call(self.i - 1)?;
                    return Ok(());
                }
                let mut targets = Vec::new();
                loop {
                    let Some(&d) = self.p.resolved_at.get(&self.i) else {
                        return self.fail("only the function's own locals may be assigned");
                    };
                    if self.p.decls[d].home != self.f || self.p.toks[self.i].t != T::Name {
                        return self.fail("only the function's own locals may be assigned");
                    }
                    targets.push(d);
                    self.i += 1;
                    if self.t() != T::Comma {
                        break;
                    }
                    self.i += 1;
                }
                self.eat(T::Assign)?;
                let types = self.explist()?;
                for (n, d) in targets.into_iter().enumerate() {
                    let new = types.get(n).copied().unwrap_or(Ty::Any);
                    let old = self.types.get(&d).copied().unwrap_or(Ty::Any);
                    self.types.insert(d, if old == new { old } else { Ty::Any });
                }
            }
            _ => return self.fail("statement not allowed"),
        }
        Ok(())
    }

    fn explist(&mut self) -> Res<Vec<Ty>> {
        let mut types = vec![self.expr()?];
        while self.t() == T::Comma {
            self.i += 1;
            types.push(self.expr()?);
        }
        Ok(types)
    }

    fn expr(&mut self) -> Res<Ty> {
        let a = self.binary(0)?;
        if self.t() == T::Question {
            self.i += 1;
            let b = self.expr()?;
            self.eat(T::Colon)?;
            let c = self.expr()?;
            return Ok(if b == c { b } else { Ty::Any });
        }
        Ok(a)
    }

    fn binary(&mut self, limit: u8) -> Res<Ty> {
        let mut ty = match self.t() {
            op @ (T::Not | T::Bang | T::Minus | T::Hash | T::Tilde) => {
                self.i += 1;
                let operand = self.binary(UNARY_PRIORITY)?;
                match op {
                    T::Not | T::Bang => Ty::Bool,
                    T::Hash => Ty::Num,
                    _ if operand == Ty::Num => Ty::Num,
                    _ => return self.fail("unary operator on a value not known to be a number"),
                }
            }
            _ => self.simple()?,
        };
        while let Some((left, right)) = binop(self.t()) {
            if left <= limit {
                break;
            }
            let op = self.t();
            self.i += 1;
            let rhs = self.binary(right)?;
            ty = match op {
                T::And | T::AndAnd | T::Or | T::OrOr | T::Coal => {
                    if ty == rhs {
                        ty
                    } else {
                        Ty::Any
                    }
                }
                T::Eq | T::Ne | T::NeBang if ty != Ty::Any || rhs != Ty::Any => Ty::Bool,
                T::Lt | T::Le | T::Gt | T::Ge if ty == rhs && matches!(ty, Ty::Num | Ty::Str) => Ty::Bool,
                T::Concat if matches!(ty, Ty::Num | Ty::Str) && matches!(rhs, Ty::Num | Ty::Str) => Ty::Str,
                T::Plus
                | T::Minus
                | T::Star
                | T::Slash
                | T::Percent
                | T::Caret
                | T::Amp
                | T::Pipe
                | T::Tilde
                | T::Shl
                | T::Shr
                | T::Sar
                    if ty == Ty::Num && rhs == Ty::Num =>
                {
                    Ty::Num
                }
                _ => return self.fail("operator may call a metamethod (operand types not known)"),
            };
        }
        Ok(ty)
    }

    fn no_suffix(&self) -> Res<()> {
        if matches!(
            self.t(),
            T::Dot | T::LBracket | T::Colon | T::LParen | T::Str | T::LBrace | T::Nav
        ) {
            return self.fail("indexing and calls of results are not allowed");
        }
        Ok(())
    }

    fn simple(&mut self) -> Res<Ty> {
        let k = self.p.toks[self.i];
        let ty = match k.t {
            T::Number => Ty::Num,
            T::Str => Ty::Str,
            T::Nil => Ty::Nil,
            T::True | T::False => Ty::Bool,
            T::Dots => Ty::Any,
            T::LBrace => {
                self.table()?;
                return Ok(Ty::Any);
            }
            T::LParen => {
                self.i += 1;
                let ty = self.expr()?;
                self.eat(T::RParen)?;
                self.no_suffix()?;
                return Ok(ty);
            }
            T::Name => {
                if matches!(
                    self.p.toks.get(self.i + 1).map(|t| t.t),
                    Some(T::LParen | T::Str | T::LBrace)
                ) {
                    self.i += 1;
                    return self.call(self.i - 1);
                }
                let Some(&d) = self.p.resolved_at.get(&self.i) else {
                    return self.fail("globals are not allowed");
                };
                if self.p.captures.contains_key(&d) {
                    return self.fail("a C function may only be called");
                }
                let constant =
                    self.p.numeric.contains(&d) && !self.p.decls[d].assigned && self.p.runs_once(self.p.decls[d].home);
                self.types
                    .get(&d)
                    .copied()
                    .unwrap_or(if constant { Ty::Num } else { Ty::Any })
            }
            _ => return self.fail("expression not allowed"),
        };
        self.i += 1;
        self.no_suffix()?;
        Ok(ty)
    }

    fn table(&mut self) -> Res<()> {
        self.eat(T::LBrace)?;
        while self.t() != T::RBrace {
            match self.t() {
                T::LBracket => {
                    self.i += 1;
                    self.expr()?;
                    self.eat(T::RBracket)?;
                    self.eat(T::Assign)?;
                    self.expr()?;
                }
                T::Name if self.p.toks.get(self.i + 1).map(|t| t.t) == Some(T::Assign) => {
                    self.i += 2;
                    self.expr()?;
                }
                _ => {
                    self.expr()?;
                }
            }
            if matches!(self.t(), T::Comma | T::Semi) {
                self.i += 1;
            } else {
                break;
            }
        }
        self.eat(T::RBrace)
    }

    /// At the arguments of a call of the name at token `name`.
    fn call(&mut self, name: usize) -> Res<Ty> {
        let path = self
            .p
            .resolved_at
            .get(&name)
            .filter(|&&d| self.p.runs_once(self.p.decls[d].home))
            .and_then(|d| self.p.captures.get(d));
        let Some(&path) = path else {
            self.i = name;
            return self.fail("calls only the listed C functions, through a captured `local x = raw.<path>`");
        };
        let mut count = false;
        match self.t() {
            T::LParen => {
                self.i += 1;
                if self.t() != T::RParen {
                    count = path == "select"
                        && self.t() == T::Str
                        && matches!(self.p.text(self.p.toks[self.i]), "'#'" | "\"#\"");
                    self.explist()?;
                }
                self.eat(T::RParen)?;
            }
            T::Str => self.i += 1,
            _ => self.table()?,
        }
        self.no_suffix()?;
        let ty = NOCHECK_CALLS
            .iter()
            .find(|(p, _)| *p == path)
            .map_or(Ty::Any, |&(_, ty)| ty);
        Ok(if count { Ty::Num } else { ty })
    }
}

impl Charges {
    fn sink(p: &Parser<'_>) -> Charges {
        Charges {
            region: vec![None; p.regions.len()],
            before_loop: Vec::new(),
            induction: Vec::new(),
        }
    }
}

/// Nodes among `include` that lie on a cycle of `edges`.
fn cyclic_nodes(edges: &[Vec<usize>], include: &[bool]) -> Vec<bool> {
    let component = scc_ids(edges, include);
    let mut size: HashMap<usize, usize> = HashMap::new();
    for &c in component.iter().filter(|&&c| c != usize::MAX) {
        *size.entry(c).or_default() += 1;
    }
    (0..edges.len())
        .map(|v| include[v] && (size[&component[v]] > 1 || edges[v].contains(&v)))
        .collect()
}

/// Strongly connected component of each node among `include` (`usize::MAX` for the rest),
/// following only edges between included nodes (Tarjan's algorithm, iterative).
fn scc_ids(edges: &[Vec<usize>], include: &[bool]) -> Vec<usize> {
    let n = edges.len();
    let mut index = vec![usize::MAX; n];
    let mut low = vec![0; n];
    let mut on_stack = vec![false; n];
    let mut stack = Vec::new();
    let mut component = vec![usize::MAX; n];
    let mut components = 0;
    let mut next = 0;
    for root in 0..n {
        if !include[root] || index[root] != usize::MAX {
            continue;
        }
        let mut work = vec![(root, 0usize)];
        index[root] = next;
        low[root] = next;
        next += 1;
        stack.push(root);
        on_stack[root] = true;
        while let Some(&(v, e)) = work.last() {
            if e < edges[v].len() {
                let w = edges[v][e];
                work.last_mut().expect("non-empty").1 += 1;
                if !include[w] {
                    continue;
                }
                if index[w] == usize::MAX {
                    index[w] = next;
                    low[w] = next;
                    next += 1;
                    stack.push(w);
                    on_stack[w] = true;
                    work.push((w, 0));
                } else if on_stack[w] {
                    low[v] = low[v].min(index[w]);
                }
            } else {
                work.pop();
                if let Some(&(parent, _)) = work.last() {
                    low[parent] = low[parent].min(low[v]);
                }
                if low[v] == index[v] {
                    while let Some(w) = stack.pop() {
                        on_stack[w] = false;
                        component[w] = components;
                        if w == v {
                            break;
                        }
                    }
                    components += 1;
                }
            }
        }
    }
    component
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::CString;

    /// Runs `code` in a fresh state of the LuaJIT the crate links, with string globals set;
    /// `code` returns a string.
    fn lua(code: &str, globals: &[(&str, &str)]) -> String {
        use mlua_sys as ffi;
        // SAFETY: a fresh state is used only on this thread and closed before returning; every
        // pointer passed outlives the call it is passed to.
        unsafe {
            let l = ffi::luaL_newstate();
            assert!(!l.is_null());
            ffi::luaL_openlibs(l);
            for (k, v) in globals {
                ffi::lua_pushlstring(l, v.as_ptr().cast(), v.len());
                let k = CString::new(*k).unwrap();
                ffi::lua_setglobal(l, k.as_ptr());
            }
            let mut status = ffi::luaL_loadbuffer(l, code.as_ptr().cast(), code.len(), c"=harness".as_ptr());
            if status == 0 {
                status = ffi::lua_pcall(l, 0, 1, 0);
            }
            let mut len = 0;
            let p = ffi::lua_tolstring(l, -1, &mut len);
            let out = if p.is_null() {
                "<not a string>".to_string()
            } else {
                String::from_utf8_lossy(std::slice::from_raw_parts(p.cast(), len)).into_owned()
            };
            ffi::lua_close(l);
            assert_eq!(status, 0, "harness failed: {out}");
            out
        }
    }

    /// Loads SRC as chunk "mod" and runs it. `orig` calls the chunk itself; `main`, `nested`
    /// and `lib` follow the loader contracts with a counter starting at START and a refill
    /// that adds ALLOW and raises once called more than MAXREFILL times or when ALLOW can't
    /// cover the debt. `lib` also calls `lib(_G)` and then its result's `probe`.
    const HARNESS: &str = r##"
local out = {}
local function emit(...)
  local t = {}
  for i = 1, select("#", ...) do t[i] = tostring((select(i, ...))) end
  out[#out + 1] = table.concat(t, "\t")
end
print = emit
local START, ALLOW, MAXREFILL = tonumber(START), tonumber(ALLOW), tonumber(MAXREFILL)
local f, e = loadstring(SRC, "=mod")
if not f then return "LOADERR\t" .. tostring(e) end
local refills = 0
local function refill(c)
  refills = refills + 1
  if refills > MAXREFILL or c + ALLOW < 0 then error("budget exhausted", 0) end
  return c + ALLOW
end
local get, body, lib
if MODE == "orig" then
  body = f
elseif MODE == "nested" then
  local cnt = START
  get = function() return cnt end
  body = f(function(c) cnt = cnt - c if cnt < 0 then cnt = refill(cnt) end end)
else
  local set
  get, set, body, lib = f(refill)
  set(START)
end
local t0 = os.clock()
emit(pcall(body, "a1", "a2"))
local dt = os.clock() - t0
if MODE == "lib" then
  local ok, l = pcall(lib, _G)
  if ok then emit(pcall(l.probe)) else emit(false, l) end
end
emit("REFILLS", refills)
if get then emit("COUNTER", ("%.17g"):format(get())) end
emit("TIME", ("%.6f"):format(dt))
return table.concat(out, "\n")
"##;

    struct Run {
        /// What the chunk printed plus result lines (`true\t...` or `false\terror`).
        out: String,
        refills: u64,
        counter: Option<f64>,
        time: f64,
    }

    fn run_with(chunk: &str, mode: &str, start: f64, allow: f64, max: u64) -> Run {
        let (start, allow, max) = (format!("{start:?}"), format!("{allow:?}"), max.to_string());
        let globals = [
            ("SRC", chunk),
            ("MODE", mode),
            ("START", &start),
            ("ALLOW", &allow),
            ("MAXREFILL", &max),
        ];
        let text = lua(HARNESS, &globals);
        let mut run = Run {
            out: String::new(),
            refills: 0,
            counter: None,
            time: 0.0,
        };
        for line in text.lines() {
            if let Some(v) = line.strip_prefix("REFILLS\t") {
                run.refills = v.parse().unwrap();
            } else if let Some(v) = line.strip_prefix("COUNTER\t") {
                run.counter = Some(v.parse().unwrap());
            } else if let Some(v) = line.strip_prefix("TIME\t") {
                run.time = v.parse().unwrap();
            } else {
                run.out.push_str(line);
                run.out.push('\n');
            }
        }
        run
    }

    fn run(chunk: &str, mode: &str) -> Run {
        run_with(chunk, mode, 1e15, 1e15, 1000)
    }

    fn inst(src: &str, mode: Mode) -> String {
        instrument(src, mode).unwrap_or_else(|e| panic!("{e} in {src:?}"))
    }

    fn main(src: &str) -> String {
        inst(src, Mode::Main)
    }

    fn rejects(src: &str, line: u32, fragment: &str) {
        let e = instrument(src, Mode::Main).expect_err(src);
        assert_eq!(e.line, line, "{e} for {src:?}");
        assert!(e.message.contains(fragment), "{e} for {src:?}");
        assert!(!e.in_library);
    }

    /// Instrumented in both modes, the source gives the same output as uninstrumented and
    /// never runs out of budget.
    fn same(src: &str) {
        let orig = run(src, "orig");
        assert!(!orig.out.starts_with("LOADERR"), "{src:?}: {}", orig.out);
        for (mode, name) in [(Mode::Main, "main"), (Mode::Nested, "nested")] {
            let text = inst(src, mode);
            let got = run(&text, name);
            assert_eq!(orig.out, got.out, "{name} mode, source {src:?}\ninstrumented: {text}");
            assert_eq!(got.refills, 0, "{src:?}");
        }
    }

    #[test]
    fn output_keeps_every_line() {
        let src =
            "local a = 1\n-- c\nfor i = 1, a do\n  a = a + i\nend\nlocal function f() return a end\nreturn f() -- tail";
        for mode in [Mode::Main, Mode::Nested] {
            let out = inst(src, mode);
            let lines: Vec<&str> = out.split('\n').collect();
            let orig: Vec<&str> = src.split('\n').collect();
            assert_eq!(lines.len(), orig.len() + 1);
            assert_eq!(*lines.last().unwrap(), "end");
            for (o, i) in orig.iter().zip(&lines) {
                let mut rest = i.chars();
                assert!(o.chars().all(|c| rest.any(|d| d == c)), "{o:?} not in {i:?}");
            }
        }
    }

    #[test]
    fn rejects_reserved_names_cdata_and_bytecode() {
        rejects("local __k_c = 1", 1, "reserved prefix");
        rejects("x = 1\nreturn t.__k_r", 2, "reserved prefix");
        rejects("__k_charge(1)", 1, "reserved prefix");
        assert!(instrument("return '__k_c', _k_c, __kc", Mode::Main).is_ok());
        for lit in [
            "1LL", "1ll", "0x10ull", "0X10ULL", "12i", "12I", "1uLL", "0x1p2i", "1_0LL",
        ] {
            rejects(&format!("\nreturn {lit}"), 2, "cdata literals");
        }
        rejects("return 1e", 1, "malformed number");
        rejects("return 0x", 1, "malformed number");
        rejects("return 1..2", 1, "malformed number");
        rejects("\x1bLJ\x02", 1, "bytecode");
        rejects("\u{feff}\x1bLJ", 1, "bytecode");
    }

    #[test]
    fn reports_syntax_errors_with_their_line() {
        rejects("x = = 1", 1, "unexpected symbol");
        rejects("\n\nlocal = 3", 3, "'<name>' expected");
        rejects("x = 'abc\ny = 1", 1, "unfinished string");
        rejects("x = 1\n--[[ never\nclosed", 3, "unfinished long comment");
        rejects("x = [==[\n]=]", 2, "unfinished long string");
        rejects("x = [=x", 1, "invalid long string delimiter");
        rejects("return '\\q'", 1, "invalid escape");
        rejects("return '\\u{110000}'", 1, "invalid escape");
        rejects("return '\\u{d800}'", 1, "invalid escape");
        rejects("f\n(g)", 2, "ambiguous syntax");
        rejects("return 1\nx = 2", 2, "'<eof>' expected");
        rejects("x = 1 $", 1, "unexpected symbol");
        rejects("x + = 1", 1, "'=' expected");
        rejects("x != 1", 1, "'=' expected");
        rejects("a ~> b", 1, "unexpected symbol");
        rejects("x = 1\n#5 junk\n", 2, "malformed line directive");
        rejects("x = 1\n#20\ny = = 2", 20, "unexpected symbol");
        rejects("local t = c ? a ? b : d : e", 1, "function arguments expected");
        rejects(
            &format!("return {}1{}", "(".repeat(300), ")".repeat(300)),
            1,
            "too many syntax levels",
        );
    }

    /// LuaJIT's own verdict and line for sources this rejects or accepts.
    #[test]
    fn syntax_verdicts_match_luajit() {
        for src in [
            "x = 1\n#20\ny = = 2",
            "local t = c ? a ? b : d : e",
            "local t = c ? a : b ? d : e",
            "x + = 1",
            "a, b?.c = 1, 2",
            "while true do break x = 1 end",
            "continue = 1 return continue",
            "x === 1",
            "local f = |a, b -> a",
            "return x -> x, 1",
        ] {
            let ours = instrument(src, Mode::Main);
            let theirs = run(src, "orig").out;
            match ours {
                Ok(_) => assert!(!theirs.starts_with("LOADERR"), "{src:?}: {theirs}"),
                Err(e) => assert!(
                    theirs.starts_with(&format!("LOADERR\tmod:{}:", e.line)),
                    "{src:?}: {e} vs {theirs}"
                ),
            }
        }
    }

    const CORPUS: &[&str] = &[
        // Long strings and comments that contain keywords.
        "local s = [[ end end\nfor ]] local t = [==[ ]] end ]=] ]==]\nreturn s .. t, #s",
        "-- end\n--[[ for i=1,2 do ]] local x = 1 --[==[\n while true do end\n]==] return x -- end",
        // Escapes.
        "return '\\z\n   a\\x41\\u{48}\\065\\\nb', \"q\\\"\\'\", '\\u{7FF}\\u{FFFF}\\u{10FFFF}'",
        // Functions, closures, methods.
        "local function mk(n) local c = 0 return function(d) c = c + (d or n) return c end end \
         local a, b = mk(2), mk(5) a() a(10) b() return a(), b()",
        "local a = {b = {}} function a.b:c(x) return self == a.b, x end \
         function a.f(y) return y * 2 end return a.b:c(7), a.f(4)",
        "local a = {b = {k = {d = function(self, s) return type(s) == 'table' and #s or s .. '!' end}}} \
         local c = 'k' return a.b[c]:d\"str\", a.b[c]:d[[long]], a.b[c]:d{1, 2, 3}",
        "local function f(x) return x + 1 end local function g(x) return f(x) * 2 end \
         local s = 0 for i = 1, 10 do s = s + g(i) end return s",
        // goto, labels, semicolons, varargs.
        "local i = 0 ::top:: i = i + 1 if i < 10 then goto top end return i",
        "local s = 0 for i = 1, 6 do if i % 2 == 0 then goto cont end s = s + i ::cont:: end return s",
        "local goto = 3 local t = {goto = 4} return goto + t.goto",
        "local a = 1; local b = 2;; local function f() return a + b; end; return f();",
        "local n = select('#', ...) local function f(...) return select('#', ...), ... end \
         return n, ..., f(1, nil, 3)",
        // Loops.
        "local t = {} for i = 10, 1, -3 do t[#t + 1] = i end local s = 0 \
         for i = 1, #t do s = s + t[i] end return s, #t",
        "local s = 0 for i = 1, 5 do for j = i, 5 do s = s + 1 end end return s",
        "local n, m = '4', 3 local s = 0 for i = 1, n do for j = 1, m do s = s + i * j end end return s",
        "local s = 0 for i = 1, 10 do if i > 4 then break end s = s + i end return s",
        "local function f() for i = 1, 10 do if i == 3 then return i end end end return f()",
        "local i, s = 0, 0 while i < 10 and s < 100 do i = i + 1 s = s + i end return i, s",
        "local i, s = 0, 0 while i < 100 do i = i + 3 s = s + i end while i >= 50 do i -= 7 end return i, s",
        "local i = 0 repeat local j = i i = i + 1 until j >= 5 return i",
        "local s = 0 for k, v in ipairs({4, 5, 6}) do s = s + k * v end \
         for k in pairs({a = 1}) do s = s .. k end return s",
        // Expressions.
        "return 2^-3^2, -2^2, not nil == true, 1 .. 2 .. 3, 'a' < 'b', 7 % 3, 2^3^2, -(-2)",
        "return 0x1p4 + 0xA.8p0, 1e2, .5, 3., 1_000_000, 0x_ff, 0b1010, 1_0.5",
        "local t = {1, 2; 3, [10] = 'x', y = 'z', f = function() return 9 end,} return #t, t[10], t.y, t.f()",
        "local n = 0 local function f(x) n = n + 1 end f\n{} f\n'x' return n",
        // Bitwise and C-style operators.
        "return 5 & 3, 5 | 3, 5 ~ 3, ~5, 1 << 4, 256 >> 4, -256 ~>> 4, 1 | 2 ~ 3 & 4 << 1",
        "local a, b = nil, 2 return true && 1, a || b, !a, !b, 1 != 2, !a == true, a && b || 'z'",
        "local t = {a = {b = 1, m = function(s) return s.b end}} \
         return t?.a?.b, t?.x?.y, t.a?.m and t.a:m(), t?.a:m?.(), t.x?.(), nil ?? 3, t.q ?? 'd', false ?? 4",
        "local x = 5 return x > 3 ? 'big' : 'small', (x < 3 ? 1 : x > 4 ? 2 : 3), x ? x + 1 : 0",
        // Short functions.
        "local f = x -> x * 2 local g = |a, b| -> a + b local h = || -> 7 local k = |...| -> select('#', ...) \
         local d = |x| -> do local y = x + 1 return y, y end return f(3), g(1, 2), h(), k(1, 2, 3), d(4)",
        "local t = {3, 1, 2} table.sort(t, |a, b| -> a > b) local m = |f| -> f(10) \
         return t[1], t[3], m(y -> y + 1), (|| -> 1)() + 1",
        "local c = true local f = c ? x -> x : x -> -x return f(2), (x -> x)(1)",
        "local function tw(f) return |x| -> f(f(x)) end return tw(x -> x * 3)(2)",
        // Compound assignment.
        "local a = 1 a += 2 a -= 1 a *= 6 a /= 4 a %= 5 local s = 'x' s ..= 'y' \
         local b = 6 b &= 3 b |= 8 b ~= 1 b <<= 2 b >>= 1 b ~>>= 1 \
         local t = {n = 1} t.n += 4 t['n'] *= 2 return a, s, b, t.n",
        "local t = {} t.x = 1 t?.x += 1 local u = nil u?.y = 5 return t.x, u",
        // continue, const, soft keywords.
        "local s = 0 for i = 1, 10 do if i % 2 == 0 then continue end s = s + i end \
         local j = 0 while j < 10 do j = j + 1 if j % 3 == 0 then continue end s = s + j end \
         repeat j = j - 1 if j > 5 then continue end s = s + 100 until j < 3 return s",
        "const a = 5 const b, c = 6, 7 const function f() return a + b + c end return f()",
        "local continue, const, goto = 1, 2, 3 const = const + 1 return continue + const + goto",
        "local t = {continue = 1, const = 2} return t.continue + t.const",
        // Line directives.
        "local a = 1\n#10\nlocal b = 2\nerror('eleven')",
        "#5 \"named\"\nlocal x = 1\nerror('six')",
        "x = 1\n#1\n#40\nreturn debug.getinfo(1, 'l').currentline",
        // Errors carry the right line.
        "local x = 1\n\nlocal s = [[\nmulti\nline]]\nerror('boom')",
        "local function f()\n  for i = 1, 2 do\n    local y = nil\n    return y.z\n  end\nend\nreturn f()",
        "local t = setmetatable({}, {__index = function(t, k) error('idx ' .. k) end})\nlocal x = 0\nfor i = 1, 3 do\n  x = x + t[i]\nend",
        "#!/usr/bin/env luajit\nreturn 'shebang'",
        "\u{feff}return 'bom'",
        "",
        "return",
    ];

    #[test]
    fn corpus_runs_identically() {
        for src in CORPUS {
            same(src);
        }
    }

    #[test]
    fn errors_keep_their_line() {
        let src = "local a = [[\n\n]] -- 3\nlocal function f(n)\n  --[==[\n  ]==]\n  \
                   while n > 0 do n = n - 1 end\n  for i = 1, 2 do\n    if i == 2 then\n      \
                   error('at ten')\n    end\n  end\nend\nf(3)";
        let orig = run(src, "orig");
        assert_eq!(orig.out, "false\tmod:10: at ten\n");
        assert_eq!(run(&main(src), "main").out, orig.out);
        let directive = "#7\nlocal x = 1\nerror('eight')";
        assert_eq!(run(directive, "orig").out, "false\tmod:8: eight\n");
        assert_eq!(run(&main(directive), "main").out, "false\tmod:8: eight\n");
        assert_eq!(instrument("#7\nlocal = 1", Mode::Main).unwrap_err().line, 7);
    }

    fn exhausts(src: &str) {
        for (mode, name) in [(Mode::Main, "main"), (Mode::Nested, "nested")] {
            let got = run_with(&inst(src, mode), name, 1000.0, 1000.0, 5);
            assert_eq!(got.out, "false\tbudget exhausted\n", "{name}: {src:?}");
            assert!(got.refills >= 1, "{src:?}");
        }
    }

    #[test]
    fn unbounded_work_calls_refill_repeatedly() {
        for src in [
            "while true do end",
            "repeat until false",
            "for i = 1, math.huge do end",
            "for k, v in function() return 1 end do end",
            "local function f() return f() end f()",
            "local function f(n) return 1 + f(n + 1) end f(1)",
            "::top:: goto top",
            "while true do continue end",
            "local i = 0 while i < 10 do continue end",
            "local f f = x -> f(x) f(1)",
            "local t = setmetatable({}, {__index = function(t, k) return t[k + 1] end}) return t[1]",
            "local function a() local function b() return a() end return b() end a()",
            "local g = function() end local function f() g() end g = f f()",
            "local t = {} function t.f() return t.f() end t.f()",
            "local mt = {__lt = function() return true end, __add = function(a) return a end} \
             local i, n = setmetatable({}, mt), setmetatable({}, mt) while i < n do i = i + 1 end",
        ] {
            for (mode, name) in [(Mode::Main, "main"), (Mode::Nested, "nested")] {
                let got = run_with(&inst(src, mode), name, 1000.0, 1000.0, 5);
                assert!(got.out.contains("budget exhausted"), "{name}: {src:?}: {}", got.out);
                assert_eq!(got.refills, 6, "{name}: {src:?}");
            }
        }
        // The module catches the refill's error, but every later check raises it again.
        let got = run_with(
            &main("local function f() return pcall(f) end return f()"),
            "main",
            1000.0,
            1000.0,
            5,
        );
        assert!(got.refills >= 6, "{}", got.out);
    }

    #[test]
    fn work_charged_in_advance_exhausts() {
        exhausts("local function f() ::top:: for i = 1, 1000000 do end goto top end f()");
        exhausts("local n = 10 while true do ::top:: for i = 1, n do end local n = 0 goto top end");
        exhausts("local a, b = 9007199254740992, 9007199254740994 for i = a, b do end");
        exhausts("for i = 1, 1, 0 do end");
        exhausts("local z = -0.0 for i = 2, 1, z do end");
        exhausts("local n = '1e9' for i = 1, n do end");
        exhausts("local i = 9007199254740992 while i < 9007199254740994 do i = i + 1 end");
        exhausts("local i = 0 while i < 1e9 do i = i + 1 end");
        // Each level calls the next twice: 2^40 calls, charged before the first.
        let mut chain = String::from("local function f0() end ");
        for k in 1..=40 {
            chain.push_str(&format!("local function f{k}() f{}() f{}() end ", k - 1, k - 1));
        }
        chain.push_str("f40()");
        exhausts(&chain);
    }

    fn cost(src: &str, mode: Mode) -> f64 {
        let name = if mode == Mode::Main { "main" } else { "nested" };
        let got = run_with(&inst(src, mode), name, 1e12, 0.0, 0);
        assert!(got.out.starts_with("true"), "{src:?}: {}", got.out);
        assert_eq!(got.refills, 0);
        1e12 - got.counter.unwrap()
    }

    #[test]
    fn nested_counted_loops_charge_once() {
        let src = "local x = 0 for i=1,1e6 do for j=1,1000 do x=x+1 end end return x";
        // main: `local x = 0` (4) + `for i=1,1e6 do end` (8) + `return x` (2);
        // outer body: `for j=1,1000 do end` (8); inner body: `x=x+1` (5).
        assert_eq!(cost(src, Mode::Main), 14.0 + 1e6 * (8.0 + 1000.0 * 5.0));
    }

    #[test]
    fn exact_costs() {
        let cases: &[(&str, f64)] = &[
            // main 14 + 3 outer trips × 8; inner checks charge 5 × (1 + 2 + 3).
            (
                "local s = 0 for i = 1, 3 do for j = 1, i do s = s + 1 end end return s",
                14.0 + 24.0 + 30.0,
            ),
            ("local n = '100000' for i = 1, n do end", 12.0 + 100000.0),
            ("for i = 1, 0 do for j = 1, 1, 0 do end end", 8.0),
            ("for i = 10, 1, -2 do end", 11.0 + 5.0),
            ("local t = {1, 2, 3} for i = 1, #t do end", 19.0 + 3.0),
            // main: local n = 10 (4) local function f ( ) end (6) f ( ) f ( ) (6) = 16; f is only
            // called directly, so each call charges its code `for i = 1 , n do end` (8) there, and
            // its loop checks itself: 10 × 1.
            (
                "local n = 10 local function f() for i = 1, n do end end f() f()",
                16.0 + 2.0 * (8.0 + 10.0),
            ),
            // main: local function f ( x ) end (7) local s = 0 (4) for i = 1 , 100 do end (8)
            // return s (2) = 21; per trip: s = f ( s ) (6) + f's `return x + 1` (4).
            (
                "local function f(x) return x + 1 end local s = 0 for i = 1, 100 do s = f(s) end return s",
                21.0 + 1000.0,
            ),
            // main: local i , s = 0 , 0 (8) while i < 1000 do end (6) return s (2) = 16;
            // per trip: i = i + 1 s = s + i (10) + the condition (3).
            (
                "local i, s = 0, 0 while i < 1000 do i = i + 1 s = s + i end return s",
                16.0 + 13000.0,
            ),
            // Trips from 10.5 down by 2 while > 0: 6, each `i -= 2` (4) + the condition (3).
            (
                "local i, s = 10.5, 0 while i > 0 do i -= 2 end return s",
                16.0 + 6.0 * 7.0,
            ),
            // `f` escapes, so it is charged at entry, `return x` (2) per call; main: local
            // function f ( x ) end (7) local g = f (4) return g ( 1 ) , g ( 2 ) (10).
            (
                "local function f(x) return x end local g = f return g(1), g(2)",
                21.0 + 4.0,
            ),
        ];
        for (src, expected) in cases {
            for mode in [Mode::Main, Mode::Nested] {
                assert_eq!(cost(src, mode), *expected, "{mode:?}: {src:?}");
            }
        }
    }

    #[test]
    fn credits_keep_costs_exact() {
        let cases: &[(&str, f64)] = &[
            // main: local t = { } (5) function t . f ( x ) end (8) return t . f ( 1 ) , t . f ( 2 )
            // (14), and a credit of `f`'s `return x` (2) per call site, so `f` charges nothing.
            (
                "local t = {} function t.f(x) return x end return t.f(1), t.f(2)",
                27.0 + 4.0,
            ),
            // Two functions are defined as `f`; the sites credit the cheaper (2) and the one
            // called, `return x + 1 + 1` (6), charges the remaining 4 per call. main adds
            // t . f = function ( x ) end (9).
            (
                "local t = {} function t.f(x) return x end t.f = function(x) return x + 1 + 1 end \
              return t.f(1), t.f(2)",
                36.0 + 4.0 + 8.0,
            ),
        ];
        for (src, expected) in cases {
            for mode in [Mode::Main, Mode::Nested] {
                assert_eq!(cost(src, mode), *expected, "{mode:?}: {src:?}");
            }
        }
    }

    #[test]
    fn credits_never_make_work_free() {
        // Credits meant for a cheap method spent on an expensive one, through a C function that
        // doesn't take them, and around mutual recursion through methods.
        for src in [
            "local t = {} function t.f() end local g g = function() return t.f() end t.f = g g()",
            "local o = {} function o:m() return pcall(self.m, self) end o:m()",
            "local a, b = {}, {} function a.f() return b.g() end function b.g() return a.f() end a.f()",
            "local A = {} function A.f() return A.f() end A.f()",
            "local t = {} function t.step() end function t.step2() t.step() return t.step2() end t.step2()",
        ] {
            for (mode, name) in [(Mode::Main, "main"), (Mode::Nested, "nested")] {
                let got = run_with(&inst(src, mode), name, 1000.0, 1000.0, 5);
                assert!(got.refills >= 6, "{name}: {src:?}: {}", got.out);
            }
        }
    }

    #[test]
    fn entry_checks_only_where_recursion_is_possible() {
        let out = main(
            "local function f(x) return x end local function g(n) if n > 0 then return g(n - 1) end end \
                        local h = function() end return f(1), g(2), h()",
        );
        let f = &out[out.find("function f(x)").unwrap()..];
        assert!(f.starts_with("function f(x) return x end"), "{out}");
        let g = &out[out.find("function g(n)").unwrap()..];
        assert!(g.starts_with("function g(n) __k_c=__k_c-13 "), "{out}");
        assert!(out.contains("return g(n - 1)") && out.contains("g(2)"), "{out}");
        let h = &out[out.find("h = function()").unwrap() + 4..];
        assert!(h.starts_with("function() __k_c=__k_c-"), "{out}");
    }

    #[test]
    fn library_shares_the_counter() {
        let module = "local x = 1\nerror('module line two')";
        let library = "local raw = ...\nlocal lib = {}\nfunction lib.probe()\n  __k_charge(1000)\n  \
                       __k_charge(-5)\n  __k_charge(0/0)\n  __k_charge('x')\n  for i = 1, 10 do end\n  \
                       error('library line nine')\nend\nreturn lib";
        let text = instrument_with_library(module, library).unwrap();
        let got = run_with(&text, "lib", 1e6, 0.0, 0);
        assert_eq!(
            got.out,
            "false\tmod:2: module line two\nfalse\tlibrary:9: library line nine\n"
        );
        // Module: local x = 1 (4) error ( '...' ) (4); library top level: local raw = ... (4)
        // local lib = { } (5) function lib . probe ( ) end (7) return lib (2); probe: the four
        // charge statements (19), the loop header (8) and the error call (4), 1000 charged,
        // and its loop 10 × 1.
        let spent = 1e6 - got.counter.unwrap();
        assert_eq!(spent, 8.0 + 18.0 + 31.0 + 1000.0 + 10.0, "{text}");
        let e = instrument_with_library(module, "local a = 1\nlocal = 2").unwrap_err();
        assert!(e.in_library && e.line == 2, "{e}");
        assert!(e.to_string().starts_with("library line 2"));
        let e = instrument_with_library(module, "local y = __k_c").unwrap_err();
        assert!(e.in_library && e.message.contains("reserved prefix"), "{e}");
        let e = instrument_with_library(module, "local y = __k_charge").unwrap_err();
        assert!(e.in_library && e.message.contains("statement"), "{e}");
        for bad in [
            "__k_entry(1)",
            "local function f() local x = 1 __k_entry(1) end",
            "local function f() do __k_entry(1) end end",
        ] {
            let e = instrument_with_library(module, bad).unwrap_err();
            assert!(e.in_library && e.message.contains("first statement"), "{bad}: {e}");
        }
        assert!(
            instrument("local function f() __k_entry(1) end", Mode::Main)
                .unwrap_err()
                .message
                .contains("reserved prefix")
        );
    }

    #[test]
    fn library_entry_marker_charges_once() {
        let library = "local lib = {}\nfunction lib.run(n)\n  __k_entry(n * 10)\n  for i = 1, n do end\n  return n\nend\n\
                       local function g(n) __k_entry(-1) return n end\nfunction lib.probe() return g(lib.run(7)) end\n\
                       return lib";
        let text = instrument_with_library("return 1", library).unwrap();
        // One charge: the entry cost (16, with the loop folded in) plus the author's cost.
        assert!(
            text.contains("function lib.run(n)\n  __k_c=__k_c-(16+__k_m(__k_n(1,n,1),1))-__k_p(n * 10) if"),
            "{text}"
        );
        // `g` is only called directly, so its callers charge its cost and its marker charges
        // only the author's cost.
        assert!(text.contains("local function g(n) __k_c=__k_c-__k_p(-1) if"), "{text}");
        let got = run_with(&text, "lib", 1e6, 0.0, 0);
        assert_eq!(got.out, "true\t1\ntrue\t7\n", "{text}");
        // module: return 1 (2); library top level: local lib = { } (5) function lib . run ( n )
        // end (8) local function g ( n ) end (7) function lib . probe ( ) end (7) return lib (2);
        // probe: return g ( lib . run ( 7 ) ) (10) + g's code (7); run: 16 + 7 trips × 1 + 70.
        assert_eq!(
            1e6 - got.counter.unwrap(),
            2.0 + 29.0 + 17.0 + 16.0 + 7.0 + 70.0,
            "{text}"
        );
    }

    #[test]
    fn library_functions_without_entry_checks() {
        let head = "local raw = ...\nlocal insert, rep, sub, select, tonumber = raw.table.insert, nil, nil, nil, nil\n\
                    local ins = raw.table.insert\nlocal rep = raw.string.rep\nlocal sub = raw.string.sub\n\
                    local sel = raw.select\nlocal num = raw.tonumber\nlocal ty = raw.type\nlocal K = 8\n\
                    local N = -2\nlocal M = 2 M = 3\nlocal lib = {}\n";
        let ok = [
            "function lib.insert(t, ...) __k_entry(false) return ins(t, ...) end",
            "function lib.rep(s, n, sep) __k_entry(false) __k_charge(#s * num(n)) return rep(s, n, sep) end",
            "function lib.kind(x) __k_entry(false) __k_charge(K * 2 + N) return ty(x) == 'table' end",
            "function lib.f(s, a, b) __k_entry(false) local n = sel('#', a, b) if n > 1 and s ~= nil then \
             return sub(s, 1, n) .. '!' elseif not a then return {n, s} else local x = n + 1 x = x * 2 return x end end",
        ];
        for body in ok {
            let library = format!("{head}{body}\nreturn lib");
            let text = instrument_with_library("return 1", &library).unwrap_or_else(|e| panic!("{e}: {body}"));
            assert!(text.contains("__k_p(false)"), "{text}");
        }
        let refused = [
            (
                "function lib.f(t) __k_entry(false) for i = 1, 2 do end end",
                "statement not allowed",
            ),
            (
                "function lib.f(t) __k_entry(false) while t do end end",
                "statement not allowed",
            ),
            (
                "function lib.f(t) __k_entry(false) ::a:: goto a end",
                "statement not allowed",
            ),
            ("function lib.f(t) __k_entry(false) return t.x end", "indexing"),
            ("function lib.f(t) __k_entry(false) return t:m() end", "indexing"),
            ("function lib.f(t) __k_entry(false) return lib.g(t) end", "indexing"),
            ("function lib.f(t) __k_entry(false) return print(t) end", "C functions"),
            ("function lib.f(t) __k_entry(false) return lib(t) end", "C functions"),
            (
                "function lib.f(s, n) __k_entry(false) __k_charge(#s * n) end",
                "metamethod",
            ),
            ("function lib.f(a) __k_entry(false) return -a end", "unary operator"),
            ("function lib.f(a, b) __k_entry(false) return a == b end", "metamethod"),
            ("function lib.f(a) __k_entry(false) return a .. 'x' end", "metamethod"),
            ("function lib.f(a) __k_entry(false) return '1' + 1 end", "metamethod"),
            (
                "function lib.f(a) __k_entry(false) return function() end end",
                "expression not allowed",
            ),
            ("function lib.f(a) __k_entry(false) return ins end", "only be called"),
            ("function lib.f(a) __k_entry(false) return undefined end", "globals"),
            ("function lib.f(a) __k_entry(false) lib = a end", "own locals"),
            (
                "function lib.f(a) __k_entry(false) return ins(a) end ins = print",
                "reassigned",
            ),
            ("function lib.f(a) __k_entry(false) __k_charge(M * 2) end", "metamethod"),
        ];
        for (body, why) in refused {
            let library = format!("{head}{body}\nreturn lib");
            let e = instrument_with_library("return 1", &library).expect_err(body);
            assert!(e.in_library && e.message.contains(why), "{body}: {e}");
        }
        let wrapped = format!(
            "local lib = (function(...)\n{head}function lib.insert(t, ...) __k_entry(false) return ins(t, ...) end\n\
             return lib end)(...)\nreturn lib"
        );
        instrument_with_library("return 1", &wrapped).unwrap_or_else(|e| panic!("{e}"));
        instrument_with_library("return 1", "local x\nlocal function f() local y local raw = ... end").unwrap();
        for not_once in [
            format!(
                "local mk = function(...)\n{head}function lib.insert(t) __k_entry(false) return ins(t) end return lib end\nreturn mk(...)"
            ),
            ("local lib = {} function lib.f(...) local raw = ... local ins = raw.table.insert \
                     local function g(t) __k_entry(false) return ins(t) end return g end\nreturn lib")
                .to_string(),
        ] {
            let e = instrument_with_library("return 1", &not_once).expect_err(&not_once);
            assert!(e.message.contains("C functions"), "{e}");
        }
        // Called from the module through `lib`, the function charges nothing itself: the
        // calling code's tokens cover it.
        let library = format!(
            "{head}function lib.probe() return lib.insert({{}}, 1) end\n\
                               function lib.insert(t, ...) __k_entry(false) return ins(t, ...) end\nreturn lib"
        );
        let text = instrument_with_library("return 1", &library).unwrap();
        let got = run_with(&text, "lib", 1e6, 0.0, 0);
        assert_eq!(got.out, "true\t1\ntrue\n", "{text}");
    }

    /// Median and spread over `runs` fresh states each, alternating original and instrumented.
    /// Run with `taskset -c 3 cargo test --release -- --ignored --nocapture overhead`.
    #[test]
    #[ignore]
    fn overhead() {
        let runs = 21;
        let benches = [
            (
                "nested counted loops",
                "local s = 0 for i = 1, 3000 do for j = 1, 30000 do s = s + (i * j) % 7 end end return s",
            ),
            (
                "dependent nested loops",
                "local s = 0 for i = 1, 12000 do for j = 1, i do s = s + j % 3 end end return s",
            ),
            (
                "ipairs loop",
                "local t = {} for i = 1, 1000 do t[i] = i end local s = 0 \
              for r = 1, 50000 do for _, v in ipairs(t) do s = s + v end end return s",
            ),
            (
                "pairs loop",
                "local t = {} for i = 1, 1000 do t['k' .. i] = i end local s = 0 \
              for r = 1, 20000 do for _, v in pairs(t) do s = s + v end end return s",
            ),
            (
                "while, tiny body",
                "local i, s = 0, 0 while i < 3e8 do i = i + 1 s = s + i % 3 end return s",
            ),
            (
                "while, realistic body",
                "local P = {} P.__index = P \
              local function new(x) return setmetatable({x = x, y = 0, log = {}}, P) end \
              function P:step(d) self.y = self.y + self.x * d return self.y end \
              local p, i, s, words = new(3), 0, 0, {'a', 'bb', 'ccc'} \
              while i < 2e7 do local w = words[i % 3 + 1] s = s + p:step(i % 7) + #w \
              if s > 1e9 then s = s - 1e9 end i = i + 1 end return s",
            ),
            (
                "ipairs, realistic body",
                "local t = {} for i = 1, 1000 do t[i] = {x = i, name = 'n' .. i} end local s, n = 0, 0 \
                 for r = 1, 20000 do for _, v in ipairs(t) do if v.x % 3 == 0 then s = s + v.x * 2 \
                 else n = n + #v.name end end end return s + n",
            ),
            (
                "fib(32)",
                "local function fib(n) if n < 2 then return n end return fib(n - 1) + fib(n - 2) end return fib(32)",
            ),
            (
                "method calls",
                "local V = {} V.__index = V \
              function V.new(x, y) return setmetatable({x = x, y = y}, V) end \
              function V:add(o) return V.new(self.x + o.x, self.y + o.y) end \
              function V:dot(o) return self.x * o.x + self.y * o.y end \
              local a, s = V.new(1, 2), 0 for i = 1, 5e6 do local b = V.new(i, -i) s = s + a:add(b):dot(b) end return s",
            ),
            (
                "string building",
                "local parts = {} for i = 1, 2e5 do parts[#parts + 1] = 'item' .. i .. ';' end \
              local s = table.concat(parts) local n = 0 for w in s:gmatch('item(%d+);') do n = n + #w end \
              return n + #string.rep('ab', 1e5)",
            ),
        ];
        println!("benchmark | original median (spread) | instrumented median (spread) | overhead");
        for (name, src) in benches {
            let text = main(src);
            let (mut a, mut b) = (Vec::new(), Vec::new());
            for _ in 0..runs {
                a.push(run_with(src, "orig", 0.0, 0.0, 0).time);
                b.push(run_with(&text, "main", 1e300, 1e300, 0).time);
            }
            let stat = |v: &mut Vec<f64>| {
                v.sort_by(f64::total_cmp);
                (v[v.len() / 2], v[v.len() * 9 / 10] - v[v.len() / 10])
            };
            let ((ma, sa), (mb, sb)) = (stat(&mut a), stat(&mut b));
            println!(
                "{name} | {:.2} ms ({:.2}) | {:.2} ms ({:.2}) | {:+.1}%",
                ma * 1e3,
                sa * 1e3,
                mb * 1e3,
                sb * 1e3,
                (mb / ma - 1.0) * 100.0
            );
        }
    }
}
