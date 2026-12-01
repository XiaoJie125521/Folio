// Plain-Chinese explanations of TeX errors, their fixes, and the log context they are read from.
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const load = (rel) => import(pathToFileURL(path.join(process.cwd(), rel)).href);
const x = await load('src/js/tex-explain.js');
const { parseLatexLog } = createRequire(import.meta.url)('../electron/lib/compiler.js');

const err = (message, extra = {}) => ({ severity: 'error', source: 'latex', file: '/p/main.tex', line: 3, message, ...extra });

/* ----- the log keeps the `l.N …` context that names the command */
{
  const log = [
    './main.tex:3: Undefined control sequence.', 'l.3 Hello \\fraq', '               {1}{2}.',
    './chap.tex:1: Undefined control sequence.', '<recently read> \\mathbb ', '', 'l.1 Set $\\mathbb',
    '! Undefined control sequence.', 'l.9 hello \\textbff', '        {x}',
    './main.tex:12: LaTeX Error: Environment align undefined.'
  ].join('\n');
  const ps = parseLatexLog(log, { rootFile: '/p/main.tex' });
  assert.equal(ps[0].context, 'Hello \\fraq');
  assert.equal(ps[1].context, 'Set $\\mathbb');
  assert.equal(ps[2].context, 'hello \\textbff');
  assert.equal(ps[3].context, undefined, 'no l.N line follows: no context');
  assert.equal(x.undefinedCommand(ps[0]), 'fraq');
  assert.equal(x.undefinedCommand(ps[1]), 'mathbb');
  assert.equal(x.undefinedCommand(ps[2]), 'textbff');
}

/* ----- undefined commands: a missing package, a typo, or unknown */
{
  const pkg = x.explainProblem(err('Undefined control sequence.', { context: '$x \\in \\mathbb' }), { preamble: '\\documentclass{article}\n' });
  assert.match(pkg.title, /\\mathbb 未定义：缺少宏包/);
  assert.deepEqual(pkg.fixes, [{ kind: 'addPackage', pkg: 'amssymb', label: '加载 amssymb' }]);

  const loaded = x.explainProblem(err('Undefined control sequence.', { context: '\\mathbb' }), { preamble: '\\usepackage{amsmath, amssymb}' });
  assert.deepEqual(loaded.fixes, [], 'already loaded: nothing to add');
  assert.match(loaded.detail, /已经加载了 amssymb/);

  const commented = x.explainProblem(err('Undefined control sequence.', { context: '\\mathbb' }), { preamble: '% \\usepackage{amssymb}' });
  assert.equal(commented.fixes[0].pkg, 'amssymb', 'a commented-out \\usepackage does not count');

  const table = x.explainProblem(err('Undefined control sequence.', { context: '\\rowcolor' }), { preamble: '' });
  assert.deepEqual(table.fixes[0], { kind: 'addPackage', pkg: 'xcolor', options: 'table', label: '加载 xcolor' });
  const tableLoaded = x.explainProblem(err('Undefined control sequence.', { context: '\\rowcolor' }), { preamble: '\\usepackage{xcolor}' });
  assert.match(tableLoaded.detail, /table 选项/);

  const typo = x.explainProblem(err('Undefined control sequence.', { context: 'Hello \\fraq' }), { lineText: 'Hello \\fraq{1}{2}.' });
  assert.match(typo.title, /可能是 \\frac 拼错了/);
  assert.deepEqual(typo.fixes, [{ kind: 'replace', from: '\\fraq', to: '\\frac', label: '改成 \\frac' }]);
  const swapped = x.explainProblem(err('Undefined control sequence.', { context: '\\sectoin' }), { lineText: '\\sectoin{Intro}' });
  assert.equal(swapped.fixes[0].to, '\\section');
  const notOnLine = x.explainProblem(err('Undefined control sequence.', { context: '\\fraq' }), { lineText: 'something else' });
  assert.deepEqual(notOnLine.fixes, [], 'no rename when the line does not contain the token');
  const prefix = x.explainProblem(err('Undefined control sequence.', { context: '\\fraq' }), { lineText: '\\fraqs and more' });
  assert.deepEqual(prefix.fixes, [], 'a longer command that starts the same does not count');

  const unknown = x.explainProblem(err('Undefined control sequence.', { context: '\\myveryowncommand' }));
  assert.equal(unknown.title, '\\myveryowncommand 未定义');
  assert.deepEqual(unknown.fixes, []);
  assert.equal(x.nearestCommand('frac'), '', 'a known command is not a typo');
  assert.equal(x.nearestCommand('ab'), '', 'too short to guess');
  assert.equal(x.nearestCommand('Textbf'), 'textbf');
}

