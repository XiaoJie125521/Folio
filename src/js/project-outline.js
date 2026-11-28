const TODO_COMMENT = /(?<!\\)(?:\\\\)*%+\s*(TODO|FIXME|XXX)\b[:：]?\s*(.*)$/i;
const TODO_COMMAND = /\\(todo|missingfigure)\*?(?:\[[^\]]*\])?\{([^}]*)\}/g;

/** Open items on one line: `% TODO …`, `% FIXME …`, \todo{…} (todonotes) and \missingfigure{…}. */
export function lineTodos(raw, code) {
  const out = [];
  for (const m of code.matchAll(TODO_COMMAND)) if (!m[2].includes('#')) out.push({ tag: m[1] === 'missingfigure' ? '缺图' : 'TODO', title: m[2].trim() || '（未写内容）' });
  const c = raw.match(TODO_COMMENT);
  if (c) out.push({ tag: c[1].toUpperCase(), title: c[2].trim() || '（未写内容）' });
  return out;
}

/** TODO items in a single file, for the outline when no project structure is known. */
export function todosIn(text) {
  const out = [];
  const lines = String(text || '').split(/\r?\n/);
  let verbatim = false;
  for (let i = 0; i < lines.length; i++) {
    const code = lines[i].replace(/(?<!\\)(?:\\\\)*%.*/, '');
    if (/\\begin\{(?:verbatim\*?|lstlisting|minted)\}/.test(code)) verbatim = true;
    if (verbatim) { if (/\\end\{(?:verbatim\*?|lstlisting|minted)\}/.test(code)) verbatim = false; continue; }
    for (const t of lineTodos(lines[i], code)) out.push({ ...t, line: i + 1, todo: true });
  }
  return out;
}

// Expand includes at their position in the document, rather than sorting files.
// TODO items come out in place too, one level below the heading they sit under.
export async function projectOutline(rootFile, readFile) {
  const result = [], stack = new Set();
  const normalize = file => {
    const parts = [];
    for (const part of file.replace(/\\/g, '/').split('/')) {
      if (part === '..') parts.pop();
      else if (part !== '.') parts.push(part);
    }
    return parts.join('/');
  };
  const root = normalize(rootFile), base = root.slice(0, root.lastIndexOf('/') + 1);
  const levels = { part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4 };
  let headingLevel = 1;
  async function walk(file, depth = 0) {
    file = normalize(file);
    const key = file.toLowerCase();
    if (stack.has(key) || depth > 40) return;
    stack.add(key);
    const text = await readFile(file);
    const lines = String(text || '').split(/\r?\n/);
    let verbatim = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].replace(/(?<!\\)(?:\\\\)*%.*/, '');
      if (/\\begin\{(?:verbatim\*?|lstlisting|minted)\}/.test(line)) verbatim = true;
      if (verbatim) { if (/\\end\{(?:verbatim\*?|lstlisting|minted)\}/.test(line)) verbatim = false; continue; }
      const where = { file: rootFile.includes('\\') ? file.replace(/\//g, '\\') : file, rel: file.startsWith(base) ? file.slice(base.length) : file, line: i + 1 };
      const todos = lineTodos(lines[i], line);
      const re = /\\(part|chapter|section|subsection|subsubsection)\*?(?:\[[^\]]*\])?\{([^}]*)\}|\\(input|include|subfile)\b\s*(?:\{([^}]+)\}|([^\s%]+))/g;
      let m;
      while ((m = re.exec(line))) {
        if (m[1]) { result.push({ ...where, level: levels[m[1]], title: m[2].trim() }); headingLevel = levels[m[1]]; }
        else {
          let rel = (m[4] || m[5]).trim();
          if (!/\.[a-z]+$/i.test(rel)) rel += '.tex';
          // TeX resolves ordinary inputs against the main document's working directory.
          await walk(/^(?:[a-z]:|\/)/i.test(rel) ? rel : base + rel, depth + 1);
        }
      }
      for (const t of todos) result.push({ ...where, ...t, level: Math.min(4, headingLevel + 1), todo: true });
    }
    stack.delete(key);
  }
  await walk(root);
  return result;
}
