'use strict';
/**
 * LaTeX → Word through pandoc. pandoc reads the LaTeX and writes native Word equations; Folio
 * adds what pandoc cannot know on its own, from the last build: the numbers of headings,
 * figures, tables and equations (the .aux), the formatted bibliography (the .bbl), PNG copies
 * of PDF figures and of TikZ pictures, and Word styles that look like a paper.
 */
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { rasterPdf } = require('./pdf-raster');

const FILTER = path.join(__dirname, 'word-export.lua');
const NOTE_FILTER = path.join(__dirname, 'note-export.lua');
const STYLE_VERSION = 1;
const MIN_PANDOC = [3, 0];
const FIGURE_DPI = 220;

const isFile = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } };

/** pandoc on PATH or where its installers and Homebrew put it. */
function findPandoc({ env = process.env, platform = process.platform } = {}) {
  const exe = platform === 'win32' ? 'pandoc.exe' : 'pandoc';
  const dirs = String(env.PATH || '').split(path.delimiter).filter(Boolean);
  if (platform === 'win32') dirs.push(path.join(env.LOCALAPPDATA || '', 'Pandoc'), path.join(env.ProgramFiles || 'C:\\Program Files', 'Pandoc'));
  else dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', path.join(os.homedir(), '.local', 'bin'));
  return dirs.map((dir) => path.join(dir, exe)).find(isFile) || '';
}

/** Homebrew installs pandoc on a Mac in one step; elsewhere Folio links to pandoc's download page. */
function findBrew(platform = process.platform) {
  if (platform !== 'darwin') return '';
  return ['/opt/homebrew/bin/brew', '/usr/local/bin/brew'].find(isFile) || '';
}

function call(exe, args, { cwd, input, timeout = 120000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(exe, args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: -1, stdout: Buffer.alloc(0), stderr: err.message });
      return;
    }
    const out = [];
    let err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch {} err += '\n超时'; }, timeout);
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { err += e.message; });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout: Buffer.concat(out), stderr: err }); });
    child.stdin.on('error', () => {});
    child.stdin.end(input == null ? '' : input);
  });
}

async function pandocVersion(exe) {
  const res = await call(exe, ['--version'], { timeout: 15000 });
  const m = /pandoc(?:\.exe)?\s+(\d+(?:\.\d+)*)/i.exec(res.stdout.toString());
  return m ? m[1] : '';
}

function versionOk(version) {
  const parts = String(version).split('.').map(Number);
  for (let i = 0; i < MIN_PANDOC.length; i++) {
    if ((parts[i] || 0) !== MIN_PANDOC[i]) return (parts[i] || 0) > MIN_PANDOC[i];
  }
  return true;
}

// --------------------------------------------------------------------- reading the build

/** The groups of a TeX argument list: "{a}{{b}{c}}" → ["a", "{b}{c}"]. */
function groups(text, from = 0, count = Infinity) {
  const out = [];
  let i = from;
  while (out.length < count) {
    while (i < text.length && /\s/.test(text[i])) i++;
    if (text[i] !== '{') break;
    let depth = 0;
    const start = i + 1;
    for (; i < text.length; i++) {
      if (text[i] === '\\') { i++; continue; }
      if (text[i] === '{') depth++;
      else if (text[i] === '}' && --depth === 0) break;
    }
    out.push(text.slice(start, i));
    i++;
  }
  return { groups: out, end: i };
}

/** \newlabel and \bibcite from an .aux and the .aux files it \@input's (one per \include). */
function readAux(file, seen = new Set()) {
  const result = { labels: {}, cites: {} };
  if (seen.has(file) || !isFile(file)) return result;
  seen.add(file);
  const text = fs.readFileSync(file, 'utf8');
  for (const m of text.matchAll(/\\newlabel\{([^{}]+)\}/g)) {
    const key = m[1];
    if (key.endsWith('@cref')) continue;
    const outer = groups(text, m.index + m[0].length, 1).groups[0];
    if (outer == null) continue;
    const [num = '', page = '', , anchor = ''] = groups(outer).groups;
    result.labels[key] = { num: plain(num), page: plain(page), kind: String(anchor).split('.')[0] || '' };
  }
  for (const m of text.matchAll(/\\bibcite\{([^{}]+)\}/g)) {
    result.cites[m[1]] = groups(text, m.index + m[0].length, 1).groups[0] ?? '';
  }
  for (const m of text.matchAll(/\\@input\{([^{}]+)\}/g)) {
    const sub = readAux(path.resolve(path.dirname(file), m[1]), seen);
    Object.assign(result.labels, sub.labels);
    Object.assign(result.cites, sub.cites);
  }
  return result;
}

