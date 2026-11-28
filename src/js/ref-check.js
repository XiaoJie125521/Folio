/**
 * Cross-reference checks for a LaTeX project: \ref and \cite keys that point nowhere,
 * labels defined twice, labels nothing refers to, and renaming a label everywhere.
 * Pure: the caller feeds file texts in and turns the results into editor markers.
 */
import { stripComment } from './latex.js';

const REF_CMDS = 'ref|eqref|autoref|Autoref|cref|Cref|cpageref|Cpageref|labelcref|crefrange|Crefrange|pageref|nameref|Nameref|vref|Vref|vpageref|subref|fref|Fref';
const CITE_CMDS = 'cite|Cite|citep|citet|citealp|citealt|citeauthor|citeyear|citeyearpar|citenum|parencite|Parencite|textcite|Textcite|autocite|Autocite|footcite|supercite|smartcite|fullcite|citetitle|nocite';
const RE = {
  label: /\\label\s*(?:\[[^\]]*\]\s*)?\{([^{}]*)\}/g,
  ref: new RegExp(`\\\\(${REF_CMDS})\\*?\\s*\\{([^{}]*)\\}`, 'g'),
  cite: new RegExp(`\\\\(${CITE_CMDS})\\*?\\s*(?:\\[[^\\]]*\\]\\s*){0,2}\\{([^{}]*)\\}`, 'g'),
  bibitem: /\\bibitem\s*(?:\[[^\]]*\]\s*)?\{([^{}]*)\}/g
};
const VERBATIM = /\\(begin|end)\{(verbatim\*?|Verbatim|lstlisting|minted|comment|alltt)\}/g;

/** Every key inside the braces of a match, with 1-based columns on its line. */
function keysOf(match, line) {
  const braceAt = match.index + match[0].lastIndexOf('{') + 1;
  const inner = match[match.length - 1];
  const out = [];
  let at = 0;
  for (const part of inner.split(',')) {
    const lead = part.length - part.trimStart().length;
    const name = part.trim();
    if (name && !/[#\\]/.test(name)) out.push({ name, line, col: braceAt + at + lead + 1, endCol: braceAt + at + lead + name.length + 1 });
    at += part.length + 1;
  }
  return out;
}

/** Labels, references, citations and \bibitem keys in one file, comment- and verbatim-aware. */
export function scanKeys(text) {
  const out = { labels: [], refs: [], cites: [], bibitems: [], external: false };
  let verbatim = 0;
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = stripComment(lines[i]);
    const lineNo = i + 1;
    let skip = verbatim > 0;
    for (const m of line.matchAll(VERBATIM)) { verbatim = Math.max(0, verbatim + (m[1] === 'begin' ? 1 : -1)); skip = true; }
    if (skip) continue;
    if (/\\externaldocument\b|\\externalcitedocument\b|\\zexternaldocument\b/.test(line)) out.external = true;
    for (const m of line.matchAll(RE.label)) out.labels.push(...keysOf(m, lineNo).slice(0, 1));
    for (const m of line.matchAll(RE.ref)) out.refs.push(...keysOf(m, lineNo).map((k) => ({ ...k, cmd: m[1] })));
    for (const m of line.matchAll(RE.cite)) out.cites.push(...keysOf(m, lineNo).filter((k) => k.name !== '*').map((k) => ({ ...k, cmd: m[1] })));
    for (const m of line.matchAll(RE.bibitem)) out.bibitems.push(...keysOf(m, lineNo).slice(0, 1));
  }
  return out;
}

const fileKey = (file) => String(file || '').replace(/\\/g, '/').toLowerCase();

/** Edit distance with swapped neighbours counting as one typo, capped: only close spellings are worth suggesting. */
function distance(a, b, cap = 4) {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  let before = null;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (before && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], before[j - 2] + 1);
      best = Math.min(best, cur[j]);
    }
    if (best > cap) return cap + 1;
    before = prev;
    prev = cur;
  }
  return prev[b.length];
}

export function closestKey(name, candidates) {
  let best = '', score = Infinity;
  const cap = Math.max(1, Math.min(3, Math.floor(name.length / 3)));
  for (const c of candidates) {
    const d = distance(name.toLowerCase(), c.toLowerCase(), cap);
    if (d <= cap && d < score) { best = c; score = d; }
  }
  return best;
}

/** Project-wide view of keys. Files are replaced one at a time as they change. */
export class RefIndex {
  constructor() { this.files = new Map(); this.complete = true; this._totals = null; }

  clear() { this.files.clear(); this.complete = true; this._totals = null; }

