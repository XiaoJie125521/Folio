/**
 * Promote, demote and move whole sections in the editor (and from the outline). Edits go
 * through the file's model as one undoable step.
 */
import * as monaco from 'monaco-editor/esm/vs/editor/editor.main';
import { ctx } from './ctx.js';
import { toast } from './util.js';
import { formatKeys } from './keys.js';
import { headingAbove, headingRank, sectionEnd, shiftHeadings, moveBlock, documentClass, levelsForClass, SECTION_LEVELS } from './section-level.js';

async function modelFor(file) {
  if (!file) return null;
  if (!ctx.state.docs.get(file)?.model) await ctx.app.openDocument(file);
  return ctx.state.docs.get(file)?.model || null;
}

/** Replaces only the lines that differ, as one edit; returns the first changed line (1-based) or 0. */
function apply(model, next) {
  const lines = model.getLinesContent();
  let head = 0;
  while (head < lines.length && head < next.length && lines[head] === next[head]) head++;
  if (head === lines.length && head === next.length) return 0;
  let tail = 0;
  while (tail < lines.length - head && tail < next.length - head && lines[lines.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  const eol = model.getEOL();
  const oldEnd = lines.length - tail;
  const replacement = next.slice(head, next.length - tail).join(eol);
  // Whole lines, newline included, so an insertion or a deletion of lines is exact.
  const range = oldEnd < lines.length
    ? new monaco.Range(head + 1, 1, oldEnd + 1, 1)
    : new monaco.Range(head + 1, 1, lines.length, model.getLineMaxColumn(lines.length));
  const text = oldEnd < lines.length ? (replacement ? replacement + eol : '') : replacement;
  model.pushStackElement();
  model.pushEditOperations([], [{ range, text, forceMoveMarkers: true }], () => null);
  model.pushStackElement();
  return head + 1;
}

/** The lines a promote/demote acts on: the selection's lines, or the section around the cursor. */
function scope(lines, sel) {
  if (sel && !sel.isEmpty()) {
    const endLine = sel.endColumn === 1 && sel.endLineNumber > sel.startLineNumber ? sel.endLineNumber - 1 : sel.endLineNumber;
    return [sel.startLineNumber - 1, endLine];
  }
  const line = (sel?.startLineNumber || 1) - 1;
  const start = headingAbove(lines, line);
  return start < 0 ? null : [start, sectionEnd(lines, start)];
}

/** The heading ladder for `model`: from its own \documentclass, else the main document's. */
async function levelsFor(model) {
  let cls = documentClass(model.getValue());
  const root = ctx.state.project?.rootFile;
  if (!cls && root) {
    const text = ctx.state.docs.get(root)?.model?.getValue() ?? (await ctx.api.fs.read(root).catch(() => null))?.text;
    cls = documentClass(text);
  }
  return levelsForClass(cls);
}

async function shift(model, from, to, delta) {
  const levels = await levelsFor(model);
  const lines = model.getLinesContent();
  const res = shiftHeadings(lines, from, to, delta, levels);
  if (res.error) { toast({ type: 'warn', title: res.error, body: '这一段里有标题没法再' + (delta < 0 ? '升' : '降') + '了' }); return false; }
  if (!res.count) { toast({ type: 'info', title: '这一段里没有章节命令' }); return false; }
  apply(model, res.lines);
  toast({ type: 'success', title: `${res.count} 个标题${delta < 0 ? '升了一级' : '降了一级'}`, timeout: 1800 });
  return true;
}

/** From the editor: the selection, or the section the cursor is in. */
export async function shiftSectionAtCursor(delta) {
  const editor = ctx.editor?.editor;
  const model = editor?.getModel();
  if (!model || model.getLanguageId() !== 'latex') { toast({ type: 'warn', title: '先在编辑器里打开一个 .tex 文件' }); return; }
  const range = scope(model.getLinesContent(), editor.getSelection());
  if (!range) { toast({ type: 'info', title: '光标不在任何章节里' }); return; }
  await shift(model, range[0], range[1], delta);
}

/** From the outline: the section whose heading is on `line` (1-based) of `file`. */
export async function shiftSectionAt(file, line, delta) {
  const model = await modelFor(file);
  if (!model) return;
  const lines = model.getLinesContent();
  if (headingRank(lines[line - 1]) < 0) { toast({ type: 'warn', title: '大纲与文件不同步，请稍后再试' }); return; }
  await shift(model, line - 1, sectionEnd(lines, line - 1), delta);
}

/** Selects the whole section whose heading is on `line` of `file`. */
export async function selectSectionAt(file, line) {
  const model = await modelFor(file);
  if (!model) return;
  const lines = model.getLinesContent();
  const end = sectionEnd(lines, line - 1);
  await ctx.app.openDocument(file, { line });
  const editor = ctx.editor?.editor;
  editor?.setSelection(new monaco.Range(line, 1, end, model.getLineMaxColumn(end)));
  editor?.revealLineInCenterIfOutsideViewport(line);
  editor?.focus();
}

/**
 * Moves the section headed on `from` (1-based) so it sits before the heading on `to`, or after
 * that heading's whole section when `after` is set. Both are lines of the same `file`.
 */
export async function moveSection(file, from, to, after = false) {
  const model = await modelFor(file);
  if (!model) return;
  const lines = model.getLinesContent();
  if (headingRank(lines[from - 1]) < 0 || headingRank(lines[to - 1]) < 0) { toast({ type: 'warn', title: '大纲与文件不同步，请稍后再试' }); return; }
  const start = from - 1;
  const end = sectionEnd(lines, start);
  const target = after ? sectionEnd(lines, to - 1) : to - 1;
  if (target >= start && target <= end) return;
  const next = moveBlock(lines, start, end, target);
  apply(model, next);
  const moved = target > end ? target - (end - start) : target;
  const headingAt = next.findIndex((l, i) => i >= moved && headingRank(l) >= 0);
  await ctx.app.openDocument(file, { line: (headingAt >= 0 ? headingAt : moved) + 1, flash: true });
  toast({ type: 'success', title: '章节已移动', body: `${formatKeys('Ctrl+Z')} 可以撤销`, timeout: 2200 });
}

export { SECTION_LEVELS };
