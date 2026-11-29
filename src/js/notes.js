/**
 * Obsidian-style note features for Markdown files:
 *  - vault index (links, backlinks, tags, aliases) built from notes:scan
 *  - right-hand preview pane (source stays on the left), refreshed while typing
 *  - [[ completion, hover previews and ⌘/Ctrl-click navigation in the editor
 *  - the "笔记链接" sidebar panel (backlinks, unlinked mentions, outgoing links, tags)
 */
import { ctx } from './ctx.js';
import { IS_MAC } from './keys.js';
import { monaco } from './editor.js';
import { renderMarkdown } from './markdown.js';
import {
  buildVaultIndex, resolveLinkTarget, splitWikiTarget, noteName, unlinkedMentions, noteSection, subpathLine,
  normalizeRel, isImagePath, WIKILINK_RE, headingKey, parseFrontmatter, toList
} from './note-parse.js';
import { parseBib } from './bib.js';
import { formatGBT } from './md-cite.js';
import { pageFromSubpath } from './reader-annotations.js';
import { $$, escapeHtml, icon, debounce, baseName, joinPath, relPath, toast, dirName } from './util.js';

const isMd = (path) => /\.(md|markdown)$/i.test(String(path || ''));
const TASK_TOGGLE_RE = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+)\[([ xX/-])\]/;

export class NoteVault {
  constructor() {
    this.index = null;
    this.cache = new Map();
    this.scan = null;
    this.version = 0;
    this.pane = null;
    this.panePath = '';
    this.syncingScroll = false;
    this.panelState = { mentions: false, tag: '' };
  }

  init() {
    ctx.on('project:changed', () => {
      this.index = null;
      this.scan = null;
      this.cache.clear();
      this.panelState.tag = '';
      void this.refresh();
    });
    ctx.api.project.onFsChange(debounce(() => void this.refresh(), 500));
    ctx.on('doc:changed', (payload) => {
      if (!isMd(payload?.path)) return;
      this.scheduleLive(payload.path);
      if (this.pane && payload.path === this.panePath) this.schedulePane();
    });
    this.registerEditorProviders();
    void this.refresh();
  }

  /* ------------------------------------------------------------ index */
  async refresh() {
    const root = ctx.state.project?.root;
    if (!root) {
      this.index = null;
      this.changed();
      return;
    }
    const res = await ctx.api.notes.scan();
    if (!res?.ok || res.root !== ctx.state.project?.root) return;
    this.scan = res;
    this.rebuild();
  }

  rebuild() {
    if (!this.scan) return;
    const notes = this.scan.notes.map((n) => {
      const doc = ctx.state.docs.get(n.path);
      return doc?.model ? { ...n, text: doc.model.getValue() } : n;
    });
    for (const [path, doc] of ctx.state.docs) {
      if (isMd(path) && doc?.model && !notes.some((n) => n.path === path) && relPath(this.scan.root, path) !== path) {
        notes.push({ path, rel: relPath(this.scan.root, path), text: doc.model.getValue() });
      }
    }
    this.index = buildVaultIndex({ ...this.scan, notes }, this.cache);
    this.version++;
    this.changed();
  }

  scheduleLive = debounce(() => this.rebuild(), 350);

  changed() {
    ctx.emit('vault:changed', { version: this.version });
    if (ctx.sidebar?.panel === 'notes') this.renderPanel();
    if (this.pane) this.renderPane();
  }

  resolve(target, fromPath) {
    if (!this.index) return null;
    const path = resolveLinkTarget(target, fromPath, this.index);
    if (path) return path;
    return target ? this.index.aliases.get(String(target).toLowerCase()) || null : null;
  }

  noteText(path) {
    const doc = ctx.state.docs.get(path);
    if (doc?.model) return doc.model.getValue();
    return this.index?.notes.get(path)?.text ?? null;
  }

