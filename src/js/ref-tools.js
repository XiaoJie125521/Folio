/**
 * Editor side of the reference checks in ref-check.js: markers on the open file,
 * a quick fix for misspelt keys, and F2 rename of a label across the project.
 */
import { ctx } from './ctx.js';
import { RefIndex, replaceSpots, validLabelName } from './ref-check.js';
import { readStructureDocuments, sameSource } from './structure-index.js';
import { debounce, toast, baseName } from './util.js';

const OWNER = 'folio-refs';

export function createRefTools(monaco) {
  const index = new RefIndex();
  const severity = { warning: monaco.MarkerSeverity.Warning, info: monaco.MarkerSeverity.Info, hint: monaco.MarkerSeverity.Hint };
  const enabled = () => ctx.state.settings?.editor?.refCheck !== false;
  const isTex = (path) => /\.(tex|ltx)$/i.test(path || '');
  const bibKeys = () => new Set((ctx.state.bibEntries || []).map((e) => e.key));
  let generation = 0;

  function modelFor(file) {
    return monaco.editor.getModel(monaco.Uri.file(String(file).replace(/\\/g, '/')));
  }

  /** Redraw markers on every open TeX model. */
  function refreshMarkers() {
    for (const [path, doc] of ctx.state.docs) {
      if (!doc?.model || !isTex(path)) continue;
      if (!enabled()) { monaco.editor.setModelMarkers(doc.model, OWNER, []); continue; }
      const problems = index.diagnose(path, bibKeys(), { unused: ctx.state.settings?.editor?.unusedLabelHint !== false });
      monaco.editor.setModelMarkers(doc.model, OWNER, problems.slice(0, 200).map((p) => ({
        severity: severity[p.severity],
        startLineNumber: p.line, startColumn: p.col, endLineNumber: p.line, endColumn: p.endCol,
        message: p.message, source: 'Folio', code: p.code,
        tags: p.code === 'unused-label' ? [monaco.MarkerTag.Unnecessary] : undefined,
        relatedInformation: p.suggestion ? [{ resource: doc.model.uri, message: p.suggestion, startLineNumber: p.line, startColumn: p.col, endLineNumber: p.line, endColumn: p.endCol }] : undefined
      })));
    }
  }

  /** Re-read the whole project (open models win over disk). */
  async function rebuild() {
    const mine = ++generation;
    const root = ctx.state.project.root;
    if (!root) { index.clear(); refreshMarkers(); return; }
    const { documents, errors } = await readStructureDocuments({
      root, rootFile: ctx.state.project.rootFile, activePath: ctx.state.activePath,
      assets: ctx.state.assets?.tex || [], outline: ctx.state.projectOutline || [], docs: ctx.state.docs,
      readFile: (file) => ctx.api.fs.read(file)
    });
    if (mine !== generation || root !== ctx.state.project.root) return;
    index.clear();
    for (const doc of documents) index.setFile(doc.file, doc.text);
    // Open models may have changed while the disk reads were in flight.
    for (const [path, doc] of ctx.state.docs) if (doc?.model && isTex(path)) index.setFile(path, doc.model.getValue());
    index.complete = !errors.length;
    refreshMarkers();
  }

  /** The active file changed: rescan it alone. */
  function update(path, text) {
    if (!isTex(path) || !ctx.state.project.root) return;
    index.setFile(path, text);
    refreshMarkers();
  }

  monaco.languages.registerCodeActionProvider('latex', {
    provideCodeActions(model, _range, context) {
      const actions = [];
      for (const marker of context.markers) {
        if (marker.owner !== OWNER || !/^undefined-(ref|cite)$/.test(String(marker.code))) continue;
        const suggestion = marker.relatedInformation?.[0]?.message;
        if (!suggestion) continue;
        actions.push({
          title: `改为 ${suggestion}`, kind: 'quickfix', diagnostics: [marker], isPreferred: true,
          edit: { edits: [{ resource: model.uri, versionId: model.getVersionId(), textEdit: { range: new monaco.Range(marker.startLineNumber, marker.startColumn, marker.endLineNumber, marker.endColumn), text: suggestion } }] }
        });
      }
      return { actions, dispose() {} };
    }
  });

  monaco.languages.registerRenameProvider('latex', {
    resolveRenameLocation(model, position) {
      const path = ctx.state.activePath;
      if (model !== ctx.editor?.model || !isTex(path)) return { rejectReason: '这里不是标签', range: null, text: '' };
      index.setFile(path, model.getValue());
      const hit = index.keyAt(path, position.lineNumber, position.column);
      if (!hit) return { rejectReason: '把光标放在 \\label、\\ref 或 \\cref 的标签名上再重命名', range: null, text: '' };
      return { range: new monaco.Range(hit.line, hit.col, hit.line, hit.endCol), text: hit.name };
    },
    async provideRenameEdits(model, position, newName) {
      const path = ctx.state.activePath;
      const hit = index.keyAt(path, position.lineNumber, position.column);
      if (!hit) return { edits: [], rejectReason: '这里不是标签' };
      newName = newName.trim();
      if (!validLabelName(newName)) return { edits: [], rejectReason: '标签名不能含空格、逗号、花括号、%、# 或反斜杠' };
      if (newName === hit.name) return { edits: [] };
      await rebuild();
      if (index.totals().labels.has(newName)) return { edits: [], rejectReason: `项目中已有标签 ${newName}` };
      if (!index.complete) return { edits: [], rejectReason: '有项目文件无法读取，为避免漏改，已取消重命名' };
      const edits = [];
      const written = [];
      const failed = [];
      for (const { file, spots } of index.occurrences(hit.name)) {
        const open = [...ctx.state.docs].find(([p]) => sameSource(p, file));
        const target = open?.[1]?.model || modelFor(file);
        if (target) {
          // Open files change in the editor, so the user can undo and the usual autosave applies.
          for (const s of spots) edits.push({ resource: target.uri, versionId: target.getVersionId(), textEdit: { range: new monaco.Range(s.line, s.col, s.line, s.endCol), text: newName } });
          continue;
        }
        const res = await ctx.api.fs.read(file);
        if (!res?.ok) { failed.push(file); continue; }
        const next = replaceSpots(res.text, spots, newName);
        if (ctx.state.settings?.files?.historyEnabled) await ctx.api.history.snapshot(file, res.text, 'rename-label').catch(() => {});
        const out = await ctx.api.fs.write(file, next);
        if (out?.ok) written.push(file); else failed.push(file);
      }
      const files = new Set(edits.map((e) => e.resource.toString())).size + written.length;
      toast({ type: failed.length ? 'warn' : 'success', title: `已把 ${hit.name} 重命名为 ${newName}`,
        body: `${files} 个文件` + (written.length ? `，其中 ${written.map(baseName).join('、')} 未打开，已直接写入磁盘` : '') + (failed.length ? `；${failed.map(baseName).join('、')} 写入失败` : ''), timeout: 4200 });
      setTimeout(() => void rebuild(), 300);
      return { edits };
    }
  });

  return { index, rebuild, rebuildSoon: debounce(() => void rebuild(), 700), update, refreshMarkers };
}
