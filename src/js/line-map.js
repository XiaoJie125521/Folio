/**
 * Maps a line number between two versions of a text: the one a PDF was compiled from and the one
 * being edited now. SyncTeX only knows the compiled lines, so a jump after further edits lands
 * where that text used to be; mapping through a line diff puts it where the text is now.
 */

const MAX_CELLS = 4_000_000;

/** Line `line` (1-based) of `from`, as a line of `to`. Unchanged lines map exactly; changed ones to their hunk. */
export function mapLine(from, to, line) {
  const a = String(from ?? '').split(/\r?\n/);
  const b = String(to ?? '').split(/\r?\n/);
  const n = Math.min(Math.max(1, Math.round(Number(line) || 1)), a.length);
  if (from === to) return n;
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const i = n - 1;
  if (i < head) return n;
  if (i >= a.length - tail) return i - a.length + b.length + 1;
  // The changed middle: align it line by line.
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const k = i - head;
  if (!y.length) return Math.min(head + 1, b.length);
  if (x.length * y.length > MAX_CELLS) return head + 1 + Math.min(y.length - 1, Math.round((k / Math.max(1, x.length)) * y.length));
  const width = y.length + 1;
  const table = new Uint32Array((x.length + 1) * width);
  for (let p = x.length - 1; p >= 0; p--) {
    for (let q = y.length - 1; q >= 0; q--) {
      table[p * width + q] = x[p] === y[q] ? table[(p + 1) * width + q + 1] + 1 : Math.max(table[(p + 1) * width + q], table[p * width + q + 1]);
    }
  }
  // Walk the alignment; a line without a partner goes to the same place in the replacing run.
  let p = 0;
  let q = 0;
  while (p < x.length || q < y.length) {
    if (p < x.length && q < y.length && x[p] === y[q]) {
      if (p === k) return head + q + 1;
      p++; q++;
      continue;
    }
    // A run of deletions (old lines) and insertions (new lines) between two matched lines.
    const p0 = p;
    const q0 = q;
    while (p < x.length || q < y.length) {
      if (p < x.length && q < y.length && x[p] === y[q]) break;
      if (p < x.length && (q === y.length || table[(p + 1) * width + q] >= table[p * width + q + 1])) p++;
      else q++;
    }
    if (k >= p0 && k < p) {
      const inserted = q - q0;
      // Deleted outright: the line that now follows where it was.
      return Math.min(head + q0 + 1 + (inserted ? Math.min(k - p0, inserted - 1) : 0), b.length);
    }
  }
  return Math.min(head + y.length, b.length);
}
