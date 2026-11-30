/**
 * PDF magnifier, after TeXstudio's: hold ⌥ (Alt) over a page and a lens shows the spot under
 * the mouse enlarged. The page is drawn once at the lens's zoom when the lens opens; moving
 * the mouse only copies from that drawing, so the lens follows without delay.
 */
const ZOOM = 2.6;
const LENS_W = 300;
const LENS_H = 190;
const MAX_SIDE = 6144; // longest side of the enlarged page, in device pixels

let active = null; // the view whose stage the mouse is over
let sticky = false; // turned on from the command palette: the lens stays until Esc
let held = false;
let lens = null;
let lensCanvas = null;
let last = null; // { x, y } of the mouse
// The last two enlarged pages (each can be tens of MB, so no more are kept).
let cache = []; // [{ el, key, canvas, scale }]
let pending = null;
let frame = 0;

function ensureLens() {
  if (lens) return;
  lens = document.createElement('div');
  lens.className = 'pdf-lens';
  lens.setAttribute('aria-hidden', 'true');
  lensCanvas = document.createElement('canvas');
  lens.append(lensCanvas);
  document.body.append(lens);
}

function hide() {
  held = false;
  sticky = false;
  pending = null;
  if (lens) lens.classList.remove('on');
  for (const c of cache) { c.canvas.width = 0; c.canvas.height = 0; }
  cache = [];
}

const showing = () => held || sticky;

function pageAt(x, y) {
  const el = document.elementFromPoint(x, y)?.closest?.('.pdf-page');
  return el && active?.stage?.contains(el) ? el : null;
}

/** The page drawn at the lens's zoom, made once per page, zoom and pixel ratio. */
async function enlarged(view, el, rect) {
  const widthPt = Number(el.dataset.widthPt) || rect.width;
  const dpr = window.devicePixelRatio || 1;
  let scale = (rect.width / widthPt) * ZOOM * dpr;
  const heightPt = Number(el.dataset.heightPt) || widthPt * (rect.height / rect.width);
  scale = Math.min(scale, MAX_SIDE / Math.max(widthPt, heightPt));
  const key = `${view.pdfIdentity || ''}|${el.dataset.page}|${scale.toFixed(3)}`;
  const hit = cache.find((c) => c.el === el && c.key === key);
  if (hit) return hit;
  const canvas = document.createElement('canvas');
  const doc = view.pdfDocument;
  if (doc) {
    const page = await doc.getPage(Number(el.dataset.page));
    const viewport = page.getViewport({ scale });
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvasContext: canvas.getContext('2d', { alpha: false }), viewport, background: 'white' }).promise;
  } else {
    // A page shown as an image: enlarge its pixels.
    const src = el.querySelector('canvas, img');
    if (!src) return null;
    canvas.width = src.naturalWidth || src.width;
    canvas.height = src.naturalHeight || src.height;
    canvas.getContext('2d').drawImage(src, 0, 0);
    scale = canvas.width / widthPt;
  }
  const entry = { el, key, canvas, scale };
  for (const old of cache.filter((c) => c.el === el)) { old.canvas.width = 0; old.canvas.height = 0; }
  cache = [entry, ...cache.filter((c) => c.el !== el)];
  for (const old of cache.slice(2)) { old.canvas.width = 0; old.canvas.height = 0; }
  cache = cache.slice(0, 2);
  return entry;
}

async function paint() {
  frame = 0;
  if (!showing() || !last || !active) { lens?.classList.remove('on'); return; }
  const el = pageAt(last.x, last.y);
  if (!el) { lens?.classList.remove('on'); return; }
  ensureLens();
  const rect = el.getBoundingClientRect();
  const request = (pending = {});
  const art = await enlarged(active, el, rect).catch(() => null);
  if (request !== pending || !showing() || !art) return;
  const dpr = window.devicePixelRatio || 1;
  lensCanvas.width = Math.round(LENS_W * dpr);
  lensCanvas.height = Math.round(LENS_H * dpr);
  const g = lensCanvas.getContext('2d', { alpha: false });
  g.fillStyle = '#fff';
  g.fillRect(0, 0, lensCanvas.width, lensCanvas.height);
  // The point under the mouse, in the enlarged page's pixels, goes to the middle of the lens.
  const fx = (last.x - rect.left) / rect.width;
  const fy = (last.y - rect.top) / rect.height;
  const cx = fx * art.canvas.width;
  const cy = fy * art.canvas.height;
  // The lens shows LENS_W / ZOOM screen pixels of the page; in the enlarged page that is this many pixels.
  const perScreenPx = art.canvas.width / rect.width;
  const w = (LENS_W / ZOOM) * perScreenPx;
  const h = (LENS_H / ZOOM) * perScreenPx;
  g.imageSmoothingQuality = 'high';
  g.drawImage(art.canvas, cx - w / 2, cy - h / 2, w, h, 0, 0, lensCanvas.width, lensCanvas.height);
  lensCanvas.style.filter = getComputedStyle(el.querySelector('canvas, img') || el).filter;
  lens.style.transform = `translate(${Math.round(last.x - LENS_W / 2)}px, ${Math.round(last.y - LENS_H / 2)}px)`;
  lens.classList.add('on');
}

function schedule() {
  if (!frame) frame = requestAnimationFrame(() => void paint());
}

/** Lets the lens work over `view.stage` (the preview or a reader tab). */
export function attachMagnifier(view) {
  const stage = view?.stage;
  if (!stage || stage.__folioLens) return;
  stage.__folioLens = true;
  stage.addEventListener('mousemove', (e) => {
    active = view;
    last = { x: e.clientX, y: e.clientY };
    held = e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey;
    if (showing()) schedule(); else lens?.classList.remove('on');
  });
  stage.addEventListener('mouseleave', () => { if (lens) lens.classList.remove('on'); held = false; });
  stage.addEventListener('scroll', () => { if (showing()) schedule(); }, { passive: true });
}

let keysBound = false;
function bindKeys() {
  if (keysBound) return;
  keysBound = true;
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && sticky) { hide(); return; }
    if (e.key === 'Alt' && active && last && pageAt(last.x, last.y)) { held = true; schedule(); }
  });
  window.addEventListener('keyup', (e) => { if (e.key === 'Alt') { held = false; if (!sticky) lens?.classList.remove('on'); } });
  window.addEventListener('blur', hide);
}

/** From the command palette: the lens follows the mouse over PDF pages until Esc. */
export function toggleStickyMagnifier() {
  bindKeys();
  sticky = !sticky;
  if (!sticky) hide();
  else if (last) schedule();
  return sticky;
}

bindKeys();
