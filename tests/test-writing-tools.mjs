import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const load = (rel) => import(pathToFileURL(path.join(root, rel)).href);
const require = createRequire(import.meta.url);

/* ----- % !TeX program: the renderer and main-process copies must agree */
{
  const web = await load('src/js/tex-magic.js');
  const node = require('../electron/lib/tex-magic.js');
  assert.deepEqual(web.PROGRAMS, node.PROGRAMS);
  const cases = [
    ['% !TeX program = xelatex\n\\documentclass{article}', 'xelatex'],
    ['%!TEX TS-program = pdflatexmk\n', 'pdflatex'],
    ['  %% !tex program=LuaLaTeX\n', 'lualatex'],
    ['% !TeX root = main.tex\n% !TeX program = latexmk\n', 'latexmk'],
    ['% !TeX program = xetex', 'xelatex'],
    ['% !TeX program = context', ''],
    ['\\documentclass{article}\n\\begin{document}\n% !TeX program = xelatex\n', ''],
    ['\\newcommand{\\x}{1} % !TeX program = xelatex', ''],
    ['', '']
  ];
  for (const [text, want] of cases) {
    assert.equal(web.texProgram(text), want, JSON.stringify(text));
    assert.equal(node.texProgram(text), want, JSON.stringify(text));
  }
}

/* ----- reference checks */
{
  const { scanKeys, RefIndex, replaceSpots, closestKey, validLabelName } = await load('src/js/ref-check.js');
  const scan = scanKeys([
    'See \\cref{fig:a, tab:b} and \\cite[p.~3]{knuth, lamport}. % \\ref{commented}',
    '\\label{fig:a}\\label[equation]{eq:x}',
    '\\begin{verbatim}',
    '\\ref{inside-verbatim}',
    '\\end{verbatim}',
    '\\nocite{*}\\newcommand{\\mylab}[1]{\\label{#1}}',
    '\\bibitem{local}'
  ].join('\n'));
  assert.deepEqual(scan.refs.map((r) => [r.name, r.line, r.col, r.endCol]), [['fig:a', 1, 11, 16], ['tab:b', 1, 18, 23]]);
  assert.deepEqual(scan.cites.map((c) => c.name), ['knuth', 'lamport']);
  assert.deepEqual(scan.labels.map((l) => l.name), ['fig:a', 'eq:x']);
  assert.deepEqual(scan.bibitems.map((b) => b.name), ['local']);

  const idx = new RefIndex();
  idx.setFile('/p/main.tex', '\\label{sec:intro}\n\\label{fig:plot}\nSee \\ref{fig:plt} and \\eqref{eq:none}.\n\\cite{knuth,knuht}\n\\label{dup}');
  idx.setFile('/p/ch1.tex', '\\label{dup}\n\\ref{sec:intro}\n\\ref{dup}');
  const probs = idx.diagnose('/p/main.tex', new Set(['knuth']));
  const by = (code) => probs.filter((p) => p.code === code).map((p) => p.name);
  assert.deepEqual(by('undefined-ref'), ['fig:plt', 'eq:none']);
  assert.equal(probs.find((p) => p.name === 'fig:plt').suggestion, 'fig:plot');
  assert.deepEqual(by('undefined-cite'), ['knuht']);
  assert.equal(probs.find((p) => p.name === 'knuht').suggestion, 'knuth');
  assert.deepEqual(by('duplicate-label'), ['dup']);
  assert.deepEqual(by('unused-label'), ['fig:plot']);
  // An unreadable file means the index is partial: no undefined/unused claims.
  idx.complete = false;
  assert.deepEqual(idx.diagnose('/p/main.tex', new Set(['knuth'])).map((p) => p.code).sort(), ['duplicate-label', 'undefined-cite']);
  idx.complete = true;
  // No bibliography loaded: citations are not judged.
  assert.equal(idx.diagnose('/p/main.tex').filter((p) => p.code === 'undefined-cite').length, 0);
  // xr / externaldocument projects borrow labels from elsewhere.
  idx.setFile('/p/xr.tex', '\\externaldocument{other}');
  assert.equal(idx.diagnose('/p/main.tex').filter((p) => p.code === 'undefined-ref').length, 0);

  assert.deepEqual(idx.keyAt('/p/ch1.tex', 2, 7), { name: 'sec:intro', line: 2, col: 6, endCol: 15 });
  assert.equal(idx.keyAt('/p/ch1.tex', 2, 2), null);
  const occ = idx.occurrences('sec:intro');
  assert.deepEqual(occ.map((o) => [o.file, o.spots.length]), [['/p/main.tex', 1], ['/p/ch1.tex', 1]]);
  assert.equal(replaceSpots('a \\ref{x} \\ref{x}\n\\label{x}\n', [{ line: 1, col: 8, endCol: 9 }, { line: 1, col: 16, endCol: 17 }, { line: 2, col: 8, endCol: 9 }], 'yy'),
    'a \\ref{yy} \\ref{yy}\n\\label{yy}\n');
  assert.equal(closestKey('abc', ['xyz']), '');
  assert.ok(validLabelName('fig:a-1') && !validLabelName('a b') && !validLabelName('a,b') && !validLabelName(''));
}

