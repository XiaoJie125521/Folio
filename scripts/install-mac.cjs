/**
 * Builds the macOS app and installs it into /Applications.
 *
 *   npm run app:mac                    build, then replace /Applications/Folio.app
 *   npm run app:mac -- --no-install    build only, into release/mac-<arch>/
 *
 * It packages the Electron already in node_modules, so nothing is downloaded, and signs the app
 * ad hoc, which Apple Silicon needs before it will launch an unsigned build. It will not replace
 * the installed app while that app is running, so unsaved work is never cut off.
 */
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
const name = require(path.join(root, 'package.json')).build.productName;
const built = path.join(root, 'release', arch === 'arm64' ? 'mac-arm64' : 'mac', `${name}.app`);
const target = path.join('/Applications', `${name}.app`);
const install = !process.argv.includes('--no-install');

const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit' });

if (install && spawnSync('pgrep', ['-f', `${target}/Contents/MacOS/`]).status === 0) {
  console.error(`${name} is open. Quit it, then run this again.`);
  process.exit(1);
}

run('npm', ['run', 'build']);
run(path.join(root, 'node_modules', '.bin', 'electron-builder'), [
  '--mac', 'dir', `--${arch}`, '--publish', 'never',
  '-c.electronDist=node_modules/electron/dist',
  '-c.mac.identity=null'
]);
run('codesign', ['--force', '--deep', '--sign', '-', built]);
run('codesign', ['--verify', '--deep', '--strict', built]);

if (!install) {
  console.log('built:', built);
  process.exit(0);
}
fs.rmSync(target, { recursive: true, force: true });
run('ditto', [built, target]);
console.log('installed:', target);
