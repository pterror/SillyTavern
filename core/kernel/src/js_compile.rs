//! Compiles untrusted JavaScript module source, once at install, into source that runs with
//! only the names it was given and under a CPU budget, in V8 or in a browser worker.
//!
//! A module is the body of an async strict-mode function: top-level `return` and `await` are
//! allowed, `refs` (its references) is the one name in scope, and it returns its exports.
//!
//! Every free name must be in [`ALLOWED`], or the module is refused; assigning to a free name
//! is refused too. The compiled module receives the allowed built-ins as `const` bindings in
//! an enclosing function, so its free names resolve lexically and nothing is looked up on a
//! global object. A computed key that isn't a constant goes through `$$kk`, which makes the
//! access throw for the keys in [`FORBIDDEN_KEYS`] while the key still converts exactly when
//! and as often as it would have; constant keys and dotted names are checked here.
//!
//! Budget checks subtract a cost in tokens of the original source from a counter and ask the
//! host for more when it goes negative. They sit at:
//! - the start of the module body;
//! - the entry of every function that can be re-entered without passing another check: one
//!   whose value escapes (anything but the callee of a direct call: methods, accessors,
//!   callbacks, stored or returned functions; async functions and generators always count),
//!   or a local function on a cycle of direct calls among non-escaping functions. A
//!   non-escaping function off every such cycle runs no check; its cost is added to every
//!   direct call site instead. A non-escaping function on a cycle checks on the paths that
//!   can call (see [`Delay`]); its call-free paths are charged at its call sites;
//! - in a checked function, each default value and computed key in its parameter list (these
//!   run before the body's check);
//! - each class part that runs code: a non-identifier `extends` clause, a non-constant
//!   computed key, a static block, and each field initializer;
//! - once before each induction `while`, charging trips × body cost when its variable and
//!   limit are numbers at entry and the trip count is finite, and otherwise checking every
//!   pass (a loop-invariant flag decides);
//! - the top of every other `while`, `do`, `for-in`, `for-of` and `for` body, unless the `for`
//!   is counted;
//! - once before each counted `for`, charging trips × body cost; counted loops nested in it
//!   whose bounds already hold their value where the enclosing charge is evaluated fold into
//!   that one charge.
//!
//! A `for` is counted when it is `for (let|var i = A; i OP B; STEP)` with OP one of `<`, `<=`,
//! `>`, `>=` (either operand order), STEP one of `i++`, `++i`, `i--`, `--i`, `i += K`, `i -= K`
//! with K a numeric literal, A a literal or a name, B a literal, an allowed built-in or a
//! binding that can't change while the loop runs (never assigned, or a binding of the loop's
//! own function assigned only outside the loop in that function's own code), `i` assigned
//! nowhere but STEP, and nothing in the body can leave the loop early (`return`, `throw`,
//! `yield`, or `break`/`continue` to a statement outside it).
//!
//! A `while (v OP e)` is an induction loop when OP is one of `<`, `<=`, `>`, `>=` (either
//! operand order), `v` is a binding of the loop's own function, the body's top level holds
//! exactly one `v++`, `v--`, `v += K` or `v -= K` (K a numeric literal) and every other
//! assignment to `v` is in that function's own code outside the loop, `e` is a numeric literal,
//! an allowed built-in or a binding that is never assigned, and nothing in the body leaves it
//! or skips the rest of a pass (`break`, `continue`, `return`, `throw`, `yield`).
//!
//! Any unbounded run must pass checks in proportion: every loop pass is checked or charged in
//! advance, and an unbounded chain of function entries either enters a checked function or
//! repeats a cycle of direct calls among unchecked functions, and those cycles are checked.
//! Implicit calls (accessors, `valueOf`, `Symbol.iterator`, proxy traps, thenables) can only
//! reach functions whose value escaped, which are checked.
//!
//! The output is the input with text inserted only: no inserted text contains a newline and no
//! original byte is removed or moved, so every original token stays on its original line.
//! Columns are kept except on line 1 (after the prelude) and after text inserted earlier on
//! the same line.
//!
//! Output contract: the output is one expression; evaluated as a script it yields a function
//! `F`. `F(builtins, refill)` returns `[get, set, body]`. `builtins` must hold every name in
//! [`ALLOWED`] as a property (read once, when `F` is called); `get()` reads the counter and
//! `set(v)` writes it (it starts at 0); `body(refs)` runs the module and returns what it
//! returns. When a check drives the counter negative, the counter becomes `refill(counter)`.
//! A cost may be `Infinity` (a loop that never ends), so `refill` may receive `-Infinity`;
//! `refill` must throw unless it returns a value >= 0, because code charged in advance runs
//! without further checks; the module may catch what `refill` throws, and every later check
//! calls `refill` again. Each call of `F` makes an independent counter and module state. V8
//! keeps the counter unboxed only while it stays within ±2^30; outside that range each check
//! allocates, so the host should hand out budget in slices below that.
//! `F` reads `builtins.Math.floor`, `builtins.Reflect.ownKeys`, `builtins.TypeError` and
//! `builtins.Symbol.toPrimitive` when it is called; those must be the genuine values.

use std::collections::{HashMap, HashSet};
use std::fmt;

use oxc_allocator::Allocator;
use oxc_ast::ast::*;
use oxc_ast_visit::{Visit, walk};
use oxc_parser::{ParseOptions, Parser, config::TokensParserConfig};
use oxc_semantic::{Scoping, SemanticBuilder};
use oxc_span::{GetSpan, SourceType};
use oxc_syntax::operator::{AssignmentOperator, BinaryOperator, UnaryOperator, UpdateOperator};
use oxc_syntax::reference::ReferenceId;
use oxc_syntax::scope::ScopeFlags;
use oxc_syntax::symbol::{SymbolFlags, SymbolId};

/// The free names a module may use: the language's standard built-ins, minus those that reach
/// outside the module (`globalThis`), generate code (`eval`, `Function`, `WebAssembly`) or
/// observe garbage collection or shared memory (`WeakRef`, `FinalizationRegistry`,
/// `SharedArrayBuffer`, `Atomics`). The host removes the clock (`Date.now`, `Temporal.Now`) and
/// `Math.random`, and fixes locale and time zone where it needs determinism.
pub const ALLOWED: &[&str] = &[
    "AggregateError",
    "Array",
    "ArrayBuffer",
    "AsyncDisposableStack",
    "BigInt",
    "BigInt64Array",
    "BigUint64Array",
    "Boolean",
    "DataView",
    "Date",
    "DisposableStack",
    "Error",
    "EvalError",
    "Float16Array",
    "Float32Array",
    "Float64Array",
    "Infinity",
    "Int16Array",
    "Int32Array",
    "Int8Array",
    "Intl",
    "Iterator",
    "JSON",
    "Map",
    "Math",
    "NaN",
    "Number",
    "Object",
    "Promise",
    "Proxy",
    "RangeError",
    "ReferenceError",
    "Reflect",
    "RegExp",
    "Set",
    "String",
    "SuppressedError",
    "Symbol",
    "SyntaxError",
    "Temporal",
    "TypeError",
    "URIError",
    "Uint16Array",
    "Uint32Array",
    "Uint8Array",
    "Uint8ClampedArray",
    "WeakMap",
    "WeakSet",
    "decodeURI",
    "decodeURIComponent",
    "encodeURI",
    "encodeURIComponent",
    "escape",
    "isFinite",
    "isNaN",
    "parseFloat",
    "parseInt",
    "undefined",
    "unescape",
];

/// Property keys refused statically and by `$$kk` at run time.
pub const FORBIDDEN_KEYS: &[&str] = &[
    "__proto__",
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
];

/// Names starting with this are the transform's own; a module may not bind or reference them.
const RESERVED: &str = "$$k";

#[derive(Clone, PartialEq, Eq)]
pub struct CompileError {
    /// 1-based line in the original source.
    pub line: u32,
    /// 1-based column in UTF-16 code units.
    pub column: u32,
    pub message: String,
}

impl fmt::Display for CompileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "line {}, column {}: {}", self.line, self.column, self.message)
    }
}

impl fmt::Debug for CompileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "CompileError {{ line: {}, column: {}, message: {:?} }}",
            self.line, self.column, self.message
        )
    }
}

impl std::error::Error for CompileError {}

/// The module is parsed inside this wrapper so that oxc sees exactly the context the module
/// runs in: an async strict function with `refs` bound.
const PARSE_PREFIX: &str = "(async function(refs){\"use strict\";";
const PARSE_SUFFIX: &str = "\n})";

/// `$$kq(k)`: `k`, unless it is a forbidden key.
///
/// `$$kk(v)`: `v`, or something that converts to the same property key whenever the access
/// converts it. Numbers, booleans, null, undefined and bigints are returned as they are
/// (converting them runs no code and can't yield a forbidden key). An object is replaced by
/// one whose `Symbol.toPrimitive` converts `v` (through a computed key of an object literal)
/// and checks the result, so `v`'s conversion runs exactly when and as often as the access
/// would run it (twice for a compound assignment).
///
/// `$$kn(a, b, s, o, u)`: an upper bound on the passes of `for (i = a; i OP b; i += s)`, OP
/// being `<`, `<=`, `>`, `>=` for `o` = 0..3, `u` = 1 when the step is `++`/`--` (which, unlike
/// `+= 1`, works on bigints). Bounds that are objects could run code on every comparison, so
/// their loop counts as unbounded; a symbol makes the first comparison throw. A loop whose
/// step doesn't move `i` towards `b`, or may be too small to change `i` at the bounds'
/// magnitude, may never end. Otherwise each step moves `i` by at least `|s| - e`, `e` bounding
/// the rounding of one addition (half an ulp is at most 2^-53 of the magnitude), and `b - a`
/// is off by at most `2e`.
///
/// `$$km(n, w)`: `n * w`, except that zero passes cost zero even when `w` is `Infinity`, so a
/// cost is never NaN.
///
/// `$$kh(v, e, k, o, w)`: for `while (v OP e)` stepping `v` by `k`, charges `w` per pass and
/// returns `false` when `v` and `e` are numbers and the pass count is finite; otherwise
/// charges nothing and returns `true`, and the loop is checked every pass.
const HELPERS: &str = "const $$kf=$$kb.Math.floor,$$ko=$$kb.Reflect.ownKeys,$$kT=$$kb.TypeError,$$kP=$$kb.Symbol.toPrimitive,\
$$kq=k=>{if(k===\"__proto__\"||k===\"__defineGetter__\"||k===\"__defineSetter__\"||k===\"__lookupGetter__\"||\
k===\"__lookupSetter__\")throw new $$kT(\"property key \"+k+\" is not allowed\");return k},\
$$kK=v=>typeof v===\"string\"?$$kq(v):typeof v===\"object\"&&v!==null||typeof v===\"function\"?{[$$kP]:()=>$$kq($$ko({[v]:0})[0])}:v,\
$$kk=v=>typeof v===\"number\"?v:$$kK(v),\
$$kn=(a,b,s,o,u)=>{const x=typeof a,y=typeof b;\
if(x===\"object\"&&a!==null||x===\"function\"||y===\"object\"&&b!==null||y===\"function\")return 1/0;\
if(x===\"symbol\"||y===\"symbol\")return 0;\
if(!(o===0?a<b:o===1?a<=b:o===2?a>b:a>=b))return 0;\
if(x===\"bigint\"){if(y!==\"bigint\")return 1/0;let k;if(u)k=s>0?1n:-1n;else if(typeof s===\"bigint\")k=s;else return 1;\
if(o>1)k=-k;if(k<=0n)return 1/0;return Number((o<2?b-a:a-b)/k)*(1+2**-50)+2}\
if(x!==\"number\")return 1/0;if(typeof s!==\"number\")return 1;b=Number(b);const k=o<2?s:-s;if(!(k>0))return 1/0;\
const p=a<0?-a:a,q=b<0?-b:b,e=((p>q?p:q)+k)*2**-53;if(!(k>e))return 1/0;return $$kf(((o<2?b-a:a-b)+2*e)/(k-e))+1},\
$$km=(n,w)=>{if(n===0)return 0;n*=w;return n===n?n:1/0},\
$$kh=(v,e,k,o,w)=>{if(typeof v!==\"number\"||typeof e!==\"number\")return true;const n=$$kn(v,e,k,o,0);\
if(n===1/0)return true;if(($$kc-=$$km(n,w))<0)$$kc=$$kr($$kc);return false};";

fn prelude() -> String {
    let names = ALLOWED.join(",");
    format!(
        "(function($$kb,$$kr){{\"use strict\";const{{{names}}}=$$kb;let $$kc=0;{HELPERS}\
         return[function(){{return $$kc}},function(v){{$$kc=v}},async function(refs){{\"use strict\";"
    )
}

const SUFFIX: &str = "\n}]})";

fn stmt_check(cost: &str) -> String {
    format!("if(($$kc-={cost})<0)$$kc=$$kr($$kc);")
}

fn expr_check(cost: &str) -> String {
    format!("(($$kc-={cost})<0&&($$kc=$$kr($$kc)),")
}

pub fn compile(source: &str) -> Result<String, CompileError> {
    let wrapped = format!("{PARSE_PREFIX}{source}{PARSE_SUFFIX}");
    let base = PARSE_PREFIX.len() as u32;
    let error_at = |pos: u32, message: String| position_error(source, pos.saturating_sub(base) as usize, message);

    let allocator = Allocator::default();
    let options = ParseOptions {
        parse_regular_expression: true,
        ..ParseOptions::default()
    };
    let parsed = Parser::new(&allocator, &wrapped, SourceType::script())
        .with_options(options)
        .with_config(TokensParserConfig)
        .parse();
    if let Some(d) = parsed.diagnostics.first() {
        let pos = d.labels.first().map_or(base, |l| l.offset());
        return Err(error_at(pos, d.message.to_string()));
    }
    if parsed.fatal_error {
        return Err(error_at(base, "syntax error".into()));
    }
    let program = &parsed.program;
    let body = wrapper_body(program, &wrapped).ok_or_else(|| error_at(base, "unbalanced module source".into()))?;

    let semantic = SemanticBuilder::new().with_check_syntax_error(true).build(program);
    if let Some(d) = semantic.diagnostics.first() {
        let pos = d.labels.first().map_or(base, |l| l.offset());
        return Err(error_at(pos, d.message.to_string()));
    }
    let scoping = semantic.semantic.scoping();

    let end = base + source.len() as u32;
    let mut a = Analyzer::new(&wrapped, scoping, base, end);
    for s in &body.statements {
        a.visit_statement(s);
    }
    a.check_free_names();
    if let Some((pos, msg)) = a.refusal.take() {
        return Err(error_at(pos, msg));
    }

    let tokens: Vec<u32> = parsed
        .tokens
        .iter()
        .filter(|t| t.start() >= base && t.start() < end && !t.kind().is_eof())
        .map(|t| t.start())
        .collect();
    a.count_tokens(&tokens);
    let plan = a.plan();

    let mut out = String::with_capacity(source.len() * 11 / 10 + 4096);
    out.push_str(&prelude());
    out.push_str(&plan.main);
    let mut last = base as usize;
    for ins in &plan.inserts {
        out.push_str(&wrapped[last..ins.pos as usize]);
        out.push_str(&ins.text);
        last = ins.pos as usize;
    }
    out.push_str(&wrapped[last..end as usize]);
    out.push_str(SUFFIX);

    let check_alloc = Allocator::default();
    let reparsed = Parser::new(&check_alloc, &out, SourceType::script()).parse();
    if let Some(d) = reparsed.diagnostics.first() {
        return Err(CompileError {
            line: 1,
            column: 1,
            message: format!("internal error: the compiled module does not parse: {}", d.message),
        });
    }
    Ok(out)
}

