'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const up = require('../electron/lib/updater');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FEED = 'https://example.test/releases/latest';
const payload = Buffer.alloc(300 * 1024, 7);
const digest = 'sha256:' + crypto.createHash('sha256').update(payload).digest('hex');

function release(version = '1.0.2', extra = {}) {
  const asset = (name) => ({ name, size: payload.length, digest, browser_download_url: `https://example.test/download/${name}` });
  return {
    tag_name: `v${version}`, name: version, draft: false, prerelease: false,
    html_url: `https://example.test/releases/v${version}`, body: '## 修复\r\n- 更快的编译',
    assets: [asset(`Folio-${version}-mac-arm64.dmg`), asset(`Folio-${version}-mac-x64.dmg`), asset(`Folio-Setup-${version}.exe`)],
    ...extra
  };
}

/** fetch for a feed and its downloads. `download(url, opts)` returns a Response. */
function fakeFetch({ feed = () => Response.json(release()), download = () => new Response(payload, { headers: { 'content-length': String(payload.length) } }) } = {}) {
  const calls = [];
  const fetch = async (url, opts = {}) => {
    calls.push(url);
    if (url === FEED) return feed(opts);
    return download(url, opts);
  };
  return { fetch, calls };
}

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { data, get: (k, d) => (k in data ? data[k] : d), set: (k, v) => { data[k] = v; } };
}

