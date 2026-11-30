// ⌘-click targets and \begin/\end pairs, promoting and moving sections, and the word count.
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const load = (rel) => import(pathToFileURL(path.join(process.cwd(), rel)).href);
const jump = await load('src/js/tex-jump.js');
const level = await load('src/js/section-level.js');
const { countTex } = await load('src/js/tex-count.js');

/* ----- what is under the mouse for ⌘-click */
{
  const line = 'see \\cref{fig:a,eq:b} and \\cite[p.~3]{knuth, lamport}';
  assert.equal(jump.commandAt(line, 12)?.item, 'fig:a', 'first key of a list');
  assert.equal(jump.commandAt(line, 18)?.item, 'eq:b', 'second key of a list');
  assert.equal(jump.commandAt(line, 47)?.item, 'lamport', 'key after the optional argument');
  assert.equal(jump.commandAt(line, 28)?.cmd, 'cite');
  assert.equal(jump.commandAt(line, 2), null, 'plain text is not a target');
}

/* ----- \begin / \end partners, nested and on one line */
{
  const doc = ['\\begin{align}', 'a', '\\begin{align}', 'b', '\\end{align}', '\\end{align}  % \\end{align}', '\\begin{x}\\end{x}'];
  assert.equal(jump.environmentPartner(doc, 1, 'align', true)?.line, 6, 'outer begin finds the outer end, not the comment');
  assert.equal(jump.environmentPartner(doc, 5, 'align', false)?.line, 3, 'inner end finds the inner begin');
  assert.deepEqual(jump.environmentPartner(doc, 7, 'x', true, 0), { line: 7, index: 9, nameStart: 14 });
  assert.deepEqual(jump.environmentNamePair(doc, 1, 9), [{ line: 1, start: 8, end: 13 }, { line: 6, start: 6, end: 11 }], 'names renamed together');
  assert.deepEqual(jump.environmentNamePair(doc, 7, 16), [{ line: 7, start: 15, end: 16 }, { line: 7, start: 8, end: 9 }]);
}

/* ----- sections as blocks: where they end, promote / demote, move */
{
  const doc = ['\\begin{document}', '\\section{A}', 'a', '\\subsection{A1}', 'a1', '% \\section{commented}', '\\section*{B}', 'b', '', '\\bibliography{refs}', '\\end{document}'];
  assert.equal(level.sectionEnd(doc, 1), 6, 'A runs to B; the commented heading does not end it');
  assert.equal(level.sectionEnd(doc, 3), 6, 'A1 ends where its parent does');
  assert.equal(level.sectionEnd(doc, 6), 8, 'the last section stops before the bibliography');
  assert.equal(level.headingAbove(doc, 4), 3);
  assert.deepEqual(level.shiftHeadings(doc, 1, 6, 1).lines.slice(1, 6), ['\\subsection{A}', 'a', '\\subsubsection{A1}', 'a1', '% \\section{commented}'], 'demoting takes the subsections along');
  assert.ok(level.shiftHeadings(['\\part{x}'], 0, 1, -1).error, '\\part cannot go higher');
  assert.deepEqual(level.shiftHeadings(['\\section*[s]{x} % \\section{y}'], 0, 1, -1).lines, ['\\chapter*[s]{x} % \\section{y}'], 'star and short title kept');
  assert.deepEqual(level.moveBlock(doc, 6, 8, 1).slice(0, 9), ['\\begin{document}', '\\section*{B}', 'b', '', '\\section{A}', 'a', '\\subsection{A1}', 'a1', '% \\section{commented}'], 'B moved before A with a blank line between');
}

/* ----- article classes have no \chapter */
{
  assert.equal(level.documentClass('% \\documentclass{book}\n\\documentclass[11pt, a4paper]{ctexart}'), 'ctexart', 'a commented class is skipped');
  for (const cls of ['article', 'ctexart', 'scrartcl', 'amsart', 'IEEEtran', 'revtex4-2', 'beamer', 'elsarticle']) {
    const levels = level.levelsForClass(cls);
    assert.ok(!levels.includes('chapter'), `${cls} has no \\chapter`);
    assert.match(level.shiftHeadings(['\\section{x}'], 0, 1, -1, levels).error || '', /最高/, `${cls}: \\section is the top`);
  }
  for (const cls of ['book', 'report', 'ctexbook', 'ctexrep', 'memoir', 'scrbook', 'thuthesis', '']) {
    assert.ok(level.levelsForClass(cls).includes('chapter'), `${cls || 'unknown class'} keeps \\chapter`);
  }
  const art = level.levelsForClass('ctexart');
  assert.deepEqual(level.shiftHeadings(['\\part{P}', '\\subsection{x}'], 0, 2, -1, art).lines, ['\\part{P}', '\\section{x}'], '\\part is left alone in an article');
}

/* ----- word count: only what a reader reads */
{
  const doc = String.raw`\documentclass{article}
\usepackage{amsmath} % preamble words don't count
\begin{document}
\section{引言 Introduction}
这是中文句子，含有 English words here. 见 \cref{eq:a} 和 \cite{knuth}。
\begin{equation}\label{eq:a} E = mc^2 \end{equation}
行内 $a+b$ 与 \(c\) 公式。\textbf{Bold text} and \emph{emph}.
% 注释不算
\begin{figure}\includegraphics{fig.png}\caption{图注 caption}\end{figure}
\subsection*{方法}
\begin{tikzpicture}\node {not counted};\end{tikzpicture}
最后一句。
\end{document}`;
  const r = countTex(doc);
  assert.deepEqual({ cjk: r.cjk, words: r.words, total: r.total, inline: r.inlineMath, display: r.displayMath, figures: r.figures },
    { cjk: 25, words: 9, total: 34, inline: 2, display: 1, figures: 1 });
  assert.deepEqual(r.sections.map((s) => [s.title, s.cjk, s.words]), [['引言 Introduction', 19, 9], ['方法', 6, 0]]);
  assert.equal(countTex('\\includegraphics{a.png} 图', { whole: false }).words, 0, '\\includegraphics is not read as \\include + "graphics"');
}

console.log('PASS tex tools: ⌘-click targets, environment pairs, section levels by class, word count.');