/// The body of the wrapper function, provided the source sits entirely inside it.
fn wrapper_body<'b, 'a>(program: &'b Program<'a>, wrapped: &str) -> Option<&'b FunctionBody<'a>> {
    let [Statement::ExpressionStatement(stmt)] = program.body.as_slice() else {
        return None;
    };
    let Expression::ParenthesizedExpression(p) = &stmt.expression else {
        return None;
    };
    let Expression::FunctionExpression(f) = &p.expression else {
        return None;
    };
    let body = f.body.as_ref()?;
    let close = (wrapped.len() - PARSE_SUFFIX.len() + 1) as u32;
    (p.span.start == 0 && body.span.end == close + 1 && p.span.end == close + 2).then_some(body)
}

fn position_error(source: &str, offset: usize, message: String) -> CompileError {
    let offset = offset.min(source.len());
    let (mut line, mut column) = (1u32, 1u32);
    let mut chars = source[..offset].chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                line += 1;
                column = 1;
            }
            '\n' | '\u{2028}' | '\u{2029}' => {
                line += 1;
                column = 1;
            }
            _ => column += c.len_utf16() as u32,
        }
    }
    CompileError { line, column, message }
}

// -- Analysis -----------------------------------------------------------------------------

type RegionId = usize;
type FuncId = usize;
type LoopId = usize;
type CtxId = usize;

/// Where a region's charge is written.
#[derive(Clone, Copy)]
enum Site {
    /// The module prelude.
    Prelude,
    /// A statement at this offset; `true` when it follows a directive that may lack its `;`.
    Point(u32, bool),
    /// A statement in braces put around the statement spanning these offsets.
    WrapStmt(u32, u32),
    /// A comma expression put around the expression spanning these offsets.
    WrapExpr(u32, u32),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Owner {
    Module,
    Func(FuncId),
    Loop(LoopId),
    /// A default value or computed key in a parameter list; charged only when its function is
    /// checked, otherwise part of the function's cost.
    Param(FuncId),
    /// Class parts that run code: always checked.
    Always,
}

/// Code whose straight-line cost is charged together: a function, a loop pass, or an
/// expression with a check of its own.
struct Region {
    /// Byte range (wrapped source) whose tokens belong to this region unless a nested region
    /// claims them.
    start: u32,
    end: u32,
    site: Site,
    /// Where the charge is evaluated: bindings declared before here may fold.
    frontier: u32,
    ctx: CtxId,
    owner: Owner,
    /// Insertion order, for nesting inserts that share an offset.
    id: usize,
    tokens: u64,
    /// For a function region with a [`Delay`]: its tokens outside the covered spans.
    uncovered: u64,
    loops: Vec<LoopId>,
    /// Direct calls to analysed functions made from this region.
    calls: Vec<FuncId>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Role {
    /// The callee of the call it appears in.
    Iife,
    /// Bound by a declaration or a variable initialized with it.
    Named,
    /// Anything else: its value escapes.
    Value,
}

struct Func {
    region: RegionId,
    params: Vec<RegionId>,
    role: Role,
    async_or_generator: bool,
    names: Vec<SymbolId>,
    delay: Option<Delay>,
}

/// Where a block-bodied function's entry check can go instead of its start when only direct
/// calls reach it: before the first top-level statement that can call anything, or, when that
/// statement is `return T ? A : B` with `T` call-free, around each of `A` and `B` that can.
/// Every path to a call passes one of `sites`; tokens outside `covered` run unchecked and are
/// charged by the callers instead.
struct Delay {
    sites: Vec<Site>,
    covered: Vec<(u32, u32)>,
}

/// Finds code that can call or repeat: calls, `new`, tagged templates, loops, `yield`, `await`
/// and class definitions. Nested function definitions are skipped: defining one runs nothing.
#[derive(Default)]
struct CallFinder {
    found: bool,
}

impl<'a> Visit<'a> for CallFinder {
    fn visit_call_expression(&mut self, _: &CallExpression<'a>) {
        self.found = true;
    }
    fn visit_new_expression(&mut self, _: &NewExpression<'a>) {
        self.found = true;
    }
    fn visit_tagged_template_expression(&mut self, _: &TaggedTemplateExpression<'a>) {
        self.found = true;
    }
    fn visit_import_expression(&mut self, _: &ImportExpression<'a>) {
        self.found = true;
    }
    fn visit_yield_expression(&mut self, _: &YieldExpression<'a>) {
        self.found = true;
    }
    fn visit_await_expression(&mut self, _: &AwaitExpression<'a>) {
        self.found = true;
    }
    fn visit_class(&mut self, _: &Class<'a>) {
        self.found = true;
    }
    fn visit_for_statement(&mut self, _: &ForStatement<'a>) {
        self.found = true;
    }
    fn visit_for_in_statement(&mut self, _: &ForInStatement<'a>) {
        self.found = true;
    }
    fn visit_for_of_statement(&mut self, _: &ForOfStatement<'a>) {
        self.found = true;
    }
    fn visit_while_statement(&mut self, _: &WhileStatement<'a>) {
        self.found = true;
    }
    fn visit_do_while_statement(&mut self, _: &DoWhileStatement<'a>) {
        self.found = true;
    }
    fn visit_function(&mut self, _: &Function<'a>, _: ScopeFlags) {}
    fn visit_arrow_function_expression(&mut self, _: &ArrowFunctionExpression<'a>) {}
}

fn statement_calls(s: &Statement<'_>) -> bool {
    let mut f = CallFinder::default();
    f.visit_statement(s);
    f.found
}

fn expression_calls(e: &Expression<'_>) -> bool {
    let mut f = CallFinder::default();
    f.visit_expression(e);
    f.found
}

/// Sites covering every call in `e`, which is returned from: inside the branches of call-free
/// conditionals, around the whole expression otherwise.
fn delay_expr(e: &Expression<'_>, d: &mut Delay) {
    if !expression_calls(e) {
        return;
    }
    if let Expression::ConditionalExpression(c) = e.without_parentheses()
        && !expression_calls(&c.test)
    {
        delay_expr(&c.consequent, d);
        delay_expr(&c.alternate, d);
        return;
    }
    let span = e.span();
    d.sites.push(Site::WrapExpr(span.start, span.end));
    d.covered.push((span.start, span.end));
}

fn delay_plan(body: &FunctionBody<'_>) -> Delay {
    let mut d = Delay {
        sites: Vec::new(),
        covered: Vec::new(),
    };
    for stmt in &body.statements {
        if !statement_calls(stmt) {
            continue;
        }
        match stmt {
            Statement::ReturnStatement(r) if r.argument.is_some() => {
                delay_expr(r.argument.as_ref().expect("checked"), &mut d);
            }
            _ => {
                d.sites.push(Site::Point(stmt.span().start, false));
                d.covered.push((stmt.span().start, body.span.end));
            }
        }
        break;
    }
    d
}

#[derive(Clone)]
enum Bound {
    Lit(String),
    Builtin(String),
    Sym(SymbolId, String),
}

impl Bound {
    fn text(&self) -> &str {
        match self {
            Bound::Lit(t) | Bound::Builtin(t) | Bound::Sym(_, t) => t,
        }
    }
}

struct Counted {
    start: Bound,
    limit: Bound,
    step: String,
    op: u8,
    incdec: bool,
}

struct Loop {
    /// Offset of the loop statement, its labels included.
    outer_start: u32,
    end: u32,
    ctx: CtxId,
    id: usize,
    body: RegionId,
    counted: Option<Counted>,
    /// A `while` whose shape fits induction; see [`Analyzer::induction`].
    induction: Option<Induction>,
    exits_early: bool,
    /// A `continue` targets this loop.
    continued: bool,
}

/// `while (v OP limit)` whose body's top level steps `v` once, unconditionally.
struct Induction {
    var: SymbolId,
    var_text: String,
    limit: Bound,
    step: String,
    op: u8,
    step_ref: ReferenceId,
}

/// A function-like context, for deciding whether a binding is initialized wherever a charge
/// inside it is evaluated.
struct Ctx {
    parent: Option<CtxId>,
    /// A function declaration: it can run before the code around it.
    hoisted: bool,
}

#[derive(Clone, Copy)]
enum SymInfo {
    Param(CtxId),
    /// `let`, `const` or a catch parameter, initialized at `end` and not skippable by `switch`.
    Lexical {
        end: u32,
        ctx: CtxId,
    },
    Var(CtxId),
}

enum Jump {
    Loop(LoopId, Vec<String>),
    Switch,
    Block(Vec<String>),
}

struct Insert {
    pos: u32,
    open: bool,
    len: u32,
    id: usize,
    text: String,
}

struct Analyzer<'s> {
    src: &'s str,
    scoping: &'s Scoping,
    refusal: Option<(u32, String)>,
    regions: Vec<Region>,
    funcs: Vec<Func>,
    loops: Vec<Loop>,
    ctxs: Vec<Ctx>,
    inserts: Vec<Insert>,
    next_id: usize,

    region: RegionId,
    caller: Option<FuncId>,
    ctx: CtxId,
    jumps: Vec<Jump>,
    /// Set while visiting the parameter list of this function.
    params_of: Option<FuncId>,
    decl: Option<SymInfo>,
    /// Start of a statement directly in a switch case.
    case_stmt: Option<u32>,

    sym_info: HashMap<SymbolId, SymInfo>,
    value_used: HashSet<SymbolId>,
    direct_calls: Vec<(RegionId, Option<FuncId>, SymbolId)>,
    func_calls: Vec<(RegionId, Option<FuncId>, FuncId)>,
    iife_starts: HashSet<u32>,
    bound_fn: HashMap<u32, SymbolId>,
    fn_by_start: HashMap<u32, FuncId>,
    /// Loop statement start -> (start of its outermost label, its labels).
    labelled_loops: HashMap<u32, (u32, Vec<String>)>,
    /// Offset and context of each identifier reference.
    ref_pos: HashMap<ReferenceId, (u32, CtxId)>,
}

fn is_function_definition(e: &Expression<'_>) -> bool {
    matches!(
        e.without_parentheses(),
        Expression::FunctionExpression(_) | Expression::ArrowFunctionExpression(_) | Expression::ClassExpression(_)
    )
}

/// Evaluating `e` runs no code: a literal or a name.
fn runs_no_code(e: &Expression<'_>) -> bool {
    matches!(
        e.without_parentheses(),
        Expression::Identifier(_)
            | Expression::ThisExpression(_)
            | Expression::NumericLiteral(_)
            | Expression::StringLiteral(_)
            | Expression::BigIntLiteral(_)
            | Expression::BooleanLiteral(_)
            | Expression::NullLiteral(_)
            | Expression::RegExpLiteral(_)
    )
}

/// The value of a key that is a constant, as a string when it could be a forbidden name.
fn constant_key<'e>(e: &'e Expression<'_>) -> Option<Option<&'e str>> {
    match e.without_parentheses() {
        Expression::StringLiteral(s) => Some(s.value.as_str()),
        Expression::TemplateLiteral(t) if t.expressions.is_empty() => Some(
            t.quasis
                .first()
                .and_then(|q| q.value.cooked.as_ref())
                .and_then(|c| c.as_str()),
        ),
        Expression::NumericLiteral(_)
        | Expression::BigIntLiteral(_)
        | Expression::BooleanLiteral(_)
        | Expression::NullLiteral(_) => Some(None),
        Expression::UnaryExpression(u)
            if u.operator == UnaryOperator::UnaryNegation
                && matches!(u.argument.without_parentheses(), Expression::NumericLiteral(_)) =>
        {
            Some(None)
        }
        _ => None,
    }
}

impl<'s, 'a> Analyzer<'s> {
    fn new(src: &'s str, scoping: &'s Scoping, start: u32, end: u32) -> Self {
        let mut a = Analyzer {
            src,
            scoping,
            refusal: None,
            regions: Vec::new(),
            funcs: Vec::new(),
            loops: Vec::new(),
            ctxs: vec![Ctx {
                parent: None,
                hoisted: false,
            }],
            inserts: Vec::new(),
            next_id: 0,
            region: 0,
            caller: None,
            ctx: 0,
            jumps: Vec::new(),
            params_of: None,
            decl: None,
            case_stmt: None,
            sym_info: HashMap::new(),
            value_used: HashSet::new(),
            direct_calls: Vec::new(),
            func_calls: Vec::new(),
            iife_starts: HashSet::new(),
            bound_fn: HashMap::new(),
            fn_by_start: HashMap::new(),
            labelled_loops: HashMap::new(),
            ref_pos: HashMap::new(),
        };
        a.new_region(start, end, Site::Prelude, start, Owner::Module);
        a
    }

    fn refuse(&mut self, pos: u32, msg: impl Into<String>) {
        if self.refusal.as_ref().is_none_or(|(p, _)| pos < *p) {
            self.refusal = Some((pos, msg.into()));
        }
    }

    fn id(&mut self) -> usize {
        self.next_id += 1;
        self.next_id
    }

    fn new_region(&mut self, start: u32, end: u32, site: Site, frontier: u32, owner: Owner) -> RegionId {
        let id = self.id();
        self.regions.push(Region {
            start,
            end,
            site,
            frontier,
            ctx: self.ctx,
            owner,
            id,
            tokens: 0,
            uncovered: 0,
            loops: Vec::new(),
            calls: Vec::new(),
        });
        self.regions.len() - 1
    }

    fn new_ctx(&mut self, hoisted: bool) -> CtxId {
        self.ctxs.push(Ctx {
            parent: Some(self.ctx),
            hoisted,
        });
        self.ctxs.len() - 1
    }

    fn wrap(&mut self, start: u32, end: u32, open: String, close: String) {
        let id = self.id();
        let len = end - start;
        self.inserts.push(Insert {
            pos: start,
            open: true,
            len,
            id,
            text: open,
        });
        self.inserts.push(Insert {
            pos: end,
            open: false,
            len,
            id,
            text: close,
        });
    }

    fn check_name(&mut self, pos: u32, name: &str) {
        if name.starts_with(RESERVED) {
            self.refuse(pos, format!("the name {name} is reserved"));
        }
    }