/* ----- math snippets */
{
  const { findSnippet, toSnippet, plainText, insideTextArgument, SNIPPETS } = await load('src/js/math-snippets.js');
  const math = () => true, prose = () => false;
  const hit = (before, after = '', isMath = math, isProse) => {
    const r = findSnippet(before, after, isMath, isProse);
    return r && { trigger: r.snippet.trigger, remove: r.remove, removeAfter: r.removeAfter, body: r.body };
  };
  assert.deepEqual(hit('a+//'), { trigger: '//', remove: 2, removeAfter: 0, body: '\\\\frac{$1\\}{$2\\}$0' });
  assert.equal(hit('x @a').body, '\\\\alpha');
  assert.equal(hit(':e').body, '\\\\varepsilon');
  assert.equal(hit('x^2 + y sr').body, '^{2\\}');
  assert.equal(hit('\\sq'), null, 'typing \\sqrt by hand is left alone');
  assert.equal(hit('\\cdot'), null);
  assert.equal(hit('\\ddot'), null);
  assert.equal(hit('ddot').trigger, 'ddot', 'the longer trigger wins');
  assert.equal(hit('what'), null, 'word triggers need a word start');
  assert.equal(hit('\\text{the sum'), null, 'no snippets inside \\text{}');
  assert.equal(hit('\\label{eq:sum'), null);
  assert.equal(hit('a <=').body, '\\\\le ');
  assert.deepEqual(hit('lr(', ')'), { trigger: 'lr(', remove: 3, removeAfter: 1, body: '\\\\left( $1 \\\\right) $0' });
  assert.equal(hit('lr{', '}').body, '\\\\left\\\\{ $1 \\\\right\\\\\\} $0');
  assert.equal(hit('//', '', prose), null, 'math snippets need math');
  // auto subscripts
  assert.equal(hit('x1').body, 'x_1');
  assert.equal(hit('a+b2').body, 'b_2');
  assert.equal(hit('\\log2'), null);
  assert.equal(hit('ab2'), null);
  assert.equal(hit('1e2'), null);
  assert.equal(hit('x_12').body, 'x_{12\\}');
  assert.equal(hit('x1', '', prose), null);
  // prose snippets
  assert.equal(hit('see mk', '', prose).body, '\\$$1\\$$0');
  assert.equal(hit('see mk', '', math), null, 'mk is for prose only');
  assert.equal(hit('see mk', '', prose, () => false), null, 'not in comments or code');
  assert.equal(hit('bookmk', '', prose), null);
  assert.equal(hit('\\texttt{mk', '', prose), null);
  assert.ok(insideTextArgument('\\text{a \\frac{1}{'));
  assert.ok(!insideTextArgument('\\frac{\\text{a}}{'));
  // templates: literal backslashes, braces and dollars survive Monaco's snippet syntax
  assert.equal(toSnippet('\\left\\{ $1 \\right\\} ${2:\\infty}$0'), '\\\\left\\\\{ $1 \\\\right\\\\\\} ${2:\\\\infty}$0');
  assert.equal(plainText('\\lim_{${1:n} \\to ${2:\\infty}} $0'), '\\lim_{n \\to \\infty} ');
  assert.equal(new Set(SNIPPETS.map((s) => s.trigger)).size, SNIPPETS.length, 'triggers are unique');
}

