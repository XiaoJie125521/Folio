// Mapping SyncTeX line numbers between the compiled text and the text being edited.
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { mapLine } = await import(pathToFileURL(path.join(process.cwd(), 'src/js/line-map.js')).href);
const lines = (n, tag = 'L') => Array.from({ length: n }, (_, i) => `${tag}${i + 1}`);
const text = (arr) => arr.join('\n');

{
  const old = lines(10);
  assert.equal(mapLine(text(old), text(old), 7), 7, 'unchanged');

  // Three lines added at the top: everything below moves down by three, and back.
  const added = ['new a', 'new b', 'new c', ...old];
  for (let n = 1; n <= 10; n++) {
    assert.equal(mapLine(text(old), text(added), n), n + 3);
    assert.equal(mapLine(text(added), text(old), n + 3), n);
  }
  assert.equal(mapLine(text(added), text(old), 2), 1, 'an added line maps to where it sits in the old text');

  // Two lines deleted in the middle.
  const deleted = [...old.slice(0, 3), ...old.slice(5)];
  assert.equal(mapLine(text(old), text(deleted), 2), 2);
  assert.equal(mapLine(text(old), text(deleted), 8), 6);
  assert.equal(mapLine(text(old), text(deleted), 4), 4, 'a deleted line maps to the line that now follows');

  // A line edited in place keeps its number; lines around it are untouched.
  const edited = [...old]; edited[4] = 'L5 with more words';
  assert.equal(mapLine(text(old), text(edited), 5), 5);
  assert.equal(mapLine(text(old), text(edited), 6), 6);

  // Edits at both ends with a moved block between.
  const mixed = ['top', ...old.slice(0, 2), 'inserted', ...old.slice(2, 9), 'bottom'];
  assert.equal(mapLine(text(old), text(mixed), 1), 2);
  assert.equal(mapLine(text(old), text(mixed), 5), 7);
  assert.equal(mapLine(text(old), text(mixed), 10), 12, 'the last line, replaced, maps to its replacement');

  // Repeated identical lines (blank lines between paragraphs) still align by order.
  const paras = ['p1', '', 'p2', '', 'p3', '', 'p4'];
  const morePara = ['p0', '', ...paras];
  assert.equal(mapLine(text(paras), text(morePara), 5), 7);
  assert.equal(mapLine(text(paras), text(morePara), 6), 8);

  // Out of range and CRLF.
  assert.equal(mapLine(text(old), text(added), 99), 13);
  assert.equal(mapLine(old.join('\r\n'), added.join('\r\n'), 4), 7);
  assert.equal(mapLine('', 'a\nb', 1), 1);
}

console.log('PASS line mapping between compiled and edited text: inserts, deletes, in-place edits, repeats, CRLF');
