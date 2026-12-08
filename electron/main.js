'use strict';
/**
 * Folio — Electron main process.
 * Serves the bundled UI over a privileged app:// protocol, wires IPC to the
 * TeX toolchain, keeps settings/history/state and supports screenshot capture
 * for automated visual verification.
 */
const { app, BrowserWindow, ipcMain, protocol, net, session, shell, dialog: electronDialog, clipboard, Menu, nativeTheme, safeStorage, systemPreferences } = require('electron');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');

const { Store } = require('./lib/store');
const { killAll } = require('./lib/run');
const { ProjectService } = require('./lib/fsops');
const { TexEnv } = require('./lib/texenv');
const { CodeTools } = require('./lib/code-tools');
const { Compiler } = require('./lib/compiler');
const { History } = require('./lib/history');
const { AiService } = require('./lib/ai');
const { AiHistory } = require('./lib/ai-history');
const { Overleaf } = require('./lib/overleaf');
const { OverleafSession } = require('./lib/overleaf-session');
const { OverleafLiveManager } = require('./lib/overleaf-live');
const { GitService, findGit } = require('./lib/git');
const { searchProject, replaceProject } = require('./lib/search');
const { scanVault } = require('./lib/notes');
const {launchTargets,resolveOpenTarget}=require('./lib/open-target');
const defaultApps = require('./lib/default-apps');
const { WordExport, flatten: flattenTex } = require('./lib/word-export');
const { Updater } = require('./lib/updater');

const { registerProtocols } = require('./lib/protocols');
const pdfAnnotations = require('./lib/pdf-annotations');
const i18n = require('./lib/i18n');
// Electron's own modules are left untouched; dialogs and menus go through these translating wrappers.
const dialog = i18n.wrapDialog(electronDialog);
const DIST = path.join(__dirname, '..', 'dist');
app.setName('Folio');
const isMac = process.platform === 'darwin';
if (isMac) {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  dirs.push('/Library/TeX/texbin', path.join(os.homedir(), 'Library/TinyTeX/bin/universal-darwin'),
    '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin');
  process.env.PATH = [...new Set(dirs)].join(path.delimiter);
}
// Packaged builds keep the stable %APPDATA%\\Folio store (settings survive updates).
// Development runs use an isolated store, and tests can override it explicitly.
function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (err) { console.error('[userData]', dir, err.message); }
  return fs.existsSync(dir);
}
// app.setPath only takes absolute paths, so resolve a relative FOLIO_USER_DATA against the cwd.
let USER_DATA =
  (process.env.FOLIO_USER_DATA && path.resolve(process.env.FOLIO_USER_DATA)) ||
  (app.isPackaged ? app.getPath('userData') : path.join(app.getPath('appData'), 'Folio-dev'));
// Development runs fall back to a project-local store when the AppData folder cannot be created
// (seen on machines where security software blocks the unpackaged electron.exe there).
if (!ensureDir(USER_DATA) && !app.isPackaged && !process.env.FOLIO_USER_DATA) {
  USER_DATA = path.join(__dirname, '..', '.tmp', 'dev-profile');
  ensureDir(USER_DATA);
  console.warn('[userData] using', USER_DATA);
}
app.setPath('userData',USER_DATA);
const cliBuild=process.argv.includes('--build');
const pendingOpenTargets=launchTargets(process.argv.slice(app.isPackaged?1:2));
const primaryInstance=cliBuild||app.requestSingleInstanceLock({openTargets:pendingOpenTargets});
if(!primaryInstance)app.quit();
let initialFile='';
app.on('second-instance',(_event,args,cwd,data)=>{
  // Chromium can reorder arguments and append the app directory on Windows.
  const targets=Array.isArray(data?.openTargets)?data.openTargets.filter(file=>typeof file==='string'):launchTargets(args.slice(app.isPackaged?1:2),cwd);
  if(win&&!win.isDestroyed()){if(win.isMinimized())win.restore();win.show();win.focus();}
  if(ready)for(const file of targets)send('app:open-target',file);else pendingOpenTargets.push(...targets);
});
app.on('open-file',(event,file)=>{event.preventDefault();if(ready)send('app:open-target',file);else {
  pendingOpenTargets.push(file);
  if (!win && app.isReady() && windowInitialized) createWindow();
}});

// ---------------------------------------------------------------- CLI options
const argv = process.argv.slice(1);
function arg(name, fallback = '') {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  const idx = hit.indexOf('=');
  if(idx>=0)return hit.slice(idx+1);
  const next=argv[argv.indexOf(hit)+1];return next&&!next.startsWith('-')?next:'1';
}

const capture = {
  enabled: argv.includes('--capture') || argv.some((a) => a.startsWith('--capture=')),
  out: arg('capture', '').startsWith('--') ? '' : arg('capture', ''),
  delay: Number(arg('capture-delay', '1600')) || 1600,
  view: arg('view', ''),
  subview: arg('subview', ''),
  theme: arg('theme', ''),
  width: Number(arg('width', '1600')) || 1600,
  height: Number(arg('height', '1000')) || 1000,
  project: arg('project', ''),
  zoom: arg('zoom', '')
};
if (capture.enabled && capture.out && !path.isAbsolute(capture.out)) capture.out = path.resolve(capture.out);
if (capture.enabled) app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

// --------------------------------------------------------------- scheme setup
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true }
  },
  {
    scheme: 'asset',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, bypassCSP: true }
  }
]);

// -------------------------------------------------------------------- services
const store = new Store(USER_DATA);
i18n.setLanguage(store.get('general.language', 'zh-CN'));
const project = new ProjectService(store, USER_DATA);
if(cliBuild)project.pushRecent=()=>{};
const tex = new TexEnv(store, USER_DATA);
const history = new History('', path.join(USER_DATA, 'history'));
const ai = new AiService(store);
const aiHistory = new AiHistory(path.join(USER_DATA, 'ai-history.json'));
let git = new GitService(project);
let win = null;
let pdfPopoutWin = null;
let lastPopoutPdf = null;
let ready = false;
let windowInitialized = false;
const overleafSession = new OverleafSession(() => win,path.join(USER_DATA,'overleaf','browser'));
const overleaf = new Overleaf({dir:path.join(USER_DATA,'overleaf'),transport:overleafSession});

function send(channel, payload) {
  if (win && !win.isDestroyed()) {
    try { win.webContents.send(channel, payload); } catch {}
  }
}

const overleafLive = new OverleafLiveManager({
  session: overleafSession,
  cacheDir: path.join(USER_DATA, 'overleaf', 'compile'),
  emitToRenderer: (event) => send('overleaf:liveEvent', event)
});

