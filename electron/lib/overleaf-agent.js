'use strict';
// A local copy of the Overleaf project that is open in live mode, for the coding agents.
// The agents only edit folders on disk, so each turn starts by bringing this copy up to date
// with the cloud, and what the agent changed waits here until the user reviews and pushes it.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { merge3 } = require('./overleaf-ot');

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 150 * 1024 * 1024;
const MAX_DIFF_BYTES = 2 * 1024 * 1024;
const TEXT_EXT = /\.(?:tex|ltx|bib|sty|cls|bst|bbx|cbx|dtx|ins|md|txt|csv|tsv|json|ya?ml|toml|lua|py|js|ts|sh|pl|svg|m|r|jl|xml|html?|cfg|def|clo|fd|latexmkrc)$/i;
const BUILD_OUTPUT = /\.(?:aux|log|out|toc|lof|lot|loa|lol|fls|fdb_latexmk|synctex|synctex\.gz|synctex\(busy\)|bbl|blg|bcf|run\.xml|nav|snm|vrb|xdv|dvi|idx|ilg|ind|glo|gls|glg|acn|acr|alg|ist|thm|brf|spl)$/i;
const SKIP_DIRS = new Set(['node_modules', '__pycache__', '.git', '.latex_cache']);

const sha1 = (buffer) => crypto.createHash('sha1').update(buffer).digest('hex');

function looksLikeText(name, buffer) {
  return (TEXT_EXT.test(name) || /^\.?latexmkrc$/i.test(name)) && !buffer.includes(0);
}

class LiveAgentWorkspace {
  /** @param {{ live: import('./overleaf-live').OverleafLiveManager, dir: string }} options */
  constructor({ live, dir }) {
    this.live = live;
    this.dir = dir;
    this.busy = false;
  }

  /** The folder the agent works in for the project that is connected now, or '' when none is. */
  root(projectId = this.live?.active ? this.live.projectId : '') {
    return projectId && /^[a-f0-9]{24}$/i.test(projectId) ? path.join(this.dir, projectId, 'files') : '';
  }

  _manifestFile(projectId) { return path.join(this.dir, projectId, 'manifest.json'); }

  async _load(projectId) {
    try {
      const data = JSON.parse(await fsp.readFile(this._manifestFile(projectId), 'utf8'));
      return data && typeof data.files === 'object' && data.files ? data : { files: {} };
    } catch { return { files: {} }; }
  }

  async _save(projectId, manifest) {
    const file = this._manifestFile(projectId);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.' + crypto.randomUUID() + '.tmp';
    await fsp.writeFile(tmp, JSON.stringify(manifest));
    await fsp.rename(tmp, file);
  }

  /** Resolves a project-relative path inside the workspace, refusing anything that climbs out. */
  _abs(root, rel) {
    const target = path.resolve(root, rel);
    if (target !== root && !target.startsWith(root + path.sep)) throw new Error('无效的文件路径：' + rel);
    return target;
  }

  async _exclusive(fn) {
    if (this.busy) throw new Error('另一个 Overleaf 工作区操作正在进行');
    this.busy = true;
    try { return await fn(); } finally { this.busy = false; }
  }

  _requireLive() {
    if (!this.live?.active) throw new Error('尚未连接 Overleaf 实时项目');
    return this.live.projectId;
  }