/** A label's number as shown: "\relax 2.1" or "{\relax 2.1}" → "2.1". */
function plain(value) {
  return String(value || '').replace(/\\relax\s*/g, '').replace(/\\[a-zA-Z@]+\s*/g, '').replace(/[{}]/g, '').trim();
}

/** The entries of a BibTeX .bbl (thebibliography). */
function readBbl(file) {
  if (!isFile(file)) return [];
  const text = fs.readFileSync(file, 'utf8');
  const body = /\\begin\{thebibliography\}\{[^}]*\}([\s\S]*?)\\end\{thebibliography\}/.exec(text);
  if (!body) return [];
  const items = [];
  const re = /\\bibitem\s*(?:\[[^\]]*\])?\s*\{([^{}]+)\}/g;
  const marks = [...body[1].matchAll(re)];
  marks.forEach((m, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].index : body[1].length;
    const entry = body[1].slice(m.index + m[0].length, end)
      .replace(/\\newblock\s*/g, ' ')
      .replace(/\\(?:penalty|providecommand|BIBentry\w*)\b[^\n]*/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    items.push({ key: m[1], text: entry });
  });
  return items;
}

// --------------------------------------------------------------------- reading the source

/** Strips comments, keeping verbatim-like environments as they are. */
function stripComments(text) {
  let verbatim = false;
  return text.split(/\r?\n/).map((line) => {
    if (verbatim) { if (/\\end\{(?:verbatim|lstlisting|minted|Verbatim)\*?\}/.test(line)) verbatim = false; return line; }
    if (/\\begin\{(?:verbatim|lstlisting|minted|Verbatim)\*?\}/.test(line)) { verbatim = true; return line; }
    return line.replace(/(^|[^\\])%.*$/, '$1');
  }).join('\n');
}

/** The root file with its \input and \include files written in, as LaTeX reads them. */
function flatten(file, root = path.dirname(file), seen = new Set()) {
  if (seen.has(file) || seen.size > 200) return '';
  seen.add(file);
  let text;
  try { text = stripComments(fs.readFileSync(file, 'utf8')); } catch { return ''; }
  return text.replace(/\\(input|include|subfile)\s*\{([^{}]+)\}/g, (whole, cmd, name) => {
    const base = path.resolve(root, name.trim());
    const target = [base, base + '.tex'].find(isFile);
    if (!target) return whole;
    const body = flatten(target, root, seen);
    return cmd === 'include' ? `\n\\clearpage\n${body}\n\\clearpage\n` : body;
  });
}

const BOOK = /\\documentclass\s*(?:\[[^\]]*\])?\s*\{(?:book|report|ctexbook|ctexrep|memoir|scrbook|scrreprt|elegantbook)\}/;

/** What the source says about language, numbering and citations. */
function describe(text) {
  const book = BOOK.test(text);
  const within = book ? { equation: 'chapter', figure: 'chapter', table: 'chapter' } : {};
  for (const m of text.matchAll(/\\(?:numberwithin|counterwithin)\s*\{(equation|figure|table)\}\s*\{(chapter|section)\}/g)) within[m[1]] = m[2];
  for (const m of text.matchAll(/\\counterwithout\s*\{(equation|figure|table)\}\s*\{(?:chapter|section)\}/g)) delete within[m[1]];
  const depth = /\\setcounter\s*\{secnumdepth\}\s*\{(-?\d+)\}/.exec(text);
  const cjk = (text.match(/[\u3400-\u9fff]/g) || []).length;
  const zh = /\\documentclass\s*(?:\[[^\]]*\])?\s*\{ctex|\\usepackage\s*(?:\[[^\]]*\])?\s*\{(?:ctex|xeCJK|CJKutf8)\}/.test(text) || cjk > 40;
  const citeSuper = /\\usepackage\s*\[[^\]]*\bsuper\b[^\]]*\]\s*\{(?:gbt7714|natbib)\}|\\citestyle\s*\{super\}/.test(text);
  const graphics = [];
  for (const m of text.matchAll(/\\graphicspath\s*\{((?:\s*\{[^{}]*\})+)\s*\}/g)) {
    for (const g of m[1].matchAll(/\{([^{}]*)\}/g)) if (g[1].trim()) graphics.push(g[1].trim());
  }
  // \newtheorem{name}{Title}[within] and \newtheorem{name}[shared]{Title}: which counter each
  // theorem-like environment steps and what resets it.
  const theorems = {};
  for (const m of text.matchAll(/\\newtheorem\s*\{([^{}*]+)\}\s*(?:\[([^\]]+)\])?\s*\{[^{}]*\}\s*(?:\[([^\]]+)\])?/g)) {
    const [, name, shared, reset] = m;
    const counter = shared ? shared.trim() : name.trim();
    theorems[name.trim()] = { counter, within: theorems[counter]?.within || (reset ? reset.trim() : null) };
  }
  return { book, within, secnumdepth: depth ? Number(depth[1]) : null, lang: zh ? 'zh' : 'en', citeSuper, graphics, theorems };
}