    fn check_static_key(&mut self, pos: u32, name: &str) {
        if FORBIDDEN_KEYS.contains(&name) {
            self.refuse(pos, format!("the property {name} is not allowed"));
        }
    }

    fn check_property_key(&mut self, key: &PropertyKey<'a>, computed: bool) {
        match key {
            PropertyKey::StaticIdentifier(id) => self.check_static_key(id.span.start, &id.name),
            PropertyKey::PrivateIdentifier(_) => {}
            _ => {
                let e = key.to_expression();
                if computed {
                    self.guard_key(e);
                } else if let Some(Some(name)) = constant_key(e) {
                    self.check_static_key(e.span().start, name);
                }
            }
        }
    }

    /// Checks a constant computed key, or routes a non-constant one through `$$kk`.
    fn guard_key(&mut self, e: &Expression<'a>) {
        match constant_key(e) {
            Some(Some(name)) => self.check_static_key(e.span().start, name),
            Some(None) => {}
            None => {
                let span = e.span();
                let seq = matches!(e, Expression::SequenceExpression(_));
                let (open, close) = if seq { ("$$kk((", "))") } else { ("$$kk(", ")") };
                self.wrap(span.start, span.end, open.into(), close.into());
            }
        }
    }

    /// Visits `e` as a region of its own with an expression-form check, unless it runs no code
    /// or is a function or class definition, which runs no code of its own when evaluated (a
    /// class's code-running parts carry their own checks) and whose name inference a wrapper
    /// would break.
    fn expr_region(&mut self, e: &Expression<'a>, owner: Owner, new_ctx: bool) {
        if is_function_definition(e) || runs_no_code(e) {
            self.visit_expression(e);
            return;
        }
        let span = e.span();
        let saved = (self.region, self.ctx, self.caller, self.params_of);
        self.params_of = None;
        if new_ctx {
            self.ctx = self.new_ctx(false);
        }
        if owner == Owner::Always {
            self.caller = None;
        }
        self.region = self.new_region(
            span.start,
            span.end,
            Site::WrapExpr(span.start, span.end),
            span.start,
            owner,
        );
        let jumps = std::mem::take(&mut self.jumps);
        self.visit_expression(e);
        self.jumps = jumps;
        (self.region, self.ctx, self.caller, self.params_of) = saved;
    }

    fn mark_exit_all(&mut self) {
        for j in &self.jumps {
            if let Jump::Loop(l, _) = j {
                self.loops[*l].exits_early = true;
            }
        }
    }

    /// Marks the loops a `break`/`continue` leaves.
    fn jump(&mut self, label: Option<&str>, is_break: bool) {
        let target = self.jumps.iter().rposition(|j| match (j, label) {
            (Jump::Loop(_, labels) | Jump::Block(labels), Some(l)) => labels.iter().any(|x| x == l),
            (Jump::Switch, Some(_)) => false,
            (Jump::Loop(..), None) => true,
            (Jump::Switch, None) => is_break,
            (Jump::Block(_), None) => false,
        });
        let Some(t) = target else { return };
        if let (false, Jump::Loop(l, _)) = (is_break, &self.jumps[t]) {
            self.loops[*l].continued = true;
        }
        let leaves_target = is_break && matches!(self.jumps[t], Jump::Loop(..));
        let from = if leaves_target { t } else { t + 1 };
        for j in &self.jumps[from..] {
            if let Jump::Loop(l, _) = j {
                self.loops[*l].exits_early = true;
            }
        }
    }

    fn resolve(&self, id: &IdentifierReference<'a>) -> Option<SymbolId> {
        id.reference_id
            .get()
            .and_then(|r| self.scoping.get_reference(r).symbol_id())
    }

    /// A binding whose value never changes after it is initialized.
    fn unchanging(&self, s: SymbolId) -> bool {
        if !self.scoping.symbol_redeclarations(s).is_empty() {
            return false;
        }
        self.scoping.symbol_flags(s).contains(SymbolFlags::ConstVariable)
            || !self.scoping.get_resolved_references(s).any(|r| r.is_write())
    }

    fn bound(&self, e: &Expression<'a>) -> Option<Bound> {
        let raw = |sp: oxc_span::Span| self.src[sp.start as usize..sp.end as usize].to_string();
        match e.without_parentheses() {
            Expression::NumericLiteral(n) => Some(Bound::Lit(raw(n.span))),
            Expression::BigIntLiteral(n) => Some(Bound::Lit(raw(n.span))),
            Expression::StringLiteral(n) => Some(Bound::Lit(raw(n.span))),
            Expression::UnaryExpression(u) if u.operator == UnaryOperator::UnaryNegation => {
                match u.argument.without_parentheses() {
                    Expression::NumericLiteral(n) => Some(Bound::Lit(format!("-{}", raw(n.span)))),
                    Expression::BigIntLiteral(n) => Some(Bound::Lit(format!("-{}", raw(n.span)))),
                    _ => None,
                }
            }
            Expression::Identifier(id) => Some(match self.resolve(id) {
                Some(s) => Bound::Sym(s, id.name.to_string()),
                None if id.name != "arguments" => Bound::Builtin(id.name.to_string()),
                None => return None,
            }),
            _ => None,
        }
    }

    fn counted_shape(&self, f: &ForStatement<'a>) -> Option<Counted> {
        let Some(ForStatementInit::VariableDeclaration(d)) = &f.init else {
            return None;
        };
        if !matches!(d.kind, VariableDeclarationKind::Let | VariableDeclarationKind::Var) || d.declarations.len() != 1 {
            return None;
        }
        let decl = &d.declarations[0];
        let BindingPattern::BindingIdentifier(id) = &decl.id else {
            return None;
        };
        let var = id.symbol_id.get()?;
        let start = self.bound(decl.init.as_ref()?)?;
        if matches!(start, Bound::Sym(s, _) if s == var) {
            return None;
        }
        let is_var = |e: &Expression<'a>| matches!(e.without_parentheses(), Expression::Identifier(i) if self.resolve(i) == Some(var));
        let Expression::BinaryExpression(test) = f.test.as_ref()?.without_parentheses() else {
            return None;
        };
        let op = match test.operator {
            BinaryOperator::LessThan => 0,
            BinaryOperator::LessEqualThan => 1,
            BinaryOperator::GreaterThan => 2,
            BinaryOperator::GreaterEqualThan => 3,
            _ => return None,
        };
        let (limit, op) = if is_var(&test.left) {
            (&test.right, op)
        } else if is_var(&test.right) {
            (&test.left, op ^ 2)
        } else {
            return None;
        };
        let limit = self.bound(limit)?;

        let target_ref = |t: &SimpleAssignmentTarget<'a>| match t {
            SimpleAssignmentTarget::AssignmentTargetIdentifier(i) if self.resolve(i) == Some(var) => {
                i.reference_id.get()
            }
            _ => None,
        };
        let (step, incdec, update_ref) = match f.update.as_ref()?.without_parentheses() {
            Expression::UpdateExpression(u) => {
                let step = if u.operator == UpdateOperator::Increment {
                    "1"
                } else {
                    "-1"
                };
                (step.to_string(), true, target_ref(&u.argument)?)
            }
            Expression::AssignmentExpression(a) => {
                let AssignmentTarget::AssignmentTargetIdentifier(i) = &a.left else {
                    return None;
                };
                if self.resolve(i) != Some(var) {
                    return None;
                }
                let Bound::Lit(k) = self.bound(&a.right)? else {
                    return None;
                };
                let step = match a.operator {
                    AssignmentOperator::Addition => k,
                    AssignmentOperator::Subtraction => format!("-({k})"),
                    _ => return None,
                };
                (step, false, i.reference_id.get()?)
            }
            _ => return None,
        };
        if !self.scoping.symbol_redeclarations(var).is_empty() {
            return None;
        }
        let writes: Vec<_> = self
            .scoping
            .get_resolved_reference_ids(var)
            .iter()
            .filter(|&&r| self.scoping.get_reference(r).is_write())
            .collect();
        if writes.len() != 1 || *writes[0] != update_ref {
            return None;
        }
        Some(Counted {
            start,
            limit,
            step,
            op,
            incdec,
        })
    }

    fn induction_shape(&self, w: &WhileStatement<'a>) -> Option<Induction> {
        let Expression::BinaryExpression(test) = w.test.without_parentheses() else {
            return None;
        };
        let op = match test.operator {
            BinaryOperator::LessThan => 0,
            BinaryOperator::LessEqualThan => 1,
            BinaryOperator::GreaterThan => 2,
            BinaryOperator::GreaterEqualThan => 3,
            _ => return None,
        };
        let top: &[Statement<'a>] = match &w.body {
            Statement::BlockStatement(b) => &b.body,
            body => std::slice::from_ref(body),
        };
        [(&test.left, &test.right, op), (&test.right, &test.left, op ^ 2)]
            .into_iter()
            .find_map(|(v, limit, op)| self.induction_with(v, limit, op, top))
    }

    fn induction_with(
        &self,
        v: &Expression<'a>,
        limit: &Expression<'a>,
        op: u8,
        top: &[Statement<'a>],
    ) -> Option<Induction> {
        let Expression::Identifier(v) = v.without_parentheses() else {
            return None;
        };
        let var = self.resolve(v)?;
        let numeric = |t: &str| !t.starts_with(['"', '\'']) && !t.ends_with('n');
        let limit = match self.bound(limit)? {
            Bound::Lit(t) if !numeric(&t) => return None,
            Bound::Sym(s, _) if s == var => return None,
            b => b,
        };
        let is_var = |i: &IdentifierReference<'a>| self.resolve(i) == Some(var);
        let mut steps = top.iter().filter_map(|st| {
            let Statement::ExpressionStatement(es) = st else {
                return None;
            };
            match es.expression.without_parentheses() {
                Expression::UpdateExpression(u) => match &u.argument {
                    SimpleAssignmentTarget::AssignmentTargetIdentifier(i) if is_var(i) => {
                        let step = if u.operator == UpdateOperator::Increment {
                            "1"
                        } else {
                            "-1"
                        };
                        Some((step.to_string(), i.reference_id.get()?))
                    }
                    _ => None,
                },
                Expression::AssignmentExpression(a) => {
                    let AssignmentTarget::AssignmentTargetIdentifier(i) = &a.left else {
                        return None;
                    };
                    let Some(Bound::Lit(k)) = self.bound(&a.right).filter(|_| is_var(i)) else {
                        return None;
                    };
                    if !numeric(&k) {
                        return None;
                    }
                    let step = match a.operator {
                        AssignmentOperator::Addition => k,
                        AssignmentOperator::Subtraction => format!("-({k})"),
                        _ => return None,
                    };
                    Some((step, i.reference_id.get()?))
                }
                _ => None,
            }
        });
        let (step, step_ref) = steps.next()?;
        if steps.next().is_some() {
            return None;
        }
        Some(Induction {
            var,
            var_text: v.name.to_string(),
            limit,
            step,
            op,
            step_ref,
        })
    }

    /// Opens a loop: its jump entry and its body region, which spans `region_start..end`.
    fn begin_loop(&mut self, stmt_start: u32, region_start: u32, end: u32, body: &Statement<'a>) -> LoopId {
        let (outer_start, labels) = self
            .labelled_loops
            .remove(&stmt_start)
            .unwrap_or((stmt_start, Vec::new()));
        let id = self.id();
        let span = body.span();
        let site = match body {
            Statement::BlockStatement(_) => Site::Point(span.start + 1, false),
            _ => Site::WrapStmt(span.start, span.end),
        };
        let l = self.loops.len();
        let frontier = match site {
            Site::Point(p, _) => p,
            _ => span.start,
        };
        let body_region = self.new_region(region_start, end, site, frontier, Owner::Loop(l));
        let ctx = self.ctx;
        self.loops.push(Loop {
            outer_start,
            end,
            ctx,
            id,
            body: body_region,
            counted: None,
            induction: None,
            exits_early: false,
            continued: false,
        });
        self.regions[self.region].loops.push(l);
        self.jumps.push(Jump::Loop(l, labels));
        l
    }

    fn end_loop(&mut self) {
        self.jumps.pop();
    }

    fn enter_function(
        &mut self,
        span: oxc_span::Span,
        site: Site,
        hoisted: bool,
        role: Role,
        names: Vec<SymbolId>,
        ag: bool,
    ) -> FuncId {
        let ctx = self.new_ctx(hoisted);
        let f = self.funcs.len();
        let saved_ctx = self.ctx;
        self.ctx = ctx;
        let frontier = match site {
            Site::Point(p, _) | Site::WrapExpr(p, _) | Site::WrapStmt(p, _) => p,
            Site::Prelude => span.start,
        };
        let start = span.start;
        let region = self.new_region(start, span.end, site, frontier, Owner::Func(f));
        self.ctx = saved_ctx;
        self.funcs.push(Func {
            region,
            params: Vec::new(),
            role,
            async_or_generator: ag,
            names,
            delay: None,
        });
        self.fn_by_start.insert(start, f);
        f
    }

    /// Visits a function's parameters and body as function `f`.
    fn function_inside(&mut self, f: FuncId, params: &FormalParameters<'a>, body: impl FnOnce(&mut Self)) {
        let region = self.funcs[f].region;
        let saved = (
            self.region,
            self.caller,
            self.ctx,
            self.params_of,
            self.decl,
            self.case_stmt,
        );
        let jumps = std::mem::take(&mut self.jumps);
        self.region = region;
        self.caller = Some(f);
        self.ctx = self.regions[region].ctx;
        self.decl = None;
        self.case_stmt = None;
        self.params_of = Some(f);
        self.visit_formal_parameters(params);
        self.params_of = None;
        body(self);
        self.jumps = jumps;
        (
            self.region,
            self.caller,
            self.ctx,
            self.params_of,
            self.decl,
            self.case_stmt,
        ) = saved;
    }

    /// Where a function body's check goes: after its directives.
    fn body_site(&mut self, body: &FunctionBody<'a>) -> Site {
        if self.src.as_bytes()[body.span.start as usize] != b'{' {
            self.refuse(body.span.start, "internal error: function body without braces");
        }
        match body.directives.last() {
            Some(d) => Site::Point(d.span.end, true),
            None => Site::Point(body.span.start + 1, false),
        }
    }

    fn param_region(&mut self, e: &Expression<'a>) {
        match self.params_of {
            Some(f) if !is_function_definition(e) && !runs_no_code(e) => {
                let span = e.span();
                let r = self.new_region(
                    span.start,
                    span.end,
                    Site::WrapExpr(span.start, span.end),
                    span.start,
                    Owner::Param(f),
                );
                self.funcs[f].params.push(r);
                let saved = self.region;
                self.region = r;
                self.visit_expression(e);
                self.region = saved;
            }
            _ => self.visit_expression(e),
        }
    }

    fn check_free_names(&mut self) {
        let mut found: Vec<(u32, String)> = Vec::new();
        for (name, refs) in self.scoping.root_unresolved_references() {
            let name = name.as_str();
            for &r in refs {
                let reference = self.scoping.get_reference(r);
                let pos = self.ref_pos.get(&r).map_or(self.regions[0].start, |p| p.0);
                if name == "arguments" {
                    continue;
                }
                if !ALLOWED.contains(&name) {
                    found.push((pos, format!("{name} is not defined (not an allowed name)")));
                } else if reference.is_write() {
                    found.push((pos, format!("assignment to the built-in {name}")));
                }
            }
        }
        for (pos, msg) in found {
            self.refuse(pos, msg);
        }
    }
}

impl<'s, 'a> Visit<'a> for Analyzer<'s> {
    fn visit_identifier_reference(&mut self, id: &IdentifierReference<'a>) {
        self.note_ref(id);
        if let Some(s) = self.resolve(id) {
            self.value_used.insert(s);
        }
    }

