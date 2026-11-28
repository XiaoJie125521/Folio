'use strict';
/**
 * Grammar and spelling checks with LTeX+ (LanguageTool for LaTeX and Markdown), run as a
 * language server. The server is started on first use and kept running; documents are sent
 * as full text and diagnostics come back as `diagnostics` events.
 *
 * Install location: <userData>/tools/ltex-ls-plus-<version>/ (or the grammar.ltexPath setting).
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL, fileURLToPath } = require('node:url');
const { EventEmitter } = require('node:events');
const { killTree, commandFor } = require('./run');

const LANGUAGE_IDS = { '.tex': 'latex', '.ltx': 'latex', '.md': 'markdown', '.markdown': 'markdown' };

/** Newest ltex-ls-plus folder under dir, or ''. */
function findInstall(dir) {
  let best = '';
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!/^ltex-ls-plus-\d+\.\d+\.\d+$/.test(name)) continue;
    const bin = path.join(dir, name, 'bin', process.platform === 'win32' ? 'ltex-ls-plus.bat' : 'ltex-ls-plus');
    if (!fs.existsSync(bin)) continue;
    if (!best || name.localeCompare(path.basename(best), undefined, { numeric: true }) > 0) best = path.join(dir, name);
  }
  return best;
}

class LtexService extends EventEmitter {
  constructor({ store, userData }) {
    super();
    this.store = store;
    this.toolsDir = path.join(userData, 'tools');
    this.child = null;
    this.ready = null;
    this.nextId = 1;
    this.pending = new Map();
    this.docs = new Map(); // uri → version
    this.buffer = Buffer.alloc(0);
    this.state = 'idle';
  }

  /** The install folder (custom path or the newest one under tools/), or ''. */
  home() {
    const custom = String(this.store.get('grammar.ltexPath', '') || '').trim();
    if (custom) {
      const base = /[\\/]bin[\\/]ltex-ls-plus(\.bat)?$/.test(custom) ? path.dirname(path.dirname(custom)) : custom;
      return fs.existsSync(path.join(base, 'bin')) ? base : '';
    }
    return findInstall(this.toolsDir);
  }

  status() {
    const home = this.home();
    return { installed: !!home, home, version: home ? path.basename(home).replace(/^ltex-ls-plus-/, '') : '', state: this.state, toolsDir: this.toolsDir };
  }

  settings() {
    const g = this.store.get('grammar', {}) || {};
    const language = g.language || 'en-US';
    const words = (g.dictionary || []).filter(Boolean);
    const rules = (g.disabledRules || []).filter(Boolean);
    return {
      enabled: ['latex', 'markdown'],
      language,
      dictionary: { [language]: words },
      disabledRules: { [language]: rules },
      hiddenFalsePositives: { [language]: (g.hiddenFalsePositives || []).filter(Boolean) },
      additionalRules: { motherTongue: g.motherTongue || 'zh-CN', enablePickyRules: !!g.picky },
      checkFrequency: 'edit',
      completionEnabled: false,
      diagnosticSeverity: 'information',
      sentenceCacheSize: 4000,
      latex: { commands: g.latexCommands || {}, environments: g.latexEnvironments || {} },
      markdown: { nodes: {} },
      statusBarItem: false
    };
  }

