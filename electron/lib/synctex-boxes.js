'use strict';
/**
 * SyncTeX forward search answers with one record per typeset line of the source line, in no
 * particular order. Each record's h/v/W/H is the line's box: h is its left edge, v its baseline
 * (plus depth) and H the height above that, all in PDF points from the page's top-left. x/y is
 * only a point inside it. These helpers turn records into highlight boxes.
 */

/** Records from `synctex view` output ("Page:… x:… y:… h:… v:… W:… H:…" per record). */
function parseViewOutput(text) {
  const records = [];
  let cur = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^(Page|x|y|h|v|W|H):\s*(-?[\d.]+)/);
    if (!m) continue;
    if (m[1] === 'Page') {
      cur = { page: Number(m[2]) };
      records.push(cur);
    } else if (cur) {
      cur[m[1]] = Number(m[2]);
    }
  }
  return records;
}

/** Highlight boxes {page, left, top, width, height}, deduplicated and in reading order. */
function toBoxes(records) {
  const seen = new Set();
  const boxes = [];
  for (const r of records || []) {
    const page = Number(r.page) || 0;
    const h = Number(r.h ?? r.x);
    const v = Number(r.v ?? r.y);
    const W = Number(r.W ?? r.width) || 0;
    const H = Number(r.H ?? r.height) || 0;
    if (!page || !Number.isFinite(h) || !Number.isFinite(v)) continue;
    const box = { page, left: h, top: v - H, width: W, height: H };
    const key = [page, h, v, W, H].map((n) => Number(n).toFixed(2)).join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    boxes.push(box);
  }
  boxes.sort((a, b) => a.page - b.page || a.top - b.top || a.left - b.left);
  return boxes;
}

/**
 * The renderer's forward-search result: the first box's page and top-left (x, y), its size,
 * and every box on that page so a paragraph split over several lines is highlighted whole.
 */
function forwardResult(records) {
  const boxes = toBoxes(records);
  if (!boxes.length) return null;
  const first = boxes[0];
  return {
    ok: true,
    page: first.page,
    x: first.left,
    y: first.top,
    width: first.width,
    height: first.height,
    boxes: boxes.filter((b) => b.page === first.page)
  };
}

module.exports = { parseViewOutput, toBoxes, forwardResult };
