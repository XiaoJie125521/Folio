/**
 * Track changes with the LaTeX `changes` package (\added, \deleted, \replaced, \comment, \highlight).
 *
 *  - trackedEdits(baseline, current): turn the difference between a snapshot and the current
 *    text into markup edits, leaving out spots where markup would break the document
 *    (math, environments, command arguments such as \label, the preamble, unbalanced braces).
 *  - parseChanges(text) / resolveChange(item, accept) / resolveAll(text, accept): review markup.
 *  - ensureChangesPackage(text, author): add \usepackage{changes} (and the author) to the preamble.
 */
import { textDiff } from './text-diff.js';

/** Blank comments and verbatim so markup inside them is ignored; offsets stay put. */
function mask(text) {
  return text.replace(/\\begin\{(verbatim\*?|Verbatim|lstlisting|minted)\}[\s\S]*?\\end\{\1\}|\\verb\*?([^a-zA-Z\s])[\s\S]*?\2|(?<!\\)(?:\\\\)*%[^\n]*/g,
    (v) => v.replace(/[^\n]/g, ' '));
}

function groupEnd(text, i) {
  let depth = 0;
  for (; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue; }
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

const ARITY = { added: 1, deleted: 1, replaced: 2, comment: 1, highlight: 1 };
export const CHANGE_LABELS = { added: '新增', deleted: '删除', replaced: '替换', comment: '批注', highlight: '高亮' };

/** Every change-markup command in the text, in order. */
export function parseChanges(text) {
  const clean = mask(text);
  const out = [];
  const re = /\\(added|deleted|replaced|comment|highlight)\b\s*(\[[^\]]*\])?\s*(?=\{)/g;
  let m;
  while ((m = re.exec(clean))) {
    const kind = m[1];
    let i = re.lastIndex;
    const args = [], spans = [];
    for (let n = 0; n < ARITY[kind]; n++) {
      while (/\s/.test(clean[i] || '')) i++;
      if (clean[i] !== '{') break;
      const close = groupEnd(clean, i);
      if (close < 0) break;
      args.push(text.slice(i + 1, close - 1));
      spans.push([i + 1, close - 1]);
      i = close;
    }
    if (args.length !== ARITY[kind]) continue;
    const opts = (m[2] || '').slice(1, -1);
    const author = (opts.match(/(?:^|,)\s*id\s*=\s*([^,]+)/) || [])[1]?.trim() || '';
    const line = text.slice(0, m.index).split('\n').length;
    out.push({ kind, start: m.index, end: i, line, author, text: args[0], old: kind === 'replaced' ? args[1] : '', opts, spans });
    re.lastIndex = kind === 'replaced' || kind === 'deleted' || kind === 'comment' ? i : m.index + m[0].length;
  }
  return out;
}

/** The replacement text for one item when it is accepted or rejected. */
export function resolvedText(item, accept) {
  switch (item.kind) {
    case 'added': return accept ? item.text : '';
    case 'deleted': return accept ? '' : item.text;
    case 'replaced': return accept ? item.text : item.old;
    case 'highlight': return item.text;
    default: return ''; // a comment goes either way
  }
}

/** Accept or reject every change in the text (comments are removed, highlights unwrapped). */
export function resolveAll(text, accept, kinds = null) {
  // Resolve innermost first by working from the end; nested markup is resolved on the next pass.
  let out = text;
  for (let pass = 0; pass < 4; pass++) {
    const items = parseChanges(out).filter((it) => !kinds || kinds.includes(it.kind));
    if (!items.length) break;
    // Skip items that contain other items this pass.
    const outer = items.filter((a) => !items.some((b) => b !== a && b.start >= a.start && b.end <= a.end));
    for (const it of outer.sort((a, b) => b.start - a.start)) out = out.slice(0, it.start) + resolvedText(it, accept) + out.slice(it.end);
  }
  return out;
}

/**
 * Preamble edit so the markup compiles: \usepackage{changes} after the last \usepackage line,
 * plus \definechangesauthor for `author` (the package stops with an error on an unknown id).
 * Returns null when nothing is missing or the text has no preamble.
 */
export function ensureChangesPackage(text, author = '') {
  const clean = mask(text);
  const begin = clean.indexOf('\\begin{document}');
  if (begin < 0) return null;
  const pre = clean.slice(0, begin);
  const pkg = pre.match(/\\usepackage\s*(?:\[[^\]]*\])?\s*\{[^}]*\bchanges\b[^}]*\}[^\n]*\n?/);
  const esc = author.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const needAuthor = !!author && !new RegExp(String.raw`\\definechangesauthor\s*(?:\[[^\]]*\])?\s*\{\s*${esc}\s*\}`).test(pre);
  const def = needAuthor ? `\\definechangesauthor[name={${author}}]{${author}}\n` : '';
  if (pkg) {
    if (!def) return null;
    const at = pkg.index + pkg[0].length;
    return { start: at, end: at, text: (pkg[0].endsWith('\n') ? '' : '\n') + def };
  }
  const last = [...pre.matchAll(/\\usepackage\s*(?:\[[^\]]*\])?\s*\{[^}]*\}[^\n]*\n/g)].pop();
  const at = last ? last.index + last[0].length : text.lastIndexOf('\n', begin - 1) + 1;
  return { start: at, end: at, text: '\\usepackage[markup=default]{changes}\n' + def };
}