const compiler = new Compiler({ store, project, tex, history, send, fallbackCacheRoot: USER_DATA });
const wordExport = new WordExport({ project, compiler, tex, dataDir: USER_DATA });
const updater = new Updater({
  version: app.getVersion(),
  packaged: app.isPackaged,
  dir: path.join(USER_DATA, 'updates'),
  store,
  feed: process.env.FOLIO_UPDATE_FEED || undefined,
  arch: process.arch === 'x64' && app.runningUnderARM64Translation ? 'arm64' : process.arch,
  fetch: (url, opts) => net.fetch(url, opts),
  open: (file) => shell.openPath(file),
  quit: () => app.quit()
});
updater.on('state', (state) => send('update:state', state));
const { LtexService } = require('./lib/ltex');
const ltex = new LtexService({ store, userData: USER_DATA });
ltex.on('diagnostics', (payload) => send('grammar:diagnostics', payload));
ltex.on('status', (status) => send('grammar:status', status));
let grammarConfig = JSON.stringify(store.get('grammar', {}));
handle('grammar:status', () => ltex.status());
handle('grammar:update', async (file, text) => {
  if (!store.get('grammar.enabled', true)) return { ok: false, error: '语法检查已关闭' };
  try { return await ltex.update(file, text); } catch (err) { return { ok: false, error: err.message, code: err.code || '' }; }
});
handle('grammar:close', (file) => { ltex.close(file); return { ok: true }; });
handle('grammar:codeActions', async (file, diagnostic) => {
  try { return { ok: true, actions: await ltex.codeActions(file, diagnostic) }; } catch (err) { return { ok: false, error: err.message, actions: [] }; }
});
handle('grammar:restart', () => { ltex.stop(); return { ok: true }; });
const { AgentSession } = require('./lib/agent-session');
const agentSession = new AgentSession(send, USER_DATA, url => shell.openExternal(url));
handle('agent:list', () => agentSession.list());
const { LiveAgentWorkspace } = require('./lib/overleaf-agent');
const liveAgent = new LiveAgentWorkspace({ live: overleafLive, dir: path.join(USER_DATA, 'overleaf', 'agent') });
// In Overleaf live mode there is no project folder: the agent works in a local copy of the cloud project.
const agentRoot = () => overleafLive.active ? liveAgent.root() : project.root;
let agentPreparing = false;
handle('agent:models', (id, refresh) => agentSession.models(id,agentRoot(),refresh === true));
handle('agent:environment', () => agentSession.environment());
handle('agent:status', id => agentSession.status(id));
handle('agent:login-code', code => agentSession.loginCode(code));
handle('agent:history', id => agentSession.history(id, agentRoot()));
handle('agent:workspace', () => {
  const live = overleafLive.state();
  return overleafLive.active
    ? { root: liveAgent.root(), live: true, name: live.name || 'Overleaf', writable: Boolean(live.writable) }
    : { root: project.root || '', live: false, name: '', writable: true };
});
handle('agent:start', async (id,kind,request) => {
  if (kind !== 'message' || !overleafLive.active) return agentSession.start(id, project.root,kind,{...request,cacheDir:project.root ? compiler.cacheDir() : ''});
  if (agentPreparing || agentSession.job) throw Error('请先结束当前操作');
  agentPreparing = true;
  let prepared;
  try { prepared = await liveAgent.prepare(); } finally { agentPreparing = false; }
  const result = agentSession.start(id, prepared.root, kind, {...request, cacheDir:''});
  return prepared.skipped.length ? {...result, skipped:prepared.skipped} : result;
});
handle('agent:livePending', () => liveAgent.pending());
handle('agent:livePush', files => {
  if (agentSession.job || agentPreparing) throw Error('Agent 仍在运行，请等它结束后再推送');
  return liveAgent.push(files);
});
handle('agent:liveDiscard', files => {
  if (agentSession.job || agentPreparing) throw Error('Agent 仍在运行，请等它结束后再操作');
  return liveAgent.discard(files);
});
handle('agent:stop', () => agentSession.stop());
const codeTools = new CodeTools({ tex, store, project, userData: USER_DATA });

// --------------------------------------------------------------------- window
function createWindow() {
  const saved = store.get('ui.window', null);
  const bounds = capture.enabled
    ? { width: capture.width, height: capture.height }
    : { width: saved?.width || 1480, height: saved?.height || 920, x: saved?.x, y: saved?.y };

  const appearance = store.get('appearance') || {};
  const initialStyle = uiStyleOf(appearance);
  const rawTheme = (capture.enabled && capture.theme) || appearance.theme || 'dark';
  const initialTheme = rawTheme === 'system'
    ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
    : (rawTheme === 'light' ? 'light' : 'dark');
  const initialBg = windowBackground(initialStyle, initialTheme);
  const glass = windowGlassOn(appearance);

  win = new BrowserWindow({
    ...bounds,
    minWidth: 900,
    minHeight: 680,
    show: false,
    frame: isMac,
    ...(isMac && { titleBarStyle: 'hiddenInset', trafficLightPosition: trafficLights((appearance.uiScale || 90) / 100) }),
    // the system's window material shows through the frame; see applyWindowLook
    ...(glass && { vibrancy: GLASS_MATERIAL, visualEffectState: 'active' }),
    backgroundColor: glass ? GLASS_CLEAR : initialBg,
    title: 'Folio',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webviewTag: false,
      backgroundThrottling: false
    }
  });
  guardFullscreenAnimation(win);

  const query = new URLSearchParams();
  query.set('bootStyle', initialStyle);
  query.set('bootTheme', initialTheme);
  if (glass) query.set('bootGlass', '1');
  watchSystemAccent();
  if (appearance.compact) query.set('bootCompact', '1');
  if (appearance.reduceMotion) query.set('bootReduceMotion', '1');
  if (['full', 'subtle', 'off'].includes(appearance.effects)) query.set('bootEffects', appearance.effects);
  if (capture.enabled) {
    query.set('capture', '1');
    if (capture.view) query.set('view', capture.view);
    if (capture.subview) query.set('subview', capture.subview);
    if (capture.theme) query.set('theme', capture.theme);
    if (capture.zoom) query.set('zoom', capture.zoom);
  }
  const qs = query.toString();
  win.loadURL('app://folio/index.html' + (qs ? '?' + qs : ''));

  win.webContents.on('console-message', (event, level, message, line, sourceId) => {
    if (capture.enabled) console.log('[renderer]', level, message, line ? sourceId + ':' + line : '');
  });
  win.webContents.on('render-process-gone', (e, details) => console.error('[renderer-gone]', details));

  let shown = false;
  let showFallback = null;
  const revealWindow = () => {
    if (shown || !win || win.isDestroyed()) return;
    shown = true;
    if (showFallback) { clearTimeout(showFallback); showFallback = null; }
    win.show();
    if (capture.enabled) win.setBounds({ x: 0, y: 0, width: capture.width, height: capture.height });
  };
  win._revealWindow = revealWindow;
  win.once('ready-to-show', () => {
    if (!shown && !showFallback) showFallback = setTimeout(revealWindow, 1200);
  });

  const persist = () => {
    if (!win || win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return;
    store.set('ui.window', win.getBounds());
  };
  win.on('resize', debounce(persist, 400));
  win.on('move', debounce(persist, 400));
  win.on('maximize', () => send('window:state', { maximized: true }));
  win.on('unmaximize', () => send('window:state', { maximized: false }));
  win.webContents.on('did-start-navigation', (_event,_url,inPlace,mainFrame) => { if (mainFrame && !inPlace) agentSession.stop(); });
  win.on('closed', () => {
    agentSession.stop();
    void overleafLive.disconnect().catch(() => {});
    if (pdfPopoutWin && !pdfPopoutWin.isDestroyed()) {
      try { pdfPopoutWin.close(); } catch {}
    }
    pdfPopoutWin = null;
    win = null;
    ready = false;
  });
  win.webContents.on('will-prevent-unload', event => {
    const response = dialog.showMessageBoxSync(win, {
      type: 'warning', title: '未保存的修改',
      message: '有未保存的文件，仍要退出或重新载入吗？',
      detail: '选择取消后，可先保存所有文件。',
      buttons: ['取消', '放弃修改并继续'], defaultId: 0, cancelId: 0, noLink: true
    });
    if (response === 1) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('app://')) event.preventDefault();
  });

  // clipboard images pasted as files (Electron handles clipboard.readImage via IPC)
  win.webContents.on('before-input-event', (event, input) => {
    if (input.key === 'F12' && input.type === 'keyDown') {
      win.webContents.toggleDevTools();
      event.preventDefault();
    }
  });
}

