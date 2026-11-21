-- The kernel's side of a Lua state: run once with the state's real globals before any module code, it builds the
-- environments modules run in and the proxies that stand for references. Nothing here is reachable from a
-- module except through what make_env puts in an environment.
local K = ...
local det = K.deterministic

local SENT = {}
local raw_yield, raw_resume, raw_create = coroutine.yield, coroutine.resume, coroutine.create
local raw_status, raw_running = coroutine.status, coroutine.running
local rawequal, rawget, rawset, select, error, type = rawequal, rawget, rawset, select, error, type
local getmetatable, setmetatable, next, pairs, tostring = getmetatable, setmetatable, next, pairs, tostring
local sort, format, gmatch, unpack, floor = table.sort, string.format, string.gmatch, unpack, math.floor

string.dump = nil
getmetatable("").__metatable = "string"

local ids = setmetatable({}, { __mode = "k" })
local proxies = setmetatable({}, { __mode = "v" })

local function settle(ok, ...)
  if ok then return ... end
  error((...), 0)
end

local function readonly() error("a reference can't be written to", 2) end

-- K.call answers at once (true, value / false, error), or hands back a promise to wait on.
local function answered(ok, v)
  if ok then return v end
  if ok == nil then return settle(raw_yield(SENT, "await", v)) end
  error(v, 0)
end

local function make_ref(id, methods)
  local p = proxies[id]
  if p then return p end
  local index = {}
  for i = 1, #methods do
    local m = methods[i]
    if det then
      index[m] = function(_, ...) return K.dcall(id, m, ...) end
    else
      index[m] = function(_, ...) return answered(K.call(id, m, ...)) end
    end
  end
  p = setmetatable({}, { __index = index, __newindex = readonly, __metatable = "reference" })
  ids[p] = id
  proxies[id] = p
  return p
end

local function is_ref(t) return ids[t] ~= nil end

local function ref_id(r, what)
  local id = ids[r]
  if id == nil then error(what .. " must be a reference", 3) end
  return id
end

-- A module's own coroutines pass the kernel's requests outward and the answers back in, so a reference can be
-- called from any coroutine a task runs.
local function pass(co, ok, a, ...)
  if ok and rawequal(a, SENT) then
    return pass(co, raw_resume(co, raw_yield(SENT, ...)))
  end
  return ok, a, ...
end

local function resume(co, ...) return pass(co, raw_resume(co, ...)) end

local function wrap(f)
  local co = raw_create(f)
  return function(...) return settle(resume(co, ...)) end
end

local function safe_rawget(t, k)
  if is_ref(t) then error("rawget on a reference", 2) end
  return rawget(t, k)
end

local function safe_rawset(t, k, v)
  if is_ref(t) then error("rawset on a reference", 2) end
  return rawset(t, k, v)
end

local function safe_setmetatable(t, mt)
  if type(t) ~= "table" then error("setmetatable takes a table", 2) end
  return setmetatable(t, mt)
end

local function safe_getmetatable(v) return getmetatable(v) end

-- Deterministic mode: iteration in a canonical order, and no text that shows an address.
local rank = { number = 1, string = 2, boolean = 3 }

local function key_less(a, b)
  local ta, tb = type(a), type(b)
  if ta ~= tb then return rank[ta] < rank[tb] end
  if ta == "boolean" then return (not a) and b end
  return a < b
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
  sort(ks, key_less)
  return ks, n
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
  for i = at + 1, n do
    local v = rawget(t, ks[i])
    if v ~= nil then return ks[i], v end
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

if det then
  string.format = function(fmt, ...)
    if type(fmt) == "string" then
      for conv in gmatch(fmt, "%%[-+ #0]*%d*%.?%d*(.)") do
        if conv == "p" then error("in deterministic mode '%p' has no fixed text", 2) end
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
end

local function copy(t, skip)
  local c = {}
  for k, v in next, t do
    if not (skip and skip[k]) then c[k] = v end
  end
  return c
end

local task
if not det then
  task = {
    start = function(r, m, ...) return K.start(ref_id(r, "the first argument"), m, ...) end,
    spawn = function(f, ...) return K.spawn(nil, f, ...) end,
    within = function(b, f, ...) return K.spawn(ref_id(b, "the budget"), f, ...) end,
    await = function(p) return settle(raw_yield(SENT, "await", p)) end,
    cancel = function(p) return K.cancel(p) end,
  }
end

local base = {
  "assert", "error", "ipairs", "pcall", "xpcall", "select", "tonumber", "type", "unpack", "rawequal", "_VERSION",
}

-- get and set read and write the module's fuel counter; text handed to load is instrumented to charge it too.
local function make_env(get, set)
  local function tick(c)
    local v = get() - c
    if v < 0 then v = K.refill(v) end
    set(v)
  end
  local env = {}
  local function load(s, name)
    if type(s) ~= "string" then error("load takes text", 2) end
    return K.load(s, name, env, tick)
  end
  for i = 1, #base do env[base[i]] = _G[base[i]] end
  env.tostring = det and det_tostring or tostring
  env.pairs = det and det_pairs or pairs
  env.next = det and det_next or next
  env.rawget, env.rawset = safe_rawget, safe_rawset
  env.getmetatable, env.setmetatable = safe_getmetatable, safe_setmetatable
  env.load, env.loadstring = load, load
  env.string = copy(string)
  env.table = copy(table, { foreach = true, foreachi = true })
  env.math = copy(math, { random = true, randomseed = true })
  env.bit = copy(bit)
  env.coroutine = {
    create = raw_create, resume = resume, yield = raw_yield, status = raw_status, wrap = wrap, running = raw_running,
  }
  env.task = task
  env._G = env
  return env
end

return { sent = SENT, ids = ids, proxies = proxies, make_ref = make_ref, make_env = make_env }
