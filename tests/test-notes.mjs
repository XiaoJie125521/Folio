import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const np = await import(pathToFileURL(path.join(root, 'src/js/note-parse.js')).href);
const { renderMarkdown } = await import(pathToFileURL(path.join(root, 'src/js/markdown.js')).href);
const { scanVault } = createRequire(import.meta.url)('../electron/lib/notes.js');

/* ----- wikilink parts */
assert.deepEqual(np.splitWikiTarget('folder/Note#Heading|Alias'), { target: 'folder/Note', subpath: 'Heading', alias: 'Alias' });
assert.deepEqual(np.splitWikiTarget('Note\\|Alias'), { target: 'Note', subpath: '', alias: 'Alias' });
assert.deepEqual(np.splitWikiTarget('#^block-1'), { target: '', subpath: '^block-1', alias: '' });

/* ----- frontmatter */
const fm = np.parseFrontmatter('---\ntags: [a, "b c"]\naliases:\n  - Home\n  - 首页\ntitle: "T"\n---\nbody');
assert.deepEqual(fm.data, { tags: ['a', 'b c'], aliases: ['Home', '首页'], title: 'T' });
assert.equal(fm.endLine, 7);
assert.equal(np.parseFrontmatter('--- not frontmatter').endLine, 0);

/* ----- parseNote ignores code, math and comments */
const note = np.parseNote([
  '# Title #top',
  'See [[A]], [[B#Sec|bee]] and [md](sub/C.md#x) and ![[pic.png]].',
  '`[[not]]` $[[not]]$ %%[[hidden]]%% #tag/nested #123 issue#4',
  '```',
  '[[in-code]] #nope',
  '```',
  'block ^id-1'
].join('\n'));
assert.deepEqual(note.links.map((l) => [l.target, l.subpath, l.alias, l.embed, l.kind]), [
  ['A', '', '', false, 'wiki'], ['B', 'Sec', 'bee', false, 'wiki'], ['pic.png', '', '', true, 'wiki'], ['sub/C.md', 'x', 'md', false, 'markdown']
]);
assert.deepEqual(note.tags.map((t) => t.tag), ['top', 'tag/nested']);
assert.equal(note.title, 'Title #top');
assert.deepEqual(note.blocks, [{ id: 'id-1', line: 7 }]);

/* ----- resolution: exact path, relative, basename, nearest, alias */
const files = ['A.md', 'dir/A.md', 'dir/B.md', 'other/B.md', 'img/pic.png', 'notes/home.md'].map((rel) => ({ path: '/v/' + rel, rel }));
const scan = {
  root: '/v',
  files,
  notes: [
    { path: '/v/dir/A.md', rel: 'dir/A.md', text: '[[B]] [[../A]] [[img/pic.png]] [[Home]] [[nowhere]]' },
    { path: '/v/A.md', rel: 'A.md', text: '[[dir/A]] [[B]]' },
    { path: '/v/dir/B.md', rel: 'dir/B.md', text: '' },
    { path: '/v/other/B.md', rel: 'other/B.md', text: '' },
    { path: '/v/notes/home.md', rel: 'notes/home.md', text: '---\naliases: [Home]\n---\n' }
  ]
};
const ix = np.buildVaultIndex(scan);
assert.deepEqual(ix.notes.get('/v/dir/A.md').links.map((l) => l.resolved), ['/v/dir/B.md', '/v/A.md', '/v/img/pic.png', '/v/notes/home.md', null]);
assert.deepEqual(ix.notes.get('/v/A.md').links.map((l) => l.resolved), ['/v/dir/A.md', '/v/dir/B.md']);
assert.equal(np.resolveLinkTarget('../../escape', '/v/dir/A.md', ix), null);
assert.deepEqual(ix.backlinks.get('/v/dir/B.md').map((b) => b.from).sort(), ['/v/A.md', '/v/dir/A.md']);