// ----------------------------------------------------------- full screen (macOS)
// macOS animates into and out of full screen (about 0.7 s) and Electron queues a change that
// arrives mid-animation. With the page's Fullscreen API that goes wrong both ways:
//  - leaving while the window is still entering (Esc, document.exitFullscreen()): the window
//    leaves, but the page is never told, so document.fullscreenElement stays set and the
//    exitFullscreen() promise never settles;
//  - entering while the window is still leaving: the window throws the page out of full screen
//    again when that animation ends (a presentation started right after leaving closes at once).
// So page requests for full screen wait until the window has settled, and after each animation
// Chromium resends the page its view properties, which carry the real full-screen state.
const fullscreenGuards = new WeakMap();
const FULLSCREEN_HOLD_LIMIT = 2500; // never hold a request longer than this, whatever happens

function guardFullscreenAnimation(w) {
  if (!isMac) return;
  let settled = w.isFullScreen(); // state after the last finished animation
  let exitQueued = false;         // page left while the window was still entering
  let held = [];
  let limit = null;
  // isFullScreen() flips when an animation starts; a queued exit starts only after the enter ends.
  const animating = () => exitQueued || w.isFullScreen() !== settled;
  const finish = () => {
    clearTimeout(limit); limit = null;
    exitQueued = false;
    const grants = held; held = [];
    if (w.isDestroyed() || w.webContents.isDestroyed()) return;
    // Re-applying the zoom level makes Chromium resend the view properties; nothing else changes.
    w.webContents.setZoomLevel(w.webContents.getZoomLevel());
    for (const grant of grants) grant(true);
  };
  const onSettled = (state) => {
    settled = state;
    if (!state) exitQueued = false;
    // Electron starts a queued animation right after this event; decide once it has.
    setImmediate(() => { if (!w.isDestroyed() && !animating()) finish(); });
  };
  w.on('enter-full-screen', () => onSettled(true));
  w.on('leave-full-screen', () => onSettled(false));
  w.webContents.on('leave-html-full-screen', () => { if (!settled && w.isFullScreen()) exitQueued = true; });
  w.on('closed', () => { clearTimeout(limit); held = []; });
  fullscreenGuards.set(w.webContents, {
    animating,
    hold(grant) {
      held.push(grant);
      if (!limit) limit = setTimeout(finish, FULLSCREEN_HOLD_LIMIT);
    }
  });
}

function handlePermissionRequest(contents, permission, callback) {
  const guard = permission === 'fullscreen' && fullscreenGuards.get(contents);
  if (guard && guard.animating()) { guard.hold(callback); return; }
  // Everything else keeps Electron's behaviour without a handler.
  callback(true);
}

function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// ---------------------------------------------------------------- app protocol
app.whenReady().then(async () => {
  if(!primaryInstance)return;
  store.enableEncryption(safeStorage);
  if(cliBuild&&!pendingOpenTargets.length){console.error('请指定 --project=<项目目录或主文档>');app.exit(2);return;}
  registerProtocols(protocol, DIST);

  const cliTarget=pendingOpenTargets.shift();
  const cliProject = capture.project || cliTarget;
  if (cliProject) {
    try {
      const target=await resolveOpenTarget(cliProject);
      if(target.kind!=='pdf'){await project.open(target.root);if(target.rootFile)project.rootFile=target.rootFile;}
      initialFile=target.file||'';
    } catch (err) { pendingOpenTargets.unshift(cliProject);console.error('[startup] project open failed', err.message); }
  } else if (store.get('general.reopenLastProject', false)) {
    const last = store.get('ui.lastProject', '');
    if (last && fs.existsSync(last)) {
      try { await project.open(last); } catch {}
    }
  }
  tex.detect();
  try { ai.ensureBuiltinSkill(path.join(__dirname, '..', 'skills', 'lieflat-less-ai-tone.md')); } catch (err) { console.warn('[skill]', err.message); }
  tex.version().then((v) => { if(v){tex.cache.version = v; tex._writeCache();} }).catch(() => {});
  history.setRoot(project.root, store.get('files.historyMaxDays', 14));

  if(cliBuild){
    try{const result=await compiler.build({engine:arg('engine','')||undefined});console.log(JSON.stringify(result));app.exit(result.ok?0:1);}
    catch(error){console.error(error.message);app.exit(1);}return;
  }

  if (isMac) session.defaultSession.setPermissionRequestHandler(handlePermissionRequest);
  createWindow();
  windowInitialized = true;
  setupMenu();
  updater.start();

  app.on('activate', () => {
    if (!win) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (store.get('build.cleanOnExit', false)) {
    try { compiler.clean(false); } catch {}
  }
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  // TeX and other helpers run in their own process group; stop them so none outlive the app.
  try { compiler.stop(); } catch {}
  try { ltex.stop(); } catch {}
  try { killAll(); } catch {}
  try { updater.stop(); } catch {}
  try {
    if (win && !win.isDestroyed() && !win.isMaximized()) store.set('ui.window', win.getBounds());
  } catch {}
});

function setupMenu() {
  const template = [
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { role: 'resetZoom', label: '重置缩放' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'toggleDevTools', label: '开发者工具', accelerator: 'F12' }
      ]
    }
  ];
  if (isMac) {
    template.unshift({ role: 'appMenu' });
    template.push({ role: 'windowMenu' });
  }
  const menu = Menu.buildFromTemplate(i18n.menu(template));
  Menu.setApplicationMenu(menu);
  if (win) win.setMenuBarVisibility(false);
}

// ------------------------------------------------------------------ IPC utils
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      const fromMain = win && event.senderFrame === win.webContents.mainFrame;
      const fromPopout = pdfPopoutWin && !pdfPopoutWin.isDestroyed() && event.senderFrame === pdfPopoutWin.webContents.mainFrame;
      if (!fromMain && !fromPopout) throw Error('无效的窗口请求');
      return await fn(...args);
    } catch (err) {
      console.error(`[ipc] ${channel}`, err);
      return { ok: false, error: err.message || String(err) };
    }
  });
}

function sendToPopout(channel, payload) {
  if (pdfPopoutWin && !pdfPopoutWin.isDestroyed()) {
    try { pdfPopoutWin.webContents.send(channel, payload); } catch {}
  }
}

