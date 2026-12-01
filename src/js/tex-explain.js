/**
 * Plain-Chinese explanations for TeX's compile errors and warnings, with the fixes Folio can apply.
 *
 *   explainProblem(problem, env) → { title, detail, fixes } | null
 *
 * `env` is optional and only makes the fixes sharper:
 *   preamble  the built document's text up to \begin{document} (which packages it already loads)
 *   lineText  the source line the problem points at (so a rename only fires when the token is there)
 *   live      true on an Overleaf project (nothing to install locally)
 *
 * A fix is data the caller applies:
 *   { kind: 'addPackage', pkg, options?, label }   add \usepackage to the preamble
 *   { kind: 'replace', from, to, label }            replace a token on the problem's line
 *   { kind: 'engine', engine, label }               switch the build engine
 *   { kind: 'install', pkg, label }                 install a missing package with tlmgr/mpm
 */

/** Commands that are undefined until a package is loaded. */
const COMMAND_PACKAGES = {
  includegraphics: 'graphicx', resizebox: 'graphicx', scalebox: 'graphicx', rotatebox: 'graphicx', graphicspath: 'graphicx',
  mathbb: 'amssymb', checkmark: 'amssymb', therefore: 'amssymb', because: 'amssymb', varnothing: 'amssymb',
  leqslant: 'amssymb', geqslant: 'amssymb', nexists: 'amssymb', blacksquare: 'amssymb', square: 'amssymb', mathfrak: 'amssymb',
  text: 'amsmath', dfrac: 'amsmath', tfrac: 'amsmath', eqref: 'amsmath', operatorname: 'amsmath', boldsymbol: 'amsmath',
  binom: 'amsmath', overset: 'amsmath', underset: 'amsmath', xrightarrow: 'amsmath', xleftarrow: 'amsmath', iint: 'amsmath',
  iiint: 'amsmath', DeclareMathOperator: 'amsmath', numberwithin: 'amsmath', tag: 'amsmath', intertext: 'amsmath',
  coloneqq: 'mathtools', DeclarePairedDelimiter: 'mathtools', mathscr: 'mathrsfs', bm: 'bm', mathds: 'dsfont', mathbbm: 'bbm',
  cancel: 'cancel', nicefrac: 'nicefrac',
  theoremstyle: 'amsthm', qedhere: 'amsthm', qedsymbol: 'amsthm',
  toprule: 'booktabs', midrule: 'booktabs', bottomrule: 'booktabs', cmidrule: 'booktabs', addlinespace: 'booktabs',
  multirow: 'multirow', makecell: 'makecell', thead: 'makecell', diagbox: 'diagbox', arraybackslash: 'array', newcolumntype: 'array',
  SI: 'siunitx', si: 'siunitx', num: 'siunitx', qty: 'siunitx', unit: 'siunitx', ang: 'siunitx', sisetup: 'siunitx', tablenum: 'siunitx',
  degree: 'gensymb', celsius: 'gensymb', euro: 'eurosym',
  url: 'url', href: 'hyperref', autoref: 'hyperref', hypersetup: 'hyperref', texorpdfstring: 'hyperref', phantomsection: 'hyperref', nolinkurl: 'hyperref',
  cref: 'cleveref', Cref: 'cleveref', crefname: 'cleveref',
  textcolor: 'xcolor', color: 'xcolor', colorbox: 'xcolor', fcolorbox: 'xcolor', definecolor: 'xcolor', pagecolor: 'xcolor',
  rowcolor: { pkg: 'xcolor', options: 'table' }, cellcolor: { pkg: 'xcolor', options: 'table' }, rowcolors: { pkg: 'xcolor', options: 'table' },
  citep: 'natbib', citet: 'natbib', citeauthor: 'natbib', citeyear: 'natbib',
  printbibliography: 'biblatex', addbibresource: 'biblatex', parencite: 'biblatex', textcite: 'biblatex', autocite: 'biblatex',
  captionof: 'caption', captionsetup: 'caption', subcaptionbox: 'subcaption', subfloat: 'subfig',
  lstinline: 'listings', lstset: 'listings', lstinputlisting: 'listings', mintinline: 'minted', inputminted: 'minted', setminted: 'minted',
  tikz: 'tikz', usetikzlibrary: 'tikz', pgfplotsset: 'pgfplots', tcbset: 'tcolorbox', newtcolorbox: 'tcolorbox', tcbuselibrary: 'tcolorbox',
  ce: 'mhchem', enquote: 'csquotes', hl: 'soul', sout: 'ulem', uline: 'ulem', uwave: 'ulem',
  lipsum: 'lipsum', blindtext: 'blindtext', FloatBarrier: 'placeins',
  setstretch: 'setspace', onehalfspacing: 'setspace', doublespacing: 'setspace', singlespacing: 'setspace',
  geometry: 'geometry', newgeometry: 'geometry', restoregeometry: 'geometry',
  fancyhf: 'fancyhdr', fancyhead: 'fancyhdr', fancyfoot: 'fancyhdr', lhead: 'fancyhdr', chead: 'fancyhdr', rhead: 'fancyhdr', lfoot: 'fancyhdr', cfoot: 'fancyhdr', rfoot: 'fancyhdr',
  titleformat: 'titlesec', titlespacing: 'titlesec', setlist: 'enumitem', newlist: 'enumitem',
  State: 'algpseudocode', Require: 'algpseudocode', Ensure: 'algpseudocode', Procedure: 'algpseudocode', EndProcedure: 'algpseudocode',
  KwIn: 'algorithm2e', KwOut: 'algorithm2e', KwData: 'algorithm2e', KwResult: 'algorithm2e', SetKwInOut: 'algorithm2e',
  dv: 'physics', pdv: 'physics', ket: 'braket', bra: 'braket', braket: 'braket',
  ctexset: 'ctex', zihao: 'ctex', songti: 'ctex', heiti: 'ctex', kaishu: 'ctex', fangsong: 'ctex',
  adjustbox: 'adjustbox', includepdf: 'pdfpages', todo: 'todonotes', missingfigure: 'todonotes'
};