/** Does the text have its own preamble (a \documentclass before \begin{document})? */
export const hasPreamble = (text) => /\\documentclass\b[\s\S]*\\begin\{document\}/.test(mask(text));

const NO_MARK_ARGS = /^(?:label|ref|eqref|pageref|autoref|cref|Cref|nameref|cite\w*|nocite|begin|end|usepackage|RequirePackage|documentclass|input|include|includeonly|subfile|includegraphics|url|href|bibliography\w*|addbibresource|newcommand|renewcommand|providecommand|DeclareMathOperator|newenvironment|def|setlength|addtolength|setcounter|hypersetup|geometry|graphicspath|added|deleted|replaced|comment|highlight|verb|lstinline)$/;

/** Is offset inside math, or inside an argument of a command that must not hold markup? */
function badContext(clean, offset, mathAt) {
  if (mathAt(offset)) return 'math';
  const stack = [];
  const lineStart = Math.max(0, clean.lastIndexOf('\n\n', offset));
  for (let i = lineStart; i < offset; i++) {
    const c = clean[i];
    if (c === '\\') { i++; continue; }
    if (c === '{') { const m = clean.slice(Math.max(lineStart, i - 40), i).match(/\\([A-Za-z]+)\*?\s*(?:\[[^\]]*\])?\s*$/); stack.push(m ? m[1] : ''); }
    else if (c === '}') stack.pop();
  }
  return stack.some((name) => NO_MARK_ARGS.test(name)) ? 'argument' : '';
}

function unsafeText(s) {
  if (/(?<!\\)(?:\\\\)*%/.test(s)) return true;
  if (/\$|\\[()[\]]|\\begin\b|\\end\b|\\item\b|\\\\|&|\\(?:sub)*section\b|\\chapter\b|\\part\b|\\label\b|\n\s*\n/.test(s)) return true;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue; }
    if (s[i] === '{') depth++;
    else if (s[i] === '}' && --depth < 0) return true;
  }
  return depth !== 0;
}

/** Changed regions between two texts: { start, end } in `current`, plus the old and new text. */
export function changeHunks(baseline, current) {
  const parts = textDiff(baseline, current);
  const hunks = [];
  let pos = 0, cur = null;
  for (let k = 0; k < parts.length; k++) {
    const p = parts[k];
    if (p.type === 'same') {
      // A single space between two changes joins them: "the quick" → "a slow" is one replacement.
      const next = parts[k + 1];
      if (cur && /^[ \t]+$/.test(p.text) && next && next.type !== 'same') { cur.old += p.text; cur.new += p.text; cur.end += p.text.length; pos += p.text.length; continue; }
      if (cur) { hunks.push(cur); cur = null; }
      pos += p.text.length;
      continue;
    }
    if (!cur) cur = { start: pos, end: pos, old: '', new: '' };
    if (p.type === 'insert') { cur.new += p.text; cur.end += p.text.length; pos += p.text.length; }
    else cur.old += p.text;
  }
  if (cur) hunks.push(cur);
  return hunks.filter((h) => h.old.trim() || h.new.trim());
}

/**
 * Markup edits (against `current`) that record the changes since `baseline`.
 * mathAt(offset) says whether an offset of `current` is inside math.
 * Returns { edits, marked, skipped: [{ line, reason }] }.
 */
export function trackedEdits(baseline, current, mathAt = () => false, author = '') {
  const clean = mask(current);
  const begin = clean.indexOf('\\begin{document}');
  const opt = author ? `[id=${author}]` : '';
  const edits = [], skipped = [];
  for (const h of changeHunks(baseline, current)) {
    const line = current.slice(0, h.start).split('\n').length;
    let reason = '';
    if (begin >= 0 && h.start < begin) reason = '导言区';
    else if (unsafeText(h.old) || unsafeText(h.new)) reason = '公式、环境或命令结构';
    else reason = { math: '公式', argument: '命令参数' }[badContext(clean, h.start, mathAt)] || '';
    if (reason) { skipped.push({ line, reason }); continue; }
    const text = !h.old ? `\\added${opt}{${h.new}}` : !h.new ? `\\deleted${opt}{${h.old}}` : `\\replaced${opt}{${h.new}}{${h.old}}`;
    edits.push({ start: h.start, end: h.end, text, line });
  }
  return { edits, marked: edits.length, skipped };
}
