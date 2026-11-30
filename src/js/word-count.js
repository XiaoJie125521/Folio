/**
 * The 字数统计 dialog, after TeXstudio's text statistics: the selection, the open file or the
 * whole document (root plus its \input files), with totals and a per-section breakdown.
 */
import { ctx } from './ctx.js';
import { modal } from './dialogs.js';
import { countTex } from './tex-count.js';
import { baseName, copyText, escapeHtml, icon, toast } from './util.js';

const fmt = (n) => Number(n || 0).toLocaleString('zh-CN');

async function source(scope) {
  const editor = ctx.editor?.editor;
  const model = editor?.getModel();
  if (scope === 'selection') {
    const sel = editor?.getSelection();
    return { text: sel && !sel.isEmpty() ? model.getValueInRange(sel) : '', whole: false, name: '选中部分' };
  }
  if (scope === 'file') {
    const text = model?.getValue() || '';
    return { text, whole: /\\begin\s*\{document\}/.test(text), name: baseName(ctx.state.activePath || '') };
  }
  const res = await ctx.api.tex.flatten();
  if (!res?.ok) return { error: res?.error || '读不到主文档' };
  return { text: res.text, whole: true, name: `${baseName(res.rootFile)} 及其引入的文件` };
}

function tiles(r) {
  const tile = (value, label, strong = false) => `<div class="wc-tile${strong ? ' is-main' : ''}"><div class="wc-num">${fmt(value)}</div><div class="wc-label">${label}</div></div>`;
  return `<div class="wc-tiles">
    ${tile(r.total, '合计（汉字 + 英文词）', true)}
    ${tile(r.cjk, '汉字')}
    ${tile(r.words, '英文单词')}
    ${tile(r.chars, '字符（不计空格）')}
    ${tile(r.inlineMath, '行内公式')}
    ${tile(r.displayMath, '行间公式')}
    ${tile(r.figures, '图')}
    ${tile(r.tables, '表')}
  </div>`;
}

function sectionTable(r) {
  const rows = r.sections.filter((s) => s.level || s.cjk || s.words);
  if (rows.length < 2) return '';
  const indent = { part: 0, chapter: 0, section: 0, subsection: 1, subsubsection: 2, paragraph: 3, subparagraph: 3 };
  return `<table class="wc-table"><thead><tr><th>章节</th><th>汉字</th><th>英文词</th><th>公式</th></tr></thead><tbody>
    ${rows.map((s) => `<tr><td style="padding-left:${8 + (indent[s.level] || 0) * 14}px">${escapeHtml(s.title)}</td><td>${fmt(s.cjk)}</td><td>${fmt(s.words)}</td><td>${fmt(s.math)}</td></tr>`).join('')}
  </tbody></table>`;
}

function summary(name, r) {
  return [`${name}`, `合计 ${r.total}（汉字 ${r.cjk}，英文词 ${r.words}）`, `字符（不计空格）${r.chars}`, `行内公式 ${r.inlineMath}，行间公式 ${r.displayMath}，图 ${r.figures}，表 ${r.tables}`,
    ...r.sections.filter((s) => s.level).map((s) => `  ${s.title}：汉字 ${s.cjk}，英文词 ${s.words}`)].join('\n');
}

export function openWordCount() {
  const editor = ctx.editor?.editor;
  const hasSelection = !!editor?.getSelection() && !editor.getSelection().isEmpty();
  const hasRoot = !!ctx.state.project?.rootFile;
  const isTex = /\.(tex|ltx)$/i.test(ctx.state.activePath || '');
  if (!isTex && !hasRoot) { toast({ type: 'warn', title: '先打开一个 .tex 文件' }); return; }
  const scopes = [
    hasSelection && ['selection', '选中部分'],
    isTex && ['file', '当前文件'],
    hasRoot && ['document', '整篇文档']
  ].filter(Boolean);
  let scope = hasSelection ? 'selection' : hasRoot ? 'document' : 'file';
  let last = null;
  modal({
    title: '字数统计',
    subtitle: '只算读者读到的正文：注释、导言区、命令、标签与引用不计；公式单独计数',
    iconName: 'type',
    width: 620,
    body: `<div class="wc">
      <div class="structure-tabs wc-scopes" role="tablist">${scopes.map(([id, label]) => `<button type="button" role="tab" data-scope="${id}" aria-selected="${id === scope}" class="${id === scope ? 'active' : ''}">${label}</button>`).join('')}</div>
      <div class="wc-body"></div>
    </div>`,
    foot: `<span class="field-hint wc-name"></span><span class="spacer"></span><button class="btn btn-sm" data-copy>${icon('copy')}复制统计</button>`,
    onMount: ({ root }) => {
      const out = root.querySelector('.wc-body');
      const name = root.querySelector('.wc-name');
      const draw = async () => {
        for (const b of root.querySelectorAll('[data-scope]')) { const on = b.dataset.scope === scope; b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on)); }
        out.innerHTML = `<div class="wc-wait">${icon('loader', 'spin')}<span>正在统计…</span></div>`;
        const src = await source(scope);
        if (src.error) { out.innerHTML = `<div class="panel-empty">${escapeHtml(src.error)}</div>`; return; }
        const r = countTex(src.text, { whole: src.whole });
        last = { name: src.name, r };
        name.textContent = scope === 'document' ? `${src.name} · 按已保存的内容` : src.name;
        out.innerHTML = tiles(r) + sectionTable(r);
      };
      root.querySelector('.wc-scopes').addEventListener('click', (e) => {
        const b = e.target.closest('[data-scope]');
        if (!b || b.dataset.scope === scope) return;
        scope = b.dataset.scope;
        void draw();
      });
      root.querySelector('[data-copy]').addEventListener('click', async () => {
        if (!last) return;
        await copyText(summary(last.name, last.r));
        toast({ type: 'success', title: '统计已复制', timeout: 1500 });
      });
      void draw();
    }
  });
}
