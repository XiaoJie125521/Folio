import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const { treeLabel, sortTreeNodes, SORT_MODES } = await import(pathToFileURL(path.join(root, 'src/js/tree-order.js')).href);
const { ProjectService } = createRequire(import.meta.url)('../electron/lib/fsops.js');

/* ----- names: notes hide .md, other files get a type badge */
assert.deepEqual(treeLabel({ type: 'file', name: '研究计划.md' }), { name: '研究计划', ext: '' });
assert.deepEqual(treeLabel({ type: 'file', name: 'paper.final.pdf' }), { name: 'paper.final', ext: 'PDF' });
assert.deepEqual(treeLabel({ type: 'file', name: 'main.tex' }), { name: 'main', ext: 'TEX' });
assert.deepEqual(treeLabel({ type: 'file', name: '.latexmkrc' }), { name: '.latexmkrc', ext: '' });
assert.deepEqual(treeLabel({ type: 'file', name: 'Makefile' }), { name: 'Makefile', ext: '' });
assert.deepEqual(treeLabel({ type: 'dir', name: 'figures.v2' }), { name: 'figures.v2', ext: '' });

/* ----- sorting: folders first and by name; files by the chosen order; numbers sort naturally */
const nodes = [
  { type: 'file', name: 'chapter10.tex', mtime: 300 },
  { type: 'dir', name: 'b-dir' },
  { type: 'file', name: 'chapter2.tex', mtime: 100 },
  { type: 'dir', name: 'a-dir' },
  { type: 'file', name: 'Abstract.md', mtime: 200 }
];
const names = (mode) => sortTreeNodes(nodes, mode).map((n) => n.name);
assert.deepEqual(names('name-asc'), ['a-dir', 'b-dir', 'Abstract.md', 'chapter2.tex', 'chapter10.tex']);
assert.deepEqual(names('name-desc'), ['b-dir', 'a-dir', 'chapter10.tex', 'chapter2.tex', 'Abstract.md']);
assert.deepEqual(names('mtime-desc'), ['a-dir', 'b-dir', 'chapter10.tex', 'Abstract.md', 'chapter2.tex']);
assert.deepEqual(names('mtime-asc'), ['a-dir', 'b-dir', 'chapter2.tex', 'Abstract.md', 'chapter10.tex']);
assert.deepEqual(names('unknown'), names('name-asc'));
assert.equal(nodes[0].name, 'chapter10.tex', 'sorting does not reorder the input');
assert.deepEqual(SORT_MODES.map(([id]) => id), ['name-asc', 'name-desc', 'mtime-desc', 'mtime-asc']);

/* ----- main-process tree: deep folders, mtime, hidden dot files; rename never overwrites */
await fs.mkdir(path.join(root, '.tmp'), { recursive: true });
const dir = await fs.mkdtemp(path.join(root, '.tmp/test-tree-'));
try {
  const deep = path.join(dir, ...Array.from({ length: 7 }, (_, i) => `d${i}`));
  await fs.mkdir(deep, { recursive: true });
  await fs.writeFile(path.join(deep, 'leaf.md'), '# leaf');
  await fs.writeFile(path.join(dir, '.DS_Store'), '');
  await fs.writeFile(path.join(dir, '.latexmkrc'), '');
  await fs.writeFile(path.join(dir, 'a.md'), 'a');
  await fs.writeFile(path.join(dir, 'b.md'), 'b');
  const project = new ProjectService({ get: () => true }, dir);
  project.root = dir;
  const tree = await project.tree();
  assert.deepEqual(tree.map((n) => n.name).sort(), ['.latexmkrc', 'a.md', 'b.md', 'd0']);
  let node = tree.find((n) => n.name === 'd0');
  for (let i = 1; i < 7; i++) node = node.children.find((n) => n.name === `d${i}`);
  const leaf = node.children.find((n) => n.name === 'leaf.md');
  assert.ok(leaf, 'folders deeper than four levels are listed');
  assert.ok(leaf.mtime > 0, 'files carry their modification time');

  await assert.rejects(project.rename(path.join(dir, 'a.md'), 'b.md'), /同名/);
  assert.equal(await fs.readFile(path.join(dir, 'b.md'), 'utf8'), 'b', 'b.md was not overwritten');
  assert.equal(await project.rename(path.join(dir, 'a.md'), 'A.md'), path.join(dir, 'A.md'), 'case-only rename works');
} finally {
  await fs.rm(dir, { recursive: true, force: true });
}

console.log('tree: all checks passed');