  /** Shortest unambiguous link text for a file, like Obsidian's default. */
  linkText(file) {
    const rel = file.rel;
    const base = rel.split('/').pop();
    const unique = (this.index?.byName.get(base.toLowerCase()) || []).length <= 1;
    const text = unique ? base : rel;
    return isMd(text) ? text.replace(/\.md$/i, '') : text;
  }

  /* ------------------------------------------------------------ navigation */
  async openLink(target, subpath, fromPath) {
    const from = fromPath || ctx.state.activePath;
    let path = this.resolve(target, from);
    if (!path && target) path = await this.createNote(target, from);
    if (!path) return;
    // [[paper.pdf#page=3]] opens the reader at that page.
    if (/\.pdf$/i.test(path)) return ctx.app.openPdf(path, { page: pageFromSubpath(subpath) || undefined });
    if (!isImagePath(path)) await ctx.app.openDocument(path);
    else return ctx.api.openPath(path);
    if (subpath) this.revealSubpath(path, subpath);
  }

  revealSubpath(path, subpath) {
    const text = this.noteText(path);
    const line = text == null ? 0 : subpathLine(text, subpath);
    if (line) ctx.cmd('editor.goto', { file: path, line, flash: true });
    if (this.pane && this.panePath === path) {
      const key = subpath.startsWith('^') ? '' : headingKey(subpath.split('#').pop());
      const el = key ? [...this.pane.querySelectorAll('[data-heading]')].find((h) => headingKey(h.dataset.heading) === key) : null;
      el?.scrollIntoView({ block: 'start' });
    }
  }

