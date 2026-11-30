/**
 * Matrix wizard, after TeXstudio's "Quick Array": rows, columns, brackets and a fill, with a
 * live KaTeX preview. Empty cells become snippet stops, so Tab walks through them after insert.
 */
import katex from 'katex';
import { ctx } from './ctx.js';
import { modal, dialogButton } from './dialogs.js';
import { mathAtOffset } from './live-math.js';
import { escapeHtml, icon, toast } from './util.js';

const BRACKETS = [
  ['pmatrix', '( )  圆括号'],
  ['bmatrix', '[ ]  方括号'],
  ['Bmatrix', '{ }  花括号'],
  ['vmatrix', '| |  行列式'],
  ['Vmatrix', '‖ ‖  范数'],
  ['matrix', '无括号'],
  ['smallmatrix', '小矩阵（行内用）'],
  ['array', 'array（可设对齐、竖线）']
];

const FILLS = [
  ['empty', '空白，插入后按 Tab 逐格填写'],
  ['zero', '全 0'],
  ['identity', '单位矩阵'],
  ['entries', '通项 a_{ij}'],
  ['general', '一般 m×n 矩阵（带省略号）']
];

const WRAPS = [
  ['auto', '自动（公式里只插矩阵，否则用 \\[ \\]）'],
  ['display', '行间 \\[ … \\]'],
  ['equation', 'equation 环境（带编号）'],
  ['inline', '行内 $ … $'],
  ['none', '只插矩阵']
];

const STORE = 'folio.matrixWizard';
const load = () => { try { return JSON.parse(localStorage.getItem(STORE) || '{}'); } catch { return {}; } };

/** The cells, row by row; '' is a cell to fill in. */
function cells({ rows, cols, fill, symbol }) {
  const s = symbol || 'a';
  if (fill === 'general') {
    const r = (i) => (i === rows - 1 ? 'm' : String(i + 1));
    const c = (j) => (j === cols - 1 ? 'n' : String(j + 1));
    const sub = (i, j) => (rows > 9 || cols > 9 || r(i).length > 1 || c(j).length > 1 ? `${s}_{${r(i)},${c(j)}}` : `${s}_{${r(i)}${c(j)}}`);
    return Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_, j) => {
      const lastRow = rows > 2 && i === rows - 2;
      const lastCol = cols > 2 && j === cols - 2;
      if (lastRow && lastCol) return '\\ddots';
      if (lastRow) return '\\vdots';
      if (lastCol) return '\\cdots';
      return sub(i, j);
    }));
  }
  return Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_, j) => {
    if (fill === 'zero') return '0';
    if (fill === 'identity') return i === j ? '1' : '0';
    if (fill === 'entries') return rows > 9 || cols > 9 ? `${s}_{${i + 1},${j + 1}}` : `${s}_{${i + 1}${j + 1}}`;
    return '';
  }));
}

/** The LaTeX, with $1, $2 … in empty cells when `stops` is set, or a visible box for the preview. */
export function matrixTex(opts, { stops = true } = {}) {
  const grid = cells(opts);
  let n = 0;
  const body = grid.map((row) => row.map((cell) => (cell ? cell : stops ? `$${++n}` : '\\square')).join(' & ')).join(' \\\\\n  ');
  const env = opts.bracket;
  if (env === 'array') {
    const spec = (opts.align || 'c').replace(/[^lcr|]/g, '') || 'c';
    const letters = spec.replace(/\|/g, '');
    const cols = letters.length >= opts.cols ? spec : spec + (letters.slice(-1) || 'c').repeat(opts.cols - letters.length);
    return `\\left(\\begin{array}{${cols}}\n  ${body}\n\\end{array}\\right)`;
  }
  return `\\begin{${env}}\n  ${body}\n\\end{${env}}`;
}

function wrap(tex, how, inMath) {
  const mode = how === 'auto' ? (inMath ? 'none' : 'display') : how;
  if (mode === 'display') return `\\[\n${tex}\n\\]`;
  if (mode === 'equation') return `\\begin{equation}\n${tex}\n\\end{equation}`;
  if (mode === 'inline') return `$${tex.replace(/\n\s*/g, ' ')}$`;
  return tex;
}

