import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const A = await import(pathToFileURL(path.join(root, 'src/js/reader-annotations.js')).href);
const store = createRequire(import.meta.url)('../electron/lib/pdf-annotations.js');

/* ----- selection rects → page fractions; junk boxes are dropped */
const page = { left: 100, top: 50, width: 500, height: 800 };
const rects = A.toPageRects([
  { left: 150, top: 130, width: 100, height: 16 }, // a word
  { left: 100, top: 50, width: 500, height: 800 }, // the text layer's full-page helper
  { left: 300, top: 300, width: 0, height: 16 }, // an empty <br>
  { left: 580, top: 130, width: 60, height: 16 } // runs off the right edge → clipped
], page);
assert.equal(rects.length, 2);
assert.deepEqual(rects[0].map((n) => Math.round(n * 1000) / 1000), [0.1, 0.1, 0.2, 0.02]);
assert.equal(Math.round((rects[1][0] + rects[1][2]) * 1000) / 1000, 1);

/* ----- one bar per line: adjacent runs merge, separate lines stay apart */
const merged = A.mergeLineRects([
  [0.10, 0.100, 0.10, 0.02],
  [0.205, 0.101, 0.15, 0.019], // same line, tiny gap
  [0.10, 0.130, 0.30, 0.02], // next line
  [0.70, 0.100, 0.10, 0.02] // same line but far away (other column)
]);
assert.equal(merged.length, 3);
assert.deepEqual(merged[0], [0.1, 0.1, 0.255, 0.02]);
assert.deepEqual(merged[1], [0.7, 0.1, 0.1, 0.02]);
assert.deepEqual(merged[2], [0.1, 0.13, 0.3, 0.02]);

/* ----- selected text cleanup */
assert.equal(A.cleanSelectionText('spectral meth-\nods converge'), 'spectral methods converge');
assert.equal(A.cleanSelectionText('对流扩散方程\n的谱方法'), '对流扩散方程的谱方法');
assert.equal(A.cleanSelectionText('first line\nsecond  line '), 'first line second line');
assert.equal(A.cleanSelectionText('Self-\nAttention'), 'Self- Attention'); // capital after hyphen: keep the hyphen
assert.equal(A.cleanSelectionText('误差为 O(h^2)\nwhen h→0'), '误差为 O(h^2) when h→0');

/* ----- hit testing and ordering */
const hs = [
  { id: 'a', page: 2, rects: [[0.1, 0.5, 0.3, 0.02]] },
  { id: 'b', page: 1, rects: [[0.1, 0.3, 0.3, 0.02]] },
  { id: 'c', page: 1, rects: [[0.1, 0.1, 0.3, 0.02]] }
];
assert.equal(A.hitHighlight(hs, 1, 0.2, 0.31)?.id, 'b');
assert.equal(A.hitHighlight(hs, 2, 0.2, 0.31), null);
assert.deepEqual(A.sortHighlights(hs).map((h) => h.id), ['c', 'b', 'a']);

/* ----- links and note text */
assert.equal(A.pageFromSubpath('page=12'), 12);
assert.equal(A.pageFromSubpath('#page=3'), 3);
assert.equal(A.pageFromSubpath('Introduction'), 0);
assert.equal(A.literatureNoteHeader('Attention', 'papers/attention.pdf'), '# Attention\n\n来源：[[papers/attention.pdf]]\n\n');
assert.equal(
  A.excerptMarkdown({ text: 'We propose a new\nnetwork.', page: 3, note: '核心贡献' }, 'attention.pdf'),
  '> We propose a new network.\n>\n> [[attention.pdf#page=3|第 3 页]]\n\n核心贡献\n\n'
);
assert.equal(A.excerptMarkdown({ text: '原文', page: 1 }, ''), '> 原文\n>\n> 第 1 页\n\n');
assert.equal(A.appendBlock('', 'X'), 'X');
assert.equal(A.appendBlock('# T\n', 'X'), '# T\n\nX');
assert.equal(A.appendBlock('# T\n\n', 'X'), '# T\n\nX');
assert.equal(A.appendBlock('# T', 'X'), '# T\n\nX');

/* ----- storage: inside the project → .texora, elsewhere → userData; fingerprint is validated */
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'texora-annot-'));
const project = path.join(tmp, 'project');
const userData = path.join(tmp, 'ud');
await fs.mkdir(path.join(project, 'papers'), { recursive: true });
const inside = { pdf: path.join(project, 'papers', 'a.pdf'), fingerprint: 'ABCDEF0123456789', projectRoot: project, userData };
const outside = { pdf: path.join(tmp, 'elsewhere', 'b.pdf'), fingerprint: 'fedcba9876543210', projectRoot: project, userData };
assert.equal(store.annotationFile(inside), path.join(project, '.texora', 'annotations', 'abcdef0123456789.json'));
assert.equal(store.annotationFile(outside), path.join(userData, 'annotations', 'fedcba9876543210.json'));
assert.throws(() => store.annotationFile({ ...inside, fingerprint: '../../etc' }));
assert.throws(() => store.annotationFile({ ...inside, fingerprint: '' }));

