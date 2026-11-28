/**
 * Handwritten symbol search, fully offline.
 * Templates are the symbol palette's own glyphs drawn on a canvas and thinned to a skeleton;
 * the drawing is compared with each template by chamfer distance on a small normalised grid,
 * plus a penalty for a different width/height ratio. No model, no dataset download.
 */
export const GRID = 40;
const MARGIN = 3;

/** Bounding box of points [{x, y}] → { x0, y0, w, h }. */
function bounds(points) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of points) { if (p.x < x0) x0 = p.x; if (p.y < y0) y0 = p.y; if (p.x > x1) x1 = p.x; if (p.y > y1) y1 = p.y; }
  return { x0, y0, w: x1 - x0, h: y1 - y0 };
}

/** Scale and centre points into the GRID box, keeping the aspect ratio. */
function normaliser(box) {
  const span = Math.max(box.w, box.h, 1e-6);
  const s = (GRID - 1 - 2 * MARGIN) / span;
  const ox = (GRID - 1 - box.w * s) / 2, oy = (GRID - 1 - box.h * s) / 2;
  return (p) => ({ x: (p.x - box.x0) * s + ox, y: (p.y - box.y0) * s + oy });
}

/** Unique grid cells, as a flat list of [x, y]. */
function cells(points) {
  const seen = new Set(), out = [];
  for (const p of points) {
    const x = Math.round(p.x), y = Math.round(p.y);
    const k = y * GRID + x;
    if (x < 0 || y < 0 || x >= GRID || y >= GRID || seen.has(k)) continue;
    seen.add(k);
    out.push([x, y]);
  }
  return out;
}

/** Aspect ratio with a floor, so a dot and a short dash do not explode. */
const aspect = (box) => (Math.max(box.w, box.h * 0.08) + 1e-6) / (Math.max(box.h, box.w * 0.08) + 1e-6);

/** Strokes [[{x, y}, …], …] → { points: [[x, y]], ratio }, sampled densely along each segment. */
export function strokeShape(strokes) {
  const all = strokes.flat();
  if (!all.length) return null;
  const box = bounds(all);
  const norm = normaliser(box);
  const dense = [];
  for (const stroke of strokes) {
    const pts = stroke.map(norm);
    if (pts.length === 1) dense.push(pts[0]);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) * 2));
      for (let k = 0; k <= n; k++) dense.push({ x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n });
    }
  }
  return { points: cells(dense), ratio: aspect(box), strokes: strokes.length };
}

/** Zhang–Suen thinning of a binary image (Uint8Array, 1 = ink), in place. */
export function thin(img, w, h) {
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : img[y * w + x]);
  let changed = true;
  const del = [];
  while (changed) {
    changed = false;
    for (let step = 0; step < 2; step++) {
      del.length = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (!img[y * w + x]) continue;
          const p = [at(x, y - 1), at(x + 1, y - 1), at(x + 1, y), at(x + 1, y + 1), at(x, y + 1), at(x - 1, y + 1), at(x - 1, y), at(x - 1, y - 1)];
          const b = p.reduce((s, v) => s + v, 0);
          if (b < 2 || b > 6) continue;
          let a = 0;
          for (let i = 0; i < 8; i++) if (!p[i] && p[(i + 1) % 8]) a++;
          if (a !== 1) continue;
          if (step === 0 ? (p[0] * p[2] * p[4] || p[2] * p[4] * p[6]) : (p[0] * p[2] * p[6] || p[0] * p[4] * p[6])) continue;
          del.push(y * w + x);
        }
      }
      for (const i of del) img[i] = 0;
      if (del.length) changed = true;
    }
  }
  return img;
}

/** Binary image (1 = ink) → shape on the grid, via its skeleton. Returns null for an empty image. */
export function imageShape(img, w, h) {
  const ink = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (img[y * w + x]) ink.push({ x, y });
  if (!ink.length) return null;
  const box = bounds(ink);
  const skel = thin(Uint8Array.from(img), w, h);
  const pts = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (skel[y * w + x]) pts.push({ x, y });
  const norm = normaliser(box);
  return { points: cells(pts.map(norm)), ratio: aspect(box) };
}

/** Mean distance from each point of a to the nearest point of b. */
function directed(a, b) {
  let sum = 0;
  for (const [ax, ay] of a) {
    let best = Infinity;
    for (const [bx, by] of b) { const d = (ax - bx) * (ax - bx) + (ay - by) * (ay - by); if (d < best) { best = d; if (!d) break; } }
    sum += Math.sqrt(best);
  }
  return sum / a.length;
}

/** Lower is closer. */
export function shapeDistance(a, b) {
  if (!a?.points.length || !b?.points.length) return Infinity;
  const chamfer = (directed(a.points, b.points) + directed(b.points, a.points)) / 2;
  return chamfer + 2.2 * Math.abs(Math.log(a.ratio / b.ratio));
}

/** templates: [{ tex, glyph, shapes: [shape, …] }] → best first, at most `limit`. */
export function rank(drawn, templates, limit = 18) {
  return templates
    .map((t) => ({ ...t, score: Math.min(...t.shapes.map((s) => shapeDistance(drawn, s))) }))
    .filter((t) => Number.isFinite(t.score))
    .sort((a, b) => a.score - b.score)
    .slice(0, limit);
}

/* ---------------------------------------------------------------- browser side */
const FONTS = ['"KaTeX_Main", "KaTeX_AMS", "KaTeX_Math", serif', '"STIX Two Math", "Apple Symbols", "Cambria Math", "Times New Roman", serif'];
let templateCache = null;

/** Render each glyph with the math fonts and turn it into template shapes (cached). */
export async function buildTemplates(items) {
  if (templateCache) return templateCache;
  try { await Promise.all(['KaTeX_Main', 'KaTeX_AMS', 'KaTeX_Math'].map((f) => document.fonts.load(`64px ${f}`))); } catch {}
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const out = [];
  const seen = new Set();
  for (const [tex, glyph] of items) {
    if (!glyph || seen.has(tex) || [...glyph].length > 2) continue;
    seen.add(tex);
    const shapes = [];
    for (const font of FONTS) {
      g.clearRect(0, 0, size, size);
      g.fillStyle = '#000';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `64px ${font}`;
      g.fillText(glyph, size / 2, size / 2);
      const data = g.getImageData(0, 0, size, size).data;
      const img = new Uint8Array(size * size);
      for (let i = 0; i < img.length; i++) img[i] = data[i * 4 + 3] > 110 ? 1 : 0;
      const shape = imageShape(img, size, size);
      if (shape) shapes.push(shape);
    }
    if (shapes.length) out.push({ tex, glyph, shapes });
  }
  templateCache = out;
  return out;
}