const IMAGE_EXT = ['.pdf', '.png', '.jpg', '.jpeg', '.eps', '.gif'];

function resolveImage(src, dirs) {
  const ext = path.extname(src).toLowerCase();
  for (const dir of dirs) {
    const base = path.resolve(dir, src);
    if (IMAGE_EXT.includes(ext) && isFile(base)) return base;
    for (const e of IMAGE_EXT) if (isFile(base + e)) return base + e;
  }
  return '';
}

function pngWidth(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(24);
    fs.readSync(fd, head, 0, 24, 0);
    fs.closeSync(fd);
    return head.readUInt32BE(16);
  } catch { return 0; }
}

/** Lua source for a JS value. */
function lua(v) {
  if (v == null) return 'nil';
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  if (typeof v === 'string') {
    return '"' + v.replace(/[\\"\x00-\x1f]/g, (c) => ({ '\\': '\\\\', '"': '\\"', '\n': '\\n', '\r': '\\r', '\t': '\\t' }[c] || '\\' + String(c.charCodeAt(0)).padStart(3, '0'))) + '"';
  }
  if (Array.isArray(v)) return '{' + v.map(lua).join(',') + '}';
  return '{' + Object.entries(v).map(([k, x]) => `[${lua(k)}]=${lua(x)}`).join(',') + '}';
}

// --------------------------------------------------------------------- Word styles

const FONT = {
  zh: { latin: 'Times New Roman', body: '宋体', head: '黑体' },
  en: { latin: 'Times New Roman', body: 'Times New Roman', head: 'Times New Roman' }
};

function fonts(lang, head = false) {
  const f = FONT[lang];
  return `<w:rFonts w:ascii="${f.latin}" w:hAnsi="${f.latin}" w:eastAsia="${head ? f.head : f.body}" w:cs="${f.latin}"/>`;
}

function style(id, name, { basedOn = 'Normal', next, custom = false, pPr = '', rPr = '' } = {}) {
  return `<w:style w:type="paragraph"${custom ? ' w:customStyle="1"' : ''} w:styleId="${id}"><w:name w:val="${name}"/>`
    + (basedOn ? `<w:basedOn w:val="${basedOn}"/>` : '') + (next ? `<w:next w:val="${next}"/>` : '')
    + '<w:qFormat/>' + (pPr ? `<w:pPr>${pPr}</w:pPr>` : '') + (rPr ? `<w:rPr>${rPr}</w:rPr>` : '') + '</w:style>';
}

/** pandoc's default styles turned into a plain paper: one serif face, black headings,
 *  centred figures and captions, and for Chinese the usual 宋体/黑体 with a two-character indent.
 *  A note keeps the faces but reads like the note did: no indent, space between paragraphs,
 *  everything left-aligned. */
function paperStyles(lang, book, kind = 'paper') {
  const zh = lang === 'zh';
  const size = (half) => `<w:sz w:val="${half}"/><w:szCs w:val="${half}"/>`;
  const indent = zh ? '<w:ind w:firstLineChars="200" w:firstLine="480"/>' : '<w:ind w:firstLine="360"/>';
  const noIndent = '<w:ind w:firstLine="0" w:firstLineChars="0"/>';
  const body = zh ? '<w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="auto"/>' : '<w:spacing w:before="0" w:after="120" w:line="276" w:lineRule="auto"/>';
  const black = '<w:color w:val="000000"/>';
  const heading = (n, half, extra = '') => style(`Heading${n}`, `heading ${n}`, {
    next: 'BodyText',
    pPr: `<w:keepNext/><w:keepLines/><w:spacing w:before="${n === 1 ? 360 : 240}" w:after="${n === 1 ? 240 : 120}"/>${noIndent}${extra}<w:outlineLvl w:val="${n - 1}"/>`,
    rPr: fonts(lang, true) + (zh ? '' : '<w:b/>') + black + size(half)
  });
  const caption = `<w:keepLines/><w:spacing w:before="60" w:after="120"/>${noIndent}<w:jc w:val="center"/>`;
  if (kind === 'note') {
    const noteBody = `<w:spacing w:before="0" w:after="160" w:line="${zh ? 312 : 288}" w:lineRule="auto"/>${noIndent}<w:jc w:val="left"/>`;
    return {
      ...paperStyles(lang, false),
      BodyText: style('BodyText', 'Body Text', { pPr: noteBody }),
      FirstParagraph: style('FirstParagraph', 'First Paragraph', { basedOn: 'BodyText', next: 'BodyText', custom: true }),
      Heading1: heading(1, 30),
      Heading2: heading(2, 26),
      Heading3: heading(3, 24),
      Title: style('Title', 'Title', { next: 'BodyText', pPr: `<w:spacing w:before="0" w:after="240"/>${noIndent}`, rPr: fonts(lang, true) + '<w:b/>' + black + size(36) })
    };
  }
  return {
    BodyText: style('BodyText', 'Body Text', { pPr: body + indent + '<w:jc w:val="both"/>' }),
    FirstParagraph: style('FirstParagraph', 'First Paragraph', { basedOn: 'BodyText', next: 'BodyText', custom: true, pPr: zh ? '' : noIndent }),
    Compact: style('Compact', 'Compact', { basedOn: 'BodyText', custom: true, pPr: `<w:spacing w:before="36" w:after="36"/>${noIndent}` }),
    Heading1: heading(1, book ? 32 : 28, book ? '<w:jc w:val="center"/>' : ''),
    Heading2: heading(2, book ? 28 : 24),
    Heading3: heading(3, 24),
    Title: style('Title', 'Title', { next: 'BodyText', pPr: '<w:spacing w:before="240" w:after="120"/><w:jc w:val="center"/>', rPr: fonts(lang, true) + (zh ? '' : '<w:b/>') + black + size(36) }),
    Author: style('Author', 'Author', { next: 'BodyText', custom: true, pPr: '<w:spacing w:after="60"/><w:jc w:val="center"/>', rPr: size(24) }),
    Date: style('Date', 'Date', { next: 'BodyText', pPr: '<w:spacing w:after="240"/><w:jc w:val="center"/>', rPr: size(24) }),
    AbstractTitle: style('AbstractTitle', 'Abstract Title', { next: 'Abstract', custom: true, pPr: '<w:keepNext/><w:spacing w:before="240" w:after="60"/><w:jc w:val="center"/>', rPr: fonts(lang, true) + '<w:b/>' + size(zh ? 24 : 22) }),
    Abstract: style('Abstract', 'Abstract', { next: 'BodyText', custom: true, pPr: body + indent + '<w:jc w:val="both"/>', rPr: size(zh ? 21 : 22) }),
    Caption: style('Caption', 'Caption', { pPr: caption, rPr: size(zh ? 21 : 20) }),
    ImageCaption: style('ImageCaption', 'Image Caption', { basedOn: 'Caption', custom: true }),
    TableCaption: style('TableCaption', 'Table Caption', { basedOn: 'Caption', custom: true, pPr: '<w:keepNext/>' }),
    Figure: style('Figure', 'Figure', { custom: true, pPr: `<w:spacing w:before="120" w:after="0"/>${noIndent}<w:jc w:val="center"/>` }),
    CaptionedFigure: style('CaptionedFigure', 'Captioned Figure', { basedOn: 'Figure', custom: true, pPr: '<w:keepNext/>' }),
    Bibliography: style('Bibliography', 'Bibliography', { next: 'Bibliography', pPr: `<w:spacing w:before="0" w:after="60" w:line="${zh ? 300 : 260}" w:lineRule="auto"/><w:ind w:left="${zh ? 420 : 360}" w:hanging="${zh ? 420 : 360}"/><w:jc w:val="both"/>`, rPr: size(zh ? 21 : 22) })
  };
}

/** Three-line table: rules above and below the table and under the header row. */
const TABLE_STYLE = '<w:style w:type="table" w:default="1" w:styleId="Table"><w:name w:val="Table"/><w:basedOn w:val="TableNormal"/><w:tblPr><w:jc w:val="center"/>'
  + '<w:tblBorders><w:top w:val="single" w:sz="12" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="12" w:space="0" w:color="000000"/></w:tblBorders>'
  + '<w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr>'
  + '<w:tblStylePr w:type="firstRow"><w:tcPr><w:tcBorders><w:bottom w:val="single" w:sz="6" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr></w:tblStylePr></w:style>';

function restyle(xml, lang, book, kind = 'paper') {
  xml = xml.replace(/(<w:rPrDefault>\s*<w:rPr>\s*)<w:rFonts[^>]*\/>/, `$1${fonts(lang)}`);
  const replace = (id, block) => {
    const re = new RegExp(`<w:style\\b[^>]*w:styleId="${id}"[^>]*>[\\s\\S]*?</w:style>`);
    xml = re.test(xml) ? xml.replace(re, () => block) : xml.replace('</w:styles>', () => block + '</w:styles>');
  };
  for (const [id, block] of Object.entries(paperStyles(lang, book, kind))) replace(id, block);
  replace('Table', TABLE_STYLE);
  return xml;
}

async function referenceDoc(pandoc, version, lang, book, dir, kind = 'paper') {
  const file = path.join(dir, `reference-${kind === 'note' ? 'note-' : ''}${lang}${book ? '-book' : ''}-${version}-${STYLE_VERSION}.docx`);
  if (isFile(file)) return file;
  const res = await call(pandoc, ['--print-default-data-file', 'reference.docx'], { timeout: 30000 });
  if (res.code !== 0 || !res.stdout.length) return '';
  const zip = new AdmZip(res.stdout);
  zip.updateFile('word/styles.xml', Buffer.from(restyle(zip.readAsText('word/styles.xml'), lang, book, kind), 'utf8'));
  await fsp.mkdir(dir, { recursive: true });
  zip.writeZip(file);
  return file;
}

/** The renderer's note HTML as a page pandoc can read. */
function noteHtmlDocument(html, title) {
  const esc = (t) => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title></head><body>${html}</body></html>`;
}

// --------------------------------------------------------------------- export

class WordExport {
  /** @param {{ project, compiler, tex, dataDir: string }} deps */
  constructor({ project, compiler, tex, dataDir }) {
    this.project = project;
    this.compiler = compiler;
    this.tex = tex;
    this.dataDir = dataDir;
  }

  /** The aux of the last build of the root file, wherever the build put it. */
  auxFile(rootFile) {
    const job = path.basename(rootFile).replace(/\.[^.]+$/, '');
    const last = this.compiler?.lastResult?.rootFile === rootFile ? this.compiler.lastResult.pdf : '';
    const dirs = [last && path.dirname(last), this.compiler?.cacheDir?.(), path.dirname(rootFile)].filter(Boolean);
    return dirs.map((dir) => path.join(dir, job + '.aux')).find(isFile) || '';
  }

  async status() {
    const pandoc = findPandoc();
    const version = pandoc ? await pandocVersion(pandoc) : '';
    const rootFile = this.project?.rootFile || '';
    const aux = rootFile ? this.auxFile(rootFile) : '';
    let builtAt = 0;
    try { builtAt = aux ? fs.statSync(aux).mtimeMs : 0; } catch {}
    return {
      ok: true,
      pandoc: pandoc ? { path: pandoc, version, supported: versionOk(version) } : null,
      brew: !!findBrew(),
      rootFile,
      output: rootFile ? rootFile.replace(/\.[^.\\/]+$/, '') + '.docx' : '',
      builtAt
    };
  }

  /** brew install pandoc, streaming its output. */
  async installPandoc(onLine = () => {}) {
    const brew = findBrew();
    if (!brew) return { ok: false, error: '没有找到 Homebrew，请从 pandoc.org 下载安装' };
    return new Promise((resolve) => {
      const child = spawn(brew, ['install', 'pandoc'], { env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_ENV_HINTS: '1' } });
      const pipe = (d) => String(d).split(/\r?\n/).filter(Boolean).forEach((line) => onLine(line));
      child.stdout.on('data', pipe);
      child.stderr.on('data', pipe);
      child.on('error', (err) => resolve({ ok: false, error: err.message }));
      child.on('close', (code) => resolve(code === 0 && findPandoc() ? { ok: true } : { ok: false, error: 'Homebrew 没能装好 pandoc，详情见上面的输出' }));
    });
  }

  /** A note rendered by the renderer (HTML with TeX math) to Word. */
  async exportNote({ html, title, output, baseDir }) {
    const pandoc = findPandoc();
    if (!pandoc) return { ok: false, error: '没有找到 pandoc' };
    const version = await pandocVersion(pandoc);
    if (!versionOk(version)) return { ok: false, error: `pandoc ${version || ''} 太旧，请升级到 3.0 或更新版本` };
    const text = String(html || '').replace(/<[^>]+>/g, '');
    const lang = (text.match(/[\u3400-\u9fff]/g) || []).length > 20 || /[\u3400-\u9fff]/.test(title || '') ? 'zh' : 'en';
    const reference = await referenceDoc(pandoc, version, lang, false, path.join(this.dataDir, 'word'), 'note').catch(() => '');
    const args = ['-f', 'html', '-t', 'docx', '-o', output, '--lua-filter', NOTE_FILTER, '-M', `lang=${lang === 'zh' ? 'zh-CN' : 'en-US'}`];
    if (title) args.push('-M', `title=${title}`);
    if (baseDir) args.push('--resource-path', baseDir);
    if (reference) args.push('--reference-doc', reference);
    const res = await call(pandoc, args, { cwd: baseDir && fs.existsSync(baseDir) ? baseDir : undefined, input: noteHtmlDocument(html, title), timeout: 120000 });
    const warnings = res.stderr.split(/\r?\n/).map((line) => /^\[WARNING\]\s*(.+)/.exec(line)?.[1]?.trim()).filter((w) => w && !/translation/i.test(w));
    if (res.code !== 0) {
      const err = res.stderr.trim();
      if (/permission denied|resource busy|being used/i.test(err)) return { ok: false, error: `${path.basename(output)} 正被其他程序打开，请先关闭再导出` };
      return { ok: false, error: err.split(/\r?\n/).filter((l) => !/^\[WARNING\]/.test(l)).slice(-4).join('\n') || 'pandoc 失败' };
    }
    return { ok: true, output, warnings: [...new Set(warnings)].slice(0, 30) };
  }

  async export({ output }, progress = () => {}) {
    const pandoc = findPandoc();
    if (!pandoc) return { ok: false, error: '没有找到 pandoc' };
    const version = await pandocVersion(pandoc);
    if (!versionOk(version)) return { ok: false, error: `pandoc ${version || ''} 太旧，请升级到 3.0 或更新版本` };
    const rootFile = this.project?.rootFile;
    if (!rootFile || !isFile(rootFile)) return { ok: false, error: '请先打开一个有主文档的项目' };
    const docDir = path.dirname(rootFile);
    const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'folio-word-'));
    try {
      progress('读取文档');
      let source = flatten(rootFile);
      const info = describe(source);
      const aux = this.auxFile(rootFile);
      const build = aux ? readAux(aux) : { labels: {}, cites: {} };
      const bbl = aux ? readBbl(aux.replace(/\.aux$/, '.bbl')) : [];
      const cites = Object.entries(build.cites);
      // A numbered BibTeX bibliography is written in as the PDF shows it. Anything else
      // (author–year, biblatex, no build yet) is left to pandoc's citeproc and the .bib files.
      const numeric = bbl.length > 0 && cites.length > 0 && cites.every(([, n]) => /^\d+$/.test(n));
      if (numeric) {
        let placed = false;
        source = source
          .replace(/\\bibliographystyle\s*\{[^{}]*\}/g, '')
          .replace(/\\bibliography\s*\{[^{}]*\}/g, () => (placed ? '' : ((placed = true), '\n\nFOLIOBIBMARK\n\n')));
      }

      const tikz = {};
      const blocks = [];
      source = source.replace(/\\begin\{tikzpicture\}[\s\S]*?\\end\{tikzpicture\}/g, (block) => {
        blocks.push(block);
        return `\n\nFOLIOTIKZ${blocks.length}\n\n`;
      });
      const rootText = fs.readFileSync(rootFile, 'utf8');
      for (let i = 0; i < blocks.length; i++) {
        progress(`渲染 TikZ 图 ${i + 1}/${blocks.length}`);
        let res = null;
        try { res = await this.compiler?.snippet?.({ code: blocks[i], kind: 'tikz', scale: 2, rootText, rootFile }); } catch {}
        if (res?.ok && res.png) tikz[String(i + 1)] = { path: res.png, width: res.width && res.dpi ? `${(res.width / res.dpi).toFixed(2)}in` : null };
      }

      progress('准备图片');
      const images = {};
      const searchDirs = [docDir, ...info.graphics.map((g) => path.resolve(docDir, g))];
      const warnings = [];
      let n = 0;
      for (const m of source.matchAll(/\\includegraphics\s*(?:\[[^\]]*\])?\s*\{([^{}]+)\}/g)) {
        const src = m[1].trim();
        if (images[src]) continue;
        const file = resolveImage(src, searchDirs);
        if (!file) { warnings.push(`找不到图片 ${src}`); continue; }
        const ext = path.extname(file).toLowerCase();
        if (ext === '.pdf') {
          // The same renderers as the PDF preview (poppler, else Ghostscript), first page only.
          const name = `figure-${++n}.pdf`;
          await fsp.copyFile(file, path.join(work, name));
          const res = this.tex ? await rasterPdf({ tex: this.tex, cwd: work, input: name, dpi: FIGURE_DPI, single: true, timeout: 60000 }).catch(() => null) : null;
          if (!res?.ok) { warnings.push(`PDF 图片 ${src} 转换失败`); continue; }
          const px = pngWidth(res.files[0]);
          images[src] = { path: res.files[0], width: px ? `${(px / FIGURE_DPI).toFixed(2)}in` : null };
        } else if (ext === '.eps') {
          warnings.push(`Word 不支持 EPS 图片 ${src}，请换成 PDF 或 PNG`);
        } else {
          images[src] = { path: file };
        }
      }

      progress('生成 Word');
      const data = {
        lang: info.lang,
        book: info.book,
        within: info.within,
        secnumdepth: info.secnumdepth,
        citeSuper: info.citeSuper,
        theorems: info.theorems,
        labels: build.labels,
        cites: numeric ? build.cites : null,
        bib: numeric ? bbl.map((item, i) => ({ num: build.cites[item.key] || String(i + 1), text: item.text })) : [],
        bibTitle: info.lang === 'zh' ? '参考文献' : (info.book ? 'Bibliography' : 'References'),
        images,
        tikz
      };
      const filter = path.join(work, 'folio.lua');
      await fsp.writeFile(filter, `FOLIO = ${lua(data)}\n` + fs.readFileSync(FILTER, 'utf8'), 'utf8');
      const reference = await referenceDoc(pandoc, version, info.lang, info.book, path.join(this.dataDir, 'word')).catch(() => '');
      const args = ['-f', 'latex', '-t', 'docx', '-o', output, '--lua-filter', filter,
        '--resource-path', searchDirs.join(path.delimiter), '-M', `lang=${info.lang === 'zh' ? 'zh-CN' : 'en-US'}`];
      if (reference) args.push('--reference-doc', reference);
      if (!numeric) args.push('--citeproc', '-M', `reference-section-title=${data.bibTitle}`);
      const res = await call(pandoc, args, { cwd: docDir, input: source, timeout: 180000 });
      for (const line of res.stderr.split(/\r?\n/)) {
        const w = /^\[WARNING\]\s*(.+)/.exec(line);
        if (w && !/FOLIO|translation/i.test(w[1])) warnings.push(w[1].trim());
      }
      if (res.code !== 0) {
        const text = res.stderr.trim();
        if (/permission denied|resource busy|being used/i.test(text)) return { ok: false, error: `${path.basename(output)} 正被其他程序打开，请先关闭再导出` };
        return { ok: false, error: text.split(/\r?\n/).filter((l) => !/^\[WARNING\]/.test(l)).slice(-4).join('\n') || 'pandoc 失败' };
      }
      return {
        ok: true,
        output,
        numbered: !!aux,
        citations: numeric ? 'build' : 'citeproc',
        tikz: blocks.length,
        tikzFailed: blocks.length - Object.keys(tikz).length,
        warnings: [...new Set(warnings)].slice(0, 30)
      };
    } finally {
      fsp.rm(work, { recursive: true, force: true }).catch(() => {});
    }
  }
}

module.exports = { WordExport, noteHtmlDocument, findPandoc, versionOk, readAux, readBbl, describe, flatten, restyle, lua, groups };
