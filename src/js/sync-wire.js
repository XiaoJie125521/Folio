/**
 * The SyncTeX wire: when a jump goes from the source to the PDF or back, a curve is drawn from
 * where the jump started to where it landed, a point of light runs along it once, and it fades.
 * The curve springs a little as it lands. Both ends are asked for on every frame, because the
 * PDF and the editor are still scrolling to the target while the wire is up.
 * After continuity-craft's elastic node wire (MIT, see THIRD_PARTY_NOTICES.md).
 */
import { motionAllowed } from './optics.js';

const NS = 'http://www.w3.org/2000/svg';
const LIFE = 1150; // ms
const DRAW = 280; // the curve grows from its start
const PULSE = [90, 620]; // when the point of light leaves and arrives
const FADE = 820;

let current = null;
let serial = 0;

const easeOut = (t) => 1 - (1 - t) ** 3;
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const clamp01 = (t) => Math.max(0, Math.min(1, t));

function cubic(t, a, b, c, d) {
  const m = 1 - t;
  return m * m * m * a + 3 * m * m * t * b + 3 * m * t * t * c + t * t * t * d;
}

function svg(tag, attrs, parent) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  parent?.append(node);
  return node;
}

function stop() {
  if (!current) return;
  cancelAnimationFrame(current.frame);
  current.root.remove();
  current = null;
}

/**
 * Draws the wire. `from` and `to` are functions that return the end's place in the window as
 * { x, y }, or null while it cannot be told; the wire is not drawn until both are known.
 */
export function showSyncWire(from, to) {
  stop();
  if (!motionAllowed() || typeof from !== 'function' || typeof to !== 'function') return;
  const id = 'sync-wire-' + (++serial);
  const root = svg('svg', { class: 'sync-wire', 'aria-hidden': 'true' });
  const defs = svg('defs', {}, root);
  const grad = svg('linearGradient', { id, gradientUnits: 'userSpaceOnUse' }, defs);
  svg('stop', { offset: '0', class: 'sw-a' }, grad);
  svg('stop', { offset: '1', class: 'sw-b' }, grad);
  const glow = svg('path', { class: 'sw-glow', pathLength: '1' }, root);
  const line = svg('path', { class: 'sw-line', pathLength: '1', stroke: `url(#${id})` }, root);
  const startDot = svg('circle', { class: 'sw-end sw-start', r: '3' }, root);
  const endDot = svg('circle', { class: 'sw-end sw-finish', r: '3' }, root);
  const pulse = svg('circle', { class: 'sw-pulse', r: '3.5' }, root);
  document.body.append(root);

  const state = (current = { root, frame: 0, t0: 0, a: null, b: null });
  const tick = (now) => {
    if (current !== state) return;
    state.a = from() || state.a;
    state.b = to() || state.b;
    if (!state.a || !state.b) {
      // Wait for both ends for a moment, then give up.
      state.waited = (state.waited || 0) + 1;
      if (state.waited > 30) return stop();
      state.frame = requestAnimationFrame(tick);
      return;
    }
    state.t0 ||= now;
    const t = now - state.t0;
    if (t >= LIFE) return stop();
    const { a, b } = state;
    const reach = Math.max(60, Math.abs(b.x - a.x) * 0.55) * Math.sign(b.x - a.x || 1);
    // The spring: the handles swing up and down and come to rest.
    const sag = 22 * Math.exp(-t / 170) * Math.cos(t / 52);
    const c1 = { x: a.x + reach, y: a.y + sag };
    const c2 = { x: b.x - reach, y: b.y - sag };
    const d = `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
    glow.setAttribute('d', d);
    line.setAttribute('d', d);
    for (const [k, v] of [['x1', a.x], ['y1', a.y], ['x2', b.x], ['y2', b.y]]) grad.setAttribute(k, v.toFixed(1));
    const drawn = easeOut(clamp01(t / DRAW));
    for (const path of [glow, line]) {
      path.style.strokeDasharray = '1';
      path.style.strokeDashoffset = String(1 - drawn);
    }
    startDot.setAttribute('cx', a.x);
    startDot.setAttribute('cy', a.y);
    endDot.setAttribute('cx', b.x);
    endDot.setAttribute('cy', b.y);
    endDot.style.opacity = drawn > 0.98 ? '1' : '0';
    const u = clamp01((t - PULSE[0]) / (PULSE[1] - PULSE[0]));
    const k = easeInOut(u);
    pulse.setAttribute('cx', cubic(k, a.x, c1.x, c2.x, b.x));
    pulse.setAttribute('cy', cubic(k, a.y, c1.y, c2.y, b.y));
    pulse.style.opacity = u > 0 && u < 1 ? '1' : '0';
    root.style.opacity = String(1 - clamp01((t - FADE) / (LIFE - FADE)));
    state.frame = requestAnimationFrame(tick);
  };
  state.frame = requestAnimationFrame(tick);
}

/** The middle of an element's near edge, kept inside `within` (so a target still scrolling into view points at the edge). */
export function edgePoint(node, side, within) {
  if (!node?.isConnected) return null;
  const r = node.getBoundingClientRect();
  if (!r.width && !r.height) return null;
  let x = side === 'right' ? r.right : r.left;
  let y = r.top + r.height / 2;
  const box = within?.getBoundingClientRect?.();
  if (box) {
    if (!box.width || !box.height) return null;
    x = Math.max(box.left + 4, Math.min(box.right - 4, x));
    y = Math.max(box.top + 4, Math.min(box.bottom - 4, y));
  }
  return { x, y };
}
