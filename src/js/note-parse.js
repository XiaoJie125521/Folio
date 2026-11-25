/**
 * Obsidian-style note parsing and link resolution.
 * Pure functions (no DOM, no IPC) so the renderer and the Node tests share them.
 */

export const WIKILINK_RE = /(!?)\[\[([^[\]\n]+?)\]\]/g;
const MD_LINK_RE = /(!?)\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const TAG_RE = /(^|[\s(（,，;；])#([^\s#,.;:!?()[\]{}<>"'“”‘’，。；：！？（）、]+)/gu;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE_RE = /^\s*(`{3,}|~{3,})/;
const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;

export function normalizeText(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n');
}

/** "folder/Note#Heading|Alias" → { target, subpath, alias } */
export function splitWikiTarget(inner) {
  let rest = String(inner ?? '').replace(/\\\|/g, '|');
  let alias = '';
  const bar = rest.indexOf('|');
  if (bar >= 0) {
    alias = rest.slice(bar + 1).trim();
    rest = rest.slice(0, bar);
  }
  let subpath = '';
  const hash = rest.indexOf('#');
  if (hash >= 0) {
    subpath = rest.slice(hash + 1).trim();
    rest = rest.slice(0, hash);
  }
  return { target: rest.trim(), subpath, alias };
}

function unquote(value) {
  const v = String(value).trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
  return v;
}

/** Parses a leading YAML frontmatter block (a practical subset: scalars, inline lists, dash lists). */
export function parseFrontmatter(text) {
  const lines = normalizeText(text).split('\n');
  if (lines[0]?.trim() !== '---') return { data: {}, endLine: 0 };
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---' || lines[i].trim() === '...') {
      end = i;
      break;
    }
  }
  if (end < 0) return { data: {}, endLine: 0 };
  const data = {};
  let listKey = '';
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const item = line.match(/^\s+-\s*(.*)$/) || (listKey && line.match(/^-\s+(.*)$/));
    if (item && listKey) {
      if (!Array.isArray(data[listKey])) data[listKey] = [];
      if (item[1].trim()) data[listKey].push(unquote(item[1]));
      continue;
    }
    const kv = line.match(/^([^:\s][^:]*?):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].trim();
    const value = kv[2].trim();
    listKey = '';
    if (!value) {
      data[key] = [];
      listKey = key;
    } else if (value.startsWith('[') && value.endsWith(']')) {
      data[key] = value.slice(1, -1).split(',').map(unquote).filter(Boolean);
    } else {
      data[key] = unquote(value);
    }
  }
  return { data, endLine: end + 1 };
}

export function toList(value) {
  if (value == null || value === '') return [];
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  return String(value).split(/[,\s]+/).filter(Boolean);
}

/** Replaces %%comments%% with spaces so columns stay stable. `state.inComment` carries across lines. */
export function blankComments(line, state) {
  let out = '';
  let rest = line;
  for (;;) {
    const idx = rest.indexOf('%%');
    if (state.inComment) {
      if (idx < 0) return out + ' '.repeat(rest.length);
      state.inComment = false;
      out += ' '.repeat(idx + 2);
      rest = rest.slice(idx + 2);
      continue;
    }
    if (idx < 0) return out + rest;
    out += rest.slice(0, idx) + '  ';
    rest = rest.slice(idx + 2);
    state.inComment = true;
  }
}

/** Blanks inline code and inline math so links/tags inside them are ignored. */
function blankInlineCode(line) {
  return line
    .replace(/(`+)[^`]*?\1/g, (m) => ' '.repeat(m.length))
    .replace(/\$(?!\s)(?:\\.|[^\\$\n])+?(?<!\s)\$/g, (m) => ' '.repeat(m.length));
}

export function isTagName(tag) {
  return Boolean(tag) && !/^\d+$/.test(tag);
}

