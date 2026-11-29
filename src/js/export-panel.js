/**
 * Sidebar "导出" panel: LaTeX → Word through pandoc. The panel says what the export will use
 * (pandoc, the last build's numbers and bibliography) and fixes what is missing in place.
 */
import { ctx } from './ctx.js';
import { icon, escapeHtml, baseName, toast, timeOfDay } from './util.js';
import { t } from './i18n.js';

const PANDOC_DOWNLOAD = 'https://pandoc.org/installing.html';

let node = null;
let busy = '';       // '' | 'export' | 'install'
let stage = '';
let result = null;   // the last export's result
let unsubscribe = null;

const mac = () => document.documentElement.dataset.platform === 'darwin';

function fact(ok, text, action = '') {
  return `<li class="export-fact ${ok ? 'ok' : 'todo'}">${icon(ok ? 'check' : 'alert')}<span>${text}</span>${action}</li>`;
}

async function draw() {
  if (!node) return;
  const st = await ctx.api.word.status().catch(() => null);
  if (!node) return;
  if (!st?.ok) { node.innerHTML = '<div class="panel-empty">无法读取导出状态</div>'; return; }
  const name = st.rootFile ? baseName(st.rootFile) : '';
  const pandoc = st.pandoc;
  const pandocFact = pandoc?.supported
    ? fact(true, `pandoc ${escapeHtml(pandoc.version)}`)
    : fact(false, pandoc ? `pandoc ${escapeHtml(pandoc.version)} 太旧，需要 3.0 或更新版本` : '需要先安装 pandoc（负责把 LaTeX 转成 Word）',
      st.brew && mac()
        ? `<button class="btn btn-tiny" data-act="install" ${busy ? 'disabled' : ''}>安装</button>`
        : '<button class="btn btn-tiny" data-act="download">下载</button>');
  const builtFact = st.builtAt
    ? fact(true, `编号与参考文献取自 ${escapeHtml(timeOfDay(st.builtAt))} 的编译结果`)
    : fact(false, '还没有编译结果：先编译一次，编号和参考文献才会与 PDF 一致', `<button class="btn btn-tiny" data-act="build" ${busy ? 'disabled' : ''}>编译</button>`);
  const ready = !!(st.rootFile && pandoc?.supported);
  const out = result?.ok ? `
      <div class="export-result">
        <div class="export-result-name">${icon('check')}<span>已导出 ${escapeHtml(baseName(result.output))}</span></div>
        <div class="export-result-actions">
          <button class="btn btn-tiny" data-act="open">打开</button>
          <button class="btn btn-tiny" data-act="reveal">${mac() ? '在访达中显示' : '在文件夹中显示'}</button>
        </div>
        ${result.warnings?.length ? `<details class="export-warnings"><summary>${result.warnings.length} 条提示</summary><ul>${result.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul></details>` : ''}
      </div>` : '';
  node.innerHTML = `
    <div class="export-panel">
      <section class="export-card">
        <div class="export-card-head">
          <span class="export-card-mark">W</span>
          <div class="export-card-text">
            <div class="export-card-title">Word 文档</div>
            <div class="export-card-sub">${name ? `${escapeHtml(name)} → ${escapeHtml(name.replace(/\.[^.]+$/, ''))}.docx` : '打开项目后可导出'}</div>
          </div>
        </div>
        <ul class="export-facts">
          ${fact(true, '公式转为可在 Word 里编辑的公式')}
          ${builtFact}
          ${pandocFact}
        </ul>
        <button class="btn btn-primary export-go" data-act="export" ${ready && !busy ? '' : 'disabled'}>
          ${busy === 'export' ? `${icon('loader', 'spin')}<span>${escapeHtml(stage || '正在导出')}…</span>` : `${icon('download')}<span>导出 Word</span>`}
        </button>
        ${busy === 'install' ? `<div class="export-stage">${icon('loader', 'spin')}<span>${escapeHtml(stage || '正在安装 pandoc')}</span></div>` : ''}
        ${out}
      </section>
      <p class="export-note">TikZ 图和 PDF 图片会转成图片放进 Word；表格用三线表，正文按论文格式排版。</p>
    </div>`;
}

async function exportWord() {
  const st = await ctx.api.word.status();
  if (!st?.rootFile) return;
  if (!(await ctx.app.saveAll())) { toast({ type: 'error', title: '有文件没能保存，已取消导出' }); return; }
  const pick = await ctx.api.dialog.saveFile({ title: '导出 Word', defaultPath: st.output, filters: [{ name: 'Word 文档', extensions: ['docx'] }] });
  if (!pick?.ok || !pick.path) return;
  busy = 'export'; stage = ''; result = null;
  await draw();
  try {
    result = await ctx.api.word.export({ output: pick.path });
  } finally {
    busy = '';
  }
  if (result?.ok) {
    const notes = [result.numbered ? '' : '还没有编译结果，编号未与 PDF 对齐', result.tikzFailed ? `${result.tikzFailed} 张 TikZ 图没能渲染` : ''];
    toast({ type: result.tikzFailed ? 'warn' : 'success', title: `已导出 ${baseName(result.output)}`, body: notes.filter(Boolean).map(t).join(' · ') });
  } else {
    toast({ type: 'error', title: '导出 Word 失败', body: result?.error || '', timeout: 9000 });
  }
  await draw();
}

async function installPandoc() {
  busy = 'install'; stage = '';
  await draw();
  let res;
  try { res = await ctx.api.word.installPandoc(); } finally { busy = ''; }
  toast(res?.ok ? { type: 'success', title: 'pandoc 已安装' } : { type: 'error', title: 'pandoc 没能安装', body: res?.error || '', timeout: 9000 });
  await draw();
}

function onClick(e) {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  if (act === 'export') void exportWord();
  else if (act === 'install') void installPandoc();
  else if (act === 'download') ctx.api.openExternal(PANDOC_DOWNLOAD);
  else if (act === 'build') ctx.cmd('build.run');
  else if (act === 'open' && result?.output) ctx.api.openPath(result.output);
  else if (act === 'reveal' && result?.output) ctx.api.showItemInFolder(result.output);
}

/** Draws the panel into `el` and keeps it current while it is shown. */
export function renderExportPanel(el) {
  if (node !== el) {
    node = el;
    node.addEventListener('click', onClick);
    unsubscribe?.();
    unsubscribe = ctx.api.word.onProgress((text) => {
      stage = String(text || '');
      const label = node?.querySelector(busy === 'install' ? '.export-stage span' : '.export-go span');
      if (label) label.textContent = busy === 'install' ? stage : `${stage}…`;
    });
    ctx.on('build:state', ({ state }) => { if (state !== 'running' && node?.classList.contains('active')) void draw(); });
    ctx.on('project:changed', () => { result = null; });
  }
  return draw();
}
