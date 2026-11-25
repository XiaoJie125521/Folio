/**
 * File-tree display rules shared by the explorer (src/js/sidebar.js); kept free of DOM
 * code so they can be tested in Node.
 */
export const SORT_MODES = [
  ['name-asc', '文件名（A 到 Z）'],
  ['name-desc', '文件名（Z 到 A）'],
  ['mtime-desc', '修改时间（新到旧）'],
  ['mtime-asc', '修改时间（旧到新）']
];
const nameCollator = new Intl.Collator('zh', { numeric: true, sensitivity: 'base' });
/** Markdown notes drop ".md"; other files show the base name plus an upper-case type badge. */
export function treeLabel(node) {
  if (node.type === 'dir') return { name: node.name, ext: '' };
  const m = /^(.+)\.([^.]+)$/.exec(node.name);
  if (!m) return { name: node.name, ext: '' };
  if (m[2].toLowerCase() === 'md') return { name: m[1], ext: '' };
  return { name: m[1], ext: m[2].toUpperCase() };
}

/** Folders first (always by name), then files in the chosen order. */
export function sortTreeNodes(list, mode = 'name-asc') {
  const byName = (a, b) => nameCollator.compare(a.name, b.name);
  return [...(list || [])].sort((a, b) => {
    const ad = a.type === 'dir', bd = b.type === 'dir';
    if (ad !== bd) return ad ? -1 : 1;
    if (ad) return mode === 'name-desc' ? -byName(a, b) : byName(a, b);
    switch (mode) {
      case 'name-desc': return -byName(a, b);
      case 'mtime-desc': return (b.mtime || 0) - (a.mtime || 0) || byName(a, b);
      case 'mtime-asc': return (a.mtime || 0) - (b.mtime || 0) || byName(a, b);
      default: return byName(a, b);
    }
  });
}