/* ----- TODO items in the outline */
{
  const { todosIn, projectOutline } = await load('src/js/project-outline.js');
  const text = [
    '\\section{Intro}',
    'Text % TODO: cite the survey',
    '50\\% done %fixme tighten',
    '\\todo[inline]{rewrite this}\\missingfigure{plot}',
    '% just a note',
    '\\begin{verbatim}',
    '% TODO inside verbatim',
    '\\end{verbatim}',
    '\\renewcommand{\\todo}[1]{#1}'
  ].join('\n');
  assert.deepEqual(todosIn(text).map((t) => [t.line, t.tag, t.title]), [
    [2, 'TODO', 'cite the survey'], [3, 'FIXME', 'tighten'], [4, 'TODO', 'rewrite this'], [4, '缺图', 'plot']
  ]);
  const files = {
    '/p/main.tex': '\\chapter{One}\n\\input{sec}\n% TODO after input',
    '/p/sec.tex': '\\section{Two}\n% XXX check numbers'
  };
  const outline = await projectOutline('/p/main.tex', async (f) => files[f] || '');
  assert.deepEqual(outline.map((o) => [o.rel, o.line, o.todo ? o.tag : o.title, o.level]), [
    ['main.tex', 1, 'One', 1], ['sec.tex', 1, 'Two', 2], ['sec.tex', 2, 'XXX', 3], ['main.tex', 3, 'TODO', 3]
  ]);
}

/* ----- table column operations */
{
  const t = await load('src/js/table-edit.js');
  const src = [
    '\\begin{tabular}{l|c >{\\bfseries}r}',
    '  \\toprule',
    '  Name & Value & 中文 \\\\',
    '  \\midrule',
    '  a & \\multicolumn{2}{c}{wide} \\\\',
    '  b & 2 & 3 \\\\ % c & d',
    '  \\bottomrule',
    '\\end{tabular}'
  ].join('\n');
  const apply = (text, r) => { assert.ok(!r.error, r.error); return text.slice(0, r.start) + r.text + text.slice(r.end); };
  const lines = (text) => text.split('\n');
  const value = src.indexOf('Value') + 2;

  let out = apply(src, t.insertColumn(src, value, 'right'));
  assert.deepEqual(lines(out).slice(0, 6), [
    '\\begin{tabular}{l|cc>{\\bfseries}r}', '  \\toprule', '  Name & Value & & 中文 \\\\', '  \\midrule',
    '  a & \\multicolumn{3}{c}{wide} \\\\', '  b & 2 & & 3 \\\\ % c & d'
  ]);
  out = apply(src, t.insertColumn(src, src.indexOf('Name'), 'left'));
  assert.equal(lines(out)[0], '\\begin{tabular}{ll|c>{\\bfseries}r}');
  assert.equal(lines(out)[2], '   & Name & Value & 中文 \\\\');
  out = apply(src, t.deleteColumn(src, value));
  assert.deepEqual(lines(out).slice(0, 6), [
    '\\begin{tabular}{l|>{\\bfseries}r}', '  \\toprule', '  Name & 中文 \\\\', '  \\midrule', '  a & \\multicolumn{1}{c}{wide} \\\\', '  b & 3 \\\\ % c & d'
  ]);
  assert.match(t.moveColumn(src, value, 1).error, /multicolumn/);
  assert.match(t.moveColumn(src, src.indexOf('Name'), -1).error, /第一列/);
  assert.match(t.insertColumn('no table here', 3).error, /不在表格/);

  const simple = '\\begin{tabular}{lcr}\nx & yy & z \\\\\n1 & 2 & 3\n\\end{tabular}';
  const moved = t.moveColumn(simple, simple.indexOf('x'), 1);
  assert.equal(apply(simple, moved), '\\begin{tabular}{clr}\nyy & x & z \\\\\n2 & 1 & 3\n\\end{tabular}');
  assert.deepEqual(moved.cell, { row: 0, col: 1 });
  const gap = '\\begin{tabular}{lccr}\n甲 & 乙 & & 丙 \\\\\n\\end{tabular}';
  assert.equal(apply(gap, t.moveColumn(gap, gap.indexOf('& &') + 2, -1)).split('\n')[1], '甲 & & 乙 & 丙 \\\\', 'moving an empty column keeps one space around each &');
  const after = apply(simple, moved);
  assert.equal(after.slice(t.cellOffset(after, moved.start + 1, 0, 1)).slice(0, 1), 'x', 'caret follows the moved cell');
  assert.equal(apply(simple, t.alignTable(simple, simple.indexOf('x'))), '\\begin{tabular}{lcr}\nx & yy & z \\\\\n1 & 2  & 3\n\\end{tabular}');
  assert.equal(apply(simple, t.insertRow(simple, simple.indexOf('x'))), '\\begin{tabular}{lcr}\nx & yy & z \\\\\n& & \\\\\n1 & 2 & 3\n\\end{tabular}');

  const mat = '$\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}$';
  assert.equal(apply(mat, t.insertColumn(mat, mat.indexOf(' b ') + 1, 'right')), '$\\begin{pmatrix} a & b & \\\\ c & d & \\end{pmatrix}$');
  assert.equal(apply(mat, t.deleteColumn(mat, mat.indexOf(' a ') + 1)), '$\\begin{pmatrix} b \\\\ d \\end{pmatrix}$');
  assert.equal(apply(mat, t.insertRow(mat, mat.indexOf(' d ') + 1)), '$\\begin{pmatrix} a & b \\\\ c & d \\\\\n& \\end{pmatrix}$');

  const tblr = '\\begin{tblr}{colspec={lX}, hlines}\n A & B \\\\\n\\end{tblr}';
  assert.equal(apply(tblr, t.insertColumn(tblr, tblr.indexOf('A'), 'right')), '\\begin{tblr}{colspec={llX}, hlines}\n A & & B \\\\\n\\end{tblr}');
  const nested = '\\begin{tabular}{ll}\n\\begin{tabular}{c}x\\\\y\\end{tabular} & q \\\\\n\\end{tabular}';
  assert.equal(apply(nested, t.insertColumn(nested, nested.indexOf('q'), 'right')).split('\n')[1], '\\begin{tabular}{c}x\\\\y\\end{tabular} & q & \\\\');
  assert.deepEqual(t.parseSpec('@{}*{2}{c}|p{3cm}<{\\hfill}@{}').map((i) => i.text), ['@{}', 'c', 'c', '|', 'p{3cm}<{\\hfill}', '@{}']);
}

