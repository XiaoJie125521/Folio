'use strict';
// The agent's local copy of a live Overleaf project: pulling, reviewing and pushing changes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { lineDiffOp, merge3, applyOp } = require('../electron/lib/overleaf-ot');
const { OverleafLiveManager, overleafRoot } = require('../electron/lib/overleaf-live');
const { LiveAgentWorkspace } = require('../electron/lib/overleaf-agent');

(async () => {
  // 1. Line diffs keep separate edits apart, and always reproduce the new text.
  {
    const base = 'a\nb\nc\nd\ne\n';
    const op = lineDiffOp(base, 'a\nB\nc\nd\nE\n');
    assert.equal(op.length, 4);
    assert.equal(applyOp(base, op), 'a\nB\nc\nd\nE\n');
    for (const [from, to] of [['', 'x'], ['x', ''], ['a\nb', 'a\nb\nc'], ['same', 'same'], ['中文\n', '中文\n英文\n']]) {
      assert.equal(applyOp(from, lineDiffOp(from, to)), to);
    }
    let seed = 11;
    const rand = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32;
    const mutate = (text) => {
      const lines = text.split('\n');
      for (let k = 0; k < 3; k++) {
        const i = Math.floor(rand() * lines.length);
        const r = rand();
        if (r < 0.33) lines.splice(i, 1);
        else if (r < 0.66) lines.splice(i, 0, 'new' + Math.floor(rand() * 9));
        else lines[i] = 'chg' + Math.floor(rand() * 9);
      }
      return lines.join('\n');
    };
    for (let k = 0; k < 500; k++) {
      const start = Array.from({ length: 10 }, (_, i) => 'line' + i).join('\n');
      const mine = mutate(start);
      const theirs = mutate(start);
      assert.equal(applyOp(start, lineDiffOp(start, mine)), mine);
      assert.equal(typeof merge3(start, mine, theirs).text, 'string');
    }
  }

  // 2. Three-way merge keeps both sides' edits and flags edits to the same lines.
  {
    const base = 'a\nb\nc\nd\ne\n';
    assert.deepEqual(merge3(base, 'a\nB\nc\nd\ne\n', 'a\nb\nc\nd\nE\n'), { text: 'a\nB\nc\nd\nE\n', conflict: false });
    assert.equal(merge3(base, 'a\nB\nc\nd\ne\n', 'a\nX\nc\nd\ne\n').conflict, true);
    assert.deepEqual(merge3(base, base, 'theirs'), { text: 'theirs', conflict: false });
    assert.deepEqual(merge3(base, 'mine', base), { text: 'mine', conflict: false });
  }

  // 3. Workspace against a live manager with a fake Overleaf.
  const projectId = 'abcdef0123456789abcdef01';
  const rootFolderId = '111111111111111111111111';
  const mainId = '333333333333333333333333';
  const introId = '444444444444444444444444';
  const figId = '555555555555555555555555';
  const subId = '222222222222222222222222';
  const server = new Map([[mainId, 'line1\nline2\nline3\nline4\n'], [introId, 'intro\n']]);
  const versions = new Map([[mainId, 1], [introId, 1]]);
  const uploads = [];
  const deletes = [];
  let nextId = 0x700000;
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || os.tmpdir(), 'folio-agent-'));
  const session = {
    async request(url, opts = {}) {
      const json = (data) => ({ ok: true, json: async () => data, arrayBuffer: async () => new ArrayBuffer(0) });
      if (/\/file\/[a-f0-9]+$/.test(url) && !opts.method) {
        const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);
        return { ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) };
      }
      if (/\/upload\?folder_id=/.test(url)) {
        const name = opts.body.get('name');
        uploads.push({ name, folder: url.split('folder_id=')[1] });
        const id = (nextId++).toString(16).padStart(24, '0');
        return json({ success: true, entity_id: id, entity_type: /\.tex$/.test(name) ? 'doc' : 'file' });
      }
      if (opts.method === 'DELETE') { deletes.push(url); return json({}); }
      if (/\/folder$/.test(url)) {
        const body = JSON.parse(opts.body);
        return json({ _id: (nextId++).toString(16).padStart(24, '0'), name: body.name });
      }
      throw new Error('unexpected request ' + url);
    }
  };
  let emit = null;
  const live = new OverleafLiveManager({
    session,
    cacheDir: path.join(tmp, 'cache'),
    emitToRenderer: () => {},
    bridgeFactory: async ({ onEvent }) => {
      emit = onEvent;
      setTimeout(() => onEvent('connected', {
        project: {
          _id: projectId, name: 'Paper', rootDoc_id: mainId,
          rootFolder: [{ _id: rootFolderId, name: 'rootFolder', docs: [{ _id: mainId, name: 'main.tex' }], fileRefs: [{ _id: figId, name: 'fig.png' }],
            folders: [{ _id: subId, name: 'sections', docs: [{ _id: introId, name: 'intro.tex' }], fileRefs: [], folders: [] }] }]
        },
        permissionsLevel: 'owner', protocolVersion: 2, csrf: 'csrf', userId: 'u1'
      }), 2);
      return {
        sendCmd(msg) {
          const { docId, requestId } = msg.payload || {};
          if (msg.type === 'joinDoc') {
            setTimeout(() => onEvent('joinDocResponse', { requestId, docId, docLines: server.get(docId).split('\n'), version: versions.get(docId) }), 1);
          } else if (msg.type === 'leaveDoc') {
            setTimeout(() => onEvent('leaveDocResponse', { requestId, docId }), 1);
          } else if (msg.type === 'applyOtUpdate') {
            server.set(docId, applyOp(server.get(docId), msg.payload.update.op));
            versions.set(docId, versions.get(docId) + 1);
            setTimeout(() => onEvent('otUpdateApplied', { doc: docId, v: msg.payload.update.v }), 1);
          }
        },
        close() {}
      };
    }
  });
  await live.connect(projectId);
  const workspace = new LiveAgentWorkspace({ live, dir: path.join(tmp, 'agent') });
  const root = workspace.root();
  assert.ok(root.includes(projectId));

  // First pull writes every doc and downloads the image.
  const first = await workspace.prepare();
  assert.deepEqual(first.skipped, []);
  assert.equal(fs.readFileSync(path.join(root, 'main.tex'), 'utf8'), 'line1\nline2\nline3\nline4\n');
  assert.equal(fs.readFileSync(path.join(root, 'sections/intro.tex'), 'utf8'), 'intro\n');
  assert.ok(fs.existsSync(path.join(root, 'fig.png')));
  assert.deepEqual((await workspace.pending()).changes, []);

  // The agent edits, adds, deletes, and leaves build output behind.
  fs.writeFileSync(path.join(root, 'main.tex'), 'line1\nLINE2 by agent\nline3\nline4\n');
  fs.mkdirSync(path.join(root, 'figures'));
  fs.writeFileSync(path.join(root, 'figures/plot.tex'), '\\begin{tikzpicture}\\end{tikzpicture}\n');
  fs.rmSync(path.join(root, 'sections/intro.tex'));
  fs.writeFileSync(path.join(root, 'main.aux'), 'aux');
  fs.writeFileSync(path.join(root, 'main.pdf'), 'pdf');

  // Meanwhile a collaborator edits another line of main.tex.
  server.set(mainId, 'line1\nline2\nline3\nline4 by collaborator\n');

  let pending = (await workspace.pending()).changes;
  assert.deepEqual(pending.map((c) => [c.file, c.kind]), [['figures/plot.tex', 'added'], ['main.tex', 'modified'], ['sections/intro.tex', 'deleted']]);
  assert.equal(pending.find((c) => c.file === 'main.tex').conflict, false);

  // A second turn keeps the unpushed edit and brings in the collaborator's.
  await workspace.prepare();
  assert.equal(fs.readFileSync(path.join(root, 'main.tex'), 'utf8'), 'line1\nLINE2 by agent\nline3\nline4 by collaborator\n');
  assert.equal(fs.existsSync(path.join(root, 'sections/intro.tex')), false, 'an unpushed deletion stays deleted');
  pending = (await workspace.pending()).changes;
  assert.equal(pending.find((c) => c.file === 'main.tex').left, 'line1\nline2\nline3\nline4 by collaborator\n');

  // Same-line edits are flagged before the push.
  server.set(mainId, 'line1\nline2 changed in the cloud\nline3\nline4 by collaborator\n');
  pending = (await workspace.pending()).changes;
  assert.equal(pending.find((c) => c.file === 'main.tex').conflict, true);
  server.set(mainId, 'line1\nline2\nline3\nline4 by collaborator\n');

  // Push only main.tex and the new file.
  const pushed = await workspace.push(['main.tex', 'figures/plot.tex']);
  assert.deepEqual(pushed.results.map((r) => [r.file, r.ok]), [['figures/plot.tex', true], ['main.tex', true]]);
  assert.equal(server.get(mainId), 'line1\nLINE2 by agent\nline3\nline4 by collaborator\n');
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].name, 'plot.tex');
  assert.ok(live.pathToEntity.has(`${overleafRoot(projectId)}/figures`), 'the folder was created first');
  assert.equal(live.docs.has(mainId), false, 'a doc joined only to push is left again');
  pending = (await workspace.pending()).changes;
  assert.deepEqual(pending.map((c) => c.file), ['sections/intro.tex']);

  // Discarding brings the deleted file back from the cloud copy.
  await workspace.discard(['sections/intro.tex']);
  assert.equal(fs.readFileSync(path.join(root, 'sections/intro.tex'), 'utf8'), 'intro\n');
  assert.deepEqual((await workspace.pending()).changes, []);

  // A deletion that is pushed removes the cloud file.
  fs.rmSync(path.join(root, 'fig.png'));
  const removed = await workspace.push(['fig.png']);
  assert.equal(removed.results[0].ok, true);
  assert.equal(deletes.length, 1);
  assert.ok(deletes[0].endsWith(`/file/${figId}`));

  // Paths that climb out of the workspace are refused.
  assert.throws(() => workspace._abs(root, '../escape.tex'), /无效的文件路径/);

  // Read-only projects can still be pulled, but not pushed.
  live.access = 'readOnly';
  fs.writeFileSync(path.join(root, 'main.tex'), 'read only edit\n');
  const refused = await workspace.push(['main.tex']);
  assert.equal(refused.results[0].ok, false);
  assert.match(refused.results[0].error, /只读/);
  assert.equal((await workspace.pending()).writable, false);

  void emit;
  await live.disconnect();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('overleaf agent workspace tests passed');
})().catch((err) => { console.error(err); process.exit(1); });