    fn visit_binding_identifier(&mut self, b: &BindingIdentifier<'a>) {
        self.check_name(b.span.start, &b.name);
        if let (Some(info), Some(s)) = (self.decl, b.symbol_id.get()) {
            self.sym_info.insert(s, info);
        }
    }

    fn visit_call_expression(&mut self, c: &CallExpression<'a>) {
        match c.callee.without_parentheses() {
            Expression::Identifier(id) if !c.optional => {
                self.note_ref(id);
                if let Some(s) = self.resolve(id) {
                    self.direct_calls.push((self.region, self.caller, s));
                }
            }
            Expression::FunctionExpression(f) if !c.optional => self.iife(f.span.start, &c.callee),
            Expression::ArrowFunctionExpression(f) if !c.optional => self.iife(f.span.start, &c.callee),
            _ => self.visit_expression(&c.callee),
        }
        self.visit_arguments(&c.arguments);
    }

    fn visit_function(&mut self, f: &Function<'a>, _flags: ScopeFlags) {
        let start = f.span.start;
        let declaration = f.r#type == FunctionType::FunctionDeclaration;
        let bound = self.bound_fn.get(&start).copied();
        let role = if self.iife_starts.contains(&start) {
            Role::Iife
        } else if declaration || bound.is_some() {
            Role::Named
        } else {
            Role::Value
        };
        let mut names: Vec<SymbolId> = bound.into_iter().collect();
        if let Some(id) = &f.id {
            self.check_name(id.span.start, &id.name);
            names.extend(id.symbol_id.get());
        }
        let Some(body) = &f.body else {
            self.refuse(start, "a function without a body");
            return;
        };
        let site = self.body_site(body);
        let g = self.enter_function(f.span, site, declaration, role, names, f.r#async || f.generator);
        self.funcs[g].delay = Some(delay_plan(body));
        self.function_inside(g, &f.params, |s| s.visit_function_body(body));
    }

    fn visit_arrow_function_expression(&mut self, a: &ArrowFunctionExpression<'a>) {
        let start = a.span.start;
        let bound = self.bound_fn.get(&start).copied();
        let role = if self.iife_starts.contains(&start) {
            Role::Iife
        } else if bound.is_some() {
            Role::Named
        } else {
            Role::Value
        };
        let site = match &a.body {
            ArrowFunctionBody::FunctionBody(body) => self.body_site(body),
            body => {
                let span = body.to_expression().span();
                Site::WrapExpr(span.start, span.end)
            }
        };
        let g = self.enter_function(a.span, site, false, role, bound.into_iter().collect(), a.r#async);
        if let ArrowFunctionBody::FunctionBody(body) = &a.body {
            self.funcs[g].delay = Some(delay_plan(body));
        }
        self.function_inside(g, &a.params, |s| match &a.body {
            ArrowFunctionBody::FunctionBody(body) => s.visit_function_body(body),
            body => s.visit_expression(body.to_expression()),
        });
    }

    fn visit_formal_parameter(&mut self, p: &FormalParameter<'a>) {
        for d in &p.decorators {
            self.visit_decorator(d);
        }
        let saved = self.decl;
        self.decl = Some(SymInfo::Param(self.ctx));
        self.visit_binding_pattern(&p.pattern);
        self.decl = saved;
        if let Some(init) = &p.initializer {
            self.param_region(init);
        }
    }

    fn visit_formal_parameter_rest(&mut self, p: &FormalParameterRest<'a>) {
        let saved = self.decl;
        self.decl = Some(SymInfo::Param(self.ctx));
        self.visit_binding_rest_element(&p.rest);
        self.decl = saved;
    }

    fn visit_assignment_pattern(&mut self, p: &AssignmentPattern<'a>) {
        self.visit_binding_pattern(&p.left);
        let saved = self.decl;
        self.decl = None;
        self.param_region(&p.right);
        self.decl = saved;
    }

    fn visit_binding_property(&mut self, p: &BindingProperty<'a>) {
        self.check_property_key(&p.key, p.computed);
        if p.computed {
            let saved = self.decl;
            self.decl = None;
            let e = p.key.to_expression();
            if constant_key(e).is_none() {
                self.param_region(e);
            } else {
                self.visit_expression(e);
            }
            self.decl = saved;
        }
        self.visit_binding_pattern(&p.value);
    }

    fn visit_object_property(&mut self, p: &ObjectProperty<'a>) {
        self.check_property_key(&p.key, p.computed);
        walk::walk_object_property(self, p);
    }

    fn visit_assignment_target_property_identifier(&mut self, p: &AssignmentTargetPropertyIdentifier<'a>) {
        self.check_static_key(p.binding.span.start, &p.binding.name);
        walk::walk_assignment_target_property_identifier(self, p);
    }

    fn visit_assignment_target_property_property(&mut self, p: &AssignmentTargetPropertyProperty<'a>) {
        self.check_property_key(&p.name, p.computed);
        walk::walk_assignment_target_property_property(self, p);
    }

    fn visit_computed_member_expression(&mut self, m: &ComputedMemberExpression<'a>) {
        self.guard_key(&m.expression);
        walk::walk_computed_member_expression(self, m);
    }

    fn visit_static_member_expression(&mut self, m: &StaticMemberExpression<'a>) {
        self.check_static_key(m.property.span.start, &m.property.name);
        walk::walk_static_member_expression(self, m);
    }

    fn visit_class(&mut self, c: &Class<'a>) {
        for d in &c.decorators {
            self.visit_decorator(d);
        }
        let saved = self.decl;
        self.decl = None;
        if let Some(id) = &c.id {
            self.visit_binding_identifier(id);
        }
        if let Some(h) = &c.heritage {
            if matches!(h.expression.without_parentheses(), Expression::Identifier(_)) {
                self.visit_expression(&h.expression);
            } else {
                self.expr_region(&h.expression, Owner::Always, false);
            }
        }
        for element in &c.body.body {
            match element {
                ClassElement::StaticBlock(b) => self.static_block(b),
                ClassElement::MethodDefinition(m) => {
                    for d in &m.decorators {
                        self.visit_decorator(d);
                    }
                    self.class_key(&m.key, m.computed);
                    self.visit_function(&m.value, ScopeFlags::empty());
                }
                ClassElement::PropertyDefinition(p) => {
                    for d in &p.decorators {
                        self.visit_decorator(d);
                    }
                    self.class_key(&p.key, p.computed);
                    if let Some(v) = &p.value {
                        self.expr_region(v, Owner::Always, true);
                    }
                }
                ClassElement::AccessorProperty(p) => self.refuse(p.span.start, "accessor properties are not supported"),
                ClassElement::TSIndexSignature(s) => self.refuse(s.span.start, "TypeScript syntax is not supported"),
            }
        }
        self.decl = saved;
    }

    fn visit_decorator(&mut self, d: &Decorator<'a>) {
        self.refuse(d.span.start, "decorators are not supported");
        walk::walk_decorator(self, d);
    }

    fn visit_variable_declaration(&mut self, d: &VariableDeclaration<'a>) {
        let lexical = matches!(d.kind, VariableDeclarationKind::Let | VariableDeclarationKind::Const)
            && self.case_stmt != Some(d.span.start);
        self.case_stmt = None;
        for decl in &d.declarations {
            if let (BindingPattern::BindingIdentifier(b), Some(init)) = (&decl.id, &decl.init) {
                let e = init.without_parentheses();
                if let (Expression::FunctionExpression(_) | Expression::ArrowFunctionExpression(_), Some(s)) =
                    (e, b.symbol_id.get())
                {
                    self.bound_fn.insert(e.span().start, s);
                }
            }
            let saved = self.decl;
            self.decl = match d.kind {
                VariableDeclarationKind::Var => Some(SymInfo::Var(self.ctx)),
                _ => lexical.then_some(SymInfo::Lexical {
                    end: decl.span.end,
                    ctx: self.ctx,
                }),
            };
            self.visit_binding_pattern(&decl.id);
            self.decl = saved;
            if let Some(init) = &decl.init {
                self.visit_expression(init);
            }
        }
    }

    fn visit_catch_clause(&mut self, c: &CatchClause<'a>) {
        if let Some(p) = &c.param {
            let saved = self.decl;
            self.decl = Some(SymInfo::Lexical {
                end: p.span.end,
                ctx: self.ctx,
            });
            self.visit_binding_pattern(&p.pattern);
            self.decl = saved;
        }
        self.visit_block_statement(&c.body);
    }

    fn visit_switch_statement(&mut self, s: &SwitchStatement<'a>) {
        self.visit_expression(&s.discriminant);
        self.jumps.push(Jump::Switch);
        for case in &s.cases {
            if let Some(t) = &case.test {
                self.visit_expression(t);
            }
            for stmt in &case.consequent {
                self.case_stmt = Some(stmt.span().start);
                self.visit_statement(stmt);
                self.case_stmt = None;
            }
        }
        self.jumps.pop();
    }

    fn visit_labeled_statement(&mut self, l: &LabeledStatement<'a>) {
        let mut labels = vec![l.label.name.to_string()];
        let mut body = &l.body;
        while let Statement::LabeledStatement(inner) = body {
            labels.push(inner.label.name.to_string());
            body = &inner.body;
        }
        let is_loop = matches!(
            body,
            Statement::ForStatement(_)
                | Statement::ForInStatement(_)
                | Statement::ForOfStatement(_)
                | Statement::WhileStatement(_)
                | Statement::DoWhileStatement(_)
        );
        if is_loop {
            self.labelled_loops.insert(body.span().start, (l.span.start, labels));
            self.visit_statement(body);
        } else {
            self.jumps.push(Jump::Block(labels));
            self.visit_statement(body);
            self.jumps.pop();
        }
    }

    fn visit_for_statement(&mut self, f: &ForStatement<'a>) {
        if let Some(init) = &f.init {
            self.visit_for_statement_init(init);
        }
        let region_start = f.init.as_ref().map_or(f.span.start, |i| i.span().end);
        let l = self.begin_loop(f.span.start, region_start, f.span.end, &f.body);
        self.loops[l].counted = self.counted_shape(f);
        let saved = self.region;
        self.region = self.loops[l].body;
        if let Some(t) = &f.test {
            self.visit_expression(t);
        }
        if let Some(u) = &f.update {
            self.visit_expression(u);
        }
        self.visit_statement(&f.body);
        self.region = saved;
        self.end_loop();
    }

    fn visit_while_statement(&mut self, w: &WhileStatement<'a>) {
        let l = self.begin_loop(w.span.start, w.span.start, w.span.end, &w.body);
        self.loops[l].induction = self.induction_shape(w);
        let saved = self.region;
        self.region = self.loops[l].body;
        self.visit_expression(&w.test);
        self.visit_statement(&w.body);
        self.region = saved;
        self.end_loop();
    }

    fn visit_do_while_statement(&mut self, w: &DoWhileStatement<'a>) {
        let l = self.begin_loop(w.span.start, w.span.start, w.span.end, &w.body);
        let saved = self.region;
        self.region = self.loops[l].body;
        self.visit_statement(&w.body);
        self.visit_expression(&w.test);
        self.region = saved;
        self.end_loop();
    }

    fn visit_for_in_statement(&mut self, f: &ForInStatement<'a>) {
        self.visit_expression(&f.right);
        let l = self.begin_loop(f.span.start, f.right.span().end, f.span.end, &f.body);
        let saved = self.region;
        self.region = self.loops[l].body;
        self.visit_for_statement_left(&f.left);
        self.visit_statement(&f.body);
        self.region = saved;
        self.end_loop();
    }

    fn visit_for_of_statement(&mut self, f: &ForOfStatement<'a>) {
        self.visit_expression(&f.right);
        let l = self.begin_loop(f.span.start, f.right.span().end, f.span.end, &f.body);
        let saved = self.region;
        self.region = self.loops[l].body;
        self.visit_for_statement_left(&f.left);
        self.visit_statement(&f.body);
        self.region = saved;
        self.end_loop();
    }

    fn visit_break_statement(&mut self, b: &BreakStatement<'a>) {
        self.jump(b.label.as_ref().map(|l| l.name.as_str()), true);
    }

    fn visit_continue_statement(&mut self, c: &ContinueStatement<'a>) {
        self.jump(c.label.as_ref().map(|l| l.name.as_str()), false);
    }

    fn visit_return_statement(&mut self, r: &ReturnStatement<'a>) {
        self.mark_exit_all();
        walk::walk_return_statement(self, r);
    }

    fn visit_throw_statement(&mut self, t: &ThrowStatement<'a>) {
        self.mark_exit_all();
        walk::walk_throw_statement(self, t);
    }

    fn visit_yield_expression(&mut self, y: &YieldExpression<'a>) {
        self.mark_exit_all();
        walk::walk_yield_expression(self, y);
    }

    fn visit_import_expression(&mut self, i: &ImportExpression<'a>) {
        self.refuse(i.span.start, "import() is not allowed");
    }

    fn visit_import_meta(&mut self, i: &ImportMeta) {
        self.refuse(i.span.start, "import.meta is not allowed");
    }

    fn visit_debugger_statement(&mut self, d: &DebuggerStatement) {
        self.refuse(d.span.start, "debugger statements are not allowed");
    }

    fn visit_with_statement(&mut self, w: &WithStatement<'a>) {
        self.refuse(w.span.start, "with statements are not allowed");
    }

    fn visit_module_declaration(&mut self, m: &ModuleDeclaration<'a>) {
        self.refuse(m.span().start, "import and export declarations are not allowed");
    }

    fn visit_v8_intrinsic_expression(&mut self, e: &V8IntrinsicExpression<'a>) {
        self.refuse(e.span.start, "V8 intrinsics are not allowed");
    }
}

impl<'s, 'a> Analyzer<'s> {
    fn note_ref(&mut self, id: &IdentifierReference<'a>) {
        self.check_name(id.span.start, &id.name);
        if let Some(r) = id.reference_id.get() {
            self.ref_pos.insert(r, (id.span.start, self.ctx));
        }
    }

    fn iife(&mut self, start: u32, callee: &Expression<'a>) {
        self.iife_starts.insert(start);
        self.visit_expression(callee);
        if let Some(&g) = self.fn_by_start.get(&start) {
            self.func_calls.push((self.region, self.caller, g));
        }
    }

    fn class_key(&mut self, key: &PropertyKey<'a>, computed: bool) {
        self.check_property_key(key, computed);
        match key {
            PropertyKey::StaticIdentifier(_) | PropertyKey::PrivateIdentifier(_) => {}
            _ => {
                let e = key.to_expression();
                if computed && constant_key(e).is_none() {
                    self.expr_region(e, Owner::Always, false);
                } else {
                    self.visit_expression(e);
                }
            }
        }
    }

    fn static_block(&mut self, b: &StaticBlock<'a>) {
        let pos = b.body.first().map_or(b.span.end - 1, |s| s.span().start);
        let saved = (self.region, self.ctx, self.caller, self.case_stmt, self.params_of);
        self.ctx = self.new_ctx(false);
        self.caller = None;
        self.params_of = None;
        self.region = self.new_region(b.span.start, b.span.end, Site::Point(pos, false), pos, Owner::Always);
        let jumps = std::mem::take(&mut self.jumps);
        for s in &b.body {
            self.visit_statement(s);
        }
        self.jumps = jumps;
        (self.region, self.ctx, self.caller, self.case_stmt, self.params_of) = saved;
    }

    /// Assigns each token to the innermost region containing its start.
    fn count_tokens(&mut self, tokens: &[u32]) {
        let mut order: Vec<RegionId> = (0..self.regions.len())
            .filter(|&r| self.regions[r].start < self.regions[r].end)
            .collect();
        order.sort_by_key(|&r| {
            (
                self.regions[r].start,
                std::cmp::Reverse(self.regions[r].end),
                self.regions[r].id,
            )
        });
        let mut stack: Vec<RegionId> = Vec::new();
        let mut next = 0;
        for &t in tokens {
            while next < order.len() && self.regions[order[next]].start <= t {
                let r = order[next];
                while stack
                    .last()
                    .is_some_and(|&top| self.regions[top].end <= self.regions[r].start)
                {
                    stack.pop();
                }
                stack.push(r);
                next += 1;
            }
            while stack.last().is_some_and(|&top| self.regions[top].end <= t) {
                stack.pop();
            }
            if let Some(&top) = stack.last() {
                self.regions[top].tokens += 1;
                if let Owner::Func(g) = self.regions[top].owner
                    && let Some(d) = &self.funcs[g].delay
                    && !d.covered.iter().any(|&(s, e)| (s..e).contains(&t))
                {
                    self.regions[top].uncovered += 1;
                }
            }
        }
    }
}

// -- Charges --------------------------------------------------------------------------------

/// `k` plus, per term, trips × per-trip cost.
#[derive(Clone, Default)]
struct Cost {
    k: u64,
    iters: Vec<(Vec<String>, Cost)>,
}

impl Cost {
    fn render(&self) -> String {
        let mut terms = Vec::new();
        if self.k > 0 || self.iters.is_empty() {
            terms.push(self.k.to_string());
        }
        for (args, body) in &self.iters {
            terms.push(format!("$$km($$kn({}),{})", args.join(","), body.render()));
        }
        terms.join("+")
    }
}

struct Plan {
    main: String,
    inserts: Vec<Insert>,
}

#[derive(Clone, Copy)]
enum FnPlan {
    Checked,
    /// No check; this cost is added at each direct call site.
    Inline(u64),
}

struct Planner<'p, 's> {
    a: &'p Analyzer<'s>,
    must_check: Vec<bool>,
    delayed: Vec<bool>,
    memo: Vec<Option<FnPlan>>,
    charges: Vec<Option<Cost>>,
    before: Vec<(LoopId, Cost)>,
    /// Induction `while` loops with their per-pass cost, evaluated at the loop's start.
    induction: Vec<(LoopId, Cost)>,
}

impl<'s> Analyzer<'s> {
    fn plan(mut self) -> Plan {
        let n = self.funcs.len();
        let mut fn_of_sym: HashMap<SymbolId, FuncId> = HashMap::new();
        let mut must_check = vec![false; n];
        for (g, f) in self.funcs.iter().enumerate() {
            for &s in &f.names {
                fn_of_sym.insert(s, g);
            }
            must_check[g] = f.async_or_generator
                || f.role == Role::Value
                || f.names
                    .iter()
                    .any(|&s| self.value_used.contains(&s) || !self.unchanging(s));
        }
        let mut edges: Vec<Vec<FuncId>> = vec![Vec::new(); n];
        let calls: Vec<(RegionId, Option<FuncId>, FuncId)> = self
            .direct_calls
            .iter()
            .filter_map(|&(r, c, s)| fn_of_sym.get(&s).map(|&g| (r, c, g)))
            .chain(self.func_calls.iter().copied())
            .collect();
        for (r, caller, g) in calls {
            self.regions[r].calls.push(g);
            if let Some(c) = caller {
                edges[c].push(g);
            }
        }
        let escaping = must_check.clone();
        for (g, cyclic) in cyclic_nodes(&edges, &must_check).into_iter().enumerate() {
            must_check[g] |= cyclic;
        }
        // A function reached only by direct calls may run its check later in its body.
        let delayed: Vec<bool> = (0..n)
            .map(|g| must_check[g] && !escaping[g] && self.funcs[g].delay.is_some())
            .collect();

        let mut p = Planner {
            a: &self,
            must_check,
            delayed: delayed.clone(),
            memo: vec![None; n],
            charges: vec![None; self.regions.len()],
            before: Vec::new(),
            induction: Vec::new(),
        };
        let main = p.region_cost(0, Some((self.regions[0].frontier, self.regions[0].ctx)));
        p.charges[0] = Some(main);
        for g in 0..n {
            p.fn_plan(g);
        }
        for (r, region) in self.regions.iter().enumerate() {
            if region.owner == Owner::Always {
                let c = p.region_cost(r, Some((region.frontier, region.ctx)));
                p.charges[r] = Some(c);
            }
        }
        let Planner {
            charges,
            before,
            induction,
            ..
        } = p;

        let mut inserts = std::mem::take(&mut self.inserts);
        let mut main = String::new();
        for (r, cost) in charges.iter().enumerate() {
            let Some(cost) = cost else { continue };
            let region = &self.regions[r];
            let text = cost.render();
            if let Owner::Func(g) = region.owner
                && delayed[g]
            {
                let d = self.funcs[g].delay.as_ref().expect("delayed functions have a plan");
                for &site in &d.sites {
                    let (pos, end, text) = match site {
                        Site::WrapExpr(s, e) => (s, Some(e), expr_check(&text)),
                        Site::Point(p, _) => (p, None, stmt_check(&text)),
                        Site::Prelude | Site::WrapStmt(..) => unreachable!("delay sites are points or expressions"),
                    };
                    let len = end.map_or(region.end - region.start, |e| e - pos);
                    inserts.push(Insert {
                        pos,
                        open: true,
                        len,
                        id: region.id,
                        text,
                    });
                    if let Some(e) = end {
                        inserts.push(Insert {
                            pos: e,
                            open: false,
                            len,
                            id: region.id,
                            text: ")".into(),
                        });
                    }
                }
                continue;
            }
            match region.site {
                Site::Prelude => {
                    debug_assert_eq!(r, 0, "only the module region is charged in the prelude");
                    main = stmt_check(&text);
                }
                Site::Point(..) | Site::WrapStmt(..) => statement_at(&mut inserts, region, stmt_check(&text)),
                Site::WrapExpr(s, e) => {
                    let len = e - s;
                    inserts.push(Insert {
                        pos: s,
                        open: true,
                        len,
                        id: region.id,
                        text: expr_check(&text),
                    });
                    inserts.push(Insert {
                        pos: e,
                        open: false,
                        len,
                        id: region.id,
                        text: ")".into(),
                    });
                }
            }
        }
        for (l, cost) in induction {
            let lp = &self.loops[l];
            let ind = self.induction(lp).expect("planned as induction");
            let (w, g) = (format!("$$kw{l}"), format!("$$kg{l}"));
            let len = lp.end - lp.outer_start;
            let text = format!(
                "{{const {w}={},{g}=$$kh({},{},{},{},{w});",
                cost.render(),
                ind.var_text,
                ind.limit.text(),
                ind.step,
                ind.op
            );
            inserts.push(Insert {
                pos: lp.outer_start,
                open: true,
                len,
                id: lp.id,
                text,
            });
            inserts.push(Insert {
                pos: lp.end,
                open: false,
                len,
                id: lp.id,
                text: "}".into(),
            });
            let check = format!("if({g}&&($$kc-={w})<0)$$kc=$$kr($$kc);");
            statement_at(&mut inserts, &self.regions[lp.body], check);
        }
        for (l, cost) in before {
            let lp = &self.loops[l];
            let len = lp.end - lp.outer_start;
            let text = format!("{{{}", stmt_check(&cost.render()));
            inserts.push(Insert {
                pos: lp.outer_start,
                open: true,
                len,
                id: lp.id,
                text,
            });
            inserts.push(Insert {
                pos: lp.end,
                open: false,
                len,
                id: lp.id,
                text: "}".into(),
            });
        }
        inserts.sort_by(|x, y| {
            x.pos.cmp(&y.pos).then(x.open.cmp(&y.open)).then_with(|| {
                if x.open {
                    y.len.cmp(&x.len).then(x.id.cmp(&y.id))
                } else {
                    x.len.cmp(&y.len).then(y.id.cmp(&x.id))
                }
            })
        });
        Plan { main, inserts }
    }

