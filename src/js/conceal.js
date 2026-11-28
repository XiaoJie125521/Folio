/**
 * Visual mode, text side: what to hide, restyle and show instead on one source line.
 * concealLine(line) → { hide: [[s, e]], style: [[s, e, cls]], inject: [[at, text, cls]] }, 0-based columns.
 * Only groups that close on the same line are touched; the source itself never changes.
 */
import { SYMBOL_GROUPS } from './symbols.js';

const GLYPHS = new Map([
  ['ldots', '…'], ['dots', '…'], ['cdots', '⋯'], ['vdots', '⋮'], ['ddots', '⋱'], ['to', '→'], ['gets', '←'],
  ['leq', '≤'], ['geq', '≥'], ['neq', '≠'], ['le', '≤'], ['ge', '≥'], ['ne', '≠'], ['approx', '≈'], ['equiv', '≡'],
  ['in', '∈'], ['notin', '∉'], ['subset', '⊂'], ['subseteq', '⊆'], ['supset', '⊃'], ['mid', '∣'], ['ell', 'ℓ'], ['hbar', 'ℏ'],
  ['Rightarrow', '⇒'], ['Leftarrow', '⇐'], ['Leftrightarrow', '⇔'], ['rightarrow', '→'], ['leftarrow', '←'], ['mapsto', '↦'],
  ['langle', '⟨'], ['rangle', '⟩'], ['degree', '°'], ['textdegree', '°'], ['S', '§'], ['P', '¶'], ['copyright', '©'], ['LaTeX', 'LaTeX'], ['TeX', 'TeX']
]);
for (const group of SYMBOL_GROUPS) {
  for (const [cmd, glyph] of group.items) {
    const m = /^\\([A-Za-z]+)$/.exec(cmd);
    if (m && glyph && [...glyph].length <= 2 && /[^\x00-\x7f]/.test(glyph) && !GLYPHS.has(m[1])) GLYPHS.set(m[1], glyph);
  }
}

const FORMAT = { textbf: 'vm-bold', textit: 'vm-italic', emph: 'vm-italic', textsl: 'vm-italic', underline: 'vm-underline', uline: 'vm-underline', texttt: 'vm-mono', textsc: 'vm-smallcaps', mathbf: 'vm-bold', boldsymbol: 'vm-bold', mathrm: '', text: '', mbox: '' };
const HEADINGS = { part: 1, chapter: 1, section: 1, subsection: 2, subsubsection: 3, paragraph: 3, subparagraph: 3 };
const CITES = /^(?:cite|citep|citet|parencite|textcite|autocite|footcite|citeauthor|citeyear)$/;
const REFS = /^(?:ref|cref|Cref|autoref|nameref|pageref)$/;

/** Index just past the group starting at line[i] === '{' (or -1 when it does not close on this line). */
function groupEnd(line, i) {
  let depth = 0;
  for (; i < line.length; i++) {
    const c = line[i];
    if (c === '\\') { i++; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

/** Column where a % comment starts, or the line length. */
export function commentStart(line) {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\') { i++; continue; }
    if (line[i] === '%') return i;
  }
  return line.length;
}

export function concealLine(line) {
  const out = { hide: [], style: [], inject: [] };
  const stop = commentStart(line);
  if (stop < line.length) out.style.push([stop, line.length, 'vm-comment']);
  const code = line.slice(0, stop);
  const env = /^(\s*)\\(?:begin|end)\s*\{[^}]*\}(?:\s*\[[^\]]*\]|\s*\{[^{}]*\})*\s*$/.exec(code);
  if (env) out.style.push([env[1].length, code.trimEnd().length, 'vm-env']);
  // Wrap a group: hide `\cmd{` and the closing `}`, restyle what is inside.
  const wrap = (at, open, close, cls, before = '', after = '', beforeCls = '') => {
    out.hide.push([at, open + 1], [close - 1, close]);
    if (before) out.inject.push([at, before, beforeCls || cls]);
    if (after) out.inject.push([close - 1, after, cls]);
    if (cls && close - 1 > open + 1) out.style.push([open + 1, close - 1, cls]);
  };
  const re = /\\([A-Za-z]+)(\*?)|\\([%&_#${}])/g;
  let m;
  while ((m = re.exec(code))) {
    const at = m.index;
    if (m[3]) { out.hide.push([at, at + 1]); continue; }
    const name = m[1];
    let i = re.lastIndex;
    if (/[A-Za-z]/.test(code[i] || '')) continue;
    if (name === 'item') {
      let end = i;
      if (code[end] === '[') {
        const close = code.indexOf(']', end);
        if (close > end) { out.hide.push([at, end + 1], [close, close + 1]); out.style.push([end + 1, close, 'vm-bold']); re.lastIndex = close + 1; }
        continue;
      }
      if (code[end] === ' ') end++;
      out.hide.push([at, end]);
      out.inject.push([at, '• ', 'vm-bullet']);
      continue;
    }
    // Skip an optional [..] argument and spaces before {.
    let j = i;
    while (code[j] === ' ') j++;
    if (code[j] === '[' && (HEADINGS[name] || CITES.test(name))) { const close = code.indexOf(']', j); if (close < 0) continue; j = close + 1; while (code[j] === ' ') j++; }
    if (code[j] === '{') {
      const close = groupEnd(code, j);
      if (close < 0) continue;
      if (HEADINGS[name]) { wrap(at, j, close, `vm-h${HEADINGS[name]}`, name === 'chapter' || name === 'part' ? '¶ ' : '§'.repeat(HEADINGS[name]) + ' ', '', 'vm-hmark'); continue; }
      if (name in FORMAT) { wrap(at, j, close, FORMAT[name]); continue; }
      if (CITES.test(name)) { wrap(at, j, close, 'vm-cite', '[', ']'); continue; }
      if (REFS.test(name)) { wrap(at, j, close, 'vm-ref', '→', ''); continue; }
      if (name === 'eqref') { wrap(at, j, close, 'vm-ref', '(', ')'); continue; }
      if (name === 'label') { out.style.push([at, close, 'vm-dim']); re.lastIndex = close; continue; }
      if (name === 'footnote') { wrap(at, j, close, 'vm-footnote', '⁽', '⁾'); continue; }
      continue;
    }
    const glyph = GLYPHS.get(name);
    if (glyph && !m[2]) {
      out.hide.push([at, i]);
      out.inject.push([at, glyph, 'vm-sym']);
      // `\alpha x` → the space only ends the command name; hide it so “αx” reads as written.
      if (code[i] === ' ' && /[A-Za-z]/.test(name.slice(-1)) && /[A-Za-z0-9]/.test(code[i + 1] || '')) out.hide.push([i, i + 1]);
    }
  }
  return out;
}

/** Lines (1-based) that belong to the preamble or to verbatim blocks: visual mode leaves them alone. */
export function skippedLines(text) {
  const skip = new Set();
  const lines = text.split('\n');
  const begin = lines.findIndex((l) => /^\s*\\begin\{document\}/.test(l));
  if (begin > 0 && lines.slice(0, begin).some((l) => /^\s*\\documentclass\b/.test(l))) for (let n = 1; n <= begin + 1; n++) skip.add(n);
  let verb = '';
  lines.forEach((l, k) => {
    if (!verb) { const m = /\\begin\{(verbatim\*?|Verbatim|lstlisting|minted|comment)\}/.exec(l); if (m) verb = m[1]; }
    if (verb) { skip.add(k + 1); if (l.includes(`\\end{${verb}}`)) verb = ''; }
  });
  return skip;
}