function updater(dir, opts = {}) {
  const store = opts.store || memoryStore();
  const u = new up.Updater({ version: '1.0.1', packaged: true, dir, platform: 'darwin', arch: 'arm64', feed: FEED, store, ...opts });
  const states = [];
  u.on('state', (s) => states.push(s));
  return { u, states, store };
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-updater-test-'));
  try {
    // Versions and assets.
    assert.equal(up.newer('1.0.2', '1.0.1'), true);
    assert.equal(up.newer('v1.10.0', '1.9.9'), true);
    assert.equal(up.newer('1.0.1', '1.0.1'), false);
    assert.equal(up.newer('1.0.0', '1.0.1'), false);
    assert.equal(up.newer('nightly', '1.0.1'), false);
    const mac = up.parseRelease(release(), { platform: 'darwin', arch: 'arm64' });
    assert.equal(mac.version, '1.0.2');
    assert.equal(mac.asset.name, 'Folio-1.0.2-mac-arm64.dmg');
    assert.equal(mac.asset.sha256, digest.slice(7));
    assert.equal(mac.notes, '## 修复\n- 更快的编译');
    assert.equal(up.parseRelease(release(), { platform: 'darwin', arch: 'x64' }).asset.name, 'Folio-1.0.2-mac-x64.dmg');
    assert.equal(up.parseRelease(release(), { platform: 'win32', arch: 'x64' }).asset.name, 'Folio-Setup-1.0.2.exe');
    assert.equal(up.parseRelease(release(), { platform: 'linux', arch: 'x64' }).asset, null);
    assert.equal(up.parseRelease(release('1.0.2', { prerelease: true }), { platform: 'darwin', arch: 'arm64' }), null);
    // The install is exercised with real folders on every platform, so this is the platform's path.
    assert.equal(up.bundlePath('/Applications/Folio.app/Contents/MacOS/Folio'), path.resolve('/Applications/Folio.app'));
    assert.equal(up.windowsCommand("C:\\Users\\o'neil\\Folio-Setup-1.0.2.exe"),
      "$ErrorActionPreference = 'Stop'; Start-Process -FilePath 'C:\\Users\\o''neil\\Folio-Setup-1.0.2.exe' -ArgumentList '--updated','/S','--force-run' -Verb RunAs");

    // Checking: same version, newer version, and what the user is told when GitHub can't be reached.
    {
      const dir = path.join(root, 'check');
      let { u, store } = updater(dir, { fetch: fakeFetch({ feed: () => Response.json(release('1.0.1')) }).fetch });
      assert.equal((await u.check()).status, 'latest');
      assert.ok(store.data['update.lastCheck'] > 0);
      ({ u } = updater(dir, { fetch: fakeFetch().fetch }));
      const found = await u.check({ auto: true });
      assert.equal(found.status, 'available');
      assert.equal(found.version, '1.0.2');
      assert.equal(found.size, payload.length);
      assert.equal(found.auto, true);
      ({ u } = updater(dir, { fetch: fakeFetch({ feed: () => new Response('{}', { status: 403 }) }).fetch }));
      assert.match((await u.check()).error, /限制/);
      ({ u } = updater(dir, { fetch: async () => { throw new TypeError('fetch failed'); } }));
      assert.match((await u.check()).error, /无法连接 GitHub/);
      ({ u } = updater(dir, { fetch: async () => { throw new Error('net::ERR_PROXY_CONNECTION_FAILED'); } }));
      assert.match((await u.check()).error, /网络或代理/);
    }

    // Downloading: progress, sha256 check, a corrupt download thrown away, cancelling, and a finished
    // download found again by the next check.
    {
      const dir = path.join(root, 'download');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'Folio-1.0.0-mac-arm64.dmg'), 'old installer');
      let { u, states } = updater(dir, { fetch: fakeFetch().fetch });
      await u.check();
      const done = await u.download();
      assert.equal(done.status, 'ready', done.error);
      assert.equal(done.received, payload.length);
      assert.deepEqual(fs.readdirSync(dir), ['Folio-1.0.2-mac-arm64.dmg'], 'only the new installer is kept');
      assert.ok(states.some((s) => s.status === 'downloading'));
      ({ u } = updater(dir, { fetch: fakeFetch().fetch }));
      assert.equal((await u.check()).status, 'ready', 'a verified download is not fetched again');

      fs.rmSync(dir, { recursive: true, force: true });
      ({ u } = updater(dir, { fetch: fakeFetch({ download: () => new Response(Buffer.from('tampered')) }).fetch }));
      await u.check();
      const bad = await u.download();
      assert.equal(bad.status, 'error');
      assert.match(bad.error, /校验不符/);
      assert.deepEqual(fs.readdirSync(dir), [], 'nothing unverified is left');

      const slow = (_url, { signal }) => new Response(new ReadableStream({
        start(c) { c.enqueue(payload.subarray(0, 1024)); signal.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError'))); }
      }));
      ({ u, states } = updater(dir, { fetch: fakeFetch({ download: slow }).fetch }));
      await u.check();
      const pending = u.download();
      await sleep(50);
      u.cancel();
      assert.equal((await pending).status, 'available', 'cancelling goes back to the offer');
      assert.deepEqual(fs.readdirSync(dir), []);

      const noDigest = release();
      for (const a of noDigest.assets) delete a.digest;
      ({ u } = updater(dir, { fetch: fakeFetch({ feed: () => Response.json(noDigest) }).fetch }));
      await u.check();
      assert.match((await u.download()).error, /校验值/, 'an installer GitHub has no checksum for is never run');
    }

    // Installing: never from a development run; Windows asks for UAC through PowerShell and quits.
    {
      const dir = path.join(root, 'win');
      let { u } = updater(dir, { fetch: fakeFetch().fetch, packaged: false });
      await u.check(); await u.download();
      assert.match((await u.install()).error, /开发版/);

      const runs = [];
      let quit = 0;
      let res = { code: 0, stdout: '', stderr: '' };
      const w = updater(dir, { fetch: fakeFetch().fetch, platform: 'win32', arch: 'x64', run: async (exe, args) => { runs.push([exe, ...args]); return res; }, quit: () => quit++ });
      await w.u.check(); await w.u.download();
      const ok = await w.u.install();
      assert.deepEqual(ok, { ok: true, quit: true });
      assert.equal(runs[0][0], 'powershell.exe');
      assert.ok(runs[0].at(-1).includes(`-FilePath '${path.join(dir, 'Folio-Setup-1.0.2.exe').replace(/'/g, "''")}'`));
      assert.ok(runs[0].at(-1).endsWith("-ArgumentList '--updated','/S','--force-run' -Verb RunAs"));
      assert.equal(w.store.data['update.pending'], '1.0.2');
      await sleep(260);
      assert.equal(quit, 1, 'Folio quits so the installer can replace it');

      res = { code: 1, stdout: '', stderr: 'Start-Process : This command cannot be run due to the error: The operation was canceled by the user.' };
      w.u.state.status = 'ready';
      const declined = await w.u.install();
      assert.match(declined.error, /管理员权限/);
      assert.equal(w.u.snapshot().status, 'ready', 'declining UAC keeps the download ready');

      ({ u } = updater(dir, { store: memoryStore({ 'update.pending': '1.0.1' }) }));
      assert.deepEqual(u.takeNotice(), { kind: 'updated', version: '1.0.1' });
      assert.equal(u.takeNotice(), null);
      ({ u } = updater(dir, { store: memoryStore({ 'update.pending': '1.0.2' }) }));
      assert.deepEqual(u.takeNotice(), { kind: 'failed', version: '1.0.2' });
    }

    // macOS: the bundle is checked and staged next to the running app; the DMG is opened instead
    // when Folio cannot replace itself.
    {
      const dir = path.join(root, 'mac-dl');
      const apps = path.join(root, 'Applications');
      const target = path.join(apps, 'Folio.app');
      fs.mkdirSync(path.join(target, 'Contents', 'MacOS'), { recursive: true });
      fs.writeFileSync(path.join(target, 'marker'), 'old');
      let plist = { CFBundleIdentifier: 'app.folio.editor', CFBundleShortVersionString: '1.0.2' };
      const runs = [];
      const run = async (exe, args) => {
        runs.push(exe);
        if (exe === 'hdiutil' && args[0] === 'attach') {
          const mount = args[args.indexOf('-mountpoint') + 1];
          fs.mkdirSync(path.join(mount, 'Folio.app', 'Contents'), { recursive: true });
          fs.writeFileSync(path.join(mount, 'Folio.app', 'marker'), 'new');
          fs.symlinkSync('/Applications', path.join(mount, 'Applications'));
        }
        if (exe === 'plutil') return { code: 0, stdout: plist[args[1]] + '\n', stderr: '' };
        if (exe === 'ditto') fs.cpSync(args[0], args[1], { recursive: true });
        return { code: 0, stdout: '', stderr: '' };
      };
      const spawned = [];
      const m = updater(dir, { fetch: fakeFetch().fetch, execPath: path.join(target, 'Contents', 'MacOS', 'Folio'), run, pid: 4242, spawn: (...a) => { spawned.push(a); return { unref() {} }; }, quit: () => {} });
      await m.u.check(); await m.u.download();
      assert.deepEqual(await m.u.install(), { ok: true, quit: true });
      const staged = path.join(apps, '.Folio-1.0.2.app');
      assert.equal(fs.readFileSync(path.join(staged, 'marker'), 'utf8'), 'new');
      assert.deepEqual(runs, ['hdiutil', 'plutil', 'plutil', 'codesign', 'ditto', 'hdiutil']);
      assert.deepEqual(spawned[0].slice(0, 2), ['/bin/sh', [path.join(dir, 'install.sh'), '4242', target, staged]]);
      assert.equal(spawned[0][2].detached, true);
      assert.equal(fs.readFileSync(path.join(dir, 'install.sh'), 'utf8'), up.MAC_SWAP);

      fs.rmSync(staged, { recursive: true, force: true });
      plist = { CFBundleIdentifier: 'com.example.other', CFBundleShortVersionString: '1.0.2' };
      m.u.state.status = 'ready';
      assert.match((await m.u.install()).error, /不是 Folio/);
      assert.ok(!fs.existsSync(staged), 'a rejected bundle is not left behind');
      assert.equal(m.u.snapshot().status, 'ready');

      const opened = [];
      const vol = updater(dir, { fetch: fakeFetch().fetch, execPath: '/Volumes/Folio 1.0.1/Folio.app/Contents/MacOS/Folio', open: async (f) => { opened.push(f); return ''; } });
      await vol.u.check();
      const manual = await vol.u.install();
      assert.equal(manual.manual, true);
      assert.deepEqual(opened, [path.join(dir, 'Folio-1.0.2-mac-arm64.dmg')]);
      assert.equal(vol.u.snapshot().status, 'manual');
      assert.match(vol.u.snapshot().reason, /拖到/);

      if (process.platform !== 'win32' && process.getuid?.() !== 0) {
        fs.chmodSync(apps, 0o555);
        const ro = updater(dir, { fetch: fakeFetch().fetch, execPath: path.join(target, 'Contents', 'MacOS', 'Folio'), open: async () => '' });
        await ro.u.check();
        assert.match((await ro.u.install()).reason, /没有权限/);
        fs.chmodSync(apps, 0o755);
      }
    }

    // The swap helper itself: waits for Folio to exit, swaps, and restores the old app on failure.
    if (process.platform !== 'win32') {
      const apps = path.join(root, 'swap');
      const target = path.join(apps, 'Folio.app');
      const staged = path.join(apps, '.Folio-1.0.2.app');
      const script = path.join(root, 'install.sh');
      fs.writeFileSync(script, up.MAC_SWAP, { mode: 0o755 });
      const bundle = (dir, marker) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'marker'), marker); };
      bundle(target, 'old'); bundle(staged, 'new');
      // Run asynchronously so Node reaps the stand-in for Folio when it exits (a zombie still answers kill -0).
      const sh = (args) => new Promise((resolve) => {
        const child = spawn('/bin/sh', args);
        let err = '';
        child.stderr.on('data', (d) => { err += d; });
        child.on('close', (status) => resolve({ status, stderr: err }));
      });
      const folio = spawn('sleep', ['0.6']);
      const started = Date.now();
      const swap = await sh([script, String(folio.pid), target, staged, '--no-open']);
      assert.equal(swap.status, 0, swap.stderr);
      assert.ok(Date.now() - started >= 500, 'waits until Folio has quit');
      assert.equal(fs.readFileSync(path.join(target, 'marker'), 'utf8'), 'new');
      assert.deepEqual(fs.readdirSync(apps), ['Folio.app'], 'no staged copy or backup left');

      const fail = await sh([script, '999999', target, path.join(apps, '.missing.app'), '--no-open']);
      assert.notEqual(fail.status, 0);
      assert.equal(fs.readFileSync(path.join(target, 'marker'), 'utf8'), 'new', 'the running app is put back');
      assert.deepEqual(fs.readdirSync(apps), ['Folio.app']);
    }
    console.log('PASS updater: versions/assets, check/latest/errors, verified download/cancel/reuse, Windows UAC install, macOS staged swap and DMG fallback');
  } finally {
    try { fs.chmodSync(path.join(root, 'Applications'), 0o755); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch((err) => { console.error(err); process.exit(1); });