    /// The loop's trip count can be computed when it starts: it is counted, nothing in it
    /// leaves early, and its limit doesn't change while it runs. A limit that is assigned
    /// still qualifies when it belongs to the loop's own function and every assignment is in
    /// that function's own code outside the loop: then nothing can run them during the loop.
    fn counted<'l>(&self, l: &'l Loop) -> Option<&'l Counted> {
        let c = l.counted.as_ref().filter(|_| !l.exits_early)?;
        let Bound::Sym(s, _) = c.limit else {
            return Some(c);
        };
        if self.unchanging(s) {
            return Some(c);
        }
        let own = matches!(self.sym_info.get(&s),
            Some(SymInfo::Param(x) | SymInfo::Lexical { ctx: x, .. } | SymInfo::Var(x)) if *x == l.ctx);
        let writes_outside = self.scoping.get_resolved_reference_ids(s).iter().all(|r| {
            !self.scoping.get_reference(*r).is_write()
                || self
                    .ref_pos
                    .get(r)
                    .is_some_and(|&(pos, ctx)| ctx == l.ctx && !(l.outer_start..l.end).contains(&pos))
        });
        (own && writes_outside && self.scoping.symbol_redeclarations(s).is_empty()).then_some(c)
    }

    /// The `while` can be charged once at entry: nothing in it leaves or skips the rest of its
    /// body, `v` is a binding of the loop's own function changed during the loop only by the
    /// step (every other assignment is in that function's own code outside the loop), and the
    /// limit never changes.
    fn induction<'l>(&self, l: &'l Loop) -> Option<&'l Induction> {
        let ind = l.induction.as_ref().filter(|_| !l.exits_early && !l.continued)?;
        let own = matches!(self.sym_info.get(&ind.var),
            Some(SymInfo::Param(x) | SymInfo::Lexical { ctx: x, .. } | SymInfo::Var(x)) if *x == l.ctx);
        let writes_ok = self.scoping.get_resolved_reference_ids(ind.var).iter().all(|r| {
            *r == ind.step_ref
                || !self.scoping.get_reference(*r).is_write()
                || self
                    .ref_pos
                    .get(r)
                    .is_some_and(|&(pos, ctx)| ctx == l.ctx && !(l.outer_start..l.end).contains(&pos))
        });
        let limit_ok = match ind.limit {
            Bound::Sym(s, _) => self.unchanging(s),
            Bound::Lit(_) | Bound::Builtin(_) => true,
        };
        (own && writes_ok && limit_ok && self.scoping.symbol_redeclarations(ind.var).is_empty()).then_some(ind)
    }

    /// `c` is `x` or nested in it; with `lexical`, no function declaration lies between.
    fn ctx_within(&self, mut c: CtxId, x: CtxId, lexical: bool) -> bool {
        while c != x {
            if lexical && self.ctxs[c].hoisted {
                return false;
            }
            match self.ctxs[c].parent {
                Some(p) => c = p,
                None => return false,
            }
        }
        true
    }

    /// The bound holds the value it will have at the loop wherever a charge at `pos` in
    /// `ctx` is evaluated.
    fn stable(&self, b: &Bound, pos: u32, ctx: CtxId) -> bool {
        match b {
            Bound::Lit(_) | Bound::Builtin(_) => true,
            Bound::Sym(s, _) => {
                self.unchanging(*s)
                    && match self.sym_info.get(s) {
                        Some(SymInfo::Param(x)) => self.ctx_within(ctx, *x, false),
                        Some(SymInfo::Lexical { end, ctx: x }) => *end <= pos && self.ctx_within(ctx, *x, true),
                        Some(SymInfo::Var(_)) | None => false,
                    }
            }
        }
    }
}

impl Planner<'_, '_> {
    fn inline_cost(&mut self, g: FuncId) -> u64 {
        if self.delayed[g] {
            return self.a.regions[self.a.funcs[g].region].uncovered;
        }
        if self.must_check[g] {
            return 0;
        }
        match self.fn_plan(g) {
            FnPlan::Checked => 0,
            FnPlan::Inline(k) => k,
        }
    }

    fn fn_plan(&mut self, g: FuncId) -> FnPlan {
        if let Some(p) = self.memo[g] {
            return p;
        }
        let a = self.a;
        let f = &a.funcs[g];
        let r = f.region;
        let checked = self.must_check[g];
        let frontier = |p: RegionId| checked.then_some((a.regions[p].frontier, a.regions[p].ctx));
        let cost = self.region_cost(r, frontier(r));
        let params: Vec<(RegionId, Cost)> = f
            .params
            .iter()
            .map(|&p| (p, self.region_cost(p, frontier(p))))
            .collect();
        let plan = if checked {
            self.charges[r] = Some(cost);
            for (p, c) in params {
                self.charges[p] = Some(c);
            }
            FnPlan::Checked
        } else {
            FnPlan::Inline(params.iter().fold(cost.k, |k, (_, c)| k.saturating_add(c.k)))
        };
        self.memo[g] = Some(plan);
        plan
    }

