/**
 * Left sidebar: file explorer, outline, math environments, labels & refs,
 * project search, local history, git and the AI assistant panel.
 */
import { setupAgentPanel } from './agent-panel.js';
import { ctx } from './ctx.js';
import { primaryKey } from './keys.js';
import { visibleTree } from './file-visibility.js';
import { $, $$, el, icon, escapeHtml, joinPath, baseName, relPath, fileIcon, extOf, debounce, formatBytes, timeAgo, timeOfDay, toast, openMenu, openPopover, closeMenu, copyText } from './util.js';
import { contextPolicy } from './ai-context.js';
import {renderMarkdown} from './markdown.js';
import { buildStructureIndex, readStructureDocuments, sameSource } from './structure-index.js';
import { SORT_MODES, treeLabel, sortTreeNodes } from './tree-order.js';
import { todosIn } from './project-outline.js';
import { renderExportPanel } from './export-panel.js';
import { renderSymbolPanel } from './symbol-panel.js';
import { renderBookmarksPanel, toggleBookmark, clearBookmarks } from './bookmarks.js';
import { shiftSectionAt, selectSectionAt, moveSection } from './structure-edit.js';

const PANEL_META = {
  files: { title: '文件', en: 'FILES', icon: 'files' },
  outline: { title: '大纲', en: 'OUTLINE', icon: 'outline' },
  math: { title: '数学环境', en: 'MATH', icon: 'functions' },
  symbols: { title: '数学符号', en: 'SYMBOLS', icon: 'omega' },
  labels: { title: '标签与引用', en: 'LABELS', icon: 'tags' },
  notes: { title: '笔记链接', en: 'LINKS', icon: 'link' },
  search: { title: '全局查找', en: 'SEARCH', icon: 'search' },
  bookmarks: { title: '书签', en: 'BOOKMARKS', icon: 'bookmark' },
  export: { title: '导出', en: 'EXPORT', icon: 'export' },
  history: { title: '本地历史', en: 'HISTORY', icon: 'history' },
  git: { title: 'Git', en: 'VERSION CONTROL', icon: 'git' },
  ai: { title: 'AI 助手', en: 'ASSISTANT', icon: 'sparkles' }
};

/* Obsidian-style explorer: indent per tree level, in px. */
const TREE_BASE = 6;
const TREE_INDENT = 14;
const parentDir = (p) => String(p || '').replace(/[\\/][^\\/]+$/, '');
const isInsideDir = (p, dir) => Boolean(p && dir) && p !== dir && (p.startsWith(dir + '/') || p.startsWith(dir + '\\'));

export class Sidebar {
  constructor() {
    this.expanded = new Set();
    this.expandedRoot = null;
    this.renaming = null;
    this.renderPending = false;
    this.filter = '';
    this.panel = 'files';
    this.searchState = { query: '', caseSensitive: false, wholeWord: false, regex: false, include: '', results: null, busy: false, scope: 'project' };
    this.historyItems = [];
    this.aiThread = [];
    this.aiContext = { selection: true, file: true, skillIds: null, files: new Set() };
    this.structureScopes = { math:ctx.state.settings?.ui?.mathScope || 'file', labels:ctx.state.settings?.ui?.labelsScope || 'file' };
    this.structureGeneration = { math:0, labels:0 };
    this.structureCache = new Map();
    this.mathFilter = 'all';
    this.ready = false;
  }

  init() {
    this.body = $('#sidebarBody');
    this.titleEl = $('#sidebarTitle');
    this.actionsEl = $('#sidebarActions');
    this.body.innerHTML = Object.keys(PANEL_META).map((id) => `<div class="panel" data-panel="${id}"></div>`).join('');
    this.panels = {};
    for (const node of $$('.panel', this.body)) this.panels[node.dataset.panel] = node;

    for (const btn of $$('.act-btn[data-panel]')) {
      btn.addEventListener('click', () => {
        if (this.panel === btn.dataset.panel && !$('#sidebar').classList.contains('collapsed')) ctx.cmd('view.toggleSidebar');
        else this.show(btn.dataset.panel);
      });
    }
    this.buildFilesPanel();
    this.buildSearchPanel();
    this.buildAiPanel();
    this.show(ctx.state.settings?.ui?.sidebarTab || 'files', true);
    this.ready = true;

    ctx.on('doc:parsed', () => this.refreshLive());
    ctx.api.project.onFsChange(debounce(() => { if (['math','labels'].includes(this.panel)) this.refreshLive(); }, 350));
    ctx.on('doc:changed', () => this.refreshFilesDirty());
    ctx.on('project:changed', () => {
      this.expandedRoot = null;
      this.structureCache.clear();
      this.mathFilter = 'all';
      this.structureGeneration.math++; this.structureGeneration.labels++;
      this.refreshActions();
      this.refreshAll(true);
    });
    ctx.on('settings:changed', () => { this.refreshAiStatus(); this.refreshAiContext(); });
    ctx.on('cursor', () => { if (this.panel === 'ai') this.refreshAiContext(); });
    ctx.on('project:changed', () => { this.aiContext.files.clear(); this.refreshAiContext(); });
  }

  show(id, silent = false) {
    if (!this.panels[id]) id = 'files';
    const changed = this.panel !== id;
    this.panel = id;
    for (const [key, node] of Object.entries(this.panels)) node.classList.toggle('active', key === id);
    this.syncActivityButtons();
    const isLiveHistory = id === 'history' && Boolean(ctx.state.overleafLive?.active);
    this.titleEl.textContent = isLiveHistory ? '云端历史' : PANEL_META[id].title;
    this.titleEl.dataset.efLabel = isLiveHistory ? '// OVERLEAF HISTORY' : '// ' + PANEL_META[id].en;
    if (changed && !silent) ctx.api.settings.set('ui.sidebarTab', id);
    if (!silent) {
      const sidebar = $('#sidebar');
      if (sidebar.classList.contains('collapsed')) ctx.cmd('view.toggleSidebar');
    }
    this.refreshActions();
    this.refresh();
  }

