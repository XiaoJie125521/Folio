/**
 * Project switching in the spirit of Obsidian's vaults: a quick switcher menu on the
 * file panel's bottom bar, and a manager window listing every recent project folder.
 * A "project" here is just a folder; nothing is copied or registered anywhere else.
 */
import { ctx } from './ctx.js';
import { icon, escapeHtml, baseName, joinPath, timeAgo, toast, openMenu } from './util.js';

const REVEAL_LABEL = /Mac/i.test(navigator.userAgent) ? '在访达中显示' : '在资源管理器中显示';
const LAST_PARENT_KEY = 'texora.vault.lastParent';
const BAD_NAME = /[\\/:*?"<>|]/;

const trimSlash = (p) => String(p || '').replace(/[\\/]+$/, '');
const samePath = (a, b) => Boolean(a && b) && trimSlash(a) === trimSlash(b);
const parentDir = (p) => trimSlash(p).replace(/[\\/][^\\/]+$/, '');

function recentList() {
  return ctx.state.project.recent || [];
}

async function switchTo(path) {
  if (samePath(path, ctx.state.project.root)) return true;
  return ctx.app.openProject(path);
}

export function openVaultMenu(anchor) {
  const current = ctx.state.project.root;
  const items = [];
  const recent = recentList().slice(0, 10);
  if (recent.length) {
    items.push({ group: '最近的项目' });
    for (const r of recent) {
      items.push({
        label: r.name || baseName(r.path),
        icon: 'folder',
        checked: samePath(r.path, current),
        tooltip: r.path,
        onClick: () => void switchTo(r.path)
      });
    }
    items.push({ separator: true });
  }
  items.push({ label: '管理项目…', icon: 'folder-open', onClick: () => openVaultManager() });
  items.push({ label: '打开文件夹…', icon: 'folder', key: 'Ctrl+O', onClick: () => ctx.cmd('project.open') });
  openMenu(anchor, items, { align: 'left', minWidth: 240 });
}

export function openVaultManager() {
  const body = `
    <div class="vm">
      <section class="vm-list-col" aria-label="最近的项目">
        <div class="search-input-wrap">
          ${icon('search')}
          <input class="input input-sm" data-vm-search placeholder="搜索项目名称或路径…" spellcheck="false" />
        </div>
        <div class="vm-list" data-vm-list role="list"></div>
      </section>
      <section class="vm-side" aria-label="新建或打开">
        <div class="vm-action">
          <div class="vm-action-text">
            <div class="vm-action-title">新建项目</div>
            <div class="vm-action-sub">在你选的位置建一个新文件夹，并把它作为项目打开</div>
          </div>
          <button class="btn btn-primary btn-sm" data-vm-create>新建</button>
        </div>
        <form class="vm-create" data-vm-form hidden>
          <label class="vm-label" for="vmName">项目名称</label>
          <input class="input input-sm" id="vmName" data-vm-name placeholder="例如：毕业论文" spellcheck="false" autocomplete="off" />
          <label class="vm-label">位置</label>
          <div class="vm-loc">
            <span class="vm-loc-path" data-vm-loc>未选择</span>
            <button type="button" class="btn btn-sm" data-vm-browse>浏览…</button>
          </div>
          <div class="vm-hint" data-vm-hint></div>
          <div class="vm-create-foot">
            <button type="button" class="btn btn-sm" data-vm-cancel>取消</button>
            <button type="submit" class="btn btn-primary btn-sm" data-vm-submit disabled>创建并打开</button>
          </div>
        </form>
        <div class="vm-action">
          <div class="vm-action-text">
            <div class="vm-action-title">打开本地文件夹</div>
            <div class="vm-action-sub">把已有的文件夹作为项目打开</div>
          </div>
          <button class="btn btn-sm" data-vm-open>打开</button>
        </div>
        <div class="vm-action">
          <div class="vm-action-text">
            <div class="vm-action-title">从模板新建</div>
            <div class="vm-action-sub">论文、报告、幻灯片等 LaTeX 模板</div>
          </div>
          <button class="btn btn-sm" data-vm-templates>浏览</button>
        </div>
      </section>
    </div>`;

  ctx.dialogs.modal({
    title: '项目',
    subtitle: '每个项目就是一个文件夹，里面的文件会显示在左侧文件栏',
    iconName: 'folder-open',
    width: 780,
    body,
    className: 'vault-modal',
    onMount: ({ root, close }) => mountManager(root, close)
  });
}

function mountManager(root, close) {
  const list = root.querySelector('[data-vm-list]');
  const search = root.querySelector('[data-vm-search]');
  const missing = new Set();

  const render = () => {
    const q = search.value.trim().toLowerCase();
    const current = ctx.state.project.root;
    const items = recentList().filter((r) => !q || (r.name || '').toLowerCase().includes(q) || r.path.toLowerCase().includes(q));
    if (!items.length) {
      list.innerHTML = `<div class="vm-empty">${q ? '没有匹配的项目' : '还没有打开过项目。用右侧的按钮新建或打开一个文件夹。'}</div>`;
      return;
    }
    list.innerHTML = items
      .map((r) => {
        const isCurrent = samePath(r.path, current);
        const gone = missing.has(r.path);
        const name = r.name || baseName(r.path);
        return `<div class="vm-row${isCurrent ? ' is-current' : ''}${gone ? ' is-missing' : ''}" role="listitem" tabindex="0" data-path="${escapeHtml(r.path)}" title="${escapeHtml(r.path)}">
          <div class="vm-row-main">
            <div class="vm-name"><span>${escapeHtml(name)}</span>${isCurrent ? '<span class="vm-badge">当前</span>' : ''}${gone ? '<span class="vm-badge warn">文件夹不存在</span>' : ''}</div>
            <div class="vm-path">${escapeHtml(r.path)}</div>
          </div>
          <span class="vm-time">${r.at ? escapeHtml(timeAgo(r.at)) : ''}</span>
          <span class="vm-row-actions">
            ${gone ? '' : `<button class="icon-btn sm" data-vm-reveal title="${REVEAL_LABEL}" aria-label="${REVEAL_LABEL}">${icon('external')}</button>`}
            <button class="icon-btn sm" data-vm-remove title="从列表中移除（不删除文件）" aria-label="从列表中移除 ${escapeHtml(name)}">${icon('close')}</button>
          </span>
        </div>`;
      })
      .join('');
  };

  const removeFromList = async (path) => {
    const res = await ctx.api.project.removeRecent(path).catch(() => null);
    if (!res?.ok) return toast({ type: 'error', title: '未能移除', body: '请重试。' });
    ctx.state.project.recent = res.recent || [];
    ctx.app.renderEmptyRecent?.(ctx.state.project.recent);
    render();
  };

  const openRow = async (path) => {
    if (missing.has(path)) {
      toast({ type: 'error', title: '文件夹不存在', body: '它可能已被移动或删除。可以把它从列表中移除。' });
      return;
    }
    close();
    await switchTo(path);
  };

  list.addEventListener('click', (e) => {
    const row = e.target.closest('.vm-row');
    if (!row) return;
    const path = row.dataset.path;
    if (e.target.closest('[data-vm-remove]')) return void removeFromList(path);
    if (e.target.closest('[data-vm-reveal]')) return void ctx.api.showItemInFolder(path);
    void openRow(path);
  });
  list.addEventListener('keydown', (e) => {
    const row = e.target.closest('.vm-row');
    if (!row || e.target !== row) return;
    if (e.key === 'Enter') { e.preventDefault(); void openRow(row.dataset.path); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      (e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling)?.focus();
    }
  });
  search.addEventListener('input', render);
  search.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); list.querySelector('.vm-row')?.focus(); }
    else if (e.key === 'Enter') { const first = list.querySelector('.vm-row'); if (first) { e.preventDefault(); void openRow(first.dataset.path); } }
  });

  render();
  // Flag folders that were moved or deleted since they were last opened.
  void Promise.all(
    recentList().map(async (r) => {
      const st = await ctx.api.fs.stat(r.path).catch(() => null);
      if (!st?.ok || !st.dir) missing.add(r.path);
    })
  ).then(() => { if (missing.size && list.isConnected) render(); });

  /* ---- new project */
  const form = root.querySelector('[data-vm-form]');
  const nameInput = root.querySelector('[data-vm-name]');
  const locEl = root.querySelector('[data-vm-loc]');
  const hint = root.querySelector('[data-vm-hint]');
  const submit = root.querySelector('[data-vm-submit]');
  let location = '';
  try { location = localStorage.getItem(LAST_PARENT_KEY) || ''; } catch {}
  if (!location && ctx.state.project.root) location = parentDir(ctx.state.project.root);

  const validate = () => {
    const name = nameInput.value.trim();
    locEl.textContent = location || '未选择';
    locEl.classList.toggle('is-empty', !location);
    let problem = '';
    if (name && (BAD_NAME.test(name) || name === '.' || name === '..')) problem = '名称里不能有 \\ / : * ? " < > |';
    hint.textContent = problem || (name && location ? `将创建：${joinPath(location, name)}` : '');
    hint.classList.toggle('is-error', Boolean(problem));
    submit.disabled = !name || !location || Boolean(problem);
  };

  root.querySelector('[data-vm-create]').addEventListener('click', () => {
    form.hidden = !form.hidden;
    if (!form.hidden) { validate(); nameInput.focus(); }
  });
  root.querySelector('[data-vm-cancel]').addEventListener('click', () => { form.hidden = true; });
  nameInput.addEventListener('input', validate);
  root.querySelector('[data-vm-browse]').addEventListener('click', async () => {
    const pick = await ctx.api.dialog.openFolder({ title: '选择新项目放在哪个文件夹里', buttonLabel: '选择' });
    if (!pick?.ok || !pick.path) return;
    location = pick.path;
    validate();
    nameInput.focus();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    validate();
    if (submit.disabled) return;
    const name = nameInput.value.trim();
    const target = joinPath(location, name);
    const exists = await ctx.api.fs.stat(target).catch(() => null);
    if (exists?.ok) {
      hint.textContent = '这里已经有同名的文件或文件夹，换个名字吧';
      hint.classList.add('is-error');
      return;
    }
    submit.disabled = true;
    const res = await ctx.api.fs.createDir(location, name).catch((err) => ({ ok: false, error: err?.message }));
    if (!res?.ok) {
      submit.disabled = false;
      return toast({ type: 'error', title: '创建失败', body: res?.error || '' });
    }
    try { localStorage.setItem(LAST_PARENT_KEY, location); } catch {}
    close();
    if (await ctx.app.openProject(res.path || target)) toast({ type: 'success', title: '已新建项目', body: name });
  });

  /* ---- open an existing folder, or start from a template */
  root.querySelector('[data-vm-open]').addEventListener('click', async () => {
    const pick = await ctx.api.dialog.openFolder({ title: '打开文件夹作为项目', buttonLabel: '打开' });
    if (!pick?.ok || !pick.path) return;
    close();
    await switchTo(pick.path);
  });
  root.querySelector('[data-vm-templates]').addEventListener('click', () => {
    close();
    ctx.cmd('templates.open');
  });
}
