/**
 * Colour loupe for PDF pages: a round glass shows the 7 × 7 pixels under the mouse enlarged, with
 * the middle one marked and its colour written below. A click copies the colour as #RRGGBB;
 * ⇧-click copies a \definecolor line for the preamble. Esc or a click elsewhere puts it away.
 * It reads the page's own pixels, so night inversion does not change what is picked.
 * After continuity-craft's optical colour loupe (MIT, see THIRD_PARTY_NOTICES.md).
 */
import { copyText, toast } from './util.js';

const CELLS = 7;
const SIZE = 112; // px, the glass
const CELL = SIZE / CELLS;

let on = false;
let node = null;
let glassCtx = null;
let chip = null;
let code = null;
let scratch = null; // CELLS × CELLS canvas the pixels are copied to
let hex = '';
let last = null;
let frame = 0;

function build() {
  if (node) return;
  node = document.createElement('div');
  node.className = 'pdf-loupe';
  node.setAttribute('aria-hidden', 'true');
  node.innerHTML = `<div class="pl-glass"><canvas width="${SIZE * 2}" height="${SIZE * 2}"></canvas><i class="pl-mark"></i></div>
    <div class="pl-hex"><i class="pl-chip"></i><span></span></div>`;
  glassCtx = node.querySelector('canvas').getContext('2d');
  chip = node.querySelector('.pl-chip');
  code = node.querySelector('.pl-hex span');
  scratch = document.createElement('canvas');
  scratch.width = CELLS;
  scratch.height = CELLS;
  document.body.append(node);
}

/** The page drawing under the point: the sharp detail canvas where it covers the point, else the page canvas or image. */
function sourceAt(x, y) {
  const page = document.elementFromPoint(x, y)?.closest?.('.pdf-page');
  if (!page) return null;
  const inside = (el) => {
    const r = el.getBoundingClientRect();
    return x >= r.left && x < r.right && y >= r.top && y < r.bottom ? r : null;
  };
  for (const el of [...page.querySelectorAll('canvas.pdf-detail'), ...page.querySelectorAll('canvas:not(.pdf-detail), img')]) {
    const r = inside(el);
    const w = el.naturalWidth || el.width;
    const h = el.naturalHeight || el.height;
    if (r && w && h) return { el, px: Math.floor(((x - r.left) / r.width) * w), py: Math.floor(((y - r.top) / r.height) * h) };
  }
  return null;
}

function paint() {
  frame = 0;
  if (!on || !last) return;
  const src = sourceAt(last.x, last.y);
  if (!src) { node.classList.remove('on'); hex = ''; return; }
  let data;
  try {
    const g = scratch.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff';
    g.fillRect(0, 0, CELLS, CELLS);
    const half = (CELLS - 1) / 2;
    g.drawImage(src.el, src.px - half, src.py - half, CELLS, CELLS, 0, 0, CELLS, CELLS);
    data = g.getImageData(0, 0, CELLS, CELLS).data;
  } catch {
    node.classList.remove('on');
    hex = '';
    return;
  }
  const s = 2; // the glass canvas is drawn at twice its CSS size
  glassCtx.clearRect(0, 0, SIZE * s, SIZE * s);
  for (let j = 0; j < CELLS; j++) {
    for (let i = 0; i < CELLS; i++) {
      const k = (j * CELLS + i) * 4;
      glassCtx.fillStyle = `rgb(${data[k]},${data[k + 1]},${data[k + 2]})`;
      glassCtx.fillRect(Math.floor(i * CELL * s), Math.floor(j * CELL * s), Math.ceil(CELL * s), Math.ceil(CELL * s));
    }
  }
  // A grid that shows on light and dark pixels alike.
  glassCtx.lineWidth = 1;
  for (const stroke of ['rgba(0,0,0,0.12)', 'rgba(255,255,255,0.16)']) {
    glassCtx.strokeStyle = stroke;
    const o = stroke.startsWith('rgba(0') ? 0.5 : 1.5;
    glassCtx.beginPath();
    for (let k = 1; k < CELLS; k++) {
      const p = Math.floor(k * CELL * s) + o;
      glassCtx.moveTo(p, 0); glassCtx.lineTo(p, SIZE * s);
      glassCtx.moveTo(0, p); glassCtx.lineTo(SIZE * s, p);
    }
    glassCtx.stroke();
  }
  const mid = (Math.floor(CELLS / 2) * CELLS + Math.floor(CELLS / 2)) * 4;
  hex = [data[mid], data[mid + 1], data[mid + 2]].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
  chip.style.background = '#' + hex;
  code.textContent = '#' + hex;
  node.style.transform = `translate(${Math.round(last.x)}px, ${Math.round(last.y)}px)`;
  node.classList.add('on');
}

function schedule() {
  if (!frame) frame = requestAnimationFrame(paint);
}

function onMove(e) {
  last = { x: e.clientX, y: e.clientY };
  schedule();
}

function onClick(e) {
  if (!on) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.type !== 'click') return; // swallow mousedown / dblclick so the page does not select text or jump
  const picked = hex && sourceAt(e.clientX, e.clientY) ? hex : '';
  const asDefine = e.shiftKey;
  stopLoupe();
  if (!picked) return;
  const text = asDefine ? `\\definecolor{picked}{HTML}{${picked}}` : '#' + picked;
  void copyText(text).then(() => toast({ type: 'success', title: '已复制 ' + text, timeout: 2200 }));
}

function onKey(e) {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  e.stopPropagation();
  stopLoupe();
}

const CLICKS = ['click', 'mousedown', 'dblclick', 'contextmenu'];

function stopLoupe() {
  if (!on) return;
  on = false;
  delete document.documentElement.dataset.picking;
  node?.classList.remove('on');
  window.removeEventListener('mousemove', onMove, true);
  for (const type of CLICKS) window.removeEventListener(type, onClick, true);
  window.removeEventListener('keydown', onKey, true);
  window.removeEventListener('blur', stopLoupe);
}

/** Turns the loupe on or off; returns whether it is now on. */
export function togglePdfLoupe() {
  if (on) { stopLoupe(); return false; }
  build();
  on = true;
  hex = '';
  document.documentElement.dataset.picking = '1';
  window.addEventListener('mousemove', onMove, true);
  for (const type of CLICKS) window.addEventListener(type, onClick, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('blur', stopLoupe);
  if (last) schedule();
  return true;
}
