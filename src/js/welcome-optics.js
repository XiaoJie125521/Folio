/**
 * The welcome page's optics, drawn behind its text:
 *   - a field of dots that the pointer pulls towards itself and lights in the palette's accent;
 *   - the recent projects as cards that tilt under the pointer, their text and icon on planes
 *     of their own (the tilt and the planes are in effects.css; this file feeds them the pointer).
 * The field is one WebGL2 shader, so nothing is uploaded per frame, and a frame is drawn only
 * while something moves. Without WebGL2 a still dot pattern (effects.css) stands in.
 * After continuity-craft's magnetic field and depth card (MIT, see THIRD_PARTY_NOTICES.md).
 * (A pane of reeded glass over the field was tried and taken out: with only dots behind it,
 * it read as a row of vertical lines, not as glass.)
 */
import { createQuadProgram, effectsLevel, motionAllowed, tokenRgb } from './optics.js';

const SPACING = 22; // px between dots

const FIELD_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform vec2 u_res;      // canvas, CSS px
uniform vec2 u_ptr;      // pointer, CSS px from the top-left
uniform float u_pull;    // 0..1: how strongly the pointer acts
uniform vec3 u_ink;
uniform vec3 u_accent;
uniform float u_dotA;    // opacity of a dot at rest

const float SP = ${SPACING.toFixed(1)};

// The dots near p, premultiplied.
vec4 dots(vec2 p) {
  vec2 cell = floor(p / SP + 0.5);
  vec4 best = vec4(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 home = (cell + vec2(float(i), float(j))) * SP;
      vec2 to = u_ptr - home;
      float dist = length(to);
      float near = exp(-dist * dist / (104.0 * 104.0)) * u_pull;
      vec2 at = home + (dist > 0.1 ? to / dist : vec2(0.0)) * near * 7.0;
      float rad = 1.0 + near * 1.7;
      float a = smoothstep(rad + 0.6, rad - 0.6, length(p - at)) * mix(u_dotA, 0.92, near);
      if (a > best.a) best = vec4(mix(u_ink, u_accent, smoothstep(0.04, 0.5, near)) * a, a);
    }
  }
  return best;
}

void main() {
  o = dots(vec2(v_uv.x, 1.0 - v_uv.y) * u_res);
}`;

export function initWelcomeOptics(host) {
  if (!host || host.__folioOptics) return;
  host.__folioOptics = true;

  const canvas = document.createElement('canvas');
  canvas.className = 'empty-field';
  canvas.setAttribute('aria-hidden', 'true');
  host.prepend(canvas);

  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
  const quad = gl && createQuadProgram(gl, FIELD_FS);
  if (!quad) {
    canvas.remove();
    host.classList.add('no-field'); // effects.css draws still dots instead
    wireCards(host);
    return;
  }
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; canvas.remove(); host.classList.add('no-field'); });

  let lost = false;
  let frame = 0;
  let size = { w: 0, h: 0 };
  let colors = null;
  const ptr = { x: 0, y: 0, tx: 0, ty: 0, pull: 0, want: 0, seen: false };

  const visible = () => !lost && !host.classList.contains('hidden') && effectsLevel() !== 'off' && host.offsetParent !== null;

  function resize() {
    const r = host.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    size = { w: r.width, h: r.height };
    const bw = Math.max(1, Math.round(r.width * dpr));
    const bh = Math.max(1, Math.round(r.height * dpr));
    if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
  }

  function readColors() {
    const dark = document.documentElement.dataset.theme === 'dark';
    colors = { ink: tokenRgb('--text', dark ? [1, 1, 1] : [0, 0, 0]), accent: tokenRgb('--accent', [0.2, 0.5, 1]), dark };
  }

  function draw() {
    frame = 0;
    if (!visible() || !size.w || !size.h) return;
    if (!colors) readColors();
    const live = motionAllowed();
    let busy = false;

    if (live) {
      ptr.x += (ptr.tx - ptr.x) * 0.22;
      ptr.y += (ptr.ty - ptr.y) * 0.22;
      ptr.pull += (ptr.want - ptr.pull) * 0.12;
      busy = Math.abs(ptr.tx - ptr.x) > 0.3 || Math.abs(ptr.ty - ptr.y) > 0.3 || Math.abs(ptr.want - ptr.pull) > 0.004;
    } else {
      ptr.pull = 0;
    }

    const u = quad.uniforms;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(quad.program);
    gl.uniform2f(u.u_res, size.w, size.h);
    gl.uniform2f(u.u_ptr, ptr.x, ptr.y);
    gl.uniform1f(u.u_pull, ptr.pull);
    gl.uniform3fv(u.u_ink, colors.ink);
    gl.uniform3fv(u.u_accent, colors.accent);
    gl.uniform1f(u.u_dotA, colors.dark ? 0.17 : 0.15);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (busy) schedule();
  }

  function schedule() {
    if (!frame && visible()) frame = requestAnimationFrame(draw);
  }

  /** The page has just come up. */
  function open() {
    if (!visible()) return;
    resize();
    readColors();
    schedule();
  }

  host.addEventListener('pointermove', (e) => {
    const r = host.getBoundingClientRect();
    ptr.tx = e.clientX - r.left;
    ptr.ty = e.clientY - r.top;
    if (!ptr.seen) { ptr.x = ptr.tx; ptr.y = ptr.ty; ptr.seen = true; }
    ptr.want = 1;
    schedule();
  });
  host.addEventListener('pointerleave', () => { ptr.want = 0; ptr.seen = false; schedule(); });

  new ResizeObserver(() => { resize(); schedule(); }).observe(host);
  let wasHidden = host.classList.contains('hidden');
  new MutationObserver(() => {
    const hidden = host.classList.contains('hidden');
    if (wasHidden && !hidden) open();
    wasHidden = hidden;
  }).observe(host, { attributes: true, attributeFilter: ['class'] });
  // Palette, theme or effect level changed: the colours are read again.
  new MutationObserver(() => { colors = null; schedule(); })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-style', 'data-theme', 'data-effects', 'data-reduce-motion', 'style'] });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(); });

  wireCards(host);
  open();
}

/** Recent-project cards lean towards the pointer; the angles go to CSS as --rx / --ry and the light as --mx / --my. */
function wireCards(host) {
  const list = host.querySelector('.empty-recent');
  if (!list || list.__folioDepth) return;
  list.__folioDepth = true;
  let lit = null;
  const rest = (card) => {
    if (!card) return;
    card.classList.remove('tilting');
    for (const name of ['--rx', '--ry', '--mx', '--my']) card.style.removeProperty(name);
  };
  list.addEventListener('pointermove', (e) => {
    const card = e.target.closest?.('.empty-recent-row');
    if (card !== lit) { rest(lit); lit = card; }
    if (!card) return;
    const r = card.getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width - 0.5;
    const fy = (e.clientY - r.top) / r.height - 0.5;
    card.classList.add('tilting');
    card.style.setProperty('--ry', (fx * 14).toFixed(2) + 'deg');
    card.style.setProperty('--rx', (-fy * 12).toFixed(2) + 'deg');
    card.style.setProperty('--mx', ((fx + 0.5) * 100).toFixed(1) + '%');
    card.style.setProperty('--my', ((fy + 0.5) * 100).toFixed(1) + '%');
  });
  list.addEventListener('pointerleave', () => { rest(lit); lit = null; });
}
