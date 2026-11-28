/**
 * Column and row operations on LaTeX tables and matrices: insert, delete and move a column,
 * add a row, and line up the & separators. Pure text in, one replacement edit out.
 *
 * Understands tabular, tabular*, tabularx, tabulary, longtable, array, tblr and the amsmath
 * matrix environments; \multicolumn spans; rules (\toprule, \hline, \cmidrule…) between rows;
 * and the column spec, including >{…}, <{…}, @{…}, | and *{n}{…}.
 *
 * Every operation returns { start, end, text, cell: { row, col }, message } or { error }.
 * `cell` is where the caret belongs afterwards; find it with cellOffset().
 */

/** Environments with a column spec, and which mandatory argument holds it. */
const SPEC_ENVS = { 'tabular': 1, 'tabular*': 2, 'tabularx': 2, 'tabulary': 2, 'xltabular': 2, 'longtable': 1, 'longtable*': 1, 'array': 1, 'tblr': 1, 'longtblr': 1, 'talltblr': 1 };
const MATRIX_ENVS = new Set(['matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'smallmatrix', 'matrix*', 'pmatrix*', 'bmatrix*', 'cases', 'aligned', 'alignedat']);
const ROW_COMMAND = /^\s*(?:\\(?:toprule|midrule|bottomrule|hline|cline|cmidrule|addlinespace|specialrule|morecmidrules|hhline|rowcolor|noalign|endhead|endfirsthead|endfoot|endlastfoot|hdashline|Xhline|SetRow|SetHline)\b\*?(?:\([^)]*\))?(?:\[[^\]]*\])?(?:\{(?:[^{}]|\{[^{}]*\})*\})*|%[^\n]*(?:\n|$))/;

/** Blank out comments and verbatim so their & and \\ do not count; offsets stay the same. */
function mask(text) {
  return text.replace(/\\begin\{(verbatim\*?|Verbatim|lstlisting|minted)\}[\s\S]*?\\end\{\1\}|\\verb\*?([^a-zA-Z\s])[\s\S]*?\2|(?<!\\)(?:\\\\)*%[^\n]*/g,
    (v) => v.replace(/[^\n]/g, ' '));
}

/** Index just past the {…} group that opens at i, or -1. */
function groupEnd(text, i) {
  let depth = 0;
  for (; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue; }
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

const skipSpaces = (text, i) => { while (i < text.length && /\s/.test(text[i])) i++; return i; };

/** The innermost table-like environment around offset, parsed into spec and rows. */
export function tableAt(text, offset) {
  const clean = mask(text);
  const re = /\\(begin|end)\{([^}]+)\}/g;
  const stack = [];
  let best = null, m;
  while ((m = re.exec(clean))) {
    const name = m[2];
    if (m[1] === 'begin') { stack.push({ name, start: m.index, after: re.lastIndex }); continue; }
    const k = stack.map((s) => s.name).lastIndexOf(name);
    if (k < 0) continue;
    const open = stack[k];
    stack.length = k;
    if ((name in SPEC_ENVS || MATRIX_ENVS.has(name)) && offset >= open.after && offset <= m.index && (!best || open.start > best.start)) {
      best = { env: name, start: open.start, after: open.after, endTag: m.index };
    }
  }
  if (!best) return null;
  let i = best.after, specRange = null;
  if (best.env === 'alignedat') { i = skipSpaces(clean, i); if (clean[i] === '{') i = groupEnd(clean, i); }
  const args = SPEC_ENVS[best.env] || 0;
  for (let n = 1; n <= args; n++) {
    i = skipSpaces(clean, i);
    if (clean[i] === '[') { const close = clean.indexOf(']', i); if (close < 0) return null; i = skipSpaces(clean, close + 1); }
    if (clean[i] !== '{') return null;
    const close = groupEnd(clean, i);
    if (close < 0) return null;
    if (n === args) specRange = [i + 1, close - 1];
    i = close;
  }
  if (specRange && /tblr$/.test(best.env) && text.slice(...specRange).includes('=')) {
    // tabularray key-value form: edit the colspec={…} part, or leave the spec alone.
    const cm = text.slice(...specRange).match(/colspec\s*=\s*\{/);
    const open = cm ? specRange[0] + cm.index + cm[0].length - 1 : -1;
    const close = open >= 0 ? groupEnd(text, open) : -1;
    specRange = close > 0 ? [open + 1, close - 1] : null;
  }
  return { ...best, specRange, body: [i, best.endTag], rows: parseRows(text, clean, i, best.endTag) };
}

/** Split a table body into rows; each row records its cells' positions. */
function parseRows(text, clean, from, to) {
  const rows = [];
  let rowStart = from, braces = 0, envs = 0, seps = [];
  for (let i = from; i < to; i++) {
    const c = clean[i];
    if (c === '\\') {
      const env = /^\\(begin|end)\{[^}]*\}/.exec(clean.slice(i, i + 80));
      if (env) { envs += env[1] === 'begin' ? 1 : -1; i += env[0].length - 1; continue; }
      if (clean[i + 1] === '\\' && braces === 0 && envs === 0) {
        let j = i + 2;
        if (clean[j] === '*') j++;
        const k = skipSpaces(clean, j);
        if (clean[k] === '[') { const close = clean.indexOf(']', k); if (close > 0) j = close + 1; }
        rows.push(makeRow(text, rowStart, i, j, seps));
        rowStart = j; seps = [];
        i = j - 1;
        continue;
      }
      i++;
      continue;
    }
    if (c === '{') braces++;
    else if (c === '}') braces--;
    else if (c === '&' && braces === 0 && envs === 0) seps.push(i);
  }
  rows.push(makeRow(text, rowStart, to, to, seps));
  return rows;
}

