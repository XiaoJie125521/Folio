/**
 * Grammar and spelling squiggles from LTeX+ (see electron/lib/ltex.js), with quick fixes:
 * apply a suggestion, add a word to the dictionary, turn a rule off, or ignore one sentence.
 * Text with Chinese characters is left alone (LanguageTool has no real Chinese checks).
 */
import { ctx } from './ctx.js';
import { debounce, toast } from './util.js';

const OWNER = 'ltex';
const SOURCE = 'LTeX+';
const CJK = /[㐀-鿿豈-﫿　-〿＀-￯]/;

/** LTeX's English action titles, in Chinese. */
export function actionTitle(title) {
  let m;
  if ((m = /^Use '(.*)'$/s.exec(title))) return m[1] ? `改为 “${m[1]}”` : '删除';
  if ((m = /^Add '(.*)' to dictionary$/s.exec(title))) return `把 “${m[1]}” 加入词典`;
  if (/^Add \d+ words? to dictionary$/.test(title)) return '加入词典';
  if (/^Disable rules?$/.test(title)) return '关闭这条规则';
  if (/^Hide false positives?$/.test(title)) return '忽略这一处（误报）';
  return title;
}

/** LSP diagnostic → Monaco marker, or null when it should not be shown. */
export function toMarker(diag, lineText, severity) {
  const { start, end } = diag.range;
  const text = start.line === end.line ? lineText(start.line + 1).slice(start.character, end.character) : '';
  if (CJK.test(text)) return null;
  return {
    startLineNumber: start.line + 1, startColumn: start.character + 1,
    endLineNumber: end.line + 1, endColumn: end.character + 1,
    message: String(diag.message || '').replace(/\s+/g, ' ').trim(),
    severity, source: SOURCE, code: diag.code ? String(diag.code) : undefined
  };
}

