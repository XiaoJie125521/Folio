/**
 * Bookmarks, after TeXstudio's: mark a line, jump between marks across files, and list them
 * in the sidebar. A mark is a decoration on the file's model, so it moves with the text
 * around it; its line is written back to the project's list as the file changes.
 */
import * as monaco from 'monaco-editor/esm/vs/editor/editor.main';
import { ctx } from './ctx.js';
import { baseName, debounce, escapeHtml, icon, relPath, toast } from './util.js';
import { formatKeys } from './keys.js';

const KEY = 'folio.bookmarks:';
const MAX_TEXT = 90;

let list = [];          // [{ id, path, line, label, text }]
let root = '';
let node = null;        // the sidebar panel
const applied = new WeakMap(); // model → Map(bookmark id → decoration id)

const read = () => { try { return JSON.parse(localStorage.getItem(KEY + root) || '[]'); } catch { return []; } };
const persist = debounce(() => { try { localStorage.setItem(KEY + root, JSON.stringify(list)); } catch {} }, 300);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const modelOf = (path) => ctx.state.docs.get(path)?.model || null;

function lineText(model, line) {
  if (!model || line < 1 || line > model.getLineCount()) return '';
  return model.getLineContent(line).trim().slice(0, MAX_TEXT);
}

function decoration(b) {
  return {
    range: new monaco.Range(b.line, 1, b.line, 1),
    options: {
      isWholeLine: true,
      stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
      linesDecorationsClassName: 'bm-gutter',
      className: 'bm-line',
      hoverMessage: { value: `书签${b.label ? `：${b.label}` : ''}` },
      overviewRuler: { color: '#e0a100', position: monaco.editor.OverviewRulerLane.Left },
      minimap: { color: '#e0a100', position: monaco.editor.MinimapPosition.Inline }
    }
  };
}

/** Puts this file's bookmarks on its model, replacing what was there. */
function sync(path) {
  const model = modelOf(path);
  if (!model || model.isDisposed?.()) return;
  const mine = list.filter((b) => b.path === path);
  const old = applied.get(model) || new Map();
  for (const b of mine) b.line = Math.min(Math.max(1, b.line), model.getLineCount());
  const ids = model.deltaDecorations([...old.values()], mine.map(decoration));
  applied.set(model, new Map(mine.map((b, i) => [b.id, ids[i]])));
  if (!model.__folioBookmarks) {
    model.__folioBookmarks = true;
    model.onDidChangeContent(() => track(model, path));
  }
}

/** After an edit: read each mark's line back from its decoration. */
const track = debounce((model, path) => {
  const map = applied.get(model);
  if (!map || model.isDisposed?.()) return;
  let moved = false;
  const seen = new Set();
  for (const b of list) {
    if (b.path !== path || !map.has(b.id)) continue;
    const range = model.getDecorationRange(map.get(b.id));
    if (!range) continue;
    const line = range.startLineNumber;
    // Two marks pushed onto one line (the lines between them deleted) become one.
    if (seen.has(line)) { b.dropped = true; moved = true; continue; }
    seen.add(line);
    const text = lineText(model, line);
    if (line !== b.line || text !== b.text) { b.line = line; b.text = text; moved = true; }
  }
  if (!moved) return;
  if (list.some((b) => b.dropped)) { list = list.filter((b) => !b.dropped); sync(path); }
  persist();
  draw();
}, 250);

function load() {
  root = ctx.state.project?.root || '';
  list = read().filter((b) => b && b.path && b.line > 0);
  for (const path of new Set(list.map((b) => b.path))) sync(path);
  draw();
}

function sorted() {
  return [...list].sort((a, b) => (a.path === b.path ? a.line - b.line : a.path.localeCompare(b.path)));
}

export function bookmarksAt(path) {
  return list.filter((b) => b.path === path).map((b) => b.line);
}

/** Adds a bookmark on the cursor's line, or removes the one that is there. */
export function toggleBookmark() {
  const path = ctx.state.activePath;
  const model = modelOf(path);
  const pos = ctx.editor?.editor?.getPosition?.();
  if (!path || !model || !pos) { toast({ type: 'warn', title: '先在编辑器里打开一个文件' }); return; }
  const hit = list.find((b) => b.path === path && b.line === pos.lineNumber);
  if (hit) list = list.filter((b) => b !== hit);
  else list.push({ id: newId(), path, line: pos.lineNumber, label: '', text: lineText(model, pos.lineNumber) });
  sync(path);
  persist();
  draw();
}