/** A row: leading whitespace and rules (prefix), cells, trailing whitespace (suffix), \\ (terminator). */
function makeRow(text, start, end, termEnd, seps) {
  let p = start;
  for (let m; (m = ROW_COMMAND.exec(text.slice(p, end))) && m[0].length;) p += m[0].length;
  p = skipSpaces(text, p);
  if (p > end) p = end;
  let q = end;
  while (q > p && /\s/.test(text[q - 1])) q--;
  const bounds = [p, ...seps.filter((s) => s >= p).map((s) => s + 1)];
  const ends = [...seps.filter((s) => s >= p), q];
  const cells = bounds.map((s, k) => {
    const raw = text.slice(s, ends[k]);
    const mc = raw.match(/^\s*\\multicolumn\s*\{\s*(\d+)\s*\}/);
    return { start: s, end: ends[k], raw, span: mc ? Number(mc[1]) : 1 };
  });
  const content = text.slice(p, q);
  const data = content.length > 0 && !/^\\caption\b/.test(content);
  return { start, prefixEnd: p, cellsEnd: q, end, termEnd, suffix: text.slice(q, end), terminator: text.slice(end, termEnd), data, cells };
}

/** Split a column spec into columns (carrying their >{…}/<{…} decorations) and separators. */
export function parseSpec(spec) {
  const items = [];
  let pre = '';
  const groupsFrom = (j) => {
    while (spec[j] === '{' || spec[j] === '[') {
      const close = spec[j] === '{' ? groupEnd(spec, j) : spec.indexOf(']', j) + 1;
      if (close <= 0) return spec.length;
      j = close;
    }
    return j;
  };
  for (let i = 0; i < spec.length;) {
    const c = spec[i];
    if (/\s/.test(c)) { i++; continue; }
    if ((c === '@' || c === '!') && spec[i + 1] === '{') { const j = groupEnd(spec, i + 1); items.push({ sep: true, text: spec.slice(i, j) }); i = j; continue; }
    if (c === '>' && spec[i + 1] === '{') { const j = groupEnd(spec, i + 1); pre += spec.slice(i, j); i = j; continue; }
    if (c === '<' && spec[i + 1] === '{') {
      const j = groupEnd(spec, i + 1);
      const last = items.filter((it) => !it.sep).pop();
      if (last) last.text += spec.slice(i, j);
      i = j; continue;
    }
    if (c === '*' && spec[i + 1] === '{') {
      const a = groupEnd(spec, i + 1), b = groupEnd(spec, a);
      const n = Math.max(1, Number(spec.slice(i + 2, a - 1)) || 1);
      const inner = parseSpec(spec.slice(a + 1, b - 1));
      for (let k = 0; k < n; k++) items.push(...inner.map((it) => ({ ...it })));
      i = b; continue;
    }
    if (/[A-Za-z]/.test(c)) { const j = groupsFrom(i + 1); items.push({ sep: false, text: pre + spec.slice(i, j) }); pre = ''; i = j; continue; }
    items.push({ sep: true, text: c });
    i++;
  }
  return items;
}

const specText = (items) => items.map((it) => it.text).join('');
const columnsOf = (items) => items.filter((it) => !it.sep);
const rowWidth = (row) => row.cells.reduce((s, c) => s + c.span, 0);

/** Row and column of the cell holding offset, counting \multicolumn spans. */
export function cursorCell(table, offset) {
  let rowIndex = table.rows.findIndex((r) => r.data && offset >= r.start && offset <= r.termEnd);
  if (rowIndex < 0) return null;
  let col = 0;
  for (const cell of table.rows[rowIndex].cells) {
    if (offset <= cell.end) return { row: rowIndex, col, span: cell.span };
    col += cell.span;
  }
  return { row: rowIndex, col: Math.max(0, col - 1), span: 1 };
}