/* ----- environments, files, engines */
{
  const env = x.explainProblem(err('LaTeX Error: Environment align* undefined.'), { preamble: '' });
  assert.equal(env.fixes[0].pkg, 'amsmath');
  const thm = x.explainProblem(err('LaTeX Error: Environment theorem undefined.'));
  assert.match(thm.detail, /\\newtheorem\{theorem\}\{定理\}/);

  const sty = x.explainProblem(err("LaTeX Error: File `tcolorbox.sty' not found."));
  assert.deepEqual(sty.fixes, [{ kind: 'install', pkg: 'tcolorbox', label: '安装 tcolorbox' }]);
  assert.deepEqual(x.explainProblem(err("LaTeX Error: File `tcolorbox.sty' not found."), { live: true }).fixes, [], 'nothing to install on Overleaf');
  assert.match(x.explainProblem(err("LaTeX Error: File `fig/a.png' not found.")).title, /找不到文件 fig\/a\.png/);

  const cjk = x.explainProblem(err('Package inputenc Error: Unicode character 中 (U+4E2D)'));
  assert.equal(cjk.title, '中文需要用 XeLaTeX 编译');
  assert.deepEqual(cjk.fixes, [{ kind: 'engine', engine: 'xelatex', label: '改用 XeLaTeX' }]);
  assert.equal(x.explainProblem(err('Package fontspec Error: The fontspec package requires either XeTeX or LuaTeX.')).fixes[0].engine, 'xelatex');
}

/* ----- other common errors and warnings */
{
  assert.equal(x.explainProblem(err('Missing $ inserted.')).title, '数学符号写在了公式外面');
  const amp = x.explainProblem(err('Misplaced alignment tab character &.'), { lineText: 'Tom & Jerry' });
  assert.deepEqual(amp.fixes, [{ kind: 'replace', from: '&', to: '\\&', label: '改成 \\&' }]);
  assert.deepEqual(x.explainProblem(err('Misplaced alignment tab character &.'), { lineText: 'a & b & c' }).fixes, [], 'two & on the line: no guess');
  const pair = x.explainProblem(err('LaTeX Error: \\begin{itemize} on input line 4 ended by \\end{enumerate}.'));
  assert.match(pair.title, /\\begin\{itemize\} 和 \\end\{enumerate\} 不配对/);
  const redefine = x.explainProblem(err('LaTeX Error: Command \\R already defined.'), { lineText: '\\newcommand{\\R}{\\mathbb{R}}' });
  assert.equal(redefine.fixes[0].to, '\\renewcommand');
  assert.match(x.explainProblem({ severity: 'warning', source: 'latex', message: "Citation `knuth84' on page 1 undefined on input line 7." }).title, /找不到文献 knuth84/);
  assert.match(x.explainProblem({ severity: 'warning', source: 'latex', message: 'Overfull \\hbox（约 12.3pt）' }).title, /右边界/);
  assert.equal(x.explainProblem({ severity: 'error', source: 'folio', message: 'Undefined control sequence.' }), null, 'Folio\'s own messages are already Chinese');
  assert.equal(x.explainProblem(err('Some brand new error nobody has seen')), null);
}

/* ----- where \usepackage goes */
{
  assert.equal(x.packageInsertLine('\\documentclass{article}\n\\begin{document}\nx\n\\end{document}'), 2);
  assert.equal(x.packageInsertLine('\\documentclass{article}\n\\usepackage{a}\n\\usepackage[\n  opt\n]{b}\n\\title{x}\n\\begin{document}'), 6);
  assert.equal(x.packageInsertLine('\\documentclass[\n 12pt\n]{article}\n\\begin{document}'), 4);
  assert.equal(x.packageInsertLine('% \\usepackage{c}\n\\documentclass{article}\n\\begin{document}\n\\usepackage{late}'), 3);
  assert.equal(x.packageInsertLine('Chapter text only.'), 0);
  assert.equal(x.preambleOf('\\documentclass{a}\n\\usepackage{b}\n\\begin{document}\n\\usepackage{c}'), '\\documentclass{a}\n\\usepackage{b}\n');
}

console.log('PASS TeX error explanations: log context, missing packages, typos, environments, engines, common errors, \\usepackage placement');
