-- Replacements for library functions whose work LuaJIT's C code does uncounted. The kernel instruments this
-- chunk like module code, so its loops charge the calling module's counter, and `__k_charge(n)` charges n units
-- (about one per byte or element of C work). `...` is the table of original functions; the result holds only
-- the functions replaced. Nothing global is read after this chunk runs.
--
-- Errors keep LuaJIT's text, position and function name by being raised from an original C function reached
-- through tail calls only: bad arguments by passing the caller's arguments on unchanged, pattern errors by
-- calling the C matcher on a tiny input that fails the same way. A tail call keeps the caller's frame and call
-- site, which is where LuaJIT takes the position and name from. Loops that can stop early are `while` loops,
-- because a numeric `for` is charged its whole trip count on entry.
local raw = ...

local rs, rt, rmath = raw.string, raw.table, raw.math
local byte, char, sub, rfind, rmatch, rgsub, rgmatch = rs.byte, rs.char, rs.sub, rs.find, rs.match, rs.gsub, rs.gmatch
local rformat, rrep, rlower, rupper, rreverse = rs.format, rs.rep, rs.lower, rs.upper, rs.reverse
local rconcat, rinsert, rremove, rmove, rmaxn, rsort = rt.concat, rt.insert, rt.remove, rt.move, rt.maxn, rt.sort
local tostring, tonumber, type, error, select, unpack = raw.tostring, raw.tonumber, raw.type, raw.error,
  raw.select, raw.unpack
local rawget, rawset, next, pcall = raw.rawget, raw.rawset, raw.next, raw.pcall
local floor = rmath.floor

local INT_MIN = -2147483648
-- LJ_MAX_STR: a longer result raises "not enough memory" before any work is done.
local MAX_STR = 2147483392
-- LUAI_MAXCSTACK: unpack and string.byte refuse to return more values than this.
local MAX_RESULTS = 8000

-- lj_lib_checkint: (int32_t) of a double, which on x86-64 truncates and gives INT_MIN when out of range.
local function toint32(n)
  if n ~= n then return INT_MIN end
  if n >= 0 then n = floor(n) else n = -floor(-n) end
  if n >= 2147483648 or n < INT_MIN then return INT_MIN end
  return n
end

-- luaL_optint: (int)(int64_t) of a double: truncate, INT64_MIN when out of range, keep the low 32 bits.
local function tolow32(n)
  if n ~= n then return 0 end
  if n >= 0 then n = floor(n) else n = -floor(-n) end
  if n >= 9223372036854775808 or n < -9223372036854775808 then return 0 end
  n = n % 4294967296
  if n >= 2147483648 then n = n - 4294967296 end
  return n
end

-- The number an integer argument converts to, or nil where LuaJIT raises "number expected".
local function argnum(v)
  local t = type(v)
  if t == "number" then return v end
  if t == "string" then return tonumber(v) end
  return nil
end

-- The string a string argument converts to, or nil where LuaJIT raises "string expected".
local function argstr(v)
  local t = type(v)
  if t == "string" then return v end
  if t == "number" then return tostring(v) end
  return nil
end

-- -- Character classes ---------------------------------------------------------------------------------------

-- CLASS[cl][c]: whether byte c is in class %cl, for every cl that match_class treats as a class. These are
-- LuaJIT's lj_char tables (ASCII only, independent of the C locale); bytes 128-255 are in no class.
local CLASS = {}
-- CLASSPAT[CLASS[cl]]: the one-item pattern "%cl", used to skip ahead with the C matcher (linear for one class).
local CLASSPAT = {}
do
  local function cntrl(c) return c < 32 or c == 127 end
  local function space(c) return (c >= 9 and c <= 13) or c == 32 end
  local function punct(c)
    return (c >= 33 and c <= 47) or (c >= 58 and c <= 64) or (c >= 91 and c <= 96) or (c >= 123 and c <= 126)
  end
  local function digit(c) return c >= 48 and c <= 57 end
  local function upper(c) return c >= 65 and c <= 90 end
  local function lower(c) return c >= 97 and c <= 122 end
  local function alpha(c) return upper(c) or lower(c) end
  local function alnum(c) return alpha(c) or digit(c) end
  local function xdigit(c) return digit(c) or (c >= 65 and c <= 70) or (c >= 97 and c <= 102) end
  local function graph(c) return alnum(c) or punct(c) end
  local function zero(c) return c == 0 end
  local defs = {
    { 97, alpha }, { 99, cntrl }, { 100, digit }, { 103, graph }, { 108, lower }, { 112, punct }, { 115, space },
    { 117, upper }, { 119, alnum }, { 120, xdigit }, { 122, zero },
  }
  for d = 1, #defs do
    local cl, f = defs[d][1], defs[d][2]
    local yes, no = {}, {}
    for c = 0, 255 do
      local m = f(c) and true or false
      yes[c] = m
      no[c] = not m
    end
    CLASS[cl], CLASS[cl - 32] = yes, no
    CLASSPAT[yes], CLASSPAT[no] = "%" .. char(cl), "%" .. char(cl - 32)
  end
end

