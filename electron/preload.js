'use strict';
/**
 * Folio preload bridge. Keeps the renderer sandboxed: only these calls are reachable.
 */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

function applyBootAppearance() {
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  if (!root || typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  const style = params.get('bootStyle');
  const theme = params.get('bootTheme');
  if (!style && !theme) return true;
  if (theme === 'light' || theme === 'dark') root.setAttribute('data-theme', theme);
  if (style === 'claude' || style === 'apple' || style === 'gemini') root.dataset.style = style;
  if (params.get('bootCompact') === '1') root.setAttribute('data-compact', '');
  if (params.get('bootGlass') === '1') root.setAttribute('data-glass', '');
  if (params.get('bootReduceMotion') === '1') root.setAttribute('data-reduce-motion', '1');
  const effects = params.get('bootEffects');
  if (effects === 'full' || effects === 'subtle' || effects === 'off') root.dataset.effects = effects;
  return true;
}

if (!applyBootAppearance() && typeof document !== 'undefined') {
  const onReady = () => { if (applyBootAppearance()) document.removeEventListener('readystatechange', onReady); };
  document.addEventListener('readystatechange', onReady);
  document.addEventListener('DOMContentLoaded', applyBootAppearance, { once: true });
}

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

function assetUrl(p) {
  if (!p) return '';
  return 'asset://local/?p=' + encodeURIComponent(p);
}

function on(channel, cb) {
  const wrapped = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
}

const api = {
  info: () => invoke('app:info'),
  resolveOpenTarget: file=>invoke('app:resolveOpenTarget',file),
  takeOpenTargets: ()=>invoke('app:takeOpenTargets'),
  onOpenTarget: cb=>on('app:open-target',cb),
  droppedPath: file=>webUtils.getPathForFile(file),
  agent: {
    list: () => invoke('agent:list'), models:(id,refresh) => invoke('agent:models',id,refresh), environment: () => invoke('agent:environment'), loginCode:code => invoke('agent:login-code',code), status:id => invoke('agent:status',id), history:id => invoke('agent:history',id),
    start:(id,kind,request) => invoke('agent:start',id,kind,request), stop:() => invoke('agent:stop'),
    workspace:() => invoke('agent:workspace'), livePending:() => invoke('agent:livePending'), livePush:files => invoke('agent:livePush',files), liveDiscard:files => invoke('agent:liveDiscard',files),
    onEvent: cb => on('agent:event',cb)
  },
  annotations: {
    load: req => invoke('annotations:load', req),
    save: req => invoke('annotations:save', req)
  },
  pdf: {
    open: file => invoke('pdf:open', file),
    popoutOpen: payload => invoke('pdf:popoutOpen', payload),
    popoutUpdate: payload => invoke('pdf:popoutUpdate', payload),
    popoutClose: () => invoke('pdf:popoutClose'),
    popoutState: () => invoke('pdf:popoutState'),
    popoutGoto: loc => invoke('pdf:popoutGoto', loc),
    popoutFlash: target => invoke('pdf:popoutFlash', target),
    onPopoutUpdate: cb => on('pdf:popoutUpdate', cb),
    onPopoutGoto: cb => on('pdf:popoutGoto', cb),
    onPopoutFlash: cb => on('pdf:popoutFlash', cb)
  },
  overleaf: {
    login: () => invoke('overleaf:login'), logout: () => invoke('overleaf:logout'),
    onLoginComplete: cb => on('overleaf:loginComplete',cb),
    projects: () => invoke('overleaf:projects'), load: (id,requestId) => invoke('overleaf:load',id,requestId),
    onLoadProgress: cb => on('overleaf:loadProgress',cb),
    binding: () => invoke('overleaf:binding'), plan: () => invoke('overleaf:plan'),
    apply: token => invoke('overleaf:apply',token),
    liveConnect: id => invoke('overleaf:liveConnect',id),
    liveDisconnect: () => invoke('overleaf:liveDisconnect'),
    liveState: () => invoke('overleaf:liveState'),
    liveJoinDoc: docIdOrPath => invoke('overleaf:liveJoinDoc',docIdOrPath),
    liveLeaveDoc: docIdOrPath => invoke('overleaf:liveLeaveDoc',docIdOrPath),
    liveApplyChanges: (docIdOrPath,changes,finalText) => invoke('overleaf:liveApplyChanges',docIdOrPath,changes,finalText),
    liveCompile: opts => invoke('overleaf:liveCompile',opts),
    liveStopCompile: () => invoke('overleaf:liveStopCompile'),
    liveSyncForward: (file,line,col) => invoke('overleaf:liveSyncForward',file,line,col),
    liveSyncInverse: (page,x,y) => invoke('overleaf:liveSyncInverse',page,x,y),
    liveUpdatePosition: (docIdOrPath,row,col) => invoke('overleaf:liveUpdatePosition',docIdOrPath,row,col),
    liveCreateDoc: (parent,name) => invoke('overleaf:liveCreateDoc',parent,name),
    liveCreateFolder: (parent,name) => invoke('overleaf:liveCreateFolder',parent,name),
    liveRename: (target,newName) => invoke('overleaf:liveRename',target,newName),
    liveMove: (target,destFolder) => invoke('overleaf:liveMove',target,destFolder),
    liveDelete: target => invoke('overleaf:liveDelete',target),
    liveSetRootDoc: target => invoke('overleaf:liveSetRootDoc',target),
    liveUploadFile: (parent,localPath) => invoke('overleaf:liveUploadFile',parent,localPath),
    liveFetchFile: target => invoke('overleaf:liveFetchFile',target),
    liveUpdateSettings: patch => invoke('overleaf:liveUpdateSettings',patch),
    liveClearCompileCache: () => invoke('overleaf:liveClearCompileCache'),
    liveFetchHistory: opts => invoke('overleaf:liveFetchHistory',opts),
    liveFetchHistoryDiff: opts => invoke('overleaf:liveFetchHistoryDiff',opts),
    liveSearch: opts => invoke('overleaf:liveSearch',opts),
    onLiveEvent: cb => on('overleaf:liveEvent',cb)
  },
  systemFonts: () => invoke('app:systemFonts'),
  ready: () => ipcRenderer.send('app:renderer-ready'),
  captureNow: (p) => invoke('app:captureNow', p),
  openExternal: (url) => invoke('app:openExternal', url),
  openPath: (p) => invoke('app:openPath', p),
  showItemInFolder: (p) => invoke('app:showItemInFolder', p),
  defaultApps: () => invoke('app:defaultApps'),
  makeDefaultApp: () => invoke('app:makeDefaultApp'),

  window: {
    minimize: () => invoke('window:minimize'),
    toggleMaximize: () => invoke('window:toggleMaximize'),
    close: () => invoke('window:close'),
    isMaximized: () => invoke('window:isMaximized'),
    setZoom: (factor) => invoke('window:setZoom', factor),
    look: (req) => invoke('window:look', req),
    onState: (cb) => on('window:state', cb)
  },

  settings: {
    all: () => invoke('settings:get'),
    set: (key, value) => invoke('settings:set', key, value),
    patch: (patch) => invoke('settings:set', patch),
    reset: (section) => invoke('settings:reset', section),
    defaults: () => invoke('settings:defaults'),
    onChange: (cb) => on('settings:changed', cb)
  },

  system: {
    onAccent: (cb) => on('system:accent', cb)
  },
  theme: {
    native: (pref) => invoke('theme:native', pref)
  },

  dialog: {
    openFolder: (opts) => invoke('dialog:openFolder', opts || {}),
    openFiles: (opts) => invoke('dialog:openFiles', opts),
    saveFile: (opts) => invoke('dialog:saveFile', opts),
    message: (opts) => invoke('dialog:message', opts)
  },

  project: {
    open: (path) => invoke('project:open', path),
    info: () => invoke('project:info'),
    removeRecent: (path) => invoke('project:removeRecent', path),
    close: () => invoke('project:close'),
    tree: () => invoke('project:tree'),
    assets: () => invoke('project:assets'),
    setRootFile: (file, opts) => invoke('project:setRootFile', file, opts),
    refreshRoot: () => invoke('project:refreshRoot'),
    onChange: (cb) => on('project:changed', cb),
    onFsChange: (cb) => on('fs:changed', cb)
  },

  fs: {
    read: (file) => invoke('fs:read', file),
    write: (file, text) => invoke('fs:write', file, text),
    stat: (file) => invoke('fs:stat', file),
    createFile: (dir, name, content) => invoke('fs:createFile', dir, name, content),
    createDir: (dir, name) => invoke('fs:createDir', dir, name),
    rename: (from, to) => invoke('fs:rename', from, to),
    delete: (target) => invoke('fs:delete', target),
    saveImage: (dir, name, base64) => invoke('fs:saveImage', dir, name, base64),
    readBinary: (file) => invoke('fs:readBinary', file),
    moveInto: (file, dir) => invoke('fs:moveInto', file, dir)
  },

  clipboard: {
    readImage: () => invoke('clipboard:readImage'),
    writeText: (text) => invoke('clipboard:writeText', text),
    readText: () => invoke('clipboard:readText')
  },

  grammar: {
    status: () => invoke('grammar:status'),
    update: (file, text) => invoke('grammar:update', file, text),
    close: (file) => invoke('grammar:close', file),
    codeActions: (file, diagnostic) => invoke('grammar:codeActions', file, diagnostic),
    restart: () => invoke('grammar:restart'),
    onDiagnostics: (cb) => on('grammar:diagnostics', cb),
    onStatus: (cb) => on('grammar:status', cb)
  },

  update: {
    state: () => invoke('update:state'),
    notice: () => invoke('update:notice'),
    check: () => invoke('update:check'),
    download: () => invoke('update:download'),
    cancel: () => invoke('update:cancel'),
    install: () => invoke('update:install'),
    onState: (cb) => on('update:state', cb)
  },
  word: {
    status: () => invoke('word:status'),
    export: (opts) => invoke('word:export', opts),
    installPandoc: () => invoke('word:installPandoc'),
    onProgress: (cb) => on('word:progress', cb)
  },
  build: {
    run: (opts) => invoke('build:run', opts),
    stop: () => invoke('build:stop'),
    clean: (all) => invoke('build:clean', all),
    cleanPlan: all=>invoke('build:cleanPlan',all),
    last: () => invoke('build:last'),
    existing: () => invoke('build:existing'),
    state: () => invoke('build:state'),
    onStatus: (cb) => on('build:status', cb),
    onLog: (cb) => on('build:log', cb),
    onDone: (cb) => on('build:done', cb)
  },

  tex: {
    info: () => invoke('tex:info'),
    refresh: () => invoke('tex:refresh'),
    packages: (q, limit) => invoke('tex:packages', q, limit),
    fonts: (force) => invoke('tex:fonts', force),
    installPackage: (name) => invoke('tex:installPackage', name),
    texdoc: (name) => invoke('tex:texdoc', name),
    flatten: () => invoke('tex:flatten'),
    codeStatus: options => invoke('tex:codeStatus', options),
    prepareCode: options => invoke('tex:prepareCode', options),
    styFiles: () => invoke('tex:styFiles'),
    envDefs: (payload) => invoke('tex:envDefs', payload),
    synctexForward: (file, line, col) => invoke('tex:synctexForward', file, line, col),
    synctexInverse: (page, x, y) => invoke('tex:synctexInverse', page, x, y),
    snippet: (payload) => invoke('tex:snippet', payload),
    lint: (file) => invoke('tex:lint', file),
    latexdiff: (a, b, name) => invoke('tex:latexdiff', a, b, name),
    kpsewhich: (name) => invoke('tex:kpsewhich', name)
  },

  lookup: {
    doi: (id) => invoke('lookup:doi', id)
  },

  notes: {
    exportPdf: (opts) => invoke('notes:exportPdf', opts),
    exportWord: (opts) => invoke('notes:exportWord', opts),
    scan: () => invoke('notes:scan')
  },

  search: {
    project: (options) => invoke('search:project', options),
    replace: (options) => invoke('search:replace', options)
  },

  history: {
    list: (file) => invoke('history:list', file),
    read: (id) => invoke('history:read', id),
    restore: (id) => invoke('history:restore', id),
    snapshot: (file, content, reason) => invoke('history:snapshot', file, content, reason)
  },

  ai: {
    providers: () => invoke('ai:providers'),
    chat: (payload) => invoke('ai:chat', payload),
    test: (payload) => invoke('ai:test', payload),
    cancel: (id) => invoke('ai:cancel', id),
    historyList: (root) => invoke('ai:historyList', root),
    historySave: (record) => invoke('ai:historySave', record),
    skills: () => invoke('ai:skills'),
    addSkill: (filePath) => invoke('ai:skillAdd', filePath),
    removeSkill: (id) => invoke('ai:skillRemove', id),
    toggleSkill: (id, enabled) => invoke('ai:skillToggle', id, enabled),
    readSkill: (id) => invoke('ai:skillRead', id),
    saveSkill: (id, content) => invoke('ai:skillSave', id, content)
  },

  git: {
    status: () => invoke('git:status'),
    log: (limit) => invoke('git:log', limit),
    diff: (file, staged) => invoke('git:diff', file, staged),
    stage: (file) => invoke('git:stage', file),
    commit: (msg, all) => invoke('git:commit', msg, all),
    pull: () => invoke('git:pull'),
    push: () => invoke('git:push'),
    branches: () => invoke('git:branches'),
    checkout: (b) => invoke('git:checkout', b),
    init: () => invoke('git:init')
  },

  on,
  assetUrl
};

contextBridge.exposeInMainWorld('folio', api);