/* ----- citations in Markdown notes */
{
  const { parseBib } = await load('src/js/bib.js');
  const { formatGBT, compressNumbers, createCitations, citationsToLatex, bibText } = await load('src/js/md-cite.js');
  const { renderMarkdown, mdToLatex } = await load('src/js/markdown.js');
  const bib = parseBib(`
@article{knuth1984tex, author = {Knuth, Donald E.}, title = {Literate Programming}, journal = {The Computer Journal}, volume = {27}, number = {2}, pages = {97--111}, year = {1984}, doi = {10.1093/comjnl/27.2.97}}
@book{lamport1994latex, author = {Lamport, Leslie}, title = {{LaTeX}: A Document Preparation System}, publisher = {Addison-Wesley}, address = {Reading, MA}, year = {1994}, edition = {2nd}}
@inproceedings{many, author = {A. One and B. Two and C. Three and D. Four}, title = {Big Team}, booktitle = {Proc. of Things}, year = {2020}, pages = {1--9}}
@phdthesis{zhang, author = {张三 and 李四}, title = {谱方法研究}, school = {某某大学}, address = {北京}, year = {2021}}
@misc{arx, author = {Erd\\H{o}s, Paul}, title = {On Graphs}, eprint = {2101.00001}, archiveprefix = {arXiv}, year = {2021}}`);
  const byKey = Object.fromEntries(bib.map((e) => [e.key, e]));
  assert.equal(formatGBT(byKey.knuth1984tex), 'KNUTH D E. Literate Programming[J]. The Computer Journal, 1984, 27(2): 97-111. DOI:10.1093/comjnl/27.2.97.');
  assert.equal(formatGBT(byKey.lamport1994latex), 'LAMPORT L. LaTeX: A Document Preparation System[M]. 2 ed. Reading, MA: Addison-Wesley, 1994.');
  assert.equal(formatGBT(byKey.many), 'ONE A, TWO B, THREE C, et al. Big Team[C]//Proc. of Things. 2020: 1-9.');
  assert.equal(formatGBT(byKey.zhang), '张三, 李四. 谱方法研究[D]. 北京: 某某大学, 2021.');
  assert.equal(formatGBT(byKey.arx), 'ERDŐS P. On Graphs[EB/OL]. arXiv:2101.00001. 2021. https://arxiv.org/abs/2101.00001.');
  assert.equal(bibText('Schr{\\"o}dinger --- \\& co'), 'Schrödinger — & co');
  assert.equal(compressNumbers([5, 1, 2, 3, 3]), '1-3,5');
  assert.equal(compressNumbers([1, 2, 4]), '1,2,4');

  const lookup = (k) => byKey[k] || null;
  const html = renderMarkdown('如 @knuth1984tex 所述[@lamport1994latex; @knuth1984tex]，另见 [@many, p. 3] 与 [@nope]。邮件 me@example.com，[email @ home]。', { vault: true, citeLookup: lookup });
  assert.match(html, /Knuth\[1\]<\/span>/);
  assert.match(html, /<sup class="md-cite"[^>]*>\[1,2\]<\/sup>/);
  assert.match(html, /<sup class="md-cite"[^>]*>\[3\]p\. 3<\/sup>/);
  assert.match(html, /md-cite missing[^>]*>@nope\?/);
  assert.match(html, /me@example\.com/);
  assert.match(html, /\[email @ home\]/);
  assert.match(html, /<section class="md-references"><h2>参考文献<\/h2><ol><li value="1"[^>]*><span class="md-ref-num">\[1\]<\/span> KNUTH D E\./);
  assert.equal((html.match(/<li /g) || []).length, 3);
  assert.doesNotMatch(renderMarkdown('[@knuth1984tex]', { vault: true }), /md-cite/, 'no lookup, no citations');
  assert.equal(createCitations(lookup).bracket('see @knuth1984tex, ch. 2'), 'see <sup class="md-cite" title="[1] KNUTH D E. Literate Programming[J]. The Computer Journal, 1984, 27(2): 97-111. DOI:10.1093/comjnl/27.2.97." data-cite="knuth1984tex">[1]ch. 2</sup>');

  assert.equal(citationsToLatex('A [@a; @b] B [see @c, p. 5] C [@d, p. 2] @e'), 'A \\cite{a,b} B \\cite[see][p. 5]{c} C \\cite[p. 2]{d} @e');
  assert.equal(citationsToLatex('@e and @f', new Set(['e'])), '\\citet{e} and @f');
  assert.match(mdToLatex('Text [@knuth1984tex] 50% done'), /Text \\cite\{knuth1984tex\} 50\\% done/);
}