function openPdfPopoutWindow(payload = {}) {
  lastPopoutPdf = { ...payload };
  if (pdfPopoutWin && !pdfPopoutWin.isDestroyed()) {
    if (pdfPopoutWin.isMinimized()) pdfPopoutWin.restore();
    pdfPopoutWin.show();
    pdfPopoutWin.focus();
    if (payload.title) pdfPopoutWin.setTitle(payload.title);
    sendToPopout('pdf:popoutUpdate', lastPopoutPdf);
    return { ok: true };
  }

  const saved = store.get('ui.pdfPopoutWindow', null);
  const appearance = store.get('appearance') || {};
  const style = uiStyleOf(appearance);
  const rawTheme = appearance.theme || 'dark';
  const theme = rawTheme === 'system'
    ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
    : (rawTheme === 'light' ? 'light' : 'dark');
  const bg = windowBackground(style, theme);

  pdfPopoutWin = new BrowserWindow({
    width: saved?.width || 880,
    height: saved?.height || 980,
    ...(typeof saved?.x === 'number' && typeof saved?.y === 'number' ? { x: saved.x, y: saved.y } : {}),
    minWidth: 420,
    minHeight: 420,
    show: false,
    frame: true,
    autoHideMenuBar: true,
    backgroundColor: bg,
    title: payload.title || 'PDF 预览 — Folio',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webviewTag: false,
      backgroundThrottling: false
    }
  });
  guardFullscreenAnimation(pdfPopoutWin);

  const query = new URLSearchParams({
    pdfPopout: '1',
    bootStyle: style,
    bootTheme: theme
  });
  if (appearance.compact) query.set('bootCompact', '1');
  if (appearance.reduceMotion) query.set('bootReduceMotion', '1');
  if (['full', 'subtle', 'off'].includes(appearance.effects)) query.set('bootEffects', appearance.effects);
  pdfPopoutWin.loadURL('app://folio/index.html?' + query.toString());

  pdfPopoutWin.once('ready-to-show', () => {
    pdfPopoutWin?.show();
  });
  pdfPopoutWin.webContents.once('did-finish-load', () => {
    if (lastPopoutPdf) sendToPopout('pdf:popoutUpdate', lastPopoutPdf);
  });

  const persistPopout = () => {
    if (!pdfPopoutWin || pdfPopoutWin.isDestroyed() || pdfPopoutWin.isMaximized() || pdfPopoutWin.isFullScreen()) return;
    store.set('ui.pdfPopoutWindow', pdfPopoutWin.getBounds());
  };
  pdfPopoutWin.on('resize', debounce(persistPopout, 400));
  pdfPopoutWin.on('move', debounce(persistPopout, 400));
  pdfPopoutWin.on('closed', () => { pdfPopoutWin = null; });
  return { ok: true };
}

function broadcastSettings() {
  send('settings:changed', store.all());
  sendToPopout('settings:changed', store.all());
}

handle('pdf:popoutOpen', async (payload) => openPdfPopoutWindow(payload || {}));
handle('pdf:popoutUpdate', async (payload) => {
  lastPopoutPdf = payload || lastPopoutPdf;
  if (pdfPopoutWin && !pdfPopoutWin.isDestroyed()) {
    if (payload?.title) pdfPopoutWin.setTitle(payload.title);
    sendToPopout('pdf:popoutUpdate', lastPopoutPdf);
  }
  return { ok: true, open: Boolean(pdfPopoutWin && !pdfPopoutWin.isDestroyed()) };
});
handle('pdf:popoutClose', async () => {
  if (pdfPopoutWin && !pdfPopoutWin.isDestroyed()) pdfPopoutWin.close();
  return { ok: true };
});
handle('pdf:popoutState', async () => ({ ok: true, pdf: lastPopoutPdf }));
handle('pdf:popoutGoto', async (loc) => {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.focus();
    send('pdf:popoutGoto', loc);
  }
  return { ok: true };
});
handle('pdf:popoutFlash', async (target) => {
  sendToPopout('pdf:popoutFlash', target);
  return { ok: true };
});

handle('overleaf:login',async()=>{if(overleaf.busy)throw Error('请等待当前 Overleaf 操作完成');await overleafSession.login(()=>send('overleaf:loginComplete',{ok:true}));return {ok:true};});
handle('overleaf:logout',async()=>{if(overleaf.busy)throw Error('请等待同步完成');await overleafLive.disconnect();await overleafSession.logout();overleaf.plans.clear();return {ok:true};});
handle('overleaf:projects',async()=>({ok:true,projects:await overleaf.projects()}));
handle('overleaf:load',async (id,requestId)=>{
  if(typeof requestId!=='string'||!/^[\w-]{1,80}$/.test(requestId))throw Error('无效的项目加载请求');
  return {ok:true,...await overleaf.load(id,progress=>send('overleaf:loadProgress',{...progress,requestId}))};
});
handle('overleaf:binding',async()=>({ok:true,binding:await overleaf.binding(project.root)}));
handle('overleaf:plan',async()=>({ok:true,...await overleaf.plan(project.root)}));
handle('overleaf:apply',async token=>{if(overleafSession.loginWindow)throw Error('请先关闭 Overleaf 登录窗口，再确认同步');const plan=overleaf.plans.get(token);if(plan?.root!==project.root)throw Error('当前项目已切换，请重新检查');return {ok:true,...await overleaf.apply(token)};});
handle('overleaf:liveConnect',async id=>({ok:true,...await overleafLive.connect(id)}));
handle('overleaf:liveDisconnect',async()=>{await overleafLive.disconnect();return {ok:true};});
handle('overleaf:liveState',async()=>({ok:true,...overleafLive.state()}));
handle('overleaf:liveJoinDoc',async docIdOrPath=>({ok:true,...await overleafLive.joinDoc(docIdOrPath)}));
handle('overleaf:liveLeaveDoc',async docIdOrPath=>({ok:true,...await overleafLive.leaveDoc(docIdOrPath)}));
handle('overleaf:liveApplyChanges',async (docIdOrPath,changes,finalText)=>({ok:true,...overleafLive.applyLocalChanges(docIdOrPath,changes,finalText)}));
handle('overleaf:liveCompile',async opts=>await overleafLive.compile(opts||{}));
handle('overleaf:liveStopCompile',async()=>await overleafLive.stopCompile());
handle('overleaf:liveSyncForward',async (file,line,col)=>await overleafLive.synctexForward(file,line,col));
handle('overleaf:liveSyncInverse',async (page,x,y)=>await overleafLive.synctexInverse(page,x,y));
handle('overleaf:liveUpdatePosition',async (docIdOrPath,row,col)=>overleafLive.updatePosition(docIdOrPath,row,col));
handle('overleaf:liveCreateDoc',async (parent,name)=>await overleafLive.createDoc(parent,name));
handle('overleaf:liveCreateFolder',async (parent,name)=>await overleafLive.createFolder(parent,name));
handle('overleaf:liveRename',async (target,newName)=>await overleafLive.renameEntity(target,newName));
handle('overleaf:liveMove',async (target,destFolder)=>await overleafLive.moveEntity(target,destFolder));
handle('overleaf:liveDelete',async target=>await overleafLive.deleteEntity(target));
handle('overleaf:liveSetRootDoc',async target=>await overleafLive.setRootDoc(target));
handle('overleaf:liveUploadFile',async (parent,localPath)=>await overleafLive.uploadFile(parent,localPath));
handle('overleaf:liveFetchFile',async target=>await overleafLive.fetchFile(target));
handle('overleaf:liveUpdateSettings',async patch=>await overleafLive.updateSettings(patch));
handle('overleaf:liveClearCompileCache',async()=>await overleafLive.clearCompileCache());
handle('overleaf:liveFetchHistory',async opts=>await overleafLive.fetchHistory(opts||{}));
handle('overleaf:liveFetchHistoryDiff',async opts=>await overleafLive.fetchHistoryDiff(opts||{}));
handle('overleaf:liveSearch',async opts=>await overleafLive.searchProject(opts||{}));

// ----------------------------------------------------------------- app / window
handle('app:systemFonts', async () => {
  try {
    if (isMac) return { ok: true, fonts: (await tex.fonts()).filter(font => font.kind === 'mono').map(font => font.name) };
    const { execFile } = require('node:child_process');
    const query = (key) => new Promise((resolve) => {
      execFile('reg', ['query', key], { windowsHide: true }, (err, stdout) => resolve(err ? '' : String(stdout || '')));
    });
    const outputs = [
      await query('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts'),
      await query('HKCU\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts')
    ];
    const seen = new Set();
    for (const out of outputs) {
      for (const line of out.split(/\r?\n/)) {
        if (!line.includes('REG_SZ')) continue;
        let name = line.slice(0, line.indexOf('REG_SZ')).trim();
        name = name.replace(/\s*\((TrueType|OpenType|Type 1|All res)\)\s*$/i, '');
        name = name.replace(/\s+(Regular|Bold|Italic|Bold Italic|Light|Medium|Black|Semibold|SemiBold|Thin|ExtraLight|ExtraBold)\s*$/i, '');
        if (!name || seen.has(name) || /\d+,\d+/.test(name) || /math/i.test(name)) continue;
        if (!/(mono|\bcode\b|consolas|courier|fira|jetbrains|cascadia|hack|inconsolata|source|dejavu|ubuntu|menlo|monaco|terminal|typewriter|fixed)/i.test(name)) continue;
        seen.add(name);
      }
    }
    return { ok: true, fonts: Array.from(seen).sort((a, b) => a.localeCompare(b)) };
  } catch (err) {
    return { ok: false, fonts: [], error: err.message };
  }
});