  /**
   * Brings the workspace up to date with the cloud before the agent runs. Files the agent
   * changed earlier and the user has not pushed yet keep those changes, merged onto whatever
   * collaborators did meanwhile, so a conversation can refine an edit over several turns.
   */
  prepare() {
    return this._exclusive(async () => {
      const projectId = this._requireLive();
      const root = this.root(projectId);
      await fsp.mkdir(root, { recursive: true });
      const manifest = await this._load(projectId);
      const seen = new Set();
      const skipped = [];
      let total = 0;
      for (const entity of this.live.listEntities()) {
        const rel = entity.rel;
        let abs;
        try { abs = this._abs(root, rel); } catch { continue; }
        seen.add(rel);
        const record = manifest.files[rel];
        const local = await fsp.readFile(abs).catch(() => null);
        await fsp.mkdir(path.dirname(abs), { recursive: true });
        if (entity.entityType === 'doc') {
          const cloud = await this.live.fetchDocText(entity.id);
          if (local === null) {
            // Missing locally: the agent deleted it (keep that pending) or it is new to us.
            if (!record) await fsp.writeFile(abs, cloud);
          } else if (!record || record.kind !== 'doc') {
            // A file the agent created where the cloud now has one too: its version stays, as an edit.
          } else {
            const text = local.toString('utf8');
            const next = text === record.base ? cloud : merge3(record.base, text, cloud).text;
            if (next !== text) await fsp.writeFile(abs, next);
          }
          manifest.files[rel] = { kind: 'doc', id: entity.id, base: cloud };
          continue;
        }
        // Binary files: downloaded once per Overleaf file id, and only up to the size limits.
        const unchanged = record?.kind === 'file' && record.id === entity.id && !record.skipped;
        if (local !== null && record?.kind === 'file' && !record.skipped && sha1(local) !== record.hash) {
          manifest.files[rel] = { ...record, id: entity.id };
          continue; // changed by the agent, not pushed yet
        }
        if (local === null && record?.kind === 'file' && !record.skipped) {
          manifest.files[rel] = { ...record, id: entity.id };
          continue; // deleted by the agent, not pushed yet
        }
        if (unchanged && local !== null) { total += local.length; continue; }
        if (total >= MAX_TOTAL_BYTES) {
          skipped.push(rel);
          manifest.files[rel] = { kind: 'file', id: entity.id, skipped: true };
          continue;
        }
        try {
          const fetched = await this.live.fetchFile(entity.id);
          const buffer = await fsp.readFile(fetched.localPath);
          if (buffer.length > MAX_FILE_BYTES || total + buffer.length > MAX_TOTAL_BYTES) throw new Error('too large');
          await fsp.writeFile(abs, buffer);
          total += buffer.length;
          manifest.files[rel] = { kind: 'file', id: entity.id, hash: sha1(buffer) };
        } catch {
          skipped.push(rel);
          manifest.files[rel] = { kind: 'file', id: entity.id, skipped: true };
        }
      }
      // Gone from the cloud: drop our copy unless the agent changed it (then it waits as a new file).
      for (const [rel, record] of Object.entries(manifest.files)) {
        if (seen.has(rel)) continue;
        delete manifest.files[rel];
        if (record.skipped) continue;
        let abs;
        try { abs = this._abs(root, rel); } catch { continue; }
        const local = await fsp.readFile(abs).catch(() => null);
        if (local === null) continue;
        const untouched = record.kind === 'doc' ? local.toString('utf8') === record.base : sha1(local) === record.hash;
        if (untouched) await fsp.rm(abs, { force: true });
      }
      for (const entity of this.live.pathToEntity.values()) {
        if (entity.entityType !== 'folder') continue;
        try { await fsp.mkdir(this._abs(root, entity.rel), { recursive: true }); } catch {}
      }
      await this._save(projectId, manifest);
      return { root, skipped };
    });
  }