/* ----- track changes (changes package) */
{
  const tc = await load('src/js/track-changes.js');
  const doc = '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n';
  const base = doc + 'The quick fox jumps. See \\ref{sec:a} and $x+1$. 我们使用谱方法。\n\\end{document}\n';
  const now = doc + 'A slow fox jumps high. See \\ref{sec:b} and $x+2$. 我们采用谱方法。\n\\end{document}\n';
  const mathAt = (o) => { const i = now.indexOf('$x'); return o > i && o < i + 6; };
  const r = tc.trackedEdits(base, now, mathAt);
  let out = now;
  for (const e of [...r.edits].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  assert.match(out, /\\replaced\{A slow\}\{The quick\} fox jumps\\added\{ high\}\./);
  assert.match(out, /\\replaced\{采\}\{使\}用谱方法/);
  assert.match(out, /\\ref\{sec:b\}/, 'label arguments are left alone');
  assert.match(out, /\$x\+2\$/, 'math is left alone');
  assert.deepEqual(r.skipped.map((s) => s.reason).sort(), ['公式', '命令参数']);
  // accepting every change gives back the edited text, rejecting gives back the original body
  assert.equal(tc.resolveAll(out, true), now);
  const back = tc.resolveAll(out, false);
  assert.match(back, /The quick fox jumps\. See \\ref\{sec:b\} and \$x\+2\$\. 我们使用谱方法。/);

  const items = tc.parseChanges('x \\added[id=LJ]{new} \\deleted{old} \\replaced{b}{a} % \\added{no}\n\\highlight{h}\\comment{note}');
  assert.deepEqual(items.map((i) => [i.kind, i.text, i.old, i.author]), [['added', 'new', '', 'LJ'], ['deleted', 'old', '', ''], ['replaced', 'b', 'a', ''], ['highlight', 'h', '', ''], ['comment', 'note', '', '']]);
  assert.equal(tc.resolvedText(items[2], false), 'a');
  assert.equal(tc.resolveAll('a \\added{\\textbf{b}} c', true), 'a \\textbf{b} c');
  assert.equal(tc.resolveAll('\\added{x \\deleted{y} z}', false), '');
  const pkg = tc.ensureChangesPackage(doc);
  assert.equal(doc.slice(0, pkg.start) + pkg.text + doc.slice(pkg.end), '\\documentclass{article}\n\\usepackage{amsmath}\n\\usepackage[markup=default]{changes}\n\\begin{document}\n');
  assert.equal(tc.ensureChangesPackage('\\usepackage[final]{changes}\n\\begin{document}'), null);
  const withAuthor = tc.ensureChangesPackage(doc, 'LJ');
  assert.match(withAuthor.text, /changes\}\n\\definechangesauthor\[name=\{LJ\}\]\{LJ\}\n$/);
  const haveKg = '\\usepackage{changes}\n\\begin{document}';
  const addAuthor = tc.ensureChangesPackage(haveKg, 'LJ');
  assert.equal(haveKg.slice(0, addAuthor.start) + addAuthor.text + haveKg.slice(addAuthor.end), '\\usepackage{changes}\n\\definechangesauthor[name={LJ}]{LJ}\n\\begin{document}');
  assert.equal(tc.ensureChangesPackage('\\usepackage{changes}\n\\definechangesauthor[color=red]{LJ}\n\\begin{document}', 'LJ'), null);
  assert.equal(tc.ensureChangesPackage('chapter text only', 'LJ'), null);
  assert.equal(tc.hasPreamble(doc), true);
  assert.equal(tc.hasPreamble('\\section{A} text'), false);
  assert.deepEqual(tc.parseChanges('\\replaced{ab}{c}')[0].spans, [[10, 12], [14, 15]]);
  const preamble = tc.trackedEdits(doc + 'x', '\\documentclass{book}\n\\usepackage{amsmath}\n\\begin{document}\nx');
  assert.equal(preamble.marked, 0);
  assert.equal(preamble.skipped[0].reason, '导言区');
}

