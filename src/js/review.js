/**
 * Track changes in the editor (see track-changes.js for the text side).
 * Record: snapshot the file, show edits live (green = new, struck red = removed).
 * Stop: write \added / \deleted / \replaced markup and make sure the preamble loads `changes`.
 * Review: list the markup in the open file and accept or reject each item, or all at once.
 * Comment: \highlight{selection}\comment{note}.
 */
import { ctx } from './ctx.js';
import { $, debounce, toast, escapeHtml, baseName } from './util.js';
import { mathAtOffset } from './live-math.js';
import { trackedEdits, changeHunks, parseChanges, resolvedText, resolveAll, ensureChangesPackage, hasPreamble, CHANGE_LABELS } from './track-changes.js';

export function createReview(monaco) {
  const sessions = new Map(); // path → { baseline, decorations: string[] }
  const isTex = (p) => /\.(tex|ltx)$/i.test(p || '');
  const model = () => ctx.editor?.model;
  const path = () => ctx.state.activePath;

  function indicator() {
    let pill = $('#sbTracking');
    if (!pill) {
      pill = document.createElement('button');
      pill.id = 'sbTracking';
      pill.className = 'sb-item sb-tracking';
      pill.title = '正在记录修订 · 点击停止并写入修订标记';
      pill.addEventListener('click', () => stop());
      $('#statusbar .sb-left')?.append(pill);
    }
    const on = sessions.has(path());
    pill.hidden = !on;
    pill.innerHTML = on ? '<span class="sb-tracking-dot"></span>修订记录中' : '';
  }

  const paint = debounce(() => {
    const m = model(), s = sessions.get(path());
    if (!m || !s) return;
    const text = m.getValue();
    const decos = [];
    for (const h of changeHunks(s.baseline, text).slice(0, 400)) {
      const at = m.getPositionAt(h.start);
      if (h.new) decos.push({ range: monaco.Range.fromPositions(at, m.getPositionAt(h.end)), options: { inlineClassName: 'track-ins', hoverMessage: h.old ? { value: '原文：' + h.old.slice(0, 200) } : undefined } });
      if (h.old) decos.push({ range: monaco.Range.fromPositions(at, at), options: { showIfCollapsed: true, before: { content: h.old.length > 60 ? h.old.slice(0, 57) + '…' : h.old, inlineClassName: 'track-del', cursorStops: monaco.editor.InjectedTextCursorStops.None } } });
    }
    s.decorations = m.deltaDecorations(s.decorations || [], decos);
  }, 450);

  function start() {
    const m = model();
    if (!m || !isTex(path())) return toast({ type: 'info', title: '修订记录只用于 .tex 文件' });
    if (sessions.has(path())) return toast({ type: 'info', title: '这个文件已在记录修订' });
    sessions.set(path(), { baseline: m.getValue(), decorations: [] });
    indicator();
    toast({ type: 'info', title: '开始记录修订', body: '之后的修改会标出来；停止时写成 changes 宏包的 \\added / \\deleted / \\replaced。', timeout: 4200 });
  }

  async function stop({ discard = false } = {}) {
    const m = model(), p = path(), s = sessions.get(p);
    if (!m || !s) return toast({ type: 'info', title: '当前文件没有在记录修订' });
    sessions.delete(p);
    s.decorations = m.deltaDecorations(s.decorations || [], []);
    indicator();
    if (discard) return toast({ type: 'info', title: '已停止记录，没有写入标记' });
    const text = m.getValue();
    const author = (ctx.state.settings?.editor?.reviewAuthor || '').replace(/[^\p{L}\p{N}._-]/gu, '').trim();
    const result = trackedEdits(s.baseline, text, (o) => !!mathAtOffset(text, o), author);
    const edits = result.edits.map((e) => ({ range: monaco.Range.fromPositions(m.getPositionAt(e.start), m.getPositionAt(e.end)), text: e.text }));
    const pkg = edits.length ? ensureChangesPackage(text, author) : null;
    if (pkg) edits.push({ range: monaco.Range.fromPositions(m.getPositionAt(pkg.start), m.getPositionAt(pkg.end)), text: pkg.text });
    if (edits.length) {
      ctx.editor.editor.pushUndoStop();
      ctx.editor.editor.executeEdits('folio-track', edits);
      ctx.editor.editor.pushUndoStop();
    }
    if (result.marked && !hasPreamble(text)) await addPackageToRoot(author);
    const skipped = result.skipped.length ? `；${result.skipped.length} 处在${[...new Set(result.skipped.map((x) => x.reason))].join('、')}中，保持原样未加标记（第 ${result.skipped.slice(0, 4).map((x) => x.line).join('、')}${result.skipped.length > 4 ? '…' : ''} 行）` : '';
    toast({ type: result.skipped.length ? 'warn' : 'success', title: result.marked ? `已写入 ${result.marked} 处修订标记` : '没有可标记的修改', body: (result.marked ? '编译后 PDF 中会显示修订。可在“审阅修订”里逐条接受或拒绝' : '') + skipped, timeout: 6000 });
  }

  /** The open file has no preamble (an \input chapter): add the package to the root document. */
  async function addPackageToRoot(author = '') {
    const root = ctx.state.project.rootFile;
    if (!root || root === path()) return;
    const open = ctx.state.docs.get(root)?.model;
    const text = open ? open.getValue() : (await ctx.api.fs.read(root))?.text;
    if (typeof text !== 'string') return;
    const pkg = ensureChangesPackage(text, author);
    if (!pkg) return;
    if (open) open.pushEditOperations([], [{ range: monaco.Range.fromPositions(open.getPositionAt(pkg.start), open.getPositionAt(pkg.end)), text: pkg.text }], () => null);
    else await ctx.api.fs.write(root, text.slice(0, pkg.start) + pkg.text + text.slice(pkg.end));
    toast({ type: 'info', title: `已在 ${baseName(root)} 的导言区加入${pkg.text.includes('usepackage') ? ' changes 宏包' : '修订作者'}` });
  }

  function apply(start, end, text) {
    const m = model();
    ctx.editor.editor.pushUndoStop();
    ctx.editor.editor.executeEdits('folio-review', [{ range: monaco.Range.fromPositions(m.getPositionAt(start), m.getPositionAt(end)), text }]);
    ctx.editor.editor.pushUndoStop();
  }

  function review() {
    const m = model(), p = path();
    if (!m || !isTex(p)) return toast({ type: 'info', title: '先打开一个 .tex 文件' });
    const dlg = ctx.dialogs.modal({
      title: '审阅修订', subtitle: baseName(p), iconName: 'square-pen', width: 640, height: '70vh', className: 'review-modal',
      body: '<div class="review-filter"></div><div class="review-list"></div>',
      foot: '<button class="btn" data-all="reject">全部拒绝</button><span class="spacer"></span><button class="btn btn-primary" data-all="accept">全部接受</button>'
    });
    if (!dlg) return;
    const { root } = dlg;
    let only = '';
    const draw = () => {
      if (m.isDisposed?.() || path() !== p) return dlg.close();
      const all = parseChanges(m.getValue());
      const items = only ? all.filter((it) => it.kind === only) : all;
      const counts = {};
      for (const it of all) counts[it.kind] = (counts[it.kind] || 0) + 1;
      root.querySelector('.review-filter').innerHTML = [['', '全部', all.length], ...Object.entries(CHANGE_LABELS).filter(([k]) => counts[k]).map(([k, v]) => [k, v, counts[k]])]
        .map(([k, v, n]) => `<button class="review-chip${k === only ? ' on' : ''}" data-kind="${k}">${v}<span>${n}</span></button>`).join('');
      const short = (t) => escapeHtml(t.length > 160 ? t.slice(0, 157) + '…' : t);
      root.querySelector('.review-list').innerHTML = items.length ? items.map((it, i) => `
        <div class="review-item kind-${it.kind}" data-i="${i}">
          <div class="review-meta"><span class="review-kind">${CHANGE_LABELS[it.kind]}</span><span>第 ${it.line} 行</span>${it.author ? `<span>${escapeHtml(it.author)}</span>` : ''}</div>
          <div class="review-text">${it.kind === 'replaced' ? `<del>${short(it.old)}</del> <ins>${short(it.text)}</ins>` : it.kind === 'deleted' ? `<del>${short(it.text)}</del>` : it.kind === 'added' ? `<ins>${short(it.text)}</ins>` : short(it.text)}</div>
          <div class="review-acts">${it.kind === 'comment' || it.kind === 'highlight'
            ? `<button class="btn btn-sm" data-act="accept">${it.kind === 'comment' ? '删除批注' : '去掉高亮'}</button>`
            : '<button class="btn btn-sm" data-act="reject">拒绝</button><button class="btn btn-sm btn-primary" data-act="accept">接受</button>'}</div>
        </div>`).join('') : `<div class="review-empty">${all.length ? '这一类没有条目' : '这个文件里没有修订标记。用“开始记录修订”记下修改，或用“添加批注”写批注。'}</div>`;
      for (const b of root.querySelectorAll('[data-all]')) b.disabled = !all.length;
      root._items = items;
    };
    root.addEventListener('click', (e) => {
      const chip = e.target.closest('.review-chip');
      if (chip) { only = chip.dataset.kind; return draw(); }
      const allBtn = e.target.closest('[data-all]');
      if (allBtn) {
        const text = m.getValue();
        const next = resolveAll(text, allBtn.dataset.all === 'accept', only ? [only] : null);
        if (next !== text) apply(0, text.length, next);
        return draw();
      }
      const row = e.target.closest('.review-item');
      if (!row) return;
      const it = root._items[Number(row.dataset.i)];
      const act = e.target.closest('[data-act]');
      if (act) { apply(it.start, it.end, resolvedText(it, act.dataset.act === 'accept')); return draw(); }
      ctx.cmd('editor.goto', { file: p, line: it.line, flash: true });
    });
    draw();
  }

  async function comment() {
    const ed = ctx.editor?.editor, m = model();
    if (!ed || !m || !isTex(path())) return toast({ type: 'info', title: '批注只用于 .tex 文件' });
    const sel = ed.getSelection();
    const note = await ctx.dialogs.prompt({ title: '添加批注', label: '批注内容', multiline: true, confirmText: '添加', hint: '写成 changes 宏包的 \\comment{…}，选中的文字会加上 \\highlight。' });
    if (!note?.trim()) return;
    const clean = note.trim().replace(/[{}]/g, (c) => '\\' + c).replace(/%/g, '\\%');
    const selected = m.getValueInRange(sel);
    const text = selected && !/[{}%]/.test(selected) ? `\\highlight{${selected}}\\comment{${clean}}` : `\\comment{${clean}}`;
    const edits = [{ range: selected && !/[{}%]/.test(selected) ? sel : monaco.Range.fromPositions(sel.getEndPosition()), text }];
    const pkg = ensureChangesPackage(m.getValue());
    if (pkg) edits.push({ range: monaco.Range.fromPositions(m.getPositionAt(pkg.start), m.getPositionAt(pkg.end)), text: pkg.text });
    ed.pushUndoStop();
    ed.executeEdits('folio-comment', edits);
    ed.pushUndoStop();
    if (!hasPreamble(m.getValue())) await addPackageToRoot();
  }

  // Colour existing markup in the editor: added text green, deleted struck through, comments tinted.
  let markupDecos = null;
  const MARK_CLASS = { added: ['markup-added'], deleted: ['markup-deleted'], replaced: ['markup-added', 'markup-deleted'], comment: ['markup-comment'], highlight: ['markup-comment'] };
  const markup = debounce(() => {
    const ed = ctx.editor?.editor, m = model();
    if (!ed || !m) return;
    markupDecos ||= ed.createDecorationsCollection();
    const text = m.getValue();
    if (!isTex(path()) || !/\\(?:added|deleted|replaced|comment|highlight)\b/.test(text)) return markupDecos.clear();
    const decos = [];
    for (const it of parseChanges(text).slice(0, 800)) {
      it.spans.forEach(([a, b], k) => {
        if (b > a) decos.push({ range: monaco.Range.fromPositions(m.getPositionAt(a), m.getPositionAt(b)), options: { inlineClassName: MARK_CLASS[it.kind][k] || MARK_CLASS[it.kind][0] } });
      });
    }
    markupDecos.set(decos);
  }, 300);

  ctx.on('doc:changed', () => { markup(); if (sessions.has(path())) paint(); });
  ctx.on('doc:active', () => { indicator(); markup(); if (sessions.has(path())) paint(); });

  return { start, stop, review, comment, isRecording: () => sessions.has(path()), refresh: () => { indicator(); paint(); } };
}
