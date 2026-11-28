/**
 * Which files the file tree shows. By default it leaves out what a LaTeX run leaves behind
 * (.aux, .log, SyncTeX, …) and files Folio cannot open (Word, archives, video, …). The compiled
 * PDF stays: it is the result, not a leftover. "Show all files" puts everything back.
 */

/** Written by TeX engines, BibTeX/Biber, makeindex/glossaries, latexmk, beamer, minted, editors. */
const BUILD_EXT = new Set([
  'aux', 'log', 'out', 'toc', 'lof', 'lot', 'lol', 'loa', 'loe', 'bbl', 'blg', 'bcf', 'fls', 'fdb_latexmk',
  'synctex', 'xdv', 'dvi', 'nav', 'snm', 'vrb', 'idx', 'ind', 'ilg', 'glo', 'gls', 'glg', 'acn', 'acr', 'alg',
  'ist', 'nlo', 'nls', 'thm', 'ptc', 'brf', 'spl', 'auxlock', 'maf', 'mtc', 'figlist', 'pyg', 'pytxcode',
  'listing', 'upa', 'upb', 'xmpi', 'tdo', 'soc', 'cut', 'ent', '4ct', '4tc', 'idv', 'lg', 'tmp', 'trc',
  'bak', 'sav', 'swp', 'swo', 'run.xml', 'synctex.gz', 'synctex(busy)', 'synctex.gz(busy)',
  'bbl-save-error', 'bcf-save-error', 'fff', 'ttt'
]);
const JUNK_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini', 'texput.log']);

/** Opened in the editor (anything without NUL bytes reads as text; these are the usual ones). */
const TEXT_EXT = new Set([
  '', 'tex', 'ltx', 'sty', 'cls', 'bib', 'bst', 'bbx', 'cbx', 'lbx', 'dbx', 'cfg', 'def', 'clo', 'fd', 'dtx',
  'ins', 'md', 'markdown', 'txt', 'json', 'yaml', 'yml', 'toml', 'csv', 'tsv', 'xml', 'latexmkrc', 'tikz',
  'pgf', 'asy', 'mp', 'gp', 'gnuplot', 'plt', 'dat', 'py', 'r', 'rnw', 'm', 'jl', 'lua', 'sh', 'bat', 'ps1',
  'html', 'css', 'js', 'mjs', 'ts', 'ini', 'conf', 'cff', 'ris', 'wl', 'nb', 'gitignore', 'gitattributes'
]);
/** Opened as a PDF or shown as a picture; EPS stays because LaTeX includes it as a figure. */
const VIEW_EXT = new Set(['pdf', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'eps']);
export const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp']);

/** Lower-case extension, counting the double ones latexmk and SyncTeX write ("synctex.gz"). */
export function fileExt(name) {
  const n = String(name || '').toLowerCase();
  for (const double of ['synctex.gz(busy)', 'synctex(busy)', 'synctex.gz', 'run.xml', 'bbl-save-error', 'bcf-save-error']) {
    if (n.endsWith('.' + double)) return double;
  }
  const dot = n.lastIndexOf('.');
  return dot > 0 ? n.slice(dot + 1) : n.startsWith('.') ? n.slice(1) : '';
}

/** 'build' (left behind by a LaTeX run), 'unsupported' (Folio cannot open it) or 'normal'. */
export function fileKind(name) {
  const lower = String(name || '').toLowerCase();
  if (JUNK_NAMES.has(lower) || lower.endsWith('~') || /^\.?~\$/.test(lower) || /\.folio-tmp-[0-9a-z]+$/.test(lower)) return 'build';
  const ext = fileExt(lower);
  if (BUILD_EXT.has(ext)) return 'build';
  if (TEXT_EXT.has(ext) || VIEW_EXT.has(ext)) return 'normal';
  return 'unsupported';
}

/**
 * The tree as shown: hidden files left out, and folders left out when everything in them is
 * hidden (an empty folder stays, it was probably just made). Files in `keep` (open, active,
 * the main document) always show. Returns { nodes, hidden }: `hidden` counts the files the
 * default view leaves out, also when `showAll` puts them back.
 */
export function visibleTree(nodes, { showAll = false, keep = new Set() } = {}) {
  let hidden = 0;
  const walk = (list) => {
    const out = [];
    for (const n of list) {
      if (n.type === 'dir') {
        const children = walk(n.children || []);
        if (!showAll && n.children?.length && !children.length) continue;
        out.push(children === n.children ? n : { ...n, children });
      } else {
        const shown = keep.has(n.path) || fileKind(n.name) === 'normal';
        if (!shown) hidden++;
        if (shown || showAll) out.push(n);
      }
    }
    return out.length === list.length && out.every((n, i) => n === list[i]) ? list : out;
  };
  const shown = walk(nodes || []);
  return { nodes: shown, hidden };
}
