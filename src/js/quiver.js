/**
 * Commutative diagrams with quiver (vendored in public/quiver, MIT; see FOLIO-PATCHES.md there).
 * quiver runs in an iframe; Folio inserts its tikz-cd export, adds the packages it needs, and
 * re-opens a diagram from the `% https://q.uiver.app/#q=…` line quiver writes above it.
 */
import { ctx } from './ctx.js';
import { toast } from './util.js';

const QUIVER_URL = 'https://q.uiver.app/';
const QUIVER_VERSION = '1.7.0';

/** Comments and verbatim-free masking: comment text becomes spaces (offsets are kept). */
function maskComments(text) {
  return text.replace(/(^|[^\\])(%.*)$/gm, (_, pre, c) => pre + ' '.repeat(c.length));
}

/**
 * The tikz-cd diagram around `offset`: { start, end, q, code }. The range takes in a quiver link
 * comment directly above it and a surrounding \[ … \]. null when the offset is not in a diagram.
 */
export function findDiagram(text, offset) {
  const masked = maskComments(text);
  const re = /\\begin\{tikzcd\}[\s\S]*?\\end\{tikzcd\}/g;
  let m;
  while ((m = re.exec(masked))) {
    let start = m.index, end = m.index + m[0].length;
    const code = text.slice(start, end);
    const before = text.slice(0, start);
    const open = /\\\[\s*$/.exec(before);
    if (open) {
      const close = /^\s*\\\]/.exec(text.slice(end));
      if (close) { start = open.index; end += close[0].length; }
    }
    let q = '';
    const above = /(^|\n)([ \t]*%[^\n]*#q=([A-Za-z0-9+/=_-]+)[^\n]*)\n[ \t]*$/.exec(text.slice(0, start));
    if (above) { q = above[3]; start = above.index + above[1].length; }
    if (offset >= start && offset <= end) return { start, end, q, code };
    if (start > offset) break;
  }
  return null;
}

/** quiver's export names its own page in the link; point it at the public site instead. */
export function publicLink(data) {
  return String(data).replace(/^%\s*\S*?#q=/, `% ${QUIVER_URL}#q=`);
}

/** Packages a tikz-cd export needs, from quiver's metadata.dependencies keys ("quiver 1.6.0", "tikz-nfold"). */
export function packagesFor(dependencies = []) {
  const names = [...dependencies].map((d) => String(d).split(/\s+/)[0]);
  const pkgs = names.includes('quiver') ? ['quiver'] : ['tikz-cd'];
  for (const n of names) if (n && n !== 'quiver' && !pkgs.includes(n)) pkgs.push(n);
  return pkgs;
}

/** An edit adding the missing \usepackage lines before \begin{document}, or null. quiver loads tikz-cd itself. */
export function packageEdit(text, pkgs) {
  const masked = maskComments(text);
  const begin = masked.search(/\\begin\s*\{document\}/);
  if (begin < 0) return null;
  const loaded = new Set();
  for (const m of masked.slice(0, begin).matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)) {
    for (const p of m[1].split(',')) loaded.add(p.trim());
  }
  if (loaded.has('quiver')) loaded.add('tikz-cd');
  const missing = pkgs.filter((p) => !loaded.has(p));
  if (!missing.length) return null;
  const at = text.lastIndexOf('\n', begin - 1) + 1;
  return { start: at, end: at, text: missing.map((p) => `\\usepackage{${p}}\n`).join(''), packages: missing };
}

export function createQuiver(monaco) {
  const editor = () => ctx.editor.editor;
  const isTex = (p) => /\.(tex|ltx)$/i.test(p || '');

  /** quiver keeps its settings in local storage (same origin): match Folio's theme, skip its welcome pane. */
  function prepareSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem('quiver-settings') || '{}') || {};
      saved['quiver.theme'] = ctx.state.theme === 'dark' ? 'dark' : 'light';
      localStorage.setItem('quiver-settings', JSON.stringify(saved));
      if (!localStorage.getItem('quiver-version-previous-use')) localStorage.setItem('quiver-version-previous-use', QUIVER_VERSION);
    } catch {}
  }

  /** Wait for quiver inside the iframe to finish starting. */
  async function quiverIn(frame, timeout = 15000) {
    const t0 = Date.now();
    for (;;) {
      const ui = frame.contentWindow?.quiverUI;
      if (ui?.quiver && frame.contentWindow.document.readyState === 'complete') return ui;
      if (Date.now() - t0 > timeout) throw new Error('quiver 没有加载');
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  async function addPackages(pkgs, path) {
    const docText = ctx.editor.model.getValue();
    const here = /\\begin\s*\{document\}/.test(maskComments(docText));
    const target = here ? path : ctx.state.project.rootFile;
    if (!target) return [];
    const open = ctx.state.docs.get(target)?.model;
    const text = open ? open.getValue() : (await ctx.api.fs.read(target).catch(() => null))?.text;
    if (typeof text !== 'string') return [];
    const edit = packageEdit(text, pkgs);
    if (edit) {
      if (open) open.pushEditOperations([], [{ range: monaco.Range.fromPositions(open.getPositionAt(edit.start), open.getPositionAt(edit.end)), text: edit.text }], () => null);
      else await ctx.api.fs.write(target, text.slice(0, edit.start) + edit.text + text.slice(edit.end));
    }
    // quiver.sty is not part of TeX distributions: put a copy next to the main document.
    if (pkgs.includes('quiver')) {
      const dir = target.replace(/[\\/][^\\/]+$/, '');
      const sty = `${dir}/quiver.sty`;
      const exists = await ctx.api.fs.stat(sty).catch(() => null);
      if (!exists?.ok) {
        const body = await fetch('quiver/quiver.sty').then((r) => r.text());
        await ctx.api.fs.write(sty, body);
        return [...(edit?.packages || []), 'quiver.sty（已复制到项目）'];
      }
    }
    return edit?.packages || [];
  }

  /** Open quiver for the diagram at the cursor, or a new one. */
  function open() {
    const path = ctx.state.activePath;
    const model = ctx.editor.model;
    if (!model || !isTex(path)) return toast({ type: 'info', title: '先打开一个 .tex 文件', body: '交换图以 tikz-cd 代码插入 LaTeX 文档' });
    const pos = editor().getPosition();
    const found = findDiagram(model.getValue(), model.getOffsetAt(pos));
    const versionAtOpen = model.getAlternativeVersionId();
    prepareSettings();
    const src = `quiver/index.html${found?.q ? `#q=${found.q}` : ''}`;
    const dlg = ctx.dialogs.modal({
      title: found ? '编辑交换图' : '画交换图', subtitle: 'quiver · 导出为 tikz-cd', iconName: 'branch', width: 1180, height: '84vh', className: 'quiver-modal',
      body: `<iframe class="quiver-frame" title="quiver" src="${src}"></iframe>`,
      foot: `<span class="quiver-hint">双击画布添加对象，从对象边缘拖出箭头；选中后可改标签和样式</span><span class="spacer"></span><button class="btn" data-q="cancel">取消</button><button class="btn btn-primary" data-q="insert">${found ? '更新到文档' : '插入到文档'}</button>`
    });
    if (!dlg) return;
    const frame = dlg.root.querySelector('.quiver-frame');
    // A tikz-cd block without a quiver link: read it with quiver's tikz-cd importer.
    if (found && !found.q) {
      quiverIn(frame).then((ui) => {
        const { diagnostics } = ui.quiver.import(ui, 'tikz-cd', found.code, ui.settings);
        if (diagnostics?.length) toast({ type: 'warn', title: 'quiver 没能完整读取这段 tikz-cd', body: diagnostics.slice(0, 2).map((d) => d.message || String(d)).join('；'), timeout: 6000 });
      }).catch((err) => toast({ type: 'error', title: '无法打开 quiver', body: err.message }));
    }
    dlg.root.querySelector('[data-q="cancel"]').addEventListener('click', () => dlg.close());
    dlg.root.querySelector('[data-q="insert"]').addEventListener('click', async () => {
      let ui;
      try { ui = await quiverIn(frame, 3000); } catch (err) { return toast({ type: 'error', title: '无法读取图表', body: err.message }); }
      if (ui.quiver.is_empty()) return toast({ type: 'info', title: '图表是空的', body: '先在画布上双击添加对象' });
      const { data, metadata } = ui.quiver.export('tikz-cd', ui.settings, ui.options(), ui.definitions());
      const code = publicLink(data);
      if (model.isDisposed?.() || ctx.editor.model !== model) return toast({ type: 'warn', title: '原文件已关闭，没有写入' });
      const text = model.getValue();
      let range, insert = code;
      if (found) {
        // Re-locate the diagram: the text may have changed while quiver was open.
        const again = model.getAlternativeVersionId() === versionAtOpen ? found : findDiagram(text, Math.min(found.start + 1, text.length));
        if (!again) return toast({ type: 'warn', title: '找不到原来的图表', body: '它可能已被删除；请重新打开' });
        range = monaco.Range.fromPositions(model.getPositionAt(again.start), model.getPositionAt(again.end));
      } else {
        // Insert at the cursor, on lines of its own.
        const p = editor().getPosition();
        const line = model.getLineContent(p.lineNumber);
        insert = (line.slice(0, p.column - 1).trim() ? '\n' : '') + code + (line.slice(p.column - 1).trim() ? '\n' : '');
        range = new monaco.Range(p.lineNumber, p.column, p.lineNumber, p.column);
      }
      editor().pushUndoStop();
      editor().executeEdits('folio-quiver', [{ range, text: insert }]);
      editor().pushUndoStop();
      dlg.close();
      const added = await addPackages(packagesFor(metadata?.dependencies?.keys?.() || []), path).catch(() => []);
      toast({ type: 'success', title: found ? '交换图已更新' : '交换图已插入', body: added.length ? `已加入 ${added.join('、')}` : `把光标放在图里再打开 quiver 可继续修改`, timeout: 3500 });
      editor().focus();
    });
  }

  /** True when the cursor is in a tikz-cd diagram (for the context menu). */
  const diagramAt = (model, offset) => Boolean(findDiagram(model.getValue(), offset));

  return { open, diagramAt };
}
