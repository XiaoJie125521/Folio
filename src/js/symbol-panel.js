/**
 * Sidebar "数学符号" panel, after TeXstudio's symbol panel: every group of the symbol palette
 * in one scrolling column, the recently used ones on top, a filter by command name, and a
 * click inserts at the cursor (placeholders become snippet stops).
 */
import { ctx } from './ctx.js';
import { SYMBOL_GROUPS, symbolPreviewHtml } from './symbols.js';
import { escapeHtml, icon, toast } from './util.js';

const RECENT_KEY = 'folio.recentSymbols';
const FOLDED_KEY = 'folio.symbolPanel.folded';

let node = null;
let query = '';

const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key) || '') ?? fallback; } catch { return fallback; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
const plain = (tex) => tex.replace(/\$\d+/g, '');

const folded = new Set(read(FOLDED_KEY, []));

function remember(tex) {
  const recent = read(RECENT_KEY, []).filter((t) => t !== tex);
  recent.unshift(tex);
  write(RECENT_KEY, recent.slice(0, 24));
}

function buttons(items) {
  return items.map(([tex, glyph]) => `<button class="symbol-btn" data-tex="${escapeHtml(tex)}" title="${escapeHtml(plain(tex))}" aria-label="${escapeHtml(plain(tex))}">${symbolPreviewHtml(tex, glyph)}</button>`).join('');
}

function groups() {
  const q = query.trim().toLowerCase();
  const out = [];
  const recent = read(RECENT_KEY, []);
  if (!q && recent.length) out.push({ id: 'recent', title: '最近使用', items: recent.map((tex) => [tex, tex]) });
  for (const g of SYMBOL_GROUPS) {
    const items = q ? g.items.filter(([tex, glyph]) => plain(tex).toLowerCase().includes(q) || glyph === query.trim()) : g.items;
    if (items.length) out.push({ id: g.id, title: g.title, items });
  }
  return out;
}

function drawList() {
  const list = node?.querySelector('.symp-list');
  if (!list) return;
  const all = groups();
  const searching = !!query.trim();
  list.innerHTML = all.length
    ? all.map((g) => `
      <section class="symp-group${!searching && folded.has(g.id) ? ' is-folded' : ''}" data-group="${g.id}">
        <button class="symp-head" data-fold="${g.id}" aria-expanded="${searching || !folded.has(g.id)}">${icon('chevron-down')}<span>${escapeHtml(g.title)}</span><span class="symp-count">${g.items.length}</span></button>
        <div class="symbol-buttons symbol-math symp-grid">${buttons(g.items)}</div>
      </section>`).join('')
    : `<div class="panel-empty">没有名字里含「${escapeHtml(query.trim())}」的符号</div>`;
}

function readout(btn) {
  const box = node?.querySelector('.symp-readout');
  if (!box) return;
  box.classList.toggle('on', !!btn);
  box.querySelector('code').textContent = btn ? plain(btn.dataset.tex) : '';
}

function build() {
  node.innerHTML = `
    <div class="symp">
      <div class="symp-top">
        <div class="search-input-wrap">${icon('search')}<input class="input input-sm symp-filter" placeholder="按命令筛选，如 arrow" spellcheck="false" /></div>
      </div>
      <div class="symp-list"></div>
      <div class="symp-readout"><code></code><span>点击插入到光标处</span></div>
    </div>`;
  const filter = node.querySelector('.symp-filter');
  filter.addEventListener('input', () => { query = filter.value; drawList(); });
  filter.addEventListener('keydown', (e) => { if (e.key === 'Escape' && filter.value) { e.stopPropagation(); filter.value = ''; query = ''; drawList(); } });
  node.addEventListener('click', (e) => {
    const fold = e.target.closest('[data-fold]');
    if (fold) {
      const id = fold.dataset.fold;
      if (query.trim()) return;
      if (folded.has(id)) folded.delete(id); else folded.add(id);
      write(FOLDED_KEY, [...folded]);
      fold.closest('.symp-group').classList.toggle('is-folded', folded.has(id));
      fold.setAttribute('aria-expanded', String(!folded.has(id)));
      return;
    }
    const btn = e.target.closest('.symbol-btn');
    if (!btn) return;
    if (!ctx.editor || !ctx.state.activePath) { toast({ type: 'warn', title: '请先打开文档' }); return; }
    ctx.editor.insertSnippet(btn.dataset.tex);
    // The recent row is redrawn the next time the panel is shown, so nothing moves under the mouse now.
    remember(btn.dataset.tex);
  });
  node.addEventListener('mouseover', (e) => { const btn = e.target.closest('.symbol-btn'); if (btn) readout(btn); });
  node.addEventListener('mouseleave', () => readout(null));
  drawList();
}

/** Draws the panel into `el` the first time, and refreshes the recent row after that. */
export function renderSymbolPanel(el) {
  if (node !== el) {
    node = el;
    build();
    return;
  }
  drawList();
}
