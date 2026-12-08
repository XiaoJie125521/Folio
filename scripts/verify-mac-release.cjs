'use strict';
/**
 * Checks every release/*.dmg the way the in-app updater will (electron/lib/updater.js installMac):
 * the app inside must be Folio, carry this package's version, and pass
 * `codesign --verify --deep --strict`. The v1.0.4 disk images were unsigned and every installed
 * copy refused them as an update; this makes that a failed build instead.
 *
 *   npm run dist:mac && node scripts/verify-mac-release.cjs
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const release = path.join(root, pkg.build.directories.output);
const dmgs = fs.existsSync(release) ? fs.readdirSync(release).filter((n) => n.endsWith('.dmg')) : [];
if (!dmgs.length) { console.error('No disk image in', release, '- run npm run dist:mac first.'); process.exit(1); }

const run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' });
let failed = false;
for (const dmg of dmgs) {
  const mount = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-verify-'));
  const attach = run('hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mount, path.join(release, dmg)]);
  if (attach.status !== 0) { console.error(dmg, 'cannot be opened:', attach.stderr.trim()); failed = true; continue; }
  try {
    const app = fs.readdirSync(mount).find((n) => n.endsWith('.app'));
    const plist = app && path.join(mount, app, 'Contents', 'Info.plist');
    const read = (key) => run('plutil', ['-extract', key, 'raw', '-o', '-', plist]).stdout.trim();
    const problems = [];
    if (!app) problems.push('no .app inside');
    else {
      if (read('CFBundleIdentifier') !== pkg.build.appId) problems.push('bundle id is not ' + pkg.build.appId);
      if (read('CFBundleShortVersionString') !== pkg.version) problems.push('version is not ' + pkg.version);
      const sign = run('codesign', ['--verify', '--deep', '--strict', path.join(mount, app)]);
      if (sign.status !== 0) problems.push('signature rejected: ' + sign.stderr.trim());
    }
    if (problems.length) { failed = true; console.error(dmg + ':', problems.join('; ')); }
    else console.log(dmg + ': the updater will accept it');
  } finally {
    run('hdiutil', ['detach', mount, '-quiet']);
  }
}
process.exit(failed ? 1 : 0);
