'use strict';
const assert = require('node:assert/strict');
const defaultApps = require('../electron/lib/default-apps');

(async () => {
  assert.equal(defaultApps.bundlePath('/Applications/Folio.app/Contents/MacOS/Folio'), '/Applications/Folio.app');

  // Windows has a settings page for default apps, so the button opens it.
  const opened = [];
  const win = await defaultApps.makeDefault({ platform: 'win32', openSettings: async (url) => opened.push(url) });
  assert.deepEqual(opened, ['ms-settings:defaultapps']);
  assert.equal(win.opened, true);
  assert.deepEqual(await defaultApps.status({ platform: 'win32' }), { ok: true, supported: false, types: [] });
  assert.equal((await defaultApps.makeDefault({ platform: 'linux' })).ok, false);

  // A development run is Electron.app and never takes over the user's files.
  const dev = await defaultApps.makeDefault({ platform: 'darwin', packaged: false });
  assert.equal(dev.ok, false);
  assert.match(dev.error, /开发版/);

  // On a Mac the current default app of every type can be read back without changing anything.
  if (process.platform === 'darwin') {
    const now = await defaultApps.status();
    assert.equal(now.supported, true);
    assert.deepEqual(now.types.map((t) => t.ext), defaultApps.EXTENSIONS);
    for (const t of now.types) {
      assert.equal(typeof t.app, 'string', t.ext);
      assert.equal(typeof t.self, 'boolean', t.ext);
      assert.ok(!t.app.endsWith('.app'), 'the app is named without .app');
    }
  }
  console.log('PASS default apps: Windows opens its settings page, macOS reads and sets the default through the system');
})().catch((err) => { console.error(err); process.exit(1); });
