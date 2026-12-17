// Markdown image links written when an image is pasted or inserted into a note.
import assert from 'node:assert/strict';
import { isMarkdownPath, imageLinkPath, markdownImage, dataUrlExt, pastedImageName } from '../src/js/md-image.js';

assert.equal(isMarkdownPath('/p/notes/a.md'), true);
assert.equal(isMarkdownPath('/p/a.MARKDOWN'), true);
assert.equal(isMarkdownPath('/p/main.tex'), false);

// Relative to the note's folder, with forward slashes.
assert.equal(imageLinkPath('/p/readme.md', '/p/figures/a.png'), 'figures/a.png');
assert.equal(imageLinkPath('/p/notes/week 1/a.md', '/p/figures/b.png'), '../../figures/b.png');
assert.equal(imageLinkPath('/p/figures/a.md', '/p/figures/c.png'), 'c.png');
assert.equal(imageLinkPath('C:\\p\\notes\\a.md', 'c:\\p\\figures\\d.png'), '../figures/d.png');
// Spaces and brackets would end the link early, so they are encoded.
assert.equal(imageLinkPath('/p/a.md', '/p/my figs/shot (1).png'), 'my%20figs/shot%20%281%29.png');

assert.equal(markdownImage('', 'figures/a.png'), '![](figures/a.png)');
assert.equal(markdownImage('结果图', 'a.png', '480'), '![结果图|480](a.png)');
assert.equal(markdownImage('a [b]', 'a.png', 'wide'), '![a  b](a.png)');

assert.equal(dataUrlExt('data:image/jpeg;base64,xx'), 'jpg');
assert.equal(dataUrlExt('data:image/png;base64,xx'), 'png');
assert.equal(dataUrlExt('data:image/svg+xml;base64,xx'), 'svg');
assert.equal(pastedImageName('png', new Date(2026, 11, 17, 9, 5, 3)), 'pasted-20261217-090503.png');

console.log('md image tests passed');
