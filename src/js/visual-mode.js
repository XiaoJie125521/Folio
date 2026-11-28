/**
 * Visual mode in the editor: lines without the cursor show \alpha as α, \textbf{x} as bold x,
 * \section{…} as a heading, \item as •. The line with the cursor (or a selection) shows the source.
 * Decorations only; the text is never changed. Only the visible part of the file is processed.
 */
import { ctx } from './ctx.js';
import { debounce } from './util.js';
import { concealLine, skippedLines } from './conceal.js';

export function createVisualMode(monaco, editor) {
  let decos = null;
  let skip = null, skipVersion = -1;
  let activeLines = '';

  const enabled = () => !!ctx.state.settings?.editor?.visualMode && editor.getModel()?.getLanguageId() === 'latex';

  function cursorLines() {
    const lines = new Set();
    for (const sel of editor.getSelections() || []) for (let n = sel.startLineNumber; n <= sel.endLineNumber; n++) lines.add(n);
    return lines;
  }

  function render() {
    decos ||= editor.createDecorationsCollection();
    const model = editor.getModel();
    if (!model || !enabled()) { decos.clear(); activeLines = ''; return; }
    if (skipVersion !== model.getAlternativeVersionId() || !skip) { skip = skippedLines(model.getValue()); skipVersion = model.getAlternativeVersionId(); }
    const active = cursorLines();
    activeLines = [...active].join(',');
    const out = [];
    const last = model.getLineCount();
    for (const r of editor.getVisibleRanges()) {
      const from = Math.max(1, r.startLineNumber - 20), to = Math.min(last, r.endLineNumber + 20);
      for (let n = from; n <= to; n++) {
        if (active.has(n) || skip.has(n)) continue;
        const line = model.getLineContent(n);
        if (line.length > 2000 || !/[\\%]/.test(line)) continue;
        const c = concealLine(line);
        for (const [s, e] of c.hide) out.push({ range: new monaco.Range(n, s + 1, n, e + 1), options: { inlineClassName: 'vm-hide', inlineClassNameAffectsLetterSpacing: true } });
        for (const [s, e, cls] of c.style) if (cls && e > s) out.push({ range: new monaco.Range(n, s + 1, n, e + 1), options: { inlineClassName: cls, inlineClassNameAffectsLetterSpacing: true } });
        for (const [at, text, cls] of c.inject) out.push({ range: new monaco.Range(n, at + 1, n, at + 1), options: { showIfCollapsed: true, before: { content: text, inlineClassName: cls || 'vm-sym', cursorStops: monaco.editor.InjectedTextCursorStops.None } } });
      }
    }
    decos.set(out);
  }

  const soon = debounce(render, 120);
  editor.onDidChangeCursorSelection(() => {
    if (!enabled()) return;
    // Reveal the source on the line the cursor moves to right away, before the next paint.
    if ([...cursorLines()].join(',') !== activeLines) render();
  });
  editor.onDidScrollChange((e) => { if (e.scrollTopChanged && enabled()) soon(); });
  editor.onDidChangeModelContent(() => { if (enabled()) soon(); });
  editor.onDidChangeModel(() => { skip = null; soon(); });
  ctx.on('settings:changed', render);

  async function toggle() {
    const next = !ctx.state.settings.editor.visualMode;
    ctx.state.settings.editor.visualMode = next;
    await ctx.api.settings.set('editor.visualMode', next);
    render();
    ctx.emit('visual:changed', next);
    return next;
  }

  return { render, toggle, enabled };
}
