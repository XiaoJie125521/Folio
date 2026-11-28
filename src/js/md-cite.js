/**
 * Citations in Markdown notes, Pandoc syntax, resolved against the project's .bib entries:
 *   [@key]  [@a; @b]  [@key, p. 12]  [see @key]  and narrative @key.
 * Rendered in the GB/T 7714—2015 numeric style: numbers in order of first citation,
 * superscript in brackets ([1-3,5]), and a reference list at the end of the note.
 */
import { escapeHtml } from './util.js';

const KEY = String.raw`[\p{L}\p{N}_](?:[\p{L}\p{N}_:.#$%&+?<>~/-]*[\p{L}\p{N}_])?`;
// A prefix, if any, ends in a space, so foo@example.com is not a citation.
const ITEM_RE = new RegExp(String.raw`^((?:.*?\s)?)(-?)@(${KEY})(?:\s*,\s*(.+))?$`, 'u');
export const BRACKET_RE = /\[([^[\]\n]*@[^[\]\n]*)\](?!\()/g;
export const NARRATIVE_RE = new RegExp(String.raw`(^|[\s(（，。；：、“"'])@(${KEY})`, 'gu');
/** Both forms in one pass, so numbers follow reading order: groups 1 = bracket inner, 2/3 = narrative. */
export const CITE_RE = new RegExp(BRACKET_RE.source + '|' + NARRATIVE_RE.source, 'gu');

const isCJK = (s) => /[㐀-鿿]/.test(s);

/** BibTeX field text to plain text: accents, dashes, a few commands. */
export function bibText(value) {
  const accents = { '"': '̈', "'": '́', '`': '̀', '^': '̂', '~': '̃', '=': '̄', '.': '̇', u: '̆', v: '̌', H: '̋', c: '̧', k: '̨' };
  return String(value || '')
    .replace(/\\([`'"^~=.uvHck])\s*\{?\\?([A-Za-z])\}?/g, (m, a, ch) => (accents[a] ? (ch + accents[a]).normalize('NFC') : m))
    .replace(/\\(?:ss)\b\s*/g, 'ß').replace(/\\(o|O|l|L|ae|AE|oe|OE|aa|AA)\b\s*/g, (_, c) => ({ o: 'ø', O: 'Ø', l: 'ł', L: 'Ł', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', aa: 'å', AA: 'Å' })[c])
    .replace(/\\(?:textit|textbf|emph|textrm|textsc|mathrm|url|texttt)\s*/g, '')
    .replace(/\\&/g, '&').replace(/\\%/g, '%').replace(/\\_/g, '_').replace(/~/g, ' ')
    .replace(/---/g, '—').replace(/--/g, '–')
    .replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
}

/** "Knuth, Donald E." / "Donald E. Knuth" / "张三" → { family, given } */
function splitName(raw) {
  const name = bibText(raw);
  if (isCJK(name)) return { family: name.replace(/,\s*/g, ''), given: '', cjk: true };
  if (name.includes(',')) { const [family, given = ''] = name.split(',').map((s) => s.trim()); return { family, given }; }
  const parts = name.split(/\s+/);
  const family = parts.pop() || '';
  return { family, given: parts.join(' ') };
}

const authorsOf = (entry) => String(entry.fields?.author || entry.fields?.editor || '').split(/\s+and\s+/i).map((a) => a.trim()).filter(Boolean).map(splitName);

/** GB/T 7714 author list: FAMILY Initials, at most three, then 等 / et al. */
function gbAuthors(entry) {
  const people = authorsOf(entry);
  if (!people.length) return '';
  const fmt = (p) => p.cjk ? p.family : `${p.family.toUpperCase()}${p.given ? ' ' + p.given.split(/[\s.-]+/).filter(Boolean).map((g) => g[0].toUpperCase()).join(' ') : ''}`;
  const shown = people.slice(0, 3).map(fmt).join(', ');
  if (people.length <= 3) return shown;
  return shown + (people[0].cjk ? ', 等' : ', et al');
}

/** The short author phrase for a narrative citation: Knuth, Knuth 和 Lamport, Knuth 等. */
export function narrativeAuthor(entry) {
  const people = authorsOf(entry);
  if (!people.length) return bibText(entry.fields?.title || entry.key);
  const cjk = people[0].cjk;
  if (people.length === 1) return people[0].family;
  if (people.length === 2) return `${people[0].family}${cjk ? '和' : ' 和 '}${people[1].family}`;
  return `${people[0].family}${cjk ? '等' : ' 等'}`;
}

const TYPE_MARK = { article: 'J', book: 'M', inbook: 'M', incollection: 'M', booklet: 'M', inproceedings: 'C', conference: 'C', proceedings: 'C', phdthesis: 'D', mastersthesis: 'D', thesis: 'D', techreport: 'R', report: 'R', manual: 'M', patent: 'P', standard: 'S', dataset: 'DS', software: 'CP', online: 'EB/OL', electronic: 'EB/OL', www: 'EB/OL', misc: 'Z', unpublished: 'Z' };

/** One reference in GB/T 7714—2015 style, as plain text. */
export function formatGBT(entry) {
  const f = Object.fromEntries(Object.entries(entry.fields || {}).map(([k, v]) => [k, bibText(v)]));
  const type = entry.type;
  let mark = TYPE_MARK[type] || 'Z';
  const online = (f.url || f.eprint) && (mark === 'Z' || mark === 'EB/OL');
  if (online) mark = 'EB/OL';
  const authors = gbAuthors(entry);
  const pages = (f.pages || '').replace(/–|-+/g, '-');
  const place = f.address || f.location || '';
  const pub = f.publisher || f.school || f.institution || f.organization || '';
  const pubPart = [place, pub].filter(Boolean).join(': ');
  const parts = [];
  if (authors) parts.push(authors + '.');
  let title = `${f.title || entry.key}[${mark}]`;
  if (type === 'incollection' || type === 'inbook' || type === 'inproceedings' || type === 'conference') {
    title += `//${f.editor ? gbAuthors({ fields: { author: entry.fields.editor } }) + '. ' : ''}${f.booktitle || ''}`;
  }
  parts.push(title + '.');
  if (f.edition && mark === 'M') parts.push(`${f.edition.replace(/(\d+)(st|nd|rd|th)?/i, '$1')}${isCJK(f.edition) ? '' : ' ed'}.`);
  if (mark === 'J') {
    let j = f.journal || f.journaltitle || '';
    j += f.year ? `, ${f.year}` : '';
    if (f.volume) j += `, ${f.volume}`;
    if (f.number) j += `(${f.number})`;
    if (pages) j += `: ${pages}`;
    parts.push(j + '.');
  } else if (mark === 'EB/OL') {
    const when = f.urldate ? `(${f.year || ''})[${f.urldate}]` : f.year || '';
    const arxiv = f.eprint && /arxiv/i.test(f.archiveprefix || f.eprinttype || 'arxiv') ? `arXiv:${f.eprint}` : '';
    if (arxiv) parts.push(arxiv + '.');
    if (when) parts.push(when + '.');
    if (f.url || arxiv) parts.push(`${f.url || 'https://arxiv.org/abs/' + f.eprint}.`);
  } else {
    let tail = pubPart;
    if (f.year) tail += (tail ? ', ' : '') + f.year;
    if (pages) tail += `: ${pages}`;
    if (tail) parts.push(tail + '.');
  }
  if (f.doi) parts.push(`DOI:${f.doi.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')}.`);
  return parts.join(' ').replace(/\.\./g, '.').replace(/\s+/g, ' ').trim();
}

/** [1, 2, 3, 5] → "1-3,5" */
export function compressNumbers(nums) {
  const sorted = [...new Set(nums)].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    out.push(j - i >= 2 ? `${sorted[i]}-${sorted[j]}` : sorted.slice(i, j + 1).join(','));
    i = j + 1;
  }
  return out.join(',');
}

/**
 * Per-render citation state. lookup(key) returns a parsed .bib entry or null.
 * bracket()/narrative() return HTML or null (null: not a citation, leave the text alone).
 */
export function createCitations(lookup) {
  const order = new Map();
  const number = (key) => { if (!order.has(key)) order.set(key, order.size + 1); return order.get(key); };
  const missing = (key) => `<span class="md-cite missing" title="参考文献中没有 ${escapeHtml(key)}">@${escapeHtml(key)}?</span>`;

  function bracket(inner) {
    const items = inner.split(';').map((part) => part.trim().match(ITEM_RE)).filter(Boolean);
    if (!items.length || items.length !== inner.split(';').length) return null;
    const nums = [], extras = [], titles = [];
    let unknown = '';
    for (const [, prefix, , key, locator] of items) {
      const entry = lookup(key);
      if (!entry) { unknown += missing(key); continue; }
      nums.push(number(key));
      titles.push(`[${order.get(key)}] ${formatGBT(entry)}`);
      if (prefix.trim()) extras.push(prefix.trim());
      if (locator) extras.push(locator.trim());
    }
    if (!nums.length) return unknown || null;
    const loc = items.length === 1 && items[0][4] ? escapeHtml(items[0][4].trim()) : '';
    const pre = items.length === 1 && items[0][1].trim() ? escapeHtml(items[0][1].trim()) + ' ' : '';
    return `${pre}<sup class="md-cite" title="${escapeHtml(titles.join('\n'))}" data-cite="${escapeHtml(items.map((i) => i[3]).join(','))}">[${compressNumbers(nums)}]${loc}</sup>${unknown}`;
  }

  function narrative(key) {
    const entry = lookup(key);
    if (!entry) return null;
    const n = number(key);
    return `<span class="md-cite narrative" title="${escapeHtml(`[${n}] ${formatGBT(entry)}`)}" data-cite="${escapeHtml(key)}">${escapeHtml(narrativeAuthor(entry))}[${n}]</span>`;
  }

  function bibliography() {
    if (!order.size) return '';
    const rows = [...order].map(([key, n]) => `<li value="${n}" id="ref-${escapeHtml(key)}"><span class="md-ref-num">[${n}]</span> ${escapeHtml(formatGBT(lookup(key)))}</li>`).join('');
    return `<section class="md-references"><h2>参考文献</h2><ol>${rows}</ol></section>`;
  }

  return { bracket, narrative, bibliography, order };
}

/**
 * Pandoc citations to LaTeX for Markdown → LaTeX export. Narrative @key is converted only
 * when keys is given (a Set of known keys), so @mentions are not mistaken for citations.
 */
export function citationsToLatex(text, keys = null) {
  return String(text)
    .replace(BRACKET_RE, (m, inner) => {
      const items = inner.split(';').map((p) => p.trim().match(ITEM_RE));
      if (items.some((i) => !i)) return m;
      if (items.length === 1) {
        const [, prefix, , key, locator] = items[0];
        const pre = prefix.trim(), post = (locator || '').trim();
        return pre || post ? `\\cite[${pre}][${post}]{${key}}`.replace('[][', '[') : `\\cite{${key}}`;
      }
      return `\\cite{${items.map((i) => i[3]).join(',')}}`;
    })
    .replace(NARRATIVE_RE, (m, pre, key) => (keys?.has(key) ? `${pre}\\citet{${key}}` : m));
}
