-- A Folio note (HTML from Folio's Markdown renderer, math left as TeX) to Word.
-- Math spans become Word equations, callouts and embedded notes become quotes with a bold
-- title, and links that only lead somewhere inside Folio keep their text.

local function has(el, name)
  for _, c in ipairs(el.classes) do
    if c == name then return true end
  end
  return false
end

function Span(el)
  if has(el, 'math') then
    local tex = el.attributes['tex'] or el.attributes['data-tex'] or pandoc.utils.stringify(el)
    return pandoc.Math(has(el, 'display') and 'DisplayMath' or 'InlineMath', tex)
  end
end

function Link(el)
  if el.target == '' or el.target:sub(1, 1) == '#' then return el.content end
end

local function quote(el, titleClass, bodyClass)
  local out = {}
  for _, b in ipairs(el.content) do
    if b.t == 'Div' and has(b, titleClass) then
      local inlines = pandoc.utils.blocks_to_inlines(b.content)
      if #inlines > 0 then table.insert(out, pandoc.Para({ pandoc.Strong(inlines) })) end
    elseif b.t == 'Div' and has(b, bodyClass) then
      for _, x in ipairs(b.content) do table.insert(out, x) end
    else
      table.insert(out, b)
    end
  end
  return pandoc.BlockQuote(out)
end

function Div(el)
  if has(el, 'callout') then return quote(el, 'callout-title', 'callout-content') end
  if has(el, 'md-embed-note') then return quote(el, 'md-embed-head', 'md-embed-body') end
  if has(el, 'md-math-block') then
    local out = {}
    for _, b in ipairs(el.content) do
      if b.t == 'Plain' then table.insert(out, pandoc.Para(b.content)) else table.insert(out, b) end
    end
    return out
  end
end
