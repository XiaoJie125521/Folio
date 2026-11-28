'use strict';
/**
 * Magic comments at the top of a TeX file, as TeXShop, TeXstudio, TeXworks and
 * LaTeX Workshop read them:  % !TeX program = xelatex   (also TS-program, !TEX).
 * src/js/tex-magic.js holds the same rules for the renderer; keep them in step.
 */

const PROGRAMS = {
  pdflatex: 'pdflatex', pdftex: 'pdflatex', latex: 'pdflatex', pdflatexmk: 'pdflatex',
  xelatex: 'xelatex', xetex: 'xelatex', xelatexmk: 'xelatex',
  lualatex: 'lualatex', luatex: 'lualatex', lualatexmk: 'lualatex',
  latexmk: 'latexmk'
};

/** The header that editors scan: everything before \begin{document}, at most 8 KB. */
function magicHead(text) {
  const src = String(text || '').slice(0, 8192);
  const begin = src.indexOf('\\begin{document}');
  return begin >= 0 ? src.slice(0, begin) : src;
}

/** The engine a `% !TeX program` comment asks for, normalised to one Folio can run, or ''. */
function texProgram(text) {
  const m = magicHead(text).match(/^[ \t]*%+[ \t]*!\s*TEX\s+(?:TS-)?program\s*=\s*([A-Za-z-]+)/im);
  return m ? PROGRAMS[m[1].toLowerCase()] || '' : '';
}

module.exports = { texProgram, magicHead, PROGRAMS };
