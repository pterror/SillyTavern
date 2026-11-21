//! Rewrites Lua module source so CPU budgets hold while LuaJIT runs it with the JIT on.
//!
//! LuaJIT's debug hooks don't fire inside compiled traces, so budget checks are written into
//! the source before it is loaded. A check subtracts a cost (in tokens) from a counter held in
//! an upvalue and asks the host for more when the counter goes negative. Checks sit at:
//! - every function entry (bounds recursion, tail calls included);
//! - the top of every `while`, `repeat` and generic-`for` body, and of every numeric `for`
//!   body whose trip count can't be computed up front;
//! - once before each numeric `for` whose trip count can be computed from its bounds, charging
//!   trips × body cost; counted loops nested inside it whose bounds are unchanged since the
//!   enclosing charge point fold into that one charge;
//! - before every backward `goto`, charging the cost of the region the label is in.
//!
//! The output is the input with text inserted only: no inserted text contains a newline and no
//! original byte is removed or moved, so every original token stays on its original line.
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
//! Both preludes read `math.floor`, `math.huge` and `tonumber` from the chunk's environment
//! when the chunk itself is called (before the original code runs) and use only those
//! captures afterwards. The environment at that moment must hold the genuine functions.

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
    /// 1-based line in the original source.
    pub line: u32,
    pub message: String,
}

impl fmt::Display for InstrumentError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "line {}: {}", self.line, self.message)
    }
}

impl fmt::Debug for InstrumentError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "InstrumentError {{ line: {}, message: {:?} }}",
            self.line, self.message
        )
    }
}

impl std::error::Error for InstrumentError {}

type Res<T> = Result<T, InstrumentError>;