-- -- Pattern matching (a port of lib_string.c) ------------------------------------------------------------------
--
-- The instrumenter charges a local function that is only called directly, and not recursively, as part of each
-- caller's cost, whichever branches run. Functions used on rare paths are therefore declared first and assigned
-- afterwards, which makes the instrumenter charge them on entry instead, only when they are called.

local CAP_UNFINISHED, CAP_POSITION = -1, -2
local MAXCAPTURES = 32
local MAX_XLEVEL = 200

local SENT = {}
local E_PATE, E_PATM, E_PATB, E_PATU, E_PATX, E_PATC, E_CAPI, E_CAPN, E_CAPU, E_GSRV = 1, 2, 3, 4, 5, 6, 7, 8, 9, 10
local ERRS = {}
for code = 1, 10 do ERRS[code] = { SENT, code } end
local PATX_PATTERN = rrep("a*", MAX_XLEVEL + 1)
local CAPN_PATTERN = rrep("(", MAXCAPTURES + 1)

local fail
fail = function(code) error(ERRS[code], 0) end

-- Re-raises a caught error. A matcher error is raised again by the C matcher, so its message and position are
-- LuaJIT's; must be reached through tail calls from the replaced function.
local raise
raise = function(e)
  if type(e) == "table" and rawget(e, 1) == SENT then
    local code = rawget(e, 2)
    if code == E_PATE then return rfind("", "%")
    elseif code == E_PATM then return rfind("", "[")
    elseif code == E_PATB then return rfind("", "%f")
    elseif code == E_PATU then return rfind("", "%b")
    elseif code == E_PATX then return rfind("", PATX_PATTERN)
    elseif code == E_PATC then return rfind("", "^)")
    elseif code == E_CAPI then return rfind("", "%1")
    elseif code == E_CAPN then return rfind("", CAPN_PATTERN)
    elseif code == E_CAPU then return rmatch("", "(")
    elseif code == E_GSRV then return rgsub("x", "x", { x = rawget(e, 3) })
    end
  end
  error(e, 0)
end

local function finish(ok, ...)
  if ok then return ... end
  return raise((...))
end

-- Match states: s, slen; p, plen (the pattern up to its first NUL, as the C matcher reads it); level, depth;
-- ci[k], cl[k]: capture k's start and length (or CAP_*). Positions are 1-based; slen + 1 is the end.
local pool, npool = {}, 0

local function acquire(s, p, plen)
  local ms
  if npool > 0 then
    ms = pool[npool]
    pool[npool] = nil
    npool = npool - 1
  else
    ms = { ci = {}, cl = {} }
  end
  ms.s, ms.slen, ms.p, ms.plen = s, #s, p, plen
  return ms
end

local function release(ms)
  ms.s, ms.p = nil, nil
  npool = npool + 1
  pool[npool] = ms
end

local function done(ms, ...)
  release(ms)
  return ...
end