const empty = await store.load(inside);
assert.deepEqual(empty.highlights, []);
const saved = await store.save(inside, {
  highlights: [
    { id: 'h1', page: 2, rects: [[0.1, 0.2, 0.3, 0.02]], text: '原文', color: 'green', note: '批注' },
    { id: 'bad', page: 0, rects: [[0, 0, 1, 1]] }, // no page → dropped
    { id: 'bad2', page: 1, rects: [['x', 0, 1, 1]] } // broken rect → dropped
  ]
});
assert.equal(saved.count, 1);
const back = await store.load(inside);
assert.equal(back.file, 'papers/a.pdf');
assert.equal(back.highlights.length, 1);
assert.deepEqual(back.highlights[0].rects, [[0.1, 0.2, 0.3, 0.02]]);
assert.equal(back.highlights[0].note, '批注');
assert.equal(back.highlights[0].excerpted, false);
const leftovers = (await fs.readdir(path.join(project, '.texora', 'annotations'))).filter((f) => f.endsWith('.tmp'));
assert.deepEqual(leftovers, []);
await store.save(outside, { highlights: [] });
assert.equal(JSON.parse(await fs.readFile(store.annotationFile(outside), 'utf8')).file, path.resolve(outside.pdf));
await fs.rm(tmp, { recursive: true, force: true });

/* ----- search: whitespace-insensitive, case-insensitive by default, mapped back to text items */
const S = await import(pathToFileURL(path.join(root, 'src/js/reader-search.js')).href);
const items = ['对流扩散方程的', '谱方法', '', 'Spectral Methods for ', 'convection–', 'diffusion problems.'];
const idx = S.buildPageIndex(items);
assert.equal(idx.text, '对流扩散方程的谱方法SpectralMethodsforconvection–diffusionproblems.');
// a phrase broken across items (lines) still matches
assert.deepEqual(S.findInPage(idx, '方程的谱方法'), [{ startItem: 0, startOffset: 4, endItem: 1, endOffset: 3 }]);
// spaces in the query are ignored; case is ignored unless asked
assert.deepEqual(S.findInPage(idx, 'spectral methods'), [{ startItem: 3, startOffset: 0, endItem: 3, endOffset: 16 }]);
assert.equal(S.findInPage(idx, 'spectral', { caseSensitive: true }).length, 0);
assert.equal(S.findInPage(idx, 'Spectral', { caseSensitive: true }).length, 1);
assert.deepEqual(S.findInPage(idx, 'convection–diffusion'), [{ startItem: 4, startOffset: 0, endItem: 5, endOffset: 9 }]);
assert.equal(S.findInPage(S.buildPageIndex(['abab', 'ab']), 'ab').length, 3);
assert.deepEqual(S.findInPage(idx, '   '), []);
assert.deepEqual(S.findInPage(S.buildPageIndex([]), 'x'), []);

/* ----- outline: flatten, destination → spot on page, current section */
const rows = S.flattenOutline([
  { title: '1 引言', dest: 'sec1', items: [{ title: '1.1 背景', dest: [{ num: 3 }, { name: 'XYZ' }, 72, 600, null], items: [] }] },
  { title: ' ', dest: null, url: 'https://example.org', items: [] },
  { title: '2 数值格式', dest: 'sec2', bold: true, items: [] }
]);
assert.deepEqual(rows.map((r) => [r.title, r.depth, r.children]), [['1 引言', 0, 1], ['1.1 背景', 1, 0], ['（无标题）', 0, 0], ['2 数值格式', 0, 0]]);
assert.equal(rows[2].url, 'https://example.org');
assert.equal(rows[3].bold, true);
assert.equal(S.destTopFraction([{}, { name: 'XYZ' }, 72, 600, null], 800), 0.25);
assert.equal(S.destTopFraction([{}, { name: 'FitH' }, 400], 800), 0.5);
assert.equal(S.destTopFraction([{}, { name: 'Fit' }], 800), 0);
assert.equal(S.destTopFraction([{}, { name: 'XYZ' }, null, null, null], 800), 0);
assert.equal(S.destTopFraction([{}, { name: 'XYZ' }, 0, 900, 0], 800), 0); // above the page → clamp to top
const placed = [
  { title: 'A', page: 1, y: 0.1 },
  { title: 'A.1', page: 1, y: 0.6 },
  { title: 'link', page: 0 },
  { title: 'B', page: 3, y: 0.2 }
];
assert.equal(S.currentOutlineIndex(placed, 1, 0.05), -1);
assert.equal(S.currentOutlineIndex(placed, 1, 0.3), 0);
assert.equal(S.currentOutlineIndex(placed, 2, 0.9), 1);
assert.equal(S.currentOutlineIndex(placed, 3, 0.2), 3);

console.log('reader tests ok');
