/**
 * PDF literature reader: papers open as tabs in the editor area, separate from the
 * compiled-PDF preview on the right. Each tab is its own PdfReader (a PreviewController
 * with its own elements), so reading never disturbs the preview.
 *
 * Highlights are kept per PDF fingerprint through ctx.api.annotations (see
 * electron/lib/pdf-annotations.js) and can be excerpted into 文献笔记/<paper>.md.
 */
import { ctx } from './ctx.js';
import { el, icon, escapeHtml, toast, baseName, joinPath, relPath, isPathInside, openMenu, copyText, clamp, debounce } from './util.js';
import { PreviewController } from './preview.js';
import { openVectorPdf } from './pdf-viewer.js';
import { attachMagnifier } from './pdf-magnifier.js';
import {
  HIGHLIGHT_COLORS, LITERATURE_FOLDER, colorValue, toPageRects, mergeLineRects, cleanSelectionText,
  hitHighlight, sortHighlights, literatureNoteHeader, excerptMarkdown, appendBlock, newHighlightId
} from './reader-annotations.js';
import { buildPageIndex, findInPage, normalizeQuery, flattenOutline, destTopFraction, currentOutlineIndex } from './reader-search.js';

const POS_KEY = 'folio.reader.pos:';
const DRAWER_KEY = 'folio.reader.drawer';
const COLOR_KEY = 'folio.reader.color';

const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch {} }
};

