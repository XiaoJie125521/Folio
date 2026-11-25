/**
 * Pure helpers for the PDF reader's highlights: geometry, selected-text cleanup and
 * the Markdown written into literature notes. No DOM or app state here, so it is unit-tested.
 *
 * Highlight shape (stored in .texora/annotations/<fingerprint>.json):
 *   { id, page, rects: [[x, y, w, h], …] (fractions of the page box), text, color, note, createdAt, excerpted }
 */

export const HIGHLIGHT_COLORS = [
  { id: 'yellow', label: '黄色', value: '#ffd400' },
  { id: 'green', label: '绿色', value: '#5fb236' },
  { id: 'blue', label: '蓝色', value: '#2ea8e5' },
  { id: 'red', label: '红色', value: '#ff6666' }
];

export const LITERATURE_FOLDER = '文献笔记';

export function colorValue(id) {
  return (HIGHLIGHT_COLORS.find((c) => c.id === id) || HIGHLIGHT_COLORS[0]).value;
}

const round = (n) => Math.round(n * 10000) / 10000;

/**
 * Client rects of a selection → rects relative to one page box, as fractions.
 * `rects` and `pageRect` are DOMRect-like ({left, top, width, height}).
 */
export function toPageRects(rects, pageRect) {
  const out = [];
  if (!pageRect?.width || !pageRect?.height) return out;
  for (const r of rects) {
    const x = (r.left - pageRect.left) / pageRect.width;
    const y = (r.top - pageRect.top) / pageRect.height;
    const w = r.width / pageRect.width;
    const h = r.height / pageRect.height;
    // Drop empty boxes and the text layer's full-page helper elements.
    if (w < 0.002 || h < 0.002 || h > 0.2 || (w > 0.98 && h > 0.05)) continue;
    const x0 = Math.max(0, x), y0 = Math.max(0, y);
    const x1 = Math.min(1, x + w), y1 = Math.min(1, y + h);
    if (x1 - x0 > 0 && y1 - y0 > 0) out.push([x0, y0, x1 - x0, y1 - y0]);
  }
  return out;
}

/** Merge per-glyph-run rects into one box per line, so a highlight draws as clean bars. */
export function mergeLineRects(rects, gap = 0.015) {
  const sorted = [...rects].sort((a, b) => (a[1] + a[3] / 2) - (b[1] + b[3] / 2) || a[0] - b[0]);
  const lines = [];
  for (const r of sorted) {
    const mid = r[1] + r[3] / 2;
    const line = lines.find((l) => Math.abs(l.mid - mid) < Math.min(l.h, r[3]) * 0.5);
    if (line) { line.items.push(r); line.h = Math.max(line.h, r[3]); }
    else lines.push({ mid, h: r[3], items: [r] });
  }
  const out = [];
  for (const line of lines.sort((a, b) => a.mid - b.mid)) {
    const items = line.items.sort((a, b) => a[0] - b[0]);
    let cur = null;
    for (const [x, y, w, h] of items) {
      if (cur && x <= cur.x1 + gap) {
        cur.x1 = Math.max(cur.x1, x + w); cur.y0 = Math.min(cur.y0, y); cur.y1 = Math.max(cur.y1, y + h);
      } else {
        if (cur) out.push(cur);
        cur = { x0: x, x1: x + w, y0: y, y1: y + h };
      }
    }
    if (cur) out.push(cur);
  }
  return out.map((b) => [round(b.x0), round(b.y0), round(b.x1 - b.x0), round(b.y1 - b.y0)]);
}

const CJK = /[⺀-鿿豈-﫿＀-￯　-〿]/;

/**
 * Selected PDF text → one clean paragraph: rejoins words hyphenated across lines,
 * joins CJK lines without a space and Latin lines with one.
 */
export function cleanSelectionText(text) {
  let s = String(text || '').replace(/\r\n?/g, '\n').replace(/­/g, '');
  s = s.replace(/([A-Za-z])-\n\s*([a-z])/g, '$1$2');
  s = s.replace(/[ \t]*\n[ \t]*/g, (m, offset, all) => {
    const before = all[offset - 1] || '', after = all[offset + m.length] || '';
    return CJK.test(before) && CJK.test(after) ? '' : ' ';
  });
  return s.replace(/[ \t ]{2,}/g, ' ').trim();
}

/** Is the point (page fractions) inside one of the highlight's boxes? Returns the topmost hit. */
export function hitHighlight(highlights, page, x, y) {
  for (let i = highlights.length - 1; i >= 0; i--) {
    const h = highlights[i];
    if (h.page !== page) continue;
    if (h.rects.some(([rx, ry, rw, rh]) => x >= rx && x <= rx + rw && y >= ry - 0.002 && y <= ry + rh + 0.002)) return h;
  }
  return null;
}

/** `page=12` (Obsidian's PDF link form) → 12; anything else → 0. */
export function pageFromSubpath(subpath) {
  const m = /(?:^|[&#])page=(\d+)/i.exec(String(subpath || ''));
  return m ? Number(m[1]) : 0;
}

/** Sort for lists: page order, then top-to-bottom. */
export function sortHighlights(list) {
  return [...list].sort((a, b) => a.page - b.page || (a.rects[0]?.[1] ?? 0) - (b.rects[0]?.[1] ?? 0) || (a.rects[0]?.[0] ?? 0) - (b.rects[0]?.[0] ?? 0));
}

/** First lines of a new literature note. `link` is the wiki-link target for the PDF, or ''. */
export function literatureNoteHeader(title, link) {
  return `# ${title}\n\n${link ? `来源：[[${link}]]\n\n` : ''}`;
}

/**
 * One excerpt block for a literature note:
 *   > quoted text
 *   >
 *   > [[paper.pdf#page=3|第 3 页]]
 *   (blank line, then the user's comment if any)
 */
export function excerptMarkdown(highlight, link) {
  const quote = cleanSelectionText(highlight.text).split('\n').map((l) => `> ${l}`).join('\n');
  const where = link ? `[[${link}#page=${highlight.page}|第 ${highlight.page} 页]]` : `第 ${highlight.page} 页`;
  const note = String(highlight.note || '').trim();
  return `${quote}\n>\n> ${where}\n${note ? `\n${note}\n` : ''}\n`;
}

/** Text to append to an existing note so the new block starts on its own paragraph. */
export function appendBlock(existing, block) {
  const text = String(existing || '');
  if (!text) return block;
  const sep = text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
  return text + sep + block;
}

export function newHighlightId() {
  return 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
