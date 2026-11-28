/**
 * Renderer copy of electron/lib/tex-magic.js: reads `% !TeX program = xelatex`
 * from the top of a TeX file. tests/test-writing-tools.mjs checks both copies agree.
 */

export const PROGRAMS = {
  pdflatex: 'pdflatex', pdftex: 'pdflatex', latex: 'pdflatex', pdflatexmk: 'pdflatex',
  xelatex: 'xelatex', xetex: 'xelatex', xelatexmk: 'xelatex',
  lualatex: 'lualatex', luatex: 'lualatex', lualatexmk: 'lualatex',
  latexmk: 'latexmk'
};

export function magicHead(text) {
  const src = String(text || '').slice(0, 8192);
  const begin = src.indexOf('\\begin{document}');
  return begin >= 0 ? src.slice(0, begin) : src;
}

export function texProgram(text) {
  const m = magicHead(text).match(/^[ \t]*%+[ \t]*!\s*TEX\s+(?:TS-)?program\s*=\s*([A-Za-z-]+)/im);
  return m ? PROGRAMS[m[1].toLowerCase()] || '' : '';
}

/** The file a `% !TeX root = main.tex` comment points to, as written, or ''. */
export function texRoot(text) {
  const m = magicHead(text).match(/^[ \t]*%+[ \t]*!\s*TEX\s+root\s*=\s*(.+?)\s*$/im);
  return m ? m[1] : '';
}

/** True when the text is a complete document of its own: a \documentclass (other than a
 *  subfiles child, which belongs to its main file) and a \begin{document}. */
export function isStandaloneDocument(text) {
  const src = String(text || '').replace(/(^|[^\\])%.*$/gm, '$1');
  const cls = src.match(/\\documentclass\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/);
  return !!cls && cls[1].trim() !== 'subfiles' && /\\begin\s*\{document\}/.test(src);
}