handle('app:info', async () => ({
  version: app.getVersion(),
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  node: process.versions.node,
  platform: process.platform,
  userData: USER_DATA,
  osVersion: os.release(),
  home: os.homedir(),
  git: findGit() || '',
  initialProject: project.info(),
  initialFile,
  settings: store.all(),
  capture: { enabled: capture.enabled, view: capture.view, subview: capture.subview, theme: capture.theme }
}));
handle('app:ready', async () => {
  ready = true;
  return { ok: true };
});
handle('app:takeOpenTargets',async()=>{ready=true;return pendingOpenTargets.splice(0);});
handle('app:resolveOpenTarget',async file=>({ok:true,...await resolveOpenTarget(file)}));
handle('window:minimize', async () => { win?.minimize(); return { ok: true }; });
handle('window:toggleMaximize', async () => {
  if (!win) return { ok: false };
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
  return { ok: true, maximized: win.isMaximized() };
});
handle('window:close', async () => { win?.close(); return { ok: true }; });
handle('window:isMaximized', async () => ({ maximized: !!win?.isMaximized() }));
handle('app:openExternal', async (url) => {
  if (!/^(https?:|mailto:)/i.test(url)) return { ok: false, error: 'unsupported url' };
  await shell.openExternal(url);
  return { ok: true };
});
handle('app:showItemInFolder', async (p) => { if (p) shell.showItemInFolder(p); return { ok: true }; });
handle('app:defaultApps', async () => defaultApps.status());
handle('app:makeDefaultApp', async () => defaultApps.makeDefault({ packaged: app.isPackaged, openSettings: (url) => shell.openExternal(url) }));
handle('word:status', async () => wordExport.status());
handle('word:export', async (opts = {}) => {
  if (!opts.output) return { ok: false, error: '没有选择保存位置' };
  return wordExport.export({ output: opts.output }, (stage) => send('word:progress', stage));
});
handle('word:installPandoc', async () => wordExport.installPandoc((line) => send('word:progress', line)));
// A note prints the main window: the renderer has put the note in #printRoot, and print CSS
// shows only that.
handle('notes:exportPdf', async (opts = {}) => {
  if (!opts.output) return { ok: false, error: '没有选择保存位置' };
  if (!win || win.isDestroyed()) return { ok: false, error: '窗口已关闭' };
  const footer = '<div style="width:100%;font:8px -apple-system,BlinkMacSystemFont,sans-serif;color:#999;text-align:center"><span class="pageNumber"></span> / <span class="totalPages"></span></div>';
  // Chromium fills the page margins with the window's own background colour (the app's beige or
  // dark grey); the PDF needs white there, so the window is white while it prints.
  const windowBg = win.getBackgroundColor();
  win.setBackgroundColor('#ffffff');
  let data;
  try {
    data = await win.webContents.printToPDF({
      pageSize: opts.pageSize || 'A4',
      printBackground: true,
      margins: { top: 0.8, bottom: 0.8, left: 0.85, right: 0.85 },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: footer,
      generateDocumentOutline: true
    });
  } finally {
    if (!win.isDestroyed()) win.setBackgroundColor(windowBg);
  }
  try {
    await fs.promises.writeFile(opts.output, data);
  } catch (err) {
    if (/EBUSY|EPERM|EACCES/.test(err.code || '')) return { ok: false, error: `${path.basename(opts.output)} 正被其他程序打开，请先关闭再导出` };
    throw err;
  }
  return { ok: true, output: opts.output, bytes: data.length };
});
handle('notes:exportWord', async (opts = {}) => {
  if (!opts.output) return { ok: false, error: '没有选择保存位置' };
  return wordExport.exportNote({ html: String(opts.html || ''), title: String(opts.title || ''), output: opts.output, baseDir: opts.baseDir ? String(opts.baseDir) : '' });
});
handle('update:state', async () => updater.snapshot());
handle('update:notice', async () => updater.takeNotice());
handle('update:check', async () => updater.check());
handle('update:download', async () => updater.download());
handle('update:cancel', async () => updater.cancel());
handle('update:install', async () => updater.install());
handle('app:openPath', async (p) => {
  if (!p) return { ok: false, error: '未指定路径' };
  const err = await shell.openPath(p);
  return err ? { ok: false, error: err } : { ok: true };
});
handle('window:setZoom', async (factor) => {
  const f = Math.max(0.75, Math.min(1.5, Number(factor) || 1));
  try { win?.webContents.setZoomFactor(f); } catch {}
  if (isMac) { try { win?.setWindowButtonPosition(trafficLights(f)); } catch {} }
  return { ok: true, factor: f };
});

handle('app:captureNow', async (outPath) => {
  if (!win) return { ok: false };
  const image = await win.webContents.capturePage();
  const target = path.isAbsolute(outPath || '') ? outPath : path.join(DIST, '..', outPath || '.capture/shot.png');
  await fsp.mkdir(path.dirname(target), { recursive: true });
  await fsp.writeFile(target, image.toPNG());
  return { ok: true, path: target, size: image.getSize() };
});

// ------------------------------------------------------------------- settings
handle('settings:get', async () => store.all());
handle('settings:set', async (patchOrKey, value) => {
  store.set(patchOrKey, value);
  broadcastSettings();
  if (patchOrKey === 'tex.binPath' || patchOrKey === 'build.engine') tex.detect();
  return store.all();
});
handle('settings:reset', async (section) => {
  store.reset(section);
  broadcastSettings();
  return store.all();
});
handle('settings:defaults', async () => require('./lib/store').DEFAULT_SETTINGS);
/** The saved palette; anything unknown falls back to the default (Claude). */
function uiStyleOf(appearance) {
  return ['apple', 'gemini'].includes(appearance?.uiStyle) ? appearance.uiStyle : 'claude';
}

/** Window colour shown before the page paints, matched to each style's frame. */
function windowBackground(style, theme) {
  const light = theme === 'light';
  if (style === 'apple') return light ? '#f5f5f7' : '#1d1d1f';
  if (style === 'gemini') return light ? '#f0f4f9' : '#131314';
  return light ? '#f0eee6' : '#1f1e1d';
}

/** macOS accent colour from System Settings as #rrggbb, or null elsewhere. */
function systemAccent() {
  if (!isMac) return null;
  try {
    const raw = String(systemPreferences.getAccentColor() || '');
    return /^[0-9a-f]{6}/i.test(raw) ? '#' + raw.slice(0, 6).toLowerCase() : null;
  } catch { return null; }
}

let accentWatched = false;
function watchSystemAccent() {
  if (!isMac || accentWatched) return;
  accentWatched = true;
  try {
    systemPreferences.subscribeNotification('AppleColorPreferencesChangedNotification', () => {
      if (win && !win.isDestroyed()) win.webContents.send('system:accent', systemAccent());
    });
  } catch {}
}