/** Environments that are undefined until a package is loaded. */
const ENV_PACKAGES = {
  align: 'amsmath', 'align*': 'amsmath', gather: 'amsmath', 'gather*': 'amsmath', multline: 'amsmath', 'multline*': 'amsmath',
  'equation*': 'amsmath', split: 'amsmath', aligned: 'amsmath', cases: 'amsmath', pmatrix: 'amsmath', bmatrix: 'amsmath',
  vmatrix: 'amsmath', Vmatrix: 'amsmath', Bmatrix: 'amsmath', matrix: 'amsmath', smallmatrix: 'amsmath', subequations: 'amsmath',
  proof: 'amsthm', tikzpicture: 'tikz', axis: 'pgfplots', circuitikz: 'circuitikz', forest: 'forest',
  lstlisting: 'listings', minted: 'minted', algorithm: 'algorithm', algorithmic: 'algpseudocode', algorithm2e: 'algorithm2e',
  subfigure: 'subcaption', subtable: 'subcaption', longtable: 'longtable', tabularx: 'tabularx', tblr: 'tabularray', tabu: 'tabu',
  multicols: 'multicol', 'multicols*': 'multicol', wrapfigure: 'wrapfig', wraptable: 'wrapfig', tcolorbox: 'tcolorbox',
  comment: 'comment', landscape: 'pdflscape', spacing: 'setspace', mdframed: 'mdframed', adjustwidth: 'changepage',
  threeparttable: 'threeparttable', tablenotes: 'threeparttable', dcases: 'mathtools', 'dcases*': 'mathtools', CJK: 'CJKutf8'
};