  setFile(file, text) {
    this.files.set(fileKey(file), { file, scan: scanKeys(text) });
    this._totals = null;
  }

  has(file) { return this.files.has(fileKey(file)); }

  totals() {
    if (this._totals) return this._totals;
    const labels = new Map(), refs = new Set(), cites = new Set(), bibitems = new Set();
    let external = false;
    for (const { file, scan } of this.files.values()) {
      for (const l of scan.labels) { if (!labels.has(l.name)) labels.set(l.name, []); labels.get(l.name).push({ ...l, file }); }
      for (const r of scan.refs) refs.add(r.name);
      for (const c of scan.cites) cites.add(c.name);
      for (const b of scan.bibitems) bibitems.add(b.name);
      external ||= scan.external;
    }
    this._totals = { labels, refs, cites, bibitems, external };
    return this._totals;
  }

  /**
   * Problems in one file. bibKeys: keys from the project's .bib files.
   * Severities are names ('warning' | 'info' | 'hint'); the editor maps them to Monaco's.
   */
  diagnose(file, bibKeys = new Set(), { unused = true } = {}) {
    const entry = this.files.get(fileKey(file));
    if (!entry) return [];
    const t = this.totals();
    const out = [];
    const known = new Set([...bibKeys, ...t.bibitems]);
    if (this.complete && !t.external) {
      for (const r of entry.scan.refs) {
        if (t.labels.has(r.name)) continue;
        const near = closestKey(r.name, t.labels.keys());
        out.push({ ...r, severity: 'warning', code: 'undefined-ref', suggestion: near,
          message: `未定义的引用 \\${r.cmd}{${r.name}}：项目中没有这个标签${near ? `。是否要写 ${near}？` : ''}` });
      }
    }
    if (known.size) {
      for (const c of entry.scan.cites) {
        if (known.has(c.name)) continue;
        const near = closestKey(c.name, known);
        out.push({ ...c, severity: 'warning', code: 'undefined-cite', suggestion: near,
          message: `文献库中没有条目 ${c.name}${near ? `。是否要写 ${near}？` : ''}` });
      }
    }
    for (const l of entry.scan.labels) {
      const all = t.labels.get(l.name) || [];
      if (all.length > 1) {
        const others = all.filter((o) => !(fileKey(o.file) === fileKey(file) && o.line === l.line && o.col === l.col));
        const where = others.map((o) => `${o.file.split(/[\\/]/).pop()}:${o.line}`).slice(0, 3).join('、');
        out.push({ ...l, severity: 'warning', code: 'duplicate-label', message: `标签 ${l.name} 重复定义，另见 ${where}` });
      } else if (unused && this.complete && !t.refs.has(l.name)) {
        out.push({ ...l, severity: 'hint', code: 'unused-label', message: `标签 ${l.name} 在项目中没有被引用` });
      }
    }
    return out;
  }

  /** The label or reference key at a position, for rename. */
  keyAt(file, line, col) {
    const entry = this.files.get(fileKey(file));
    if (!entry) return null;
    const hit = (k) => k.line === line && col >= k.col && col <= k.endCol;
    const label = entry.scan.labels.find(hit) || entry.scan.refs.find(hit);
    return label ? { name: label.name, line: label.line, col: label.col, endCol: label.endCol } : null;
  }

  /** Every place a label name appears, as \label or as a reference, grouped by file. */
  occurrences(name) {
    const out = [];
    for (const { file, scan } of this.files.values()) {
      const spots = [...scan.labels, ...scan.refs].filter((k) => k.name === name);
      if (spots.length) out.push({ file, spots: spots.map(({ line, col, endCol }) => ({ line, col, endCol })) });
    }
    return out;
  }
}

/** Apply same-line column edits to a text (spots from occurrences()). */
export function replaceSpots(text, spots, replacement) {
  const lines = String(text).split(/(?<=\n)/);
  const byLine = new Map();
  for (const s of spots) { if (!byLine.has(s.line)) byLine.set(s.line, []); byLine.get(s.line).push(s); }
  for (const [line, list] of byLine) {
    let cur = lines[line - 1];
    if (cur === undefined) continue;
    for (const s of list.sort((a, b) => b.col - a.col)) cur = cur.slice(0, s.col - 1) + replacement + cur.slice(s.endCol - 1);
    lines[line - 1] = cur;
  }
  return lines.join('');
}

/** A label name that LaTeX and Folio's scanner will both accept. */
export function validLabelName(name) {
  return /^[^\s{}%#\\,]+$/.test(String(name || ''));
}