const GLASS_MATERIAL = 'under-window';
const GLASS_CLEAR = '#00000000';

/**
 * Whether the main window uses the system's window material (macOS vibrancy) behind its frame:
 * the title bar, format bar, activity bar, sidebar and status bar. Only the editor and the PDF
 * are solid cards (src/styles/system.css, html[data-glass]). Off in capture mode, so documentation
 * screenshots do not depend on what is behind the window.
 */
function windowGlassOn(appearance) {
  return isMac && !capture.enabled && appearance?.windowGlass !== false;
}

/** Traffic lights centred in the 40px title bar, which scales with the interface zoom. */
function trafficLights(zoom) {
  const z = Math.max(0.75, Math.min(1.5, Number(zoom) || 1));
  return { x: 14, y: Math.round(20 * z - 7) };
}

/** Gives the main window the system material, or the palette's opaque colour. */
function applyWindowLook(target, style, theme) {
  if (!target || target.isDestroyed()) return false;
  const glass = windowGlassOn(store.get('appearance') || {});
  try {
    if (isMac) target.setVibrancy(glass ? GLASS_MATERIAL : null);
    target.setBackgroundColor(glass ? GLASS_CLEAR : windowBackground(style, theme));
  } catch {}
  return glass;
}

handle('window:look', async (req) => {
  const style = uiStyleOf({ uiStyle: req?.style });
  const theme = req?.theme === 'light' ? 'light' : 'dark';
  const glass = applyWindowLook(win, style, theme);
  return { accent: style === 'apple' ? systemAccent() : null, glass };
});

// 'system' hands the choice back to macOS, so prefers-color-scheme (and the follow-system
// setting) keeps tracking it; forcing 'light'/'dark' here would freeze that at the forced value.
handle('theme:native', async (pref) => {
  nativeTheme.themeSource = pref === 'system' ? 'system' : (pref === true || pref === 'dark') ? 'dark' : 'light';
  return { ok: true };
});

// --------------------------------------------------------------------- dialog
handle('dialog:openFolder', async (opts = {}) => {
  const res = await dialog.showOpenDialog(win, {
    properties: ['openDirectory', 'createDirectory'],
    title: String(opts?.title || '打开项目文件夹'),
    buttonLabel: opts?.buttonLabel ? String(opts.buttonLabel) : undefined
  });
  return { ok: !res.canceled, path: res.filePaths[0] || '' };
});
handle('dialog:openFiles', async (opts = {}) => {
  const res = await dialog.showOpenDialog(win, {
    properties: opts.multiple ? ['openFile', 'multiSelections'] : ['openFile'],
    filters: opts.filters || [
      { name: 'LaTeX', extensions: ['tex', 'ltx', 'sty', 'cls', 'bib'] },
      { name: '所有文件', extensions: ['*'] }
    ],
    title: opts.title || '选择文件'
  });
  return { ok: !res.canceled, paths: res.filePaths };
});
handle('dialog:saveFile', async (opts = {}) => {
  const res = await dialog.showSaveDialog(win, {
    title: opts.title || '保存文件',
    defaultPath: opts.defaultPath || undefined,
    filters: opts.filters || [{ name: '所有文件', extensions: ['*'] }]
  });
  return { ok: !res.canceled, path: res.filePath || '' };
});
handle('dialog:message', async (opts = {}) => {
  const res = await dialog.showMessageBox(win, {
    type: opts.type || 'info',
    title: opts.title || 'Folio',
    message: opts.message || '',
    detail: opts.detail || '',
    buttons: opts.buttons || ['确定'],
    cancelId: opts.cancelId ?? 0,
    defaultId: opts.defaultId ?? 0,
    noLink: true
  });
  return { ok: true, response: res.response };
});

// -------------------------------------------------------------------- project
handle('project:open', async (target) => {
  let root = target;
  if (!root || !fs.existsSync(root)) {
    const res = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: '打开 LaTeX 项目文件夹' });
    if (res.canceled) return { ok: false, canceled: true };
    root = res.filePaths[0];
  }
  compiler.stop();
  compiler.lastResult = null;
  agentSession.stop();
  const info = await project.open(root);
  if (info.cancelled) return { ok: false, canceled: true };
  history.setRoot(project.root, store.get('files.historyMaxDays', 14));
  git = new GitService(project);
  send('project:changed', { ...info, reason: 'open' });
  return { ok: true, ...info };
});
handle('project:info', async () => ({ ok: true, ...project.info() }));
handle('project:removeRecent', async (root) => ({ ok: true, recent: project.removeRecent(String(root || '')) }));
handle('project:close', async () => {
  compiler.stop();
  compiler.lastResult = null;
  agentSession.stop();
  project.close();
  send('project:changed', { root: '', reason: 'close', recent: project.recent() });
  return { ok: true };
});
handle('project:tree', async () => ({ ok: true, tree: await project.tree(), info: project.info() }));
handle('project:assets', async () => ({ ok: true, ...(await project.assets()) }));
handle('project:setRootFile', async (file, opts = {}) => {
  compiler.stop();compiler.lastResult=null;
  project.setRootFile(file, Boolean(opts?.pinned));
  return { ok: true, rootFile: file, rootPinned: Boolean(project.rootPinned) };
});
handle('project:refreshRoot', async () => ({ ok: true, rootFile: await project.unpinRootFile(), rootPinned: false }));