/** Common commands, to suggest the intended one when TeX does not know a name (a typo). */
const KNOWN_COMMANDS = [
  'documentclass', 'usepackage', 'begin', 'end', 'section', 'subsection', 'subsubsection', 'chapter', 'part', 'paragraph',
  'title', 'author', 'date', 'maketitle', 'tableofcontents', 'label', 'ref', 'pageref', 'cite', 'footnote', 'caption',
  'item', 'emph', 'textbf', 'textit', 'texttt', 'textrm', 'textsf', 'textsc', 'underline', 'centering', 'newpage', 'clearpage',
  'newline', 'linebreak', 'pagebreak', 'noindent', 'indent', 'vspace', 'hspace', 'hfill', 'vfill', 'quad', 'qquad',
  'newcommand', 'renewcommand', 'newenvironment', 'newtheorem', 'setlength', 'setcounter', 'addtocounter', 'input', 'include',
  'bibliography', 'bibliographystyle', 'appendix', 'today', 'LaTeX', 'TeX', 'small', 'large', 'Large', 'LARGE', 'huge', 'Huge',
  'footnotesize', 'scriptsize', 'tiny', 'normalsize', 'hline', 'cline', 'multicolumn', 'textwidth', 'linewidth', 'columnwidth',
  'frac', 'sqrt', 'sum', 'prod', 'int', 'oint', 'lim', 'infty', 'partial', 'nabla', 'cdot', 'cdots', 'ldots', 'vdots', 'ddots',
  'times', 'div', 'pm', 'mp', 'leq', 'geq', 'neq', 'approx', 'equiv', 'sim', 'simeq', 'propto', 'in', 'notin', 'subset',
  'subseteq', 'supset', 'cup', 'cap', 'forall', 'exists', 'emptyset', 'rightarrow', 'leftarrow', 'Rightarrow', 'Leftarrow',
  'leftrightarrow', 'Leftrightarrow', 'mapsto', 'to', 'left', 'right', 'big', 'Big', 'bigg', 'Bigg', 'mathrm', 'mathbf',
  'mathit', 'mathcal', 'mathsf', 'mathtt', 'hat', 'bar', 'vec', 'dot', 'ddot', 'tilde', 'widehat', 'widetilde', 'overline',
  'underbrace', 'overbrace', 'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'zeta', 'eta', 'theta', 'vartheta',
  'iota', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'pi', 'rho', 'sigma', 'tau', 'upsilon', 'phi', 'varphi', 'chi', 'psi', 'omega',
  'Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Phi', 'Psi', 'Omega', 'sin', 'cos', 'tan', 'log', 'ln', 'exp',
  'max', 'min', 'arg', 'det', 'mod', 'pmod', 'displaystyle', 'textstyle', 'limits', 'nolimits', 'stackrel', 'mathop',
  'makebox', 'mbox', 'fbox', 'parbox', 'raisebox', 'rule', 'protect', 'verb', 'url', 'href', 'includegraphics', 'textcolor',
  ...Object.keys(COMMAND_PACKAGES)
];

const CMD_RE = /\\([A-Za-z@]+)\*?\s*$/;

/** The command TeX stopped at: the last control word of the `l.12 …` context. */
export function undefinedCommand(problem) {
  const sources = [problem?.context, (String(problem?.message || '').match(/\(l\.\d+\s(.*)\)$/) || [])[1]];
  for (const text of sources) {
    const m = String(text || '').trimEnd().match(CMD_RE);
    if (m) return m[1];
  }
  return '';
}

/** Whether the preamble loads `pkg` (\usepackage[…]{a,pkg,b} or \RequirePackage). */
export function loadsPackage(preamble, pkg) {
  const text = String(preamble || '').replace(/(^|[^\\])%.*$/gm, '$1');
  const re = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[1].split(',').map((s) => s.trim()).includes(pkg)) return true;
  }
  return false;
}