{
  // Visual mode: what a line reads like once concealed.
  const { concealLine, skippedLines } = await import('../src/js/conceal.js');
  const look = (line) => {
    const c = concealLine(line);
    const hidden = new Array(line.length).fill(false);
    for (const [s, e] of c.hide) for (let i = s; i < e; i++) hidden[i] = true;
    let out = '';
    for (let i = 0; i <= line.length; i++) { for (const [at, t] of c.inject) if (at === i) out += t; if (i < line.length && !hidden[i]) out += line[i]; }
    return out;
  };
  assert.equal(look('\\section{Introduction}\\label{sec:intro}'), '§ Introduction\\label{sec:intro}');
  assert.equal(look('  \\item First $\\alpha \\leq \\beta$ and \\textbf{bold \\emph{it}} 50\\% % \\alpha'), '  • First $α ≤ β$ and bold it 50% % \\alpha');
  assert.equal(look('See \\cite{knuth,lamport} and \\eqref{eq:1}, \\ref{fig:a}.'), 'See [knuth,lamport] and (eq:1), →fig:a.');
  assert.equal(look('$\\alpha x + \\infty$'), '$αx + ∞$');
  assert.equal(look('\\item[(a)] text'), '(a) text');
  assert.equal(look('\\textbf{unclosed'), '\\textbf{unclosed');
  assert.equal(look('\\alphabet'), '\\alphabet');
  assert.ok(concealLine('% only a comment').style.some(([, , cls]) => cls === 'vm-comment'));
  assert.deepEqual([...skippedLines('\\documentclass{article}\n\\begin{document}\nA\n\\begin{verbatim}\n\\alpha\n\\end{verbatim}\nB')], [1, 2, 4, 5, 6]);
}

{
  // Handwriting search: thinning, normalisation and ranking on synthetic shapes.
  const hw = await import('../src/js/handwrite.js');
  const W = 60;
  const bitmap = (fill) => { const img = new Uint8Array(W * W); for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) img[y * W + x] = fill(x, y) ? 1 : 0; return img; };
  const bar = bitmap((x, y) => x >= 8 && x < 52 && y >= 27 && y < 33);
  const thinBar = hw.thin(Uint8Array.from(bar), W, W);
  const rows = new Set(); thinBar.forEach((v, i) => { if (v) rows.add(Math.floor(i / W)); });
  assert.ok(rows.size <= 2, 'a thick bar thins to a line');
  const templates = [
    { tex: '-', glyph: '−', shapes: [hw.imageShape(bar, W, W)] },
    { tex: '|', glyph: '|', shapes: [hw.imageShape(bitmap((x, y) => y >= 8 && y < 52 && x >= 27 && x < 33), W, W)] },
    { tex: 'o', glyph: 'o', shapes: [hw.imageShape(bitmap((x, y) => { const r = Math.hypot(x - 30, y - 30); return r > 17 && r < 23; }), W, W)] },
    { tex: 'x', glyph: '×', shapes: [hw.imageShape(bitmap((x, y) => x > 8 && x < 52 && (Math.abs(x - y) < 3 || Math.abs(x + y - 60) < 3)), W, W)] },
  ];
  const line = (x0, y0, x1, y1) => Array.from({ length: 11 }, (_, i) => ({ x: x0 + (x1 - x0) * i / 10, y: y0 + (y1 - y0) * i / 10 }));
  const circle = Array.from({ length: 41 }, (_, i) => ({ x: 100 + 50 * Math.cos(i / 40 * 2 * Math.PI), y: 100 + 50 * Math.sin(i / 40 * 2 * Math.PI) }));
  assert.equal(hw.rank(hw.strokeShape([line(10, 52, 190, 48)]), templates)[0].tex, '-');
  assert.equal(hw.rank(hw.strokeShape([line(98, 10, 103, 190)]), templates)[0].tex, '|');
  assert.equal(hw.rank(hw.strokeShape([circle]), templates)[0].tex, 'o');
  assert.equal(hw.rank(hw.strokeShape([line(20, 20, 180, 180), line(180, 20, 20, 180)]), templates)[0].tex, 'x');
  assert.equal(hw.strokeShape([]), null);
  assert.ok(hw.strokeShape([[{ x: 5, y: 5 }]]).points.length === 1, 'a dot is one cell');
}