/** Extracts headings, links, embeds, tags, aliases and block ids from one note. */
export function parseNote(text) {
  const src = normalizeText(text);
  const lines = src.split('\n');
  const fm = parseFrontmatter(src);
  const note = { headings: [], links: [], tags: [], aliases: [], blocks: [], frontmatter: fm.data, title: '' };
  for (const tag of toList(fm.data.tags ?? fm.data.tag)) {
    const name = tag.replace(/^#/, '');
    if (isTagName(name)) note.tags.push({ tag: name, line: 1 });
  }
  note.aliases = toList(fm.data.aliases ?? fm.data.alias).map(String);
  let fence = '';
  let inMath = false;
  const commentState = { inComment: false };
  for (let i = fm.endLine; i < lines.length; i++) {
    const raw = lines[i];
    const lineNo = i + 1;
    const fenceMatch = raw.match(FENCE_RE);
    if (fence) {
      if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length) fence = '';
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      continue;
    }
    if (/^\s*\$\$/.test(raw) && !/^\s*\$\$.+\$\$\s*$/.test(raw)) {
      inMath = !inMath;
      continue;
    }
    if (inMath) continue;
    const line = blankComments(raw, commentState);
    const heading = line.match(HEADING_RE);
    if (heading) note.headings.push({ level: heading[1].length, text: heading[2].trim(), line: lineNo });
    const block = line.match(/\s\^([A-Za-z0-9-]+)\s*$/);
    if (block) note.blocks.push({ id: block[1], line: lineNo });
    const scan = blankInlineCode(line);
    for (const m of scan.matchAll(WIKILINK_RE)) {
      const parts = splitWikiTarget(m[2]);
      note.links.push({ ...parts, embed: m[1] === '!', line: lineNo, col: m.index + 1, length: m[0].length, raw: m[0], kind: 'wiki' });
    }
    for (const m of scan.matchAll(MD_LINK_RE)) {
      const url = m[3];
      if (URL_SCHEME_RE.test(url) || url.startsWith('#')) continue;
      let decoded = url;
      try { decoded = decodeURIComponent(url); } catch {}
      const hash = decoded.indexOf('#');
      const target = hash >= 0 ? decoded.slice(0, hash) : decoded;
      const subpath = hash >= 0 ? decoded.slice(hash + 1) : '';
      note.links.push({ target, subpath, alias: m[2], embed: m[1] === '!', line: lineNo, col: m.index + 1, length: m[0].length, raw: m[0], kind: 'markdown' });
    }
    const tagScan = scan.replace(WIKILINK_RE, (m) => ' '.repeat(m.length)).replace(MD_LINK_RE, (m) => ' '.repeat(m.length));
    for (const m of tagScan.matchAll(TAG_RE)) {
      if (isTagName(m[2])) note.tags.push({ tag: m[2], line: lineNo });
    }
  }
  note.title = String(fm.data.title || '') || note.headings.find((h) => h.level === 1)?.text || '';
  return note;
}

/* ------------------------------------------------------------------ paths */
const slash = (p) => String(p ?? '').replace(/\\/g, '/');

export function noteName(path) {
  const base = slash(path).split('/').pop() || '';
  return base.replace(/\.md$/i, '');
}

export function isImagePath(path) {
  return IMAGE_EXT_RE.test(String(path || ''));
}

/** Collapses "." and ".." segments; returns null when the path climbs above its start. */
export function normalizeRel(rel) {
  const out = [];
  for (const part of slash(rel).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!out.length) return null;
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out.join('/');
}

function relDir(rel) {
  const parts = slash(rel).split('/');
  parts.pop();
  return parts.join('/');
}

function relOf(index, path) {
  const root = slash(index.root).replace(/\/$/, '');
  const p = slash(path);
  return p.startsWith(root + '/') ? p.slice(root.length + 1) : p;
}

/**
 * Resolves a link target the way Obsidian does: exact vault path, then path relative
 * to the linking note, then a unique (or nearest) file with the same name.
 */
export function resolveLinkTarget(target, fromPath, index) {
  if (!index) return null;
  let t = slash(target).trim();
  if (!t) return fromPath || null;
  try { t = decodeURIComponent(t); } catch {}
  t = t.replace(/^\/+/, '');
  const fromRel = fromPath ? relOf(index, fromPath) : '';
  const candidates = /\.md$/i.test(t) ? [t] : [t + '.md', t];
  for (const cand of candidates) {
    const lower = cand.toLowerCase();
    const viaFrom = normalizeRel((relDir(fromRel) ? relDir(fromRel) + '/' : '') + cand);
    if (viaFrom != null && index.byRel.has(viaFrom.toLowerCase())) return index.byRel.get(viaFrom.toLowerCase());
    const viaRoot = normalizeRel(cand);
    if (viaRoot != null && index.byRel.has(viaRoot.toLowerCase())) return index.byRel.get(viaRoot.toLowerCase());
    const base = lower.split('/').pop();
    let list = index.byName.get(base) || [];
    if (lower.includes('/')) {
      const suffix = '/' + (normalizeRel(lower) || lower);
      list = list.filter((f) => ('/' + f.rel.toLowerCase()).endsWith(suffix));
    }
    if (!list.length) continue;
    if (list.length === 1) return list[0].path;
    const fromDir = relDir(fromRel).toLowerCase();
    const sameDir = list.find((f) => relDir(f.rel).toLowerCase() === fromDir);
    if (sameDir) return sameDir.path;
    return [...list].sort((a, b) => a.rel.split('/').length - b.rel.split('/').length || a.rel.localeCompare(b.rel))[0].path;
  }
  return null;
}

/* ------------------------------------------------------------------ index */
/**
 * Builds the vault index from a scan ({ root, files:[{path,rel}], notes:[{path,rel,text}] }).
 * `cache` (Map path → {text, parsed}) lets callers skip re-parsing unchanged notes.
 */