  async createNote(target, fromPath) {
    const root = ctx.state.project?.root;
    if (!root) return null;
    const clean = String(target).replace(/\\/g, '/').trim();
    if (!clean || /^\//.test(clean) || /^[a-z]:/i.test(clean)) return null;
    const fromRel = fromPath ? relPath(root, fromPath) : '';
    const baseDir = clean.includes('/') ? '' : fromRel.includes('/') ? fromRel.slice(0, fromRel.lastIndexOf('/')) : '';
    const rel = normalizeRel((baseDir ? baseDir + '/' : '') + clean);
    if (!rel) {
      toast({ type: 'error', title: '无法新建笔记', body: '链接指向了项目目录之外' });
      return null;
    }
    const name = rel.split('/').pop();
    const folder = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    const fileName = /\.[a-z0-9]{1,8}$/i.test(name) && !isMd(name) ? null : isMd(name) ? name : name + '.md';
    if (!fileName) {
      toast({ type: 'info', title: '文件不存在', body: clean });
      return null;
    }
    const res = await ctx.api.fs.createFile(folder ? joinPath(root, folder) : root, fileName, '');
    if (!res?.ok) {
      toast({ type: 'error', title: '新建笔记失败', body: res?.error || '' });
      return null;
    }
    toast({ type: 'success', title: '已新建笔记', body: relPath(root, res.path) });
    await ctx.sidebar?.refreshFiles?.();
    await this.refresh();
    return res.path;
  }

  /** Link under an editor position: { target, subpath } or null. */
  linkAt(lineText, column) {
    const idx = column - 1;
    for (const m of lineText.matchAll(WIKILINK_RE)) {
      if (idx >= m.index && idx <= m.index + m[0].length) return splitWikiTarget(m[2]);
    }
    for (const m of lineText.matchAll(/\[[^\]\n]*\]\(([^)\s]+)\)/g)) {
      if (idx < m.index || idx > m.index + m[0].length || /^[a-z][a-z0-9+.-]*:/i.test(m[1]) || m[1].startsWith('#')) continue;
      let url = m[1];
      try { url = decodeURIComponent(url); } catch {}
      const hash = url.indexOf('#');
      return { target: hash >= 0 ? url.slice(0, hash) : url, subpath: hash >= 0 ? url.slice(hash + 1) : '' };
    }
    return null;
  }

  /** Called from the editor on ⌘/Ctrl-click; returns true when a link was followed. */
  openLinkAt(model, position) {
    const link = this.linkAt(model.getLineContent(position.lineNumber), position.column);
    if (!link) return false;
    void this.openLink(link.target, link.subpath, ctx.state.activePath);
    return true;
  }

  /* ------------------------------------------------------------ citations */
  /**
   * .bib entries a note can cite: files named in its `bibliography:` property first,
   * then the open project's .bib files. Unread files load in the background and re-render.
   */
  citeEntries(path) {
    this.bibCache ||= new Map();
    const own = [];
    const fm = parseFrontmatter(this.noteText(path) || '');
    for (const rel of toList(fm.data?.bibliography)) {
      const file = /^(?:\/|[A-Za-z]:)/.test(rel) ? rel : joinPath(dirName(path), rel);
      const cached = this.bibCache.get(file);
      if (cached?.entries) { own.push(...cached.entries); continue; }
      if (cached) continue;
      this.bibCache.set(file, { loading: true });
      void ctx.api.fs.read(file).then((res) => {
        this.bibCache.set(file, { entries: res?.ok ? parseBib(res.text || '') : [] });
        this.schedulePane();
      });
    }
    return [...own, ...(ctx.state.bibEntries || [])];
  }

  citeLookup(path) {
    const map = new Map();
    for (const entry of this.citeEntries(path)) if (!map.has(entry.key)) map.set(entry.key, entry);
    return (key) => map.get(key) || null;
  }

  /* ------------------------------------------------------------ preview pane */
  paneOptions(path, depth = 0) {
    return {
      vault: true,
      math: true,
      depth,
      citeLookup: depth ? undefined : this.citeLookup(path),
      resolveLink: (target) => {
        const hit = target ? this.resolve(target, path) : path;
        return hit ? { path: hit } : null;
      },
      resolveAsset: (target) => {
        const hit = this.resolve(target, path);
        return hit ? ctx.api.assetUrl(hit) : null;
      },
      embedNote: (target, subpath, nextDepth) => {
        const hit = this.resolve(target, path);
        if (!hit || !isMd(hit) || hit === path) return null;
        const text = this.noteText(hit);
        if (text == null) return null;
        // Embedded blocks belong to another file: drop their line anchors so scroll sync and task toggles ignore them.
        return renderMarkdown(noteSection(text, subpath), this.paneOptions(hit, nextDepth)).replace(/ data-line="\d+"/g, '');
      }
    };
  }

  mountPane(stage, doc) {
    this.pane = document.createElement('div');
    this.pane.className = 'md-preview md-in-pane md-note';
    this.panePath = doc.path;
    this.paneStage = stage;
    stage.append(this.pane);
    this.pane.addEventListener('click', (event) => this.onPaneClick(event));
    this.pane.addEventListener('dblclick', (event) => this.onPaneDblClick(event));
    this.renderPane();
    stage.scrollTop = 0;
    this.bindScrollSync();
  }

  unmountPane() {
    this.pane = null;
    this.panePath = '';
  }

  schedulePane = debounce(() => this.renderPane(), 120);

  renderPane() {
    if (!this.pane) return;
    if (!this.pane.isConnected) return this.unmountPane();
    const text = this.noteText(this.panePath);
    if (text == null) return;
    const scroll = this.paneStage?.scrollTop || 0;
    // Like Obsidian's inline title: the file name heads the note.
    const title = baseName(this.panePath).replace(/\.(md|markdown)$/i, '');
    this.pane.innerHTML = `<div class="md-inline-title">${escapeHtml(title)}</div>${renderMarkdown(text, this.paneOptions(this.panePath))}`;
    if (this.paneStage) this.paneStage.scrollTop = scroll;
  }

  onPaneClick(event) {
    const box = event.target.closest('.task-checkbox');
    if (box) {
      event.preventDefault();
      this.toggleTask(Number(box.dataset.line));
      return;
    }
    const link = event.target.closest('.md-wikilink');
    if (link) {
      event.preventDefault();
      void this.openLink(link.dataset.target || '', link.dataset.subpath || '', this.panePath);
      return;
    }
    const tag = event.target.closest('.md-tag');
    if (tag) {
      event.preventDefault();
      this.focusTag(tag.dataset.tag);
    }
  }

  onPaneDblClick(event) {
    if (event.target.closest('a,input,summary')) return;
    const block = event.target.closest('[data-line]');
    if (block) ctx.cmd('editor.goto', { file: this.panePath, line: Number(block.dataset.line), flash: true });
  }

  toggleTask(line) {
    const doc = ctx.state.docs.get(this.panePath);
    if (!doc?.model || !line || line > doc.model.getLineCount()) return;
    const text = doc.model.getLineContent(line);
    const m = text.match(TASK_TOGGLE_RE);
    if (!m) return;
    const next = m[2] === ' ' ? 'x' : ' ';
    const col = m[1].length + 2;
    doc.model.pushEditOperations([], [{ range: new monaco.Range(line, col, line, col + 1), text: next }], () => null);
  }

  bindScrollSync() {
    const editor = ctx.editor?.editor;
    if (!editor || this.scrollBound) return;
    this.scrollBound = true;
    editor.onDidScrollChange((e) => {
      if (!e.scrollTopChanged || !this.pane?.isConnected || ctx.state.activePath !== this.panePath) return;
      this.followEditor();
    });
  }

  followEditor = debounce(() => {
    const editor = ctx.editor?.editor;
    const stage = this.paneStage;
    if (!editor || !stage || !this.pane) return;
    const top = editor.getVisibleRanges()[0]?.startLineNumber || 1;
    if (top <= 1) {
      stage.scrollTop = 0;
      return;
    }
    let target = null;
    for (const el of this.pane.querySelectorAll('[data-line]')) {
      if (Number(el.dataset.line) <= top) target = el;
      else break;
    }
    if (!target) return;
    const offset = target.getBoundingClientRect().top - stage.getBoundingClientRect().top;
    stage.scrollTo({ top: stage.scrollTop + offset - 16, behavior: 'auto' });
  }, 40);

  /* ------------------------------------------------------------ editor */
  registerEditorProviders() {
    monaco.languages.registerCompletionItemProvider('markdown', {
      triggerCharacters: ['[', '#', '|', '@'],
      provideCompletionItems: (model, position) => this.completions(model, position)
    });
    monaco.languages.registerHoverProvider('markdown', {
      provideHover: (model, position) => this.hover(model, position)
    });
  }

  completions(model, position) {
    const line = model.getLineContent(position.lineNumber);
    const before = line.slice(0, position.column - 1);
    const cite = before.match(/(?:^|[\s[;(（，])-?@([\p{L}\p{N}_:.\-/]*)$/u);
    if (cite) {
      const word = cite[1];
      const seen = new Set();
      const suggestions = [];
      for (const e of this.citeEntries(ctx.state.activePath)) {
        if (seen.has(e.key)) continue;
        seen.add(e.key);
        suggestions.push({
          label: { label: e.key, description: [e.authorShort, e.year].filter(Boolean).join(' · ') },
          kind: monaco.languages.CompletionItemKind.Reference,
          detail: e.title,
          documentation: formatGBT(e),
          filterText: `${e.key} ${e.title} ${e.author} ${e.year}`,
          insertText: e.key,
          range: new monaco.Range(position.lineNumber, position.column - word.length, position.lineNumber, position.column)
        });
      }
      return { suggestions };
    }
    if (!this.index) return { suggestions: [] };
    const after = line.slice(position.column - 1);
    const closing = after.startsWith(']]');
    const from = ctx.state.activePath;
    const range = (len) => new monaco.Range(position.lineNumber, position.column - len, position.lineNumber, position.column + (closing ? 2 : 0));
    const K = monaco.languages.CompletionItemKind;

    let m = before.match(/\[\[([^[\]|#]*)#([^[\]|#]*)$/);
    if (m) {
      const path = m[1] ? this.resolve(m[1], from) : from;
      const note = path && this.index.notes.get(path);
      const headings = note ? note.headings : [];
      return {
        suggestions: headings.map((h, k) => ({
          label: h.text,
          kind: K.Reference,
          detail: `H${h.level} · 第 ${h.line} 行`,
          insertText: h.text + ']]',
          range: range(m[2].length),
          sortText: String(k).padStart(4, '0')
        }))
      };
    }

    m = before.match(/(!?)\[\[([^[\]|#]*)$/);
    if (m) {
      const embed = Boolean(m[1]);
      const suggestions = [];
      const files = this.index.files.filter((f) => isMd(f.rel) || embed || /\.(pdf|png|jpe?g|gif|svg|webp)$/i.test(f.rel));
      for (const file of files) {
        const text = this.linkText(file);
        const note = this.index.notes.get(file.path);
        suggestions.push({
          label: { label: isMd(file.rel) ? noteName(file.rel) : baseName(file.rel), description: file.rel },
          kind: isMd(file.rel) ? K.File : K.Reference,
          detail: note?.title || file.rel,
          filterText: `${text} ${file.rel}`,
          insertText: text + ']]',
          range: range(m[2].length),
          sortText: (isMd(file.rel) ? '0' : '1') + file.rel
        });
        for (const alias of note?.aliases || []) {
          suggestions.push({
            label: { label: alias, description: `别名 → ${file.rel}` },
            kind: K.Reference,
            filterText: alias,
            insertText: `${text}|${alias}]]`,
            range: range(m[2].length),
            sortText: '2' + alias
          });
        }
      }
      return { suggestions };
    }

    m = before.match(/(?:^|[\s(（])#([^\s#,.;:!?()[\]{}]*)$/u);
    if (m) {
      const tags = [...this.index.tags.values()].sort((a, b) => b.refs.length - a.refs.length);
      return {
        suggestions: tags.map((t) => ({
          label: '#' + t.tag,
          kind: K.Keyword,
          detail: `${t.refs.length} 处`,
          filterText: t.tag,
          insertText: t.tag,
          range: new monaco.Range(position.lineNumber, position.column - m[1].length, position.lineNumber, position.column)
        }))
      };
    }
    return { suggestions: [] };
  }

  hover(model, position) {
    const line = model.getLineContent(position.lineNumber);
    const idx = position.column - 1;
    for (const m of line.matchAll(WIKILINK_RE)) {
      if (idx < m.index || idx > m.index + m[0].length) continue;
      const parts = splitWikiTarget(m[2]);
      const range = new monaco.Range(position.lineNumber, m.index + 1, position.lineNumber, m.index + m[0].length + 1);
      const path = parts.target ? this.resolve(parts.target, ctx.state.activePath) : ctx.state.activePath;
      const key = IS_MAC ? '⌘' : 'Ctrl';
      if (!path) return { range, contents: [{ value: `**${escapeMd(parts.target)}** 还不存在\n\n${key}+点击新建这篇笔记` }] };
      if (!isMd(path)) return { range, contents: [{ value: `\`${relPath(ctx.state.project.root, path)}\`\n\n${key}+点击打开` }] };
      const text = this.noteText(path) || '';
      const body = parts.subpath ? text : text.split('\n').slice(parseFrontmatter(text).endLine).join('\n');
      const section = noteSection(body, parts.subpath).split('\n').slice(0, 18).join('\n').trim();
      return { range, contents: [{ value: `**${escapeMd(relPath(ctx.state.project.root, path))}**` }, { value: section || '_（空笔记）_' }, { value: `${key}+点击打开` }] };
    }
    return null;
  }

  /* ------------------------------------------------------------ sidebar panel */
  focusTag(tag) {
    this.panelState.tag = String(tag || '').toLowerCase();
    if (ctx.sidebar?.panel !== 'notes') ctx.sidebar?.show('notes');
    else this.renderPanel();
  }

  renderPanel() {
    const panel = ctx.sidebar?.panels?.notes;
    if (!panel) return;
    const root = ctx.state.project?.root;
    if (!root) {
      panel.innerHTML = `<div class="empty-hint">${icon('link')}<br/>打开项目后显示笔记之间的链接</div>`;
      return;
    }
    if (!this.index) {
      panel.innerHTML = `<div class="empty-hint">${icon('loader')}<br/>正在索引笔记…</div>`;
      return;
    }
    const active = ctx.state.activePath;
    const note = isMd(active) ? this.index.notes.get(active) : null;
    const rel = (p) => relPath(root, p);
    const sections = [];

    if (note) {
      const back = this.index.backlinks.get(active) || [];
      const groups = groupBy(back, (b) => b.from);
      sections.push(section('back', `反向链接`, back.length, groups.size
        ? [...groups].map(([from, refs]) => `<div class="nl-group">
            <div class="nl-file" data-open="${escapeHtml(from)}">${icon('file')}<span>${escapeHtml(noteName(from))}</span><em>${escapeHtml(folderOf(rel(from)))}</em></div>
            ${refs.map((r) => `<div class="nl-ctx" data-file="${escapeHtml(from)}" data-line="${r.line}">${contextHtml(this.noteText(from), r)}</div>`).join('')}
          </div>`).join('')
        : `<div class="nl-empty">还没有笔记链接到这里。在其他笔记里输入 <code>[[${escapeHtml(note.name)}]]</code> 即可。</div>`, true));

      const mentions = this.panelState.mentions ? unlinkedMentions(this.index, active) : null;
      sections.push(section('mentions', '未链接提及', mentions ? mentions.length : '…', mentions
        ? mentions.length
          ? [...groupBy(mentions, (m) => m.from)].map(([from, refs]) => `<div class="nl-group">
              <div class="nl-file" data-open="${escapeHtml(from)}">${icon('file')}<span>${escapeHtml(noteName(from))}</span></div>
              ${refs.map((r) => `<div class="nl-ctx" data-file="${escapeHtml(from)}" data-line="${r.line}">${contextHtml(this.noteText(from), r)}</div>`).join('')}
            </div>`).join('')
          : '<div class="nl-empty">没有找到未链接的提及。</div>'
        : '', this.panelState.mentions));

      const outgoing = note.links.filter((l) => l.target || l.subpath);
      sections.push(section('out', '出链', outgoing.length, outgoing.length
        ? outgoing.map((l) => {
          const label = l.target || noteName(active);
          const sub = l.subpath ? ` › ${l.subpath.replace(/^\^/, '')}` : '';
          return `<div class="nl-link${l.resolved ? '' : ' is-unresolved'}" data-target="${escapeHtml(l.target)}" data-subpath="${escapeHtml(l.subpath)}" title="${l.resolved ? escapeHtml(rel(l.resolved)) : '尚未创建，点击新建'}">
            <span class="nl-bullet"></span><span class="nl-name">${escapeHtml(label + sub)}</span>${l.embed ? '<span class="nl-chip">嵌入</span>' : ''}${l.resolved ? '' : '<span class="nl-chip warn">未创建</span>'}<span class="nl-line">${l.line}</span>
          </div>`;
        }).join('')
        : '<div class="nl-empty">这篇笔记还没有链接。输入 <code>[[</code> 开始链接。</div>', true));
    }

    const tags = [...this.index.tags.values()].sort((a, b) => b.refs.length - a.refs.length || a.tag.localeCompare(b.tag));
    const openTag = this.panelState.tag;
    sections.push(section('tags', '标签', tags.length, tags.length
      ? `<div class="nl-tags">${tags.map((t) => `<button type="button" class="nl-tag${t.tag.toLowerCase() === openTag ? ' active' : ''}" data-tag="${escapeHtml(t.tag)}">#${escapeHtml(t.tag)}<span>${t.refs.length}</span></button>`).join('')}</div>
        ${openTag && this.index.tags.get(openTag) ? `<div class="nl-tag-notes">${[...groupBy(this.index.tags.get(openTag).refs, (r) => r.path)].map(([path, refs]) =>
          `<div class="nl-ctx" data-file="${escapeHtml(path)}" data-line="${refs[0].line}"><strong>${escapeHtml(noteName(path))}</strong><em>${escapeHtml(rel(path))}</em></div>`).join('')}</div>` : ''}`
      : '<div class="nl-empty">笔记里写 <code>#标签</code> 或在 frontmatter 写 <code>tags:</code> 就会出现在这里。</div>', true));

    const unresolved = [...this.index.notes.values()].reduce((n, x) => n + x.links.filter((l) => l.target && !l.resolved).length, 0);
    const head = note
      ? `<div class="nl-head"><div class="nl-title">${escapeHtml(note.title || note.name)}</div><div class="nl-sub">${escapeHtml(rel(active))}${note.aliases.length ? ' · 别名 ' + note.aliases.map(escapeHtml).join('、') : ''}</div></div>`
      : `<div class="nl-head"><div class="nl-sub">打开一篇 Markdown 笔记查看它的反向链接和出链</div></div>`;
    const foot = `<div class="nl-foot">${this.index.notes.size} 篇笔记 · ${unresolved} 个未创建的链接${this.index.truncated ? ' · 文件过多，只索引了一部分' : ''}</div>`;
    const scroll = panel.scrollTop;
    panel.innerHTML = `<div class="notes-panel">${head}${sections.join('')}${foot}</div>`;
    panel.scrollTop = scroll;

    for (const el of $$('[data-open]', panel)) el.onclick = () => ctx.app.openDocument(el.dataset.open);
    for (const el of $$('.nl-ctx', panel)) el.onclick = () => ctx.cmd('editor.goto', { file: el.dataset.file, line: Number(el.dataset.line), flash: true });
    for (const el of $$('.nl-link', panel)) el.onclick = () => this.openLink(el.dataset.target, el.dataset.subpath, active);
    for (const el of $$('.nl-tag', panel)) el.onclick = () => this.focusTag(el.dataset.tag.toLowerCase() === openTag ? '' : el.dataset.tag);
    for (const el of $$('details[data-section]', panel)) {
      el.addEventListener('toggle', () => {
        if (el.dataset.section === 'mentions' && el.open !== this.panelState.mentions) {
          this.panelState.mentions = el.open;
          this.renderPanel();
        }
      });
    }
  }
}

function section(id, title, count, body, open) {
  return `<details class="nl-section" data-section="${id}"${open ? ' open' : ''}><summary><span class="nl-caret">${icon('chevron-right')}</span>${escapeHtml(title)}<span class="nl-count">${escapeHtml(String(count))}</span></summary><div class="nl-body">${body}</div></details>`;
}

function groupBy(items, key) {
  const map = new Map();
  for (const item of items) {
    const k = key(item);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(item);
  }
  return map;
}

function contextHtml(text, ref) {
  const line = String(text ?? '').split('\n')[ref.line - 1] ?? '';
  const start = Math.max(0, (ref.col || 1) - 1);
  const end = start + (ref.length || 0);
  const lead = line.slice(Math.max(0, start - 60), start).replace(/^\s*(?:[-*+>]|\d+[.)])\s+/, '');
  return `${start > 60 ? '…' : ''}${escapeHtml(lead)}<mark>${escapeHtml(line.slice(start, end))}</mark>${escapeHtml(line.slice(end, end + 80))}${line.length > end + 80 ? '…' : ''}`;
}

function folderOf(rel) {
  return rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
}

function escapeMd(text) {
  return String(text ?? '').replace(/([\\`*_[\]{}()#+!|<>])/g, '\\$1');
}

export { isMd };
