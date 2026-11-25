'use strict';
/**
 * Vault scan for the Obsidian-style Markdown features: lists every project file
 * (for link and embed resolution) and returns the text of each Markdown note.
 * Parsing happens in the renderer (src/js/note-parse.js).
 */
const fsp = require('node:fs').promises;
const path = require('node:path');
const { IGNORED_DIRS } = require('./fsops');

const LIMITS = { files: 20000, notes: 5000, noteBytes: 1024 * 1024, depth: 12 };

async function scanVault(root, limits = LIMITS) {
  if (!root) return { ok: false, error: '未打开项目' };
  const files = [];
  const notes = [];
  let truncated = false;
  const walk = async (dir, depth) => {
    if (truncated || depth > limits.depth) return;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) await walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      if (files.length >= limits.files) {
        truncated = true;
        return;
      }
      const rel = path.relative(root, full).split(path.sep).join('/');
      files.push({ path: full, rel });
      if (!/\.md$/i.test(entry.name)) continue;
      if (notes.length >= limits.notes) {
        truncated = true;
        continue;
      }
      try {
        const stat = await fsp.stat(full);
        if (stat.size > limits.noteBytes) continue;
        notes.push({ path: full, rel, mtime: stat.mtimeMs, text: await fsp.readFile(full, 'utf8') });
      } catch {}
    }
  };
  await walk(root, 0);
  return { ok: true, root, files, notes, truncated };
}

module.exports = { scanVault, LIMITS };
