/**
 * Pure helpers for the PDF reader's find bar and outline. No DOM here (unit-tested).
 *
 * Search works on each page's text items (the same strings PDF.js puts in the text layer,
 * one span per item). Whitespace is ignored when matching, so a phrase still matches when
 * the PDF breaks it across lines, which matters most for Chinese text.
 */

/** Page text items → a whitespace-free search string plus, per character, where it came from. */
export function buildPageIndex(items) {
  let text = '';
  const itemOf = [];
  const offsetOf = [];
  items.forEach((str, item) => {
    const s = String(str ?? '');
    for (let i = 0; i < s.length; i++) {
      if (/\s/.test(s[i])) continue;
      text += s[i];
      itemOf.push(item);
      offsetOf.push(i);
    }
  });
  return { text, lower: lowerSameLength(text), itemOf, offsetOf };
}

/** Lower-case without changing the length (a few letters grow when lower-cased; keep those as they are). */
function lowerSameLength(s) {
  let out = '';
  for (const ch of s) {
    const l = ch.toLowerCase();
    out += l.length === ch.length ? l : ch;
  }
  return out;
}

export function normalizeQuery(query, caseSensitive = false) {
  const q = String(query || '').replace(/\s+/g, '');
  return caseSensitive ? q : lowerSameLength(q);
}

/**
 * All matches of `query` on one page, as text-item positions:
 * { startItem, startOffset, endItem, endOffset } (end is exclusive, inside endItem).
 */
export function findInPage(index, query, { caseSensitive = false, limit = 2000 } = {}) {
  const q = normalizeQuery(query, caseSensitive);
  if (!q || !index?.text) return [];
  const hay = caseSensitive ? index.text : index.lower;
  const out = [];
  let from = 0;
  while (out.length < limit) {
    const at = hay.indexOf(q, from);
    if (at < 0) break;
    const last = at + q.length - 1;
    out.push({ startItem: index.itemOf[at], startOffset: index.offsetOf[at], endItem: index.itemOf[last], endOffset: index.offsetOf[last] + 1 });
    from = at + q.length;
  }
  return out;
}

/* ------------------------------------------------------------------ outline */

/** PDF.js outline tree → flat rows with depth, in reading order. */
export function flattenOutline(outline, depth = 0, out = []) {
  for (const item of outline || []) {
    const row = { title: String(item.title || '').trim() || '（无标题）', depth, dest: item.dest ?? null, url: item.url || '', bold: Boolean(item.bold), children: (item.items || []).length };
    out.push(row);
    if (row.children) flattenOutline(item.items, depth + 1, out);
  }
  return out;
}

/**
 * Where an explicit destination points on its page, as a fraction from the top (0 = page top).
 * dest = [pageRef, { name }, ...args]; PDF y runs bottom-up.
 */
export function destTopFraction(dest, pageHeightPt) {
  if (!Array.isArray(dest) || !pageHeightPt) return 0;
  const kind = dest[1]?.name;
  let top = null;
  if (kind === 'XYZ') top = dest[3];
  else if (kind === 'FitH' || kind === 'FitBH') top = dest[2];
  else if (kind === 'FitR') top = dest[5];
  if (typeof top !== 'number' || !Number.isFinite(top)) return 0;
  return Math.min(1, Math.max(0, 1 - top / pageHeightPt));
}

/** Index of the outline row the reader is in: the last one at or above the given spot. */
export function currentOutlineIndex(rows, page, yFraction) {
  let best = -1;
  rows.forEach((row, i) => {
    if (!row.page) return;
    if (row.page < page || (row.page === page && (row.y || 0) <= yFraction + 0.001)) {
      if (best < 0 || row.page > rows[best].page || (row.page === rows[best].page && (row.y || 0) >= (rows[best].y || 0))) best = i;
    }
  });
  return best;
}
