-- Folio: LaTeX → Word, run by pandoc after the data that word-export.js writes in front of it
-- (the global FOLIO). It numbers headings, figures, tables and equations the way the PDF does,
-- taking the numbers from the last build's .aux wherever it has them, turns \ref, \eqref and
-- \cite into those numbers, puts the compiled bibliography where \bibliography was, and swaps
-- PDF figures and TikZ pictures for the PNG files Folio rendered.

local D = FOLIO
local zh = D.lang == 'zh'
local labels = D.labels or {}  -- label → { num, page, kind } from the .aux
local found = {}               -- label → number given here when the .aux has none

-- Headings --------------------------------------------------------------------------------

local top = D.book and 0 or 1                     -- LaTeX level of pandoc's level-1 heading
local secnum = D.secnumdepth or (D.book and 2 or 3)
local heads = {}                                  -- LaTeX level → current number (string)

local DIGITS = { '一', '二', '三', '四', '五', '六', '七', '八', '九', '十' }
local function chinese(n)
  if n <= 10 then return DIGITS[n] end
  if n < 20 then return '十' .. DIGITS[n - 10] end
  if n < 100 then
    local ones = n % 10
    return DIGITS[n // 10] .. '十' .. (ones > 0 and DIGITS[ones] or '')
  end
  return tostring(n)
end

local function bump(value)
  local n = tonumber(value)
  if n then return tostring(n + 1) end
  if value and value:match('^%u$') then return string.char(value:byte() + 1) end
  return '1'
end

local function headingNumber(level)
  local parts = {}
  for l = top, level do parts[#parts + 1] = heads[l] or '0' end
  return table.concat(parts, '.')
end

-- Figures, tables and equations count within a chapter (books) or as set by \numberwithin.
local within = D.within or {}
local counts = {}
local theorems = D.theorems or {}  -- environment → { counter, within }
for _, t in pairs(theorems) do
  if t.within and not within[t.counter] then within[t.counter] = t.within end
end

local function prefixFor(kind)
  local w = within[kind]
  if w == 'chapter' and heads[0] then return heads[0] end
  if w == 'section' and heads[1] then return headingNumber(1) end
  return nil
end

local function resetBelow(level)
  for l = level + 1, 6 do heads[l] = nil end
  for kind, w in pairs(within) do
    local at = w == 'chapter' and 0 or w == 'section' and 1 or nil
    if at and at >= level then counts[kind] = 0 end
  end
end

-- The next number of a kind. A label the .aux knows wins, and the count follows it, so the
-- numbers after it stay in step with the PDF.
local function nextNumber(kind, label)
  local aux = label and labels[label]
  local value
  if aux and aux.num and aux.num ~= '' then
    value = aux.num
    local last = tonumber(value:match('(%d+)$'))
    if last then counts[kind] = last end
  else
    counts[kind] = (counts[kind] or 0) + 1
    local prefix = prefixFor(kind)
    value = prefix and (prefix .. '.' .. counts[kind]) or tostring(counts[kind])
  end
  if label and label ~= '' then found[label] = value end
  return value
end

local function numberHeading(h)
  if h.classes:includes('unnumbered') then return nil end
  local level = h.level - 1 + top
  if level < top or level > secnum then return nil end
  local aux = h.identifier ~= '' and labels[h.identifier]
  local value
  if aux and aux.num and aux.num ~= '' then
    value = aux.num
    local last = value:match('([^.]+)$')
    heads[level] = last
  else
    heads[level] = bump(heads[level])
    value = headingNumber(level)
  end
  resetBelow(level)
  if h.identifier ~= '' then found[h.identifier] = value end
  local shown = value
  if level == 0 then
    local n = tonumber(value)
    shown = zh and (n and ('第' .. chinese(n) .. '章') or value) or ('Chapter ' .. value)
  end
  h.content:insert(1, pandoc.Space())
  h.content:insert(1, pandoc.Str(shown))
  return h
end

-- Equations -------------------------------------------------------------------------------

-- Splits an align body at its own \\ (not those inside braces or a nested environment).
local function rows(body)
  local out, depth, envs, start, i, n = {}, 0, 0, 1, 1, #body
  while i <= n do
    local c = body:sub(i, i)
    if c == '\\' then
      if body:sub(i + 1, i + 1) == '\\' and depth == 0 and envs == 0 then
        out[#out + 1] = body:sub(start, i - 1)
        i = i + 2
        local spacing = body:match('^%s*%b[]', i)
        if spacing then i = i + #spacing end
        start = i
      else
        if body:sub(i, i + 6) == '\\begin{' then envs = envs + 1
        elseif body:sub(i, i + 4) == '\\end{' then envs = envs - 1 end
        i = i + 2
      end
    else
      if c == '{' then depth = depth + 1 elseif c == '}' then depth = depth - 1 end
      i = i + 1
    end
  end
  out[#out + 1] = body:sub(start)
  return out
end

-- One numbered line: its \label, \tag and \nonumber decide what number it shows, if any.
local function numberLine(line, numbered)
  local label = line:match('\\label%s*{([^}]*)}')
  line = line:gsub('\\label%s*%b{}', '')
  local star, tag = line:match('\\tag(%*?)%s*(%b{})')
  line = line:gsub('\\tag%*?%s*%b{}', '')
  local off = line:find('\\nonumber', 1, true) or line:find('\\notag', 1, true)
  line = line:gsub('\\nonumber', ''):gsub('\\notag', '')
  local shown
  if tag then
    shown = star == '*' and tag:sub(2, -2) or ('(' .. tag:sub(2, -2) .. ')')
    if label then found[label] = tag:sub(2, -2) end
  elseif numbered and not off and line:match('%S') then
    shown = '(' .. nextNumber('equation', label) .. ')'
  end
  if shown then line = line:gsub('%s+$', '') .. ' \\qquad ' .. shown end
  return line
end

local GROUPED = { align = 'aligned', flalign = 'aligned', alignat = 'aligned', eqnarray = 'aligned', gather = 'gathered', multline = 'gathered' }

local function numberMath(text)
  local env, body = text:match('^%s*\\begin{(%a+%*?)}(.*)\\end{%1}%s*$')
  if not env then return text end
  local name = env:gsub('%*$', '')
  local numbered = env == name
  if name == 'alignat' then body = body:gsub('^%s*%b{}', '', 1) end
  if name == 'equation' or name == 'multline' then
    local lines = rows(body)
    if name == 'equation' or #lines == 1 then
      local out = numberLine(body, numbered)
      return #rows(out) > 1 and ('\\begin{gathered}' .. out .. '\\end{gathered}') or out
    end
    -- multline: the number goes on its last line.
    lines[#lines] = numberLine(lines[#lines], numbered)
    for k = 1, #lines - 1 do lines[k] = numberLine(lines[k], false) end
    return '\\begin{gathered}' .. table.concat(lines, ' \\\\ ') .. '\\end{gathered}'
  end
  local group = GROUPED[name]
  if not group then return text end
  local lines = rows(body)
  if #lines > 1 and not lines[#lines]:match('%S') then lines[#lines] = nil end
  for k = 1, #lines do lines[k] = numberLine(lines[k], numbered) end
  return '\\begin{' .. group .. '}' .. table.concat(lines, ' \\\\ ') .. '\\end{' .. group .. '}'
end

-- Captions --------------------------------------------------------------------------------

local NAMES = zh
  and { figure = '图', table = '表', equation = '式', section = '节', chapter = '章', theorem = '定理' }
  or { figure = 'Figure', table = 'Table', equation = 'Equation', section = 'Section', chapter = 'Chapter', theorem = 'Theorem' }

local function captionPrefix(caption, text)
  local blocks = caption.long
  if #blocks == 0 then return false end
  local first = blocks[1]
  if first.content == nil then return false end
  first.content:insert(1, pandoc.Str(zh and (text .. '\u{2003}') or (text .. ':')))
  if not zh then first.content:insert(2, pandoc.Space()) end
  return true
end

local function hasCaption(caption)
  return caption and #caption.long > 0 and pandoc.utils.stringify(caption.long) ~= ''
end

local function numberFigure(fig)
  if not hasCaption(fig.caption) then return nil end
  local n = nextNumber('figure', fig.identifier ~= '' and fig.identifier or nil)
  captionPrefix(fig.caption, NAMES.figure .. ' ' .. n)
  -- Subfigures read (a), (b), … and take no figure number of their own.
  local letter = 0
  fig.content = fig.content:walk({
    Figure = function(sub)
      letter = letter + 1
      local tag = '(' .. string.char(96 + letter) .. ')'
      if sub.identifier ~= '' then found[sub.identifier] = n .. tag end
      if hasCaption(sub.caption) then
        sub.caption.long[1].content:insert(1, pandoc.Space())
        sub.caption.long[1].content:insert(1, pandoc.Str(tag))
      end
      return sub
    end
  })
  return fig, false
end

local function numberTable(tbl)
  if not hasCaption(tbl.caption) then return nil end
  local n = nextNumber('table', tbl.identifier ~= '' and tbl.identifier or nil)
  captionPrefix(tbl.caption, NAMES.table .. ' ' .. n)
  return tbl
end

-- Theorems: pandoc counts every theorem-like environment in one sequence; the PDF counts them
-- as \newtheorem says (shared counters, numbered within sections).
local function numberTheorem(div)
  local env = div.classes[1]
  if env == 'proof' then
    local first = div.content[1]
    if zh and first and first.t == 'Para' and first.content[1] and first.content[1].t == 'Emph'
      and pandoc.utils.stringify(first.content[1]) == 'Proof.' then
      first.content[1] = pandoc.Emph({ pandoc.Str('证明.') })
      return div
    end
    return nil
  end
  local spec = env and theorems[env]
  if not spec then return nil end
  local first = div.content[1]
  local head = first and first.t == 'Para' and first.content[1]
  if not head or head.t ~= 'Strong' then return nil end
  local last = head.content[#head.content]
  if not last or last.t ~= 'Str' or not last.text:match('^%d+$') then return nil end
  last.text = nextNumber(spec.counter, div.identifier ~= '' and div.identifier or nil)
  return div
end

-- References and citations ----------------------------------------------------------------

local function kindOf(key)
  local aux = labels[key]
  if aux and aux.kind and aux.kind ~= '' then return aux.kind end
  local p = key:match('^(%a+)[:%-_]') or ''
  p = p:lower()
  if p == 'fig' or p == 'figure' then return 'figure' end
  if p == 'tab' or p == 'table' then return 'table' end
  if p == 'eq' or p == 'eqn' or p == 'equation' then return 'equation' end
  if p == 'sec' or p == 'subsec' or p == 'section' then return 'section' end
  if p == 'ch' or p == 'chap' or p == 'chapter' then return 'chapter' end
  if p == 'thm' or p == 'theorem' then return 'theorem' end
  return ''
end

local function named(key, num)
  local kind = kindOf(key)
  if kind:match('section$') then kind = 'section' end
  local name = NAMES[kind]
  if kind == 'equation' then num = '(' .. num .. ')' end
  if not name then return num end
  if zh and (kind == 'section' or kind == 'chapter') then return '第 ' .. num .. ' ' .. name end
  return name .. (zh and ' ' or '\u{00A0}') .. num
end

local function resolveRef(link)
  local kind, key = link.attributes['reference-type'], link.attributes['reference']
  if not kind or not key then return nil end
  local aux = labels[key]
  local num = (aux and aux.num ~= '' and aux.num) or found[key]
  local text
  if not num then text = '??'
  elseif kind == 'eqref' then text = '(' .. num .. ')'
  elseif kind == 'pageref' then text = aux and aux.page or '??'
  elseif kind:match('^ref%+') then text = named(key, num)
  else text = num end
  link.content = { pandoc.Str(text) }
  return link
end

local function citation(cite)
  if not D.cites then return nil end
  local seen, nums = {}, {}
  for _, c in ipairs(cite.citations) do
    local n = tonumber(D.cites[c.id] or '')
    if n and not seen[n] then seen[n] = true; nums[#nums + 1] = n end
  end
  if #nums == 0 then return pandoc.Str('[?]') end
  table.sort(nums)
  local parts, i = {}, 1
  while i <= #nums do
    local j = i
    while j < #nums and nums[j + 1] == nums[j] + 1 do j = j + 1 end
    parts[#parts + 1] = j - i >= 2 and (nums[i] .. '–' .. nums[j]) or tostring(nums[i])
    if j - i == 1 then parts[#parts + 1] = tostring(nums[j]) end
    i = j + 1
  end
  local text = pandoc.Str('[' .. table.concat(parts, ', ') .. ']')
  return D.citeSuper and pandoc.Superscript({ text }) or text
end

-- Bibliography, pictures ------------------------------------------------------------------

local placed = false
local function bibliography()
  local entries = {}
  for _, item in ipairs(D.bib or {}) do
    local ok, parsed = pcall(pandoc.read, item.text, 'latex')
    local inlines = ok and pandoc.utils.blocks_to_inlines(parsed.blocks) or pandoc.Inlines({ pandoc.Str(item.text) })
    inlines:insert(1, pandoc.Space())
    inlines:insert(1, pandoc.Str('[' .. item.num .. ']'))
    entries[#entries + 1] = pandoc.Para(inlines)
  end
  return {
    pandoc.Header(1, { pandoc.Str(D.bibTitle) }, pandoc.Attr('', { 'unnumbered' })),
    pandoc.Div(entries, pandoc.Attr('', {}, { { 'custom-style', 'Bibliography' } }))
  }
end

local function marker(block)
  local c = block.content
  if c == nil or #c ~= 1 or c[1].t ~= 'Str' then return nil end
  return c[1].text
end

local function picture(entry)
  return pandoc.Image({}, entry.path, '', pandoc.Attr('', {}, entry.width and { { 'width', entry.width } } or {}))
end

local function replaceMarker(block)
  local text = marker(block)
  if not text then return nil end
  if text == 'FOLIOBIBMARK' then
    placed = true
    return bibliography()
  end
  local id = text:match('^FOLIOTIKZ(%d+)$')
  if id then
    local entry = (D.tikz or {})[id]
    if entry then
      if block.t == 'Plain' then return pandoc.Plain({ picture(entry) }) end
      return pandoc.Para({ picture(entry) })
    end
    return pandoc.Para({ pandoc.Str(zh and '［TikZ 图未能渲染］' or '[TikZ picture could not be rendered]') })
  end
  return nil
end

function Pandoc(doc)
  doc = doc:walk({
    traverse = 'topdown',
    Header = numberHeading,
    Figure = numberFigure,
    Table = numberTable,
    Div = numberTheorem,
    Math = function(m)
      if m.mathtype ~= 'DisplayMath' then return nil end
      m.text = numberMath(m.text)
      return m
    end
  })
  doc = doc:walk({
    Link = resolveRef,
    Cite = citation,
    Image = function(img)
      local entry = (D.images or {})[img.src]
      if not entry then return nil end
      img.src = entry.path
      if entry.width and not img.attributes.width then img.attributes.width = entry.width end
      return img
    end,
    Para = replaceMarker,
    Plain = replaceMarker
  })
  if not placed and D.bib and #D.bib > 0 then
    doc.blocks:extend(bibliography())
  end
  if zh then doc.meta['abstract-title'] = pandoc.MetaInlines({ pandoc.Str('摘要') }) end
  return doc
end
