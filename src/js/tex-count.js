/**
 * Word count for LaTeX, in the spirit of texcount: only the text a reader reads is counted.
 * Comments, the preamble, command names, labels, references, citations and file names go;
 * math is counted as formulas, not words; Chinese is counted by character, other text by word.
 */
const CJK = /[㐀-䶿一-鿿豈-﫿぀-ヿ가-힯]|[\u{20000}-\u{2ebef}]/gu;
const WORD = /[A-Za-z0-9À-ɏ]+(?:['’.-][A-Za-z0-9À-ɏ]+)*/g;
const HEADING = /\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?\s*(?:\[[^\]]*\])?\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g;
const DISPLAY_ENVS = 'equation|align|alignat|gather|multline|flalign|eqnarray|displaymath|math|dmath|IEEEeqnarray';
// Environments whose body is not prose.
const SKIP_ENVS = 'tikzpicture|tikzcd|verbatim|Verbatim|lstlisting|minted|comment|filecontents|algorithmic|forest|pgfpicture|asy';
// Commands whose arguments are names, not text.
const DROP_ARGS = /\\(?:label|ref|eqref|autoref|cref|Cref|pageref|nameref|vref|cite[A-Za-z]*|[a-z]*cite|nocite|input|include|includeonly|subfile|includegraphics|usepackage|RequirePackage|documentclass|bibliography|bibliographystyle|addbibresource|url|hspace|vspace|setlength|addtolength|setcounter|addtocounter|newcommand|renewcommand|providecommand|DeclareMathOperator|newenvironment|renewenvironment|definecolor|color|pagestyle|thispagestyle|pagenumbering|graphicspath|hypersetup|geometry|linespread|fontsize|selectfont|begin|end)(?![A-Za-z@])\*?\s*(?:\[[^\]]*\]\s*)*(?:\{(?:[^{}]|\{[^{}]*\})*\}\s*){0,3}/g;

function stripComments(text) {
  return text.replace(/(^|[^\\])%.*$/gm, '$1');
}

function body(text) {
  const begin = text.search(/\\begin\s*\{document\}/);
  if (begin < 0) return text;
  const from = text.indexOf('}', begin) + 1;
  const end = text.search(/\\end\s*\{document\}/);
  return text.slice(from, end > from ? end : undefined);
}

/** Counts in plain text that is already free of LaTeX. */
function countPlain(text) {
  const cjk = (text.match(CJK) || []).length;
  const words = (text.replace(CJK, ' ').match(WORD) || []).length;
  return { cjk, words };
}

/** LaTeX → the text a reader reads, with math taken out and counted. */
export function readable(src) {
  let text = src;
  const tally = { inlineMath: 0, displayMath: 0 };
  text = text.replace(new RegExp(`\\\\begin\\s*\\{(${SKIP_ENVS})\\*?\\}[\\s\\S]*?\\\\end\\s*\\{\\1\\*?\\}`, 'g'), ' ');
  text = text.replace(new RegExp(`\\\\begin\\s*\\{(${DISPLAY_ENVS})(\\*?)\\}[\\s\\S]*?\\\\end\\s*\\{\\1\\2\\}`, 'g'), () => { tally.displayMath++; return ' '; });
  text = text.replace(/\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]/g, () => { tally.displayMath++; return ' '; });
  text = text.replace(/(?<!\\)\$(?:\\.|[^$\\])+?\$|\\\([\s\S]*?\\\)/g, () => { tally.inlineMath++; return ' '; });
  text = text.replace(/\\href\s*\{[^{}]*\}/g, ' ');
  text = text.replace(DROP_ARGS, ' ');
  text = text.replace(/\\[A-Za-z@]+\*?(?:\s*\[[^\]]*\])?/g, ' ');
  text = text.replace(/\\[^A-Za-z]/g, ' ');
  text = text.replace(/[{}~&^_#]/g, ' ');
  return { text, ...tally };
}

/**
 * Totals and a per-section breakdown. `whole` = false counts the text as it is (a selection
 * or a file without \begin{document}); otherwise only the document body counts.
 */
export function countTex(source, { whole = true } = {}) {
  let src = stripComments(String(source || '').replace(/\r\n?/g, '\n'));
  if (whole) src = body(src);
  const figures = (src.match(/\\begin\s*\{(?:figure|wrapfigure|SCfigure)\*?\}/g) || []).length;
  const tables = (src.match(/\\begin\s*\{(?:table|wraptable|longtable|sidewaystable)\*?\}/g) || []).length;
  const heads = [...src.matchAll(HEADING)];
  const sections = [];
  const pieces = [];
  let at = 0;
  let current = { title: '（开头）', level: '', start: 0 };
  for (const m of heads) {
    pieces.push([current, src.slice(at, m.index)]);
    current = { title: m[2].replace(/\\[A-Za-z]+\s*/g, '').replace(/[{}]/g, '').trim() || m[1], level: m[1] };
    at = m.index;
  }
  pieces.push([current, src.slice(at)]);
  const total = { cjk: 0, words: 0, inlineMath: 0, displayMath: 0, chars: 0 };
  for (const [head, piece] of pieces) {
    const r = readable(piece);
    const c = countPlain(r.text);
    total.cjk += c.cjk;
    total.words += c.words;
    total.inlineMath += r.inlineMath;
    total.displayMath += r.displayMath;
    total.chars += r.text.replace(/\s+/g, '').length;
    if (head.level || c.cjk || c.words) sections.push({ title: head.title, level: head.level, cjk: c.cjk, words: c.words, math: r.inlineMath + r.displayMath });
  }
  return { ...total, total: total.cjk + total.words, figures, tables, sections };
}