{
  // Grammar check: action titles, CJK filtering, finding the LTeX+ install.
  const g = await import('../src/js/grammar.js');
  assert.equal(g.actionTitle("Use 'These'"), '改为 “These”');
  assert.equal(g.actionTitle("Add 'sentense' to dictionary"), '把 “sentense” 加入词典');
  assert.equal(g.actionTitle('Disable rule'), '关闭这条规则');
  assert.equal(g.actionTitle('Hide false positive'), '忽略这一处（误报）');
  const lines = ['This are fine.', '我们研究谱方法 sentense'];
  const lineText = (n) => lines[n - 1] || '';
  const diag = (line, a, b) => ({ range: { start: { line, character: a }, end: { line, character: b } }, message: 'msg', code: 'R' });
  assert.deepEqual(g.toMarker(diag(0, 0, 4), lineText, 2), { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 5, message: 'msg', severity: 2, source: 'LTeX+', code: 'R' });
  assert.equal(g.toMarker(diag(1, 0, 4), lineText, 2), null, 'Chinese text is not flagged');
  assert.ok(g.toMarker(diag(1, 8, 16), lineText, 2), 'English inside a Chinese line still is');

  const fs = await import('node:fs');
  const os = await import('node:os');
  const { findInstall } = require('../electron/lib/ltex.js');
  const tools = fs.mkdtempSync(path.join(os.tmpdir(), 'ltex-tools-'));
  // Real releases ship both launchers: bin/ltex-ls-plus (macOS, Linux) and bin/ltex-ls-plus.bat (Windows).
  for (const v of ['18.6.1', '19.0.0', '9.9.9']) {
    fs.mkdirSync(path.join(tools, `ltex-ls-plus-${v}`, 'bin'), { recursive: true });
    for (const launcher of ['ltex-ls-plus', 'ltex-ls-plus.bat']) fs.writeFileSync(path.join(tools, `ltex-ls-plus-${v}`, 'bin', launcher), '');
  }
  fs.mkdirSync(path.join(tools, 'ltex-ls-plus-20.0.0'));
  assert.equal(path.basename(findInstall(tools)), 'ltex-ls-plus-19.0.0', 'newest complete install');
  assert.equal(findInstall(path.join(tools, 'missing')), '');
  fs.rmSync(tools, { recursive: true, force: true });
}

{
  // Which file a build compiles.
  const m = await import('../src/js/tex-magic.js');
  assert.ok(m.isStandaloneDocument('\\documentclass[aps,prb]{revtex4-2}\n\\begin{document}\nx\n\\end{document}'));
  assert.ok(!m.isStandaloneDocument('\\section{Intro}\nText'), 'a chapter file is not');
  assert.ok(!m.isStandaloneDocument('\\documentclass[../main.tex]{subfiles}\n\\begin{document}\nx\n\\end{document}'), 'a subfiles child is not');
  assert.ok(!m.isStandaloneDocument('% \\documentclass{article}\n% \\begin{document}\n'), 'commented out is not');
  assert.ok(m.isStandaloneDocument('100\\% sure\n\\documentclass{article}\\begin{document}\\end{document}'));
  assert.equal(m.texRoot('% !TeX root = ../main.tex\n\\section{A}'), '../main.tex');
  assert.equal(m.texRoot('%!TEX root=thesis.tex\n'), 'thesis.tex');
  assert.equal(m.texRoot('\\documentclass{article}\n\\begin{document}\n% !TeX root = x.tex\n'), '', 'only before \\begin{document}');
}

