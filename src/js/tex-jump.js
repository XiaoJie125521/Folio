/**
 * ⌘-click (Ctrl-click elsewhere) in LaTeX, after TeXstudio: go to what the command under the
 * mouse names. \ref → its \label, \cite → the .bib entry, \input/\include → the file,
 * \includegraphics → the image, \bibliography → the .bib, \usepackage → the package's manual,
 * \begin ↔ \end → the other end of the environment.
 */
import { ctx } from './ctx.js';
import { dirName, joinPath, toast } from './util.js';

const CMD_RE = /\\([A-Za-z]+)\*?((?:\s*\[[^\]]*\])*)\s*\{([^{}]*)\}/g;
const REF = /^(?:ref|eqref|autoref|pageref|nameref|vref|cref|Cref|labelcref|cpageref|Cpageref|hyperref)$/;
const CITE = /^(?:[A-Za-z]*cite[A-Za-z]*|nocite)$/;
const INPUT = /^(?:input|include|subfile|InputIfFileExists|includeonly)$/;
const BIB = /^(?:bibliography|addbibresource|addglobalbib)$/;
const PACKAGE = /^(?:usepackage|RequirePackage|documentclass|LoadClass)$/;

/** The command whose argument (or name) the column is on, and the comma-separated item under it. */
export function commandAt(line, column) {
  const col = column - 1;
  for (const m of line.matchAll(CMD_RE)) {
    if (col < m.index || col > m.index + m[0].length) continue;
    const arg = m[3];
    const argStart = m.index + m[0].length - 1 - arg.length;
    const rel = col - argStart;
    let item = arg.split(',')[0].trim();
    if (rel >= 0 && rel <= arg.length) {
      let pos = 0;
      for (const part of arg.split(',')) {
        if (rel <= pos + part.length) { item = part.trim(); break; }
        pos += part.length + 1;
      }
    }
    return { cmd: m[1], arg: arg.trim(), item, index: m.index };
  }
  return null;
}

/**
 * The \begin or \end that pairs with the one at `at` (its index in the line) on `line`
 * (1-based): { line, index, nameStart } with nameStart the index of the name in that line, or null.
 */
export function environmentPartner(lines, line, env, isBegin, at = -1) {
  const re = /\\(begin|end)\s*\{([^{}]*)\}/g;
  const strip = (text) => text.replace(/(^|[^\\])%.*$/, '$1');
  const found = (i, m) => ({ line: i + 1, index: m.index, nameStart: m.index + m[0].indexOf('{') + 1 });
  let depth = 0;
  if (isBegin) {
    for (let i = line - 1; i < lines.length; i++) {
      for (const m of strip(lines[i]).matchAll(re)) {
        if (i === line - 1 && at >= 0 && m.index < at) continue;
        if (m[2].trim() !== env) continue;
        depth += m[1] === 'begin' ? 1 : -1;
        if (depth === 0) return found(i, m);
      }
    }
  } else {
    for (let i = line - 1; i >= 0; i--) {
      const hits = [...strip(lines[i]).matchAll(re)].reverse();
      for (const m of hits) {
        if (i === line - 1 && at >= 0 && m.index > at) continue;
        if (m[2].trim() !== env) continue;
        depth += m[1] === 'end' ? 1 : -1;
        if (depth === 0) return found(i, m);
      }
    }
  }
  return null;
}

/**
 * For linked editing: the names of a \begin{…} and its \end{…} when `column` (1-based) is on
 * either name, as [{ line, start, end }] with 1-based columns, end exclusive; or null.
 */
export function environmentNamePair(lines, line, column) {
  const text = lines[line - 1] || '';
  const re = /\\(begin|end)\s*\{([^{}]*)\}/g;
  for (const m of text.matchAll(re)) {
    const nameStart = m.index + m[0].indexOf('{') + 1;
    const nameEnd = nameStart + m[2].length;
    if (column - 1 < nameStart || column - 1 > nameEnd) continue;
    const partner = environmentPartner(lines, line, m[2].trim(), m[1] === 'begin', m.index);
    if (!partner || m[2] !== m[2].trim()) return null;
    return [
      { line, start: nameStart + 1, end: nameEnd + 1 },
      { line: partner.line, start: partner.nameStart + 1, end: partner.nameStart + 1 + m[2].length }
    ];
  }
  return null;
}

async function exists(file) {
  const st = await ctx.api.fs.stat(file).catch(() => null);
  return !!(st?.ok && !st.dir);
}

