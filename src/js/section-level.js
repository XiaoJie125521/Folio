/**
 * Sectioning commands as a tree of blocks, after TeXstudio's structure view: a section runs to
 * the next heading of the same or a higher rank, and can be promoted or demoted as a whole
 * (\subsection → \section and everything inside it one rank up) or moved to another place.
 */
export const SECTION_LEVELS = ['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];

const HEADING_RE = /\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)(\*?)(?=\s*[[{])/g;
// Where the body of the last section ends: what follows belongs to the document, not to it.
const STOP_RE = /^\s*\\(?:end\s*\{document\}|appendix\b|backmatter\b|printbibliography\b|bibliography\s*\{|printindex\b)/;

const code = (line) => String(line || '').replace(/(^|[^\\])%.*$/, '$1');

/** The rank of the first heading on a line (0 = \part), or -1. */
export function headingRank(line) {
  HEADING_RE.lastIndex = 0;
  const m = HEADING_RE.exec(code(line));
  return m ? SECTION_LEVELS.indexOf(m[1]) : -1;
}

/** Index of the heading line at or above `index`, or -1. */
export function headingAbove(lines, index) {
  for (let i = Math.min(index, lines.length - 1); i >= 0; i--) if (headingRank(lines[i]) >= 0) return i;
  return -1;
}

/** End (exclusive) of the section whose heading is on line `start`. */
export function sectionEnd(lines, start) {
  const rank = headingRank(lines[start]);
  for (let i = start + 1; i < lines.length; i++) {
    if (STOP_RE.test(code(lines[i]))) return trimBlank(lines, start, i);
    const r = headingRank(lines[i]);
    if (r >= 0 && r <= rank) return i;
  }
  return trimBlank(lines, start, lines.length);
}

// A block that ends at the document's end keeps the blank lines before \end{document} outside it.
function trimBlank(lines, start, end) {
  while (end - 1 > start && !lines[end - 1].trim()) end--;
  return end;
}

// Article-like classes have no \chapter: there \section is the top of the ladder and \part is left alone.
const NO_CHAPTER = /^(?:[a-z-]*art(?:icle|cl)?|beamer|ctexbeamer|IEEEtran|IEEEconf|revtex\d[\w.-]*|llncs|acmart|svjour\d?|amsproc|aa|mnras|aastex\d*)$/i;

/** The class named by \documentclass in `text`, or ''. */
export function documentClass(text) {
  const m = /^[^%\n]*\\documentclass\s*(?:\[[^\]]*\]\s*)?\{([^}]+)\}/m.exec(String(text || ''));
  return m ? m[1].trim() : '';
}

/** The ranks a heading can be promoted or demoted through in a document of class `cls`. */
export function levelsForClass(cls) {
  return cls && NO_CHAPTER.test(cls) ? SECTION_LEVELS.slice(2) : SECTION_LEVELS;
}

/**
 * Every heading in lines [from, to) moved `delta` ranks (−1 promotes, +1 demotes) along `levels`.
 * Returns { lines, count } or { error } when a heading would leave the ends of `levels`.
 * A heading not in `levels` (\part in an article) stays as it is.
 */
export function shiftHeadings(lines, from, to, delta, levels = SECTION_LEVELS) {
  const out = lines.slice();
  let count = 0;
  for (let i = from; i < to; i++) {
    const text = out[i];
    const stripped = code(text);
    let error = '';
    const next = stripped.replace(HEADING_RE, (m, name, star) => {
      const at = levels.indexOf(name);
      if (at < 0) return m;
      const rank = at + delta;
      if (rank < 0 || rank >= levels.length) {
        const noChapter = delta < 0 && !levels.includes('chapter');
        error = `\\${name} 已经是${delta < 0 ? '最高' : '最低'}一级${noChapter ? '（这个文档类没有 \\chapter）' : ''}`;
        return m;
      }
      count++;
      return `\\${levels[rank]}${star}`;
    });
    if (error) return { error };
    out[i] = next + text.slice(stripped.length);
  }
  return { lines: out, count };
}

/** Lines [start, end) moved so they begin at line `to` (an index into the original lines). */
export function moveBlock(lines, start, end, to) {
  if (to >= start && to <= end) return lines.slice();
  const block = lines.slice(start, end);
  const rest = [...lines.slice(0, start), ...lines.slice(end)];
  const at = to > end ? to - (end - start) : to;
  // Keep a blank line between the moved section and the heading that now follows it.
  if (block.at(-1)?.trim() && rest[at]?.trim()) block.push('');
  return [...rest.slice(0, at), ...block, ...rest.slice(at)];
}
