/**
 * Software updates in the window: a note when a new Folio is out, a dot on the settings button, and
 * the update row on the About page (check → download with progress → restart to install).
 */
import { ctx } from './ctx.js';
import { icon, escapeHtml, toast, formatBytes, timeOfDay } from './util.js';

let state = { status: 'idle', current: '' };
let row = null;
const told = new Set();

const PENDING = ['available', 'downloading', 'ready', 'manual'];

export function updatePending() { return PENDING.includes(state.status); }

function line(name, desc, control) {
  return `<div class="setting-row">
      <div class="setting-main"><div class="setting-name">${name}</div><div class="setting-desc">${desc}</div></div>
      <div class="setting-control">${control}</div>
    </div>`;
}

function checkedText(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toDateString() === new Date().toDateString() ? `今天 ${timeOfDay(ts)}` : `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

/** The update row for the About page. */
export function updateRowHtml(s = state) {
  const current = escapeHtml(s.current || '');
  const v = escapeHtml(s.version || '');
  const check = `<button class="btn btn-sm" data-update="check">${icon('refresh')}检查更新</button>`;
  const notes = s.notes && PENDING.includes(s.status)
    ? `<details class="update-notes"><summary>更新说明</summary><div class="update-notes-body">${escapeHtml(s.notes)}</div></details>` : '';
  switch (s.status) {
    case 'checking':
      return line('软件更新', '正在检查新版本…', `<button class="btn btn-sm" disabled>${icon('loader', 'spin')}检查中</button>`);
    case 'available':
      return line(`Folio ${v} 可以更新`, `当前版本 ${current}${s.size ? ` · 安装包 ${formatBytes(s.size)}` : ''}`,
        s.installer ? `<button class="btn btn-sm btn-primary" data-update="download">${icon('download')}下载更新</button>`
          : `<button class="btn btn-sm" data-update="page">${icon('external')}前往下载</button>`) + notes;
    case 'downloading': {
      const pct = s.size ? Math.min(100, Math.round(((s.received || 0) / s.size) * 100)) : 0;
      return line(`正在下载 Folio ${v}`,
        `<span class="update-progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></span><span class="update-bytes">${formatBytes(s.received || 0)} / ${formatBytes(s.size || 0)}</span>`,
        '<button class="btn btn-sm" data-update="cancel">取消</button>') + notes;
    }
    case 'ready':
      return line(`Folio ${v} 已下载`, '重启即可完成更新，未保存的文件会先保存', `<button class="btn btn-sm btn-primary" data-update="install">${icon('refresh')}重启并更新</button>`) + notes;
    case 'installing':
      return line(`正在安装 Folio ${v}`, '准备好后 Folio 会自动重启', `<button class="btn btn-sm" disabled>${icon('loader', 'spin')}安装中</button>`);
    case 'manual':
      return line(`Folio ${v} 等待安装`, escapeHtml(s.reason || ''), check) + notes;
    case 'latest':
      return line('软件更新', `已是最新版本 ${current} · 检查于 ${checkedText(s.checkedAt)}`, check);
    case 'error':
      return line('软件更新', `<span class="update-error">${escapeHtml(s.error || '')}</span>`, check);
    default:
      return line('软件更新', `当前版本 ${current}${s.checkedAt ? ` · 上次检查于 ${checkedText(s.checkedAt)}` : ''}`, check);
  }
}

async function install() {
  if (!(await ctx.app.saveAll())) { toast({ type: 'error', title: '有文件没能保存，已取消更新' }); return; }
  const res = await ctx.api.update.install();
  if (!res?.ok) toast({ type: 'error', title: '没能安装更新', body: res?.error || '', timeout: 9000 });
  else if (res.manual) toast({ type: 'info', title: '还差一步', body: res.reason || '', timeout: 12000 });
}

async function onClick(e) {
  const act = e.target.closest('[data-update]')?.dataset.update;
  if (!act) return;
  if (act === 'check') {
    const s = await ctx.api.update.check();
    if (s?.status === 'error') toast({ type: 'error', title: '检查更新失败', body: s.error || '' });
  } else if (act === 'download') {
    const s = await ctx.api.update.download();
    if (s?.status === 'error') toast({ type: 'error', title: '下载更新失败', body: s.error || '', timeout: 9000 });
  } else if (act === 'cancel') await ctx.api.update.cancel();
  else if (act === 'install') await install();
  else if (act === 'page' && state.page) ctx.api.openExternal(state.page);
}

/** Keeps the update row inside `el` (on the About page) current until it leaves the page. */
export function bindUpdateRow(el) {
  if (!el) return;
  row = el;
  el.innerHTML = updateRowHtml();
  el.addEventListener('click', (e) => void onClick(e));
}

function apply(next) {
  if (!next) return;
  state = next;
  document.getElementById('settingsBtn')?.classList.toggle('has-update', updatePending());
  if (row?.isConnected) {
    // Keep an open release-notes section open while the progress moves.
    const open = !!row.querySelector('.update-notes[open]');
    row.innerHTML = updateRowHtml();
    if (open) row.querySelector('.update-notes')?.setAttribute('open', '');
  }
  if (!next.auto || told.has(next.version)) return;
  if (next.status === 'available' || next.status === 'ready') {
    told.add(next.version);
    toast({
      type: 'info',
      title: next.status === 'ready' ? `Folio ${next.version} 已下载` : `发现新版本 Folio ${next.version}`,
      body: next.status === 'ready' ? '在“设置 → 关于”里重启即可更新' : '点此查看更新说明并下载',
      timeout: 10000,
      onClick: () => ctx.settingsUI?.open('about')
    });
  }
}

export async function initUpdates() {
  if (!ctx.api?.update) return;
  ctx.api.update.onState(apply);
  apply(await ctx.api.update.state().catch(() => null));
  const notice = await ctx.api.update.notice().catch(() => null);
  if (notice?.kind === 'updated') {
    toast({ type: 'success', title: `已更新到 Folio ${notice.version}`, timeout: 8000 });
  } else if (notice?.kind === 'failed') {
    toast({
      type: 'warn', title: `Folio ${notice.version} 没有装上`, body: '可以在“设置 → 关于”里再试一次，或从发布页下载安装',
      timeout: 12000, onClick: () => ctx.settingsUI?.open('about')
    });
  }
}