/** Offset of the start of a cell's content, for placing the caret after an edit. */
export function cellOffset(text, near, row, col) {
  const table = tableAt(text, near);
  const r = table?.rows[row];
  if (!r) return near;
  let c = 0;
  for (const cell of r.cells) {
    if (col < c + cell.span) return cell.start + (cell.raw.length - cell.raw.trimStart().length);
    c += cell.span;
  }
  return r.cellsEnd;
}

function columnCount(table, text) {
  let n = 0;
  for (const r of table.rows) if (r.data) n = Math.max(n, rowWidth(r));
  if (table.specRange) n = Math.max(n, columnsOf(parseSpec(text.slice(...table.specRange))).length);
  return n;
}

/** One edit covering spec and body; rowsOut[r] replaces row r's cells and suffix. */
function rebuild(text, table, rowsOut, spec) {
  const from = table.specRange ? table.specRange[0] : table.body[0];
  let out = spec !== undefined && table.specRange ? spec + text.slice(table.specRange[1], table.body[0]) : text.slice(from, table.body[0]);
  table.rows.forEach((row, r) => { out += text.slice(row.start, row.prefixEnd) + rowsOut[r] + row.terminator; });
  return { start: from, end: table.body[1], text: out };
}

/** After cells were added or removed: one space either side of every &; the row's indent stays in its prefix. */
function tidy(raws) {
  const last = raws.length - 1;
  return raws.map((r, k) => {
    if (!r.trim()) return k === last ? '' : ' ';
    if (k === 0) r = r.trimStart();
    else if (!/^\s/.test(r)) r = ' ' + r;
    if (k < last && !/\s$/.test(r)) r += ' ';
    return r;
  });
}
const joined = (row, raws) => raws.join('&') + row.suffix;

function withTable(text, offset, fn) {
  const table = tableAt(text, offset);
  if (!table) return { error: '光标不在表格或矩阵里' };
  const at = cursorCell(table, offset);
  if (!at) return { error: '把光标放到表格的某一行里' };
  return fn(table, at);
}

const bumpSpan = (raw, by) => raw.replace(/\\multicolumn\s*\{\s*(\d+)\s*\}/, (_, n) => `\\multicolumn{${Math.max(1, Number(n) + by)}}`);
/** A new column copies its neighbour's type, without >{…}/<{…} decorations. */
const plainColumn = (t) => t.replace(/^(?:>\{(?:[^{}]|\{[^{}]*\})*\})+/, '').replace(/(?:<\{(?:[^{}]|\{[^{}]*\})*\})+$/, '') || 'c';

/** Insert an empty column to the left or right of the caret's column. */
export function insertColumn(text, offset, side = 'right') {
  return withTable(text, offset, (table, at) => {
    const target = side === 'left' ? at.col : at.col + at.span;
    const rowsOut = table.rows.map((row) => {
      const raws = row.cells.map((c) => c.raw);
      if (!row.data) return joined(row, raws);
      let col = 0;
      for (let k = 0; k < row.cells.length; k++) {
        const span = row.cells[k].span;
        if (col === target) { raws.splice(k, 0, ''); return joined(row, tidy(raws)); }
        if (target > col && target < col + span) { raws[k] = bumpSpan(raws[k], 1); return joined(row, raws); }
        col += span;
      }
      if (col === target) raws.push('');
      return joined(row, tidy(raws));
    });
    let spec;
    if (table.specRange) {
      const items = parseSpec(text.slice(...table.specRange));
      const cols = columnsOf(items);
      const near = cols[Math.min(at.col, cols.length - 1)];
      const fresh = { sep: false, text: near ? plainColumn(near.text) : 'c' };
      const anchor = side === 'left' ? cols[target] : cols[target - 1];
      items.splice(anchor ? items.indexOf(anchor) + (side === 'left' ? 0 : 1) : items.length, 0, fresh);
      spec = specText(items);
    }
    return { ...rebuild(text, table, rowsOut, spec), cell: { row: at.row, col: target }, message: `已在第 ${at.col + 1} 列${side === 'left' ? '左' : '右'}侧插入一列` };
  });
}

/** Delete the caret's column; a \multicolumn over it shrinks by one instead. */
export function deleteColumn(text, offset) {
  return withTable(text, offset, (table, at) => {
    const total = columnCount(table, text);
    if (total <= 1) return { error: '表格只剩一列' };
    const target = at.col;
    const rowsOut = table.rows.map((row) => {
      const raws = row.cells.map((c) => c.raw);
      if (!row.data) return joined(row, raws);
      let col = 0;
      for (let k = 0; k < row.cells.length; k++) {
        const span = row.cells[k].span;
        if (target >= col && target < col + span) {
          if (span > 1) raws[k] = bumpSpan(raws[k], -1); else raws.splice(k, 1);
          return joined(row, tidy(raws));
        }
        col += span;
      }
      return joined(row, raws);
    });
    let spec;
    if (table.specRange) {
      const items = parseSpec(text.slice(...table.specRange));
      const victim = columnsOf(items)[target];
      if (victim) items.splice(items.indexOf(victim), 1);
      spec = specText(items);
    }
    return { ...rebuild(text, table, rowsOut, spec), cell: { row: at.row, col: Math.min(target, total - 2) }, message: `已删除第 ${target + 1} 列` };
  });
}