{
  // quiver: finding diagrams, the public link, and the packages a diagram needs.
  const q = await import('../src/js/quiver.js');
  const doc = 'Text\n% https://q.uiver.app/#q=WzAsMixbMCwwLCJBIl1d\n\\[\\begin{tikzcd}\n\tA & B\n\\end{tikzcd}\\]\nAfter';
  const d = q.findDiagram(doc, doc.indexOf('A &'));
  assert.equal(d.q, 'WzAsMixbMCwwLCJBIl1d');
  assert.equal(doc.slice(d.start, d.end), doc.slice(doc.indexOf('% https'), doc.indexOf('\nAfter')));
  assert.ok(q.findDiagram(doc, 2) === null, 'outside a diagram');
  assert.ok(q.findDiagram(doc, doc.indexOf('#q=')), 'the link line belongs to its diagram');
  const bare = 'x\n\\begin{tikzcd} A \\arrow[r] & B \\end{tikzcd}\n';
  const b2 = q.findDiagram(bare, bare.indexOf('arrow'));
  assert.equal(b2.q, ''); assert.equal(b2.code, '\\begin{tikzcd} A \\arrow[r] & B \\end{tikzcd}');
  assert.ok(q.findDiagram('% \\begin{tikzcd} A \\end{tikzcd}', 5) === null, 'commented out');
  assert.equal(q.publicLink('% app://folio/quiver/index.html#q=ABC\n\\[x\\]'), '% https://q.uiver.app/#q=ABC\n\\[x\\]');
  assert.deepEqual(q.packagesFor([]), ['tikz-cd']);
  assert.deepEqual(q.packagesFor(['quiver 1.6.0', 'tikz-nfold']), ['quiver', 'tikz-nfold']);
  const pre = '\\documentclass{article}\n\\usepackage{amsmath,tikz-cd}\n\\begin{document}\n';
  assert.equal(q.packageEdit(pre, ['tikz-cd']), null, 'already loaded');
  const e = q.packageEdit(pre, ['quiver']);
  assert.equal(e.text, '\\usepackage{quiver}\n'); assert.equal(pre.slice(0, e.start).endsWith('tikz-cd}\n'), true);
  assert.equal(q.packageEdit('\\section{A}', ['tikz-cd']), null, 'no preamble here');
}

{
  // File tree: build leftovers and files Folio cannot open are hidden by default.
  const v = await import('../src/js/file-visibility.js');
  for (const n of ['main.aux', 'main.log', 'main.synctex.gz', 'main.fdb_latexmk', 'main.run.xml', 'main.bbl', '.DS_Store', 'draft.tex~', 'main.synctex(busy)'])
    assert.equal(v.fileKind(n), 'build', n);
  for (const n of ['notes.docx', 'data.zip', 'talk.mp4', 'plot.tiff', 'font.otf'])
    assert.equal(v.fileKind(n), 'unsupported', n);
  for (const n of ['main.tex', 'main.pdf', 'refs.bib', 'fig.png', 'fig.eps', 'other.pdf', 'README', 'notes.md', '.latexmkrc', 'plot.py'])
    assert.equal(v.fileKind(n), 'normal', n);
  assert.equal(v.fileExt('a.synctex.gz'), 'synctex.gz');
  const f = (name, dir = '/p') => ({ type: 'file', name, path: `${dir}/${name}` });
  const tree = [
    { type: 'dir', name: 'build', path: '/p/build', children: [f('x.aux', '/p/build'), f('x.log', '/p/build')] },
    { type: 'dir', name: 'empty', path: '/p/empty', children: [] },
    { type: 'dir', name: 'figs', path: '/p/figs', children: [f('a.png', '/p/figs'), f('a.psd', '/p/figs')] },
    f('main.tex'), f('main.pdf'), f('main.aux'), f('paper.docx')
  ];
  const shown = v.visibleTree(tree);
  assert.deepEqual(shown.nodes.map((n) => n.name), ['empty', 'figs', 'main.tex', 'main.pdf'], 'a folder of leftovers goes, an empty one stays, the compiled PDF stays');
  assert.deepEqual(shown.nodes[1].children.map((n) => n.name), ['a.png']);
  assert.equal(shown.hidden, 5);
  assert.deepEqual(v.visibleTree(tree, { keep: new Set(['/p/paper.docx']) }).nodes.map((n) => n.name), ['empty', 'figs', 'main.tex', 'main.pdf', 'paper.docx'], 'open files stay');
  const all = v.visibleTree(tree, { showAll: true });
  assert.equal(all.nodes, tree, 'show all keeps the tree as it is');
  assert.equal(all.hidden, 5, 'and still counts what the default view leaves out');
}

console.log('writing tools: all checks passed');
