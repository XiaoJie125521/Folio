'use strict';
/**
 * Where PDF highlights live. Keyed by the PDF's own fingerprint (from PDF.js), so renaming
 * or moving the file keeps its highlights.
 *   - PDF inside the open project → <project>/.texora/annotations/<fingerprint>.json (travels with the project)
 *   - any other PDF               → <userData>/annotations/<fingerprint>.json
 */
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { replaceFile } = require('./atomic-file');

function cleanFingerprint(value) {
  const fp = String(value || '').toLowerCase();
  if (!/^[a-z0-9]{6,64}$/.test(fp)) throw new Error('无效的 PDF 标识');
  return fp;
}

function isInside(child, parent) {
  if (!child || !parent) return false;
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function annotationFile({ pdf, fingerprint, projectRoot, userData }) {
  const fp = cleanFingerprint(fingerprint);
  const base = isInside(pdf, projectRoot) ? path.join(projectRoot, '.texora', 'annotations') : path.join(userData, 'annotations');
  return path.join(base, fp + '.json');
}

function emptyData(fingerprint) {
  return { version: 1, fingerprint, file: '', highlights: [] };
}

function sanitizeHighlight(h) {
  if (!h || typeof h !== 'object') return null;
  const page = Math.trunc(Number(h.page));
  const rects = Array.isArray(h.rects)
    ? h.rects.filter((r) => Array.isArray(r) && r.length === 4 && r.every((n) => Number.isFinite(n))).map((r) => r.map(Number))
    : [];
  if (!(page >= 1) || !rects.length) return null;
  return {
    id: String(h.id || '').slice(0, 40) || 'h' + Date.now().toString(36),
    page,
    rects,
    text: String(h.text || '').slice(0, 20000),
    color: String(h.color || 'yellow').slice(0, 20),
    note: String(h.note || '').slice(0, 20000),
    createdAt: Number(h.createdAt) || Date.now(),
    excerpted: Boolean(h.excerpted)
  };
}

async function load(opts) {
  const file = annotationFile(opts);
  try {
    const data = JSON.parse(await fsp.readFile(file, 'utf8'));
    const highlights = (Array.isArray(data.highlights) ? data.highlights : []).map(sanitizeHighlight).filter(Boolean);
    return { ...emptyData(cleanFingerprint(opts.fingerprint)), ...data, highlights, path: file };
  } catch (err) {
    if (err.code === 'ENOENT') return { ...emptyData(cleanFingerprint(opts.fingerprint)), path: file };
    throw err;
  }
}

async function save(opts, data) {
  const file = annotationFile(opts);
  const highlights = (Array.isArray(data?.highlights) ? data.highlights : []).map(sanitizeHighlight).filter(Boolean);
  const out = {
    version: 1,
    fingerprint: cleanFingerprint(opts.fingerprint),
    file: isInside(opts.pdf, opts.projectRoot) ? path.relative(opts.projectRoot, opts.pdf).split(path.sep).join('/') : path.resolve(opts.pdf),
    highlights
  };
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(out, null, 2), 'utf8');
  await replaceFile(tmp, file);
  return { path: file, count: highlights.length };
}

module.exports = { annotationFile, load, save, sanitizeHighlight, cleanFingerprint };
