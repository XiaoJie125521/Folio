'use strict';
// Forward SyncTeX: records → highlight boxes (real `synctex view` output from a ctexart paragraph).
const assert = require('node:assert/strict');
const { parseViewOutput, toBoxes, forwardResult } = require('../electron/lib/synctex-boxes');

const paragraph = [
  'This is SyncTeX command line utility, version 1.5',
  'SyncTeX result begin',
  'Output:main.pdf',
  'Page:1', 'x:144.268356', 'y:151.144653', 'h:133.768372', 'v:152.961136', 'W:343.711060', 'H:9.985473', 'Before:', 'Offset:0', 'Middle:', 'After:',
  'Output:main.pdf',
  'Page:1', 'x:165.268341', 'y:134.764633', 'h:133.768372', 'v:136.654617', 'W:343.711060', 'H:10.079967', 'Before:', 'Offset:0', 'Middle:', 'After:',
  'Output:main.pdf',
  'Page:1', 'x:144.268356', 'y:167.524689', 'h:133.768372', 'v:169.414673', 'W:343.711060', 'H:10.048469', 'Before:', 'Offset:0', 'Middle:', 'After:',
  'SyncTeX result end'
].join('\n');

{
  const records = parseViewOutput(paragraph);
  assert.equal(records.length, 3);
  assert.deepEqual(records[1], { page: 1, x: 165.268341, y: 134.764633, h: 133.768372, v: 136.654617, W: 343.71106, H: 10.079967 });

  const res = forwardResult(records);
  // The paragraph's first line, though SyncTeX listed it second; its top is the baseline minus the height.
  assert.equal(res.page, 1);
  assert.equal(res.x, 133.768372, 'the box starts at h (the line), not x (the indent)');
  assert.ok(Math.abs(res.y - (136.654617 - 10.079967)) < 1e-9);
  assert.deepEqual(res.boxes.map((b) => Math.round(b.top)), [127, 143, 159], 'all three lines, top to bottom');
  assert.ok(res.boxes.every((b) => b.left === 133.768372 && b.width === 343.71106));
}

{
  // Duplicates collapse; a paragraph continuing on the next page keeps only the first page's boxes.
  const res = forwardResult([
    { page: 3, h: 72, v: 700, W: 300, H: 10 },
    { page: 2, h: 72, v: 720, W: 300, H: 10 },
    { page: 2, h: 72, v: 720, W: 300, H: 10 }
  ]);
  assert.equal(res.page, 2);
  assert.equal(res.boxes.length, 1);
  assert.equal(toBoxes([{ page: 2, h: 72, v: 720, W: 300, H: 10 }, { page: 2, h: 72, v: 720, W: 300, H: 10 }]).length, 1);
  assert.equal(forwardResult([]), null);
  assert.equal(forwardResult(parseViewOutput('SyncTeX result begin\nSyncTeX result end')), null);
}

console.log('PASS SyncTeX forward boxes: baseline/height to top-left, all lines of a paragraph, ordering, duplicates');