function cursorInMath() {
  const editor = ctx.editor?.editor;
  const model = editor?.getModel();
  const pos = editor?.getPosition();
  if (!model || !pos) return false;
  try { return !!mathAtOffset(model.getValue(), model.getOffsetAt(pos)); } catch { return false; }
}

export function openMatrixWizard() {
  if (!ctx.editor?.editor?.getModel() || !ctx.state.activePath) { toast({ type: 'warn', title: '请先打开文档' }); return; }
  const inMath = cursorInMath();
  const saved = load();
  const state = { rows: 3, cols: 3, bracket: 'pmatrix', fill: 'empty', symbol: 'a', align: 'ccc', wrap: 'auto', ...saved };
  const options = (list, value) => list.map(([v, label]) => `<option value="${v}" ${v === value ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('');
  const body = `
    <div class="mx-layout">
      <div class="mx-form">
        <div class="row-wrap">
          <div class="field" style="width:90px"><label>行数</label><input class="input" data-k="rows" type="number" min="1" max="12" value="${state.rows}" /></div>
          <div class="field" style="width:90px"><label>列数</label><input class="input" data-k="cols" type="number" min="1" max="12" value="${state.cols}" /></div>
          <div class="field" style="flex:1"><label>括号</label><select class="input" data-k="bracket">${options(BRACKETS, state.bracket)}</select></div>
        </div>
        <div class="row-wrap">
          <div class="field" style="flex:1"><label>填充</label><select class="input" data-k="fill">${options(FILLS, state.fill)}</select></div>
          <div class="field mx-symbol" style="width:90px"><label>元素符号</label><input class="input input-mono" data-k="symbol" value="${escapeHtml(state.symbol)}" spellcheck="false" /></div>
        </div>
        <div class="field mx-align"><label>列对齐（l c r，| 画竖线，如 cc|c 是增广矩阵）</label><input class="input input-mono" data-k="align" value="${escapeHtml(state.align)}" spellcheck="false" /></div>
        <div class="field"><label>放在哪里</label><select class="input" data-k="wrap">${options(WRAPS, state.wrap)}</select>
          <div class="field-hint">${inMath ? '光标在公式里' : '光标不在公式里'}</div></div>
      </div>
      <div class="mx-side">
        <div class="mx-preview" aria-live="polite"></div>
        <pre class="code-block mx-code"></pre>
      </div>
    </div>`;
  modal({
    title: '插入矩阵',
    subtitle: '设好行列和括号，空格子插入后按 Tab 逐个填写',
    iconName: 'matrix',
    width: 760,
    body,
    foot: `${dialogButton('取消')}<span class="spacer"></span><button class="btn btn-primary btn-sm" data-insert>${icon('check')}插入矩阵</button>`,
    onMount: ({ root, close }) => {
      const preview = root.querySelector('.mx-preview');
      const codeBox = root.querySelector('.mx-code');
      const read = () => {
        for (const input of root.querySelectorAll('[data-k]')) {
          const k = input.dataset.k;
          state[k] = input.type === 'number' ? Math.min(12, Math.max(1, Number(input.value) || 1)) : input.value;
        }
        root.querySelector('.mx-symbol').hidden = !['entries', 'general'].includes(state.fill);
        root.querySelector('.mx-align').hidden = state.bracket !== 'array';
      };
      const draw = () => {
        read();
        const shown = matrixTex(state, { stops: false });
        try { preview.innerHTML = katex.renderToString(shown, { displayMode: true, throwOnError: true, strict: 'ignore' }); }
        catch (err) { preview.innerHTML = `<div class="field-hint">${escapeHtml(err.message || '无法预览')}</div>`; }
        codeBox.textContent = wrap(matrixTex(state, { stops: false }).replace(/\\square/g, ' '), state.wrap, inMath);
      };
      root.querySelectorAll('[data-k]').forEach((input) => input.addEventListener('input', draw));
      root.querySelector('[data-insert]').addEventListener('click', () => {
        read();
        try { localStorage.setItem(STORE, JSON.stringify(state)); } catch {}
        close();
        ctx.editor.insertSnippet(wrap(matrixTex(state), state.wrap, inMath));
      });
      draw();
    }
  });
}