// ------------------------------------------------------------------- file ops
handle('fs:read', async (file) => {
  if (typeof file === 'string' && file.startsWith('overleaf://')) {
    return await overleafLive.readDocText(file);
  }
  return { ok: true, ...(await project.read(file)) };
});
handle('pdf:open',async file=>{
  if(!/\.pdf$/i.test(file))throw Error('请选择 PDF 文件');
  const stat=await fsp.stat(file);if(!stat.isFile())throw Error('PDF 文件不存在');
  let syncable=false;
  const last=compiler.lastResult,trace=last?.synctexPdf||last?.pdf;
  if(last?.ok&&last.rootFile===project.rootFile&&trace&&(fs.existsSync(trace.replace(/\.pdf$/i,'.synctex.gz'))||fs.existsSync(trace.replace(/\.pdf$/i,'.synctex')))){
    const hash=bytes=>require('node:crypto').createHash('sha256').update(bytes).digest('hex');
    try{syncable=hash(await fsp.readFile(file))===hash(await fsp.readFile(trace));}catch{}
  }
  return {ok:true,pdf:path.resolve(file),at:stat.mtimeMs,size:stat.size,syncable};
});
// PDF reader highlights (see lib/pdf-annotations.js for where they are stored).
const annotationTarget = (req = {}) => ({ pdf: String(req.pdf || ''), fingerprint: req.fingerprint, projectRoot: project.root || '', userData: USER_DATA });
handle('annotations:load', async (req) => ({ ok: true, ...(await pdfAnnotations.load(annotationTarget(req))) }));
handle('annotations:save', async (req) => ({ ok: true, ...(await pdfAnnotations.save(annotationTarget(req), req?.data)) }));
handle('fs:write', async (file, text) => {
  const res = await project.write(file, text);
  return { ok: true, ...res };
});
handle('fs:stat', async (file) => {
  try {
    const st = await fsp.stat(file);
    return { ok: true, size: st.size, mtime: st.mtimeMs, dir: st.isDirectory() };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
handle('fs:createFile', async (dir, name, content) => ({ ok: true, path: await project.createFile(dir, name, content) }));
handle('fs:createDir', async (dir, name) => ({ ok: true, path: await project.createDir(dir, name) }));
handle('fs:rename', async (from, to) => ({ ok: true, path: await project.rename(from, to) }));
handle('fs:delete', async (target) => {
  const res = await dialog.showMessageBox(win, {
    type: 'warning',
    title: '删除确认',
    message: `确定删除 ${path.basename(target)} 吗？`,
    detail: '此操作不可撤销。',
    buttons: ['删除', '取消'],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  });
  if (res.response !== 0) return { ok: false, canceled: true };
  await project.remove(target);
  return { ok: true };
});
handle('fs:saveImage', async (dir, filename, base64) => ({ ok: true, ...(await project.saveImage(dir, filename, base64)) }));
handle('fs:readBinary', async (file) => {
  const buf = await fsp.readFile(file);
  return { ok: true, base64: buf.toString('base64'), size: buf.length };
});
handle('fs:moveInto', async (file, dir) => {
  const dest = await project.moveInto(file, dir);
  return { ok: true, path: dest };
});

// ------------------------------------------------------------------ clipboard
handle('clipboard:readImage', async () => {
  const img = clipboard.readImage();
  if (!img || img.isEmpty()) return { ok: false, empty: true };
  const size = img.getSize();
  return { ok: true, dataUrl: img.toDataURL(), size };
});
handle('clipboard:writeText', async (text) => { clipboard.writeText(String(text ?? '')); return { ok: true }; });
handle('clipboard:readText', async () => ({ ok: true, text: clipboard.readText() }));

// ---------------------------------------------------------------------- build
handle('build:run', async (opts = {}) => compiler.build(opts));
handle('build:stop', async () => { compiler.stop(); return { ok: true }; });
handle('build:clean', async (all = false) => compiler.clean(!!all));
handle('build:cleanPlan',async all=>compiler.cleanPlan(!!all));
handle('build:last', async () => compiler.lastResult || { ok: false });
handle('build:existing', async () => compiler.loadExisting());
handle('build:state', async () => ({ running: compiler.running }));

// --------------------------------------------------------------------- TeX env
handle('tex:info', async () => ({ ok: true, ...tex.info() }));
handle('tex:refresh', async () => {
  tex.detect();
  const v = await tex.version();
  if (v) { tex.cache.version = v; tex._writeCache(); }
  return { ok: true, ...tex.info() };
});
handle('tex:packages', async (query, limit) => ({ ok: true, ...(await tex.searchPackages(query || '', limit || 200)) }));
handle('tex:fonts', async (force) => ({ ok: true, fonts: await tex.fonts(!!force) }));
handle('tex:installPackage', async (name) => ({ ok: true, ...(await tex.installPackage(name)) }));
// A package's manual, found by texdoc (TeX Live) or mthelp (MiKTeX). Returns the file so the
// renderer opens a PDF in a reader tab; other formats go to the system.
// The root document with its \\input and \\include files written in, for a whole-document word count.
handle('tex:flatten', async () => {
  const rootFile = project.rootFile;
  if (!rootFile || !fs.existsSync(rootFile)) return { ok: false, error: '没有主文档' };
  return { ok: true, rootFile, text: flattenTex(rootFile) };
});
handle('tex:texdoc', async (name) => {
  const pkg = String(name || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_.+-]{0,63}$/.test(pkg)) return { ok: false, error: '宏包名不合法' };
  const { execFile } = require('node:child_process');
  const win32 = process.platform === 'win32';
  const dirs = [tex.binDir, ...(process.env.PATH || '').split(path.delimiter)].filter(Boolean);
  const find = (exe) => dirs.map((d) => path.join(d, win32 ? exe + '.exe' : exe)).find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }) || '';
  const texdoc = find('texdoc');
  const mthelp = !texdoc && find('mthelp');
  if (!texdoc && !mthelp) return { ok: false, error: '没有找到 texdoc：TeX Live 自带它，MiKTeX 请用 mthelp' };
  const args = texdoc ? ['-l', '-M', pkg] : ['--list-only', pkg];
  const out = await new Promise((resolve) => execFile(texdoc || mthelp, args, { env: { ...process.env, ...(tex.env || {}) }, timeout: 20000, windowsHide: true }, (err, stdout) => resolve(String(stdout || ''))));
  const files = out.split(/\r?\n/).map((line) => (texdoc ? line.split('\t')[2] : line.trim())).filter((f) => f && fs.existsSync(f));
  if (!files.length) return { ok: false, error: `没有找到 ${pkg} 的文档` };
  const file = files.find((f) => /\.pdf$/i.test(f)) || files[0];
  if (!/\.pdf$/i.test(file)) await shell.openPath(file);
  return { ok: true, file, pdf: /\.pdf$/i.test(file), all: files.slice(0, 8) };
});
handle('tex:codeStatus', async options => codeTools.status(options));
handle('tex:prepareCode', async options => codeTools.prepare(options));
handle('tex:styFiles', async () => ({ ok: true, files: await tex.styFiles() }));

handle('tex:envDefs', async (payload = {}) => {
  const exe = tex.get('kpsewhich');
  if (!exe) return { ok: false, defs: {}, error: '未检测到 kpsewhich' };
  const { run } = require('./lib/run');
  const root = project.root || '';
  const names = [payload.cls, ...(payload.packages || [])].filter(Boolean).map((s) => String(s).trim()).filter(Boolean).slice(0, 60);
  const defs = {};
  for (const name of names) {
    const file = /.(sty|cls)$/i.test(name) ? name : name + '.sty';
    let found = '';
    const local = path.join(root, file);
    if (root && fs.existsSync(local)) found = local;
    if (!found) {
      try {
        const res = await run(exe, [file], { cwd: root, env: tex.env, timeout: 15000 });
        found = (res.output || '').split(/\r?\n/).map((s) => s.trim()).find((s) => /\.(sty|cls)$/i.test(s)) || '';
      } catch {}
    }
    if (!found) continue;
    const content = await fsp.readFile(found, 'utf8').catch(() => '');
    if (!content) continue;
    const label = name.replace(/\.(sty|cls)$/i, '');
    for (const m of content.matchAll(/\\(?:newenvironment|NewDocumentEnvironment|DeclareDocumentEnvironment|newtheorem)\*?\{([^}]+)\}/g)) {
      const env = m[1].trim();
      if (env && !defs[env]) defs[env] = label;
    }
  }
  return { ok: true, defs };
});
handle('tex:synctexForward', async (file, line, column) => compiler.synctexForward(file, line, column));
handle('tex:synctexInverse', async (page, x, y) => compiler.synctexInverse(page, x, y));
handle('tex:snippet', async (payload) => compiler.snippet(payload));
handle('tex:lint', async (file) => compiler.lint(file));
handle('tex:latexdiff', async (a, b, outName) => compiler.latexdiff(a, b, outName));
handle('tex:kpsewhich', async (name) => {
  if (!tex.get('kpsewhich')) return { ok: false, error: 'kpsewhich 不可用' };
  const { capture: cap } = require('./lib/run');
  const out = await cap(tex.get('kpsewhich'), [name], { env: tex.env, timeout: 20000 });
  return { ok: true, path: out.trim().split(/\r?\n/)[0] || '' };
});