  syncActivityButtons() {
    const visible = !$('#sidebar').classList.contains('collapsed');
    for (const btn of $$('.act-btn[data-panel]')) {
      const active = visible && btn.dataset.panel === this.panel;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  refreshActions() {
    const a = this.actionsEl;
    a.innerHTML = '';
    const mk = (iconName, title, onClick) => {
      const b = el('button', { class: 'icon-btn sm', title, 'aria-label': title, html: icon(iconName) });
      b.addEventListener('click', onClick);
      a.appendChild(b);
      return b;
    };
    switch (this.panel) {
      case 'files': {
        const nav = (id, iconName, title, onClick) => { mk(iconName, title, onClick).dataset.nav = id; };
        nav('note', 'square-pen', '新建笔记', () => void this.newNote());
        nav('folder', 'folder-plus', '新建文件夹', () => void this.newFolderInline());
        nav('sort', 'sort', '更改排序方式', (e) => this.openSortMenu(e.currentTarget));
        nav('reveal', 'target', '定位当前文件', () => this.revealActive());
        nav('collapse', 'chevrons-down-up', '全部折叠', () => this.toggleCollapseAll());
        nav('filter', 'search', '筛选文件', () => this.toggleFilter());
        if (ctx.state.overleafLive?.active) mk('upload', '上传文件/图片到 Overleaf', () => this.uploadFile());
        this.syncFileActions();
        break;
      }
      case 'outline':
        mk('refresh', '重新解析', () => { ctx.editor?.doParse(); ctx.app.refreshOutline?.(); });
        break;
      case 'math':
        mk('refresh', '重新解析', () => { this.structureCache.clear(); ctx.editor?.doParse(); this.renderMathPanel(); });
        break;
      case 'labels':
        mk('refresh', '重新解析', () => { this.structureCache.clear(); ctx.editor?.doParse(); this.renderLabels(); });
        break;
      case 'history':
        if (!ctx.state.overleafLive?.active) mk('plus', '为当前文件创建快照', () => this.snapshotNow());
        mk('refresh', '刷新', () => this.refreshHistory());
        break;
      case 'git':
        mk('refresh', '刷新 Git 状态', () => this.refreshGit());
        break;
      case 'ai':
        mk('sliders', 'AI 设置', () => ctx.cmd('settings.open', 'ai'));
        break;
      case 'notes':
        mk('refresh', '重新索引笔记', () => ctx.vault?.refresh());
        break;
      case 'search':
        mk('refresh', '重新搜索', () => this.runSearch());
        break;
      case 'export':
        mk('refresh', '重新检测', () => renderExportPanel(this.panels.export));
        break;
      case 'symbols':
        mk('pencil', '手写查找符号', () => ctx.dialogs.openSymbols('draw'));
        break;
      case 'bookmarks':
        mk('plus', '给当前行加书签 / 取消', () => toggleBookmark());
        mk('trash', '清除全部书签', async () => {
          if (await ctx.dialogs.confirm({ title: '清除全部书签', message: '这个项目的书签都会被清除。', confirmText: '清除', danger: true })) clearBookmarks();
        });
        break;
    }
  }

  refreshAll(force = false) {
    this.refresh(force);
  }

  async refresh(force = false) {
    if (!this.ready) return;
    switch (this.panel) {
      case 'files':
        await this.refreshFiles();
        break;
      case 'outline':
        this.renderOutline();
        break;
      case 'math':
        this.renderMathPanel();
        break;
      case 'labels':
        this.renderLabels();
        break;
      case 'notes':
        ctx.vault?.renderPanel();
        break;
      case 'search':
        this.renderSearch();
        break;
      case 'export':
        await renderExportPanel(this.panels.export);
        break;
      case 'symbols':
        renderSymbolPanel(this.panels.symbols);
        break;
      case 'bookmarks':
        renderBookmarksPanel(this.panels.bookmarks);
        break;
      case 'history':
        await this.refreshHistory();
        break;
      case 'git':
        await this.refreshGit();
        break;
      case 'ai':
        this.renderAi();
        break;
    }
  }

  refreshLive() {
    if (this.panel === 'outline') this.renderOutline();
    else if (this.panel === 'math') this.renderMathPanel();
    else if (this.panel === 'labels') this.renderLabels();
    else if (this.panel === 'notes') ctx.vault?.renderPanel();
    this.refreshFilesDirty();
  }

  /** Cheap per-row sync (no redraw): unsaved dots and which file is highlighted as open. */
  refreshFilesDirty() {
    for (const row of $$('.tree-row[data-type="file"]')) {
      const path = row.dataset.path;
      row.classList.toggle('active', path === ctx.state.activePath);
      const dirty = ctx.state.docs.get(path)?.dirty;
      let dot = row.querySelector('.tree-dirty');
      if (dirty && !dot) row.appendChild(el('span', { class: 'tree-dirty' }));
      else if (!dirty && dot) dot.remove();
    }
    this.renderTabsDirty?.();
  }

  /* ------------------------------------------------------------------ files */
  buildFilesPanel() {
    const p = this.panels.files;
    p.innerHTML = `
      <div class="nav-filter" hidden>
        <div class="search-input-wrap">
          ${icon('search')}
          <input class="input input-sm" id="fileFilter" placeholder="筛选文件…" spellcheck="false" />
        </div>
      </div>
      <div class="tree" id="treeRoot"></div>
      <div class="vault-bar" id="treeFooter"></div>`;
    const filter = $('#fileFilter', p);
    filter.addEventListener(
      'input',
      debounce(() => {
        this.filter = filter.value.trim().toLowerCase();
        this.renderTree();
      }, 120)
    );
    filter.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); this.toggleFilter(false); }
    });
  }

  /** Header buttons reflect state: filter on/off, and collapse vs expand all. */
  syncFileActions() {
    if (this.panel !== 'files') return;
    const filterBtn = this.actionsEl.querySelector('[data-nav="filter"]');
    filterBtn?.classList.toggle('on', !this.panels.files.querySelector('.nav-filter').hidden);
    const collapseBtn = this.actionsEl.querySelector('[data-nav="collapse"]');
    if (collapseBtn) {
      const anyOpen = this.allDirs().some((d) => this.expanded.has(d));
      const label = anyOpen ? '全部折叠' : '全部展开';
      collapseBtn.innerHTML = icon(anyOpen ? 'chevrons-down-up' : 'chevrons-up-down');
      collapseBtn.setAttribute('aria-label', label);
      if (collapseBtn.dataset.tip) collapseBtn.dataset.tip = label;
      else collapseBtn.title = label;
    }
  }

  toggleFilter(force) {
    const p = this.panels.files;
    const box = p.querySelector('.nav-filter');
    const input = p.querySelector('#fileFilter');
    const show = typeof force === 'boolean' ? force : box.hidden;
    box.hidden = !show;
    this.syncFileActions();
    if (show) input.focus();
    else if (this.filter || input.value) {
      input.value = '';
      this.filter = '';
      this.renderTree();
    }
  }

  get sortMode() {
    return this._sortMode || ctx.state.settings?.ui?.fileSort || 'name-asc';
  }

  get showAllFiles() {
    return this._showAllFiles ?? Boolean(ctx.state.settings?.ui?.showAllFiles);
  }

  /** Show everything, or leave out build leftovers and files Folio cannot open (the default). */
  setShowAllFiles(on) {
    this._showAllFiles = Boolean(on);
    ctx.api.settings.set('ui.showAllFiles', this._showAllFiles);
    this.renderTree();
  }

  openSortMenu(anchor) {
    const items = SORT_MODES.map(([id, label]) => ({
      label,
      checked: this.sortMode === id,
      onClick: () => {
        this._sortMode = id;
        ctx.api.settings.set('ui.fileSort', id);
        this.renderTree();
      }
    }));
    items.push({ separator: true }, { label: '显示所有文件', checked: this.showAllFiles, onClick: () => this.setShowAllFiles(!this.showAllFiles) });
    openMenu(anchor, items, { align: 'left', minWidth: 190 });
  }

  /* expanded folders survive restarts, per project folder */
  ensureExpanded() {
    const root = ctx.state.project.root || '';
    if (this.expandedRoot === root) return;
    this.expandedRoot = root;
    this.expanded = new Set();
    if (!root) return;
    try {
      const saved = JSON.parse(localStorage.getItem('folio.tree.expanded:' + root) || '[]');
      for (const p of saved) if (typeof p === 'string' && isInsideDir(p, root)) this.expanded.add(p);
    } catch {}
  }

  saveExpanded() {
    const root = ctx.state.project.root;
    if (!root || this.expandedRoot !== root) return;
    try {
      localStorage.setItem('folio.tree.expanded:' + root, JSON.stringify([...this.expanded].filter((p) => isInsideDir(p, root)).slice(0, 800)));
    } catch {}
  }

  expandDir(dir) {
    this.ensureExpanded();
    if (dir && dir !== ctx.state.project.root) this.expanded.add(dir);
    this.saveExpanded();
  }

  toggleDir(dir) {
    this.ensureExpanded();
    if (this.expanded.has(dir)) this.expanded.delete(dir);
    else this.expanded.add(dir);
    this.saveExpanded();
    this.renderTree();
  }

  allDirs(list = ctx.state.tree || [], out = []) {
    for (const node of list) {
      if (node.type !== 'dir') continue;
      out.push(node.path);
      if (node.children?.length) this.allDirs(node.children, out);
    }
    return out;
  }

  toggleCollapseAll() {
    this.ensureExpanded();
    const dirs = this.allDirs();
    if (dirs.some((d) => this.expanded.has(d))) this.expanded.clear();
    else for (const d of dirs) this.expanded.add(d);
    this.saveExpanded();
    this.renderTree();
  }

  /** Expand every folder above the active file, then scroll it into view. */
  revealActive() {
    const file = ctx.state.activePath;
    const root = ctx.state.project.root;
    if (!file || !isInsideDir(file, root)) {
      toast({ type: 'info', title: '当前文件不在项目中', timeout: 1800 });
      return;
    }
    if (this.filter) this.toggleFilter(false);
    this.ensureExpanded();
    for (let dir = parentDir(file); isInsideDir(dir, root); dir = parentDir(dir)) this.expanded.add(dir);
    this.saveExpanded();
    this.renderTree();
    const row = this.rowFor(file);
    if (!row) return;
    row.scrollIntoView({ block: 'center' });
    row.classList.remove('flash');
    void row.offsetWidth;
    row.classList.add('flash');
  }

  /** Opens the folders above `file`, so its row (and a 主文档 tag on it) can be seen. */
  expandTo(file) {
    const root = ctx.state.project.root;
    if (!file || !isInsideDir(file, root)) return;
    this.ensureExpanded();
    for (let dir = parentDir(file); isInsideDir(dir, root); dir = parentDir(dir)) this.expanded.add(dir);
    this.saveExpanded();
  }

  rowFor(path) {
    return [...this.panels.files.querySelectorAll('#treeRoot .tree-row')].find((r) => r.dataset.path === path) || null;
  }

  /** Folder of the active file when it lives in the project, else the project root. */
  targetFolder() {
    const root = ctx.state.project.root;
    const file = ctx.state.activePath;
    return file && isInsideDir(file, root) ? parentDir(file) : root;
  }

  childrenOf(dir) {
    const root = ctx.state.project.root;
    if (dir === root) return ctx.state.tree || [];
    const find = (list) => {
      for (const node of list || []) {
        if (node.type !== 'dir') continue;
        if (node.path === dir) return node.children || [];
        if (isInsideDir(dir, node.path)) return find(node.children);
      }
      return null;
    };
    return find(ctx.state.tree) || [];
  }

  uniqueChildName(dir, base, ext = '') {
    const taken = new Set(this.childrenOf(dir).map((n) => n.name.toLowerCase()));
    let name = base + ext;
    for (let i = 1; taken.has(name.toLowerCase()); i++) name = `${base} ${i}${ext}`;
    return name;
  }

  /** Obsidian's "new note": an empty 未命名.md next to the current file, opened and ready to rename. */
  async newNote(dir) {
    if (!ctx.state.project.root) return ctx.cmd('project.open');
    const parent = typeof dir === 'string' ? dir : this.targetFolder();
    const name = this.uniqueChildName(parent, '未命名', '.md');
    const res = ctx.state.overleafLive?.active
      ? await ctx.api.overleaf.liveCreateDoc(parent, name)
      : await ctx.api.fs.createFile(parent, name, '');
    if (!res?.ok) return toast({ type: 'error', title: '创建失败', body: res?.error || '' });
    this.expandDir(parent);
    await this.refreshFiles();
    if (!res.path) return;
    await ctx.app.openDocument(res.path);
    this.startInlineRename(res.path, { focusEditor: true });
  }

  async newFolderInline(dir) {
    if (!ctx.state.project.root) return ctx.cmd('project.open');
    const parent = typeof dir === 'string' ? dir : this.targetFolder();
    const name = this.uniqueChildName(parent, '未命名文件夹');
    const res = ctx.state.overleafLive?.active
      ? await ctx.api.overleaf.liveCreateFolder(parent, name)
      : await ctx.api.fs.createDir(parent, name);
    if (!res?.ok) return toast({ type: 'error', title: '创建失败', body: res?.error || '' });
    this.expandDir(parent);
    await this.refreshFiles();
    if (res.path) this.startInlineRename(res.path);
  }

  /** Rename in place: the name turns into a text field; Enter or leaving it saves, Esc cancels. */
  startInlineRename(path, { focusEditor = false } = {}) {
    const row = this.rowFor(path);
    if (!row || this.renaming) return void this.rename(path, row?.dataset.type || 'file');
    const type = row.dataset.type;
    const full = baseName(path);
    const isNote = type === 'file' && /\.md$/i.test(full);
    const nameEl = row.querySelector('.tree-name');
    const input = el('input', { class: 'tree-rename', value: isNote ? full.slice(0, -3) : full, spellcheck: 'false', 'aria-label': '新名称' });
    this.renaming = path;
    row.classList.add('renaming');
    row.draggable = false;
    for (const extra of row.querySelectorAll('.tree-ext, .tree-tag')) extra.hidden = true;
    nameEl.replaceWith(input);
    row.scrollIntoView({ block: 'nearest' });
    input.focus();
    const dot = !isNote && type === 'file' ? full.lastIndexOf('.') : -1;
    if (dot > 0) input.setSelectionRange(0, dot);
    else input.select();
    let done = false;
    const finish = async (commit) => {
      if (done) return;
      done = true;
      let next = input.value.trim();
      if (isNote && next && !/\.md$/i.test(next)) next += '.md';
      this.renaming = null;
      this.renderPending = false;
      if (commit && next && next !== full) {
        if (/[\\/:]/.test(next) || next === '.' || next === '..') toast({ type: 'error', title: '名称无效', body: '名称里不能有 / \\ :' });
        else await this.renameTo(path, type, next);
      }
      this.renderTree();
      if (commit && focusEditor) ctx.editor?.editor?.focus();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); void finish(false); }
    });
    input.addEventListener('blur', () => void finish(true));
    for (const evt of ['click', 'dblclick', 'mousedown', 'contextmenu']) input.addEventListener(evt, (e) => e.stopPropagation());
  }

  /** Keep open tabs pointing at the right files after a file or folder is renamed or moved. */
  remapOpenDocs(from, to) {
    const entries = [...ctx.state.docs.entries()];
    let changed = false;
    const next = entries.map(([p, doc]) => {
      let target = null;
      if (p === from) target = to;
      else if (isInsideDir(p, from)) target = to + p.slice(from.length);
      if (!target) return [p, doc];
      changed = true;
      doc.path = target;
      doc.name = baseName(target);
      if (ctx.state.activePath === p) ctx.state.activePath = target;
      return [target, doc];
    });
    if (!changed) return;
    ctx.state.docs.clear();
    for (const [p, doc] of next) ctx.state.docs.set(p, doc);
    for (const p of [...this.expanded]) {
      if (p === from || isInsideDir(p, from)) {
        this.expanded.delete(p);
        this.expanded.add(to + p.slice(from.length));
      }
    }
    this.saveExpanded();
  }

  async refreshFiles() {
    if (!ctx.state.project.root) {
      this.panels.files.querySelector('#treeRoot').innerHTML = `<div class="empty-hint">尚未打开项目<br/><strong>点击下方按钮选择 LaTeX 项目文件夹</strong><div style="margin-top:12px"><button class="btn btn-sm btn-primary" data-open-project>${icon('folder')} 打开项目</button></div></div>`;
      this.panels.files.querySelector('[data-open-project]')?.addEventListener('click', () => ctx.cmd('project.open'));
      this.renderVaultBar();
      return;
    }
    if (ctx.state.overleafLive?.active) {
      const res = await ctx.api.overleaf.liveState();
      if (res && res.ok && Array.isArray(res.tree)) {
        ctx.state.tree = res.tree;
        if (res.rootFile) ctx.state.project.rootFile = res.rootFile;
      }
      this.renderTree();
      return;
    }
    const res = await ctx.api.project.tree();
    if (res && res.tree) {
      ctx.state.tree = res.tree;
      if (res.info?.rootFile) ctx.state.project.rootFile = res.info.rootFile;
    }
    this.renderTree();
  }

  renderTree() {
    const root = this.panels.files.querySelector('#treeRoot');
    if (!root) return;
    if (!ctx.state.project.root) return;
    // A rename field is open: redraw once it closes so the text being typed isn't thrown away.
    if (this.renaming) { this.renderPending = true; return; }
    this.ensureExpanded();
    // Open documents, the active file and the main document show even when they would be hidden.
    const keep = new Set([...ctx.state.docs.keys(), ctx.state.activePath, ctx.state.project.rootFile].filter(Boolean));
    const { nodes, hidden } = visibleTree(ctx.state.tree || [], { showAll: this.showAllFiles, keep });
    const html = [];
    // A nested row starts just right of its innermost guide line, so hover and selection
    // never cross the guides (as in Obsidian); the guides are drawn back to the left of it.
    const inset = (depth) => (depth ? TREE_BASE + (depth - 1) * TREE_INDENT + 10 : 0);
    const guide = (k, shift) => `<span class="tree-guide" style="left:${TREE_BASE + k * TREE_INDENT + 7 - shift}px"></span>`;
    const walk = (list, depth) => {
      for (const node of sortTreeNodes(list, this.sortMode)) {
        if (this.filter) {
          const matchName = node.name.toLowerCase().includes(this.filter);
          const childMatch = node.children?.some((c) => this.deepMatch(c));
          if (!matchName && !childMatch) continue;
        }
        const isDir = node.type === 'dir';
        const expanded = this.expanded.has(node.path) || (this.filter && isDir);
        const active = !isDir && node.path === ctx.state.activePath;
        const isRoot = !isDir && node.path === (ctx.app.mainDocument?.() || ctx.state.project.rootFile);
        const dirty = ctx.state.docs.get(node.path)?.dirty;
        const label = treeLabel(node);
        const badge = isRoot ? '<span class="tree-tag" title="主文档">主文档</span>' : label.ext ? `<span class="tree-ext">${escapeHtml(label.ext)}</span>` : '';
        html.push(`<div class="tree-row ${isDir ? 'is-dir' : 'is-file'}${active ? ' active' : ''}" data-path="${escapeHtml(node.path)}" data-type="${node.type}" draggable="true" title="${escapeHtml(node.name)}" style="margin-left:${inset(depth)}px;padding-left:${TREE_BASE + depth * TREE_INDENT - inset(depth)}px">${Array.from({ length: depth }, (_, k) => guide(k, inset(depth))).join('')}<span class="twisty">${isDir ? icon(expanded ? 'chevron-down' : 'chevron-right') : ''}</span><span class="tree-name">${escapeHtml(label.name)}</span>${badge}${dirty ? '<span class="tree-dirty"></span>' : ''}</div>`);
        if (isDir && expanded && node.children?.length) walk(node.children, depth + 1);
      }
    };
    walk(nodes, 0);
    if (hidden && !this.filter) {
      html.push(this.showAllFiles
        ? `<button type="button" class="tree-hidden-note" data-toggle-all-files title="不显示编译中间文件和 Folio 打不开的文件">隐藏 ${hidden} 个编译中间文件和其他文件</button>`
        : `<button type="button" class="tree-hidden-note" data-toggle-all-files title="编译中间文件（.aux、.log、.synctex.gz 等）和 Folio 打不开的文件">已隐藏 ${hidden} 个编译中间文件和其他文件 · 显示</button>`);
    }
    root.innerHTML = html.join('') || `<div class="empty-hint">${this.filter ? '没有匹配的文件' : '文件夹是空的'}</div>`;
    root.querySelector('[data-toggle-all-files]')?.addEventListener('click', () => this.setShowAllFiles(!this.showAllFiles));

    for (const row of $$('.tree-row', root)) {
      const path = row.dataset.path;
      const type = row.dataset.type;
      row.addEventListener('click', () => {
        if (type === 'dir') this.toggleDir(path);
        else ctx.app.openDocument(path);
      });
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.fileContextMenu(e, path, type);
      });
      row.addEventListener('dragstart', (e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', path);
        row.classList.add('dragging');
      });
      row.addEventListener('dragend', () => row.classList.remove('dragging'));
      if (type !== 'dir') continue;
      row.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        row.classList.add('drop-target');
      });
      row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('drop-target');
        void this.moveInto(e.dataTransfer.getData('text/plain'), path);
      });
    }
    // Dropping on empty space below the rows moves the item to the project root.
    if (!root.dataset.dropWired) {
      root.dataset.dropWired = '1';
      root.addEventListener('dragover', (e) => {
        if (e.target.closest('.tree-row')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
      });
      root.addEventListener('drop', (e) => {
        if (e.target.closest('.tree-row')) return;
        e.preventDefault();
        void this.moveInto(e.dataTransfer.getData('text/plain'), ctx.state.project.root);
      });
      root.addEventListener('contextmenu', (e) => {
        if (e.target.closest('.tree-row') || !ctx.state.project.root) return;
        e.preventDefault();
        const projectRoot = ctx.state.project.root;
        const items = [
          { label: '新建笔记', icon: 'square-pen', onClick: () => this.newNote(projectRoot) },
          { label: '新建文件（指定文件名）…', icon: 'plus', onClick: () => this.newFile(projectRoot) },
          { label: '新建文件夹', icon: 'folder-plus', onClick: () => this.newFolderInline(projectRoot) },
          { separator: true },
          { label: '刷新文件列表', icon: 'refresh', onClick: () => this.refreshFiles() }
        ];
        if (!ctx.state.overleafLive?.active) items.push({ label: /Mac/i.test(navigator.userAgent) ? '在访达中显示项目' : '在资源管理器中显示项目', icon: 'external', onClick: () => ctx.api.showItemInFolder(projectRoot) });
        openMenu({ getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY, width: 0, height: 0 }), contains: () => false }, items, { align: 'left' });
      });
    }
    this.syncFileActions();
    this.renderVaultBar();
  }

  async moveInto(src, dir) {
    if (!src || !dir || src === dir || parentDir(src) === dir || isInsideDir(dir, src)) return;
    const res = ctx.state.overleafLive?.active
      ? await ctx.api.overleaf.liveMove(src, dir)
      : await ctx.api.fs.moveInto(src, dir);
    if (!res?.ok) return toast({ type: 'error', title: '移动失败', body: res?.error || '' });
    if (res.path) this.remapOpenDocs(src, res.path);
    this.expandDir(dir);
    await this.refreshFiles();
    ctx.emit('tabs:refresh');
    ctx.emit('project:refresh');
    toast({ type: 'success', title: '已移动', body: baseName(src), timeout: 1600 });
  }

  /** Bottom bar: the current project's name opens the project switcher, like Obsidian's vault switcher. */
  renderVaultBar() {
    const bar = this.panels.files.querySelector('#treeFooter');
    if (!bar) return;
    const { root, name } = ctx.state.project;
    const label = root ? name || baseName(root) : '选择项目';
    bar.innerHTML = `<button class="vault-switch" data-vault-switch title="${escapeHtml(root ? `${root}\n点击切换项目` : '打开或切换项目')}">${icon('chevrons-up-down')}<span>${escapeHtml(label)}</span></button>`;
    bar.querySelector('[data-vault-switch]').addEventListener('click', (e) => ctx.vaults?.openMenu(e.currentTarget));
  }

  deepMatch(node) {
    if (node.name.toLowerCase().includes(this.filter)) return true;
    return node.children?.some((c) => this.deepMatch(c)) || false;
  }

  fileContextMenu(e, path, type) {
    const isRoot = path === (ctx.app.mainDocument?.() || ctx.state.project.rootFile);
    const isLive = Boolean(ctx.state.overleafLive?.active);
    const items = [
      { label: type === 'dir' ? '展开' : '打开', icon: 'file', onClick: () => (type === 'dir' ? (this.expandDir(path), this.renderTree()) : ctx.app.openDocument(path)) },
      { separator: true }
    ];
    if (type === 'file') {
      if (/\.(tex|ltx)$/i.test(path)) items.push({ label: '设为主文档', icon: 'target', checked: isRoot, onClick: () => ctx.app.setRootDocument(path) });
      items.push({ label: isLive ? '云端编译' : '编译此文件', icon: 'play', onClick: () => ctx.cmd('build.run', { file: path }) });
      items.push({ label: '复制文件名', icon: 'copy', onClick: () => copyText(baseName(path)) });
    }
    if (type === 'dir') {
      items.push({ label: '新建笔记', icon: 'square-pen', onClick: () => this.newNote(path) });
      items.push({ label: '新建文件（指定文件名）…', icon: 'plus', onClick: () => this.newFile(path) });
      items.push({ label: '新建文件夹', icon: 'folder-plus', onClick: () => this.newFolderInline(path) });
      if (isLive) items.push({ label: '上传文件到此文件夹', icon: 'upload', onClick: () => this.uploadFile(path) });
    }
    items.push({ separator: true });
    items.push({ label: '重命名', icon: 'pencil', onClick: () => this.startInlineRename(path) });
    if (!isLive) items.push({ label: '在资源管理器中显示', icon: 'external', onClick: () => ctx.api.showItemInFolder(path) });
    items.push({ separator: true });
    items.push({ label: '删除', icon: 'trash', danger: true, onClick: () => this.remove(path) });
    openMenu({ getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY, width: 0, height: 0 }), contains: () => false }, items, { align: 'left' });
  }

  async newFile(dir) {
    if (!ctx.state.project.root) return ctx.cmd('project.open');
    const parent = typeof dir === 'string' ? dir : ctx.state.project.root;
    const name = await ctx.dialogs.prompt({ title: '新建文件', label: '文件名（含扩展名）', value: 'untitled.tex', confirmText: '创建' });
    if (!name) return;
    const res = ctx.state.overleafLive?.active
      ? await ctx.api.overleaf.liveCreateDoc(parent, name)
      : await ctx.api.fs.createFile(parent, name, this.defaultContentFor(name));
    if (res.ok) {
      this.expandDir(parent);
      await this.refreshFiles();
      if (res.path) ctx.app.openDocument(res.path);
      toast({ type: 'success', title: '已创建', body: name });
    } else toast({ type: 'error', title: '创建失败', body: res.error });
  }

  async uploadFile(dir) {
    if (!ctx.state.overleafLive?.active) return;
    const parent = typeof dir === 'string' ? dir : ctx.state.project.root;
    const picked = await ctx.api.dialog.openFiles({
      title: '上传文件或图片到 Overleaf',
      filters: [
        { name: '常见学术资源', extensions: ['png', 'jpg', 'jpeg', 'pdf', 'eps', 'svg', 'bib', 'tex', 'sty', 'cls', 'csv', 'txt'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    });
    if (!picked?.ok || !picked.paths?.length) return;
    let uploaded = 0;
    for (const localPath of picked.paths) {
      const res = await ctx.api.overleaf.liveUploadFile(parent, localPath);
      if (res?.ok) uploaded++;
      else toast({ type: 'error', title: '上传失败', body: `${baseName(localPath)}: ${res?.error || ''}` });
    }
    if (uploaded > 0) {
      this.expandDir(parent);
      await this.refreshFiles();
      toast({ type: 'success', title: '上传成功', body: `已上传 ${uploaded} 个文件到 Overleaf` });
    }
  }

  defaultContentFor(name) {
    const ext = extOf(name);
    if (ext === 'tex') {
      const cls = ctx.state.settings?.files?.defaultDocClass || 'ctexart';
      return `\\documentclass[11pt]{${cls}}\n\\usepackage{amsmath,amssymb}\n\\usepackage{graphicx}\n\\usepackage{hyperref}\n\n\\begin{document}\n\n\\end{document}\n`;
    }
    if (ext === 'bib') return '@article{key2026,\n  title   = {Title},\n  author  = {Author, A.},\n  journal = {Journal},\n  year    = {2026}\n}\n';
    if (ext === 'md') return `# 新文档\n\n`;
    return '';
  }

  async rename(path, type) {
    const name = await ctx.dialogs.prompt({ title: '重命名', label: '新名称', value: baseName(path), confirmText: '重命名' });
    if (!name || name === baseName(path)) return;
    await this.renameTo(path, type, name);
  }

  async renameTo(path, type, name) {
    const res = ctx.state.overleafLive?.active
      ? await ctx.api.overleaf.liveRename(path, name)
      : await ctx.api.fs.rename(path, name);
    if (!res?.ok) {
      toast({ type: 'error', title: '重命名失败', body: res?.error || '' });
      return false;
    }
    if (res.path) this.remapOpenDocs(path, res.path);
    await this.refreshFiles();
    ctx.emit('tabs:refresh');
    return true;
  }

  async remove(path) {
    if (ctx.state.overleafLive?.active) {
      const ok = await ctx.dialogs.confirm({
        title: '删除 Overleaf 云端文件',
        message: `确认从 Overleaf 项目中删除「${baseName(path)}」？此操作会立即同步给所有协作者。`,
        confirmText: '删除',
        danger: true
      });
      if (!ok) return;
    }
    const res = ctx.state.overleafLive?.active
      ? await ctx.api.overleaf.liveDelete(path)
      : await ctx.api.fs.delete(path);
    if (res.ok) {
      if (ctx.state.activePath === path) ctx.cmd('doc.close', path);
      await this.refreshFiles();
      toast({ type: 'success', title: '已删除', body: baseName(path) });
    } else {
      toast({ type: 'error', title: '删除失败', body: res.error || '' });
    }
  }

  async snapshotNow() {
    const path = ctx.state.activePath;
    if (!path) return;
    const doc = ctx.state.docs.get(path);
    if (!doc) return;
    const res = await ctx.api.history.snapshot(path, doc.model.getValue(), 'manual');
    toast(res.ok ? { type: 'success', title: '已创建本地快照' } : { type: 'warn', title: '内容未变化，未创建快照' });
    this.refreshHistory();
  }

  /* ---------------------------------------------------------------- outline */
  renderOutline() {
    const panel = this.panels.outline;
    const rootNorm = String(ctx.state.project?.root || '').replace(/\\/g, '/').toLowerCase();
    const project = (ctx.state.projectOutline || []).filter((item) => {
      if (!rootNorm) return true;
      const fileNorm = String(item.file || '').replace(/\\/g, '/').toLowerCase();
      return fileNorm === rootNorm || fileNorm.startsWith(rootNorm + '/');
    });
    const parsed = ctx.state.parsed;
    const activeText = !project.length && ctx.editor?.model && /\.(tex|ltx)$/i.test(ctx.state.activePath || '') ? ctx.editor.model.getValue() : '';
    const fallback = parsed ? [...parsed.outline, ...todosIn(activeText).map((t) => ({ ...t, level: 3 }))].sort((a, b) => a.line - b.line) : [];
    if (!project.length && !fallback.length) {
      panel.innerHTML = `<div class="empty-hint">${icon('outline')}<br/>项目中暂无章节结构<br/><span class="muted">支持 part / chapter / section / subsection，以及 % TODO 和 \\todo{}</span></div>`;
      return;
    }
    const all = project.length ? project : fallback;
    const todoCount = all.filter((item) => item.todo).length;
    if (!todoCount) this.outlineTodosOnly = false;
    const activeFile = ctx.state.activePath;
    const activeLine = ctx.editor?.lastCursor?.line || 1;
    const groups = [];
    if (project.length) {
      for (const item of project) {
        let last = groups.at(-1);
        if (!last || last[0] !== item.rel) groups.push([item.rel, { file: item.file, items: [] }]);
        groups.at(-1)[1].items.push(item);
      }
    } else {
      groups.push([baseName(activeFile), { file: activeFile, items: fallback }]);
    }
    const only = this.outlineTodosOnly;
    let html = todoCount ? `<div class="outline-todo-bar"><button type="button" class="outline-todo-toggle ${only ? 'on' : ''}" aria-pressed="${only}" title="${only ? '显示完整大纲' : '只看待办'}">${icon('check')}<span>待办</span><b>${todoCount}</b></button></div>` : '';
    html += '<div class="outline-list project-outline">';
    for (const [rel, group] of groups) {
      const isActiveFile = group.file === activeFile;
      const items = only ? group.items.filter((item) => item.todo) : group.items;
      if (!items.length) continue;
      html += `<div class="outline-file ${isActiveFile ? 'active-file' : ''}">${icon('file')}<span>${escapeHtml(rel)}</span></div>`;
      for (const item of items) {
        const active = !item.todo && isActiveFile && item.line <= activeLine && item.line >= activeLine - 80;
        const level = only ? 1 : Math.min(4, item.level);
        html += item.todo
          ? `<div class="outline-row outline-todo lvl-${level}" data-file="${escapeHtml(group.file)}" data-line="${item.line}" title="${escapeHtml(item.tag + '：' + item.title)}">
          <span class="o-idx">${item.line}</span><span class="o-tag">${escapeHtml(item.tag)}</span><span class="o-title">${escapeHtml(item.title)}</span>
        </div>`
          : `<div class="outline-row lvl-${level} ${active ? 'active' : ''}" data-file="${escapeHtml(group.file)}" data-line="${item.line}">
          <span class="o-idx">${item.line}</span><span class="o-dot"></span><span class="o-title">${escapeHtml(item.title)}</span>
        </div>`;
      }
    }
    html += '</div>';
    panel.innerHTML = html;
    panel.querySelector('.outline-todo-toggle')?.addEventListener('click', () => { this.outlineTodosOnly = !this.outlineTodosOnly; this.renderOutline(); });
    for (const row of $$('.outline-row', panel)) {
      row.addEventListener('click', () => ctx.cmd('editor.goto', { file: row.dataset.file, line: Number(row.dataset.line), flash: true }));
    }
    this.bindOutlineEditing(panel);
  }

  /** Headings of .tex files can be dragged to another place in the same file, and promoted or demoted from a menu. */
  bindOutlineEditing(panel) {
    const marks = ['drop-before', 'drop-after'];
    const clear = () => { for (const r of $$('.outline-row.drop-before, .outline-row.drop-after', panel)) r.classList.remove(...marks); };
    for (const row of $$('.outline-row:not(.outline-todo)', panel)) {
      const file = row.dataset.file;
      const line = Number(row.dataset.line);
      if (!/\.(tex|ltx)$/i.test(file || '')) continue;
      row.draggable = true;
      row.addEventListener('dragstart', (e) => {
        this.outlineDrag = { file, line };
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', row.querySelector('.o-title')?.textContent || '');
        row.classList.add('dragging');
      });
      row.addEventListener('dragend', () => { row.classList.remove('dragging'); this.outlineDrag = null; clear(); });
      row.addEventListener('dragover', (e) => {
        const d = this.outlineDrag;
        if (!d || d.file !== file || d.line === line) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const rect = row.getBoundingClientRect();
        const after = e.clientY > rect.top + rect.height / 2;
        clear();
        row.classList.add(after ? 'drop-after' : 'drop-before');
      });
      row.addEventListener('drop', (e) => {
        const d = this.outlineDrag;
        if (!d || d.file !== file) return;
        e.preventDefault();
        const after = row.classList.contains('drop-after');
        clear();
        this.outlineDrag = null;
        // The line under a row is where the next heading starts, so dropping there goes before it.
        const rows = $$('.outline-row:not(.outline-todo)', panel).filter((r) => r.dataset.file === file);
        const next = after ? rows[rows.indexOf(row) + 1] : null;
        if (next) void moveSection(file, d.line, Number(next.dataset.line), false);
        else void moveSection(file, d.line, line, after);
      });
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        openMenu(row, [
          { label: '升一级（连同子节）', icon: 'arrow-up', onClick: () => shiftSectionAt(file, line, -1) },
          { label: '降一级（连同子节）', icon: 'arrow-down', onClick: () => shiftSectionAt(file, line, 1) },
          { separator: true },
          { label: '选中整节', icon: 'select-all', onClick: () => selectSectionAt(file, line) }
        ]);
      });
    }
  }

  /* ------------------------------------------------------ scoped structures */
  structureView(type) {
    const panel=this.panels[type],scope=this.structureScopes[type],scroll=panel.dataset.structureScope===scope?this.body.scrollTop:0;
    const active=scope==='file'?ctx.state.activePath:'';
    const reuse=panel.dataset.structureScope===scope && panel.dataset.structureRoot===ctx.state.project.root && panel.dataset.structureActive===active && panel.querySelector('.structure-content');
    panel.dataset.structureScope=scope;panel.dataset.structureRoot=ctx.state.project.root;panel.dataset.structureActive=active;
    if(!reuse)panel.innerHTML=`<div class="structure-tabs" role="tablist" aria-label="${type==='math'?'数学环境':'标签引用'}范围">
      ${[['file','本文件'],['project','整个项目']].map(([id,label])=>`<button type="button" role="tab" data-structure-panel="${type}" data-structure-scope="${id}" aria-selected="${scope===id}" class="${scope===id?'active':''}">${label}</button>`).join('')}</div><div class="structure-content"><div class="empty-hint">正在解析${scope==='file'?'当前文件':'整个项目'}…</div></div>`;
    for(const button of panel.querySelectorAll('[data-structure-scope]'))button.onclick=()=>{
      this.structureScopes[type]=button.dataset.structureScope;
      ctx.api.settings.set(`ui.${type}Scope`,button.dataset.structureScope);
      if(type==='math')this.renderMathPanel();else this.renderLabels();
    };
    return {panel,scope,scroll,content:panel.querySelector('.structure-content'),generation:++this.structureGeneration[type],root:ctx.state.project.root};
  }

  async structureData() {
    return readStructureDocuments({root:ctx.state.project.root,rootFile:ctx.state.project.rootFile,activePath:ctx.state.activePath,assets:ctx.state.assets.tex,outline:ctx.state.projectOutline,docs:ctx.state.docs,readFile:file=>ctx.api.fs.read(file),parseCache:this.structureCache});
  }

  structureSource(item, scope) {
    return scope==='project'?`<span class="structure-source" title="${escapeHtml(item.file)}">${escapeHtml(item.rel || baseName(item.file))}</span>`:'';
  }

  bindStructureLocations(content) {
    for(const item of content.querySelectorAll('[data-source-file]'))item.onclick=()=>ctx.cmd('editor.goto',{file:item.dataset.sourceFile,line:Number(item.dataset.line),flash:true});
    for(const item of content.querySelectorAll('[data-cite]'))item.onclick=()=>ctx.cmd('insert.cite',item.dataset.cite);
  }

  async renderMathPanel() {
    const view=this.structureView('math');
    try {
      const {documents,errors}=await this.structureData();
      if(view.generation!==this.structureGeneration.math || view.root!==ctx.state.project.root)return;
      const index=buildStructureIndex(documents),items=index.math.filter(item=>view.scope==='project'||sameSource(item.file,ctx.state.activePath));
      const catKey = (item) => String(item.env || '').replace(/\*$/, '');
      const catStats = new Map();
      for (const item of items) {
        const key = catKey(item);
        const cur = catStats.get(key) || { key, count: 0, theorem: Boolean(item.theorem) };
        cur.count++;
        if (item.theorem) cur.theorem = true;
        catStats.set(key, cur);
      }
      const categories = [...catStats.values()].sort((a, b) => Number(b.theorem) - Number(a.theorem) || b.count - a.count || a.key.localeCompare(b.key));
      if (this.mathFilter !== 'all' && !catStats.has(this.mathFilter)) this.mathFilter = 'all';
      const filtered = this.mathFilter === 'all' ? items : items.filter((item) => catKey(item) === this.mathFilter);
      const filterBar = categories.length > 0
        ? `<div class="math-env-filters" role="group" aria-label="按数学环境类别筛选">
            <button type="button" class="math-filter-chip ${this.mathFilter === 'all' ? 'active' : ''}" data-math-filter="all">全部<span>${items.length}</span></button>
            ${categories.map((c) => `<button type="button" class="math-filter-chip ${this.mathFilter === c.key ? 'active' : ''}" data-math-filter="${escapeHtml(c.key)}">${escapeHtml(c.key)}<span>${c.count}</span></button>`).join('')}
          </div>`
        : '';
      const group=(title,list)=>!list.length?'':`<div class="section-label">${title} · ${list.length}</div><div class="math-env-list">${list.map(item=>`<div class="math-env" data-source-file="${escapeHtml(item.file)}" data-file="${escapeHtml(item.file)}" data-line="${item.line}" data-end="${item.endLine||item.line}">
        <div class="math-env-head"><span class="math-env-kind">${escapeHtml(item.env)}</span><span class="badge">${(item.endLine||item.line)-item.line+1} 行</span><span class="math-env-line">L${item.line}</span></div>
        ${this.structureSource(item,view.scope)}${item.caption?`<div class="math-env-title">${escapeHtml(item.caption)}</div>`:''}<div class="math-env-snippet">${escapeHtml(item.body.slice(0,100)||'（空环境）')}</div></div>`).join('')}</div>`;
      view.content.innerHTML=(errors.length?`<div class="structure-warning">${errors.length} 个项目文件无法读取，结果可能不完整</div>`:'')+filterBar+group('定理类',filtered.filter(item=>item.theorem))+group('公式类',filtered.filter(item=>!item.theorem))+(filtered.length?'':`<div class="empty-hint">${icon('sigma')}<br/>${view.scope==='file'?'本文件':'项目中'}暂无数学环境</div>`);
      for (const chip of view.content.querySelectorAll('[data-math-filter]')) {
        chip.onclick = () => {
          this.mathFilter = chip.dataset.mathFilter || 'all';
          this.renderMathPanel();
        };
      }
      this.bindStructureLocations(view.content);if(this.panel==='math')this.body.scrollTop=view.scroll;
    }catch(error){if(view.generation===this.structureGeneration.math)view.content.innerHTML=`<div class="empty-hint">${escapeHtml(error.message)}</div>`;}
  }

  async renderLabels() {
    const view=this.structureView('labels');
    try {
      const {documents,errors}=await this.structureData();
      if(view.generation!==this.structureGeneration.labels || view.root!==ctx.state.project.root)return;
      const all=buildStructureIndex(documents),visible=items=>items.filter(item=>view.scope==='project'||sameSource(item.file,ctx.state.activePath));
      const labels=visible(all.labels),refs=visible(all.refs),cites=visible(all.cites),labelNames=new Set(all.labels.map(item=>item.name)),refNames=new Set(all.refs.map(item=>item.name));
      const cited=new Set(cites.map(item=>item.key)),projectCited=new Set(all.cites.map(item=>item.key)),bibKeys=new Set((ctx.state.bibEntries||[]).map(item=>item.key));
      // A current-file reference can point to another file. Validate against the project.
      const orphan=errors.length?[]:labels.filter(item=>!refNames.has(item.name)),broken=errors.length?[]:refs.filter(item=>!labelNames.has(item.name));
      const missingCites=[...cited].filter(key=>bibKeys.size&&!bibKeys.has(key)),unusedCites=errors.length?[]:[...bibKeys].filter(key=>!projectCited.has(key));
      const row=(item,type='label')=>`<div class="label-row" data-source-file="${escapeHtml(item.file)}" data-file="${escapeHtml(item.file)}" data-line="${item.line}" ${item.name?`data-name="${escapeHtml(item.name)}"`:''}><span class="l-dot ${type==='broken'?'broken':type==='orphan'?'unused':''}"></span><div class="structure-label"><span class="l-name">${escapeHtml(item.name||item.key)}</span>${this.structureSource(item,view.scope)}</div>${item.env?`<span class="chip">${escapeHtml(item.env)}</span>`:item.cmd?`<span class="chip">\\${escapeHtml(item.cmd)}</span>`:''}<span class="l-line">L${item.line}</span></div>`;
      const group=(title,items,type)=>items.length?`<div class="section-label">${title} · ${items.length}</div><div class="label-group">${items.map(item=>row(item,type)).join('')}</div>`:'';
      const bibGroup=(title,items)=>items.length?`<div class="section-label">${title} · ${items.length}</div><div class="label-group">${items.map(key=>`<div class="label-row" data-cite="${escapeHtml(key)}"><span class="l-name">${escapeHtml(key)}</span><span class="l-line">BibTeX</span></div>`).join('')}</div>`:'';
      view.content.innerHTML=`${errors.length?`<div class="structure-warning">${errors.length} 个文件无法读取，已暂停未定义引用判断</div>`:''}<div class="label-summary">
        <div class="label-stat"><div class="n">${labels.length}</div><div class="k">标签</div></div><div class="label-stat"><div class="n">${refs.length}</div><div class="k">引用</div></div><div class="label-stat"><div class="n">${cites.length}</div><div class="k">文献引用</div></div></div>
        ${group('全部标签',labels)||'<div class="empty-hint">暂无标签</div>'}${group('全部引用',refs)}${group('文献引用位置',cites)}${group('未定义的引用',broken,'broken')}${group('孤立标签（项目中未被引用）',orphan,'orphan')}${bibGroup('文献库中缺失的引用',missingCites)}${bibGroup('项目未引用的文献条目',unusedCites)}`;
      this.bindStructureLocations(view.content);if(this.panel==='labels')this.body.scrollTop=view.scroll;
    }catch(error){if(view.generation===this.structureGeneration.labels)view.content.innerHTML=`<div class="empty-hint">${escapeHtml(error.message)}</div>`;}
  }

  /* ----------------------------------------------------------------- search */
  buildSearchPanel() {
    const p = this.panels.search;
    p.innerHTML = `
      <div class="search-form">
        <div class="search-input-wrap">
          ${icon('search')}
          <input class="input" id="searchQuery" placeholder="搜索项目中的文本…" spellcheck="false" />
        </div>
        <div class="search-opts">
          <button class="opt-toggle" data-opt="caseSensitive" title="区分大小写">Aa</button>
          <button class="opt-toggle" data-opt="wholeWord" title="整词匹配">W</button>
          <button class="opt-toggle" data-opt="regex" title="正则表达式">.*</button>
          <button class="opt-toggle" data-opt="include" title="包含的文件（逗号分隔，如 *.tex,*.bib）">*.tex</button>
          <span class="search-scope">整个项目</span>
        </div>
        <div class="search-replace-row">
          <input class="input input-sm" id="searchReplace" placeholder="替换为…" spellcheck="false" />
          <button class="btn btn-sm" id="searchReplaceBtn">全部替换</button>
        </div>
        <div class="search-include hidden">
          <input class="input input-sm" id="searchInclude" placeholder="*.tex, sections/**" />
        </div>
      </div>
      <div class="search-results" id="searchResults">
        <div class="empty-hint">输入关键词后按 Enter 搜索<br/><span class="muted">支持正则、跨文件、整词匹配</span></div>
      </div>`;
    const input = $('#searchQuery', p);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.runSearch();
    });
    input.addEventListener('input', debounce(() => {
      if (input.value.length >= 2) this.runSearch();
    }, 420));
    for (const btn of $$('.opt-toggle', p)) {
      btn.addEventListener('click', () => {
        const opt = btn.dataset.opt;
        if (opt === 'include') {
          const wrap = p.querySelector('.search-include');
          wrap.classList.toggle('hidden');
          btn.classList.toggle('on', !wrap.classList.contains('hidden'));
          if (!wrap.classList.contains('hidden')) p.querySelector('#searchInclude').focus();
          return;
        }
        this.searchState[opt] = !this.searchState[opt];
        btn.classList.toggle('on', this.searchState[opt]);
        this.runSearch();
      });
    }
    p.querySelector('#searchInclude').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        this.searchState.include = e.target.value.trim();
        this.runSearch();
      }
    });
    p.querySelector('#searchReplaceBtn').addEventListener('click', () => this.runReplaceAll());
  }

  async runReplaceAll() {
    const panel = this.panels.search;
    const query = panel.querySelector('#searchQuery').value;
    const replacement = panel.querySelector('#searchReplace').value;
    if (!query) return toast({ type: 'warn', title: '请先填写查找内容' });
    if (!ctx.state.project.root) return toast({ type: 'warn', title: '请先打开项目' });
    if ([...ctx.state.docs.values()].some(doc => doc.dirty)) return toast({ type: 'warn', title: '请先保存所有修改，再替换项目内容' });
    if (!window.confirm('将在整个项目中把 “' + query + '” 替换为 “' + replacement + '”，是否继续？')) return;
    const res = await ctx.api.search.replace({
      query,
      replacement,
      regex: this.searchState.regex,
      caseSensitive: this.searchState.caseSensitive,
      wholeWord: this.searchState.wholeWord,
      include: panel.querySelector('#searchInclude').value.trim()
    });
    if (!res.ok) return toast({ type: 'error', title: '替换失败', body: res.error || '' });
    await ctx.app.reloadOpenDocuments();
    toast({ type: 'success', title: '替换完成', body: `${res.replacements} 处 · ${res.files} 个文件` });
    this.runSearch();
  }

  async runSearch() {
    const q = this.panels.search.querySelector('#searchQuery').value;
    this.searchState.query = q;
    const request = this.searchRequest = (this.searchRequest || 0) + 1;
    const root = ctx.state.project.root;
    this.searchState.include = this.panels.search.querySelector('#searchInclude').value.trim();
    if (!q) { this.searchState.busy = false; this.searchState.results = null; this.panels.search.querySelector('#searchResults').innerHTML = ''; return; }
    if (!ctx.state.project.root) {
      toast({ type: 'warn', title: '请先打开项目' });
      return;
    }
    this.searchState.busy = true;
    this.renderSearch();
    const searchPayload = {
      query: q,
      regex: this.searchState.regex,
      caseSensitive: this.searchState.caseSensitive,
      wholeWord: this.searchState.wholeWord,
      include: this.searchState.include
    };
    const res = ctx.state.overleafLive?.active
      ? await ctx.api.overleaf.liveSearch(searchPayload)
      : await ctx.api.search.project(searchPayload);
    if (request !== this.searchRequest || root !== ctx.state.project.root) return;
    this.searchState.busy = false;
    this.searchState.results = res;
    this.renderSearch();
  }

  renderSearch() {
    const panel = this.panels.search;
    if (!panel) return;
    const box = panel.querySelector('#searchResults');
    if (!box) return;
    const st = this.searchState;
    if (st.busy) {
      box.innerHTML = `<div class="empty-hint">${icon('loader')} 搜索中…</div>`;
      return;
    }
    if (!st.results) return;
    if (!st.results.ok) {
      box.innerHTML = `<div class="empty-hint danger-text">${escapeHtml(st.results.error || '搜索失败')}</div>`;
      return;
    }
    const matches = st.results.matches || [];
    if (!matches.length) {
      box.innerHTML = `<div class="empty-hint">未找到 “<strong>${escapeHtml(st.query)}</strong>”</div>`;
      return;
    }
    const byFile = new Map();
    for (const m of matches) {
      if (!byFile.has(m.rel)) byFile.set(m.rel, []);
      byFile.get(m.rel).push(m);
    }
    const q = st.query;
    const highlight = (text) => {
      try {
        const re = st.regex ? new RegExp(q, st.caseSensitive ? 'g' : 'gi') : new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), st.caseSensitive ? 'g' : 'gi');
        let html = '', offset = 0;
        for (const match of text.matchAll(re)) {
          html += escapeHtml(text.slice(offset, match.index)) + '<mark>' + escapeHtml(match[0]) + '</mark>';
          offset = match.index + match[0].length;
        }
        return html + escapeHtml(text.slice(offset));
      } catch {
        return escapeHtml(text);
      }
    };
    let html = `<div class="section-label">${matches.length} 个匹配 · ${byFile.size} 个文件</div>`;
    for (const [file, hits] of byFile) {
      html += `<div class="search-file"><div class="search-file-head" data-file="${escapeHtml(file)}">${icon(fileIcon(extOf(file)))}<span>${escapeHtml(file)}</span><span class="badge s-count">${hits.length}</span></div>`;
      for (const hit of hits.slice(0, 40)) {
        html += `<div class="search-hit" data-file="${escapeHtml(hit.file)}" data-line="${hit.line}" data-col="${hit.col}">
          <span class="s-line">${hit.line}</span>
          <span class="s-text">${highlight(hit.text.trim().slice(0, 160))}</span>
        </div>`;
      }
      html += '</div>';
    }
    if (st.results.truncated) html += `<div class="empty-hint">结果过多，仅显示前 ${matches.length} 条</div>`;
    box.innerHTML = html;
    for (const hit of $$('.search-hit', box)) {
      hit.addEventListener('click', () => {
        ctx.cmd('editor.goto', { file: hit.dataset.file, line: Number(hit.dataset.line), column: Number(hit.dataset.col), flash: true });
      });
    }
    for (const head of $$('.search-file-head', box)) {
      head.addEventListener('click', () => ctx.app.openDocument(head.dataset.file));
    }
  }

  /* ---------------------------------------------------------------- history */
  async refreshHistory(opts = {}) {
    const panel = this.panels.history;
    if (!ctx.state.project.root) {
      panel.innerHTML = `<div class="empty-hint">打开项目后开始记录本地快照</div>`;
      return;
    }
    if (ctx.state.overleafLive?.active) {
      return this.refreshOverleafHistory(opts);
    }
    const res = await ctx.api.history.list();
    this.historyItems = res.items || [];
    if (!this.historyItems.length) {
      panel.innerHTML = `<div class="empty-hint">${icon('history')}<br/>暂无快照<br/><span class="muted">保存或编译成功后会自动记录</span></div>`;
      return;
    }
    const groups = new Map();
    for (const item of this.historyItems) {
      const d = new Date(item.at);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    const reasonLabel = { build: '编译通过快照', save: '保存快照', manual: '手动快照', 'before-restore': '恢复前快照' };
    let html = '<div class="history-list">';
    for (const [day, items] of groups) {
      const today = new Date().toISOString().slice(0, 10) === day;
      html += `<div class="history-day">${today ? '今天' : day}</div>`;
      for (const item of items) {
        html += `<div class="history-row" data-id="${item.id}">
          <span class="h-time">${timeOfDay(item.at)}</span>
          <span class="h-reason">${escapeHtml(reasonLabel[item.reason] || item.reason)}</span>
          <span class="h-file">${escapeHtml(item.file)}</span>
          <span class="row-actions">
            <button class="icon-btn" data-act="diff" title="对比差异">${icon('diff')}</button>
            <button class="icon-btn" data-act="restore" title="恢复此快照">${icon('history')}</button>
          </span>
        </div>`;
      }
    }
    html += '</div>';
    panel.innerHTML = html;
    for (const row of $$('.history-row', panel)) {
      const item = this.historyItems.find((i) => i.id === row.dataset.id);
      row.addEventListener('click', (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'diff') this.diffSnapshot(item);
        else if (act === 'restore') this.restoreSnapshot(item);
        else this.diffSnapshot(item);
      });
    }
  }

  async refreshOverleafHistory({ before = null, append = false } = {}) {
    const panel = this.panels.history;
    if (!append) {
      this._olHistoryUpdates = [];
      panel.innerHTML = `<div class="empty-hint">${icon('loader')} 读取 Overleaf 修改历史…</div>`;
    }
    const res = await ctx.api.overleaf.liveFetchHistory(before ? { before } : {});
    if (!res?.ok) {
      panel.innerHTML = `<div class="empty-hint danger-text">无法读取 Overleaf 历史<br/><span class="muted">${escapeHtml(res?.error || '')}</span></div>`;
      return;
    }
    const incoming = Array.isArray(res.updates) ? res.updates : [];
    this._olHistoryUpdates = append ? [...(this._olHistoryUpdates || []), ...incoming] : incoming;
    if (!this._olHistoryUpdates.length) {
      panel.innerHTML = `<div class="empty-hint">${icon('history')}<br/>暂无云端修改记录</div>`;
      return;
    }
    const groups = new Map();
    for (const item of this._olHistoryUpdates) {
      const d = new Date(item.endTs || Date.now());
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    let html = '<div class="history-list">';
    let idx = 0;
    for (const [day, items] of groups) {
      const today = new Date().toISOString().slice(0, 10) === day;
      html += `<div class="history-day">${today ? '今天' : day}</div>`;
      for (const item of items) {
        const who = item.users?.length ? item.users.join('、') : '协作者';
        const filesText = item.pathnames?.length ? item.pathnames.slice(0, 3).join(', ') + (item.pathnames.length > 3 ? ` 等 ${item.pathnames.length} 个文件` : '') : `v${item.fromV} → v${item.toV}`;
        const labelBadges = (item.labels || []).map((l) => `<span class="ol-history-label">${escapeHtml(l.comment || '标签')}</span>`).join('');
        html += `<div class="history-row" data-ol-idx="${idx}" title="点击查看修改差异">
          <span class="h-time">${timeOfDay(item.endTs || Date.now())}</span>
          <span class="h-reason">${escapeHtml(who)}${labelBadges}</span>
          <span class="h-file">${escapeHtml(filesText)}</span>
        </div>`;
        idx++;
      }
    }
    if (res.nextBeforeTimestamp) {
      html += `<div style="padding:10px;text-align:center"><button class="btn btn-sm btn-outline" data-ol-more>加载更早记录</button></div>`;
    }
    if (res.freeHistoryLimitHit) {
      html += `<div class="empty-hint" style="padding:8px 12px"><span class="muted">当前 Overleaf 账号已触及免费版历史时间窗口限制</span></div>`;
    }
    html += '</div>';
    panel.innerHTML = html;

    for (const row of $$('[data-ol-idx]', panel)) {
      const item = this._olHistoryUpdates[Number(row.dataset.olIdx)];
      row.addEventListener('click', () => this.openOverleafHistoryDiff(item));
    }
    panel.querySelector('[data-ol-more]')?.addEventListener('click', () => {
      void this.refreshOverleafHistory({ before: res.nextBeforeTimestamp, append: true });
    });
  }

  async openOverleafHistoryDiff(item) {
    if (!item?.pathnames?.length) return toast({ type: 'info', title: '该记录无文本文件变更' });
    const targetFile = item.pathnames[0];
    const res = await ctx.api.overleaf.liveFetchHistoryDiff({
      pathname: targetFile,
      from: item.fromV,
      to: item.toV
    });
    if (!res?.ok) return toast({ type: 'error', title: '读取云端差异失败', body: res?.error || '' });
    ctx.dialogs.showDiff({
      title: `Overleaf 历史 · ${targetFile}`,
      subtitle: `${item.users?.join('、') || '协作者'} · ${timeAgo(item.endTs || Date.now())}（v${item.fromV} → v${item.toV}）`,
      left: res.beforeText || '',
      right: res.afterText || '',
      leftLabel: `修改前 (v${item.fromV})`,
      rightLabel: `修改后 (v${item.toV})`
    });
  }

  async diffSnapshot(item) {
    const snap = await ctx.api.history.read(item.id);
    if (!snap.ok) return toast({ type: 'error', title: '读取快照失败', body: snap.error });
    const full = joinPath(ctx.state.project.root, item.file);
    const cur = await ctx.api.fs.read(full);
    ctx.dialogs.showDiff({
      title: `快照对比 · ${item.file}`,
      subtitle: `${timeAgo(item.at)} · ${item.reason}`,
      left: snap.content,
      right: cur.ok ? cur.text : '',
      leftLabel: '历史快照',
      rightLabel: '当前内容',
      onRestore: () => this.restoreSnapshot(item)
    });
  }

  async restoreSnapshot(item) {
    const res = await ctx.api.history.restore(item.id);
    if (!res.ok) return toast({ type: 'error', title: '恢复失败', body: res.error });
    toast({ type: 'success', title: '已恢复到历史快照', body: item.file });
    ctx.cmd('doc.reload', res.file);
    this.refreshHistory();
  }

  /* -------------------------------------------------------------------- git */
  async refreshGit() {
    const panel = this.panels.git;
    if (!ctx.state.project.root) {
      panel.innerHTML = `<div class="empty-hint">打开项目后使用 Git 版本控制</div>`;
      return;
    }
    if (ctx.state.overleafLive?.active) {
      panel.innerHTML = `<div class="empty-hint">${icon('git')}<br/><strong>Overleaf 实时模式不使用本地 Git</strong><br/><span class="muted">请使用「云端历史」查看版本时间线；如需本机 Git 版本控制，可在 Overleaf 窗口中选择「离线副本」。</span></div>`;
      return;
    }
    panel.innerHTML = `<div class="empty-hint">${icon('loader')} 读取 Git 状态…</div>`;
    const st = await ctx.api.git.status();
    ctx.state.gitStatus = st;
    this.renderGitStatus(st);
  }

  renderGitStatus(st) {
    const panel = this.panels.git;
    if (!st || st.available === false) {
      panel.innerHTML = `<div class="empty-hint">${icon('git')}<br/><strong>未检测到 Git</strong><br/><span class="muted">安装 Git for Windows 后重启 Folio 即可使用版本控制面板</span><div style="margin-top:12px"><button class="btn btn-sm" data-ext="https://git-scm.com/download/win">下载 Git for Windows</button></div></div>`;
      panel.querySelector('[data-ext]')?.addEventListener('click', (e) => ctx.api.openExternal(e.target.dataset.ext));
      return;
    }
    if (st.repo === false) {
      panel.innerHTML = `<div class="empty-hint">${icon('git')}<br/>当前项目还不是 Git 仓库<br/><div style="margin-top:12px"><button class="btn btn-sm btn-primary" data-init>${icon('git')} 初始化仓库</button></div></div>`;
      panel.querySelector('[data-init]')?.addEventListener('click', async () => {
        const res = await ctx.api.git.init();
        toast(res.ok ? { type: 'success', title: 'Git 仓库已初始化' } : { type: 'error', title: '初始化失败', body: res.error });
        this.refreshGit();
      });
      return;
    }
    const files = st.files || [];
    const flagClass = (f) => (f.untracked ? 'u' : f.x === 'D' || f.y === 'D' ? 'd' : f.x === 'A' ? 'a' : 'm');
    const flagText = (f) => (f.untracked ? 'U' : (f.x !== ' ' ? f.x : '') + (f.y !== ' ' ? f.y : '') || 'M');
    panel.innerHTML = `
      <div class="git-panel">
        <div class="git-branch-bar">${icon('branch')}<span>${escapeHtml(st.branch || 'detached')}</span><span class="spacer"></span>
          <button class="icon-btn sm" data-git="pull" title="Pull">${icon('download')}</button>
          <button class="icon-btn sm" data-git="push" title="Push">${icon('upload')}</button>
        </div>
        <div class="section-label" style="padding:0">更改 · ${files.length}</div>
        <div class="git-changes">${
          files.length
            ? files
                .map(
                  (f) => `<div class="git-change" data-file="${escapeHtml(f.file)}" data-staged="${f.staged}">
              <span class="g-flag ${flagClass(f)}">${escapeHtml(flagText(f))}</span>
              <span class="g-path">${escapeHtml(f.file)}</span>
            </div>`
                )
                .join('')
            : '<div class="empty-hint">工作区干净</div>'
        }</div>
        <div class="git-commit-box">
          <textarea class="input" id="gitMessage" placeholder="提交说明…"></textarea>
          <div class="row">
            <button class="btn btn-sm btn-primary" id="gitCommit">${icon('check')} 提交全部</button>
            <button class="btn btn-sm" id="gitStageAl1">暂存全部</button>
          </div>
        </div>
        <div class="section-label" style="padding:0">最近提交</div>
        <div class="git-log" id="gitLog"><div class="empty-hint">加载中…</div></div>
      </div>`;
    panel.querySelector('[data-git="pull"]')?.addEventListener('click', () => this.gitAction('pull'));
    panel.querySelector('[data-git="push"]')?.addEventListener('click', () => this.gitAction('push'));
    panel.querySelector('#gitCommit')?.addEventListener('click', async () => {
      const msg = panel.querySelector('#gitMessage').value.trim();
      if (!msg) return toast({ type: 'warn', title: '请填写提交说明' });
      const res = await ctx.api.git.commit(msg, true);
      toast(res.ok ? { type: 'success', title: '提交成功', body: (res.output || '').split('\n')[0] } : { type: 'error', title: '提交失败', body: res.error });
      this.refreshGit();
    });
    panel.querySelector('#gitStageAl1')?.addEventListener('click', async () => {
      const res = await ctx.api.git.stage();
      toast(res.ok ? { type: 'success', title: '已暂存全部更改' } : { type: 'error', title: '暂存失败', body: res.error });
      this.refreshGit();
    });
    for (const row of $$('.git-change', panel)) {
      row.addEventListener('click', async () => {
        const diff = await ctx.api.git.diff(row.dataset.file, false);
        ctx.dialogs.showText({ title: `差异 · ${row.dataset.file}`, text: diff.diff || '（无差异）', mono: true });
      });
    }
    ctx.api.git.log(12).then((res) => {
      const log = panel.querySelector('#gitLog');
      if (!log) return;
      if (!res.ok || !res.commits?.length) {
        log.innerHTML = '<div class="empty-hint">暂无提交</div>';
        return;
      }
      log.innerHTML = res.commits
        .map(
          (c) => `<div class="git-log-row" data-hash="${escapeHtml(c.hash)}">
        <span class="g-hash">${escapeHtml(c.hash)}</span>
        <span class="g-subject">${escapeHtml(c.subject)}</span>
        <span class="g-date">${escapeHtml(c.date || '')}</span>
      </div>`
        )
        .join('');
    });
  }

  async gitAction(kind) {
    const res = kind === 'pull' ? await ctx.api.git.pull() : await ctx.api.git.push();
    toast(res.ok ? { type: 'success', title: `${kind === 'pull' ? 'Pull' : 'Push'} 成功`, body: (res.output || '').slice(0, 160) } : { type: 'error', title: `${kind} 失败`, body: res.error });
    this.refreshGit();
  }

  /* --------------------------------------------------------------------- AI */
  buildAiPanel() {
    const p = this.panels.ai;
    p.innerHTML = `
      <div class="ai-mode-tabs" role="tablist" aria-label="AI 模式">
        <button class="btn btn-sm" role="tab" aria-selected="true" data-ai-mode="ask">Ask</button>
        <button class="btn btn-sm" role="tab" aria-selected="false" data-ai-mode="agent">Agent</button>
      </div>
      <section class="agent-panel" aria-label="Agent 聊天" hidden></section>
      <div class="ai-panel">
        <div class="ai-status" id="aiStatus"></div>
        <div class="ai-prompt">
          <div class="ai-context-row" id="aiContextControls">
            <button class="ai-context-btn" data-ctx="selection" type="button">${icon('target')}<span>选中内容</span><small></small></button>
            <button class="ai-context-btn" data-ctx="file" type="button">${icon('paper')}<span>当前文件</span><small></small></button>
            <button class="ai-context-btn" data-ctx="skills" type="button">${icon('layers')}<span>Skills</span><small></small></button>
            <button class="ai-context-btn" data-ctx="files" type="button">${icon('files')}<span>其他文件</span><small></small></button>
          </div>
          <div class="ai-context-hint" id="aiContextHint"></div>
          <textarea class="input" id="aiPrompt" placeholder="输入你的指令；上方所选上下文会放在指令前面…"></textarea>
          <div class="row">
            <button class="btn btn-sm btn-primary" id="aiSend" style="flex:1">${icon('send')} 发送</button>
            <button class="btn btn-sm hidden" id="aiCancel" title="取消当前请求">取消</button>
            <button class="btn btn-sm" id="aiOcr" title="从剪贴板图片识别公式">${icon('formula-scan')}</button>
          </div>
        </div>
        <div class="ai-thread" id="aiThread"></div>
      </div>`;
    setupAgentPanel(p, ctx.api);
    p.querySelector('#aiSend').addEventListener('click', () => this.aiSend());
    p.querySelector('#aiPrompt').addEventListener('keydown', (e) => {
      if (primaryKey(e) && e.key === 'Enter') this.aiSend();
    });
    p.querySelector('#aiOcr').addEventListener('click', () => ctx.cmd('ai.ocr'));
    p.querySelector('#aiCancel').onclick = () => ctx.ai.cancel();
    for (const button of $$('[data-ctx]', p)) {
      button.addEventListener('click', () => {
        const type = button.dataset.ctx;
        if (type === 'skills' || type === 'files') this.openAiContextPicker(type, button).catch(err => toast({ type: 'warn', title: '上下文菜单无法打开', body: err.message }));
        else { this.aiContext[type] = !this.aiContext[type]; this.refreshAiContext(); }
      });
    }
    this.refreshAiContext();
    this.refreshAiStatus();
  }

  refreshAiStatus() {
    const elx = this.panels.ai?.querySelector('#aiStatus');
    if (!elx) return;
    const s = ctx.state.settings?.ai;
    if (!s) return;
    const configured = !!s.apiKey;
    const providerLabel = { deepseek: 'DeepSeek', openai: 'OpenAI', anthropic: 'Claude', gemini: 'Gemini', moonshot: 'Kimi', custom: '自定义' }[s.provider] || s.provider;
    elx.className = 'ai-status' + (configured ? '' : ' warn');
    elx.innerHTML = `${icon(configured ? 'sparkles' : 'alert')}<span>${configured ? `${escapeHtml(providerLabel)} · ${escapeHtml(s.model || '')}` : '尚未配置 API Key，点击右侧设置'}</span><span class="spacer"></span><button class="btn btn-tiny" data-ai-settings>配置</button>`;
    elx.querySelector('[data-ai-settings]')?.addEventListener('click', () => ctx.cmd('settings.open', 'ai'));
  }

  renderAi() {
    this.refreshAiStatus();
    this.renderAiThread();
  }

  renderAiThread() {
    const box = this.panels.ai?.querySelector('#aiThread');
    if (!box) return;
    if (!this.aiThread.length) {
      box.innerHTML = `<div class="empty-hint">选择本次上下文后发送。侧栏和 Block 共用设置中的读取上限；建议确认后才会修改文件。历史消息可点击打开。</div>`;
      return;
    }
    box.innerHTML = this.aiThread.map(m => `<div class="ai-msg ${m.role} ${m.error ? 'error' : ''} ${m.applied ? 'applied' : ''}" ${m.resultId ? `data-result-id="${escapeHtml(m.resultId)}" role="button" tabindex="0" aria-label="打开 AI 建议"` : ''}>
      <div class="ai-msg-head">${m.role === 'user' ? '你' : 'Folio AI'}${m.time ? ` · ${escapeHtml(m.time)}` : ''}${m.applied ? '<span class="ai-applied-badge">已修改</span>' : ''}</div>
      <div class="ai-msg-body markdown-body">${m.role==='assistant'&&!m.pending?renderMarkdown(m.text||''):escapeHtml(m.text||'')}</div>
      ${m.resultId ? `<div class="ai-msg-actions"><button class="btn btn-tiny">${m.applied ? '查看已修改内容' : m.responseMode === 'answer' ? '查看回答' : '打开 Diff 建议'}</button></div>` : ''}</div>`).join('');
    for (const message of $$('[data-result-id]', box)) {
      message.onclick = event => {if(event.target.closest('a')||window.getSelection()?.toString())return;ctx.ai.resultAction({ id: message.dataset.resultId });};
      message.onkeydown = e => { if (e.target === message && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); message.click(); } };
    }
    this.scrollAiToLatest();
  }

  scrollAiToLatest() {
    const scroll = () => { if (this.panel === 'ai' && this.body) this.body.scrollTop = this.body.scrollHeight; };
    scroll();
    requestAnimationFrame(scroll);
  }

  async aiSend() {
    if (ctx.state.aiBusy) return;
    const input = this.panels.ai.querySelector('#aiPrompt');
    const prompt = input.value.trim();
    if (!prompt) return;
    const result = await ctx.ai.freeform({ prompt, attachments: this.aiAttachments() });
    if (result && input.value.trim() === prompt) input.value = '';
  }

  aiAttachments() {
    const policy = contextPolicy(ctx.state.settings.ai);
    return { selection: this.aiContext.selection, file: policy.file && this.aiContext.file,
      skillIds: this.aiContext.skillIds == null ? null : [...this.aiContext.skillIds],
      files: policy.otherFiles ? [...this.aiContext.files] : [] };
  }

  refreshAiContext() {
    const panel = this.panels.ai;
    if (!panel?.querySelector('#aiContextHint')) return;
    const policy = contextPolicy(ctx.state.settings.ai);
    const selected = ctx.editor?.getSelectionText?.() || '';
    const defaults = (ctx.state.settings.ai.skills || []).filter(s => s.enabled && s.scope !== 'polish').map(s => s.id);
    const skillIds = this.aiContext.skillIds == null ? defaults : [...this.aiContext.skillIds];
    for (const button of $$('[data-ctx]', panel)) {
      const type = button.dataset.ctx;
      button.disabled = type === 'file' ? !policy.file : type === 'files' ? !policy.otherFiles : false;
      const enabled = type === 'selection' ? this.aiContext.selection : type === 'file' ? policy.file && this.aiContext.file : type === 'skills' ? skillIds.length > 0 : policy.otherFiles && this.aiContext.files.size > 0;
      button.classList.toggle('active', enabled);
      button.setAttribute('aria-pressed', String(enabled));
      button.querySelector('small').textContent = type === 'selection' ? selected ? `${selected.length} 字` : '无选区' : type === 'file' ? policy.file ? '' : '范围限制' : type === 'skills' ? `${skillIds.length} 项` : policy.otherFiles ? `${this.aiContext.files.size} 项` : '范围限制';
      button.title = type === 'selection' ? '发送时附带当前编辑器中的选区；可取消' : type === 'file' ? policy.file ? '附带当前文件作为参考；可取消' : '当前设置仅允许选中内容或 Block' : type === 'skills' ? '多选本次调用的 Skills，未选的规则不会注入' : policy.otherFiles ? '多选其他项目文件（最多 8 个）' : '需在 AI 设置中选择项目范围，并允许跨文件读取';
    }
    const scopes = { selection: '选中内容 / Block', file: '当前文件', 'file-with-preamble': '当前文件 + 导言区', project: '项目内所选文件' };
    panel.querySelector('#aiContextHint').textContent = `读取上限：${scopes[policy.scope] || scopes['file-with-preamble']}。上下文先于手写指令；不会自动附带整个项目。`;
    panel.querySelector('#aiSend').disabled = !!ctx.state.aiBusy;
    panel.querySelector('#aiSend').innerHTML = ctx.state.aiBusy ? `${icon('loader', 'spin')}正在生成…` : `${icon('send')}发送`;
    panel.querySelector('#aiCancel').classList.toggle('hidden', !ctx.state.aiBusy);
    panel.querySelector('#aiOcr').disabled = !!ctx.state.aiBusy;
  }

  async openAiContextPicker(type, anchor) {
    let choices, selected;
    if (type === 'skills') {
      const result = await ctx.api.ai.skills();
      if (!result.ok) throw new Error(result.error || 'Skills 读取失败');
      choices = (result.skills || []).map(s => ({ id: s.id, name: s.name, disabled: !s.exists }));
      if (this.aiContext.skillIds == null) this.aiContext.skillIds = new Set((ctx.state.settings.ai.skills || []).filter(s => s.enabled && s.scope !== 'polish').map(s => s.id));
      selected = this.aiContext.skillIds;
    } else {
      if (!contextPolicy(ctx.state.settings.ai).otherFiles) return;
      choices = (ctx.state.assets.all || []).filter(p => /\.(tex|ltx|sty|cls|bib|md|txt)$/i.test(p) && (!ctx.state.activePath || (ctx.state.project.root + '/' + p).replace(/\\/g, '/').toLowerCase() !== ctx.state.activePath.replace(/\\/g, '/').toLowerCase())).map(p => ({ id: p, name: p }));
      selected = this.aiContext.files;
    }
    const container = el('div', { class: 'ai-context-picker' });
    container.innerHTML = `<div class="ai-picker-title">${type === 'skills' ? '本次调用的 Skills' : '附加其他项目文件'}</div><input class="input input-sm" placeholder="筛选…" aria-label="筛选上下文"/><div class="ai-picker-options"></div><div class="row"><button class="btn btn-tiny" data-clear>全部取消</button><span class="spacer"></span><button class="btn btn-tiny" data-done>完成</button></div>`;
    const options = container.querySelector('.ai-picker-options');
    const render = query => {
      options.innerHTML = '';
      const visible = choices.filter(c => c.name.toLowerCase().includes(query.toLowerCase())).slice(0, 300);
      if (!visible.length) options.innerHTML = `<div class="field-hint">${choices.length ? '没有匹配项' : type === 'skills' ? '尚未导入 Skills，可在 AI 设置中添加。' : '当前项目没有其他文本文件。'}</div>`;
      for (const choice of visible) {
        const label = el('label', { class: 'ai-picker-option' });
        label.innerHTML = `<input type="checkbox" ${selected.has(choice.id) ? 'checked' : ''} ${choice.disabled ? 'disabled' : ''}/><span>${escapeHtml(choice.name)}${choice.disabled ? '（文件不存在）' : ''}</span>`;
        label.querySelector('input').onchange = e => {
          if (e.target.checked && type === 'files' && selected.size >= 8) { e.target.checked = false; return toast({ type: 'info', title: '最多附加 8 个文件' }); }
          if (e.target.checked) selected.add(choice.id); else selected.delete(choice.id);
          this.refreshAiContext();
        };
        options.appendChild(label);
      }
    };
    container.querySelector('input').oninput = e => render(e.target.value);
    container.querySelector('[data-clear]').onclick = () => { selected.clear(); render(container.querySelector('input').value); this.refreshAiContext(); };
    container.querySelector('[data-done]').onclick = closeMenu;
    render('');
    openPopover(anchor, container);
    container.querySelector('input').focus();
  }

  pushAiThread(message) {
    this.aiThread.push(message);
    this.renderAiThread();
  }
}