    /// The cost of one pass over region `r`, its charge evaluated at `at` (an offset and
    /// context; `None` when nothing is charged at the region's start, so nothing folds into
    /// it); schedules the charges of the loops inside it that don't fold into it.
    fn region_cost(&mut self, r: RegionId, at: Option<(u32, CtxId)>) -> Cost {
        let a = self.a;
        let region = &a.regions[r];
        let mut k = region.tokens.max(1);
        for &g in &region.calls {
            k = k.saturating_add(self.inline_cost(g));
        }
        let mut cost = Cost { k, iters: Vec::new() };
        for &l in &region.loops {
            let lp = &a.loops[l];
            let body = lp.body;
            let folds =
                |c: &Counted| at.is_some_and(|(pos, ctx)| a.stable(&c.start, pos, ctx) && a.stable(&c.limit, pos, ctx));
            match a.counted(lp) {
                Some(c) if folds(c) => {
                    let inner = self.region_cost(body, at);
                    cost.iters.push((trip_args(c), inner));
                }
                Some(c) => {
                    let inner = self.region_cost(body, Some((lp.outer_start, region.ctx)));
                    self.before.push((
                        l,
                        Cost {
                            k: 0,
                            iters: vec![(trip_args(c), inner)],
                        },
                    ));
                }
                None if a.induction(lp).is_some() => {
                    let inner = self.region_cost(body, Some((lp.outer_start, region.ctx)));
                    self.induction.push((l, inner));
                }
                None => {
                    let inner = self.region_cost(body, Some((a.regions[body].frontier, a.regions[body].ctx)));
                    self.charges[body] = Some(inner);
                }
            }
        }
        cost
    }
}

/// Writes `stmt` at a statement site: after a block's `{` (or a directive), or in braces put
/// around a single-statement loop body.
fn statement_at(inserts: &mut Vec<Insert>, region: &Region, stmt: String) {
    match region.site {
        Site::Point(pos, after_directive) => {
            let semi = if after_directive { ";" } else { "" };
            inserts.push(Insert {
                pos,
                open: true,
                len: region.end - region.start,
                id: region.id,
                text: format!("{semi}{stmt}"),
            });
        }
        Site::WrapStmt(s, e) => {
            inserts.push(Insert {
                pos: s,
                open: true,
                len: e - s,
                id: region.id,
                text: format!("{{{stmt}"),
            });
            inserts.push(Insert {
                pos: e,
                open: false,
                len: e - s,
                id: region.id,
                text: "}".into(),
            });
        }
        Site::Prelude | Site::WrapExpr(..) => unreachable!("loop and block regions have statement sites"),
    }
}

fn trip_args(c: &Counted) -> Vec<String> {
    vec![
        c.start.text().to_string(),
        c.limit.text().to_string(),
        c.step.clone(),
        c.op.to_string(),
        u8::from(c.incdec).to_string(),
    ]
}

