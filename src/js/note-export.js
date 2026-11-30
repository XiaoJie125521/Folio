/**
 * A Markdown note to PDF or Word.
 *
 * PDF: the note is rendered as the reading view shows it, in light colours, into a hidden
 * #printRoot, and the main process prints the window to PDF (print CSS shows only that root).
 * Word: the note is rendered with its math left as TeX, cleaned of what only makes sense on
 * screen, and the main process hands the HTML to pandoc, which writes Word equations.
 */
import { ctx } from './ctx.js';
import { renderMarkdown } from './markdown.js';
import { baseName, dirName, escapeHtml } from './util.js';

export const isNote = (path) => /\.(md|markdown)$/i.test(String(path || ''));

export function noteTitle(path) {
  return baseName(path).replace(/\.(md|markdown)$/i, '');
}

function noteSource(path) {
  const text = ctx.vault?.noteText(path);
  if (text != null) return text;
  return ctx.state.docs?.get?.(path)?.model?.getValue?.() ?? null;
}

function render(path, extra = {}) {
  const text = noteSource(path);
  if (text == null) return null;
  const opts = ctx.vault ? ctx.vault.paneOptions(path) : { vault: true, math: true };
  return renderMarkdown(text, { ...opts, ...extra });
}

const ASSET = 'asset://local/?p=';

/** Screen-only parts out, folded callouts open, links that lead inside Folio as plain text. */
function forWord(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const root = tpl.content;
  root.querySelectorAll('svg, .md-properties, script, style').forEach((el) => el.remove());
  root.querySelectorAll('input[type="checkbox"]').forEach((box) => box.replaceWith(document.createTextNode(box.checked ? '☑ ' : '☐ ')));
  root.querySelectorAll('details, summary').forEach((el) => {
    const div = document.createElement('div');
    div.className = el.className;
    if (el.dataset.callout) div.dataset.callout = el.dataset.callout;
    div.append(...el.childNodes);
    el.replaceWith(div);
  });
  root.querySelectorAll('a[href="#"]').forEach((a) => {
    const span = document.createElement('span');
    span.className = a.className;
    span.append(...a.childNodes);
    a.replaceWith(span);
  });
  root.querySelectorAll('img').forEach((img) => {
    const src = img.getAttribute('src') || '';
    if (src.startsWith(ASSET)) img.setAttribute('src', decodeURIComponent(src.slice(ASSET.length)));
  });
  const div = document.createElement('div');
  div.append(root);
  return div.innerHTML;
}

export function defaultOutput(path, ext) {
  return path.replace(/\.(md|markdown)$/i, '') + '.' + ext;
}

async function ask(path, ext, label) {
  const pick = await ctx.api.dialog.saveFile({ title: `导出 ${label}`, defaultPath: defaultOutput(path, ext), filters: [{ name: label, extensions: [ext] }] });
  return pick?.ok && pick.path ? pick.path : '';
}

async function settle(root) {
  const images = [...root.querySelectorAll('img')];
  await Promise.all(images.map((img) => (img.complete ? null : img.decode().catch(() => null))));
  await document.fonts?.ready?.catch?.(() => null);
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

/** Asks where to save, then writes the note to PDF. Returns the main process's result, or null when cancelled. */
export async function exportNotePdf(path, { output } = {}) {
  const html = render(path);
  if (html == null) return { ok: false, error: '读不到这篇笔记' };
  const file = output || (await ask(path, 'pdf', 'PDF'));
  if (!file) return null;
  document.getElementById('printRoot')?.remove();
  const root = document.createElement('div');
  root.id = 'printRoot';
  root.innerHTML = `<article class="md-preview md-note md-print"><div class="md-inline-title">${escapeHtml(noteTitle(path))}</div>${html}</article>`;
  root.querySelectorAll('details').forEach((d) => { d.open = true; });
  document.body.append(root);
  try {
    await settle(root);
    return await ctx.api.notes.exportPdf({ output: file, title: noteTitle(path) });
  } finally {
    root.remove();
  }
}

/** Asks where to save, then writes the note to Word through pandoc. */
export async function exportNoteWord(path, { output } = {}) {
  const html = render(path, { texMath: true });
  if (html == null) return { ok: false, error: '读不到这篇笔记' };
  const file = output || (await ask(path, 'docx', 'Word 文档'));
  if (!file) return null;
  return ctx.api.notes.exportWord({ output: file, title: noteTitle(path), html: forWord(html), baseDir: dirName(path) });
}