const safeName = (s) => String(s).replace(/[\\/:*?"<>|#^[\]]+/g, '-').trim() || '未命名文献';

export class PdfReader extends PreviewController {
  constructor(file) {
    super();
    this.file = file;
    this.name = baseName(file);
    this.standalone = true;
    this.highlights = [];
    this.fingerprint = '';
    this.loaded = Promise.resolve(false);
    this.savedPosition = null;
    this.pending = null;
    this.color = store.get(COLOR_KEY) || 'yellow';
    this.savePositionSoon = debounce(() => this.savePosition(), 400);
  }

  /* ----------------------------------------------------------------- DOM */
  mount(host) {
    const btn = (r, glyph, label, extra = '') => `<button type="button" class="icon-btn sm" data-r="${r}" title="${label}" aria-label="${label}"${extra}>${icon(glyph)}</button>`;
    const root = (this.root = el('section', { class: 'reader', 'aria-label': `PDF 阅读：${this.name}` }));
    root.hidden = true;
    root.innerHTML = `
      <div class="reader-toolbar">
        <div class="pv-group">
          ${btn('prev', 'chevron-left', '上一页')}
          <span class="pv-pages"><input class="reader-page" aria-label="页码" value="–" inputmode="numeric" spellcheck="false"><span class="pv-sep">/</span><span data-r="total">–</span></span>
          ${btn('next', 'chevron-right', '下一页')}
        </div>
        <div class="pv-group">
          ${btn('zoomOut', 'zoom-out', '缩小')}
          <span class="pv-zoom" data-r="zoom">100%</span>
          ${btn('zoomIn', 'zoom-in', '放大')}
          ${btn('fit', 'fit', '适合宽度')}
        </div>
        <div class="pv-group pv-right">
          ${btn('find', 'search', '在 PDF 中查找（Ctrl+F）')}
          ${btn('outlineBtn', 'outline', '目录', ' aria-pressed="false"')}
          <button type="button" class="icon-btn sm reader-drawer-btn" data-r="drawer" title="标注" aria-label="标注" aria-pressed="false">${icon('highlighter')}<span class="reader-count" data-r="count" hidden></span></button>
          ${btn('more', 'more', '更多', ' aria-haspopup="menu"')}
        </div>
      </div>
      <div class="reader-find" role="search" hidden>
        <div class="rf-input">${icon('search')}<input data-r="findInput" placeholder="在 PDF 中查找" spellcheck="false" aria-label="在 PDF 中查找"></div>
        <span class="rf-count" data-r="findCount" aria-live="polite"></span>
        ${btn('findPrev', 'arrow-up', '上一个（Shift+Enter）')}
        ${btn('findNext', 'arrow-down', '下一个（Enter）')}
        <button type="button" class="icon-btn sm rf-case" data-r="findCase" title="区分大小写" aria-label="区分大小写" aria-pressed="false">Aa</button>
        ${btn('findClose', 'close', '关闭查找（Esc）')}
      </div>
      <div class="reader-body">
        <div class="preview-stage reader-stage" tabindex="0">
          <div class="preview-placeholder"><div class="pv-icon">${icon('paper')}</div><p data-r="hint">正在读取 PDF…</p></div>
        </div>
        <aside class="reader-drawer" hidden>
          <div class="reader-drawer-head">
            <div class="rd-tabs" role="tablist">
              <button type="button" role="tab" data-tab="outline" aria-selected="false">目录</button>
              <button type="button" role="tab" data-tab="notes" aria-selected="false">标注</button>
            </div>
            <button type="button" class="btn btn-sm" data-r="excerptAll" title="把还没摘录的高亮都写进文献笔记">全部摘录</button>
          </div>
          <div class="reader-outline" data-r="outline" role="tabpanel" aria-label="目录" hidden><div class="reader-empty">正在读取目录…</div></div>
          <div class="reader-drawer-list" data-r="list" role="tabpanel" aria-label="标注"></div>
        </aside>
      </div>
      <div class="preview-progress"><span></span></div>
      <div class="reader-selbar" role="toolbar" aria-label="高亮选中的文字" hidden>
        ${HIGHLIGHT_COLORS.map((c) => `<button type="button" class="rs-color" data-color="${c.id}" style="--hl:${c.value}" title="${c.label}高亮" aria-label="${c.label}高亮"></button>`).join('')}
        <span class="rs-sep"></span>
        <button type="button" class="rs-btn" data-act="excerpt" title="高亮并摘录到文献笔记">${icon('square-pen')}<span>摘录</span></button>
        <button type="button" class="rs-btn" data-act="copy" title="复制文字" aria-label="复制文字">${icon('copy')}</button>
      </div>`;
    host.append(root);

    const q = (r) => root.querySelector(`[data-r="${r}"]`);
    this.q = q;
    this.stage = root.querySelector('.reader-stage');
    this.bindPinchZoom();
    attachMagnifier(this);
    this.placeholder = root.querySelector('.preview-placeholder');
    this.progress = root.querySelector('.preview-progress');
    this.zoomLabel = q('zoom');
    this.pageTotal = q('total');
    this.drawer = root.querySelector('.reader-drawer');
    this.selbar = root.querySelector('.reader-selbar');
    const pageInput = root.querySelector('.reader-page');
    this.pageInput = pageInput;
    // The base class writes the current page with `pageCurrent.textContent = …`.
    this.pageCurrent = {
      set textContent(v) { if (document.activeElement !== pageInput) pageInput.value = v; },
      get textContent() { return pageInput.value; }
    };
    this.invert = this.defaultInvert();
    this.applyInvert();

    q('prev').onclick = () => this.prevPage();
    q('next').onclick = () => this.nextPage();
    q('zoomOut').onclick = () => this.zoomOut();
    q('zoomIn').onclick = () => this.zoomIn();
    q('fit').onclick = () => this.fitWidth();
    q('drawer').onclick = () => this.toggleDrawer('notes');
    q('outlineBtn').onclick = () => this.toggleDrawer('outline');
    for (const tab of root.querySelectorAll('.rd-tabs [data-tab]')) tab.onclick = () => this.setDrawer(true, tab.dataset.tab, true);
    q('more').onclick = (e) => this.openMoreMenu(e.currentTarget);

    /* find bar */
    this.findBar = root.querySelector('.reader-find');
    this.findCase = false;
    const findInput = q('findInput');
    const runSoon = debounce(() => void this.runSearch(findInput.value), 220);
    q('find').onclick = () => (this.findBar.hidden ? this.openSearch() : this.closeSearch());
    q('findClose').onclick = () => this.closeSearch();
    q('findPrev').onclick = () => this.stepSearch(-1);
    q('findNext').onclick = () => this.stepSearch(1);
    q('findCase').onclick = (e) => {
      this.findCase = !this.findCase;
      e.currentTarget.classList.toggle('active', this.findCase);
      e.currentTarget.setAttribute('aria-pressed', String(this.findCase));
      void this.runSearch(findInput.value);
    };
    findInput.addEventListener('input', runSoon);
    findInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); this.closeSearch(); return; }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      // Enter right after typing searches now instead of waiting for the pause.
      if (this.search?.query !== findInput.value || this.search?.caseSensitive !== this.findCase) void this.runSearch(findInput.value);
      else this.stepSearch(e.shiftKey ? -1 : 1);
    });
    q('excerptAll').onclick = () => void this.excerpt(this.highlights.filter((h) => !h.excerpted).length ? this.highlights.filter((h) => !h.excerpted) : this.highlights);
    pageInput.addEventListener('focus', () => pageInput.select());
    pageInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); this.goToPage(Number(pageInput.value)); this.stage.focus(); }
      if (e.key === 'Escape') { pageInput.value = String(this.current); this.stage.focus(); }
    });
    pageInput.addEventListener('blur', () => { pageInput.value = this.pageEls.length ? String(this.current) : '–'; });

    this.stage.addEventListener('scroll', () => {
      this.onScroll();
      this.savePositionSoon();
      this.hideSelbar();
      if (!this.outlineFrame) this.outlineFrame = requestAnimationFrame(() => { this.outlineFrame = 0; this.syncOutlineCurrent(); });
    }, { passive: true });
    this.stage.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.target.closest('.textLayer')?.classList.add('selecting');
    });
    this.onMouseUp = () => {
      for (const layer of this.stage.querySelectorAll('.textLayer.selecting')) layer.classList.remove('selecting');
      setTimeout(() => this.captureSelection(), 0);
    };
    document.addEventListener('mouseup', this.onMouseUp);
    this.onSelectionChange = () => {
      if (this.selbar.hidden) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) this.hideSelbar();
    };
    document.addEventListener('selectionchange', this.onSelectionChange);
    this.stage.addEventListener('click', (e) => this.onStageClick(e));
    root.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.hideSelbar(); });

    this.selbar.addEventListener('mousedown', (e) => e.preventDefault()); // keep the selection alive
    this.selbar.addEventListener('click', (e) => {
      const color = e.target.closest('[data-color]')?.dataset.color;
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (color) this.highlightSelection(color);
      else if (act === 'excerpt') { const made = this.highlightSelection(this.color); if (made.length) void this.excerpt(made); }
      else if (act === 'copy') { copyText(this.pending?.parts.map((p) => p.text).join(' ') || ''); toast({ type: 'success', title: '已复制', timeout: 1600 }); this.clearSelection(); }
    });

    this.drawer.addEventListener('click', (e) => {
      const row = e.target.closest('.ro-item');
      if (row) return this.goToOutline(this.outline[Number(row.dataset.i)]);
      const item = e.target.closest('.rh-item');
      const h = item && this.highlights.find((x) => x.id === item.dataset.id);
      if (h) this.goToHighlight(h);
    });
    this.drawer.addEventListener('contextmenu', (e) => {
      const item = e.target.closest('.rh-item');
      const h = item && this.highlights.find((x) => x.id === item.dataset.id);
      if (!h) return;
      e.preventDefault();
      this.openHighlightMenu(h, e.clientX, e.clientY);
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => { cancelAnimationFrame(this.resizeFrame); this.resizeFrame = requestAnimationFrame(() => this.relayout()); });
      this.resizeObserver.observe(this.stage);
    }
    const saved = store.get(DRAWER_KEY);
    const tab = saved === '1' ? 'notes' : saved;
    if (tab === 'outline' || tab === 'notes') this.setDrawer(true, tab);
    this.renderDrawer();
    return root;
  }

  /* ------------------------------------------------- PreviewController hooks */
  showPlaceholder(text) {
    if (!this.placeholder) return;
    if (text) this.q('hint').textContent = text;
    this.placeholder.style.display = 'flex';
  }
  updateDocumentStatus() {}
  applyInvert() { this.root?.setAttribute('data-pdf-invert', this.invert ? '1' : '0'); }
  relayout() {
    // A hidden tab has no width; laying it out would squash every page to the minimum size.
    if (!this.stage?.clientWidth) return;
    super.relayout();
  }
  setZoom(z) {
    super.setZoom(z);
    this.savePositionSoon();
  }

  /* ------------------------------------------------------------- lifecycle */
  async load(page) {
    const ok = await openVectorPdf(this, this.file, { identity: this.file, standalone: true });
    if (!ok) return false;
    this.fingerprint = this.pdfDocument?.fingerprints?.find(Boolean) || '';
    await this.loadHighlights();
    this.renderAllHighlights();
    void this.loadOutline();
    let pos = null;
    try { pos = JSON.parse(store.get(POS_KEY + this.file) || 'null'); } catch {}
    if (pos?.zoom && Math.abs(pos.zoom - 1) > 0.01) { this.zoom = clamp(pos.zoom, 0.35, 3); this.relayout(); }
    if (page) this.goToPage(page, { instant: true });
    else if (pos?.page) this.restorePosition({ page: pos.page, ratio: pos.ratio || 0, left: 0 });
    return true;
  }

  show() {
    // Already in front: a relayout here would snap the scroll and cut off a jump in progress.
    if (!this.root.hidden) return;
    this.root.hidden = false;
    requestAnimationFrame(() => {
      this.relayout();
      if (this.savedPosition) { this.restorePosition(this.savedPosition); this.savedPosition = null; }
    });
  }

  hide() {
    if (this.root.hidden) return;
    this.savedPosition = this.capturePosition();
    this.hideSelbar();
    this.root.hidden = true;
  }

  destroy() {
    this.searchToken = (this.searchToken || 0) + 1;
    this.savePosition();
    this.clear();
    this.resizeObserver?.disconnect();
    document.removeEventListener('mouseup', this.onMouseUp);
    document.removeEventListener('selectionchange', this.onSelectionChange);
    this.root.remove();
  }

  savePosition() {
    const p = this.pageEls.length && !this.root.hidden ? this.capturePosition() : this.savedPosition;
    if (!p) return;
    store.set(POS_KEY + this.file, JSON.stringify({ page: p.page, ratio: Math.round(p.ratio * 1000) / 1000, zoom: Math.round(this.zoom * 100) / 100 }));
  }

  goToPage(page, { instant = false } = {}) {
    const n = clamp(Math.round(Number(page) || 0), 1, this.pageEls.length || 1);
    const el = this.pageEls[n - 1];
    if (!el) return;
    this.stage.scrollTo({ top: Math.max(0, el.offsetTop - 8), behavior: instant ? 'instant' : 'smooth' });
    this.current = n;
    this.pageInput.value = String(n);
  }

  /* ------------------------------------------------------------ highlights */
  async loadHighlights() {
    if (!this.fingerprint || !ctx.api.annotations) return;
    const res = await ctx.api.annotations.load({ pdf: this.file, fingerprint: this.fingerprint }).catch(() => null);
    if (res?.ok) this.highlights = res.highlights || [];
  }

  saveHighlights() {
    if (!this.fingerprint) {
      toast({ type: 'warn', title: '无法保存高亮', body: '没能识别这个 PDF 的标识。' });
      return Promise.resolve(false);
    }
    const data = { highlights: this.highlights };
    this.saveQueue = (this.saveQueue || Promise.resolve()).catch(() => {}).then(async () => {
      const res = await ctx.api.annotations.save({ pdf: this.file, fingerprint: this.fingerprint, data }).catch((err) => ({ ok: false, error: err.message }));
      if (!res?.ok) toast({ type: 'error', title: '高亮保存失败', body: res?.error || '' });
      return Boolean(res?.ok);
    });
    return this.saveQueue;
  }

  renderAllHighlights() {
    for (const pageEl of this.pageEls) this.renderPageHighlights(pageEl);
    this.renderDrawer();
  }

  renderPageHighlights(pageEl) {
    if (!pageEl) return;
    let layer = pageEl.querySelector('.hl-layer');
    if (!layer) { layer = el('div', { class: 'hl-layer', 'aria-hidden': 'true' }); pageEl.append(layer); }
    const page = Number(pageEl.dataset.page);
    const pct = (n) => (n * 100).toFixed(3) + '%';
    layer.innerHTML = this.highlights
      .filter((h) => h.page === page)
      .map((h) => h.rects.map(([x, y, w, hh]) => `<div class="hl" data-id="${escapeHtml(h.id)}" style="left:${pct(x)};top:${pct(y)};width:${pct(w)};height:${pct(hh)};--hl:${colorValue(h.color)}"></div>`).join(''))
      .join('');
  }

  renderDrawer() {
    const list = this.q('list');
    const count = this.q('count');
    count.hidden = !this.highlights.length;
    count.textContent = String(this.highlights.length);
    this.q('excerptAll').disabled = !this.highlights.length;
    if (!this.highlights.length) {
      list.innerHTML = '<div class="reader-empty">选中 PDF 里的文字，就能高亮。<br>高亮会列在这里，也可以摘录到文献笔记。</div>';
      return;
    }
    list.innerHTML = sortHighlights(this.highlights).map((h) => `
      <div class="rh-item" data-id="${escapeHtml(h.id)}" tabindex="0" title="点击跳转；右键更多操作">
        <div class="rh-meta"><span class="rh-dot" style="--hl:${colorValue(h.color)}"></span>第 ${h.page} 页${h.excerpted ? '<span class="rh-tag">已摘录</span>' : ''}</div>
        <div class="rh-text">${escapeHtml(h.text)}</div>
        ${h.note ? `<div class="rh-note">${escapeHtml(h.note)}</div>` : ''}
      </div>`).join('');
  }

  captureSelection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return this.hideSelbar();
    const range = sel.getRangeAt(0);
    if (!this.stage.contains(range.commonAncestorContainer)) return this.hideSelbar();
    const parts = [];
    for (const pageEl of this.pageEls) {
      const layer = pageEl.querySelector('.textLayer');
      if (!layer || !range.intersectsNode(layer)) continue;
      // Clip the selection to this page so each page gets its own boxes and text.
      const sub = document.createRange();
      sub.selectNodeContents(layer);
      if (range.compareBoundaryPoints(Range.START_TO_START, sub) > 0) sub.setStart(range.startContainer, range.startOffset);
      if (range.compareBoundaryPoints(Range.END_TO_END, sub) < 0) sub.setEnd(range.endContainer, range.endOffset);
      const rects = mergeLineRects(toPageRects([...sub.getClientRects()], pageEl.getBoundingClientRect()));
      const text = cleanSelectionText(sub.toString());
      if (rects.length && text) parts.push({ page: Number(pageEl.dataset.page), rects, text });
    }
    if (!parts.length) return this.hideSelbar();
    this.pending = { parts };
    const rects = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1);
    this.showSelbar(rects.at(-1) || range.getBoundingClientRect(), rects[0]);
  }

  showSelbar(endRect, startRect) {
    const bar = this.selbar;
    bar.hidden = false;
    for (const b of bar.querySelectorAll('[data-color]')) b.classList.toggle('on', b.dataset.color === this.color);
    const box = this.root.getBoundingClientRect();
    const w = bar.offsetWidth, h = bar.offsetHeight;
    let left = endRect.left + endRect.width / 2 - w / 2 - box.left;
    let top = endRect.bottom - box.top + 8;
    if (top + h > box.height - 8 && startRect) top = startRect.top - box.top - h - 8;
    bar.style.left = clamp(left, 8, Math.max(8, box.width - w - 8)) + 'px';
    bar.style.top = clamp(top, 40, Math.max(40, box.height - h - 8)) + 'px';
  }

  hideSelbar() {
    if (this.selbar) this.selbar.hidden = true;
    this.pending = null;
  }

  clearSelection() {
    window.getSelection()?.removeAllRanges();
    this.hideSelbar();
  }

  /** Turn the current selection into highlights (one per page it spans). Returns the new ones. */
  highlightSelection(color) {
    const parts = this.pending?.parts || [];
    if (!parts.length) return [];
    this.color = color;
    store.set(COLOR_KEY, color);
    const made = parts.map((p) => ({ id: newHighlightId(), page: p.page, rects: p.rects, text: p.text, color, note: '', createdAt: Date.now(), excerpted: false }));
    this.highlights.push(...made);
    for (const p of new Set(made.map((h) => h.page))) this.renderPageHighlights(this.pageEls[p - 1]);
    this.renderDrawer();
    this.clearSelection();
    void this.saveHighlights();
    return made;
  }

  onStageClick(e) {
    if (e.button !== 0 || e.target.closest('.pdf-link')) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    const pageEl = e.target.closest('.pdf-page');
    if (!pageEl) return;
    const r = pageEl.getBoundingClientRect();
    const h = hitHighlight(this.highlights, Number(pageEl.dataset.page), (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    if (h) this.openHighlightMenu(h, e.clientX, e.clientY);
  }

  openHighlightMenu(h, x, y) {
    const at = { getBoundingClientRect: () => ({ left: x, right: x, top: y, bottom: y, width: 0, height: 0 }), contains: () => false };
    openMenu(at, [
      ...HIGHLIGHT_COLORS.map((c) => ({ label: c.label, swatch: c.value, checked: h.color === c.id, onClick: () => this.updateHighlight(h, { color: c.id }) })),
      { separator: true },
      { label: h.note ? '编辑批注…' : '添加批注…', icon: 'pencil', onClick: () => void this.editNote(h) },
      { label: h.excerpted ? '再次摘录到文献笔记' : '摘录到文献笔记', icon: 'square-pen', onClick: () => void this.excerpt([h]) },
      { label: '复制文字', icon: 'copy', onClick: () => { copyText(h.text); toast({ type: 'success', title: '已复制', timeout: 1600 }); } },
      { separator: true },
      { label: '删除高亮', icon: 'trash', danger: true, onClick: () => this.removeHighlight(h) }
    ], { align: 'left', minWidth: 200 });
  }

  updateHighlight(h, patch) {
    Object.assign(h, patch);
    this.renderPageHighlights(this.pageEls[h.page - 1]);
    this.renderDrawer();
    void this.saveHighlights();
  }

  async editNote(h) {
    const note = await ctx.dialogs.prompt({ title: h.note ? '编辑批注' : '添加批注', label: `第 ${h.page} 页 · ${h.text.slice(0, 40)}${h.text.length > 40 ? '…' : ''}`, value: h.note || '', multiline: true, confirmText: '保存' });
    if (note == null) return;
    this.updateHighlight(h, { note: String(note).trim() });
  }

  removeHighlight(h) {
    this.highlights = this.highlights.filter((x) => x !== h);
    this.renderPageHighlights(this.pageEls[h.page - 1]);
    this.renderDrawer();
    void this.saveHighlights();
  }

  goToHighlight(h) {
    const pageEl = this.pageEls[h.page - 1];
    if (!pageEl) return;
    const top = pageEl.offsetTop + (h.rects[0]?.[1] || 0) * pageEl.offsetHeight - this.stage.clientHeight / 3;
    this.stage.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    for (const n of pageEl.querySelectorAll(`.hl[data-id="${CSS.escape(h.id)}"]`)) {
      n.classList.remove('flash');
      void n.offsetWidth;
      n.classList.add('flash');
    }
  }

  /* --------------------------------------------------------------- drawer */
  /** The side panel has two tabs: 目录 (outline) and 标注 (highlights). */
  setDrawer(open, tab = this.drawerTab || 'notes', remember = false) {
    this.drawerTab = tab;
    this.drawer.hidden = !open;
    this.root.classList.toggle('drawer-open', open);
    for (const [btn, id] of [[this.q('outlineBtn'), 'outline'], [this.q('drawer'), 'notes']]) {
      const on = open && tab === id;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    }
    for (const t of this.drawer.querySelectorAll('.rd-tabs [data-tab]')) t.setAttribute('aria-selected', String(t.dataset.tab === tab));
    this.q('outline').hidden = tab !== 'outline';
    this.q('list').hidden = tab !== 'notes';
    this.q('excerptAll').hidden = tab !== 'notes';
    if (open && tab === 'outline') requestAnimationFrame(() => this.syncOutlineCurrent(true));
    if (remember) store.set(DRAWER_KEY, open ? tab : '');
  }

  /** Toolbar buttons: open the panel on that tab, or close it if that tab is already showing. */
  toggleDrawer(tab) {
    const open = this.drawer.hidden || this.drawerTab !== tab;
    this.setDrawer(open, tab, true);
  }

  /* -------------------------------------------------------------- outline */
  async loadOutline() {
    const doc = this.pdfDocument;
    if (!doc) return;
    let tree = null;
    try { tree = await doc.getOutline(); } catch {}
    const rows = flattenOutline(tree);
    // Resolve each entry to a page and a spot on it, so clicks land there and the current section can be marked.
    for (const row of rows) {
      if (!row.dest || doc !== this.pdfDocument) continue;
      try {
        const dest = typeof row.dest === 'string' ? await doc.getDestination(row.dest) : row.dest;
        if (!Array.isArray(dest)) continue;
        const index = typeof dest[0] === 'number' ? dest[0] : await doc.getPageIndex(dest[0]);
        row.page = index + 1;
        row.y = destTopFraction(dest, this.pages[index]?.heightPt);
      } catch {}
    }
    if (doc !== this.pdfDocument) return;
    this.outline = rows;
    this.renderOutline();
  }

  renderOutline() {
    const box = this.q('outline');
    const rows = this.outline || [];
    if (!rows.length) {
      box.innerHTML = '<div class="reader-empty">这个 PDF 没有目录。</div>';
      return;
    }
    box.innerHTML = rows.map((r, i) => `<button type="button" class="ro-item${r.bold ? ' bold' : ''}" data-i="${i}" style="--depth:${Math.min(r.depth, 6)}" title="${escapeHtml(r.title)}${r.page ? ` · 第 ${r.page} 页` : ''}"><span class="ro-title">${escapeHtml(r.title)}</span>${r.page ? `<span class="ro-page">${r.page}</span>` : ''}</button>`).join('');
    this.outlineCurrent = -1;
    this.syncOutlineCurrent(true);
  }

  goToOutline(row) {
    if (!row) return;
    if (row.url) { if (/^(https?:|mailto:)/i.test(row.url)) void ctx.api.openExternal(row.url); return; }
    const pageEl = row.page && this.pageEls[row.page - 1];
    if (!pageEl) return;
    this.stage.scrollTo({ top: Math.max(0, pageEl.offsetTop + (row.y || 0) * pageEl.offsetHeight - 10), behavior: 'smooth' });
  }

  /** Mark the section the reader is in (a quarter of the way down the view). */
  syncOutlineCurrent(scrollIntoView = false) {
    if (!this.outline?.length || this.drawer.hidden || this.drawerTab !== 'outline' || !this.pageEls.length) return;
    const probe = this.stage.scrollTop + this.stage.clientHeight * 0.25;
    let pageEl = this.pageEls[0];
    for (const p of this.pageEls) { if (p.offsetTop <= probe) pageEl = p; else break; }
    const y = (probe - pageEl.offsetTop) / Math.max(1, pageEl.offsetHeight);
    const idx = currentOutlineIndex(this.outline, Number(pageEl.dataset.page), y);
    if (idx === this.outlineCurrent && !scrollIntoView) return;
    this.outlineCurrent = idx;
    const box = this.q('outline');
    box.querySelector('.ro-item.current')?.classList.remove('current');
    const item = idx >= 0 ? box.querySelector(`.ro-item[data-i="${idx}"]`) : null;
    item?.classList.add('current');
    item?.scrollIntoView({ block: 'nearest' });
  }

  /* --------------------------------------------------------------- search */
  openSearch() {
    const input = this.q('findInput');
    const sel = window.getSelection();
    const picked = sel && !sel.isCollapsed && this.stage.contains(sel.anchorNode) ? sel.toString().replace(/\s+/g, ' ').trim() : '';
    if (picked && picked.length <= 120) input.value = picked;
    this.findBar.hidden = false;
    this.q('find').classList.add('active');
    input.focus();
    input.select();
    if (input.value && (this.search?.query !== input.value || this.search?.caseSensitive !== this.findCase)) void this.runSearch(input.value);
  }

  closeSearch() {
    this.findBar.hidden = true;
    this.q('find').classList.remove('active');
    this.searchToken = (this.searchToken || 0) + 1;
    this.search = null;
    this.pendingReveal = null;
    for (const layer of this.stage.querySelectorAll('.search-layer')) layer.innerHTML = '';
    this.updateFindCount();
    this.stage.focus({ preventScroll: true });
  }

  /** Text items of a page (the same strings the text layer draws), indexed for matching. Cached. */
  async pageText(page) {
    this.textCache ||= new Map();
    let entry = this.textCache.get(page);
    if (!entry) {
      const p = await this.pdfDocument.getPage(page);
      const content = await p.getTextContent();
      const items = content.items.filter((it) => it.str !== undefined).map((it) => it.str);
      entry = { items, index: buildPageIndex(items) };
      this.textCache.set(page, entry);
    }
    return entry;
  }

  /** Search every page in order; jump to the first hit at or after the current page as soon as it is found. */
  async runSearch(query) {
    const token = (this.searchToken = (this.searchToken || 0) + 1);
    for (const layer of this.stage.querySelectorAll('.search-layer')) layer.innerHTML = '';
    const state = (this.search = { query, caseSensitive: this.findCase, matches: [], index: -1, done: false });
    this.pendingReveal = null;
    if (!normalizeQuery(query) || !this.pdfDocument) { state.done = true; this.updateFindCount(); return; }
    this.updateFindCount();
    const from = this.current || 1;
    let jumped = false;
    for (let page = 1; page <= this.pageEls.length; page++) {
      let found = [];
      try {
        const { index } = await this.pageText(page);
        if (token !== this.searchToken) return;
        found = findInPage(index, query, { caseSensitive: state.caseSensitive });
      } catch {
        if (token !== this.searchToken) return;
      }
      if (!found.length) { if (page % 10 === 0) this.updateFindCount(); continue; }
      const first = state.matches.length;
      for (const m of found) state.matches.push({ ...m, page, rects: null });
      if (!jumped && page >= from) { jumped = true; state.index = first; this.revealMatch(); }
      else this.drawSearchPage(page);
      this.updateFindCount();
    }
    state.done = true;
    if (!jumped && state.matches.length) { state.index = 0; this.revealMatch(); }
    this.updateFindCount();
  }

  stepSearch(delta) {
    const s = this.search;
    if (!s?.matches.length) return;
    s.index = (s.index + delta + s.matches.length) % s.matches.length;
    this.revealMatch();
  }

  updateFindCount() {
    const box = this.q('findCount');
    const s = this.search;
    box.classList.remove('none');
    if (!s || !normalizeQuery(s.query)) box.textContent = '';
    else if (!s.matches.length) {
      box.textContent = s.done ? '无结果' : '查找中…';
      box.classList.toggle('none', s.done);
    } else box.textContent = `${s.index + 1} / ${s.matches.length}${s.done ? '' : '+'}`;
  }

  /** Boxes for a match, from the page's text layer (only possible once that page is painted). */
  matchRects(m, pageEl) {
    if (m.rects) return m.rects;
    const layer = pageEl?._paintedWidth ? pageEl._textLayer : null;
    const divs = layer?.textDivs;
    const a = divs?.[m.startItem]?.firstChild;
    const b = divs?.[m.endItem]?.firstChild;
    if (!a || !b) return null;
    try {
      const range = document.createRange();
      range.setStart(a, Math.min(m.startOffset, a.length));
      range.setEnd(b, Math.min(m.endOffset, b.length));
      m.rects = mergeLineRects(toPageRects([...range.getClientRects()], pageEl.getBoundingClientRect()));
    } catch {
      m.rects = [];
    }
    return m.rects;
  }

  drawSearchPage(page) {
    const pageEl = this.pageEls[page - 1];
    const s = this.search;
    if (!pageEl || !s) return;
    let layer = pageEl.querySelector('.search-layer');
    if (!layer) { layer = el('div', { class: 'search-layer', 'aria-hidden': 'true' }); pageEl.append(layer); }
    const current = s.matches[s.index];
    const pct = (n) => (n * 100).toFixed(3) + '%';
    const html = [];
    for (const m of s.matches) {
      if (m.page !== page) continue;
      const rects = this.matchRects(m, pageEl);
      if (!rects) continue;
      const cls = m === current ? 'sr current' : 'sr';
      for (const [x, y, w, h] of rects) html.push(`<div class="${cls}" style="left:${pct(x)};top:${pct(y)};width:${pct(w)};height:${pct(h)}"></div>`);
    }
    layer.innerHTML = html.join('');
  }

  revealMatch() {
    const s = this.search;
    const m = s?.matches[s.index];
    if (!m) return;
    if (this.lastMatchPage && this.lastMatchPage !== m.page) this.drawSearchPage(this.lastMatchPage);
    this.lastMatchPage = m.page;
    this.drawSearchPage(m.page);
    this.updateFindCount();
    const pageEl = this.pageEls[m.page - 1];
    if (!pageEl) return;
    const rects = this.matchRects(m, pageEl);
    if (rects?.length) {
      this.pendingReveal = null;
      this.scrollToFraction(pageEl, rects[0][1]);
    } else {
      // Not painted yet: go to the page; onPagePainted finishes the jump.
      this.pendingReveal = m;
      this.stage.scrollTo({ top: Math.max(0, pageEl.offsetTop - 8), behavior: 'instant' });
    }
  }

  /** Scroll so a spot on a page sits a third of the way down the view (no-op if it is already comfortably visible). */
  scrollToFraction(pageEl, y) {
    const target = pageEl.offsetTop + y * pageEl.offsetHeight;
    const top = this.stage.scrollTop, h = this.stage.clientHeight;
    if (target > top + h * 0.15 && target < top + h * 0.8) return;
    this.stage.scrollTo({ top: Math.max(0, target - h / 3), behavior: 'instant' });
  }

  /** Called by the PDF renderer when a page's canvas and text layer are ready. */
  onPagePainted(pageEl) {
    const page = Number(pageEl.dataset.page);
    if (this.search?.matches.some((m) => m.page === page)) this.drawSearchPage(page);
    const m = this.pendingReveal;
    if (m && m.page === page) {
      this.pendingReveal = null;
      const rects = this.matchRects(m, pageEl);
      if (rects?.length) this.scrollToFraction(pageEl, rects[0][1]);
    }
  }

  openMoreMenu(anchor) {
    const root = ctx.state.project?.root;
    const notePath = root ? this.notePath(root) : '';
    openMenu(anchor, [
      { label: '用外部程序打开', icon: 'external', onClick: () => ctx.api.openPath(this.file) },
      { label: '在访达中显示', icon: 'folder-open', onClick: () => ctx.api.showItemInFolder(this.file) },
      { label: '复制路径', icon: 'copy', onClick: () => copyText(this.file) },
      { separator: true },
      { label: '打开文献笔记', icon: 'square-pen', disabled: !notePath, onClick: () => this.openNote(notePath) },
      { label: '夜间护眼反色', icon: 'moon', checked: this.invert, onClick: () => { this.invert = !this.invert; this.applyInvert(); } }
    ], { minWidth: 210 });
  }

  /* -------------------------------------------------------------- excerpt */
  notePath(root) {
    return joinPath(root, `${LITERATURE_FOLDER}/${safeName(this.name.replace(/\.pdf$/i, ''))}.md`);
  }

  async openNote(notePath) {
    const st = await ctx.api.fs.stat(notePath).catch(() => null);
    if (!st?.ok) {
      toast({ type: 'info', title: '还没有文献笔记', body: '先高亮几段文字，再选「摘录」。' });
      return;
    }
    await ctx.app.openDocument(notePath);
  }

  /** Append highlights to 文献笔记/<paper>.md (created on first use) and mark them excerpted. */
  async excerpt(list) {
    const root = ctx.state.project?.root;
    if (!root) {
      toast({ type: 'info', title: '请先打开项目', body: '文献笔记会保存在项目的「文献笔记」文件夹里。' });
      return false;
    }
    const items = sortHighlights(list).filter((h) => h.text);
    if (!items.length) return false;
    const title = this.name.replace(/\.pdf$/i, '');
    const notePath = this.notePath(root);
    const inside = isPathInside(this.file, root);
    const link = inside ? (ctx.vault?.linkText?.({ rel: relPath(root, this.file) }) || relPath(root, this.file)) : '';
    const blocks = items.map((h) => excerptMarkdown(h, link)).join('\n');
    try {
      await appendToNote(notePath, literatureNoteHeader(title, link), blocks);
    } catch (err) {
      toast({ type: 'error', title: '摘录失败', body: err.message });
      return false;
    }
    for (const h of items) h.excerpted = true;
    this.renderDrawer();
    void this.saveHighlights();
    void ctx.sidebar?.refreshFiles?.();
    toast({
      type: 'success',
      title: `已摘录 ${items.length} 条到「${LITERATURE_FOLDER}/${safeName(title)}.md」`,
      body: inside ? '点击打开笔记' : 'PDF 不在项目文件夹里，笔记中没有跳回原文的链接。点击打开笔记',
      onClick: () => void ctx.app.openDocument(notePath)
    });
    return true;
  }
}

/** Append to a note, going through the open editor model when the note is open (keeps undo and dirty state right). */
async function appendToNote(notePath, header, blocks) {
  const doc = ctx.state.docs.get(notePath);
  if (doc?.model) {
    const model = doc.model;
    const text = model.getValue();
    const next = appendBlock(text || header, blocks);
    const line = model.getLineCount();
    const col = model.getLineMaxColumn(line);
    model.pushEditOperations([], [{ range: { startLineNumber: line, startColumn: col, endLineNumber: line, endColumn: col }, text: next.slice(text.length) }], () => null);
    await ctx.app.saveDocument(notePath, { silent: true });
    return;
  }
  const st = await ctx.api.fs.stat(notePath);
  let existing = '';
  if (st?.ok) {
    const res = await ctx.api.fs.read(notePath);
    if (!res?.ok) throw new Error(res?.error || '读取笔记失败');
    existing = res.text || '';
  }
  const res = await ctx.api.fs.write(notePath, appendBlock(existing || header, blocks));
  if (!res?.ok) throw new Error(res?.error || '写入笔记失败');
}

/** All open reader tabs. main.js decides which tab is active; this only shows/hides readers. */
export class ReaderManager {
  constructor() {
    this.readers = new Map();
    this.host = null;
    this.activePath = '';
  }

  init(host) {
    this.host = host;
    ctx.on('settings:changed', () => {
      for (const r of this.readers.values()) {
        const next = r.defaultInvert();
        if (next !== r.invert) { r.invert = next; r.applyInvert(); }
      }
    });
  }

  has(path) { return this.readers.has(path); }
  get(path) { return this.readers.get(path); }
  paths() { return [...this.readers.keys()]; }
  tabs() { return [...this.readers.values()].map((r) => ({ path: r.file, name: r.name, icon: 'ft-pdf', dirty: false, reader: true })); }

  /** Show (opening if needed) the reader for `path`; `page` jumps once it is loaded. */
  open(path, { page } = {}) {
    let r = this.readers.get(path);
    const fresh = !r;
    if (fresh) {
      r = new PdfReader(path);
      r.mount(this.host);
      this.readers.set(path, r);
    }
    this.show(path);
    if (fresh) r.loaded = r.load(page);
    else if (page) void r.loaded.then((ok) => ok && requestAnimationFrame(() => r.goToPage(page)));
    return r;
  }

  show(path) {
    for (const [p, r] of this.readers) if (p !== path) r.hide();
    this.host.hidden = false;
    this.readers.get(path)?.show();
    this.activePath = path;
  }

  hideAll() {
    for (const r of this.readers.values()) r.hide();
    if (this.host) this.host.hidden = true;
    this.activePath = '';
  }

  close(path) {
    const r = this.readers.get(path);
    if (!r) return;
    r.destroy();
    this.readers.delete(path);
    if (this.activePath === path) this.activePath = '';
    if (!this.readers.size && this.host) this.host.hidden = true;
  }

  closeAll() {
    for (const path of this.paths()) this.close(path);
  }
}
