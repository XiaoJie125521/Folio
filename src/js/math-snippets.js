/**
 * Auto-expanding math snippets in the spirit of Obsidian's LaTeX Suite:
 * typing `//` inside math gives \frac{}{} with tab stops, `@a` gives \alpha, `x2` gives x_2.
 * Pure: the editor asks findSnippet() what the text before the caret should become.
 *
 * Templates use Monaco snippet tab stops ($1, ${1:default}, $0); everything else is literal.
 */

/** Monaco snippet text from a template whose only special syntax is $n and ${n:default}. */
export function toSnippet(template) {
  const esc = (s) => s.replace(/[\\$}]/g, (c) => '\\' + c);
  let out = '', last = 0;
  for (const m of template.matchAll(/\$\{(\d+):([^}]*)\}|\$(\d+)/g)) {
    out += esc(template.slice(last, m.index));
    out += m[3] !== undefined ? '$' + m[3] : '${' + m[1] + ':' + esc(m[2]) + '}';
    last = m.index + m[0].length;
  }
  return out + esc(template.slice(last));
}

/** The text a template leaves once tab stops keep their defaults (for previews and tests). */
export function plainText(template) {
  return template.replace(/\$\{\d+:([^}]*)\}|\$\d+/g, (_, def) => def || '');
}

const GREEK = {
  a: 'alpha', b: 'beta', g: 'gamma', G: 'Gamma', d: 'delta', D: 'Delta', e: 'epsilon', z: 'zeta', h: 'eta',
  t: 'theta', T: 'Theta', i: 'iota', k: 'kappa', l: 'lambda', L: 'Lambda', m: 'mu', n: 'nu', x: 'xi', X: 'Xi',
  p: 'pi', P: 'Pi', r: 'rho', s: 'sigma', S: 'Sigma', u: 'upsilon', U: 'Upsilon', f: 'phi', F: 'Phi',
  c: 'chi', y: 'psi', Y: 'Psi', o: 'omega', O: 'Omega'
};
const VARIANT = { e: 'varepsilon', t: 'vartheta', f: 'varphi', r: 'varrho', s: 'varsigma', p: 'varpi' };

/**
 * mode: 'math' (inside $…$, \[…\], equation…) or 'text' (prose).
 * word: the trigger must start a word (no letter right before it).
 * Every trigger is skipped when it would be the tail of a command name such as \sqrt.
 */
export const SNIPPETS = [
  // fractions, roots, scripts
  { trigger: '//', body: '\\frac{$1}{$2}$0', label: '分式' },
  { trigger: 'sq', body: '\\sqrt{$1}$0', word: true, label: '根号' },
  { trigger: 'sr', body: '^{2}', label: '平方' },
  { trigger: 'cb', body: '^{3}', label: '立方' },
  { trigger: 'invs', body: '^{-1}', label: '逆' },
  { trigger: 'td', body: '^{$1}$0', label: '上标' },
  { trigger: '__', body: '_{$1}$0', label: '下标' },
  // big operators
  { trigger: 'sum', body: '\\sum_{${1:i=1}}^{${2:n}} $0', word: true, label: '求和' },
  { trigger: 'prod', body: '\\prod_{${1:i=1}}^{${2:n}} $0', word: true, label: '连乘' },
  { trigger: 'lim', body: '\\lim_{${1:n} \\to ${2:\\infty}} $0', word: true, label: '极限' },
  { trigger: 'dint', body: '\\int_{${1:a}}^{${2:b}} $3 \\,\\mathrm{d}${4:x}$0', word: true, label: '定积分' },
  { trigger: 'par', body: '\\partial', word: true, label: '偏导' },
  { trigger: 'ooo', body: '\\infty', word: true, label: '无穷' },
  // accents and fonts
  { trigger: 'hat', body: '\\hat{$1}$0', word: true },
  { trigger: 'bar', body: '\\overline{$1}$0', word: true },
  { trigger: 'vec', body: '\\vec{$1}$0', word: true },
  { trigger: 'ddot', body: '\\ddot{$1}$0', word: true },
  { trigger: 'dot', body: '\\dot{$1}$0', word: true },
  { trigger: 'tilde', body: '\\tilde{$1}$0', word: true },
  { trigger: 'text', body: '\\text{$1}$0', word: true },
  { trigger: 'bb', body: '\\mathbb{$1}$0', word: true },
  { trigger: 'cal', body: '\\mathcal{$1}$0', word: true },
  { trigger: 'bf', body: '\\mathbf{$1}$0', word: true },
  { trigger: 'rm', body: '\\mathrm{$1}$0', word: true },
  ...['R', 'N', 'Z', 'Q', 'C'].map((c) => ({ trigger: c + c, body: `\\mathbb{${c}}`, word: true })),
  // relations and operators
  { trigger: 'iff', body: '\\iff ', word: true },
  { trigger: '=>', body: '\\implies ' },
  { trigger: '->', body: '\\to ' },
  { trigger: '!>', body: '\\mapsto ' },
  { trigger: '<=', body: '\\le ' },
  { trigger: '>=', body: '\\ge ' },
  { trigger: '!=', body: '\\neq ' },
  { trigger: '~~', body: '\\approx ' },
  { trigger: '<<', body: '\\ll ' },
  { trigger: '>>', body: '\\gg ' },
  { trigger: '+-', body: '\\pm ' },
  { trigger: '-+', body: '\\mp ' },
  { trigger: 'xx', body: '\\times ', word: true },
  { trigger: '**', body: '\\cdot ' },
  { trigger: '...', body: '\\dots ' },
  // delimiters and matrices
  { trigger: 'lr(', body: '\\left( $1 \\right) $0', closes: ')' },
  { trigger: 'lr[', body: '\\left[ $1 \\right] $0', closes: ']' },
  { trigger: 'lr{', body: '\\left\\{ $1 \\right\\} $0', closes: '}' },
  { trigger: 'lr|', body: '\\left| $1 \\right| $0' },
  { trigger: 'pmat', body: '\\begin{pmatrix} $1 \\end{pmatrix}$0', word: true },
  { trigger: 'bmat', body: '\\begin{bmatrix} $1 \\end{bmatrix}$0', word: true },
  { trigger: 'cases', body: '\\begin{cases} $1 \\end{cases}$0', word: true },
  // Greek: @a → \alpha, :e → \varepsilon
  ...Object.entries(GREEK).map(([k, name]) => ({ trigger: '@' + k, body: '\\' + name })),
  ...Object.entries(VARIANT).map(([k, name]) => ({ trigger: ':' + k, body: '\\' + name })),
  // prose: mk → inline math, dm → display math
  { trigger: 'mk', body: '$$1$$0', mode: 'text', word: true, label: '行内公式' },
  { trigger: 'dm', body: '\\[\n\t$1\n\\]$0', mode: 'text', word: true, label: '行间公式' }
].map((s) => ({ mode: 'math', word: false, ...s }));