/* ----- unlinked mentions, sections */
const ix2 = np.buildVaultIndex({ root: '/v', files: [{ path: '/v/Plan.md', rel: 'Plan.md' }, { path: '/v/x.md', rel: 'x.md' }], notes: [
  { path: '/v/Plan.md', rel: 'Plan.md', text: '# Plan' },
  { path: '/v/x.md', rel: 'x.md', text: 'the plan is good\n[[Plan]] linked plan\nairplane' }
] });
assert.deepEqual(np.unlinkedMentions(ix2, '/v/Plan.md').map((m) => m.line), [1]);
assert.equal(np.noteSection('# A\na\n## B\nb\n## C\nc', 'B'), '## B\nb');
assert.equal(np.subpathLine('# A\n## B\nx ^blk', '^blk'), 3);

/* ----- rendering */
const plain = renderMarkdown('Hi [[A]] #tag $x$ <b>');
assert.ok(plain.includes('[[A]]') && plain.includes('#tag') && plain.includes('$x$') && plain.includes('&lt;b&gt;'), 'plain mode keeps old behaviour');

const opts = {
  vault: true,
  math: true,
  resolveLink: (t) => (t === 'A' ? { path: '/v/A.md' } : null),
  resolveAsset: (t) => (t === 'pic.png' ? 'asset://local/?p=%2Fv%2Fpic.png' : null),
  embedNote: (t) => (t === 'A' ? '<p>embedded A</p>' : null)
};
const html = renderMarkdown([
  '---', 'tags: [x]', '---',
  'Go [[A|to a]] or [[Missing]] ==hi== #t1',
  '',
  '> [!WARNING]- Careful',
  '> - [ ] sub task',
  '',
  '- [x] done',
  '  - nested',
  '',
  '![[A]]',
  '![[pic.png|120]]',
  '$$a^2$$',
  '%% secret %%',
  '<script>alert(1)</script>'
].join('\n'), opts);
assert.ok(html.includes('class="md-properties"'));
assert.ok(html.includes('class="md-wikilink" data-target="A" data-subpath="" data-path="/v/A.md">to a</a>'));
assert.ok(html.includes('class="md-wikilink is-unresolved" data-target="Missing"'));
assert.ok(html.includes('<mark>hi</mark>'));
assert.ok(html.includes('data-tag="t1"'));
assert.ok(/<details class="callout" data-callout="warning" data-line="6">/.test(html), 'callout keeps its source line');
assert.ok(html.includes('<li class="task-list-item" data-line="7"'), 'task inside callout maps to source line 7');
assert.ok(/<li class="task-list-item is-checked" data-line="9"[^>]*><input[^>]*checked \/> done<ul><li data-line="10">nested<\/li><\/ul><\/li><\/ul>/.test(html), 'nested list');
assert.ok(html.includes('<div class="md-embed-note">') && html.includes('embedded A'));
assert.ok(html.includes('src="asset://local/?p=%2Fv%2Fpic.png"') && html.includes('width="120"'));
assert.ok(html.includes('md-math-block') && html.includes('katex'));
assert.ok(!html.includes('secret'));
assert.ok(!html.includes('<script>') && html.includes('&lt;script&gt;'));
assert.ok(!renderMarkdown('$5 and $10', opts).includes('katex'), 'prices are not math');
assert.ok(!renderMarkdown('[x](javascript:alert(1))', opts).includes('javascript:'), 'no script URLs');

/* ----- main-process scan of the sample vault */
const res = await scanVault(path.join(root, 'samples/notes'));
assert.equal(res.ok, true);
assert.ok(res.files.some((f) => f.rel === '附件/流程.svg'));
assert.equal(res.notes.length, 3);
const vault = np.buildVaultIndex(res);
const welcome = [...vault.notes.values()].find((n) => n.name === '欢迎');
const plan = [...vault.notes.values()].find((n) => n.name === '研究计划');
assert.equal(welcome.links.find((l) => l.target === '下周组会').resolved, null);
assert.ok(welcome.links.find((l) => l.target === '流程.svg').resolved.endsWith('流程.svg'));
assert.ok(vault.backlinks.get(welcome.path).some((b) => b.from === plan.path));
assert.ok(vault.tags.has('实验') && vault.tags.has('笔记'));

console.log('notes: all checks passed');