// ------------------------------------------------------------- DOI / arXiv
handle('lookup:doi', async (rawId) => {
  const id = String(rawId || '').trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, '');
  if (!id) return { ok: false, error: '请输入 DOI 或 arXiv ID' };
  const escapeBib = (s) => String(s || '').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
  const keyFor = (family, year, title) => {
    const word = String(title || '').split(/\s+/).find((w) => w.length > 3) || 'ref';
    return (String(family || 'ref').toLowerCase().replace(/[^a-z]/g, '') + (year || '') + word.toLowerCase().replace(/[^a-z]/g, '').slice(0, 4)) || 'ref';
  };
  try {
    if (/^\d{4}\.\d{4,5}(v\d+)?$/.test(id) || /arxiv\.org/i.test(rawId)) {
      const arxivId = id.replace(/^arxiv:/i, '').replace(/v\d+$/, '');
      const res = await fetch(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}`, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) return { ok: false, error: `arXiv 请求失败（HTTP ${res.status}）` };
      const xml = await res.text();
      const entry = (xml.match(/<entry>([\s\S]*?)<\/entry>/) || [])[1] || '';
      if (!entry) return { ok: false, error: '未找到该 arXiv 条目' };
      const title = escapeBib((entry.match(/<title>([\s\S]*?)<\/title>/) || [])[1]);
      const authors = Array.from(entry.matchAll(/<name>([\s\S]*?)<\/name>/g)).map((m) => escapeBib(m[1]));
      const published = (entry.match(/<published>(\d{4})/) || [])[1] || '';
      const doi = (entry.match(/<arxiv:doi[^>]*>([\s\S]*?)<\/arxiv:doi>/) || [])[1] || '';
      const journal = escapeBib((entry.match(/<arxiv:journal_ref[^>]*>([\s\S]*?)<\/arxiv:journal_ref>/) || [])[1]);
      const key = keyFor(authors[0]?.split(/\s+/).pop(), published, title);
      const bibtex = `@article{${key},
  title         = {{${title}}},
  author        = {${authors.join(' and ')}},
  year          = {${published}},
  eprint        = {${arxivId}},
  archivePrefix = {arXiv},${journal ? `\n  journal       = {${journal}},` : ''}${doi ? `\n  doi           = {${doi}},` : ''}
  url           = {https://arxiv.org/abs/${arxivId}}
}`;
      return { ok: true, bibtex, source: 'arXiv' };
    }
    const res = await fetch(`https://api.crossref.org/works/${encodeURIComponent(id)}`, {
      headers: { 'User-Agent': 'Folio/1.0 (mailto:folio@example.com)' },
      signal: AbortSignal.timeout(20000)
    });
    if (!res.ok) return { ok: false, error: `Crossref 请求失败（HTTP ${res.status}），请检查 DOI 是否正确` };
    const data = await res.json();
    const m = data.message || {};
    const title = escapeBib((m.title || [])[0]);
    const authors = (m.author || []).map((a) => (a.family ? `${a.family}${a.given ? ', ' + a.given : ''}` : a.name || '')).filter(Boolean);
    const year = m.issued?.['date-parts']?.[0]?.[0] || m.published?.['date-parts']?.[0]?.[0] || '';
    const journal = escapeBib((m['container-title'] || [])[0] || '');
    const typeMap = { 'journal-article': 'article', proceedings: 'inproceedings', 'proceedings-article': 'inproceedings', book: 'book', 'book-chapter': 'incollection', dissertation: 'phdthesis', report: 'techreport' };
    const type = typeMap[m.type] || 'article';
    const key = keyFor((m.author || [])[0]?.family, year, title);
    const lines = [`@${type}{${key},`, `  title        = {{${title}}},`, `  author       = {${authors.join(' and ')}},`, `  year         = {${year}},`];
    if (journal) lines.push(`  ${type === 'article' ? 'journal' : 'booktitle'}      = {${journal}},`);
    if (m.volume) lines.push(`  volume       = {${m.volume}},`);
    if (m.issue) lines.push(`  number       = {${m.issue}},`);
    if (m.page) lines.push(`  pages        = {${m.page}},`);
    if (m.publisher) lines.push(`  publisher    = {${escapeBib(m.publisher)}},`);
    lines.push(`  doi          = {${m.DOI || id}},`);
    lines.push(`  url          = {https://doi.org/${m.DOI || id}}`);
    lines.push('}');
    return { ok: true, bibtex: lines.join('\n'), source: 'Crossref' };
  } catch (err) {
    return { ok: false, error: `网络请求失败：${err.message}` };
  }
});

// -------------------------------------------------------------------- search
handle('search:project', async (options) => searchProject(project.root, options || {}));
handle('notes:scan', async () => scanVault(project.root));
handle('search:replace', async (options) => replaceProject(project.root, options || {}));

// ------------------------------------------------------------------- history
handle('history:list', async (file) => ({ ok: true, items: history.list(file) }));
handle('history:read', async (id) => history.read(id));
handle('history:restore', async (id) => history.restore(id));
handle('history:snapshot', async (file, content, reason) => {
  const id = history.snapshot(file, content, reason || 'manual');
  return { ok: !!id, id };
});

// ------------------------------------------------------------------------ AI
handle('ai:providers', async () => ({ ok: true, providers: ai.providers() }));
handle('ai:chat', async (payload) => ai.chat(payload));
handle('ai:cancel', async (id) => ai.cancel(id));
handle('ai:historyList', async (root) => ({ ok: true, records: aiHistory.list(root) }));
handle('ai:historySave', async (record) => aiHistory.save(record));
handle('ai:test', async (payload) => ai.test(payload));
handle('ai:skills', async () => ({ ok: true, skills: await ai.listSkills() }));
handle('ai:skillAdd', async (filePath) => ai.addSkill(filePath));
handle('ai:skillRemove', async (id) => ai.removeSkill(id));
handle('ai:skillToggle', async (id, enabled) => ai.toggleSkill(id, enabled));
handle('ai:skillRead', async (id) => ai.readSkill(id));
handle('ai:skillSave', async (id, content) => ai.saveSkillContent(id, content));

// ----------------------------------------------------------------------- git
handle('git:status', async () => git.status());
handle('git:log', async (limit) => git.log(limit));
handle('git:diff', async (file, staged) => git.diff(file, staged));
handle('git:stage', async (file) => git.stage(file));
handle('git:commit', async (message, all) => git.commit(message, all));
handle('git:pull', async () => git.pull());
handle('git:push', async () => git.push());
handle('git:branches', async () => git.branches());
handle('git:checkout', async (branch) => git.checkout(branch));
handle('git:init', async () => git.init());

// fs watch → renderer
project.on('changed', (payload) => send('fs:changed', payload));
store.on('change', () => {
  const nextGrammar = JSON.stringify(store.get('grammar', {}));
  if (nextGrammar !== grammarConfig) {
    grammarConfig = nextGrammar;
    if (!store.get('grammar.enabled', true)) ltex.stop(); else ltex.reconfigure();
  }
  const language = store.get('general.language', 'zh-CN');
  const before = i18n.language;
  i18n.setLanguage(language);
  if (i18n.language !== before && app.isReady()) { try { setupMenu(); } catch (err) { console.warn('[i18n] menu', err.message); } }
  broadcastSettings();
});

// ------------------------------------------------------------------- capture
ipcMain.on('capture:done', () => {});
async function runCapture() {
  if (!capture.enabled) return;
  setTimeout(async () => {
    try {
      if (!capture.out) {
        app.quit();
        return;
      }
      const image = await win.webContents.capturePage();
      await fsp.mkdir(path.dirname(capture.out), { recursive: true });
      await fsp.writeFile(capture.out, image.toPNG());
      console.log('[capture] saved', capture.out, image.getSize());
    } catch (err) {
      console.error('[capture] failed', err);
    } finally {
      setTimeout(() => app.quit(), 150);
    }
  }, capture.delay);
}

ipcMain.on('app:renderer-ready', () => {
  win?._revealWindow?.();
  if (capture.enabled) runCapture();
});