async function findFile(name, exts) {
  const project = ctx.state.project || {};
  const bases = [project.rootFile && dirName(project.rootFile), ctx.state.activePath && dirName(ctx.state.activePath), project.root].filter(Boolean);
  const names = /\.[A-Za-z0-9]{1,5}$/.test(name) ? [name, ...exts.map((e) => name + e)] : exts.map((e) => name + e);
  for (const base of [...new Set(bases)]) {
    for (const n of names) {
      const file = /^(?:\/|[A-Za-z]:[\\/])/.test(n) ? n : joinPath(base, n);
      if (await exists(file)) return file;
    }
  }
  return '';
}

async function lineOf(file, re) {
  const open = ctx.state.docs.get(file)?.model;
  const text = open ? open.getValue() : (await ctx.api.fs.read(file))?.text || '';
  const lines = text.split(/\r?\n/);
  const i = lines.findIndex((l) => re.test(l));
  return i + 1;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function openAt(file, line) {
  await ctx.app.openDocument(file, { line: Math.max(1, line), column: 1, flash: true });
}

/** Opens a package's manual: a PDF in a reader tab, anything else with the system. */
export async function openPackageDoc(name) {
  if (!name) return;
  toast({ type: 'info', title: `正在查找 ${name} 的文档…`, timeout: 1500 });
  const res = await ctx.api.tex.texdoc(name);
  if (!res?.ok) { toast({ type: 'warn', title: `没有打开 ${name} 的文档`, body: res?.error || '' }); return; }
  if (res.pdf) await ctx.app.openDocument(res.file);
}

/**
 * Follows the command at `position`. Returns true when it was one this handles (the click is
 * then the jump's, not the editor's). `resolveAsset(rel)` finds an image as \includegraphics does.
 */
export async function jumpAt(model, position, { resolveAsset } = {}) {
  const line = model.getLineContent(position.lineNumber);
  const hit = commandAt(line, position.column);
  if (!hit) return false;
  const { cmd, item } = hit;
  if (REF.test(cmd)) {
    const own = (ctx.state.parsed?.labels || []).find((l) => l.name === item);
    if (own) { await openAt(ctx.state.activePath, own.line); return true; }
    const entry = ctx.state.labelIndex?.[item];
    if (entry) { await openAt(entry.file, entry.line); return true; }
    toast({ type: 'warn', title: `没有找到 \\label{${item}}` });
    return true;
  }
  if (CITE.test(cmd)) {
    const entry = (ctx.state.bibEntries || []).find((b) => b.key === item);
    if (entry?.bibFile) {
      const at = await lineOf(entry.bibFile, new RegExp(`^\\s*@\\w+\\s*[{(]\\s*${escapeRe(item)}\\s*,`));
      await openAt(entry.bibFile, at || 1);
    } else {
      toast({ type: 'warn', title: `没有找到文献 ${item}`, body: '它不在项目的 .bib 文件里' });
    }
    return true;
  }
  if (INPUT.test(cmd)) {
    const file = await findFile(item, ['.tex', '.ltx']);
    if (file) await ctx.app.openDocument(file);
    else toast({ type: 'warn', title: `没有找到 ${item}` });
    return true;
  }
  if (BIB.test(cmd)) {
    const file = await findFile(item, ['.bib']);
    if (file) await ctx.app.openDocument(file);
    else toast({ type: 'warn', title: `没有找到 ${item}` });
    return true;
  }
  if (cmd === 'includegraphics') {
    const file = resolveAsset ? await resolveAsset(item) : await findFile(item, ['.pdf', '.png', '.jpg', '.jpeg']);
    if (file) await ctx.app.openDocument(file);
    else toast({ type: 'warn', title: `没有找到图片 ${item}` });
    return true;
  }
  if (PACKAGE.test(cmd)) {
    // A class or package of the project itself opens as a file; one from TeX opens its manual.
    const own = await findFile(item, [cmd === 'documentclass' || cmd === 'LoadClass' ? '.cls' : '.sty']);
    if (own) await ctx.app.openDocument(own);
    else await openPackageDoc(item);
    return true;
  }
  if (cmd === 'begin' || cmd === 'end') {
    const lines = model.getValue().split(/\r?\n/);
    const partner = environmentPartner(lines, position.lineNumber, hit.arg, cmd === 'begin', hit.index);
    if (partner) ctx.editor.revealLine(partner.line, partner.index + 1, true);
    else toast({ type: 'warn', title: `\\${cmd}{${hit.arg}} 没有配对的 \\${cmd === 'begin' ? 'end' : 'begin'}` });
    return true;
  }
  return false;
}