// Longer triggers first, so `ddot` wins over `dot` and `<=>` over `=>`.
const ORDERED = [...SNIPPETS].sort((a, b) => b.trigger.length - a.trigger.length);
const LAST = new Set(SNIPPETS.map((s) => s.trigger.slice(-1)));

/** Arguments whose content is prose or a name, not math: snippets stay out of them. */
const TEXT_ARGS = /^(?:text\w*|mbox|hbox|intertext|shortintertext|operatorname\*?|mathrm|label|ref|eqref|cref|Cref|cite\w*|begin|end|tag\*?|ce|url|href|path|nolinkurl|lstinline|mintinline|input|include|usepackage|color|textcolor)$/;

/** True when the caret sits inside the braces of \text{…}, \label{…} and the like. */
export function insideTextArgument(before) {
  const stack = [];
  for (let i = 0; i < before.length; i++) {
    const c = before[i];
    if (c === '\\') { i++; continue; }
    if (c === '{') {
      const m = before.slice(0, i).match(/\\([A-Za-z]+\*?)\s*(?:\[[^\]]*\])?\s*$/);
      stack.push(m ? m[1] : '');
    } else if (c === '}') stack.pop();
  }
  return stack.some((name) => TEXT_ARGS.test(name));
}

/**
 * What to expand when the text before the caret is `before` and the next character is `after`.
 * Returns { snippet, remove, removeAfter, body } or null. `remove` characters before the caret
 * and `removeAfter` after it are replaced by `body` (Monaco snippet syntax).
 * The caller decides the mode with isMath(), which is only called when a trigger matches,
 * and isProse() says whether prose snippets may fire here (not in a comment or code block).
 */
export function findSnippet(before, after, isMath, isProse = () => true) {
  if (!before || !LAST.has(before.slice(-1)) && !/\d$/.test(before)) return null;
  let math;
  const inMath = () => (math ??= !!isMath());
  for (const s of ORDERED) {
    if (!before.endsWith(s.trigger)) continue;
    const start = before.length - s.trigger.length;
    const lead = before.slice(0, start);
    if (/[A-Za-z]/.test(s.trigger[0])) {
      // the letters before the trigger, if any, and whether they belong to a \command
      const run = lead.match(/[A-Za-z]*$/)[0];
      if (lead.slice(0, lead.length - run.length).endsWith('\\')) continue;
      if (s.word && run) continue;
    }
    if (s.trigger[0] === '@' || s.trigger[0] === ':') { if (/\\$/.test(lead)) continue; }
    if (s.mode === 'math' ? !inMath() || insideTextArgument(before) : inMath() || insideTextArgument(before) || !isProse()) continue;
    const removeAfter = s.closes && after === s.closes ? 1 : 0;
    return { snippet: s, remove: s.trigger.length, removeAfter, body: toSnippet(s.body) };
  }
  // x2 → x_2 and x_12 → x_{12}: a lone letter followed by digits.
  if (/\d$/.test(before) && inMath() && !insideTextArgument(before)) {
    let m = before.match(/(?:^|[^A-Za-z\\\d])([A-Za-z])_(\d)(\d)$/);
    if (m) return { snippet: { trigger: 'x_nn', label: '两位下标' }, remove: 4, removeAfter: 0, body: toSnippet(`${m[1]}_{${m[2]}${m[3]}}`) };
    m = before.match(/(?:^|[^A-Za-z\\\d_^])([A-Za-z])(\d)$/);
    if (m) return { snippet: { trigger: 'xn', label: '自动下标' }, remove: 2, removeAfter: 0, body: toSnippet(`${m[1]}_${m[2]}`) };
  }
  return null;
}