async function go(b) {
  await ctx.app.openDocument(b.path, { line: b.line, column: 1, flash: true });
}

/** The next (or previous) bookmark after the cursor, across files in path order. */
export async function stepBookmark(dir = 1) {
  if (!list.length) { toast({ type: 'info', title: '还没有书签', body: `按 ${formatKeys('Ctrl+Alt+K')} 给当前行加书签` }); return; }
  const all = sorted();
  const path = ctx.state.activePath || '';
  const line = ctx.editor?.editor?.getPosition?.()?.lineNumber || 0;
  const after = (b) => (b.path === path ? b.line > line : b.path > path);
  const before = (b) => (b.path === path ? b.line < line : b.path < path);
  const target = dir > 0 ? all.find(after) || all[0] : [...all].reverse().find(before) || all.at(-1);
  if (target) await go(target);
}

export function clearBookmarks() {
  const paths = new Set(list.map((b) => b.path));
  list = [];
  for (const path of paths) sync(path);
  persist();
  draw();
}

/* ------------------------------------------------------------------ panel */

function draw() {
  if (!node) return;
  const all = sorted();
  if (!all.length) {
    node.innerHTML = `<div class="panel-empty bm-empty">${icon('bookmark')}<div>还没有书签</div><div class="bm-hint">在编辑器里按 <kbd>${escapeHtml(formatKeys('Ctrl+Alt+K'))}</kbd> 给当前行加书签，<kbd>${escapeHtml(formatKeys('Ctrl+Alt+L'))}</kbd> / <kbd>${escapeHtml(formatKeys('Ctrl+Alt+J'))}</kbd> 跳到下一个 / 上一个</div></div>`;
    return;
  }
  const groups = new Map();
  for (const b of all) {
    if (!groups.has(b.path)) groups.set(b.path, []);
    groups.get(b.path).push(b);
  }
  const active = ctx.state.activePath;
  const line = ctx.editor?.editor?.getPosition?.()?.lineNumber || 0;
  node.innerHTML = `<div class="bm-list">${[...groups].map(([path, marks]) => `
    <section class="bm-file">
      <div class="bm-file-head" title="${escapeHtml(root ? relPath(root, path) : path)}">${escapeHtml(baseName(path))}<span class="bm-count">${marks.length}</span></div>
      ${marks.map((b) => `
        <div class="bm-row${path === active && b.line === line ? ' is-here' : ''}" data-id="${b.id}" role="button" tabindex="0">
          <span class="bm-line-no">${b.line}</span>
          <span class="bm-text">${b.label ? `<strong>${escapeHtml(b.label)}</strong>` : ''}${b.label && b.text ? ' · ' : ''}${escapeHtml(b.text || (b.label ? '' : '（空行）'))}</span>
          <button class="icon-btn xs" data-act="rename" title="命名书签" aria-label="命名书签">${icon('pencil')}</button>
          <button class="icon-btn xs" data-act="remove" title="删除书签" aria-label="删除书签">${icon('close')}</button>
        </div>`).join('')}
    </section>`).join('')}</div>`;
}

function onClick(e) {
  const row = e.target.closest('.bm-row');
  if (!row) return;
  const b = list.find((x) => x.id === row.dataset.id);
  if (!b) return;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'remove') {
    list = list.filter((x) => x !== b);
    sync(b.path);
    persist();
    draw();
  } else if (act === 'rename') {
    const text = row.querySelector('.bm-text');
    text.innerHTML = `<input class="input input-sm bm-rename" value="${escapeHtml(b.label)}" placeholder="书签名，如：待改的推导" spellcheck="false" />`;
    const input = text.querySelector('input');
    input.focus();
    input.select();
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      if (save) { b.label = input.value.trim().slice(0, 60); persist(); sync(b.path); }
      draw();
    };
    input.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter') finish(true);
      else if (ev.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('click', (ev) => ev.stopPropagation());
  } else if (!e.target.closest('input')) {
    void go(b);
  }
}

export function renderBookmarksPanel(el) {
  if (node !== el) {
    node = el;
    node.addEventListener('click', onClick);
    node.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.classList.contains('bm-row')) onClick(e); });
  }
  draw();
}

export function initBookmarks() {
  ctx.on('project:changed', load);
  ctx.on('doc:active', ({ path } = {}) => { if (path && list.some((b) => b.path === path)) sync(path); draw(); });
  ctx.on('cursor', debounce(() => { if (node?.classList.contains('active')) draw(); }, 150));
  load();
}