export function buildVaultIndex(scan, cache = new Map()) {
  const index = { root: scan.root, files: scan.files || [], notes: new Map(), byRel: new Map(), byName: new Map(), backlinks: new Map(), tags: new Map(), aliases: new Map(), truncated: Boolean(scan.truncated) };
  for (const file of index.files) {
    const rel = slash(file.rel);
    index.byRel.set(rel.toLowerCase(), file.path);
    const base = rel.split('/').pop().toLowerCase();
    if (!index.byName.has(base)) index.byName.set(base, []);
    index.byName.get(base).push({ path: file.path, rel });
  }
  const seen = new Set();
  for (const raw of scan.notes || []) {
    const text = normalizeText(raw.text);
    let entry = cache.get(raw.path);
    if (!entry || entry.text !== text) {
      entry = { text, parsed: parseNote(text) };
      cache.set(raw.path, entry);
    }
    seen.add(raw.path);
    index.notes.set(raw.path, { path: raw.path, rel: slash(raw.rel), name: noteName(raw.path), text, mtime: raw.mtime || 0, ...entry.parsed });
  }
  for (const key of [...cache.keys()]) if (!seen.has(key)) cache.delete(key);
  for (const note of index.notes.values()) {
    for (const alias of note.aliases) {
      const key = alias.toLowerCase();
      if (!index.aliases.has(key)) index.aliases.set(key, note.path);
    }
  }
  for (const note of index.notes.values()) {
    note.links = note.links.map((link) => {
      let resolved = resolveLinkTarget(link.target, note.path, index);
      if (!resolved && link.kind === 'wiki' && link.target) resolved = index.aliases.get(link.target.toLowerCase()) || null;
      return { ...link, resolved };
    });
    for (const link of note.links) {
      if (!link.resolved || link.resolved === note.path) continue;
      if (!index.backlinks.has(link.resolved)) index.backlinks.set(link.resolved, []);
      index.backlinks.get(link.resolved).push({ from: note.path, line: link.line, col: link.col, length: link.length, embed: link.embed });
    }
    for (const { tag, line } of note.tags) {
      const key = tag.toLowerCase();
      if (!index.tags.has(key)) index.tags.set(key, { tag, refs: [] });
      index.tags.get(key).refs.push({ path: note.path, line });
    }
  }
  return index;
}

/** Lines of a note that mention its name or an alias as plain text (not already linked). */
export function unlinkedMentions(index, path, limit = 50) {
  const target = index?.notes.get(path);
  if (!target) return [];
  const names = [target.name, ...target.aliases].filter((n) => n && n.length >= 2).map((n) => n.toLowerCase());
  if (!names.length) return [];
  const out = [];
  for (const note of index.notes.values()) {
    if (note.path === path) continue;
    const linkedLines = new Set(note.links.filter((l) => l.resolved === path).map((l) => l.line));
    const lines = note.text.split('\n');
    for (let i = 0; i < lines.length && out.length < limit; i++) {
      if (linkedLines.has(i + 1)) continue;
      const lower = blankInlineCode(lines[i]).replace(WIKILINK_RE, (m) => ' '.repeat(m.length)).toLowerCase();
      for (const name of names) {
        const at = lower.indexOf(name);
        if (at < 0) continue;
        const before = lower[at - 1] || ' ';
        const after = lower[at + name.length] || ' ';
        const wordy = /[a-z0-9_]/;
        if (wordy.test(name[0]) && wordy.test(before)) continue;
        if (wordy.test(name.at(-1)) && wordy.test(after)) continue;
        out.push({ from: note.path, line: i + 1, col: at + 1, length: name.length });
        break;
      }
    }
  }
  return out;
}

/** Text of the section under a heading (or the block carrying ^id); whole note when not found. */
export function noteSection(text, subpath) {
  const src = normalizeText(text);
  if (!subpath) return src;
  const lines = src.split('\n');
  if (subpath.startsWith('^')) {
    const id = subpath.slice(1);
    const hit = lines.find((l) => new RegExp(`\\s\\^${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`).test(l));
    return hit != null ? hit.replace(/\s\^[A-Za-z0-9-]+\s*$/, '') : src;
  }
  const want = headingKey(subpath.split('#').pop());
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(HEADING_RE);
    if (!h) continue;
    if (start < 0 && headingKey(h[2]) === want) {
      start = i;
      level = h[1].length;
    } else if (start >= 0 && h[1].length <= level) {
      return lines.slice(start, i).join('\n');
    }
  }
  return start >= 0 ? lines.slice(start).join('\n') : src;
}

/** Line number (1-based) of a heading or ^block inside a note, or 0. */
export function subpathLine(text, subpath) {
  if (!subpath) return 0;
  const lines = normalizeText(text).split('\n');
  if (subpath.startsWith('^')) {
    const id = subpath.slice(1);
    const at = lines.findIndex((l) => l.trimEnd().endsWith('^' + id));
    return at + 1;
  }
  const want = headingKey(subpath.split('#').pop());
  const at = lines.findIndex((l) => {
    const h = l.match(HEADING_RE);
    return h && headingKey(h[2]) === want;
  });
  return at + 1;
}

export function headingKey(text) {
  return String(text || '').trim().toLowerCase().replace(/[\s\-_]+/g, ' ');
}
