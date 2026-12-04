/**
 * PDF preview pane: rasterized pages from pdftocairo, zoom / fit-width,
 * night inversion, page tracking and SyncTeX reverse search.
 */
import { ctx } from './ctx.js';
import { $, clamp, escapeHtml } from './util.js';
import {openVectorPdf,disposeVectorPdf} from './pdf-viewer.js';
import { attachMagnifier } from './pdf-magnifier.js';

export class PreviewController {
  constructor() {
    this.pages = [];
    this.zoom = 1;
    this.current = 1;
    this.stage = null;
    this.pageEls = [];
    this.invert = false;
    this.renderToken = 0;
  }

  init() {
    this.stage = $('#previewStage');
    this.zoomLabel = $('#zoomLabel');
    this.pageCurrent = $('#pageCurrent');
    this.pageTotal = $('#pageTotal');
    this.progress = $('#previewProgress');
    this.placeholder = $('#previewPlaceholder');
    this.invert = this.defaultInvert();
    this.applyInvert();

    this.stage.addEventListener('scroll', () => this.onScroll(), { passive: true });
    this.stage.addEventListener('dblclick', (e) => this.onDoubleClick(e));
    this.bindPinchZoom();
    attachMagnifier(this);
    window.addEventListener('resize', () => this.relayout());
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => { cancelAnimationFrame(this.resizeFrame); this.resizeFrame = requestAnimationFrame(() => this.relayout()); });
      this.resizeObserver.observe(this.stage);
    }

    ctx.on('settings:changed', () => {
      const next = this.defaultInvert();
      if (next !== this.invert) {
        this.invert = next;
        this.applyInvert();
      }
    });
  }

  defaultInvert() {
    const s = ctx.state.settings;
    if (!s) return ctx.state.theme === 'dark';
    return !!(s.appearance?.pdfInvertInDark && ctx.state.theme === 'dark');
  }

  applyInvert() {
    if (!this.stage) return;
    this.stage.closest('.preview')?.setAttribute('data-pdf-invert', this.invert ? '1' : '0');
    $('#invertBtn')?.classList.toggle('active', this.invert);
  }

  toggleInvert() {
    this.invert = !this.invert;
    this.applyInvert();
    ctx.state.settings.appearance.pdfInvertInDark = this.invert;
    ctx.api.settings.set('appearance.pdfInvertInDark', this.invert);
  }

  showPlaceholder(text) {
    if (!this.placeholder) return;
    this.placeholder.classList.remove('hidden');
    const hint = $('#previewHint');
    if (hint && text) hint.textContent = text;
    this.placeholder.style.display = 'flex';
  }

  hidePlaceholder() {
    if (this.placeholder) this.placeholder.style.display = 'none';
  }

  setBusy(busy) {
    this.progress?.classList.toggle('active', !!busy);
  }

  /** Render a build result's page list. */
  render(pages, options = {}) {
    if (!this.stage) return;
    const position=options.keepZoom?this.capturePosition():null;
    disposeVectorPdf(this);
    this.pages = Array.isArray(pages) ? pages : [];
    this.pageEls = [];
    this.renderToken++;
    if (!this.pages.length) {
      this.stage.querySelectorAll('.pdf-page').forEach((n) => n.remove());
      this.showPlaceholder(options.hint || '编译后在此显示 PDF 预览');
      this.pageCurrent.textContent = '–';
      this.pageTotal.textContent = '–';
      return;
    }
    this.hidePlaceholder();
    this.stage.querySelectorAll('.pdf-page').forEach((n) => n.remove());
    const token = this.renderToken;
    const frag = document.createDocumentFragment();
    for (const page of this.pages) {
      const pageEl = document.createElement('div');
      pageEl.className = 'pdf-page';
      pageEl.dataset.page = String(page.index);
      pageEl.dataset.widthPt = String(page.widthPt);
      pageEl.dataset.heightPt = String(page.heightPt);
      pageEl.style.aspectRatio = `${page.width} / ${page.height}`;
      const img = document.createElement('img');
      img.src = ctx.api.assetUrl(page.file);
      img.alt = `第 ${page.index} 页`;
      img.loading = page.index <= 3 ? 'eager' : 'lazy';
      img.draggable = false;
      pageEl.appendChild(img);
      const badge = document.createElement('span');
      badge.className = 'page-no';
      badge.textContent = `${page.index}`;
      pageEl.appendChild(badge);
      for (const link of page.links || []) {
        const anchor = document.createElement('a');
        anchor.className = 'pdf-link';
        anchor.href = '#';
        anchor.style.left = (link.x * 100).toFixed(3) + '%';
        anchor.style.top = (link.y * 100).toFixed(3) + '%';
        anchor.style.width = Math.max(0.8, link.w * 100).toFixed(3) + '%';
        anchor.style.height = Math.max(0.8, link.h * 100).toFixed(3) + '%';
        anchor.title = link.url ? link.url : `跳转到第 ${link.page} 页`;
        anchor.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (link.url) ctx.api.openExternal(link.url);
          else if (link.page) this.scrollToPage(link.page);
        });
        anchor.addEventListener('dblclick', (e) => e.stopPropagation());
        pageEl.appendChild(anchor);
      }
      frag.appendChild(pageEl);
      this.pageEls.push(pageEl);
    }
    this.stage.appendChild(frag);
    this.pageTotal.textContent = String(this.pages.length);
    this.zoom = options.keepZoom ? this.zoom : 1;
    this.relayout();
    if (options.scrollToPage) this.scrollToPage(options.scrollToPage);
    else this.restorePosition(position);
  }

  relayout() {
    if (!this.stage || !this.pageEls.length) return;
    const style = getComputedStyle(this.stage);
    const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const gutter = 0;
    const fitWidth = Math.max(120, this.stage.clientWidth - padding - gutter);
    // A whole number of screen pixels wide, so the page's pixels map one to one onto the screen.
    const dpr = window.devicePixelRatio || 1;
    const pageWidth = Math.round(clamp(fitWidth * this.zoom, 120, 4000) * dpr) / dpr;
    const position=this.capturePosition();
    let changed=false;
    for (const el of this.pageEls) {if(el.style.width!==pageWidth+'px')changed=true;el.style.width = pageWidth + 'px';}
    if(position)this.restorePosition(position);
    // While a pinch is under way the pages keep their stretched pixels; endPinch redraws them.
    if(changed&&!this.pinching)this.drawVector?.();
    this.zoomLabel.textContent = Math.round(this.zoom * 100) + '%';
    this.onScroll();
    this.scheduleDetail?.();
  }

  setZoom(z) {
    this.zoom = clamp(z, 0.35, 3);
    this.relayout();
  }

  /**
   * Trackpad pinch. Chromium delivers it as wheel events with ctrlKey set (Ctrl + mouse wheel
   * gives the same), deltaY being -100·ln(scale). Zoom around the pointer; the pages show their
   * current pixels stretched while the fingers move and are redrawn sharp once they stop.
   */
  bindPinchZoom() {
    this.stage.addEventListener('wheel', (e) => this.onPinch(e), { passive: false });
  }

  onPinch(e) {
    if (!e.ctrlKey || !this.pageEls.length) return;
    e.preventDefault();
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
    // A mouse notch is ~100: cap each event so Ctrl + wheel moves in steps like the buttons.
    const next = clamp(this.zoom * Math.exp(-clamp(delta, -25, 25) / 100), 0.35, 3);
    clearTimeout(this.pinchTimer);
    this.pinchTimer = setTimeout(() => this.endPinch(), 180);
    if (Math.abs(next - this.zoom) < 1e-4) return;
    const anchor = this.anchorAt(e.clientX, e.clientY);
    this.pinching = true;
    this.stage.classList.add('pinching');
    this.setZoom(next);
    this.keepAnchor(anchor);
  }

  endPinch() {
    if (!this.pinching) return;
    this.pinching = false;
    this.stage.classList.remove('pinching');
    this.drawVector?.();
  }

  /** The page point under (x, y), as fractions of the page box. */
  anchorAt(x, y) {
    let el = document.elementFromPoint(x, y)?.closest?.('.pdf-page');
    if (!this.pageEls.includes(el)) {
      el = null;
      let best = Infinity;
      for (const page of this.pageEls) {
        const r = page.getBoundingClientRect();
        const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
        if (d < best) { best = d; el = page; }
        if (r.top > y) break;
      }
    }
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { el, x, y, fx: (x - r.left) / Math.max(1, r.width), fy: (y - r.top) / Math.max(1, r.height) };
  }

  /** Scroll so the anchored page point is back under the pointer. */
  keepAnchor(a) {
    if (!a) return;
    const r = a.el.getBoundingClientRect();
    this.stage.scrollLeft += r.left + a.fx * r.width - a.x;
    this.stage.scrollTop += r.top + a.fy * r.height - a.y;
  }

  zoomIn() {
    this.setZoom(this.zoom * 1.15);
  }
  zoomOut() {
    this.setZoom(this.zoom / 1.15);
  }
  fitWidth() {
    this.setZoom(1);
  }

  onScroll() {
    if (!this.pageEls.length) return;
    const scrollTop = this.stage.scrollTop + 80;
    let current = 1;
    for (const el of this.pageEls) {
      if (el.offsetTop <= scrollTop) current = Number(el.dataset.page);
      else break;
    }
    if (current !== this.current) {
      this.current = current;
      this.pageCurrent.textContent = String(current);
    }
  }

  scrollToPage(page) {
    const el = this.pageEls.find((p) => Number(p.dataset.page) === page);
    if (el) {
      this.stage.scrollTo({ top: el.offsetTop - 8, behavior: 'smooth' });
      el.classList.add('synctex-target');
      setTimeout(() => el.classList.remove('synctex-target'), 1500);
    }
  }

  nextPage() {
    this.scrollToPage(Math.min(this.pages.length, this.current + 1));
  }
  prevPage() {
    this.scrollToPage(Math.max(1, this.current - 1));
  }

  /**
   * Flash the forward-SyncTeX hit: `boxes` are the typeset lines ({left, top, width, height} in
   * PDF points from the page's top-left); without them, one box at x/y (its top-left).
   * Returns the first box's element (it lives for the length of the flash), or null.
   */
  flashAt(page, x, y, height = 12, width = 0, boxes = null) {
    const el = this.pageEls.find((p) => Number(p.dataset.page) === page);
    if (!el) return null;
    let first = null;
    this.scrollToPage(page);
    const widthPt = Number(el.dataset.widthPt) || 1;
    const rect = el.getBoundingClientRect();
    const scale = rect.width / widthPt;
    const list = (Array.isArray(boxes) && boxes.length ? boxes : [{ left: x, top: y, width: width || 160, height: height || 12 }])
      .filter((b) => !b.page || b.page === page);
    for (const b of list) {
      const box = document.createElement('div');
      box.className = 'synctex-flash';
      // A little air around the glyphs, as a text selection has.
      box.style.left = Math.max(0, b.left * scale - 2) + 'px';
      box.style.top = Math.max(0, b.top * scale - 2) + 'px';
      box.style.width = Math.max(12, b.width * scale + 4) + 'px';
      box.style.height = Math.max(6, b.height * scale + 4) + 'px';
      el.appendChild(box);
      first ||= box;
      setTimeout(() => box.remove(), 1700);
    }
    // vertical center for tall pages
    const stageRect = this.stage.getBoundingClientRect();
    const targetTop = rect.top - stageRect.top + this.stage.scrollTop + y * scale - this.stage.clientHeight / 3;
    this.stage.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
    return first;
  }

  /** A point of a page (in PDF points from its top-left) as a place in the window, kept inside the stage. */
  pagePoint(page, xPt, yPt) {
    const el = this.pageEls.find((p) => Number(p.dataset.page) === page);
    if (!el?.isConnected) return null;
    const rect = el.getBoundingClientRect();
    const box = this.stage.getBoundingClientRect();
    if (!rect.width || !box.width || !box.height) return null;
    const x = rect.left + (xPt / (Number(el.dataset.widthPt) || 1)) * rect.width;
    const y = rect.top + (yPt / (Number(el.dataset.heightPt) || 1)) * rect.height;
    return { x: clamp(x, box.left + 4, box.right - 4), y: clamp(y, box.top + 4, box.bottom - 4) };
  }

  async runInverseSync(page, xPt, yPt) {
    const token = this.renderToken;
    let res;
    try {
      res = ctx.state.overleafLive?.active
        ? await ctx.api.overleaf.liveSyncInverse(page, xPt, yPt)
        : await ctx.api.tex.synctexInverse(page, xPt, yPt);
    } catch (err) {
      res = { ok: false, error: err?.message || String(err) };
    }
    if (token !== this.renderToken) return;
    if (!res || !res.ok) {
      ctx.emit('toast', { type: 'warn', title: '反向定位未命中', body: (res && res.error) || '请确认已使用 -synctex=1 编译' });
      return;
    }
    if (ctx.state.isPdfPopout) {
      await ctx.api.pdf.popoutGoto({ file: res.file, line: res.line, column: Math.max(1, res.column || 1), flash: true, synctex: true });
      return;
    }
    ctx.cmd('editor.goto', {
      file: res.file, line: res.line, column: Math.max(1, res.column || 1), flash: true, synctex: true,
      wireFrom: () => this.pagePoint(page, xPt, yPt)
    });
  }

  async onDoubleClick(event) {
    if (this.standalone) return;
    const pageEl = event.target.closest('.pdf-page');
    if (!pageEl) return;
    const rect = pageEl.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;
    const widthPt = Number(pageEl.dataset.widthPt) || 1;
    const heightPt = Number(pageEl.dataset.heightPt) || 1;
    const xPt = (px / rect.width) * widthPt;
    const yPt = (py / rect.height) * heightPt;
    const page = Number(pageEl.dataset.page);
    await this.runInverseSync(page, xPt, yPt);
  }

  async syncInverseFromViewport() {
    if (this.standalone || !this.stage || !this.pageEls.length) {
      ctx.emit('toast', { type: 'warn', title: '反向定位不可用', body: '请先编译生成 PDF 预览' });
      return;
    }
    const stageRect = this.stage.getBoundingClientRect();
    const probeY = stageRect.top + stageRect.height * 0.35;
    let targetEl = this.pageEls[Math.max(0, (this.current || 1) - 1)] || this.pageEls[0];
    for (const el of this.pageEls) {
      const r = el.getBoundingClientRect();
      if (r.top <= probeY && r.bottom >= probeY) { targetEl = el; break; }
    }
    const rect = targetEl.getBoundingClientRect();
    const widthPt = Number(targetEl.dataset.widthPt) || 595;
    const heightPt = Number(targetEl.dataset.heightPt) || 842;
    const relY = clamp((probeY - rect.top) / Math.max(1, rect.height), 0.05, 0.95);
    const xPt = widthPt * 0.5;
    const yPt = relY * heightPt;
    const page = Number(targetEl.dataset.page) || 1;
    await this.runInverseSync(page, xPt, yPt);
  }

  showFailure(message) {
    this.showPlaceholder(message || '编译失败，请查看问题面板');
  }

  clear() {
    this.renderToken++;
    disposeVectorPdf(this);
    this.pdfFile='';this.pdfIdentity='';this.standalone=false;
    this.documentAt=0;
    this.pages = [];
    this.pageEls = [];
    this.stage?.querySelectorAll('.pdf-page').forEach((n) => n.remove());
    this.stage?.querySelectorAll('.md-preview').forEach(n=>n.remove());
    this.showPlaceholder('编译后在此显示 PDF 预览');
    this.pageCurrent.textContent = '–';
    this.pageTotal.textContent = '–';
    this.updateDocumentStatus('');
  }

  capturePosition(){
    if(!this.pageEls.length)return null;
    const top=this.stage.scrollTop;
    let el=this.pageEls[0];for(const item of this.pageEls){if(item.offsetTop<=top+8)el=item;else break;}
    return {page:Number(el.dataset.page),ratio:(top-el.offsetTop)/Math.max(1,el.offsetHeight),left:this.stage.scrollLeft};
  }
  restorePosition(position){
    const page=position?Math.min(position.page,this.pageEls.length):1;
    const el=this.pageEls[page-1];
    this.stage.scrollTo({top:position&&el?Math.max(0,el.offsetTop+position.ratio*el.offsetHeight):0,left:position?.left||0,behavior:'instant'});
    this.current=page;this.pageCurrent.textContent=String(page);this.onScroll();
  }
  openPdf(file,options={}){
    if (!ctx.state.isPdfPopout && file) {
      void ctx.api.pdf?.popoutUpdate?.({
        file,
        identity: options.identity || file,
        standalone: Boolean(options.standalone),
        at: options.at || Date.now(),
        title: `${ctx.state.project?.name ? ctx.state.project.name + ' — ' : ''}PDF 预览`,
        overleafLive: Boolean(ctx.state.overleafLive?.active)
      }).catch?.(() => {});
    }
    return openVectorPdf(this,file,options);
  }
  updateDocumentStatus(text,at){
    const status=$('#pdfDocumentStatus');if(!status)return;
    if(at!==undefined)this.documentAt=at;
    const time = this.documentAt ? new Date(this.documentAt).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit',hour12:false}) : '';
    status.textContent=text+(time?' · '+time:'');status.title=this.pdfFile||'';status.hidden=!text;
  }

  /** Point the preview at an arbitrary PDF (kept for future pdf.js integration). */
  currentPdf() {
    return this.pdfFile || ctx.state.build.result?.pdf || '';
  }
}
