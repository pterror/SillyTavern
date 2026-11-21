-- Deterministic mode's library, after the budgeted one (`lib`) in the same chunk, so its loops are charged too:
-- iteration in a canonical order (numbers, then strings, then booleans; tables keyed by anything else are
-- refused), and no text that shows an address. `raw` holds the originals.
local raw = ...
local next, rawget, rawequal, type, error = raw.next, raw.rawget, raw.rawequal, raw.type, raw.error
local tostring, getmetatable, select, unpack = raw.tostring, raw.getmetatable, raw.select, raw.unpack
local floor, byte, sub = raw.math.floor, raw.string.byte, raw.string.sub
local is_ref = raw.is_ref
local format = lib.string.format or raw.string.format

local rank = { number = 1, string = 2, boolean = 3 }

local function key_less(a, b)
  local ta, tb = type(a), type(b)
  if ta ~= tb then return rank[ta] < rank[tb] end
  if ta == "boolean" then return (not a) and b end
  return a < b
end

-- A bottom-up merge sort whose charges depend only on the number of keys: the keys come out of `next` in an
-- order that varies between Lua states (stock LuaJIT seeds its string hashing at random), so a comparator call
-- per comparison, or any loop that stops early, would charge differently on replay.
local function canonical_sort(a, n)
  local b = {}
  local width = 1
  while width < n do
    for lo = 1, n, 2 * width do
      local mid = lo + width - 1
      if mid > n then mid = n end
      local hi = mid + width
      if hi > n then hi = n end
      local x, y = lo, mid + 1
      for k = lo, hi do
        local first
        if x > mid then
          first = false
        elseif y > hi then
          first = true
        else
          local p, q = a[x], a[y]
          local tp, tq = type(p), type(q)
          if tp ~= tq then
            first = rank[tp] < rank[tq]
          elseif tp == "boolean" then
            first = (not p) or q
          else
            first = p <= q
          end
        end
        if first then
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
  return a
end

local function canonical_keys(t)
  local ks, n = {}, 0
  local k = next(t)
  while k ~= nil do
    if rank[type(k)] == nil then
      error("in deterministic mode only tables keyed by numbers, strings and booleans can be iterated", 3)
    end
    n = n + 1
    ks[n] = k
    k = next(t, k)
  end
  return canonical_sort(ks, n), n
end

local function det_pairs(t)
  if type(t) ~= "table" then error("bad argument #1 to 'pairs' (table expected, got " .. type(t) .. ")", 2) end
  local ks, n = canonical_keys(t)
  local i = 0
  return function()
    while i < n do
      i = i + 1
      local k = ks[i]
      local v = rawget(t, k)
      if v ~= nil then return k, v end
    end
    return nil
  end, t, nil
end

local function det_next(t, k)
  if type(t) ~= "table" then error("bad argument #1 to 'next' (table expected, got " .. type(t) .. ")", 2) end
  local ks, n = canonical_keys(t)
  local at = 0
  if k ~= nil then
    local a, b = 1, n
    while a <= b do
      local mid = floor((a + b) / 2)
      if rawequal(ks[mid], k) then
        at = mid
        break
      end
      if key_less(ks[mid], k) then a = mid + 1 else b = mid - 1 end
    end
    if at == 0 then error("invalid key to 'next'", 2) end
  end
  local i = at + 1
  while i <= n do
    local v = rawget(t, ks[i])
    if v ~= nil then return ks[i], v end
    i = i + 1
  end
  return nil
end

local function det_tostring(v)
  local ty = type(v)
  if ty == "table" or ty == "userdata" then
    if is_ref(v) then return "reference" end
    local mt = getmetatable(v)
    if type(mt) == "table" and rawget(mt, "__tostring") ~= nil then return tostring(v) end
    return ty
  elseif ty == "function" or ty == "thread" then
    return ty
  end
  return tostring(v)
end

-- Refuses %p, and hands objects to the format as det_tostring's text.
local function det_format(fmt, ...)
  if type(fmt) == "string" then
    local i, n = 1, #fmt
    while i <= n do
      if byte(fmt, i) == 37 then
        local j = i + 1
        while j <= n and sub(fmt, j, j):find("^[-+ #0%d%.]") do j = j + 1 end
        if sub(fmt, j, j) == "p" then error("in deterministic mode '%p' has no fixed text", 2) end
        i = j + 1
      else
        i = i + 1
      end
    end
  end
  local n = select("#", ...)
  local args = { ... }
  for i = 1, n do
    local ty = type(args[i])
    if ty == "table" or ty == "function" or ty == "thread" or ty == "userdata" then args[i] = det_tostring(args[i]) end
  end
  return format(fmt, unpack(args, 1, n))
end

lib.pairs, lib.next, lib.tostring = det_pairs, det_next, det_tostring
lib.string.format = det_format
return lib