-- The length of p up to its first NUL.
local function cstrlen(p)
  local z = rfind(p, "\0", 1, true)
  __k_charge(z or #p)
  if z then return z - 1 end
  return #p
end

-- The end of the bracket class starting at pi (after its ']').
local bracketend
bracketend = function(ms, pi)
  local p, plen = ms.p, ms.plen
  pi = pi + 1
  if pi <= plen and byte(p, pi) == 94 then pi = pi + 1 end
  repeat
    if pi > plen then fail(E_PATM) end
    local cc = byte(p, pi)
    pi = pi + 1
    if cc == 37 and pi <= plen then pi = pi + 1 end
  until pi <= plen and byte(p, pi) == 93
  return pi + 1
end

-- classend for an item that isn't '[': its end.
local function itemend(ms, pi, pc)
  if pc == 37 then
    if pi >= ms.plen then fail(E_PATE) end
    return pi + 2
  end
  return pi + 1
end

-- pi is at '[' and ec at the closing ']'.
local matchbracketclass
matchbracketclass = function(ms, c, pi, ec)
  local p = ms.p
  local sig = true
  if byte(p, pi + 1) == 94 then
    sig = false
    pi = pi + 1
  end
  pi = pi + 1
  while pi < ec do
    local pc = byte(p, pi)
    if pc == 37 then
      pi = pi + 1
      local cl = byte(p, pi)
      local t = CLASS[cl]
      if t then
        if t[c] then return sig end
      elseif cl == c then
        return sig
      end
    elseif byte(p, pi + 1) == 45 and pi + 2 < ec then
      if pc <= c and c <= byte(p, pi + 2) then return sig end
      pi = pi + 2
    elseif pc == c then
      return sig
    end
    pi = pi + 1
  end
  return not sig
end

-- Whether byte c matches the single-character class at pi, which ends at ep.
local singlematch
singlematch = function(ms, c, pi, ep)
  local pc = byte(ms.p, pi)
  if pc == 46 then return true
  elseif pc == 37 then
    local cl = byte(ms.p, pi + 1)
    local t = CLASS[cl]
    if t then return t[c] end
    return cl == c
  elseif pc == 91 then return matchbracketclass(ms, c, pi, ep - 1)
  end
  return pc == c
end

local domatch

-- %b, %f and back-references (nc is the byte after '%'): the position and pattern index to continue at, or nil.
local special
special = function(ms, si, pi, nc)
  local s, p, slen, plen = ms.s, ms.p, ms.slen, ms.plen
  if nc == 98 then
    pi = pi + 2
    if pi + 1 > plen then fail(E_PATU) end
    local b = byte(p, pi)
    if si > slen or byte(s, si) ~= b then return nil end
    local e = byte(p, pi + 1)
    local cont = 1
    si = si + 1
    while si <= slen do
      local c = byte(s, si)
      if c == e then
        cont = cont - 1
        if cont == 0 then return si + 1, pi + 2 end
      elseif c == b then
        cont = cont + 1
      end
      si = si + 1
    end
    return nil
  elseif nc == 102 then
    pi = pi + 2
    if not (pi <= plen and byte(p, pi) == 91) then fail(E_PATB) end
    local ep = bracketend(ms, pi)
    local prev = si == 1 and 0 or byte(s, si - 1)
    local cur = si <= slen and byte(s, si) or 0
    if matchbracketclass(ms, prev, pi, ep - 1) or not matchbracketclass(ms, cur, pi, ep - 1) then return nil end
    return si, ep
  end
  local l = nc - 48
  if l < 1 or l > ms.level or ms.cl[l] == CAP_UNFINISHED then fail(E_CAPI) end
  local len = ms.cl[l]
  -- A position capture's length is -2, which the C code compares as a huge size_t.
  if len < 0 or slen - si + 1 < len then return nil end
  if len > 0 then
    __k_charge(len)
    local init = ms.ci[l]
    if sub(s, init, init + len - 1) ~= sub(s, si, si + len - 1) then return nil end
  end
  return si + len, pi + 2
end

local max_expand
max_expand = function(ms, si, pi, ep)
  local s, slen = ms.s, ms.slen
  local i = 0
  local pc = byte(ms.p, pi)
  if pc == 46 then
    i = slen - si + 1
    __k_charge(i)
  elseif pc == 37 then
    local cl = byte(ms.p, pi + 1)
    local t = CLASS[cl]
    if t then
      while si + i <= slen and t[byte(s, si + i)] do i = i + 1 end
    else
      while si + i <= slen and byte(s, si + i) == cl do i = i + 1 end
    end
  elseif pc == 91 then
    while si + i <= slen and matchbracketclass(ms, byte(s, si + i), pi, ep - 1) do i = i + 1 end
  else
    while si + i <= slen and byte(s, si + i) == pc do i = i + 1 end
  end
  while i >= 0 do
    local r = domatch(ms, si + i, ep + 1)
    if r then return r end
    i = i - 1
  end
  return nil
end

local min_expand
min_expand = function(ms, si, pi, ep)
  local s, slen = ms.s, ms.slen
  while true do
    local r = domatch(ms, si, ep + 1)
    if r then return r end
    if si <= slen and singlematch(ms, byte(s, si), pi, ep) then
      si = si + 1
    else
      return nil
    end
  end
end

local start_capture
start_capture = function(ms, si, pi, what)
  local level = ms.level
  if level >= MAXCAPTURES then fail(E_CAPN) end
  level = level + 1
  ms.ci[level] = si
  ms.cl[level] = what
  ms.level = level
  local r = domatch(ms, si, pi)
  if not r then ms.level = ms.level - 1 end
  return r
end

local end_capture
end_capture = function(ms, si, pi)
  local cl = ms.cl
  local l = ms.level
  while l >= 1 and cl[l] ~= CAP_UNFINISHED do l = l - 1 end
  if l < 1 then fail(E_PATC) end
  cl[l] = si - ms.ci[l]
  local r = domatch(ms, si, pi)
  if not r then cl[l] = CAP_UNFINISHED end
  return r
end

-- The end of a match of the pattern from pi at si, or nil.
domatch = function(ms, si, pi)
  local depth = ms.depth + 1
  if depth > MAX_XLEVEL then fail(E_PATX) end
  ms.depth = depth
  local s, p, slen, plen = ms.s, ms.p, ms.slen, ms.plen
  local res
  while true do
    local pc = pi <= plen and byte(p, pi) or 0
    if pc == 0 then
      res = si
      break
    elseif pc == 40 then
      if pi < plen and byte(p, pi + 1) == 41 then
        res = start_capture(ms, si, pi + 2, CAP_POSITION)
      else
        res = start_capture(ms, si, pi + 1, CAP_UNFINISHED)
      end
      break
    elseif pc == 41 then
      res = end_capture(ms, si, pi + 1)
      break
    elseif pc == 36 and pi == plen then
      if si == slen + 1 then res = si end
      break
    end
    local nc = pc == 37 and pi < plen and byte(p, pi + 1)
    if nc and (nc == 98 or nc == 102 or (nc >= 48 and nc <= 57)) then
      si, pi = special(ms, si, pi, nc)
      if not si then break end
    else
      local ep
      if pc == 91 then ep = bracketend(ms, pi) else ep = itemend(ms, pi, pc) end
      local m = false
      if si <= slen then
        local c = byte(s, si)
        if pc == 46 then
          m = true
        elseif nc then
          local t = CLASS[nc]
          if t then m = t[c] else m = nc == c end
        elseif pc == 91 then
          m = matchbracketclass(ms, c, pi, ep - 1)
        else
          m = pc == c
        end
      end
      local epc = ep <= plen and byte(p, ep) or 0
      if epc == 63 then
        if m then
          local r = domatch(ms, si + 1, ep + 1)
          if r then
            res = r
            break
          end
        end
        pi = ep + 1
      elseif epc == 42 then
        res = max_expand(ms, si, pi, ep)
        break
      elseif epc == 43 then
        if m then res = max_expand(ms, si + 1, pi, ep) end
        break
      elseif epc == 45 then
        res = min_expand(ms, si, pi, ep)
        break
      elseif m then
        si = si + 1
        pi = ep
      else
        break
      end
    end
  end
  ms.depth = ms.depth - 1
  return res
end

-- Capture k (1-based) of a match spanning [si, ei); with no captures, capture 1 is the whole match.
local getcap
getcap = function(ms, k, si, ei)
  if k > ms.level then
    if k ~= 1 then fail(E_CAPI) end
    __k_charge(ei - si)
    return sub(ms.s, si, ei - 1)
  end
  local l = ms.cl[k]
  if l == CAP_UNFINISHED then fail(E_CAPU) end
  local init = ms.ci[k]
  if l == CAP_POSITION then return init end
  __k_charge(l)
  return sub(ms.s, init, init + l - 1)
end

local function caps(ms, k, n, si, ei)
  if k > n then return end
  return getcap(ms, k, si, ei), caps(ms, k + 1, n, si, ei)
end

-- The captures (or the whole match, if there are none) of a match spanning [si, e).
local function results(ms, si, e)
  local n = ms.level
  if n == 0 then
    __k_charge(e - si)
    return sub(ms.s, si, e - 1)
  end
  return caps(ms, 1, n, si, e)
end

-- For a pattern whose first item can only match one byte or one class, what finds the next position where a
-- match can start: the byte as a one-character string, or the class's CLASS table. Skipping the positions in
-- between is exact: there the C matcher fails on the first item without reading the rest of the pattern.
local firstitem
firstitem = function(p, plen, pi)
  if pi > plen then return nil end
  local c = byte(p, pi)
  local probe, nxt
  if c == 37 then
    if pi + 1 > plen then return nil end
    local d = byte(p, pi + 1)
    if d == 98 or d == 102 or (d >= 48 and d <= 57) then return nil end
    probe = CLASS[d] or char(d)
    nxt = pi + 2
  elseif c == 40 or c == 41 or c == 91 or c == 46 or (c == 36 and pi == plen) then
    return nil
  else
    probe, nxt = char(c), pi + 1
  end
  local q = nxt <= plen and byte(p, nxt) or 0
  if q == 63 or q == 42 or q == 45 then return nil end
  return probe
end

-- The first position >= si where probe (a byte as a string, or a CLASS table) matches, or nil.
local classskip
classskip = function(s, si, t)
  local slen = #s
  if slen - si > 256 then
    local q = rfind(s, CLASSPAT[t], si)
    __k_charge((q or slen + 1) - si)
    return q
  end
  while si <= slen and not t[byte(s, si)] do si = si + 1 end
  if si > slen then return nil end
  return si
end

local function skipto(s, si, probe)
  if type(probe) == "table" then return classskip(s, si, probe) end
  local q = rfind(s, probe, si, true)
  __k_charge((q or #s + 1) - si)
  return q
end

-- Knuth-Morris-Pratt failure links: f[j] is the length of the longest proper border of p[1..j].
local kmp_links
kmp_links = function(p, plen)
  local f = { 0 }
  local k = 0
  local m = 2
  while m <= plen do
    local cm = byte(p, m)
    while k > 0 and cm ~= byte(p, k + 1) do k = f[k] end
    if cm == byte(p, k + 1) then k = k + 1 end
    f[m] = k
    m = m + 1
  end
  return f
end

-- Plain search: the first q >= st + 1 with sub(s, q, q + #p - 1) == p, or nil. Knuth-Morris-Pratt over the
-- subject, jumping with memchr whenever no prefix of p is matched, so it is linear in #s + #p; charged for the
-- bytes memchr skips and for each pass of its loop.
local plainfind
plainfind = function(s, p, st)
  local slen, plen = #s, #p
  if plen > slen - st then return nil end
  if plen == 0 then return st + 1 end
  -- lj_str_find (memchr, then memcmp at each hit) does at most this much work; when that is small it is used.
  local worst = (slen - st) * plen
  if worst <= 256 then
    __k_charge(worst)
    return (rfind(s, p, st + 1, true))
  end
  local c1 = sub(p, 1, 1)
  if plen == 1 then return skipto(s, st + 1, c1) end
  local links
  local i, j = st + 1, 0
  while true do
    if j == 0 then
      if slen - i + 1 < plen then return nil end
      local q = skipto(s, i, c1)
      if not q or q > slen - plen + 1 then return nil end
      i, j = q + 1, 1
    else
      local c = byte(s, i)
      while j > 0 and c ~= byte(p, j + 1) do
        if j == 1 then
          j = 0
        else
          if not links then links = kmp_links(p, plen) end
          j = links[j]
        end
      end
      if c == byte(p, j + 1) then j = j + 1 end
      i = i + 1
      if j == plen then return i - plen end
      if i > slen then return nil end
    end
  end
end

-- lj_str_haspattern: whether p has one of ^$*+?.([%- anywhere.
local SPECIAL, SPECIALS = {}, { "%", ".", "*", "+", "(", "[", "^", "$", "?", "-" }
for k = 1, 10 do SPECIAL[byte(SPECIALS[k])] = true end
local haspattern_long
haspattern_long = function(p)
  __k_charge(10 * #p)
  for k = 1, 10 do
    if rfind(p, SPECIALS[k], 1, true) then return true end
  end
  return false
end

local function haspattern(p)
  local n = #p
  if n > 16 then return haspattern_long(p) end
  for k = 1, n do
    if SPECIAL[byte(p, k)] then return true end
  end
  return false
end

local function pattern_find(isfind, s, p, st)
  local plen = cstrlen(p)
  local ms = acquire(s, p, plen)
  local slen = ms.slen
  local pi, anchor = 1, false
  if plen >= 1 and byte(p, 1) == 94 then pi, anchor = 2, true end
  local probe
  if not anchor then probe = firstitem(p, plen, pi) end
  local si = st + 1
  while true do
    if probe then
      si = skipto(s, si, probe)
      if not si then break end
    end
    ms.level, ms.depth = 0, 0
    local e = domatch(ms, si, pi)
    if e then
      local n = ms.level
      if n == 0 then
        release(ms)
        if isfind then return si, e - 1 end
        __k_charge(e - si)
        return sub(s, si, e - 1)
      end
      if isfind then return done(ms, si, e - 1, caps(ms, 1, n, nil, nil)) end
      return done(ms, caps(ms, 1, n, si, e))
    end
    if anchor or si > slen then break end
    si = si + 1
  end
  release(ms)
  return nil
end

-- str_find_aux; `...` are the caller's arguments.
local function find_aux(isfind, ...)
  local s, p, init = ...
  s, p = argstr(s), argstr(p)
  if init == nil then
    init = 1
  else
    init = argnum(init)
  end
  if not (s and p and init) then
    if isfind then return rfind(...) end
    return rmatch(...)
  end
  local slen = #s
  local st = toint32(init)
  if st < 0 then st = st + slen else st = st - 1 end
  if st < 0 then st = 0 end
  if st > slen then st = slen end
  if isfind and (select(4, ...) or not haspattern(p)) then
    local q = plainfind(s, p, st)
    if q then return q, q + #p - 1 end
    return nil
  end
  return finish(pcall(pattern_find, isfind, s, p, st))
end

local function find(...) return find_aux(true, ...) end
local function match(...) return find_aux(false, ...) end

-- st: the subject, the pattern and the 0-based position the next search starts from.
local function gmatch_step(st)
  local s, p = st.s, st.p
  local ms = acquire(s, p, st.plen)
  local slen = ms.slen
  local probe = st.probe
  local si = st.pos + 1
  while si <= slen + 1 do
    if probe then
      si = skipto(s, si, probe)
      if not si then break end
    end
    ms.level, ms.depth = 0, 0
    local e = domatch(ms, si, 1)
    if e then
      local pos = e - 1
      if e == si then pos = pos + 1 end
      st.pos = pos
      if ms.level == 0 then
        release(ms)
        __k_charge(e - si)
        return sub(s, si, e - 1)
      end
      return done(ms, caps(ms, 1, ms.level, si, e))
    end
    si = si + 1
  end
  st.pos = slen + 1
  release(ms)
end

local function gmatch(...)
  local s, p = ...
  s, p = argstr(s), argstr(p)
  if not (s and p) then return rgmatch(...) end
  local plen = cstrlen(p)
  local st = { s = s, p = p, plen = plen, pos = 0, probe = firstitem(p, plen, 1) }
  return function() return finish(pcall(gmatch_step, st)) end
end

-- A replacement string as a list of literal strings and capture numbers (0 for the whole match, else k for %k).
local template
template = function(news)
  local items, n = {}, 0
  local l = #news
  local from, i = 1, 1
  while i <= l do
    local q = rfind(news, "%", i, true)
    __k_charge((q or l + 1) - i)
    if not q then break end
    if q > from then
      n = n + 1
      items[n] = sub(news, from, q - 1)
    end
    local d = q < l and byte(news, q + 1) or 0
    n = n + 1
    if d >= 48 and d <= 57 then
      items[n] = d - 48
    else
      items[n] = char(d)
    end
    from = q + 2
    i = from
  end
  if from <= l then
    n = n + 1
    items[n] = sub(news, from, l)
  end
  return items, n
end

-- Appends the template's expansion for the match [si, e) to out (length outn); returns the new length and size.
local expand
expand = function(ms, out, outn, size, items, nitems, si, e)
  for k = 1, nitems do
    local it = items[k]
    if type(it) == "number" then
      if it == 0 then
        __k_charge(e - si)
        it = sub(ms.s, si, e - 1)
      else
        it = getcap(ms, it, si, e)
        if type(it) == "number" then it = tostring(it) end
      end
    end
    outn = outn + 1
    out[outn] = it
    size = size + #it
  end
  return outn, size
end

-- The replacement a function or table gives for the match [si, e).
local lookup
lookup = function(ms, tr, repl, si, e)
  local v
  if tr == "function" then
    local ok
    ok, v = pcall(repl, results(ms, si, e))
    if not ok then error(v, 0) end
  else
    v = repl[getcap(ms, 1, si, e)]
  end
  if not v then
    __k_charge(e - si)
    return sub(ms.s, si, e - 1)
  end
  local tv = type(v)
  if tv == "number" then return tostring(v) end
  if tv ~= "string" then error({ SENT, E_GSRV, v }, 0) end
  return v
end

local function gsub_impl(src, p, tr, repl, max_s)
  local plen = cstrlen(p)
  local ms = acquire(src, p, plen)
  local slen = ms.slen
  local pi, anchor = 1, false
  if plen >= 1 and byte(p, 1) == 94 then pi, anchor = 2, true end
  local items, nitems
  if tr == "number" then
    tr, repl = "string", tostring(repl)
  end
  if tr == "string" then items, nitems = template(repl) end
  local probe
  if not anchor then probe = firstitem(p, plen, pi) end
  local out, outn, size = {}, 0, 0
  local si, from, n = 1, 1, 0
  while n < max_s do
    if probe then
      si = skipto(src, si, probe) or slen + 1
    end
    ms.level, ms.depth = 0, 0
    local e = domatch(ms, si, pi)
    if e then
      n = n + 1
      if si > from then
        outn = outn + 1
        out[outn] = sub(src, from, si - 1)
        size = size + si - from
      end
      from = si
      if items then
        outn, size = expand(ms, out, outn, size, items, nitems, si, e)
      else
        local v = lookup(ms, tr, repl, si, e)
        outn = outn + 1
        out[outn] = v
        size = size + #v
      end
    end
    if e and e > si then
      si, from = e, e
    elseif si <= slen then
      si = si + 1
    else
      break
    end
    if anchor then break end
  end
  release(ms)
  if from <= slen then
    outn = outn + 1
    out[outn] = sub(src, from, slen)
    size = size + slen - from + 1
  end
  __k_charge(size)
  return rconcat(out, "", 1, outn), n
end

local function gsub(...)
  local src, p, repl, max_n = ...
  src, p = argstr(src), argstr(p)
  local tr = type(repl)
  local max_s
  if max_n == nil then
    if src then max_s = #src + 1 end
  else
    max_s = argnum(max_n)
    if max_s then max_s = tolow32(max_s) end
  end
  if not (src and p and max_s and (tr == "string" or tr == "number" or tr == "function" or tr == "table")) then
    return rgsub(...)
  end
  return finish(pcall(gsub_impl, src, p, tr, repl, max_s))
end

-- -- Wrappers charging C work up front ---------------------------------------------------------------------------

-- string.sub and string.byte's range: the length of s[i..j] after LuaJIT's index adjustment.
-- The length of s[i..j] after LuaJIT's index adjustment for string.sub and string.byte; i and j are int32.
local function range(len, i, j)
  if j < 0 then j = j + len + 1 elseif j > len then j = len end
  if i < 0 then i = i + len + 1 end
  if i < 1 then i = 1 end
  if j < i then return 0 end
  return j - i + 1
end

local function int32(n) return n % 1 == 0 and n < 2147483648 and n >= INT_MIN end

-- The length of the slice string.sub (j defaulting to -1) or string.byte (j defaulting to i) returns, or nil
-- where LuaJIT raises an argument error.
local slice_slow
slice_slow = function(isbyte, s, i, j)
  s = argstr(s)
  if i == nil and isbyte then i = 1 else i = argnum(i) end
  if not (s and i) then return nil end
  i = toint32(i)
  if j == nil then
    if isbyte then j = i else j = -1 end
  else
    j = argnum(j)
    if not j then return nil end
    j = toint32(j)
  end
  return range(#s, i, j)
end

local function ssub(...)
  local s, i, j = ...
  if j == nil then j = -1 end
  if type(s) == "string" and type(i) == "number" and type(j) == "number" and int32(i) and int32(j) then
    __k_charge(range(#s, i, j))
  else
    __k_charge(slice_slow(false, ...))
  end
  return sub(...)
end

local function sbyte(...)
  local s, i, j = ...
  if i == nil then i = 1 end
  if j == nil then j = i end
  local n
  if type(s) == "string" and type(i) == "number" and type(j) == "number" and int32(i) and int32(j) then
    n = range(#s, i, j)
  else
    n = slice_slow(true, ...)
  end
  if n and n <= MAX_RESULTS then __k_charge(n) end
  return byte(...)
end

local function linear(f)
  return function(...)
    local s = ...
    if type(s) == "string" then __k_charge(#s) end
    return f(...)
  end
end

local function srep(...)
  local s, n, sep = ...
  s, n = argstr(s), argnum(n)
  local seplen = 0
  if sep ~= nil then
    sep = argstr(sep)
    if sep then seplen = #sep else s = nil end
  end
  if s and n then
    n = toint32(n)
    local len = #s
    if n > 0 then
      -- lj_buf_putstr_rep fails before copying when the repeated part is too long.
      local total
      if sep and n > 1 then
        local tail = (n - 1) * (len + seplen)
        if tail <= MAX_STR then total = len + tail end
      elseif n * len <= MAX_STR then
        total = n * len
      end
      if total then __k_charge(total) end
    end
  end
  return rrep(...)
end

-- lj_strfmt_parse's conversions: 1 integer or number, 3 string, 4 quoted string, 5 char, 6 pointer.
local CONV = {}
do
  local kinds = { d = 1, i = 1, o = 1, u = 1, x = 1, X = 1, a = 1, A = 1, e = 1, E = 1, f = 1, F = 1, g = 1,
    G = 1, s = 3, q = 4, c = 5, p = 6 }
  for c, k in next, kinds do CONV[byte(c)] = k end
end

-- Bytes of output charged for a converted number beyond its width and precision (%.14g needs at most 24).
local NUMCOST = 24

-- The text LuaJIT's %s writes for a table, userdata or cdata v: its __tostring result, or the plain text of that.
local tostr_arg
tostr_arg = function(v)
  v = tostring(v)
  local t = type(v)
  if t == "string" then return v end
  if t == "table" or t == "userdata" or t == "cdata" then return t .. ": " .. rformat("%p", v) end
  return tostring(v)
end

-- The conversion starting after the '%' at fmt[p] (lj_strfmt_parse): its kind (nil if invalid), width,
-- precision (-1 if none) and the index after it.
local fmt_spec
fmt_spec = function(fmt, p)
  local c = byte(fmt, p)
  while c == 45 or c == 43 or c == 48 or c == 32 or c == 35 do
    p = p + 1
    c = byte(fmt, p)
  end
  local width, prec = 0, -1
  if c and c >= 48 and c <= 57 then
    width = c - 48
    p = p + 1
    c = byte(fmt, p)
    if c and c >= 48 and c <= 57 then
      width = width * 10 + c - 48
      p = p + 1
      c = byte(fmt, p)
    end
  end
  if c == 46 then
    prec = 0
    p = p + 1
    c = byte(fmt, p)
    if c and c >= 48 and c <= 57 then
      prec = c - 48
      p = p + 1
      c = byte(fmt, p)
      if c and c >= 48 and c <= 57 then
        prec = prec * 10 + c - 48
        p = p + 1
      end
    end
  end
  c = byte(fmt, p)
  return c and CONV[c], width, prec, p + 1
end

-- Charges the output size before formatting. A %s or %q argument that isn't a string or number is converted
-- here, calling its __tostring once as LuaJIT does, so the C function sees only text. The scan stops where the C
-- function will raise an error.
local function sformat(...)
  local fmt = argstr((...))
  if not fmt then return rformat(...) end
  local nargs = select("#", ...)
  local args
  local cost = #fmt
  local i, a = 1, 1
  local flen = #fmt
  while true do
    local q = rfind(fmt, "%", i, true)
    if not q then break end
    if q < flen and byte(fmt, q + 1) == 37 then
      i = q + 2
    else
      local kind, width, prec
      kind, width, prec, i = fmt_spec(fmt, q + 1)
      a = a + 1
      if not kind or a > nargs then break end
      if kind == 3 or kind == 4 then
        local v
        if args then v = args[a] else v = select(a, ...) end
        local tv = type(v)
        if tv ~= "string" and tv ~= "number" then
          if not args then args = { ... } end
          if tv == "table" or tv == "userdata" or tv == "cdata" then v = tostr_arg(v) else v = tostring(v) end
          args[a] = v
        end
        local len = NUMCOST
        if type(v) == "string" then len = #v end
        if kind == 3 and prec >= 0 and prec < len then len = prec end
        cost = cost + len + width
      else
        if kind ~= 6 and not argnum(select(a, ...)) then break end
        cost = cost + NUMCOST + width
        if prec > 0 then cost = cost + prec end
      end
    end
  end
  __k_charge(cost)
  if args then return rformat(unpack(args, 1, nargs)) end
  return rformat(...)
end

local function concat(...)
  local t, sep, i, j = ...
  if type(t) ~= "table" then return rconcat(...) end
  local seplen = 0
  if sep ~= nil then
    sep = argstr(sep)
    if not sep then return rconcat(...) end
    seplen = #sep
  end
  if i == nil then i = 1 else i = argnum(i) end
  if j == nil then j = #t else j = argnum(j) end
  if not (i and j) then return rconcat(...) end
  i, j = toint32(i), toint32(j)
  local cost = 0
  while i <= j do
    local v = rawget(t, i)
    local tv = type(v)
    if tv == "string" then
      cost = cost + #v + seplen
    elseif tv == "number" then
      cost = cost + NUMCOST + seplen
    else
      break
    end
    i = i + 1
  end
  __k_charge(cost)
  return rconcat(...)
end

local function insert(...)
  local t, pos = ...
  if select("#", ...) == 3 and type(t) == "table" then
    pos = argnum(pos)
    if pos then
      local shift = #t + 1 - toint32(pos)
      if shift > 0 then __k_charge(shift) end
    end
  end
  return rinsert(...)
end

local function remove(...)
  local t, pos = ...
  if type(t) == "table" and pos ~= nil then
    pos = argnum(pos)
    local len = #t
    if pos and pos >= 1 and pos <= len then __k_charge(len - pos + 1) end
  end
  return rremove(...)
end

local function move(...)
  local a1, f, e = ...
  f, e = argnum(f), argnum(e)
  if type(a1) == "table" and f and e and e >= f then __k_charge(floor(e - f) + 1) end
  return rmove(...)
end

local function maxn(...)
  local t = ...
  if type(t) ~= "table" then return rmaxn(...) end
  local m = 0
  local k = next(t)
  while k ~= nil do
    if type(k) == "number" and k > m then m = k end
    k = next(t, k)
  end
  return m
end

local function sunpack(...)
  local t, i, j = ...
  if type(t) == "table" then
    if i == nil then i = 1 else i = argnum(i) end
    if j == nil then j = #t else j = argnum(j) end
    if i and j then
      local n = toint32(j) - toint32(i) + 1
      if n > 0 and n <= MAX_RESULTS then __k_charge(n) end
    end
  end
  return unpack(...)
end

local function sselect(...)
  local n = ...
  if type(n) == "number" then
    local count = select("#", ...) - 1
    n = toint32(n)
    if n < 0 then n = -n else n = count - n + 1 end
    if n > 0 and n <= count then __k_charge(n) end
  end
  return select(...)
end

local function stonumber(...)
  local s = ...
  if type(s) == "string" then __k_charge(#s) end
  return tonumber(...)
end

-- -- table.sort -----------------------------------------------------------------------------------------------

-- A stable bottom-up merge sort: O(n log n) comparisons whatever the comparator does, charged through its
-- counted loops. An inconsistent comparator gives some permutation of the elements, never an error. The
-- elements are read with rawget and written back with rawset only once sorting has finished.

-- The text before "attempt to compare" in an error raised by the comparison in lt_other: LuaJIT's C sort raises
-- comparison errors without a position, so this prefix is removed.
local lt_other = function(a, b) return a < b end
local CMP_PREFIX
do
  local _, e = pcall(lt_other, {}, {})
  local at = type(e) == "string" and rfind(e, "attempt to compare", 1, true)
  CMP_PREFIX = at and sub(e, 1, at - 1) or ""
end

-- a < b for a comparator, or for values that aren't two numbers or two strings.
local lt_slow
lt_slow = function(comp, a, b)
  local ok, r
  if comp then
    ok, r = pcall(comp, a, b)
  else
    ok, r = pcall(lt_other, a, b)
    if not ok and type(r) == "string" and #CMP_PREFIX > 0 and sub(r, 1, #CMP_PREFIX) == CMP_PREFIX
      and rfind(r, "attempt to compare", #CMP_PREFIX + 1, true) == #CMP_PREFIX + 1 then
      r = sub(r, #CMP_PREFIX + 1)
    end
  end
  if not ok then error(r, 0) end
  return r
end

local function sort(...)
  local t, comp = ...
  if type(t) ~= "table" then return rsort(...) end
  local n = #t
  if comp ~= nil and type(comp) ~= "function" then return rsort(...) end
  if not comp then comp = false end
  local a, b = {}, {}
  for k = 1, n do a[k] = rawget(t, k) end
  local width = 1
  while width < n do
    for lo = 1, n, 2 * width do
      local mid = lo + width - 1
      local hi = mid + width
      if hi > n then hi = n end
      local x, y = lo, mid + 1
      for k = lo, hi do
        local left = x <= mid
        if left and y <= hi then
          local u, v = a[y], a[x]
          local tu = type(u)
          if comp or tu ~= type(v) or (tu ~= "number" and tu ~= "string") then
            left = not lt_slow(comp, u, v)
          else
            left = not (u < v)
          end
        end
        if left then
          b[k] = a[x]
          x = x + 1
        else
          b[k] = a[y]
          y = y + 1
        end
      end
    end
    a, b = b, a
    width = width * 2
  end
  for k = 1, n do rawset(t, k, a[k]) end
end

return {
  string = {
    find = find, match = match, gmatch = gmatch, gsub = gsub, rep = srep, format = sformat, sub = ssub,
    byte = sbyte, upper = linear(rupper), lower = linear(rlower), reverse = linear(rreverse),
  },
  table = { concat = concat, insert = insert, remove = remove, move = rmove and move or nil, maxn = maxn, sort = sort },
  unpack = sunpack,
  select = sselect,
  tonumber = stonumber,
}