  /** Start the server if needed. Resolves when initialised; rejects if it is not installed or fails. */
  ensure() {
    if (this.ready) return this.ready;
    const home = this.home();
    if (!home) return Promise.reject(Object.assign(new Error('未安装 LTeX+'), { code: 'NOT_INSTALLED' }));
    const bin = path.join(home, 'bin', process.platform === 'win32' ? 'ltex-ls-plus.bat' : 'ltex-ls-plus');
    const jdk = fs.readdirSync(home).find((n) => /^jdk/.test(n));
    // The launcher prefers $JAVA_HOME; point it at the bundled JDK so an older system Java is not used.
    const env = { ...process.env, ...(jdk ? { JAVA_HOME: path.join(home, jdk) } : {}), JAVA_OPTS: process.env.JAVA_OPTS || '-Xms64m -Xmx1g' };
    this.setState('starting');
    this.ready = new Promise((resolve, reject) => {
      let child;
      try {
        // On Windows the launcher is a .bat; commandFor quotes the path for cmd.exe, so a folder with
        // spaces (C:\Users\John Smith\…) still runs. A plain shell:true spawn splits it at the first space.
        const cmd = commandFor(bin, []);
        child = spawn(cmd.exe, cmd.args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: cmd.windowsVerbatimArguments });
      } catch (err) {
        this.ready = null; this.setState('error'); reject(err); return;
      }
      this.child = child;
      child.stdout.on('data', (chunk) => this.onData(chunk));
      child.stderr.on('data', () => {});
      child.on('error', (err) => { this.reset('error'); reject(err); });
      child.on('exit', () => this.reset(this.state === 'stopping' ? 'idle' : 'error'));
      this.request('initialize', {
        processId: process.pid,
        clientInfo: { name: 'Folio' },
        rootUri: null,
        capabilities: {
          workspace: { configuration: true, didChangeConfiguration: { dynamicRegistration: false } },
          textDocument: {
            synchronization: { didSave: false },
            publishDiagnostics: { relatedInformation: false },
            codeAction: { codeActionLiteralSupport: { codeActionKind: { valueSet: ['quickfix', 'refactor', 'source'] } } }
          },
          window: { workDoneProgress: false }
        },
        initializationOptions: { locale: 'zh-CN', customCapabilities: {} }
      }, 120000).then(() => {
        this.notify('initialized', {});
        this.notify('workspace/didChangeConfiguration', { settings: { ltex: this.settings() } });
        this.setState('ready');
        resolve();
      }, (err) => { this.stop(); reject(err); });
    });
    return this.ready;
  }

  setState(state) { this.state = state; this.emit('status', this.status()); }

  reset(state) {
    for (const { reject } of this.pending.values()) reject(new Error('LTeX+ 已退出'));
    this.pending.clear();
    this.docs.clear();
    this.child = null;
    this.ready = null;
    this.buffer = Buffer.alloc(0);
    this.setState(state);
  }

  stop() {
    if (!this.child) return;
    this.state = 'stopping';
    const child = this.child;
    try { this.notify('exit', null); } catch {}
    setTimeout(() => { if (child.exitCode === null) killTree(child.pid); }, 1500).unref?.();
    try { child.stdin.end(); } catch {}
  }

  /* ------------------------------------------------------------ JSON-RPC */
  send(message) {
    if (!this.child) throw new Error('LTeX+ 未运行');
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }), 'utf8');
    this.child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.child.stdin.write(body);
  }

  notify(method, params) { this.send({ method, params }); }

  request(method, params, timeout = 60000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`LTeX+ ${method} 超时`)); }, timeout);
      this.pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      try { this.send({ id, method, params }); } catch (err) { clearTimeout(timer); this.pending.delete(id); reject(err); }
    });
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const head = this.buffer.indexOf('\r\n\r\n');
      if (head < 0) return;
      const m = /Content-Length:\s*(\d+)/i.exec(this.buffer.slice(0, head).toString('ascii'));
      if (!m) { this.buffer = this.buffer.slice(head + 4); continue; }
      const len = Number(m[1]);
      if (this.buffer.length < head + 4 + len) return;
      const body = this.buffer.slice(head + 4, head + 4 + len).toString('utf8');
      this.buffer = this.buffer.slice(head + 4 + len);
      let msg;
      try { msg = JSON.parse(body); } catch { continue; }
      this.onMessage(msg);
    }
  }

  onMessage(msg) {
    if (msg.id != null && !msg.method) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message || 'LTeX+ 出错')); else p.resolve(msg.result);
      return;
    }
    if (msg.method === 'textDocument/publishDiagnostics') {
      const { uri, diagnostics } = msg.params || {};
      let file = '';
      try { file = fileURLToPath(uri); } catch { return; }
      this.emit('diagnostics', { file, diagnostics: diagnostics || [] });
      return;
    }
    if (msg.id != null) {
      // Server → client requests.
      let result = null;
      if (msg.method === 'workspace/configuration') result = (msg.params?.items || []).map((item) => (item.section === 'ltex' || !item.section ? this.settings() : null));
      try { this.send({ id: msg.id, result }); } catch {}
    }
  }

  /* --------------------------------------------------------------- documents */
  async update(file, text) {
    const languageId = LANGUAGE_IDS[path.extname(file).toLowerCase()];
    if (!languageId) return { ok: false, error: '只检查 .tex 和 .md 文件' };
    await this.ensure();
    const uri = pathToFileURL(file).href;
    const version = (this.docs.get(uri) || 0) + 1;
    if (version === 1) this.notify('textDocument/didOpen', { textDocument: { uri, languageId, version, text } });
    else this.notify('textDocument/didChange', { textDocument: { uri, version }, contentChanges: [{ text }] });
    this.docs.set(uri, version);
    return { ok: true, version };
  }

  close(file) {
    const uri = pathToFileURL(file).href;
    if (!this.child || !this.docs.has(uri)) return;
    this.notify('textDocument/didClose', { textDocument: { uri } });
    this.docs.delete(uri);
  }

  /** Quick fixes for one diagnostic: [{ title, kind, edits: [{ range, newText }], command }] */
  async codeActions(file, diagnostic) {
    await this.ensure();
    const uri = pathToFileURL(file).href;
    const actions = await this.request('textDocument/codeAction', { textDocument: { uri }, range: diagnostic.range, context: { diagnostics: [diagnostic], only: ['quickfix'] } }, 20000);
    return (actions || []).map((a) => {
      const changes = a.edit?.changes?.[uri] || (a.edit?.documentChanges || []).filter((d) => d.textDocument?.uri === uri).flatMap((d) => d.edits || []);
      const command = a.command && typeof a.command === 'object' ? a.command : null;
      return { title: a.title, kind: a.kind || '', edits: changes || [], command: command ? { name: command.command, args: command.arguments || [] } : null };
    });
  }

  /** Settings changed (dictionary, rules, language): tell the server; it re-checks open documents. */
  reconfigure() {
    if (this.state !== 'ready') return;
    try { this.notify('workspace/didChangeConfiguration', { settings: { ltex: this.settings() } }); } catch {}
  }
}

module.exports = { LtexService, findInstall };