  _walk(root) {
    const out = [];
    const stack = [''];
    while (stack.length && out.length < 10000) {
      const relDir = stack.pop();
      let entries;
      try { entries = fs.readdirSync(path.join(root, relDir), { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (entry.name.startsWith('.') && !/^\.latexmkrc$/i.test(entry.name)) continue;
        const rel = relDir ? relDir + '/' + entry.name : entry.name;
        if (entry.isDirectory()) {
          if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('_minted')) stack.push(rel);
        } else if (entry.isFile()) out.push(rel);
      }
    }
    return out;
  }

  /** True for files a local TeX run leaves behind: never offered for upload. */
  _isBuildOutput(rel, all) {
    if (BUILD_OUTPUT.test(rel)) return true;
    const pdf = rel.match(/^(.*)\.pdf$/i);
    return Boolean(pdf && all.has(pdf[1] + '.tex'));
  }

  /**
   * What differs between the workspace and the cloud copy it was last brought up to date with.
   * Each change: { file, kind: added|modified|deleted, binary, left, right, conflict }.
   * `conflict` means a collaborator has since edited the same lines of that doc.
   */
  async pending() {
    const projectId = this.live?.active ? this.live.projectId : '';
    if (!projectId) return { changes: [], live: false };
    const root = this.root(projectId);
    const manifest = await this._load(projectId);
    const present = new Set(this._walk(root));
    const changes = [];
    let bytes = 0;
    const withText = (change, left, right) => {
      bytes += Buffer.byteLength(left) + Buffer.byteLength(right);
      if (bytes > MAX_DIFF_BYTES) return { ...change, large: true, left: '', right: '' };
      return { ...change, left, right };
    };
    for (const [rel, record] of Object.entries(manifest.files)) {
      if (record.skipped) continue;
      if (!present.has(rel)) {
        changes.push(record.kind === 'doc' ? withText({ file: rel, kind: 'deleted', binary: false }, record.base, '') : { file: rel, kind: 'deleted', binary: true });
        continue;
      }
      present.delete(rel);
      const local = await fsp.readFile(this._abs(root, rel)).catch(() => null);
      if (local === null) continue;
      if (record.kind === 'doc') {
        const text = local.toString('utf8');
        if (text === record.base) continue;
        let conflict = false;
        try {
          const cloud = await this.live.fetchDocText(record.id);
          conflict = cloud !== record.base && merge3(record.base, text, cloud).conflict;
        } catch {}
        changes.push(withText({ file: rel, kind: 'modified', binary: false, conflict }, record.base, text));
      } else if (sha1(local) !== record.hash) {
        changes.push({ file: rel, kind: 'modified', binary: true });
      }
    }
    const all = new Set([...present, ...Object.keys(manifest.files)]);
    for (const rel of present) {
      if (this._isBuildOutput(rel, all) || manifest.files[rel]?.skipped) continue;
      const local = await fsp.readFile(this._abs(root, rel)).catch(() => null);
      if (local === null) continue;
      const name = path.basename(rel);
      if (looksLikeText(name, local)) changes.push(withText({ file: rel, kind: 'added', binary: false }, '', local.toString('utf8')));
      else changes.push({ file: rel, kind: 'added', binary: true });
    }
    changes.sort((a, b) => a.file.localeCompare(b.file));
    return { changes, live: true, writable: ['owner', 'readAndWrite', 'read-write'].includes(this.live.access) };
  }

  async _ensureFolder(relDir) {
    if (!relDir || relDir === '.') return '';
    const live = this.live;
    let current = '';
    for (const part of relDir.split('/')) {
      const next = current ? current + '/' + part : part;
      const existing = live.pathToEntity.get(`overleaf://${live.projectId}/${next}`);
      if (!existing) await live.createFolder(current ? `overleaf://${live.projectId}/${current}` : '', part);
      else if (existing.entityType !== 'folder') throw new Error('云端已有同名文件：' + next);
      current = next;
    }
    return `overleaf://${live.projectId}/${current}`;
  }

  /** Sends the chosen changes to Overleaf. Each file reports on its own; one failure does not stop the rest. */
  push(files) {
    return this._exclusive(async () => {
      const projectId = this._requireLive();
      const root = this.root(projectId);
      const wanted = new Set(Array.isArray(files) ? files.map(String) : []);
      const { changes } = await this.pending();
      const manifest = await this._load(projectId);
      const results = [];
      for (const change of changes) {
        if (!wanted.has(change.file)) continue;
        const rel = change.file;
        const virtual = `overleaf://${projectId}/${rel}`;
        try {
          const abs = this._abs(root, rel);
          if (change.kind === 'deleted') {
            if (this.live.pathToEntity.has(virtual)) await this.live.deleteEntity(virtual);
            delete manifest.files[rel];
          } else if (change.kind === 'modified' && !change.binary) {
            const record = manifest.files[rel];
            const mine = await fsp.readFile(abs, 'utf8');
            const res = await this.live.pushDocText(record.id, record.base, mine);
            if (res.text !== mine) await fsp.writeFile(abs, res.text);
            manifest.files[rel] = { kind: 'doc', id: record.id, base: res.text };
            if (res.conflict) results.push({ file: rel, ok: true, conflict: true });
          } else {
            // New files and changed binaries go up as uploads; Overleaf replaces a file of the same name.
            const folder = await this._ensureFolder(path.posix.dirname(rel));
            const buffer = await fsp.readFile(abs);
            const res = await this.live.uploadFile(folder, abs);
            const entity = res.id ? this.live.idToEntity.get(res.id) : null;
            manifest.files[rel] = entity?.entityType === 'doc'
              ? { kind: 'doc', id: res.id, base: buffer.toString('utf8') }
              : { kind: 'file', id: res.id || '', hash: sha1(buffer) };
          }
          if (!results.some((r) => r.file === rel)) results.push({ file: rel, ok: true });
        } catch (err) {
          results.push({ file: rel, ok: false, error: err?.message || String(err) });
        }
      }
      await this._save(projectId, manifest);
      return { results };
    });
  }

  /** Throws away the agent's changes to these files, putting back the cloud copy. */
  discard(files) {
    return this._exclusive(async () => {
      const projectId = this._requireLive();
      const root = this.root(projectId);
      const manifest = await this._load(projectId);
      for (const rel of Array.isArray(files) ? files.map(String) : []) {
        const abs = this._abs(root, rel);
        const record = manifest.files[rel];
        if (!record) { await fsp.rm(abs, { force: true }); continue; }
        if (record.skipped) continue;
        await fsp.mkdir(path.dirname(abs), { recursive: true });
        if (record.kind === 'doc') { await fsp.writeFile(abs, record.base); continue; }
        const fetched = await this.live.fetchFile(record.id);
        const buffer = await fsp.readFile(fetched.localPath);
        await fsp.writeFile(abs, buffer);
        manifest.files[rel] = { kind: 'file', id: record.id, hash: sha1(buffer) };
      }
      await this._save(projectId, manifest);
      return { ok: true };
    });
  }
}

module.exports = { LiveAgentWorkspace };