/** Edit distance with transpositions, capped: enough for a one- or two-letter slip. */
function distance(a, b, cap = 3) {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** The known command `name` most likely misspells, when exactly one is that close. */
export function nearestCommand(name) {
  if (!name || name.length < 3) return '';
  const limit = name.length <= 5 ? 1 : 2;
  let best = '';
  let bestD = limit + 1;
  let ties = 0;
  for (const cmd of new Set(KNOWN_COMMANDS)) {
    if (cmd === name) return '';
    const dd = distance(name.toLowerCase(), cmd.toLowerCase(), limit);
    // Case alone (\Textbf) counts as the smallest slip.
    const d = dd === 0 ? 0.5 : dd;
    if (d < bestD) { best = cmd; bestD = d; ties = 0; } else if (d === bestD) ties++;
  }
  return bestD <= limit && ties === 0 ? best : '';
}

function packageFix(entry, preamble, what) {
  const spec = typeof entry === 'string' ? { pkg: entry } : entry;
  if (!spec?.pkg) return null;
  if (loadsPackage(preamble, spec.pkg)) {
    return spec.options
      ? { note: `已经加载了 ${spec.pkg}，但 ${what} 还需要它的 ${spec.options} 选项：改成 \\usepackage[${spec.options}]{${spec.pkg}}。` }
      : { note: `导言区已经加载了 ${spec.pkg}，但 ${what} 仍未定义：可能是宏包版本太旧，或在别的宏包之后被覆盖了。` };
  }
  const opt = spec.options ? `[${spec.options}]` : '';
  return {
    note: `${what} 由 ${spec.pkg} 宏包提供，在导言区加上 \\usepackage${opt}{${spec.pkg}} 即可。`,
    fix: { kind: 'addPackage', pkg: spec.pkg, ...(spec.options ? { options: spec.options } : {}), label: `加载 ${spec.pkg}` }
  };
}

function hasToken(lineText, token) {
  if (lineText == null) return true;
  const esc = token.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  return new RegExp(esc + '(?![A-Za-z@])').test(lineText);
}

const XELATEX = { kind: 'engine', engine: 'xelatex', label: '改用 XeLaTeX' };

/** [pattern, explain(match, problem, env)] in order; the first match wins. */
const RULES = [
  [/Undefined control sequence/, (m, p, env) => {
    const name = undefinedCommand(p);
    if (!name) return { title: '用了 TeX 不认识的命令', detail: '这一行有个命令拼错了，或者它属于某个还没加载的宏包。检查反斜杠后面的命令名。' };
    const cmd = `\\${name}`;
    const known = Object.prototype.hasOwnProperty.call(COMMAND_PACKAGES, name) ? COMMAND_PACKAGES[name] : undefined;
    if (known) {
      const r = packageFix(known, env.preamble, cmd);
      return { title: `${cmd} 未定义：缺少宏包`, detail: r.note, fixes: r.fix ? [r.fix] : [] };
    }
    const guess = nearestCommand(name);
    if (guess) {
      const fix = hasToken(env.lineText, cmd) ? [{ kind: 'replace', from: cmd, to: `\\${guess}`, label: `改成 \\${guess}` }] : [];
      return { title: `${cmd} 未定义：可能是 \\${guess} 拼错了`, detail: `TeX 不认识 ${cmd}。如果你想写的是 \\${guess}，改一下拼写就好；如果是自己的命令，先用 \\newcommand 定义它。`, fixes: fix };
    }
    return { title: `${cmd} 未定义`, detail: `TeX 不认识 ${cmd}。检查拼写；如果它来自某个宏包，在导言区加载那个宏包；如果是自己的命令，先用 \\newcommand 定义。` };
  }],
  [/Environment (\S+) undefined/, (m, p, env) => {
    const name = m[1];
    const pkg = ENV_PACKAGES[name];
    if (pkg) {
      const r = packageFix(pkg, env.preamble, `${name} 环境`);
      return { title: `没有 ${name} 环境：缺少宏包`, detail: r.note, fixes: r.fix ? [r.fix] : [] };
    }
    if (/^(theorem|lemma|definition|corollary|proposition|remark|example)$/.test(name)) {
      return { title: `没有 ${name} 环境`, detail: `定理类环境要先在导言区声明，比如 \\newtheorem{${name}}{${{ theorem: '定理', lemma: '引理', definition: '定义', corollary: '推论', proposition: '命题', remark: '注', example: '例' }[name]}}。` };
    }
    return { title: `没有 ${name} 环境`, detail: `检查 \\begin{${name}} 的拼写；如果它来自某个宏包，在导言区加载那个宏包。` };
  }],
  [/File [`']([^'`]+)' not found/, (m, p, env) => {
    const file = m[1];
    if (/\.(sty|cls)$/.test(file)) {
      const pkg = file.replace(/\.(sty|cls)$/, '');
      return {
        title: `本机没有安装 ${pkg}`,
        detail: env.live ? `Overleaf 上没有 ${file}：检查名字是否拼错。` : `你的 TeX 发行版里没有 ${file}。可以直接安装；如果名字拼错了，改正 \\usepackage 或 \\documentclass 里的名字。`,
        fixes: env.live ? [] : [{ kind: 'install', pkg, label: `安装 ${pkg}` }]
      };
    }
    return { title: `找不到文件 ${file}`, detail: '检查文件名、所在文件夹和大小写；路径相对于主文档所在的文件夹。' };
  }],
  [/I can't find file [`']([^'`]+)'/, (m) => ({ title: `找不到文件 ${m[1]}`, detail: '\\input 或 \\include 的文件不存在：检查文件名、所在文件夹和大小写；路径相对于主文档所在的文件夹。' })],
  [/Unicode character (\S+) \(U\+([0-9A-F]+)\)/i, (m) => {
    const cjk = /[\u3000-\u9fff\uff00-\uffef]/.test(m[1]);
    return cjk
      ? { title: '中文需要用 XeLaTeX 编译', detail: `pdfLaTeX 不支持「${m[1]}」这样的中文字符。改用 XeLaTeX，并用 ctexart 等中文文档类或 \\usepackage{ctex}。`, fixes: [XELATEX] }
      : { title: `pdfLaTeX 不认识字符「${m[1]}」`, detail: '换成对应的 LaTeX 命令（如 ° 写成 \\textdegree），或改用 XeLaTeX 编译。', fixes: [XELATEX] };
  }],
  [/fontspec package requires either XeTeX or LuaTeX|requires (?:either )?XeTeX or LuaTeX|ctex.*(?:XeTeX|LuaTeX)/i, () => ({
    title: '这个文档要用 XeLaTeX 编译', detail: 'fontspec、xeCJK 等宏包只能在 XeLaTeX 或 LuaLaTeX 下工作，当前用的是 pdfLaTeX。', fixes: [XELATEX]
  })],
  [/The font "([^"]+)" cannot be found/, (m) => ({
    title: `本机没有字体 ${m[1]}`,
    detail: `文档指定的字体 ${m[1]} 没装在这台电脑上。换成已安装的字体；中文文档在 macOS 上可用 \\documentclass[fontset=mac]{ctexart}，Windows 上用 fontset=windows。`
  })],
  [/Missing \$ inserted/, () => ({
    title: '数学符号写在了公式外面',
    detail: '_、^ 或 \\alpha 这类数学命令只能出现在公式里：用 $…$ 包起来。如果只是想打出下划线，写成 \\_；也可能是前面某个公式没有闭合。'
  })],
  [/Extra \}, or forgotten \$/, () => ({ title: '花括号或 $ 不配对', detail: '这一行多了一个 }，或者公式的 $ 少写了一个。从这一行往前检查括号和 $ 是否成对。' })],
  [/Missing \} inserted/, () => ({ title: '少了一个 }', detail: '某个 { 没有闭合，常见于公式里的 \\frac{…}{…} 或上下标。' })],
  [/Missing \{ inserted/, () => ({ title: '少了一个 {', detail: '命令的参数需要花括号，比如 x^{10} 而不是 x^10。' })],
  [/Missing \\(?:right|left)\. inserted|Extra \\right/, () => ({ title: '\\left 和 \\right 不配对', detail: '公式里每个 \\left 都要有一个 \\right（不需要括号时写 \\right.），而且要在同一行公式里。' })],
  [/\\begin\{([^}]+)\} on input line (\d+) ended by \\end\{([^}]+)\}/, (m) => ({
    title: `\\begin{${m[1]}} 和 \\end{${m[3]}} 不配对`,
    detail: `第 ${m[2]} 行开始的 ${m[1]} 环境没有正确结束：补上 \\end{${m[1]}}，或者改正拼写。`
  })],
  [/Extra alignment tab has been changed to \\cr/, () => ({ title: '表格这一行的列数太多', detail: '这一行的 & 比 tabular 声明的列数多：删掉多余的 &，或在列格式（如 {ccc}）里加一列。' })],
  [/Misplaced alignment tab character &/, (m, p, env) => {
    const bare = env.lineText == null ? 0 : (env.lineText.match(/(^|[^\\])&/g) || []).length;
    return {
      title: '& 用在了表格外面',
      detail: '& 是表格和对齐公式里的分隔符。正文里要打 & 符号，写成 \\&。',
      fixes: bare === 1 ? [{ kind: 'replace', from: '&', to: '\\&', label: '改成 \\&' }] : []
    };
  }],
  [/Misplaced \\noalign|Misplaced \\omit/, () => ({ title: '\\hline 等表格命令位置不对', detail: '\\hline、\\toprule 等只能放在表格一行的开头，也就是上一行的 \\\\ 之后。' })],
  [/Missing \\begin\{document\}/, () => ({ title: '正文写在了 \\begin{document} 之前', detail: '导言区（\\documentclass 和 \\begin{document} 之间）只能放设置命令。检查这里有没有多出的文字或字符；也可能是文件开头有乱码。' })],
  [/Can be used only in preamble/, () => ({ title: '这个命令只能放在导言区', detail: '\\usepackage 等命令要写在 \\begin{document} 之前，把它移到导言区。' })],
  [/Option clash for package (\S+)/, (m) => ({ title: `${m[1]} 宏包被加载了两次`, detail: `${m[1]} 以不同选项被加载了两次（也可能是文档类或别的宏包已经加载了它）。只保留一处，把选项合并进去。` })],
  [/There's no line here to end/, () => ({ title: '\\\\ 用在了空行后面', detail: '段落开头或空行后不能用 \\\\ 换行。要空出距离，用 \\vspace{…}；要换段，空一行即可。' })],
  [/Something's wrong--perhaps a missing \\item/, () => ({ title: '列表里缺少 \\item', detail: 'itemize、enumerate 里的内容要以 \\item 开头；也可能是 \\\\ 放在了不该换行的位置。' })],
  [/Unknown graphics extension: (\S+)/, (m) => ({ title: `不支持 ${m[1].replace(/\.$/, '')} 格式的图片`, detail: '\\includegraphics 支持 PDF、PNG、JPG。把图片转换成这些格式；SVG 可以先导出为 PDF。' })],
  [/Too many unprocessed floats/, () => ({ title: '图表积压太多', detail: '连续的图和表太多、来不及排版。在中间加 \\clearpage，或减少 [h] 这类严格的位置限制。' })],
  [/Paragraph ended before (\S+) was complete/, (m) => ({ title: `${m[1]} 的参数没有结束`, detail: '命令的参数里出现了空行，或者花括号没有闭合。' })],
  [/Runaway argument/, () => ({ title: '参数没有结束', detail: '某个命令的 { 一直没有闭合，TeX 读到了段落末尾。从这一行往前找没闭合的花括号。' })],
  [/TeX capacity exceeded/, () => ({ title: 'TeX 内存用完了', detail: '通常是某个命令无限地调用自己（比如 \\renewcommand 里引用了自身），或者一张表格、一张 TikZ 图过大。' })],
  [/Illegal unit of measure/, () => ({ title: '长度少了单位', detail: '长度要带单位，比如 width=0.5\\textwidth、3cm、12pt，而不是只写 0.5。' })],
  [/Missing number, treated as zero/, () => ({ title: '这里需要一个数字', detail: '长度或计数参数是空的或写错了。也常见于 \\\\ 后面紧跟 [ 开头的内容：在 \\\\ 和 [ 之间加 {}。' })],
  [/Double (superscript|subscript)/, (m) => ({
    title: m[1] === 'superscript' ? '上标写了两次' : '下标写了两次',
    detail: m[1] === 'superscript' ? '像 x^2^3 这样连续的上标有歧义，写成 x^{2^3} 或 {x^2}^3。' : '像 x_1_2 这样连续的下标有歧义，写成 x_{1_2} 或 x_{12}。'
  })],
  [/Display math should end with \$\$/, () => ({ title: '行间公式没有正确结束', detail: '$$ 开始的公式要以 $$ 结束。建议改用 \\[ … \\]。' })],
  [/Command (\\\S+) already defined/, (m, p, env) => {
    const fix = env.lineText != null && /\\newcommand\b/.test(env.lineText) ? [{ kind: 'replace', from: '\\newcommand', to: '\\renewcommand', label: '改成 \\renewcommand' }] : [];
    return { title: `${m[1]} 已经被定义过`, detail: `${m[1]} 这个名字已经有人用了（LaTeX 自带或某个宏包）。换个名字；确实要覆盖它就用 \\renewcommand。`, fixes: fix };
  }],
  [/Not in outer par mode/, () => ({ title: '图表环境不能放在这里', detail: 'figure、table 不能放进表格、minipage、\\parbox 这类盒子里。把它移出来，或在盒子里改用 \\captionof。' })],
  [/allowed only in paragraph mode/, () => ({ title: '公式环境套在了公式里', detail: 'equation、align 等环境不能放进 $…$ 或另一个公式环境里。' })],
  [/Missing \\endcsname inserted/, () => ({ title: '标签名里有命令或特殊字符', detail: '\\label、\\ref、\\cite 的名字只用字母、数字和 : - _ 等简单字符。' })],
  [/Undefined color [`']([^'`]+)'/, (m) => ({ title: `没有名为 ${m[1]} 的颜色`, detail: `先用 \\definecolor 定义 ${m[1]}，或给 xcolor 加 dvipsnames 选项以使用更多颜色名。` })],
  [/I do not know the key [`']([^'`]+)'/, (m) => ({ title: `不认识选项 ${m[1].split('/').pop()}`, detail: '这个选项拼错了，或者它属于还没加载的 TikZ 库（\\usetikzlibrary{…}）或宏包。' })],
  [/Bibliography not compatible with author-year citations/, () => ({ title: '参考文献格式和引用方式不一致', detail: '参考文献样式是数字编号的，natbib 却在用作者-年份方式：给 natbib 加 numbers 选项，\\usepackage[numbers]{natbib}。' })],
  [/Emergency stop|job aborted/, () => ({ title: '编译被迫中止', detail: '这是前面某个错误的后果。先修正问题列表里最上面的错误。' })],
  // Warnings
  [/Citation [`']([^'`]+)'.*undefined/, (m) => ({ title: `找不到文献 ${m[1]}`, detail: '.bib 里没有这个键，或者键名拼错了。刚添加的文献需要完整编译一次才能出现。' })],
  [/Reference [`']([^'`]+)'.*undefined/, (m) => ({ title: `找不到标签 ${m[1]}`, detail: '没有对应的 \\label，或者名字拼错了。刚加的标签再编译一次就会出现。' })],
  [/Label [`']([^'`]+)' multiply defined/, (m) => ({ title: `标签 ${m[1]} 重复了`, detail: '两个地方用了同一个 \\label 名字，引用会指向错误的位置。给其中一个改名。' })],
  [/There were undefined references/, () => ({ title: '有引用没找到', detail: '文中有 \\ref 或 \\cite 指向不存在的标签或文献。逐条看上面的警告。' })],
  [/Overfull \\hbox/, () => ({ title: '这一行超出了页面右边界', detail: '常见原因是长网址、长公式或宽表格放不下。网址用 \\url，公式换行，表格用 \\resizebox 或 tabularx 缩到版心内。' })],
  [/Overfull \\vbox/, () => ({ title: '内容超出了页面下边界', detail: '这一页的内容太高，常见于过大的图片或表格。缩小它，或允许它浮动到下一页。' })],
  [/Underfull \\[hv]box/, () => ({ title: '这一行或这一页排得太松', detail: '通常可以忽略；多半是手动换行（\\\\）或强制分页留下的空白。' })],
  [/Float too large for page/, () => ({ title: '图或表比页面还高', detail: '缩小图片（如 height=0.8\\textheight）或把表格拆开。' })],
  [/[`']h' float specifier changed to [`']ht'/, () => ({ title: '图表没能放在「这里」', detail: '[h] 的位置放不下，LaTeX 把它移到了页面顶部。通常不用处理；一定要固定位置可以用 float 宏包的 [H]。' })]
];

/** Plain-Chinese explanation of one problem, or null when there is nothing to add to TeX's own words. */
export function explainProblem(problem, env = {}) {
  if (!problem || problem.source === 'folio' || problem.source === 'chktex' || problem.source === 'grammar') return null;
  const text = `${problem.message || ''} ${problem.detail || ''}`;
  const e = { preamble: '', live: false, ...env };
  if (e.lineText === undefined) e.lineText = null;
  for (const [re, explain] of RULES) {
    const m = text.match(re);
    if (m) {
      const out = explain(m, problem, e);
      return { title: out.title, detail: out.detail, fixes: out.fixes || [] };
    }
  }
  return null;
}

/** The preamble of a LaTeX document: everything before \begin{document}. */
export function preambleOf(text) {
  const s = String(text || '');
  const i = s.search(/\\begin\s*\{document\}/);
  return i < 0 ? s : s.slice(0, i);
}

/**
 * Where `\usepackage` goes: the line after the preamble's last \usepackage, or after \documentclass.
 * Returns a 1-based line number to insert before, or 0 when the text has no \documentclass.
 */
export function packageInsertLine(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.replace(/(^|[^\\])%.*$/, '$1'));
  // A command like \documentclass[…]{…} may span lines: the line that closes its {…}.
  const closes = (i, re) => {
    for (let j = i; j < lines.length; j++) if (re.test(lines.slice(i, j + 1).join('\n'))) return j;
    return lines.length - 1;
  };
  let after = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/\\begin\s*\{document\}/.test(line)) break;
    if (/\\documentclass/.test(line)) {
      i = closes(i, /\\documentclass[^{]*\{[^}]*\}/);
      after = i + 1;
    } else if (after && /\\(?:usepackage|RequirePackage)\b/.test(line)) {
      i = closes(i, /\\(?:usepackage|RequirePackage)[^{]*\{[^}]*\}/);
      after = i + 1;
    }
  }
  return after ? after + 1 : 0;
}