fn fail<T>(line: u32, message: impl Into<String>) -> Res<T> {
    Err(InstrumentError {
        line,
        message: message.into(),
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
const HELPERS: &str = "local __k_floor, __k_huge, __k_tonumber = math.floor, math.huge, tonumber; \
local function __k_n(a, b, c) a, b, c = __k_tonumber(a), __k_tonumber(b), __k_tonumber(c) \
if not (a and b and c) then return 0 end local d \
if c > 0 then if not (a <= b) then return 0 end d = b - a \
elseif c < 0 then if not (a >= b) then return 0 end d = a - b c = -c \
elseif c == 0 then if a <= b or (1 / c < 0 and a >= b) then return __k_huge end return 0 \
else if a <= b or a >= b then return 1 end return 0 end \
if a < 0 then a = -a end if b < 0 then b = -b end if b > a then a = b end \
if c <= a * 0x1p-53 then return __k_huge end return __k_floor(d / c) + 1 end; \
local function __k_m(n, w) if n == 0 then return 0 end return n * w end; ";

fn prelude(mode: Mode) -> String {
    match mode {
        Mode::Main => format!(
            "local __k_c, __k_r = 0, ...; {HELPERS}return function() return __k_c end, \
             function(v) __k_c = v end, function(...)"
        ),
        Mode::Nested => format!("local __k_t = ...; {HELPERS}return function(...)"),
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
    let s = source.as_bytes();
    // LuaJIT skips a UTF-8 BOM only as the very first bytes, so the prelude goes after it.
    let code_start = if s.starts_with(b"\xEF\xBB\xBF") { 3 } else { 0 };
    if s.get(code_start) == Some(&0x1b) {
        return fail(1, "precompiled bytecode is not accepted");
    }
    let shebang = s[code_start..].starts_with(b"#!");
    let mut lexer = Lexer {
        s,
        i: code_start,
        line: 1,
        toks: Vec::new(),
    };
    if shebang {
        while lexer.peek(0).is_some_and(|c| c != b'\n' && c != b'\r') {
            lexer.i += 1;
        }
    } else if s.get(code_start) == Some(&b'#') {
        // LuaJIT treats a leading '#' that isn't "#!" like one following a newline.
        lexer.reject_line_directive()?;
    }
    let toks = lexer.run()?;
    let mut parser = Parser::new(source, toks);
    parser.chunk(code_start)?;
    let plan = parser.plan(mode)?;

    let mut out = String::with_capacity(source.len() + 1024);
    out.push_str(&source[..code_start]);
    out.push_str(&prelude(mode));
    out.push_str(&plan.main_check);
    if shebang {
        // The shebang line is no longer first, so it is commented out instead of skipped.
        out.push_str("--");
    }
    let mut last = code_start;
    for (pos, text) in &plan.inserts {
        out.push_str(&source[last..*pos]);
        out.push_str(text);
        last = *pos;
    }
    out.push_str(&source[last..]);
    // On its own line so a trailing `--` comment can't swallow it.
    out.push_str("\nend");
    Ok(out)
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
    Eq,
    Ne,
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

/// Hard keywords only: `goto` (and LuaJIT's `continue`/`const`) are soft keywords and lex as
/// names, as in LuaJIT.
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

struct Lexer<'a> {
    s: &'a [u8],
    i: usize,
    line: u32,
    toks: Vec<Tok>,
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

    /// At a '#' that starts a line: LuaJIT reads `#<digits>` there as a line directive,
    /// which renumbers lines and removes tokens.
    fn reject_line_directive(&self) -> Res<()> {
        let mut j = self.i + 1;
        while matches!(self.s.get(j), Some(b' ' | b'\t')) {
            j += 1;
        }
        if self.s.get(j).is_some_and(u8::is_ascii_digit) {
            return self.fail("line directives are not part of the dialect");
        }
        Ok(())
    }

    fn extension<X>(&self, tok: &str) -> Res<X> {
        self.fail(format!("'{tok}' is not part of the dialect"))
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
                    if self.peek(0) == Some(b'#') {
                        self.reject_line_directive()?;
                    }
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
                        None if w.starts_with(b"__k_") => {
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
                    Some(b'>') => return self.extension("->"),
                    _ => {
                        self.i += 1;
                        T::Minus
                    }
                },
                b'[' => match self.long_open() {
                    (_, Some(level)) => {
                        self.long_body(level, false)?;
                        T::Str
                    }
                    (0, None) => {
                        self.i += 1;
                        T::LBracket
                    }
                    _ => return self.fail("invalid long string delimiter"),
                },
                b'"' | b'\'' => {
                    self.string(c)?;
                    T::Str
                }
                b'.' => {
                    if self.peek(1) == Some(b'.') {
                        if self.peek(2) == Some(b'.') {
                            self.i += 3;
                            T::Dots
                        } else {
                            self.i += 2;
                            T::Concat
                        }
                    } else if self.peek(1).is_some_and(|d| d.is_ascii_digit()) {
                        self.i += 1;
                        self.number(start)?;
                        T::Number
                    } else {
                        self.i += 1;
                        T::Dot
                    }
                }
                b'=' => self.pair(b'=', T::Eq, T::Assign),
                b'<' => {
                    if self.peek(1) == Some(b'<') {
                        return self.extension("<<");
                    }
                    self.pair(b'=', T::Le, T::Lt)
                }
                b'>' => {
                    if self.peek(1) == Some(b'>') {
                        return self.extension(">>");
                    }
                    self.pair(b'=', T::Ge, T::Gt)
                }
                b'~' => match self.peek(1) {
                    Some(b'=') => {
                        self.i += 2;
                        T::Ne
                    }
                    Some(b'>') => return self.extension("~>>"),
                    _ => return self.extension("~"),
                },
                b':' => self.pair(b':', T::DColon, T::Colon),
                b'!' => return self.extension(if self.peek(1) == Some(b'=') { "!=" } else { "!" }),
                b'?' => {
                    return self.extension(match self.peek(1) {
                        Some(b'.') => "?.",
                        Some(b'?') => "??",
                        _ => "?",
                    });
                }
                b'&' => return self.extension(if self.peek(1) == Some(b'&') { "&&" } else { "&" }),
                b'|' => return self.extension(if self.peek(1) == Some(b'|') { "||" } else { "|" }),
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
                    self.i += 1;
                    t
                }
            };
            self.push(t, start, line);
        }
    }

    /// `second` after the current char gives `two` (both consumed), otherwise `one`.
    fn pair(&mut self, second: u8, two: T, one: T) -> T {
        if self.peek(1) == Some(second) {
            self.i += 2;
            two
        } else {
            self.i += 1;
            one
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
    /// the same characters as LuaJIT's `lex_number`, then validates the text.
    fn number(&mut self, start: usize) -> Res<()> {
        let mut exp_letter = b'e';
        let mut separators = false;
        let mut last;
        if self.s[self.i] == b'0' {
            self.i += 1;
            while self.peek(0) == Some(b'_') {
                self.i += 1;
                separators = true;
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
                if d == b'_' {
                    separators = true;
                } else {
                    last = d;
                }
                self.i += 1;
            } else {
                break;
            }
        }
        if separators {
            return self.fail("digit separators are not part of the dialect");
        }
        let text = &self.s[start..self.i];
        if plain_number(text) {
            return Ok(());
        }
        let lower = text.to_ascii_lowercase();
        for suffix in [&b"ull"[..], b"ll", b"i"] {
            if lower.ends_with(suffix) && plain_number(&text[..text.len() - suffix.len()]) {
                return self.fail("cdata literals are not part of the dialect");
            }
        }
        self.fail(format!("malformed number near '{}'", String::from_utf8_lossy(text)))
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

struct Decl {
    /// Byte offset of the declaring name.
    pos: usize,
    assigned: bool,
}

#[derive(Clone, Copy)]
enum BoundKind {
    /// A numeric literal, possibly negated.
    Lit,
    Local(usize),
    /// `#` applied to a local.
    Len,
    Complex,
}

struct Bound {
    /// The expression rebuilt from its tokens (no comments or line breaks).
    text: String,
    kind: BoundKind,
}

struct Loop {
    /// Byte offset of the `for`/`while`/`repeat` keyword.
    stmt_pos: usize,
    numeric: bool,
    bounds: Vec<Bound>,
    /// A `break` at this loop's level, or any `goto`/`return` in its body.
    exits_early: bool,
    body: usize,
}

enum Child {
    /// A function body region.
    Func(usize),
    Loop(usize),
}

/// A function body or loop body: the unit whose straight cost is charged together.
struct Region {
    tok_start: usize,
    tok_end: usize,
    /// Tokens inside regions nested directly in this one.
    excluded: usize,
    /// Functions and loops directly inside (not inside a nested region).
    children: Vec<Child>,
    /// Byte offset where this region's check goes.
    insert: usize,
    /// Locals declared before this offset are in scope with their value wherever this
    /// region's charge is evaluated.
    frontier: usize,
}

enum Suffixed {
    Name(Option<usize>),
    Index,
    Call,
    Paren,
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
    decls: Vec<Decl>,
    scopes: Vec<Vec<(&'a str, usize)>>,
    regions: Vec<Region>,
    region_stack: Vec<usize>,
    loops: Vec<Loop>,
    /// Loops enclosing the current position within the current function.
    loop_stack: Vec<usize>,
    /// Parent of each block within its function; `None` for a function's outermost block.
    block_parent: Vec<Option<usize>>,
    block_stack: Vec<usize>,
    /// (block, label) -> (byte offset of `::`, region).
    labels: HashMap<(usize, &'a str), (usize, usize)>,
    gotos: Vec<Goto<'a>>,
}

fn is_block_end(t: T) -> bool {
    matches!(t, T::Else | T::Elseif | T::End | T::Until | T::Eof)
}

/// Lua 5.1 binary operator priorities (left, right).
fn binop(t: T) -> Option<(u8, u8)> {
    Some(match t {
        T::Or => (1, 1),
        T::And => (2, 2),
        T::Eq | T::Ne | T::Lt | T::Le | T::Gt | T::Ge => (3, 3),
        T::Concat => (5, 4),
        T::Plus | T::Minus => (6, 6),
        T::Star | T::Slash | T::Percent => (7, 7),
        T::Caret => (10, 9),
        _ => return None,
    })
}

const UNARY_PRIORITY: u8 = 8;

impl<'a> Parser<'a> {
    fn new(src: &'a str, toks: Vec<Tok>) -> Self {
        Parser {
            src,
            toks,
            p: 0,
            depth: 0,
            decls: Vec::new(),
            scopes: Vec::new(),
            regions: Vec::new(),
            region_stack: Vec::new(),
            loops: Vec::new(),
            loop_stack: Vec::new(),
            block_parent: Vec::new(),
            block_stack: Vec::new(),
            labels: HashMap::new(),
            gotos: Vec::new(),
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

    fn declare(&mut self, name: &'a str, pos: usize) {
        let id = self.decls.len();
        self.decls.push(Decl { pos, assigned: false });
        self.scopes.last_mut().expect("a block is open").push((name, id));
    }

    fn resolve(&self, name: &str) -> Option<usize> {
        self.scopes
            .iter()
            .rev()
            .flat_map(|s| s.iter().rev())
            .find(|(n, _)| *n == name)
            .map(|&(_, id)| id)
    }

    fn current_region(&self) -> usize {
        *self.region_stack.last().expect("a region is open")
    }

    fn open_region(&mut self, insert: usize, frontier: usize) -> usize {
        let id = self.regions.len();
        self.regions.push(Region {
            tok_start: self.p,
            tok_end: self.p,
            excluded: 0,
            children: Vec::new(),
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

    fn block(&mut self) -> Res<()> {
        loop {
            match self.t() {
                t if is_block_end(t) => return Ok(()),
                T::Semi => {
                    self.advance();
                }
                T::Return => {
                    self.advance();
                    self.exit_all_loops();
                    if !(is_block_end(self.t()) || self.t() == T::Semi) {
                        self.explist()?;
                    }
                    return self.final_statement_end();
                }
                T::Break => {
                    self.advance();
                    if let Some(&l) = self.loop_stack.last() {
                        self.loops[l].exits_early = true;
                    }
                    return self.final_statement_end();
                }
                _ => self.statement()?,
            }
        }
    }

    /// `return` and `break` must end their block (LuaJIT in 5.1 mode).
    fn final_statement_end(&mut self) -> Res<()> {
        while self.t() == T::Semi {
            self.advance();
        }
        if is_block_end(self.t()) {
            Ok(())
        } else {
            let closer = if self.block_stack.len() == 1 { "<eof>" } else { "end" };
            self.error(format!("'{closer}' expected near {}", self.near()))
        }
    }

    fn scoped_block(&mut self) -> Res<()> {
        self.open_block(false);
        self.block()?;
        self.close_block();
        Ok(())
    }

    fn statement(&mut self) -> Res<()> {
        self.enter()?;
        match self.t() {
            T::If => {
                self.advance();
                self.expr()?;
                self.expect(T::Then, "then")?;
                self.scoped_block()?;
                while self.t() == T::Elseif {
                    self.advance();
                    self.expr()?;
                    self.expect(T::Then, "then")?;
                    self.scoped_block()?;
                }
                if self.t() == T::Else {
                    self.advance();
                    self.scoped_block()?;
                }
                self.expect(T::End, "end")?;
            }
            T::While => {
                let kw = self.advance();
                self.expr()?;
                let d = self.expect(T::Do, "do")?;
                self.loop_body(kw.start, d.end, false, Vec::new(), &[])?;
                self.expect(T::End, "end")?;
            }
            T::Do => {
                self.advance();
                self.scoped_block()?;
                self.expect(T::End, "end")?;
            }
            T::For => self.for_statement()?,
            T::Repeat => {
                let kw = self.advance();
                self.begin_loop(kw.start, kw.end, false, Vec::new());
                self.open_block(false);
                self.block()?;
                self.end_loop();
                self.expect(T::Until, "until")?;
                // The condition sees the body's locals but runs outside the body region.
                self.expr()?;
                self.close_block();
            }
            T::Function => {
                self.advance();
                let name = self.expect(T::Name, "<name>")?;
                let mut plain = true;
                let mut method = false;
                while self.t() == T::Dot {
                    self.advance();
                    self.expect(T::Name, "<name>")?;
                    plain = false;
                }
                if self.t() == T::Colon {
                    self.advance();
                    self.expect(T::Name, "<name>")?;
                    plain = false;
                    method = true;
                }
                if plain && let Some(d) = self.resolve(self.text(name)) {
                    self.decls[d].assigned = true;
                }
                self.func_body(method)?;
            }
            T::Local => {
                self.advance();
                if self.t() == T::Function {
                    self.advance();
                    let name = self.expect(T::Name, "<name>")?;
                    self.declare(self.text(name), name.start);
                    self.func_body(false)?;
                } else {
                    let mut names = vec![self.expect(T::Name, "<name>")?];
                    while self.t() == T::Comma {
                        self.advance();
                        names.push(self.expect(T::Name, "<name>")?);
                    }
                    if self.t() == T::Assign {
                        self.advance();
                        self.explist()?;
                    }
                    for n in names {
                        self.declare(self.text(n), n.start);
                    }
                }
            }
            T::DColon => {
                let open = self.advance();
                let name = self.expect(T::Name, "<name>")?;
                self.expect(T::DColon, "::")?;
                let block = *self.block_stack.last().expect("a block is open");
                let region = self.current_region();
                self.labels
                    .entry((block, self.text(name)))
                    .or_insert((open.start, region));
            }
            T::Name if self.text(self.tok()) == "goto" && self.peek_t(1) == T::Name => {
                let kw = self.advance();
                let label = self.advance();
                let block = *self.block_stack.last().expect("a block is open");
                self.gotos.push(Goto {
                    block,
                    label: self.text(label),
                    pos: kw.start,
                });
                self.exit_all_loops();
            }
            _ => self.expr_statement()?,
        }
        self.leave();
        Ok(())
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
            self.loop_body(kw.start, d.end, true, bounds, &[first])?;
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
            self.loop_body(kw.start, d.end, false, Vec::new(), &names)?;
        }
        self.expect(T::End, "end")?;
        Ok(())
    }

    fn bound(&mut self) -> Res<Bound> {
        let s = self.p;
        self.expr()?;
        let toks = &self.toks[s..self.p];
        let text = |k: &Tok| self.text(*k);
        Ok(match toks {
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
        })
    }

    fn begin_loop(&mut self, stmt_pos: usize, insert: usize, numeric: bool, bounds: Vec<Bound>) {
        let parent = self.current_region();
        let body = self.open_region(insert, stmt_pos);
        let id = self.loops.len();
        self.loops.push(Loop {
            stmt_pos,
            numeric,
            bounds,
            exits_early: false,
            body,
        });
        self.regions[parent].children.push(Child::Loop(id));
        self.loop_stack.push(id);
    }

    fn end_loop(&mut self) {
        self.loop_stack.pop();
        self.close_region();
    }

    fn loop_body(
        &mut self,
        stmt_pos: usize,
        insert: usize,
        numeric: bool,
        bounds: Vec<Bound>,
        vars: &[Tok],
    ) -> Res<()> {
        self.begin_loop(stmt_pos, insert, numeric, bounds);
        self.open_block(false);
        for &v in vars {
            self.declare(self.text(v), v.start);
        }
        self.block()?;
        self.close_block();
        self.end_loop();
        Ok(())
    }

    fn func_body(&mut self, method: bool) -> Res<()> {
        self.enter()?;
        let lp = self.expect(T::LParen, "(")?;
        let outer_loops = std::mem::take(&mut self.loop_stack);
        self.open_block(true);
        if method {
            self.declare("self", lp.start);
        }
        if self.t() != T::RParen {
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
        let rp = self.expect(T::RParen, ")")?;
        let parent = self.current_region();
        let body = self.open_region(rp.end, rp.end);
        self.regions[parent].children.push(Child::Func(body));
        self.block()?;
        self.close_region();
        self.expect(T::End, "end")?;
        self.close_block();
        self.loop_stack = outer_loops;
        self.leave();
        Ok(())
    }

    fn expr_statement(&mut self) -> Res<()> {
        let first = self.suffixed()?;
        if matches!(self.t(), T::Assign | T::Comma) {
            let mut targets = vec![first];
            while self.t() == T::Comma {
                self.advance();
                targets.push(self.suffixed()?);
            }
            for target in &targets {
                match target {
                    Suffixed::Name(Some(d)) => self.decls[*d].assigned = true,
                    Suffixed::Name(None) | Suffixed::Index => {}
                    Suffixed::Call | Suffixed::Paren => {
                        return self.error(format!("syntax error near {}", self.near()));
                    }
                }
            }
            self.expect(T::Assign, "=")?;
            self.explist()
        } else if matches!(first, Suffixed::Call) {
            Ok(())
        } else {
            self.error(format!("syntax error near {}", self.near()))
        }
    }

    fn explist(&mut self) -> Res<()> {
        self.expr()?;
        while self.t() == T::Comma {
            self.advance();
            self.expr()?;
        }
        Ok(())
    }

    fn expr(&mut self) -> Res<()> {
        self.subexpr(0)
    }

    fn subexpr(&mut self, limit: u8) -> Res<()> {
        self.enter()?;
        if matches!(self.t(), T::Not | T::Minus | T::Hash) {
            self.advance();
            self.subexpr(UNARY_PRIORITY)?;
        } else {
            self.simple()?;
        }
        while let Some((left, right)) = binop(self.t()) {
            if left <= limit {
                break;
            }
            self.advance();
            self.subexpr(right)?;
        }
        self.leave();
        Ok(())
    }

    fn simple(&mut self) -> Res<()> {
        match self.t() {
            T::Number | T::Str | T::Nil | T::True | T::False | T::Dots => {
                self.advance();
            }
            T::LBrace => self.table()?,
            T::Function => {
                self.advance();
                self.func_body(false)?;
            }
            _ => {
                self.suffixed()?;
            }
        }
        Ok(())
    }

    fn suffixed(&mut self) -> Res<Suffixed> {
        let mut kind = match self.t() {
            T::Name => {
                let k = self.advance();
                Suffixed::Name(self.resolve(self.text(k)))
            }
            T::LParen => {
                self.advance();
                self.expr()?;
                self.expect(T::RParen, ")")?;
                Suffixed::Paren
            }
            _ => return self.error(format!("unexpected symbol near {}", self.near())),
        };
        loop {
            match self.t() {
                T::Dot => {
                    self.advance();
                    self.expect(T::Name, "<name>")?;
                    kind = Suffixed::Index;
                }
                T::LBracket => {
                    self.advance();
                    self.expr()?;
                    self.expect(T::RBracket, "]")?;
                    kind = Suffixed::Index;
                }
                T::Colon => {
                    self.advance();
                    self.expect(T::Name, "<name>")?;
                    self.call_args()?;
                    kind = Suffixed::Call;
                }
                T::LParen | T::LBrace | T::Str => {
                    self.call_args()?;
                    kind = Suffixed::Call;
                }
                _ => return Ok(kind),
            }
        }
    }

    fn call_args(&mut self) -> Res<()> {
        match self.t() {
            T::LParen => {
                if self.tok().line != self.toks[self.p - 1].end_line {
                    return self.error("ambiguous syntax (function call x new statement) near '('");
                }
                self.advance();
                if self.t() != T::RParen {
                    self.explist()?;
                }
                self.expect(T::RParen, ")")?;
            }
            T::LBrace => self.table()?,
            T::Str => {
                self.advance();
            }
            _ => return self.error(format!("function arguments expected near {}", self.near())),
        }
        Ok(())
    }

    fn table(&mut self) -> Res<()> {
        self.expect(T::LBrace, "{")?;
        while self.t() != T::RBrace {
            match self.t() {
                T::LBracket => {
                    self.advance();
                    self.expr()?;
                    self.expect(T::RBracket, "]")?;
                    self.expect(T::Assign, "=")?;
                    self.expr()?;
                }
                T::Name if self.peek_t(1) == T::Assign => {
                    self.advance();
                    self.advance();
                    self.expr()?;
                }
                _ => self.expr()?,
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

struct Plan {
    main_check: String,
    /// (byte offset, text), sorted by offset.
    inserts: Vec<(usize, String)>,
}

struct Charges {
    /// Cost charged at the start of each region that is a charge point.
    region: Vec<Option<Cost>>,
    /// Checks before counted loops not folded into an enclosing charge.
    before_loop: Vec<(usize, Cost)>,
}

impl Parser<'_> {
    fn counted(&self, l: &Loop) -> bool {
        l.numeric && !l.exits_early && l.bounds.iter().all(|b| !matches!(b.kind, BoundKind::Complex))
    }

    /// Every bound has the same value at `frontier` as when the loop starts.
    fn stable(&self, l: &Loop, frontier: usize) -> bool {
        l.bounds.iter().all(|b| match b.kind {
            BoundKind::Lit => true,
            BoundKind::Local(d) => self.decls[d].pos < frontier && !self.decls[d].assigned,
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

    /// The cost of one pass over region `r`, evaluated where locals declared before
    /// `frontier` are visible; schedules the checks of everything inside it that isn't folded.
    fn region_cost(&self, r: usize, frontier: usize, out: &mut Charges) -> Cost {
        let reg = &self.regions[r];
        let straight = (reg.tok_end - reg.tok_start - reg.excluded).max(1);
        let mut cost = Cost {
            k: straight as u64,
            iters: Vec::new(),
        };
        for child in &reg.children {
            match *child {
                Child::Func(body) => {
                    let c = self.region_cost(body, self.regions[body].frontier, out);
                    out.region[body] = Some(c);
                }
                Child::Loop(l) => {
                    let lp = &self.loops[l];
                    if self.counted(lp) {
                        if self.stable(lp, frontier) {
                            let body = self.region_cost(lp.body, frontier, out);
                            cost.iters.push((Self::trip_args(lp), body));
                        } else {
                            let body = self.region_cost(lp.body, lp.stmt_pos, out);
                            let own = Cost {
                                k: 0,
                                iters: vec![(Self::trip_args(lp), body)],
                            };
                            out.before_loop.push((lp.stmt_pos, own));
                        }
                    } else {
                        let c = self.region_cost(lp.body, lp.stmt_pos, out);
                        out.region[lp.body] = Some(c);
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

    fn plan(&self, mode: Mode) -> Res<Plan> {
        let mut charges = Charges {
            region: vec![None; self.regions.len()],
            before_loop: Vec::new(),
        };
        let main = self.region_cost(0, 0, &mut charges);
        charges.region[0] = Some(main);

        // A backward goto re-runs part of the label's region, so it charges that region's
        // cost again. A non-constant cost is computed once at the region's start and kept in
        // a local: at the goto the bound names may be shadowed by locals declared since.
        let mut cached: Vec<Option<String>> = vec![None; self.regions.len()];
        let mut inserts = Vec::new();
        for g in &self.gotos {
            let Some((label_pos, region)) = self.find_label(g) else {
                continue;
            };
            if label_pos > g.pos {
                continue;
            }
            let Some(cost) = &charges.region[region] else {
                return fail(1, "internal error: goto target outside a charged region");
            };
            if cost.constant() {
                inserts.push((g.pos, check(mode, &cost.render(), true)));
            } else {
                let next = cached.iter().flatten().count();
                let var = cached[region].get_or_insert_with(|| format!("__k_g{next}")).clone();
                inserts.push((g.pos, check(mode, &var, true)));
            }
        }

        let region_check = |r: usize, cost: &Cost| match &cached[r] {
            Some(var) => format!(" local {var}={}{}", cost.render(), check(mode, var, true)),
            None => check(mode, &cost.render(), cost.constant()),
        };
        let mut main_check = String::new();
        for (r, cost) in charges.region.iter().enumerate() {
            let Some(cost) = cost else { continue };
            if r == 0 {
                main_check = region_check(0, cost);
            } else {
                inserts.push((self.regions[r].insert, region_check(r, cost)));
            }
        }
        for (pos, cost) in &charges.before_loop {
            inserts.push((*pos, check(mode, &cost.render(), false)));
        }
        inserts.sort_by_key(|(pos, _)| *pos);
        Ok(Plan { main_check, inserts })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::path::Path;
    use std::process::{Command, Stdio};

    const LUAJIT: &str = "/run/current-system/sw/bin/luajit";

    fn luajit() -> Option<&'static str> {
        if Path::new(LUAJIT).exists() {
            Some(LUAJIT)
        } else {
            eprintln!("skipping: {LUAJIT} not found");
            None
        }
    }

    /// Loads stdin as chunk "mod" and runs it. `orig` calls the chunk itself; `main` and
    /// `nested` follow the loader contracts with a counter starting at START, a refill that
    /// adds ALLOW and raises once called more than MAXREFILL times or when ALLOW can't
    /// cover the debt.
    const HARNESS: &str = r##"
local MODE, START, ALLOW, MAXREFILL = "@MODE@", @START@, @ALLOW@, @MAXREFILL@
local src = io.read("*a")
local f, e = loadstring(src, "=mod")
if not f then print("LOADERR\t" .. tostring(e)) return end
local refills = 0
local function refill(c)
  refills = refills + 1
  if refills > MAXREFILL or c + ALLOW < 0 then error("budget exhausted", 0) end
  return c + ALLOW
end
local get, body
if MODE == "orig" then
  body = f
elseif MODE == "main" then
  local set
  get, set, body = f(refill)
  set(START)
else
  local cnt = START
  get = function() return cnt end
  body = f(function(c) cnt = cnt - c if cnt < 0 then cnt = refill(cnt) end end)
end
local function show(ok, ...)
  local t = {}
  for i = 1, select("#", ...) do t[i] = tostring((select(i, ...))) end
  print((ok and "OK" or "ERR") .. "\t" .. table.concat(t, "\t"))
end
local t0 = os.clock()
show(pcall(body, "a1", "a2"))
local dt = os.clock() - t0
print("REFILLS\t" .. refills)
if get then print(("COUNTER\t%.17g"):format(get())) end
print(("TIME\t%.6f"):format(dt))
"##;

    struct Run {
        /// Everything the chunk printed plus the result line.
        out: String,
        refills: u64,
        counter: Option<f64>,
        time: f64,
    }

    fn run_with(bin: &str, chunk: &str, mode: &str, start: f64, allow: f64, max: u64) -> Run {
        let harness = HARNESS
            .replace("@MODE@", mode)
            .replace("@START@", &format!("{start:?}"))
            .replace("@ALLOW@", &format!("{allow:?}"))
            .replace("@MAXREFILL@", &max.to_string());
        let mut child = Command::new(bin)
            .arg("-e")
            .arg(harness)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("luajit starts");
        child.stdin.take().unwrap().write_all(chunk.as_bytes()).unwrap();
        let output = child.wait_with_output().unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
        assert!(
            output.status.success(),
            "luajit failed: {stdout}{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let mut run = Run {
            out: String::new(),
            refills: 0,
            counter: None,
            time: 0.0,
        };
        for line in stdout.lines() {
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

    fn run(bin: &str, chunk: &str, mode: &str) -> Run {
        run_with(bin, chunk, mode, 1e15, 1e15, 1000)
    }

    fn main(src: &str) -> String {
        instrument(src, Mode::Main).unwrap_or_else(|e| panic!("{e} in {src:?}"))
    }

    fn rejects(src: &str, line: u32, fragment: &str) {
        let e = instrument(src, Mode::Main).expect_err(src);
        assert_eq!(e.line, line, "{e} for {src:?}");
        assert!(e.message.contains(fragment), "{e} for {src:?}");
    }

    #[test]
    fn output_is_input_with_insertions_on_the_same_lines() {
        let src = "local a = 1\n-- c\nfor i = 1, a do\n  a = a + i\nend\nreturn a -- tail";
        for mode in [Mode::Main, Mode::Nested] {
            let out = instrument(src, mode).unwrap();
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
    fn rejects_reserved_names() {
        rejects("local __k_c = 1", 1, "reserved prefix");
        rejects("x = 1\nreturn t.__k_r", 2, "reserved prefix");
        rejects("local t = {__k_n = 1}", 1, "reserved prefix");
        assert!(instrument("return '__k_c', _k_c, __kc", Mode::Main).is_ok());
    }

    #[test]
    fn rejects_cdata_literals() {
        for lit in [
            "1LL", "1ll", "0x10ull", "0X10ULL", "12i", "12I", "1uLL", "0x1p2i", "1e5LL",
        ] {
            rejects(&format!("\nreturn {lit}"), 2, "cdata literals");
        }
        rejects("return 1e", 1, "malformed number");
        rejects("return 0x", 1, "malformed number");
        rejects("return 1..2", 1, "malformed number");
        rejects("return 1_000", 1, "digit separators");
        assert!(instrument("return 1e+5, 0x1p-4, .5, 3., 0xA.8p0, 08, 0b101, 0xep1", Mode::Main).is_ok());
    }

    #[test]
    fn rejects_bytecode_and_extensions() {
        rejects("\x1bLJ\x02", 1, "bytecode");
        rejects("\u{feff}\x1bLJ", 1, "bytecode");
        rejects("return 1 != 2", 1, "'!='");
        rejects("return a && b", 1, "'&&'");
        rejects("return a ?? b", 1, "'??'");
        rejects("return a?.b", 1, "'?.'");
        rejects("return 1 << 2", 1, "'<<'");
        rejects("return ~1", 1, "'~'");
        rejects("return 1 | 2", 1, "'|'");
        rejects("local f = x -> x", 1, "'->'");
        rejects("x = 1\n#5\nerror('e')", 2, "line directives");
        rejects("#5\nreturn 1", 1, "line directives");
        rejects("x = 1\n  y = 2\nwhile true do continue end", 3, "syntax error");
        rejects("const x = 1", 1, "syntax error");
        rejects("x += 1", 1, "syntax error");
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
        rejects("return '\\300'", 1, "invalid escape");
        rejects("return '\\u{110000}'", 1, "invalid escape");
        rejects("return '\\u{d800}'", 1, "invalid escape");
        rejects("while true do break x = 1 end", 1, "'end' expected");
        rejects("f\n(g)", 2, "ambiguous syntax");
        rejects("return 1\nx = 2", 2, "'<eof>' expected");
        rejects("x = 1 $", 1, "unexpected symbol");
        rejects(
            &format!("return {}1{}", "(".repeat(300), ")".repeat(300)),
            1,
            "too many syntax levels",
        );
    }

    const CORPUS: &[&str] = &[
        // Long strings and comments that contain keywords.
        "local s = [[ end end\nfor ]] local t = [==[ ]] end ]=] ]==]\nreturn s .. t, #s",
        "-- end\n--[[ for i=1,2 do ]] local x = 1 --[==[\n while true do end\n]==] return x -- end",
        "--[=[ ]] ]=] return 'a' --[[x]] .. 'b'",
        // Escapes.
        "return '\\z\n   a\\x41\\u{48}\\065\\\nb', \"q\\\"\\'\", '\\u{7FF}\\u{FFFF}\\u{10FFFF}'",
        // Nested functions and closures.
        "local function mk(n) local c = 0 return function(d) c = c + (d or n) return c end end \
         local a, b = mk(2), mk(5) a() a(10) b() return a(), b()",
        // Method definitions and calls.
        "local a = {b = {}} function a.b:c(x) return self == a.b, x end \
         function a.f(y) return y * 2 end return a.b:c(7), a.f(4)",
        "local a = {b = {k = {d = function(self, s) return type(s) == 'table' and #s or s .. '!' end}}} \
         local c = 'k' return a.b[c]:d\"str\", a.b[c]:d[[long]], a.b[c]:d{1, 2, 3}",
        // goto and labels.
        "local i = 0 ::top:: i = i + 1 if i < 10 then goto top end return i",
        "local s = 0 for i = 1, 6 do if i % 2 == 0 then goto cont end s = s + i ::cont:: end return s",
        "local n = 0 do goto skip end n = 99 ::skip:: return n",
        "local goto = 3 local t = {goto = 4} return goto + t.goto",
        // Semicolons.
        "local a = 1; local b = 2; local function f() return a + b; end; return f();",
        // Varargs.
        "local n = select('#', ...) local function f(...) return select('#', ...), ... end \
         return n, ..., f(1, nil, 3)",
        // Numeric for variants.
        "local t = {} for i = 10, 1, -3 do t[#t + 1] = i end local s = 0 \
         for i = 1, #t do s = s + t[i] end return s, #t",
        "local s = 0 for i = 1, 5 do for j = i, 5 do s = s + 1 end end return s",
        "local n, m = '4', 3 local s = 0 for i = 1, n do for j = 1, m do s = s + i * j end end return s",
        "local s = 0 for i = 1, 10 do if i > 4 then break end s = s + i end return s",
        "local function f() for i = 1, 10 do if i == 3 then return i end end end return f()",
        "local s = 0 for i = 1.5, 3.5, 0.5 do s = s + i end for i = 3, 1 do s = s + 100 end return s",
        "local x = 0 for i = 1, 3 do for j = 1, 3 do if j == 2 then break end x = x + 1 end end return x",
        // Bounds assigned elsewhere.
        "local n = 3 local function g() n = 10 end \
         local function f() local s = 0 for i = 1, n do s = s + 1 end return s end \
         local a = f() g() return a, f()",
        "local n = 5 local function f() local s = 0 for i = 1, n do s = s + i end return s end return f()",
        // while / repeat / generic for.
        "local i, s = 0, 0 while i < 10 and s < 100 do i = i + 1 s = s + i end return i, s",
        "local i = 0 repeat local j = i i = i + 1 until j >= 5 return i",
        "local s = 0 for k, v in ipairs({4, 5, 6}) do s = s + k * v end \
         for k in pairs({a = 1}) do s = s .. k end return s",
        // Expressions.
        "return 2^-3^2, -2^2, not nil == true, 1 .. 2 .. 3, 'a' < 'b', 7 % 3, 2^3^2, -(-2)",
        "return 0x1p4 + 0xA.8p0, 1e2, .5, 3.",
        "local t = {1, 2; 3, [10] = 'x', y = 'z', f = function() return 9 end,} \
         return #t, t[10], t.y, t.f()",
        "local n = 0 local function f(x) n = n + 1 end f\n{} f\n'x' return n",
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
        let Some(bin) = luajit() else { return };
        for src in CORPUS {
            let orig = run(bin, src, "orig");
            assert!(!orig.out.starts_with("LOADERR"), "{src:?}: {}", orig.out);
            for (mode, name) in [(Mode::Main, "main"), (Mode::Nested, "nested")] {
                let inst = instrument(src, mode).unwrap_or_else(|e| panic!("{e} in {src:?}"));
                let got = run(bin, &inst, name);
                assert_eq!(orig.out, got.out, "{name} mode, source {src:?}\ninstrumented: {inst}");
                assert_eq!(got.refills, 0, "{src:?}");
            }
        }
    }

    #[test]
    fn errors_keep_their_line() {
        let Some(bin) = luajit() else { return };
        let src = "local a = [[\n\n]] -- 3\nlocal function f(n)\n  --[==[\n  ]==]\n  \
                   while n > 0 do n = n - 1 end\n  for i = 1, 2 do\n    if i == 2 then\n      \
                   error('at ten')\n    end\n  end\nend\nf(3)";
        let orig = run(bin, src, "orig");
        assert_eq!(orig.out, "ERR\tmod:10: at ten\n");
        assert_eq!(run(bin, &main(src), "main").out, orig.out);
        let syntax = "local a = 1\n\nlocal b = a +\n\n)";
        assert_eq!(instrument(syntax, Mode::Main).unwrap_err().line, 5);
        assert!(run(bin, syntax, "orig").out.starts_with("LOADERR\tmod:5:"));
    }

    fn exhausts(src: &str) {
        let Some(bin) = luajit() else { return };
        for (mode, name) in [(Mode::Main, "main"), (Mode::Nested, "nested")] {
            let inst = instrument(src, mode).unwrap();
            let got = run_with(bin, &inst, name, 1000.0, 1000.0, 5);
            assert_eq!(got.out, "ERR\tbudget exhausted\n", "{name}: {src:?}");
            assert!(got.refills >= 1, "{src:?}");
        }
    }

    #[test]
    fn unbounded_work_calls_refill_repeatedly() {
        let Some(bin) = luajit() else { return };
        for src in [
            "while true do end",
            "repeat until false",
            "for i = 1, math.huge do end",
            "for k, v in function() return 1 end do end",
            "local function f() return f() end f()",
            "local function f(n) return 1 + f(n + 1) end f(1)",
            "::top:: goto top",
        ] {
            let got = run_with(bin, &main(src), "main", 1000.0, 1000.0, 5);
            assert_eq!(got.out, "ERR\tbudget exhausted\n", "{src:?}");
            assert_eq!(got.refills, 6, "{src:?}");
        }
    }

    #[test]
    fn work_charged_in_advance_exhausts() {
        exhausts("local function f() ::top:: for i = 1, 1000000 do end goto top end f()");
        exhausts("local n = 10 while true do ::top:: for i = 1, n do end local n = 0 goto top end");
        exhausts("local a, b = 9007199254740992, 9007199254740994 for i = a, b do end");
        exhausts("for i = 1, 1, 0 do end");
        exhausts("local z = -0.0 for i = 2, 1, z do end");
        exhausts("local n = '1e9' for i = 1, n do end");
    }

    #[test]
    fn nested_counted_loops_charge_once() {
        let Some(bin) = luajit() else { return };
        let src = "local x = 0 for i=1,1e6 do for j=1,1000 do x=x+1 end end return x";
        // main: `local x = 0` (4) + `for i=1,1e6 do end` (8) + `return x` (2);
        // outer body: `for j=1,1000 do end` (8); inner body: `x=x+1` (5).
        let expected = 14.0 + 1e6 * (8.0 + 1000.0 * 5.0);
        let got = run_with(bin, &main(src), "main", 1e12, 0.0, 0);
        assert_eq!(got.out, "OK\t1000000000\n");
        assert_eq!(got.refills, 0);
        assert_eq!(got.counter, Some(1e12 - expected));
    }

    #[test]
    fn dependent_inner_loop_charges_per_outer_trip() {
        let Some(bin) = luajit() else { return };
        let src = "local s = 0 for i = 1, 3 do for j = 1, i do s = s + 1 end end return s";
        // main 14 + 3 outer trips × 8; inner checks charge 5 × (1 + 2 + 3).
        let expected = 14.0 + 3.0 * 8.0 + 5.0 * 6.0;
        let got = run_with(bin, &main(src), "main", 1e6, 0.0, 0);
        assert_eq!(got.out, "OK\t6\n");
        assert_eq!(got.counter, Some(1e6 - expected));
    }

    #[test]
    fn counted_loop_costs() {
        let Some(bin) = luajit() else { return };
        let cases: &[(&str, f64)] = &[
            ("local n = '100000' for i = 1, n do end", 12.0 + 100000.0),
            ("for i = 1, 0 do for j = 1, 1, 0 do end end", 8.0),
            ("for i = 10, 1, -2 do end", 11.0 + 5.0),
            ("local t = {1, 2, 3} for i = 1, #t do end", 19.0 + 3.0),
        ];
        for (src, cost) in cases {
            for (mode, name) in [(Mode::Main, "main"), (Mode::Nested, "nested")] {
                let got = run_with(bin, &instrument(src, mode).unwrap(), name, 1e9, 0.0, 0);
                assert_eq!(got.out, "OK\t\n", "{src:?}");
                assert_eq!(got.counter, Some(1e9 - cost), "{name}: {src:?}");
            }
        }
    }

    #[test]
    fn upvalue_bounds_fold_into_function_entry() {
        let src = "local n = 10 local function f() for i = 1, n do end end f() f()";
        let out = main(src);
        let body = &out[out.find("function f()").unwrap()..];
        let check = " __k_c=__k_c-(8+__k_m(__k_n(1,n,1),1)) if __k_c<0 then __k_c=__k_r(__k_c) end ";
        assert!(body.starts_with(&format!("function f(){check} for")), "{out}");
        let Some(bin) = luajit() else { return };
        // main: local n = 10 (4) local function f ( ) end (6) f ( ) f ( ) (6) = 16;
        // f: `for i = 1 , n do end` (8) + 10 trips × 1 per call.
        let got = run_with(bin, &out, "main", 1e6, 0.0, 0);
        assert_eq!(got.counter, Some(1e6 - 16.0 - 2.0 * 18.0));
    }

    /// Run with `cargo test -- --ignored --nocapture overhead`.
    #[test]
    #[ignore]
    fn overhead() {
        let Some(bin) = luajit() else { return };
        let benches = [
            (
                "nested counted loops",
                "local s = 0 for i = 1, 10000 do for j = 1, 30000 do s = s + (i * j) % 7 end end return s",
            ),
            (
                "dependent nested loops",
                "local s = 0 for i = 1, 20000 do for j = 1, i do s = s + j % 3 end end return s",
            ),
            (
                "while loop",
                "local i, s = 0, 0 while i < 5e8 do i = i + 1 s = s + i % 3 end return s",
            ),
            (
                "fib(35)",
                "local function fib(n) if n < 2 then return n end return fib(n - 1) + fib(n - 2) end \
                 return fib(35)",
            ),
            (
                "generic for",
                "local t = {} for i = 1, 1000 do t[i] = i end local s = 0 \
                 for r = 1, 300000 do for _, v in ipairs(t) do s = s + v end end return s",
            ),
        ];
        for (name, src) in benches {
            let inst = main(src);
            let best = |chunk: &str, mode: &str| {
                (0..5)
                    .map(|_| run_with(bin, chunk, mode, 1e300, 1e300, 0).time)
                    .fold(f64::MAX, f64::min)
            };
            let a = best(src, "orig");
            let b = best(&inst, "main");
            println!(
                "{name}: original {a:.4}s, instrumented {b:.4}s, overhead {:+.1}%",
                (b / a - 1.0) * 100.0
            );
        }
    }
}
