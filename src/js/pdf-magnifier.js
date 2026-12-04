/**
 * PDF magnifier, after TeXstudio's: hold ⌥ (Alt) over a page and a lens shows the spot under
 * the mouse enlarged. The page is drawn once at the lens's zoom when the lens opens; moving
 * the mouse only moves the view of that drawing, so the lens follows without delay.
 *
 * The lens is a piece of glass: the enlarged page is a WebGL2 texture, the middle of the lens
 * shows it sharp, and the bevelled rim bends it, red and blue a little apart. The lens leans
 * into fast movement and settles. Without WebGL2 a flat lens is drawn on a 2D canvas instead.
 */
import { createQuadProgram, SD_ROUND_BOX, effectsLevel, motionAllowed } from './optics.js';

const ZOOM = 2.6;
const LENS_W = 300;
const LENS_H = 190;
const LENS_R = 46; // corner radius of the glass, as in layout.css
const BEVEL = 26; // width of the bending rim
const MAX_SIDE = 6144; // longest side of the enlarged page, in device pixels

const LENS_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_tex;
uniform vec2 u_size;     // the lens on screen, CSS px
uniform vec2 u_center;   // the point under the mouse, texture px from the page's top-left
uniform vec2 u_texSize;
uniform float u_perPx;   // texture px per CSS px inside the lens
uniform float u_rad;
uniform float u_bevel;   // 0: flat glass
${SD_ROUND_BOX}
vec3 page(vec2 t) {
  vec2 uv = t / u_texSize;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec3(1.0);
  return texture(u_tex, uv).rgb;
}
void main() {
  vec2 p = (v_uv - 0.5) * u_size;
  p.y = -p.y;
  vec2 bend = vec2(0.0);
  if (u_bevel > 0.0) {
    vec2 h = u_size * 0.5;
    float edge = clamp(1.0 + sdRoundBox(p, h, u_rad) / u_bevel, 0.0, 1.0);
    vec2 e = vec2(1.0, 0.0);
    vec2 grad = normalize(vec2(
      sdRoundBox(p + e.xy, h, u_rad) - sdRoundBox(p - e.xy, h, u_rad),
      sdRoundBox(p + e.yx, h, u_rad) - sdRoundBox(p - e.yx, h, u_rad)) + 1e-5);
    bend = -grad * pow(edge, 2.4) * u_bevel * 0.6;
  }
  vec2 at = u_center + p * u_perPx;
  vec2 off = bend * u_perPx;
  o = vec4(page(at + off * 1.09).r, page(at + off).g, page(at + off * 0.91).b, 1.0);
}`;

let active = null; // the view whose stage the mouse is over
let sticky = false; // turned on from the command palette: the lens stays until Esc
let held = false;
let lens = null;
let flatCanvas = null; // the 2D lens
let glass = null; // { canvas, gl, program, uniforms, maxSide } once WebGL2 works; false when it does not
let last = null; // { x, y, t } of the mouse
let speed = { x: 0, y: 0 }; // px per ms, smoothed
let lean = { x: 0, y: 0 }; // how far the lens is stretched along each axis
// The last two enlarged pages (each can be tens of MB, so no more are kept).
let cache = []; // [{ el, key, w, h, scale, canvas | tex }]
let pending = null;
let frame = 0;

function free(entry) {
  if (entry.canvas) { entry.canvas.width = 0; entry.canvas.height = 0; }
  if (entry.tex && glass) glass.gl.deleteTexture(entry.tex);
}

function dropCache() {
  for (const c of cache) free(c);
  cache = [];
}

function initGlass() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
  if (!gl) return false;
  const quad = createQuadProgram(gl, LENS_FS);
  if (!quad) return false;
  canvas.addEventListener('webglcontextlost', (e) => {
    // The textures are gone; go on with the flat lens.
    e.preventDefault();
    for (const c of cache) c.tex = null;
    cache = [];
    canvas.remove();
    glass = false;
    lens?.classList.remove('on');
  });
  return { canvas, gl, ...quad, maxSide: gl.getParameter(gl.MAX_TEXTURE_SIZE) };
}

function ensureLens() {
  if (lens) return;
  lens = document.createElement('div');
  lens.className = 'pdf-lens';
  lens.setAttribute('aria-hidden', 'true');
  flatCanvas = document.createElement('canvas');
  lens.append(flatCanvas);
  if (glass === null) glass = initGlass();
  if (glass) lens.append(glass.canvas);
  document.body.append(lens);
}

function hide() {
  held = false;
  sticky = false;
  pending = null;
  speed = { x: 0, y: 0 };
  lean = { x: 0, y: 0 };
  if (lens) lens.classList.remove('on');
  dropCache();
}

const showing = () => (held || sticky) && !document.documentElement.dataset.picking;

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
  scale = Math.min(scale, Math.min(MAX_SIDE, glass ? glass.maxSide : MAX_SIDE) / Math.max(widthPt, heightPt));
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
  const entry = { el, key, w: canvas.width, h: canvas.height, scale, canvas };
  if (glass) {
    // The glass reads the page from a texture; the drawing itself is no longer needed.
    const { gl } = glass;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, canvas);
    if (gl.getError() === gl.NO_ERROR) {
      entry.tex = tex;
      entry.canvas = null;
      canvas.width = 0;
      canvas.height = 0;
    } else {
      gl.deleteTexture(tex);
    }
  }
  for (const old of cache.filter((c) => c.el === el)) free(old);
  cache = [entry, ...cache.filter((c) => c.el !== el)];
  for (const old of cache.slice(2)) free(old);
  cache = cache.slice(0, 2);
  return entry;
}

/** The lens leans into the direction it is dragged, at most 6%, and settles when the mouse rests. */
function settle() {
  if (!motionAllowed()) { lean = { x: 0, y: 0 }; speed = { x: 0, y: 0 }; return false; }
  const want = { x: Math.min(0.06, Math.abs(speed.x) * 0.035), y: Math.min(0.06, Math.abs(speed.y) * 0.035) };
  lean.x += (want.x - lean.x) * 0.3;
  lean.y += (want.y - lean.y) * 0.3;
  speed.x *= 0.7;
  speed.y *= 0.7;
  const moving = lean.x > 0.002 || lean.y > 0.002 || Math.abs(speed.x) > 0.02 || Math.abs(speed.y) > 0.02;
  if (!moving) lean = { x: 0, y: 0 };
  return moving;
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
  const bw = Math.round(LENS_W * dpr);
  const bh = Math.round(LENS_H * dpr);
  const moving = settle();
  const sx = 1 + lean.x - lean.y * 0.4;
  const sy = 1 + lean.y - lean.x * 0.4;
  // The point under the mouse, in the enlarged page's pixels, goes to the middle of the lens.
  const cx = ((last.x - rect.left) / rect.width) * art.w;
  const cy = ((last.y - rect.top) / rect.height) * art.h;
  // The lens shows LENS_W / ZOOM screen pixels of the page; in the enlarged page that is this many pixels.
  const perLensPx = art.w / rect.width / ZOOM;
  const filter = getComputedStyle(el.querySelector('canvas, img') || el).filter;
  if (art.tex && glass) {
    const { canvas, gl, program, uniforms } = glass;
    if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
    gl.viewport(0, 0, bw, bh);
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, art.tex);
    gl.uniform1i(uniforms.u_tex, 0);
    gl.uniform2f(uniforms.u_size, LENS_W * sx, LENS_H * sy);
    gl.uniform2f(uniforms.u_center, cx, cy);
    gl.uniform2f(uniforms.u_texSize, art.w, art.h);
    gl.uniform1f(uniforms.u_perPx, perLensPx);
    gl.uniform1f(uniforms.u_rad, LENS_R);
    gl.uniform1f(uniforms.u_bevel, effectsLevel() === 'off' ? 0 : BEVEL);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    canvas.style.filter = filter;
    canvas.hidden = false;
    flatCanvas.hidden = true;
  } else if (art.canvas) {
    flatCanvas.width = bw;
    flatCanvas.height = bh;
    const g = flatCanvas.getContext('2d', { alpha: false });
    g.fillStyle = '#fff';
    g.fillRect(0, 0, bw, bh);
    const w = LENS_W * sx * perLensPx;
    const h = LENS_H * sy * perLensPx;
    g.imageSmoothingQuality = 'high';
    g.drawImage(art.canvas, cx - w / 2, cy - h / 2, w, h, 0, 0, bw, bh);
    flatCanvas.style.filter = filter;
    flatCanvas.hidden = false;
    if (glass) glass.canvas.hidden = true;
  } else {
    return;
  }
  lens.style.transform = `translate(${Math.round(last.x - LENS_W / 2)}px, ${Math.round(last.y - LENS_H / 2)}px) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
  lens.classList.add('on');
  if (moving) schedule();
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
    const t = performance.now();
    if (last && t > last.t) {
      const dt = Math.min(64, t - last.t);
      speed.x += ((e.clientX - last.x) / dt - speed.x) * 0.5;
      speed.y += ((e.clientY - last.y) / dt - speed.y) * 0.5;
    }
    last = { x: e.clientX, y: e.clientY, t };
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
