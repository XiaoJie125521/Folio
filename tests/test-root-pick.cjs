// A main document picked by hand is kept per project folder and restored on open; going back
// to automatic detection forgets it. Runs on Windows in CI, so paths use the platform's own form.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ProjectService } = require('../electron/lib/fsops.js');

function memoryStore() {
  const data = {};
  return {
    get(key, fallback) { let cur = data; for (const p of key.split('.')) { if (cur == null) return fallback; cur = cur[p]; } return cur === undefined ? fallback : cur; },
    set(key, value) { const parts = key.split('.'); let cur = data; for (const p of parts.slice(0, -1)) cur = cur[p] = cur[p] || {}; cur[parts.at(-1)] = value; }
  };
}

(async () => {
  const dir = fs.mkdtempSync(path.join(process.env.TEMP || os.tmpdir(), 'folio-root-'));
  const other = fs.mkdtempSync(path.join(process.env.TEMP || os.tmpdir(), 'folio-root-'));
  try {
    fs.writeFileSync(path.join(dir, 'main.tex'), '\\documentclass{article}\\begin{document}a\\end{document}\n');
    fs.mkdirSync(path.join(dir, '子文件夹', 'deep'), { recursive: true });
    const alt = path.join(dir, '子文件夹', 'deep', 'alt.tex');
    fs.writeFileSync(alt, '\\documentclass{article}\\begin{document}b\\end{document}\n');
    fs.writeFileSync(path.join(other, 'main.tex'), '\\documentclass{article}\\begin{document}c\\end{document}\n');
    const store = memoryStore();
    const project = new ProjectService(store, dir);
    project.pushRecent = () => {};
    project.startWatch = () => {};

    let info = await project.open(dir);
    assert.equal(path.basename(info.rootFile), 'main.tex', 'detected at first');
    assert.equal(info.rootPinned, false);

    project.setRootFile(alt, true);
    assert.equal(project.info().rootPinned, true);
    info = await project.open(other);
    assert.equal(path.basename(info.rootFile), 'main.tex', 'another folder keeps its own main document');
    assert.equal(info.rootPinned, false);

    info = await project.open(dir);
    assert.equal(info.rootFile, alt, 'the pick comes back on open');
    assert.equal(info.rootPinned, true);
    if (process.platform === 'win32') {
      info = await project.open(dir.toUpperCase());
      assert.equal(path.basename(info.rootFile), 'alt.tex', 'drive and folder case do not matter on Windows');
    }

    project.setRootFile(path.join(dir, 'main.tex'), false);
    info = await project.open(dir);
    assert.equal(info.rootFile, alt, 'a switch for one build does not replace the pick');

    fs.rmSync(alt);
    info = await project.open(dir);
    assert.equal(path.basename(info.rootFile), 'main.tex', 'a deleted pick falls back to detection');
    fs.writeFileSync(alt, 'x');

    project.setRootFile(alt, true);
    assert.equal(path.basename(await project.unpinRootFile()), 'main.tex', 're-detecting forgets the pick');
    info = await project.open(dir);
    assert.equal(info.rootPinned, false);
    console.log('PASS root pick: kept per folder, restored on open, falls back when deleted, forgotten on re-detect.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
})().catch((err) => { console.error(err); process.exit(1); });