export function createGrammar(monaco) {
  const api = ctx.api.grammar;
  if (!api) return { refresh() {} };
  const sent = new Map(); // path → alternative version id at send time
  const raw = new Map();  // model uri → Map(markerKey → LSP diagnostic)
  const isChecked = (p) => /\.(tex|ltx|md|markdown)$/i.test(p || '');
  const enabled = () => ctx.state.settings?.grammar?.enabled !== false;
  const docFor = (file) => {
    const norm = (p) => String(p).replace(/\\/g, '/');
    for (const [p, doc] of ctx.state.docs) if (norm(p) === norm(file)) return { path: p, doc };
    return null;
  };
  const keyOf = (m) => `${m.startLineNumber}:${m.startColumn}:${m.endLineNumber}:${m.endColumn}:${m.code || ''}`;
  let notified = false;

  /** Send the document if the server has not seen this version (or `force`, after a settings change). */
  async function send(path, force = false) {
    const doc = ctx.state.docs.get(path);
    if (!doc?.model || !enabled() || !isChecked(path)) return;
    const version = doc.model.getAlternativeVersionId();
    if (!force && sent.get(path) === version) return;
    sent.set(path, version);
    const res = await api.update(path, doc.model.getValue());
    if (!res?.ok && res?.code !== 'NOT_INSTALLED' && !notified && enabled()) {
      notified = true;
      toast({ type: 'warn', title: '语法检查没有启动', body: res?.error || '' });
    }
  }

  const soon = debounce(() => void send(ctx.state.activePath), 1400);

  api.onDiagnostics(({ file, diagnostics }) => {
    const hit = docFor(file);
    if (!hit || !enabled()) return;
    const model = hit.doc.model;
    if (!model || model.isDisposed?.()) return;
    // Ranges refer to the text that was sent; drop them if the text has changed since.
    if (sent.get(hit.path) !== model.getAlternativeVersionId()) return;
    const lines = model.getLineCount();
    const lineText = (n) => (n >= 1 && n <= lines ? model.getLineContent(n) : '');
    const markers = [], map = new Map();
    for (const d of diagnostics) {
      const m = toMarker(d, lineText, monaco.MarkerSeverity.Info);
      if (!m) continue;
      markers.push(m);
      map.set(keyOf(m), d);
    }
    raw.set(model.uri.toString(), map);
    monaco.editor.setModelMarkers(model, OWNER, markers);
  });

  function clearAll() {
    for (const doc of ctx.state.docs.values()) if (doc.model && !doc.model.isDisposed?.()) monaco.editor.setModelMarkers(doc.model, OWNER, []);
    raw.clear();
    sent.clear();
  }

  async function updateList(key, values, label) {
    const g = ctx.state.settings.grammar ||= {};
    const next = [...new Set([...(g[key] || []), ...values.filter(Boolean)])];
    g[key] = next;
    // The settings broadcast re-sends the document (see settings:changed below). Do not reset
    // `sent` here: that would land after the re-send and make its results look out of date.
    await ctx.api.settings.set(`grammar.${key}`, next);
    toast({ type: 'success', title: label, timeout: 1800 });
  }

  monaco.editor.registerCommand('folio.grammar.addWords', (_a, words) => updateList('dictionary', words, `已加入词典：${words.join('、')}`));
  monaco.editor.registerCommand('folio.grammar.disableRules', (_a, rules) => updateList('disabledRules', rules, '已关闭这条规则，可在设置里恢复'));
  monaco.editor.registerCommand('folio.grammar.hideFalsePositives', (_a, list) => updateList('hiddenFalsePositives', list, '这一处以后不再提示'));

  const COMMANDS = {
    '_ltex.addToDictionary': ['folio.grammar.addWords', 'words'],
    '_ltex.disableRules': ['folio.grammar.disableRules', 'ruleIds'],
    '_ltex.hideFalsePositives': ['folio.grammar.hideFalsePositives', 'falsePositives']
  };

  const provider = {
    async provideCodeActions(model, _range, context) {
      const map = raw.get(model.uri.toString());
      const ours = (context.markers || []).filter((m) => m.source === SOURCE);
      if (!map || !ours.length) return { actions: [], dispose() {} };
      const path = [...ctx.state.docs].find(([, d]) => d.model === model)?.[0];
      if (!path) return { actions: [], dispose() {} };
      const actions = [];
      for (const marker of ours.slice(0, 3)) {
        const diag = map.get(keyOf(marker));
        if (!diag) continue;
        const res = await api.codeActions(path, diag);
        for (const a of res?.actions || []) {
          const action = { title: actionTitle(a.title), kind: 'quickfix', diagnostics: [marker] };
          if (a.edits?.length) {
            action.edit = { edits: a.edits.map((e) => ({ resource: model.uri, versionId: model.getVersionId(), textEdit: { range: new monaco.Range(e.range.start.line + 1, e.range.start.character + 1, e.range.end.line + 1, e.range.end.character + 1), text: e.newText } })) };
            action.isPreferred = actions.length === 0;
          } else if (a.command && COMMANDS[a.command.name]) {
            const [id, field] = COMMANDS[a.command.name];
            const values = Object.values(a.command.args?.[0]?.[field] || {}).flat();
            if (!values.length) continue;
            action.command = { id, title: action.title, arguments: [values] };
          } else continue;
          actions.push(action);
        }
      }
      return { actions, dispose() {} };
    }
  };
  monaco.languages.registerCodeActionProvider('latex', provider);
  monaco.languages.registerCodeActionProvider('markdown', provider);

  let lastConfig = JSON.stringify(ctx.state.settings?.grammar || {});
  ctx.on('doc:changed', () => { if (enabled() && isChecked(ctx.state.activePath)) soon(); });
  ctx.on('doc:active', () => { if (enabled()) void send(ctx.state.activePath); });
  ctx.on('settings:changed', () => {
    const now = JSON.stringify(ctx.state.settings?.grammar || {});
    if (now === lastConfig) return;
    lastConfig = now;
    if (!enabled()) return clearAll();
    void send(ctx.state.activePath, true);
  });

  return { refresh: () => send(ctx.state.activePath, true), clearAll, status: () => api.status() };
}