/// The nodes on a cycle of `edges` among nodes that aren't `excluded` (Tarjan's algorithm).
fn cyclic_nodes(edges: &[Vec<usize>], excluded: &[bool]) -> Vec<bool> {
    let n = edges.len();
    let mut index = vec![usize::MAX; n];
    let mut low = vec![0; n];
    let mut on_stack = vec![false; n];
    let mut stack = Vec::new();
    let mut cyclic = vec![false; n];
    let mut next = 0;
    for root in 0..n {
        if excluded[root] || index[root] != usize::MAX {
            continue;
        }
        let mut work: Vec<(usize, usize)> = vec![(root, 0)];
        index[root] = next;
        low[root] = next;
        next += 1;
        stack.push(root);
        on_stack[root] = true;
        while let Some(&mut (v, ref mut i)) = work.last_mut() {
            if let Some(&w) = edges[v].get(*i) {
                *i += 1;
                if excluded[w] {
                    continue;
                }
                if w == v {
                    cyclic[v] = true;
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
                continue;
            }
            work.pop();
            if let Some(&(u, _)) = work.last() {
                low[u] = low[u].min(low[v]);
            }
            if low[v] == index[v] {
                let mut component = Vec::new();
                loop {
                    let w = stack.pop().expect("Tarjan stack holds the component");
                    on_stack[w] = false;
                    component.push(w);
                    if w == v {
                        break;
                    }
                }
                if component.len() > 1 {
                    for w in component {
                        cyclic[w] = true;
                    }
                }
            }
        }
    }
    cyclic
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::process::{Command, Stdio};

    /// Reads `{jobs: [...]}` from stdin and prints one result per job. A job runs `src` as the
    /// original module (`orig`, an async strict function of `refs`) or as compiled output
    /// (`comp`, or `bare`: in a fresh realm whose global object has had every deletable
    /// property deleted) with the counter starting at `start` and a refill that adds `allow`
    /// and throws once called more than `max` times or when `allow` can't cover the debt. It is
    /// run `runs` times; `time` holds each run's milliseconds.
    const HARNESS: &str = r#"
const vm = require("node:vm"), util = require("node:util"), fs = require("node:fs");
const AsyncFunction = (async function () {}).constructor;
const { allowed, jobs } = JSON.parse(fs.readFileSync(0, "utf8"));
const refs = { double: (x) => x * 2, data: [3, 1, 2], tag: "refs" };
(async () => {
  const out = [];
  for (const j of jobs) {
    const r = { refills: 0, refillArgs: [], time: [] };
    let body, get;
    try {
      if (j.mode === "orig") {
        body = new AsyncFunction("refs", '"use strict";' + j.src);
      } else {
        let b = {}, F;
        if (j.mode === "bare") {
          const ctx = vm.createContext({});
          b = vm.runInContext(
            "const b = {}; for (const n of " + JSON.stringify(allowed) + ") b[n] = globalThis[n];" +
              "const g = globalThis; for (const k of Reflect.ownKeys(g)) delete g[k]; b",
            ctx,
          );
          F = vm.runInContext(j.src, ctx, { filename: "mod.js" });
        } else {
          for (const n of allowed) b[n] = globalThis[n];
          F = vm.runInThisContext(j.src, { filename: "mod.js" });
        }
        const [g, set, bd] = F(b, (c) => {
          r.refills++;
          if (r.refillArgs.length < 4) r.refillArgs.push(String(c));
          if (r.refills > j.max || c + j.allow < 0) {
            r.refused = 1;
            throw new Error("budget exhausted");
          }
          return c + j.allow;
        });
        set(j.start);
        body = bd;
        get = g;
      }
      for (let i = 0; i < j.runs; i++) {
        const t0 = performance.now();
        const v = await body(refs);
        r.time.push(performance.now() - t0);
        r.value = util.inspect(v, { depth: 20 });
      }
    } catch (e) {
      r.error = String(e && e.name) + ": " + String(e && e.message);
      r.stack = String(e && e.stack);
    }
    if (get) r.counter = String(get());
    out.push(r);
  }
  process.stdout.write(JSON.stringify(out));
})();
"#;

    #[derive(Debug, Default)]
    struct Run {
        value: Option<String>,
        error: Option<String>,
        stack: String,
        refills: u64,
        refused: bool,
        refill_args: Vec<f64>,
        counter: Option<f64>,
        time: Vec<f64>,
    }

    struct Job<'j> {
        src: &'j str,
        mode: &'static str,
        start: f64,
        allow: f64,
        max: u64,
        runs: u32,
    }

    fn json_str(s: &str) -> String {
        let mut o = String::from("\"");
        for c in s.chars() {
            match c {
                '"' => o.push_str("\\\""),
                '\\' => o.push_str("\\\\"),
                c if (c as u32) < 0x20 || c == '\u{2028}' || c == '\u{2029}' => {
                    o.push_str(&format!("\\u{:04x}", c as u32))
                }
                c => o.push(c),
            }
        }
        o.push('"');
        o
    }

    /// A minimal reader for the harness's output: an array of flat objects whose values are
    /// strings, numbers, or arrays of those.
    fn parse_runs(text: &str) -> Vec<Run> {
        #[derive(Debug)]
        enum V {
            S(String),
            N(f64),
            A(Vec<V>),
        }
        struct P<'t> {
            b: &'t [u8],
            i: usize,
        }
        impl P<'_> {
            fn ws(&mut self) {
                while self.b[self.i].is_ascii_whitespace() {
                    self.i += 1;
                }
            }
            fn eat(&mut self, c: u8) {
                self.ws();
                assert_eq!(self.b[self.i], c, "at {}", self.i);
                self.i += 1;
            }
            fn peek(&mut self) -> u8 {
                self.ws();
                self.b[self.i]
            }
            fn string(&mut self) -> String {
                self.eat(b'"');
                let mut out: Vec<u16> = Vec::new();
                loop {
                    let c = self.b[self.i];
                    self.i += 1;
                    match c {
                        b'"' => break,
                        b'\\' => {
                            let e = self.b[self.i];
                            self.i += 1;
                            match e {
                                b'n' => out.push(10),
                                b't' => out.push(9),
                                b'r' => out.push(13),
                                b'b' => out.push(8),
                                b'f' => out.push(12),
                                b'u' => {
                                    let h = std::str::from_utf8(&self.b[self.i..self.i + 4]).unwrap();
                                    out.push(u16::from_str_radix(h, 16).unwrap());
                                    self.i += 4;
                                }
                                c => out.push(c as u16),
                            }
                        }
                        _ => {
                            let start = self.i - 1;
                            let len = match c {
                                0..0x80 => 1,
                                0xC0..0xE0 => 2,
                                0xE0..0xF0 => 3,
                                _ => 4,
                            };
                            self.i = start + len;
                            out.extend(std::str::from_utf8(&self.b[start..self.i]).unwrap().encode_utf16());
                        }
                    }
                }
                String::from_utf16_lossy(&out)
            }
            fn value(&mut self) -> V {
                match self.peek() {
                    b'"' => V::S(self.string()),
                    b'[' => {
                        self.eat(b'[');
                        let mut items = Vec::new();
                        while self.peek() != b']' {
                            items.push(self.value());
                            if self.peek() == b',' {
                                self.eat(b',');
                            }
                        }
                        self.eat(b']');
                        V::A(items)
                    }
                    _ => {
                        let s = self.i;
                        while !matches!(self.b[self.i], b',' | b'}' | b']') {
                            self.i += 1;
                        }
                        V::N(std::str::from_utf8(&self.b[s..self.i]).unwrap().trim().parse().unwrap())
                    }
                }
            }
        }
        let num = |v: &V| match v {
            V::N(n) => *n,
            V::S(s) => s.parse().unwrap_or(f64::NAN),
            V::A(_) => panic!("array"),
        };
        let mut p = P {
            b: text.as_bytes(),
            i: 0,
        };
        let mut runs = Vec::new();
        p.eat(b'[');
        while p.peek() != b']' {
            p.eat(b'{');
            let mut run = Run::default();
            while p.peek() != b'}' {
                let key = p.string();
                p.eat(b':');
                let v = p.value();
                match (key.as_str(), v) {
                    ("value", V::S(s)) => run.value = Some(s),
                    ("error", V::S(s)) => run.error = Some(s),
                    ("stack", V::S(s)) => run.stack = s,
                    ("refills", v) => run.refills = num(&v) as u64,
                    ("refused", _) => run.refused = true,
                    ("counter", v) => run.counter = Some(num(&v)),
                    ("refillArgs", V::A(a)) => run.refill_args = a.iter().map(num).collect(),
                    ("time", V::A(a)) => run.time = a.iter().map(num).collect(),
                    (k, v) => panic!("unexpected {k}: {v:?}"),
                }
                if p.peek() == b',' {
                    p.eat(b',');
                }
            }
            p.eat(b'}');
            runs.push(run);
            if p.peek() == b',' {
                p.eat(b',');
            }
        }
        runs
    }

    fn node(jobs: &[Job<'_>]) -> Vec<Run> {
        let allowed: Vec<String> = ALLOWED.iter().map(|n| json_str(n)).collect();
        let jobs: Vec<String> = jobs
            .iter()
            .map(|j| {
                format!(
                    "{{\"src\":{},\"mode\":\"{}\",\"start\":{:e},\"allow\":{:e},\"max\":{},\"runs\":{}}}",
                    json_str(j.src),
                    j.mode,
                    j.start,
                    j.allow,
                    j.max,
                    j.runs
                )
            })
            .collect();
        let input = format!("{{\"allowed\":[{}],\"jobs\":[{}]}}", allowed.join(","), jobs.join(","));
        let mut child = Command::new("node")
            .args(["-e", HARNESS])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("node must be on PATH to run these tests");
        child.stdin.take().unwrap().write_all(input.as_bytes()).unwrap();
        let out = child.wait_with_output().unwrap();
        assert!(
            out.status.success(),
            "harness failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        parse_runs(&String::from_utf8(out.stdout).unwrap())
    }

    fn comp(src: &str) -> String {
        compile(src).unwrap_or_else(|e| panic!("{e} in {src:?}"))
    }

    /// The compiled module's body: the source with its insertions, without the prelude.
    fn comp_body(src: &str) -> String {
        let out = comp(src);
        let at = out.find("async function(refs){\"use strict\";").unwrap();
        out[at..].to_string()
    }

    fn job<'j>(src: &'j str, mode: &'static str) -> Job<'j> {
        Job {
            src,
            mode,
            start: 1e15,
            allow: 1e15,
            max: 1000,
            runs: 1,
        }
    }

    fn run_compiled(src: &str, start: f64, allow: f64, max: u64) -> Run {
        let c = comp(src);
        node(&[Job {
            src: &c,
            mode: "comp",
            start,
            allow,
            max,
            runs: 1,
        }])
        .pop()
        .unwrap()
    }

    fn rejects(src: &str, line: u32, fragment: &str) {
        let e = compile(src).expect_err(src);
        assert_eq!(e.line, line, "{e} for {src:?}");
        assert!(e.message.contains(fragment), "{e} for {src:?}");
    }

    const CORPUS: &[&str] = &[
        // Closures and counters.
        "let n = 0; const inc = () => ++n; inc(); inc(); return n;",
        "function make() { let c = 0; return { inc() { return ++c }, get value() { return c } } }\n\
         const m = make(); m.inc(); m.inc(); return m.value;",
        // Classes, inheritance, accessors, statics, private members, computed members.
        "class A { #x = 1; static count = 0; constructor(y) { this.y = y; A.count++ }\n\
           get x() { return this.#x } set x(v) { this.#x = v * 2 } static make(y) { return new A(y) } }\n\
         class B extends A { constructor() { super(5) } toString() { return `B(${this.x},${this.y})` } }\n\
         const b = new B(); b.x = 4; return [String(b), A.count, A.make(1).y];",
        "const k = 'dyn'; class C { [k]() { return 1 } static [k + 'S'] = 2; ['lit']() { return 3 } }\n\
         return [new C().dyn(), C.dynS, new C().lit()];",
        "class P { static #n = 0; static { P.#n = 41 } static next() { return ++P.#n } } return P.next();",
        "class Q { x = this.constructor.name; y = (() => this.x + '!')() } return new Q().y;",
        "const Base = class { hi() { return 'base' } }; class D extends Base { hi() { return super.hi() + '+' } } return new D().hi();",
        "const o = { a: 1, get b() { return this.a + 1 }, set c(v) { this.a = v }, ['d' + 1]: 4 }; o.c = 10; return [o.b, o.d1];",
        // Destructuring, defaults, spread, rest.
        "const { a, b: [c, d = 4], ...rest } = { a: 1, b: [3], e: 5, f: 6 }; return [a, c, d, rest];",
        "function f({ x = 1, y } = {}, [z, ...w] = [7, 8, 9], ...more) { return [x, y, z, w, more] }\n\
         return [f(), f({ y: 2 }, [1], 5, 6)];",
        "const k = 'q'; const { [k]: v = 3, [k + 'r']: u } = { qr: 9 }; let p, q; ({ [k]: p, q = 2 } = {}); return [v, u, p, q];",
        "const arr = [1, 2, 3]; const o = { ...{ a: 1 }, b: 2 }; return [Math.max(...arr), [...arr, ...'ab'], o];",
        "let a = 1, b = 2; [a, b] = [b, a]; return [a, b];",
        // Optional chaining and nullish operators.
        "const o = { a: { b: [10, 20] }, f() { return 7 } }; const k = 1; const n = null;\n\
         return [o?.a?.b?.[k], n?.[k], n?.x.y.z, o.f?.(), o.g?.(), n ?? 'dflt', 0 || 'or', (n?.x) ?? 5];",
        "let x = null; x ??= 4; let y = 1; y ||= 9; let z = 1; z &&= 3; const o = {}; const k = 'p'; o[k] ??= 6; o[k] ||= 7; return [x, y, z, o];",
        // Labels, break, continue.
        "const out = []; outer: for (let i = 0; i < 4; i++) { inner: for (let j = 0; j < 4; j++) {\n\
           if (j === 2) continue outer; if (i === 3) break outer; out.push(i * 10 + j) } } return out;",
        "let s = ''; blk: { s += 'a'; if (s) break blk; s += 'b' } return s;",
        "let n = 0; do { n++ } while (n < 5); let m = 0; while (true) { if (++m > 3) break } return [n, m];",
        "const out = []; for (let i = 10; i > 0; i -= 3) out.push(i); for (let i = 0; i <= 6; i += 2) out.push(i);\n\
         for (var j = 5; j >= 3; j--) out.push(j); for (let i = 0n; i < 3n; i++) out.push(i); return out;",
        "let s = 0; const n = 100; for (let i = 0; i < n; ++i) { for (let j = 0; j < i; j++) s += j } return s;",
        "let s = 0; for (let i = 0; i < 10; i++) { if (i % 2) continue; s += i } return s;",
        "let s = 0; for (let i = 0; i < 10; i++) { if (i === 5) break; s += i } return s;",
        "const o = { b: 2, a: 1 }; const ks = []; for (const k in o) ks.push(k); for (const [k, v] of Object.entries(o)) ks.push(k + v); return ks;",
        "let s = 0; for (let i = 0, j = 10; i < j; i++, j--) s += i * j; return s;",
        // Generators and iterators.
        "function* gen(n) { for (let i = 0; i < n; i++) yield i * i; return 'done' } return [...gen(4)];",
        "function* inf() { let i = 0; while (true) yield i++ } const out = []; for (const x of inf()) { if (x > 4) break; out.push(x) } return out;",
        "const it = { from: 1, to: 4, [Symbol.iterator]() { let c = this.from, t = this.to; return { next: () => c <= t ? { value: c++, done: false } : { value: undefined, done: true } } } }; return Array.from(it);",
        "function* d() { yield* [1, 2]; const x = yield 3; return x } const g = d(); return [g.next(), g.next(), g.next(), g.next(9)];",
        // Async.
        "const sleep = (v) => new Promise((r) => r(v)); const a = await sleep(1); const b = await Promise.all([sleep(2), sleep(3)]); return [a, b];",
        "async function f(x) { await null; return x + 1 } async function* g() { yield 1; yield 2 } const out = []; for await (const v of g()) out.push(await f(v)); return out;",
        "const p = Promise.resolve(5).then((x) => x * 2); return { then(r) { r(p) } };",
        "try { await Promise.reject(new RangeError('no')) } catch (e) { return e.name + ':' + e.message }",
        // Templates, tagged templates, regexes, strings.
        "const n = 3; const t = (s, ...v) => s.raw.join('|') + v.join(','); return [`a${n}b${n * 2}c`, t`x${1}y${2}\\n`, `plain`];",
        "const re = /(\\d+)-(\\w+)/g; const s = 'a 12-ab 3-c'; return [...s.matchAll(re)].map((m) => m[1] + m[2]).concat(s.replace(/\\s/g, '_'), /a\\/b/.test('a/b'));",
        "const x = 10 / 2 / 5; const r = /=/.source; return [x, r, 'a/b'.split('/')];",
        // try/finally ordering.
        "const log = []; function f() { try { log.push(1); return 'r' } finally { log.push(2) } } log.push(f()); try { throw 1 } catch { log.push(3) } finally { log.push(4) } return log;",
        "function f() { for (let i = 0; i < 5; i++) { try { if (i === 2) return i } finally { } } } return f();",
        // ASI hazards.
        "let a = 1\nlet b = a\n;[a, b] = [b, 2]\nconst c = `t`\n;(function () { a++ })()\nreturn [a, b, c]",
        "const f = () => 1\nconst g = f\n(() => 0)\nreturn typeof g",
        "let x = 1\nx\n++\nx\nreturn x",
        "function f() {\n  return\n  42\n}\nreturn f()",
        "const f = (s) => s[0] + '!'\nconst r = f\n`x`\nreturn r",
        "const o = { a: 1 }\nconst k = 'a'\nconst v = o\n[k]\nreturn v",
        // Recursion, mutual recursion, IIFEs, immediately invoked arrows.
        "function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2) } return fib(15);",
        "function even(n) { return n === 0 ? true : odd(n - 1) } function odd(n) { return n === 0 ? false : even(n - 1) } return [even(10), odd(7)];",
        "return (function (a) { return a * 2 })(21) + (() => 1)() + (function named(n) { return n ? n + named(n - 1) : 0 })(4);",
        "const sq = (x) => x * x; function sum(n) { let s = 0; for (let i = 0; i < n; i++) s += sq(i); return s } return sum(10);",
        // Computed keys: conversions run once, symbols pass, numbers stay numbers.
        "let n = 0; const k = { toString() { n++; return 'a' } }; const o = { a: 1 }; const r = o[k]; o[k] += 1; o[k]++; delete o[k]; return [r, n, o];",
        "const s = Symbol('s'); const o = { [s]: 1 }; const k = s; const arr = [5, 6]; const i = 1; return [o[k], arr[i], arr[i - 1], arr['length'], s in o];",
        "const k = { [Symbol.toPrimitive](hint) { return hint } }; const o = { string: 's', default: 'd' }; return [o[k], `${k}`];",
        "const a = []; for (let i = 0; i < 5; i++) a[i] = i * 2; const m = new Map([[1, 'x']]); return [a, m.get(1), [...new Set([1, 1, 2])]];",
        // Misc built-ins and operators.
        "return [typeof undefined, NaN !== NaN, Infinity > 1e308, parseInt('ff', 16), JSON.stringify({ a: [1, { b: 2 }] }), Number.isInteger(5), Object.keys({ x: 1 })];",
        "return [2 ** 10, 7 % 3, -7 >> 1, -7 >>> 28, 5 & 3, 5 | 3, 5 ^ 3, ~5, !0, void 0, 1 < 2 < 3, '5' * '2'];",
        "const p = new Proxy({}, { get: (t, k) => 'got ' + String(k) }); const k = 'z'; return [p.x, p[k], Reflect.ownKeys({ a: 1, [Symbol.iterator]: 0 }).length];",
        "const e = new TypeError('bad'); return [e instanceof Error, e.message, Object.prototype.toString.call([]), new.target === undefined, arguments.length];",
        "return [refs.tag, refs.double(21), refs.data.slice().sort(), refs.data.map((x) => x + 1)];",
        "switch (3) { case 1: return 'one'; case 3: { let z = 'three'; return z } default: return 'other' }",
        "let r = ''; for (const c of 'héllo😀') r = c + r; return [r, 'abc'.at(-1), [1, [2, [3]]].flat(Infinity)];",
        "const mod = { add(a, b) { return a + b }, mul: (a, b) => a * b }; return mod;",
        "const big = 2n ** 64n; return [big.toString(), BigInt.asUintN(8, 257n), typeof big];",
        "const ta = new Uint8Array([1, 2, 300]); const dv = new DataView(new ArrayBuffer(4)); dv.setInt16(0, -2); return [Array.from(ta), dv.getInt16(0), ta.length];",
        "let s = 0; let i = 0; for (;;) { if (i++ > 5) break; s += i } return s;",
        "const w = new WeakMap(); const key = {}; w.set(key, 1); return [w.get(key), w.has({})];",
        "function f() { return this } return [f(), (0, f)(), typeof f.call(5)];",
    ];

    #[test]
    fn corpus_runs_identically() {
        assert!(CORPUS.len() >= 40);
        let compiled: Vec<String> = CORPUS.iter().map(|s| comp(s)).collect();
        let mut jobs = Vec::new();
        for (src, c) in CORPUS.iter().zip(&compiled) {
            jobs.push(job(src, "orig"));
            jobs.push(job(c, "comp"));
            jobs.push(job(c, "bare"));
        }
        let runs = node(&jobs);
        for (i, set) in runs.chunks(3).enumerate() {
            let orig = &set[0];
            assert!(
                orig.error.is_none(),
                "original failed: {:?} for {:?}",
                orig.error,
                CORPUS[i]
            );
            for got in &set[1..] {
                assert_eq!(
                    (&orig.value, &orig.error),
                    (&got.value, &got.error),
                    "source {:?}\ncompiled: {}\nstack: {}",
                    CORPUS[i],
                    compiled[i],
                    got.stack
                );
                assert_eq!(got.refills, 0, "{:?}", CORPUS[i]);
            }
        }
    }

    #[test]
    fn output_is_input_with_insertions_on_the_same_lines() {
        for src in CORPUS {
            let out = comp(src);
            let body_start = out.find("async function(refs){\"use strict\";").unwrap();
            let body = &out[body_start..];
            assert_eq!(body.matches('\n').count(), src.matches('\n').count() + 1, "{src:?}");
            // Every original line appears, in order, inside the corresponding output line.
            for (orig, got) in src.split('\n').zip(body.split('\n')) {
                let mut rest = got;
                for c in orig.chars() {
                    let at = rest
                        .find(c)
                        .unwrap_or_else(|| panic!("{c:?} of {orig:?} missing in {got:?}"));
                    rest = &rest[at + c.len_utf8()..];
                }
            }
        }
    }

    #[test]
    fn refuses_free_names_and_assignment_to_builtins() {
        rejects("return globalThis", 1, "globalThis is not defined");
        rejects("return new WeakRef({})", 1, "WeakRef");
        rejects("return Atomics", 1, "Atomics");
        rejects("return WebAssembly", 1, "WebAssembly");
        comp(
            "return [Date, Intl, Temporal, Float16Array, DisposableStack, AsyncDisposableStack, SuppressedError, escape, unescape]",
        );
        rejects("const x = 1;\nreturn SharedArrayBuffer", 2, "SharedArrayBuffer");
        rejects("return typeof window", 1, "window");
        rejects("Function('return 1')", 1, "Function");
        rejects("eval('1')", 1, "eval");
        rejects("console.log(1)", 1, "console");
        rejects("setTimeout(() => 0)", 1, "setTimeout");
        rejects("x = 1", 1, "x is not defined");
        rejects("Math = {}", 1, "assignment to the built-in Math");
        rejects("undefined = 1", 1, "assignment to the built-in undefined");
        rejects("[Object] = [1]", 1, "assignment to the built-in Object");
        rejects("Array++", 1, "assignment to the built-in Array");
        // Shadowing an allowed name inside the module is the module's own business.
        comp("let Math = 1; Math = 2; function Array() {} return Math;");
    }

    #[test]
    fn refuses_forbidden_syntax() {
        rejects("import x from 'y'", 1, "import");
        rejects("export const x = 1", 1, "export");
        rejects("return import('x')", 1, "import() is not allowed");
        rejects("return import.meta", 1, "import.meta");
        rejects("with ({}) {}", 1, "with");
        rejects("\n\ndebugger", 3, "debugger");
        rejects("function f() {\n  return 010\n}", 2, "");
        rejects("@dec class A {}", 1, "decorators");
        comp("{ using x = null; await using y = null }");
        rejects("class A { accessor x = 1 }", 1, "accessor");
        rejects("}); (function () {", 1, "");
        rejects("return 1 /*", 1, "");
        rejects("#!/bin/sh\nreturn 1", 1, "");
    }

    #[test]
    fn refuses_reserved_names() {
        rejects("let $$kc = 1", 1, "reserved");
        rejects("const f = ($$kr) => 1", 1, "reserved");
        rejects("return $$kk", 1, "reserved");
        rejects("function $$kn() {}", 1, "reserved");
        rejects("let \\u0024\\u0024kc = 1", 1, "reserved");
        rejects("try {} catch ($$kx) {}", 1, "reserved");
        comp("const o = { $$kc: 1 }; return o.$$kc;");
    }

    #[test]
    fn refuses_forbidden_keys_statically() {
        rejects("const o = {}; return o.__proto__", 1, "__proto__");
        rejects("const o = {};\nreturn o['__proto__']", 2, "__proto__");
        rejects("const o = {}; return o[`__defineGetter__`]", 1, "__defineGetter__");
        rejects("return { __proto__: null }", 1, "__proto__");
        rejects("return { '__lookupSetter__'() {} }", 1, "__lookupSetter__");
        rejects("const { __proto__: p } = {}", 1, "__proto__");
        rejects("let p; ({ __proto__: p } = {})", 1, "__proto__");
        rejects("class A { __defineSetter__() {} }", 1, "__defineSetter__");
        rejects("const o = {}; o?.__lookupGetter__", 1, "__lookupGetter__");
        rejects("const k = 1; return { ['__proto__']: k }", 1, "__proto__");
    }

    #[test]
    fn forbidden_keys_throw_at_run_time() {
        for src in [
            "const k = '__proto__'; const o = {}; return o[k]",
            "const k = '__proto'; const o = {}; o[k + '__'] = {}",
            "const o = {}; return o[{ toString() { return '__defineGetter__' } }]",
            "const k = '__proto__'; return { [k]: 1 }",
            "const k = '__lookupSetter__'; const { [k]: v } = {}; return v",
            "const k = '__proto__'; class A { static [k] = 1 } return A",
            "const k = '__proto__'; const o = {}; return o?.[k]",
            "const k = '__proto__'; const o = {}; delete o[k]",
        ] {
            let run = run_compiled(src, 1e15, 1e15, 0);
            assert_eq!(
                run.error.as_deref().map(|e| e.starts_with("TypeError: property key")),
                Some(true),
                "{src:?}: {run:?}"
            );
        }
    }

    /// The refill was refused and the module then stopped, by the refusal's error or (when it
    /// catches every refusal) by returning.
    fn exhausts(src: &str) {
        let run = run_compiled(src, 100.0, 100.0, 10);
        assert!(run.refused, "{src:?}: {run:?}");
        assert!(
            run.error.is_none() || run.error.as_deref() == Some("Error: budget exhausted"),
            "{src:?}: {run:?}"
        );
    }

    #[test]
    fn runaway_work_is_stopped_by_the_budget() {
        for src in [
            "for (;;) {}",
            "while (true) {}",
            "do {} while (true)",
            "let i = 0; while (i >= 0) i++",
            "for (const x of [1]) { while (1); }",
            "lbl: for (;;) { continue lbl }",
            "function a(n) { return b(n) } function b(n) { return a(n) } a(1)",
            "function f() { f() } f()",
            "function f(n) { if (n < 0) return 0; return f(n + 1) } f(0)",
            "function f(n) { return n < 0 ? 0 : f(n + 1) } f(0)",
            "function f(n) { const k = n + 1; if (k < 0) return; try { f(k) } catch {} try { f(k) } catch {} } f(0)",
            "const fs = [() => fs[0]()]; fs[0]()",
            "const o = { get x() { return this.x } }; return o.x",
            "const o = { valueOf() { return o + 1 } }; return o + 1",
            "function* inf() { while (true) yield 1 } for (const x of inf()) {}",
            "function* inf() { let i = 0; for (;;) yield i++ } let s = 0; for (const x of inf()) s += x",
            "const p = new Proxy({}, { get(t, k, r) { return r[k] } }); return p.x",
            "class A { x = new A() } new A()",
            "function f(a = f()) {} f()",
            "function f() { try { f() } catch {} try { f() } catch {} } f()",
            "const f = function g() { return [1].map(g) }; f()",
            "async function f() { await null; return f() } await f()",
            "for (let i = 0; i < Infinity; i++) {}",
            "for (let i = 0; i < 10; i += 0) {}",
            "for (let i = 1e300; i < 2e300; i++) {}",
            "const n = { valueOf() { return 10 } }; for (let i = 0; i < n; i++) {}",
        ] {
            exhausts(src);
        }
    }

    #[test]
    fn nested_counted_loops_charge_once_up_front() {
        let src = "let s = 0; for (let i = 0; i < 1e9; i++) for (let j = 0; j < 1e9; j++) {} return s";
        let out = comp_body(src);
        let after = &out[out.find("for (let i").unwrap()..];
        assert!(!after.contains("$$kc-="), "{out}");
        let run = run_compiled(src, 0.0, 1.0, 0);
        assert_eq!(run.error.as_deref(), Some("Error: budget exhausted"));
        assert_eq!(run.refills, 1);
        assert!(run.refill_args[0] < -1e18, "{run:?}");

        let small = "let s = 0; for (let i = 0; i < 100; i++) for (let j = 0; j < 100; j++) s++; return s";
        let run = run_compiled(small, 1e9, 1e9, 0);
        assert_eq!(run.value.as_deref(), Some("10000"));
        assert_eq!(run.refills, 0);
        let spent = 1e9 - run.counter.unwrap();
        assert!(spent > 10000.0 * 5.0 && spent < 10000.0 * 20.0, "{spent}");
        let out = comp_body("a: for (let j = 0; j < 2; j++) for (let i = 0; i < 10; i++) { continue a }");
        assert!(out.contains("$$kn(0,2,") && !out.contains("$$kn(0,10,"), "{out}");
    }

    #[test]
    fn induction_while_loops_charge_once_at_entry() {
        for (src, passes) in [
            ("let i = 0, n = 0; while (i < 1000) { n++; i++ } return n", 1000.0),
            ("let i = 1000, n = 0; while (i > 0) { i -= 3; n++ } return n", 334.0),
            (
                "let i = 0, n = 0; const e = 50; while (e >= i) { n++; i += 0.5 } return n",
                101.0,
            ),
            (
                "function f(v) { let n = 0; while (v <= 20) { v++; n++ } return n } return f(0)",
                21.0,
            ),
        ] {
            let out = comp_body(src);
            assert!(out.contains("$$kh("), "{src}: {out}");
            let run = run_compiled(src, 1e9, 1e9, 0);
            assert_eq!(
                run.value.as_deref().map(|v| v.parse::<f64>().unwrap()),
                Some(passes),
                "{src}: {run:?}"
            );
            let spent = 1e9 - run.counter.unwrap();
            assert!(spent >= passes * 5.0 && spent < passes * 20.0 + 200.0, "{src}: {spent}");
            // Charged up front: with budget for the module's entry but not the loop, the first
            // pass (which would throw a TypeError) never runs.
            let run = run_compiled(&src.replace("n++", "n++, refs.tag.x.y"), 100.0, 0.0, 0);
            assert_eq!(run.error.as_deref(), Some("Error: budget exhausted"), "{src}: {run:?}");
            assert_eq!(run.refills, 1, "{src}: {run:?}");
        }
        // Not numbers at entry, or a step that can't reach the limit: checked every pass.
        let run = run_compiled(
            "let i = '0', n = 0; while (i < 1000) { n++; i++ } return n",
            1e9,
            1e9,
            0,
        );
        assert_eq!(run.value.as_deref(), Some("1000"));
        exhausts("let i = 0; while (i < 10) { i-- }");
        exhausts("let i = 0; while (i < Infinity) { i++ }");
        exhausts("let i = { valueOf() { return 0 } }; while (i < 10) {}");
        for src in [
            "let i = 0; while (i < 10) { if (i) i++ }",
            "let i = 0; while (i < 10) { i++; i++ }",
            "let i = 0; while (i < 10) { i++; if (i) break }",
            "let i = 0; while (i < 10) { i++; if (i) continue }",
            "let i = 0; while (i < 10) { i++; if (i) return }",
            "let i = 0; const g = () => { i = 0 }; while (i < 10) { i++; g() }",
            "let i = 0, n = 10; n = 5; while (i < n) { i++ }",
            "let i = 0; while (i++ < 10) {}",
            "let i = 0; while (i < 10) { i += '1' }",
            "function* g() { let i = 0; while (i < 10) { i++; yield i } }",
            "let i = 0; a: while (i < 10) { i++; for (;;) continue a }",
        ] {
            let out = comp_body(src);
            assert!(!out.contains("$$kh("), "{src} charged at entry: {out}");
        }
    }

    #[test]
    fn dependent_inner_loop_charges_per_outer_pass() {
        let out = comp_body("let s = 0; for (let i = 0; i < 10; i++) for (let j = 0; j < i; j++) s++; return s");
        let inner = &out[out.find("for (let j").unwrap() - 60..];
        assert!(inner.contains("$$kn(0,i,1,0,1)"), "{out}");
    }

    #[test]
    fn early_exits_disqualify_counting() {
        for src in [
            "for (let i = 0; i < 10; i++) { if (i) break }",
            "for (let i = 0; i < 10; i++) { return }",
            "for (let i = 0; i < 10; i++) { throw 1 }",
            "for (let i = 0; i < 10; i++) { i = 3 }",
            "for (let i = 0; i < 10; i++) { (() => { i++ })() }",
            "let n = 10; const g = () => { n = 11 }; for (let i = 0; i < n; i++) g()",
            "let n = 10; for (let i = 0; i < n; i++) n--",
            "const a = [1]; for (let i = 0; i < a.length; i++) {}",
            "function* g() { for (let i = 0; i < 10; i++) yield i }",
        ] {
            let out = comp_body(src);
            assert!(!out.contains("$$kn("), "{src:?} counted: {out}");
        }
        for src in [
            "for (let i = 0; i < 10; i++) { for (;;) { break } }",
            "for (let i = 0; i < 10; i++) { a: { break a } }",
            "for (let i = 0; i < 10; i++) { switch (i) { case 1: break } }",
            "for (let i = 0; i < 10; i++) { continue }",
            "for (let i = 0; i < 10; i++) { const f = () => { return 1 } }",
            "async function f() { for (let i = 0; i < 10; i++) await i }",
        ] {
            let out = comp_body(src);
            assert!(out.contains("$$kn("), "{src:?} not counted: {out}");
        }
    }

    #[test]
    fn function_checks_only_where_recursion_is_possible() {
        let out = comp_body("function sq(x) { return x * x }\nconst h = (x) => x + 1\nreturn sq(2) + h(3)");
        assert_eq!(out.matches("$$kc-=").count(), 1, "{out}");
        let out = comp_body("function f(n) { return n ? f(n - 1) : 0 }\nreturn f(3)");
        assert_eq!(out.matches("$$kc-=").count(), 2, "{out}");
        let out = comp_body("function f() { return 1 }\nreturn [f]");
        assert_eq!(out.matches("$$kc-=").count(), 2, "{out}");
        // A recursive function reached only by direct calls checks on the paths that call.
        let out = comp_body("function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2) }\nreturn fib(3)");
        assert!(out.contains("return n < 2 ? n : (($$kc-="), "{out}");
        let out = comp_body("function f(n) { if (n < 2) return n; const m = n - 1; return f(m) + 1 }\nreturn f(3)");
        assert!(out.contains("const m = n - 1; return (($$kc-="), "{out}");
        let out = comp_body("function f(n) { if (n < 2) return n; f(n - 1) }\nreturn [f]");
        assert!(out.contains("function f(n) {if(($$kc-="), "{out}");
    }

    #[test]
    fn counted_loop_bounds_match_the_loop() {
        let cases = [
            "for (let i = 0; i < 10; i++) n++",
            "for (let i = 0; i <= 10; i++) n++",
            "for (let i = 10; i > 0; i--) n++",
            "for (let i = 10; i >= -3; i -= 2) n++",
            "for (let i = 0; 7 > i; i += 3) n++",
            "for (let i = 0; i < '12'; i++) n++",
            "for (let i = 0n; i < 5n; i++) n++",
            "for (let i = 5n; i > 0n; i -= 2n) n++",
            "for (let i = 0; i < NaN; i++) n++",
            "for (let i = 0.5; i < 3.25; i += 0.25) n++",
            "for (let i = 0; i < 0; i++) n++",
            "for (let i = 4503599627370490; i < 4503599627370496; i++) n++",
        ];
        for c in cases {
            let src = format!("let n = 0; {c}; return n");
            let out = comp(&src);
            assert!(out.contains("$$kn("), "{c} not counted");
            let run = run_compiled(&src, 1e9, 1.0, 0);
            assert!(run.error.is_none(), "{c}: {run:?}");
            let passes: f64 = run.value.as_deref().unwrap().trim_end_matches('n').parse().unwrap();
            let charged = 1e9 - run.counter.unwrap();
            assert!(charged >= passes * 5.0, "{c}: {passes} passes, {charged} charged");
        }
    }

    #[test]
    fn errors_keep_their_line() {
        let src =
            "const a = 1;\n\nfunction f() {\n  for (let i = 0; i < 3; i++) {}\n  throw new Error('boom');\n}\nf();";
        let run = run_compiled(src, 1e15, 1e15, 0);
        assert!(run.stack.contains("mod.js:5:"), "{}", run.stack);
        assert!(run.stack.contains("mod.js:7:"), "{}", run.stack);
        let e = compile("const a = 1;\nconst b = ;").unwrap_err();
        assert_eq!(e.line, 2);
    }

    #[test]
    fn independent_states() {
        let src = "let n = 0; return { inc: () => ++n }";
        let out = comp(src);
        let harness = format!(
            "const b = {{}}; for (const n of {:?}) b[n] = globalThis[n];\nconst F = {out};\n\
             (async () => {{ const a = await F(b, () => 0)[2]({{}}); const c = await F(b, () => 0)[2]({{}});\n\
             a.inc(); a.inc(); process.stdout.write(String(c.inc())) }})()",
            ALLOWED
        );
        let o = Command::new("node").args(["-e", &harness]).output().unwrap();
        assert_eq!(
            String::from_utf8_lossy(&o.stdout),
            "1",
            "{}",
            String::from_utf8_lossy(&o.stderr)
        );
    }

    /// Run with `cargo test -- --ignored --nocapture overhead`. The counter is kept below 2^30,
    /// where V8 stores it unboxed; a larger counter costs an allocation per check.
    #[test]
    #[ignore]
    fn overhead() {
        let benches = [
            (
                "nested counted loops",
                "let s = 0; for (let i = 0; i < 5000; i++) for (let j = 0; j < 5000; j++) s = (s + (i ^ j)) | 0; return s",
            ),
            (
                "while loop",
                "let i = 0, s = 0; while (i < 1e7) { s = (s + (i & 7)) | 0; i++ } return s",
            ),
            (
                "fib(30)",
                "function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2) } return fib(30)",
            ),
            (
                "method-heavy OO",
                "class V { constructor(x, y) { this.x = x; this.y = y } add(o) { return new V(this.x + o.x, this.y + o.y) }\n\
                 scale(k) { return new V(this.x * k, this.y * k) } get len() { return Math.abs(this.x) + Math.abs(this.y) } }\n\
                 let v = new V(0, 0); const d = new V(1, 2); let s = 0;\n\
                 for (let i = 0; i < 2e6; i++) { v = v.add(d).scale(0.5); s += v.len } return s",
            ),
            (
                "array map/filter/reduce",
                "const a = Array.from({ length: 1e6 }, (_, i) => i);\n\
                 return a.map((x) => x * 3).filter((x) => x % 2 === 0).reduce((s, x) => s + x, 0)",
            ),
            (
                "string building",
                "let s = ''; for (let i = 0; i < 3e5; i++) { s += String.fromCharCode(97 + (i % 26)); if (i % 1000 === 0) s = s.slice(-500) } \
                 const parts = []; for (let i = 0; i < 1e5; i++) parts.push(`${i}:${i & 15}`); return s.length + parts.join(',').length",
            ),
        ];
        println!(
            "{:<26}{:>12}{:>12}{:>10}",
            "benchmark", "orig ms", "comp ms", "overhead"
        );
        for (name, src) in benches {
            let c = comp(src);
            let runs = 15;
            // Each sample set comes from a fresh process, so neither variant inherits the
            // other's type feedback or heap.
            let mut times = [Vec::new(), Vec::new()];
            for _ in 0..3 {
                for (variant, job) in [
                    Job {
                        src,
                        mode: "orig",
                        start: 0.0,
                        allow: 0.0,
                        max: 0,
                        runs,
                    },
                    Job {
                        src: &c,
                        mode: "comp",
                        start: 1e9,
                        allow: 1e9,
                        max: 1_000_000,
                        runs,
                    },
                ]
                .into_iter()
                .enumerate()
                {
                    let r = node(&[job]).pop().unwrap();
                    assert!(r.error.is_none(), "{name}: {:?}", r.error);
                    times[variant].extend(r.time.iter().skip(3));
                }
            }
            let median = |c: bool| {
                let t = &mut times[usize::from(c)].clone();
                t.sort_by(f64::total_cmp);
                t[t.len() / 2]
            };
            let (o, k) = (median(false), median(true));
            println!("{name:<26}{o:>12.2}{k:>12.2}{:>9.1}%", (k / o - 1.0) * 100.0);
        }
    }
}
