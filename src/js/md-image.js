// Markdown image links for images saved into the project.

/** True for files the editor treats as Markdown notes. */
export const isMarkdownPath = (path) => /\.(md|markdown)$/i.test(String(path || ''));

const parts = (p) => String(p || '').replace(/\\/g, '/').split('/').filter((s) => s && s !== '.');

/**
 * The path from a note to an image, as it goes inside `![](…)`: relative to the note's folder,
 * with forward slashes, and with spaces and brackets percent-encoded so the link stays one token.
 */
export function imageLinkPath(notePath, imagePath) {
  const from = parts(notePath);
  from.pop();
  const to = parts(imagePath);
  // Windows drive letters compare without case.
  const same = (a, b) => (/^[a-z]:$/i.test(a) ? a.toLowerCase() === String(b).toLowerCase() : a === b);
  let common = 0;
  while (common < from.length && common < to.length - 1 && same(from[common], to[common])) common++;
  const rel = [...from.slice(common).map(() => '..'), ...to.slice(common)].join('/');
  return rel.replace(/[ ()<>%]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
}

/** `![alt|width](path)`; the width uses the `|300` form the preview already reads. */
export function markdownImage(alt, link, width = '') {
  const text = String(alt || '').replace(/[[\]\n]/g, ' ').trim();
  const size = String(width || '').trim();
  return `![${text}${/^\d+(x\d+)?$/.test(size) ? '|' + size : ''}](${link})`;
}

/** The file extension that matches an image data URL. */
export function dataUrlExt(dataUrl) {
  const type = /^data:image\/([a-z0-9.+-]+);/i.exec(String(dataUrl || ''))?.[1]?.toLowerCase() || 'png';
  return { jpeg: 'jpg', 'svg+xml': 'svg' }[type] || type;
}

/** A file name for a pasted image that sorts by time: pasted-20261217-142305.png. */
export function pastedImageName(ext, date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `pasted-${stamp}.${ext}`;
}
