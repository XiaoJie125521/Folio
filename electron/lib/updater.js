'use strict';
/**
 * Updates from GitHub Releases. Reads the latest release, downloads this platform's installer and
 * checks it against the sha256 GitHub records for the asset, then installs it:
 *  - Windows: the NSIS installer runs silently with --updated (UAC asks once) and starts Folio again.
 *  - macOS: the app is copied out of the DMG next to the running one, checked (bundle id, version,
 *    signature), and a small helper swaps the two bundles once Folio has quit, then reopens it.
 *    Where the app cannot be replaced in place (read-only folder, translocated, run from the DMG)
 *    the DMG is opened for the user to drag across instead.
 */
const { EventEmitter } = require('node:events');
const { execFile, spawn: nodeSpawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');

const FEED = 'https://api.github.com/repos/XiaoJie125521/Folio/releases/latest';
const APP_ID = 'app.folio.editor';
const CHECK_EVERY = 12 * 3600 * 1000;
const BUSY = ['checking', 'downloading', 'installing'];

function parseVersion(value) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(value || '').trim());
  return m ? m.slice(1).map(Number) : null;
}

/** True when version a is newer than b. */
function newer(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** The installer this machine needs among a release's assets. */
function pickAsset(assets, version, platform, arch) {
  const name = platform === 'win32' ? `Folio-Setup-${version}.exe`
    : platform === 'darwin' ? `Folio-${version}-mac-${arch}.dmg` : '';
  return (assets || []).find((a) => a && a.name === name) || null;
}

/** A GitHub release (REST API shape) as the updater uses it. */
function parseRelease(json, { platform, arch }) {
  if (!json || json.draft || json.prerelease) return null;
  const parts = parseVersion(json.tag_name) || parseVersion(json.name);
  if (!parts) return null;
  const version = parts.join('.');
  const asset = pickAsset(json.assets, version, platform, arch);
  const sha256 = /^sha256:([0-9a-f]{64})$/i.exec(asset?.digest || '')?.[1]?.toLowerCase() || '';
  return {
    version,
    notes: String(json.body || '').replace(/\r\n/g, '\n').trim().slice(0, 4000),
    page: /^https:\/\//.test(json.html_url || '') ? json.html_url : '',
    asset: asset ? { name: path.basename(asset.name), url: asset.browser_download_url, size: Number(asset.size) || 0, sha256 } : null
  };
}

function runFile(exe, args, { timeout = 120000 } = {}) {
  return new Promise((resolve) => {
    execFile(exe, args, { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') || (err && !stderr ? err.message : '') });
    });
  });
}

async function sha256(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

const exists = (file) => { try { fs.accessSync(file); return true; } catch { return false; } };
const writable = (file) => { try { fs.accessSync(file, fs.constants.W_OK); return true; } catch { return false; } };

/** The .app bundle an executable belongs to: …/Folio.app/Contents/MacOS/Folio → …/Folio.app */
function bundlePath(execPath) {
  const app = path.resolve(execPath, '..', '..', '..');
  return app.endsWith('.app') ? app : '';
}

/**
 * Waits for Folio to quit, puts the staged bundle in place of the old one (the old one comes back
 * if anything fails), and opens Folio again. Arguments: pid, target, staged[, --no-open].
 */
const MAC_SWAP = `#!/bin/sh
pid="$1"; target="$2"; staged="$3"; backup="$3.old"
n=0
while kill -0 "$pid" 2>/dev/null; do
  n=$((n + 1))
  if [ "$n" -gt 3000 ]; then rm -rf "$staged"; exit 1; fi
  sleep 0.1
done
ok=0
if mv "$target" "$backup"; then
  if mv "$staged" "$target"; then ok=1; rm -rf "$backup"; else mv "$backup" "$target"; fi
fi
[ "$ok" = 1 ] || rm -rf "$staged"
xattr -dr com.apple.quarantine "$target" 2>/dev/null
[ "$4" = "--no-open" ] || open "$target"
[ "$ok" = 1 ]
`;

/** PowerShell that starts the installer elevated; it fails when UAC is declined. */
function windowsCommand(installer) {
  const quoted = `'${String(installer).replace(/'/g, "''")}'`;
  return `$ErrorActionPreference = 'Stop'; Start-Process -FilePath ${quoted} -ArgumentList '--updated','/S','--force-run' -Verb RunAs`;
}

function friendly(err) {
  const text = String(err?.message || err || '');
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError' || /timed? ?out|ETIMEDOUT/i.test(text)) return '连接 GitHub 超时，请检查网络或代理';
  if (/net::|ENOTFOUND|ECONNRE|EAI_AGAIN|fetch failed|network/i.test(text)) return '无法连接 GitHub，请检查网络或代理';
  return text || '更新失败';
}

class Updater extends EventEmitter {
  /**
   * @param {{ version: string, packaged: boolean, dir: string, fetch: Function, store?: { get, set },
   *   platform?: string, arch?: string, feed?: string, execPath?: string, pid?: number,
   *   run?: Function, spawn?: Function, open?: Function, quit?: Function }} deps
   */
  constructor(deps) {
    super();
    this.version = deps.version;
    this.packaged = !!deps.packaged;
    this.dir = deps.dir;
    this.fetch = deps.fetch;
    this.store = deps.store || { get: (_k, d) => d, set: () => {} };
    this.platform = deps.platform || process.platform;
    this.arch = deps.arch || process.arch;
    this.feed = deps.feed || FEED;
    this.execPath = deps.execPath || process.execPath;
    this.pid = deps.pid || process.pid;
    this.run = deps.run || runFile;
    this.spawn = deps.spawn || nodeSpawn;
    this.open = deps.open || (async () => '');
    this.quit = deps.quit || (() => {});
    this.release = null;
    this.abort = null;
    this.timers = [];
    this.state = { status: 'idle', current: this.version, checkedAt: this.store.get('update.lastCheck', 0) || 0 };
    // What the last install left behind: the new version running, or the old one still here.
    const pending = this.store.get('update.pending', '');
    this.notice = null;
    if (pending) {
      this.notice = { kind: pending === this.version ? 'updated' : 'failed', version: pending };
      this.store.set('update.pending', '');
    }
  }

  snapshot() { return { ...this.state }; }

  set(patch) {
    this.state = { ...this.state, ...patch };
    this.emit('state', this.snapshot());
  }

  takeNotice() {
    const notice = this.notice;
    this.notice = null;
    return notice;
  }

  /** Checks on launch and then hourly, at most every 12 hours, when automatic checks are on. */
  start({ delay = 15000 } = {}) {
    if (!this.packaged) return;
    const tick = () => {
      if (!this.store.get('general.autoUpdate', true)) return;
      if (Date.now() - (this.store.get('update.lastCheck', 0) || 0) < CHECK_EVERY) return;
      void this.check({ auto: true });
    };
    const first = setTimeout(tick, delay);
    const every = setInterval(tick, 3600 * 1000);
    first.unref?.();
    every.unref?.();
    this.timers.push(first, every);
  }

  stop() {
    for (const t of this.timers) { clearTimeout(t); clearInterval(t); }
    this.timers = [];
    this.abort?.abort();
  }

  async check({ auto = false } = {}) {
    if (BUSY.includes(this.state.status)) return this.snapshot();
    if (this.state.status === 'ready' && this.release) return this.snapshot();
    this.set({ status: 'checking', error: '', auto });
    try {
      const res = await this.fetch(this.feed, { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) {
        throw Error(res.status === 404 ? '还没有发布的版本'
          : res.status === 403 || res.status === 429 ? 'GitHub 暂时限制了访问，请稍后再试' : `GitHub 返回 ${res.status}`);
      }
      const release = parseRelease(await res.json(), this);
      if (!release) throw Error('没有读到发布信息');
      const checkedAt = Date.now();
      this.store.set('update.lastCheck', checkedAt);
      if (!newer(release.version, this.version)) {
        this.release = null;
        this.set({ status: 'latest', checkedAt, version: release.version, notes: '', page: release.page, size: 0 });
        return this.snapshot();
      }
      this.release = release;
      const file = release.asset ? path.join(this.dir, release.asset.name) : '';
      const ready = !!(file && release.asset.sha256 && exists(file) && (await sha256(file).catch(() => '')) === release.asset.sha256);
      this.set({
        status: ready ? 'ready' : 'available', checkedAt, version: release.version, notes: release.notes, page: release.page,
        size: release.asset?.size || 0, installer: !!release.asset, received: 0, file: ready ? file : ''
      });
    } catch (err) {
      this.set({ status: 'error', error: friendly(err) });
    }
    return this.snapshot();
  }

  async download() {
    const release = this.release;
    if (!release || this.state.status !== 'available') return this.snapshot();
    const asset = release.asset;
    if (!asset) { this.set({ status: 'error', error: '这个版本没有适合本机的安装包，请到发布页下载' }); return this.snapshot(); }
    if (!asset.sha256) { this.set({ status: 'error', error: '这个版本的安装包没有校验值，请到发布页下载' }); return this.snapshot(); }
    const file = path.join(this.dir, asset.name);
    const part = file + '.part';
    const abort = new AbortController();
    this.abort = abort;
    this.set({ status: 'downloading', received: 0, size: asset.size, error: '' });
    let out = null;
    try {
      await fsp.mkdir(this.dir, { recursive: true });
      // Only the installer being downloaded is kept; older ones go.
      for (const name of await fsp.readdir(this.dir)) {
        if (name !== asset.name && name !== asset.name + '.part') await fsp.rm(path.join(this.dir, name), { recursive: true, force: true });
      }
      const res = await this.fetch(asset.url, { signal: abort.signal });
      if (!res.ok || !res.body) throw Error(`下载失败（${res.status}）`);
      const total = Number(res.headers?.get?.('content-length')) || asset.size;
      const hash = crypto.createHash('sha256');
      out = fs.createWriteStream(part);
      const reader = res.body.getReader();
      let received = 0;
      let shown = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise((resolve) => out.once('drain', resolve));
        received += chunk.length;
        if (Date.now() - shown > 250) { shown = Date.now(); this.set({ received, size: total }); }
      }
      await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
      out = null;
      if (hash.digest('hex') !== asset.sha256) {
        await fsp.rm(part, { force: true });
        throw Error('下载的安装包校验不符，已删除，请重试');
      }
      await fsp.rename(part, file);
      this.set({ status: 'ready', received, size: total, file });
    } catch (err) {
      out?.destroy();
      await fsp.rm(part, { force: true }).catch(() => {});
      if (abort.signal.aborted) this.set({ status: 'available', received: 0 });
      else this.set({ status: 'error', error: /^下载|^这个版本|校验/.test(err.message) ? err.message : friendly(err) });
    } finally {
      if (this.abort === abort) this.abort = null;
    }
    return this.snapshot();
  }

  cancel() {
    this.abort?.abort();
    return this.snapshot();
  }

  /** Installs the downloaded update. Resolves { ok, quit } — quit means Folio closes now. */
  async install() {
    if (!this.packaged) return { ok: false, error: '开发版不能自动安装更新' };
    const file = this.state.file;
    const asset = this.release?.asset;
    if (this.state.status !== 'ready' || !file || !asset) return { ok: false, error: '还没有下载好的更新' };
    this.set({ status: 'installing', error: '' });
    try {
      if ((await sha256(file)) !== asset.sha256) {
        await fsp.rm(file, { force: true });
        this.set({ status: 'available', file: '' });
        return { ok: false, error: '安装包已损坏，请重新下载' };
      }
      const result = this.platform === 'win32' ? await this.installWindows(file)
        : this.platform === 'darwin' ? await this.installMac(file)
        : { ok: false, error: '此系统请到发布页下载新版本' };
      if (result.ok && result.quit) {
        this.store.set('update.pending', this.release.version);
        setTimeout(() => this.quit(), 200);
      } else if (result.ok) {
        this.set({ status: 'manual', reason: result.reason });
      } else {
        this.set({ status: 'ready' });
      }
      return result;
    } catch (err) {
      this.set({ status: 'ready' });
      return { ok: false, error: err.message || String(err) };
    }
  }

  async installWindows(installer) {
    const res = await this.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', windowsCommand(installer)], { timeout: 180000 });
    if (res.code === 0) return { ok: true, quit: true };
    const text = `${res.stderr}\n${res.stdout}`;
    if (/cancel|取消|1223/i.test(text)) return { ok: false, error: '已取消：安装更新需要管理员权限' };
    return { ok: false, error: '安装程序没能启动：' + text.trim().split(/\r?\n/).slice(-2).join(' ') };
  }

  /** Opens the DMG for the user to drag Folio across, when Folio cannot replace itself. */
  async openDmg(dmg, reason) {
    const failed = await this.open(dmg);
    if (failed) return { ok: false, error: failed };
    return { ok: true, manual: true, reason };
  }

  async installMac(dmg) {
    const target = bundlePath(this.execPath);
    if (!target || /\/AppTranslocation\//.test(target) || target.startsWith('/Volumes/')) {
      return this.openDmg(dmg, '已打开安装包：把 Folio 拖到“应用程序”文件夹即可完成更新');
    }
    const parent = path.dirname(target);
    if (!writable(parent) || !writable(target)) {
      return this.openDmg(dmg, '没有权限替换当前的 Folio：已打开安装包，请把 Folio 拖到“应用程序”文件夹');
    }
    const version = this.release.version;
    const staged = path.join(parent, `.${path.basename(target, '.app')}-${version}.app`);
    const mount = await fsp.mkdtemp(path.join(os.tmpdir(), 'folio-update-'));
    let attached = false;
    try {
      const attach = await this.run('hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mount, dmg], { timeout: 180000 });
      if (attach.code !== 0) throw Error('无法打开安装包：' + attach.stderr.trim());
      attached = true;
      const name = (await fsp.readdir(mount)).find((n) => n.endsWith('.app'));
      if (!name) throw Error('安装包里没有 Folio');
      const source = path.join(mount, name);
      const plist = path.join(source, 'Contents', 'Info.plist');
      const read = async (key) => (await this.run('plutil', ['-extract', key, 'raw', '-o', '-', plist], { timeout: 15000 })).stdout.trim();
      if ((await read('CFBundleIdentifier')) !== APP_ID) throw Error('安装包里的应用不是 Folio');
      if ((await read('CFBundleShortVersionString')) !== version) throw Error('安装包的版本与发布信息不符');
      const sign = await this.run('codesign', ['--verify', '--deep', '--strict', source], { timeout: 180000 });
      if (sign.code !== 0) throw Error('安装包的签名无效');
      await fsp.rm(staged, { recursive: true, force: true });
      const copy = await this.run('ditto', [source, staged], { timeout: 300000 });
      if (copy.code !== 0) throw Error('无法复制新版本：' + copy.stderr.trim());
    } catch (err) {
      await fsp.rm(staged, { recursive: true, force: true }).catch(() => {});
      throw err;
    } finally {
      if (attached) await this.run('hdiutil', ['detach', mount, '-force'], { timeout: 60000 });
      await fsp.rm(mount, { recursive: true, force: true }).catch(() => {});
    }
    const script = path.join(this.dir, 'install.sh');
    await fsp.writeFile(script, MAC_SWAP, { mode: 0o755 });
    const child = this.spawn('/bin/sh', [script, String(this.pid), target, staged], { detached: true, stdio: 'ignore' });
    child.unref?.();
    return { ok: true, quit: true };
  }
}

module.exports = { Updater, parseRelease, pickAsset, newer, parseVersion, bundlePath, windowsCommand, MAC_SWAP, FEED, CHECK_EVERY };