/** Swap the caret's column with its left (-1) or right (+1) neighbour. */
export function moveColumn(text, offset, dir) {
  return withTable(text, offset, (table, at) => {
    const a = dir < 0 ? at.col - 1 : at.col, b = a + 1;
    if (a < 0) return { error: '已经是第一列' };
    if (b >= columnCount(table, text)) return { error: '已经是最后一列' };
    const rowsOut = [];
    for (const row of table.rows) {
      const raws = row.cells.map((c) => c.raw);
      if (!row.data) { rowsOut.push(joined(row, raws)); continue; }
      const starts = [];
      let col = 0;
      for (const cell of row.cells) { starts.push(col); col += cell.span; }
      const ka = starts.indexOf(a), kb = starts.indexOf(b);
      if (ka < 0 || kb < 0 || row.cells[ka].span !== 1 || row.cells[kb].span !== 1) {
        if (b < col) return { error: '有 \\multicolumn 跨过这两列，不能交换' };
        rowsOut.push(joined(row, raws)); continue;
      }
      const split = (raw) => raw.match(/^(\s*)([\s\S]*?)(\s*)$/);
      const [, la, ca, ta] = split(raws[ka]), [, lb, cb, tb] = split(raws[kb]);
      raws[ka] = la + cb + ta;
      raws[kb] = lb + ca + tb;
      // An empty cell has no padding of its own to keep; re-space the row so every & has one space each side.
      rowsOut.push(joined(row, ca.trim() && cb.trim() ? raws : tidy(raws)));
    }
    let spec;
    if (table.specRange) {
      const items = parseSpec(text.slice(...table.specRange));
      const cols = columnsOf(items);
      if (cols[a] && cols[b]) { const ia = items.indexOf(cols[a]), ib = items.indexOf(cols[b]); [items[ia], items[ib]] = [items[ib], items[ia]]; }
      spec = specText(items);
    }
    return { ...rebuild(text, table, rowsOut, spec), cell: { row: at.row, col: dir < 0 ? a : b }, message: `第 ${at.col + 1} 列已${dir < 0 ? '左' : '右'}移` };
  });
}

/** An empty row below the caret's row, with as many cells as the table has columns. */
export function insertRow(text, offset) {
  return withTable(text, offset, (table, at) => {
    const row = table.rows[at.row];
    const lineStart = text.lastIndexOf('\n', row.prefixEnd - 1) + 1;
    const indent = text.slice(lineStart, row.prefixEnd).match(/^[ \t]*/)[0];
    const blank = Array(Math.max(0, columnCount(table, text) - 1)).fill('&').join(' ');
    const closesRow = row.terminator.startsWith('\\\\');
    // The last row of a matrix has no \\; the new row takes over that role.
    const insert = closesRow ? '\n' + indent + blank + ' \\\\' : ' \\\\\n' + indent + blank;
    const at0 = closesRow ? row.termEnd : row.cellsEnd;
    return { start: at0, end: at0, text: insert, cell: { row: at.row + 1, col: 0 }, message: '已在下方插入一行' };
  });
}

/** Pad cells so the & separators line up (CJK characters count as two columns). */
export function alignTable(text, offset) {
  const table = tableAt(text, offset);
  if (!table) return { error: '光标不在表格或矩阵里' };
  const at = cursorCell(table, offset) || { row: 0, col: 0 };
  const width = (s) => [...s].reduce((w, ch) => w + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1), 0);
  const plain = new Set(table.rows.filter((r) => r.data && r.cells.every((c) => c.span === 1 && !c.raw.includes('\n'))));
  const widths = [];
  for (const r of plain) r.cells.forEach((c, k) => { widths[k] = Math.max(widths[k] || 0, width(c.raw.trim())); });
  const rowsOut = table.rows.map((row) => {
    if (!row.data) return joined(row, row.cells.map((c) => c.raw));
    const cores = row.cells.map((c) => c.raw.trim());
    const tail = row.terminator ? ' ' : row.suffix;
    if (!plain.has(row)) return cores.join(' & ') + tail;
    const padded = cores.map((core, k) => (k === cores.length - 1 && !row.terminator ? core : core + ' '.repeat(Math.max(0, (widths[k] || 0) - width(core)))));
    return padded.join(' & ') + tail;
  });
  return { ...rebuild(text, table, rowsOut, undefined), cell: at, message: '已对齐表格各列' };
}
