'use strict';
/**
 * "Open with Folio" for the file types Folio edits. Windows has a settings page for it, so the
 * button opens that page. macOS has none: the default app is set per type in Finder's Get Info,
 * so Folio sets itself through Launch Services instead, the same call Get Info → Change All makes.
 */
const { execFile } = require('node:child_process');
const path = require('node:path');

const EXTENSIONS = ['tex', 'ltx', 'sty', 'cls', 'bib', 'md'];

// JavaScript for Automation, run by osascript. It prints, for each extension, the app that
// opens it now; with "set" it first makes the given app the default for every role.
const SCRIPT = `
ObjC.import('AppKit');
ObjC.import('CoreServices');
function run(argv) {
  const [mode, bundlePath, ...exts] = argv;
  const ws = $.NSWorkspace.sharedWorkspace;
  const UTType = $.NSClassFromString('UTType');
  const self = $.NSBundle.bundleWithPath(bundlePath).bundleIdentifier;
  return JSON.stringify(exts.map((ext) => {
    const type = UTType.typeWithFilenameExtension(ext);
    const status = mode === 'set' ? $.LSSetDefaultRoleHandlerForContentType(type.identifier, $.kLSRolesAll, self) : 0;
    const url = ws.URLForApplicationToOpenContentType(type);
    const app = url.isNil() ? '' : url.path.js;
    const id = app ? $.NSBundle.bundleWithPath(app).bundleIdentifier : null;
    return { ext, status, app, self: !!id && !id.isNil() && id.js === self.js };
  }));
}`;

/** The .app bundle around this Electron executable (…/Folio.app/Contents/MacOS/Folio). It is a
 *  macOS path, so it is resolved the POSIX way wherever the code runs. */
function bundlePath(execPath = process.execPath) {
  return path.posix.resolve(execPath, '..', '..', '..');
}

function runScript(mode, bundle, extensions) {
  return new Promise((resolve, reject) => {
    execFile('osascript', ['-l', 'JavaScript', '-e', SCRIPT, mode, bundle, ...extensions], { timeout: 15000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message).trim()));
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error('无法读取默认应用')); }
    });
  });
}

function describe(rows) {
  return rows.map(({ ext, app, self, status }) => ({ ext, self, status, app: app ? path.basename(app, '.app') : '' }));
}

/** Which app opens each type now. Only macOS can answer; elsewhere the list is empty. */
async function status({ platform = process.platform, execPath, extensions = EXTENSIONS } = {}) {
  if (platform !== 'darwin') return { ok: true, supported: false, types: [] };
  return { ok: true, supported: true, types: describe(await runScript('get', bundlePath(execPath), extensions)) };
}

/** Makes Folio the default app (macOS), or opens Windows' Default apps page. */
async function makeDefault({ platform = process.platform, execPath, packaged = true, openSettings, extensions = EXTENSIONS } = {}) {
  if (platform === 'win32') {
    await openSettings('ms-settings:defaultapps');
    return { ok: true, opened: true };
  }
  if (platform !== 'darwin') return { ok: false, error: '此系统请在文件管理器里设置默认应用' };
  // An unpackaged run is Electron.app, which must not take over the user's files.
  if (!packaged) return { ok: false, error: '开发版不能设为默认应用，请用安装后的 Folio' };
  const types = describe(await runScript('set', bundlePath(execPath), extensions));
  const failed = types.filter((t) => t.status !== 0 || !t.self);
  return failed.length
    ? { ok: false, types, error: `${failed.map((t) => '.' + t.ext).join(' ')} 没有改成 Folio` }
    : { ok: true, types };
}

module.exports = { EXTENSIONS, bundlePath, status, makeDefault };
