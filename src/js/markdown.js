/**
 * Markdown renderer + Markdown→LaTeX converter (offline, no network).
 *
 * renderMarkdown(src) keeps the plain behaviour used by the AI panels.
 * renderMarkdown(src, { vault: true, math: true, resolveLink, resolveAsset, embedNote })
 * adds the Obsidian flavour: [[wikilinks]], ![[embeds]], #tags, callouts, frontmatter
 * properties, %%comments%%, ==highlights== and KaTeX math. Every source line keeps a
 * data-line attribute so the preview can follow the editor and toggle tasks.
 */
import katex from 'katex';
import { escapeHtml } from './util.js';
import { splitWikiTarget, parseFrontmatter, blankComments, isImagePath, isTagName, toList } from './note-parse.js';
import { createCitations, citationsToLatex, CITE_RE } from './md-cite.js';

const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TASK_RE = /^\[([ xX/-])\]\s+(.*)$/;
const FENCE_RE = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)/;
const HR_RE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const TABLE_ROW_RE = /^\s*\|.*\|\s*$/;
const TABLE_SEP_RE = /^\s*\|(\s*:?-{2,}:?\s*\|)+\s*$/;
const TAG_INLINE_RE = /(^|[\s(（,，;；])#([^\s#,.;:!?()[\]{}<>"'“”‘’，。；：！？（）、]+)/gu;

const CALLOUT_ALIASES = {
  summary: 'abstract', tldr: 'abstract', hint: 'tip', important: 'tip', check: 'success', done: 'success',
  help: 'question', faq: 'question', caution: 'warning', attention: 'warning', fail: 'failure', missing: 'failure',
  error: 'danger', cite: 'quote'
};
const CALLOUT_LABELS = {
  note: '注意', abstract: '摘要', info: '信息', todo: '待办', tip: '提示', success: '完成', question: '问题',
  warning: '警告', failure: '失败', danger: '危险', bug: '缺陷', example: '示例', quote: '引用'
};
const CALLOUT_ICONS = {
  note: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  abstract: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4M12 16h4M8 11h.01M8 16h.01"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  todo: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  tip: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
  success: '<path d="M20 6 9 17l-5-5"/>',
  question: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01"/>',
  warning: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4M12 17h.01"/>',
  failure: '<path d="M18 6 6 18M6 6l12 12"/>',
  danger: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
  bug: '<path d="m8 2 1.88 1.88M14.12 3.88 16 2M9 7.13v-1a3 3 0 1 1 6 0v1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6M12 20v-9M6.53 9C4.6 8.8 3 7.1 3 5M6 13H2M3 21c0-2.1 1.7-3.9 3.8-4M20.97 5c0 2.1-1.6 3.8-3.5 4M22 13h-4M17.2 17c2.1.1 3.8 1.9 3.8 4"/>',
  example: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  quote: '<path d="M3 21c3 0 7-1 7-8V5c0-1.25-.76-2.02-2-2H4c-1.25 0-2 .75-2 1.97V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .01-1 1.03V20c0 1 0 1 1 1z"/><path d="M15 21c3 0 7-1 7-8V5c0-1.25-.76-2.02-2-2h-4c-1.25 0-2 .75-2 1.97V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z"/>'
};

const attr = (value) => escapeHtml(String(value ?? ''));

// While a note is rendered for Word, math stays TeX for pandoc to turn into Word equations.
let texMath = false;

function renderTex(tex, displayMode) {
  if (texMath) return `<span class="math ${displayMode ? 'display' : 'inline'}" data-tex="${attr(tex)}">${escapeHtml(tex)}</span>`;
  try {
    return katex.renderToString(tex, { displayMode, throwOnError: false, strict: 'ignore', trust: false, output: 'html' });
  } catch {
    return `<code class="md-math-error">${escapeHtml(tex)}</code>`;
  }
}

/* ----------------------------------------------------------------- inline */
function wikiLabel({ target, subpath, alias }) {
  if (alias) return alias;
  if (!target) return subpath.replace(/^\^/, '');
  return subpath ? `${target} › ${subpath.replace(/^\^/, '')}` : target;
}

function renderWikiLink(parts, o, labelHtml) {
  const res = parts.target || parts.subpath ? o.resolveLink?.(parts.target, parts.subpath) : null;
  const cls = res?.path ? 'md-wikilink' : 'md-wikilink is-unresolved';
  return `<a href="#" class="${cls}" data-target="${attr(parts.target)}" data-subpath="${attr(parts.subpath)}"${res?.path ? ` data-path="${attr(res.path)}"` : ''}>${labelHtml ?? escapeHtml(wikiLabel(parts))}</a>`;
}

function imageSize(spec) {
  const m = String(spec || '').trim().match(/^(\d+)(?:x(\d+))?$/);
  if (!m) return '';
  return ` width="${m[1]}"${m[2] ? ` height="${m[2]}"` : ''}`;
}

function renderEmbed(inner, o, block) {
  const parts = splitWikiTarget(inner);
  if (isImagePath(parts.target)) {
    const url = o.resolveAsset?.(parts.target);
    if (!url) return `<span class="md-embed is-unresolved">${escapeHtml(parts.target)}</span>`;
    const size = imageSize(parts.alias);
    return `<img class="md-embed-image" src="${attr(url)}" alt="${attr(size ? parts.target : parts.alias || parts.target)}"${size} />`;
  }
  if (/\.pdf$/i.test(parts.target)) return renderWikiLink(parts, o, `<span class="md-file-chip">PDF</span>${escapeHtml(parts.alias || parts.target)}`);
  const html = block && (o.depth || 0) < 2 ? o.embedNote?.(parts.target, parts.subpath, (o.depth || 0) + 1) : null;
  if (html == null) return renderWikiLink(parts, o);
  return `<div class="md-embed-note"><div class="md-embed-head">${renderWikiLink(parts, o)}</div><div class="md-embed-body">${html}</div></div>`;
}

function resolveImageUrl(url, o) {
  if (/^(asset:|data:image\/(?:png|jpeg|gif|webp);base64,)/i.test(url)) return url;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return '';
  let decoded = url;
  try { decoded = decodeURIComponent(url); } catch {}
  return o.vault ? o.resolveAsset?.(decoded) || '' : '';
}

function inline(text, o) {
  const slots = [];
  const keep = (html) => `\u0000${slots.push(html) - 1}\u0000`;
  let s = String(text);
  s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_m, _t, code) => keep(`<code>${escapeHtml(code.trim())}</code>`));
  if (o.math) s = s.replace(/\$(?!\s)((?:\\.|[^\\$\n])+?)(?<!\s)\$(?!\d)/g, (_m, tex) => keep(`<span class="md-math-inline">${renderTex(tex, false)}</span>`));
  if (o.vault) {
    s = s.replace(/!\[\[([^[\]\n]+?)\]\]/g, (_m, inner) => keep(renderEmbed(inner, o, false)));
    s = s.replace(/\[\[([^[\]\n]+?)\]\]/g, (_m, inner) => keep(renderWikiLink(splitWikiTarget(inner), o)));
  }
  if (o.citations) {
    s = s.replace(CITE_RE, (m, inner, pre, key) => {
      const html = inner !== undefined ? o.citations.bracket(inner) : o.citations.narrative(key);
      return html ? (inner !== undefined ? '' : pre) + keep(html) : m;
    });
  }
  s = s.replace(/!\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, alt, url) => {
    const [label, size] = alt.split('|');
    const src = resolveImageUrl(url, o);
    return keep(src ? `<img alt="${attr(label)}" src="${attr(src)}"${imageSize(size)} />` : `<span>${escapeHtml(label)}</span>`);
  });
  s = s.replace(/\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, label, url) => {
    if (/^(https?:\/\/|mailto:|#)/i.test(url)) return keep(`<a href="${attr(url)}">${inline(label, o)}</a>`);
    if (o.vault && !/^[a-z][a-z0-9+.-]*:/i.test(url)) {
      let decoded = url;
      try { decoded = decodeURIComponent(url); } catch {}
      const hash = decoded.indexOf('#');
      const parts = { target: hash >= 0 ? decoded.slice(0, hash) : decoded, subpath: hash >= 0 ? decoded.slice(hash + 1) : '', alias: label };
      return keep(renderWikiLink(parts, o, inline(label, o)));
    }
    return keep(inline(label, o));
  });
  s = s.replace(/<(https?:\/\/[^\s>]+)>/g, (_m, url) => keep(`<a href="${attr(url)}">${escapeHtml(url)}</a>`));
  if (o.vault) {
    s = s.replace(/(^|[\s(（])(https?:\/\/[^\s<>()\u0000]+[^\s<>().,;:!?'"，。；：！？）\u0000])/g, (_m, pre, url) => `${pre}${keep(`<a href="${attr(url)}">${escapeHtml(url)}</a>`)}`);
    s = s.replace(TAG_INLINE_RE, (m, pre, tag) => (isTagName(tag) ? `${pre}${keep(`<a href="#" class="md-tag" data-tag="${attr(tag)}">#${escapeHtml(tag)}</a>`)}` : m));
    s = s.replace(/\s\^([A-Za-z0-9-]+)\s*$/, '');
  }
  s = escapeHtml(s);
  s = s.replace(/\*\*\*([^*]+?)\*\*\*/g, '<strong><em>$1</em></strong>');
  s = s.replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_]+?)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\w])\*([^*\s](?:[^*]*?[^*\s])?)\*(?![*\w])/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^_\p{L}\p{N}])_([^_\s](?:[^_]*?[^_\s])?)_(?![_\p{L}\p{N}])/gu, '$1<em>$2</em>');
  s = s.replace(/~~([^~]+?)~~/g, '<del>$1</del>');
  if (o.vault) s = s.replace(/==([^=]+?)==/g, '<mark>$1</mark>');
  return s.replace(/\u0000(\d+)\u0000/g, (_m, k) => slots[Number(k)]);
}

/* ----------------------------------------------------------------- blocks */
function indentOf(text) {
  return String(text).match(/^\s*/)[0].replace(/\t/g, '    ').length;
}

function isBlockStart(line, o) {
  return FENCE_RE.test(line) || /^\s*(#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/.test(line) || TABLE_ROW_RE.test(line) ||
    HR_RE.test(line) || (o.math && /^\s*\$\$/.test(line)) || (o.vault && /^\s*!\[\[[^\]]+\]\]\s*$/.test(line));
}

function splitRow(row) {
  return row.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

function renderList(lines, start, base, o) {
  const stack = [];
  let html = '';
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    const m = line.match(LIST_RE);
    if (!m) {
      if (!line.trim()) {
        const next = lines.slice(i + 1).find((l) => l.trim());
        if (next !== undefined && LIST_RE.test(next) && indentOf(next) >= (stack[0]?.indent ?? 0)) {
          i++;
          continue;
        }
        break;
      }
      if (stack.length && indentOf(line) > stack[0].indent && !isBlockStart(line.trim(), o)) {
        html += (o.vault ? '<br>' : ' ') + inline(line.trim(), o);
        i++;
        continue;
      }
      break;
    }
    const indent = indentOf(m[1]);
    const type = /\d/.test(m[2]) ? 'ol' : 'ul';
    while (stack.length && indent < stack.at(-1).indent) html += `</li></${stack.pop().type}>`;
    const top = stack.at(-1);
    if (!top || indent > top.indent) {
      const first = type === 'ol' ? parseInt(m[2], 10) : 1;
      html += `<${type}${type === 'ol' && first !== 1 ? ` start="${first}"` : ''}>`;
      stack.push({ indent, type });
    } else {
      html += '</li>';
      if (top.type !== type) {
        html += `</${top.type}><${type}>`;
        top.type = type;
      }
    }
    const lineNo = base + i;
    const task = m[3].match(TASK_RE);
    if (task) {
      const checked = task[1] !== ' ';
      html += `<li class="task-list-item${checked ? ' is-checked' : ''}" data-line="${lineNo}" data-task="${attr(task[1])}"><input type="checkbox" class="task-checkbox" data-line="${lineNo}"${checked ? ' checked' : ''} /> ${inline(task[2], o)}`;
    } else {
      html += `<li data-line="${lineNo}">${inline(m[3], o)}`;
    }
    i++;
  }
  while (stack.length) html += `</li></${stack.pop().type}>`;
  return { html, next: i };
}

function renderCallout(match, body, base, o, startLine) {
  const raw = match[1].toLowerCase();
  const type = CALLOUT_ALIASES[raw] || raw;
  const kind = CALLOUT_LABELS[type] ? type : 'note';
  const fold = match[2];
  const titleText = match[3].trim();
  const title = titleText ? inline(titleText, o) : escapeHtml(CALLOUT_LABELS[type] || match[1]);
  const iconSvg = `<svg class="callout-icon" viewBox="0 0 24 24" aria-hidden="true">${CALLOUT_ICONS[kind]}</svg>`;
  const head = `${iconSvg}<span class="callout-title-inner">${title}</span>`;
  const inner = body.length ? renderBlocks(body, base, o) : '';
  const content = inner ? `<div class="callout-content">${inner}</div>` : '';
  if (fold) return `<details class="callout" data-callout="${attr(kind)}" data-line="${startLine}"${fold === '+' ? ' open' : ''}><summary class="callout-title">${head}</summary>${content}</details>`;
  return `<div class="callout" data-callout="${attr(kind)}" data-line="${startLine}"><div class="callout-title">${head}</div>${content}</div>`;
}

function renderBlocks(lines, base, o) {
  const out = [];
  let i = 0;
  const at = (k) => ` data-line="${base + k}"`;
  while (i < lines.length) {
    const line = lines[i].replace(/\s+$/, '');
    const fence = line.match(FENCE_RE);
    if (fence) {
      const start = i;
      const marker = fence[1];
      const close = new RegExp(`^\\s*${marker[0] === '`' ? '`' : '~'}{${marker.length},}\\s*$`);
      const buf = [];
      i++;
      while (i < lines.length && !close.test(lines[i])) buf.push(lines[i++]);
      i++;
      const lang = fence[2];
      if (o.math && lang === 'math') out.push(`<div class="md-math-block"${at(start)}>${renderTex(buf.join('\n'), true)}</div>`);
      else out.push(`<pre class="md-code"${at(start)}><code${lang ? ` class="language-${attr(lang)}"` : ''}>${escapeHtml(buf.join('\n'))}</code></pre>`);
      continue;
    }
    if (o.math && /^\s*\$\$/.test(line)) {
      const start = i;
      let body;
      const single = line.match(/^\s*\$\$(.+)\$\$\s*$/);
      if (single) {
        body = single[1];
        i++;
      } else {
        const buf = [line.replace(/^\s*\$\$/, '')];
        i++;
        while (i < lines.length && !/\$\$\s*$/.test(lines[i])) buf.push(lines[i++]);
        if (i < lines.length) buf.push(lines[i++].replace(/\$\$\s*$/, ''));
        body = buf.join('\n');
      }
      out.push(`<div class="md-math-block"${at(start)}>${renderTex(body.trim(), true)}</div>`);
      continue;
    }
    if (TABLE_ROW_RE.test(line) && TABLE_SEP_RE.test(lines[i + 1] || '')) {
      const start = i;
      const header = splitRow(line);
      const align = splitRow(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : /^:-/.test(c) ? 'left' : ''));
      const style = (k) => (align[k] ? ` style="text-align:${align[k]}"` : '');
      const rows = [];
      i += 2;
      while (i < lines.length && TABLE_ROW_RE.test(lines[i])) rows.push(splitRow(lines[i++]));
      out.push(`<table class="md-table"${at(start)}><thead><tr>${header.map((h, k) => `<th${style(k)}>${inline(h, o)}</th>`).join('')}</tr></thead><tbody>${rows
        .map((r) => `<tr>${r.map((c, k) => `<td${style(k)}>${inline(c, o)}</td>`).join('')}</tr>`)
        .join('')}</tbody></table>`);
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level} data-heading="${attr(heading[2])}"${at(i)}>${inline(heading[2], o)}</h${level}>`);
      i++;
      continue;
    }
    if (HR_RE.test(line)) {
      out.push(`<hr${at(i)}/>`);
      i++;
      continue;
    }
    const embed = o.vault && line.match(/^\s*!\[\[([^[\]\n]+?)\]\]\s*$/);
    if (embed) {
      out.push(`<div class="md-embed-block"${at(i)}>${renderEmbed(embed[1], o, true)}</div>`);
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const start = i;
      const buf = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
      const callout = o.vault && buf[0].match(/^\[!([\w-]+)\]([+-]?)\s*(.*)$/);
      if (callout) out.push(renderCallout(callout, buf.slice(1), base + start + 1, o, base + start));
      else out.push(`<blockquote${at(start)}>${renderBlocks(buf, base + start, o)}</blockquote>`);
      continue;
    }
    if (LIST_RE.test(line)) {
      const res = renderList(lines, i, base, o);
      out.push(res.html);
      i = res.next;
      continue;
    }
    const start = i;
    const para = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i], o)) para.push(lines[i++].trim());
    out.push(`<p${at(start)}>${para.map((l) => inline(l, o)).join(o.vault ? '<br>' : ' ')}</p>`);
  }
  return out.join('\n');
}

function renderProperties(data, o) {
  const keys = Object.keys(data);
  if (!keys.length) return '';
  const value = (key, v) => {
    if (/^(tags?|aliases?|cssclasses)$/i.test(key)) {
      const items = toList(v);
      if (/^tags?$/i.test(key)) return items.map((t) => `<a href="#" class="md-tag" data-tag="${attr(t.replace(/^#/, ''))}">#${escapeHtml(t.replace(/^#/, ''))}</a>`).join(' ');
      return items.map((t) => `<span class="md-prop-chip">${escapeHtml(t)}</span>`).join(' ');
    }
    if (Array.isArray(v)) return v.map((x) => `<span class="md-prop-chip">${inline(x, o)}</span>`).join(' ');
    return inline(String(v), o);
  };
  return `<div class="md-properties" data-line="1">${keys.map((k) => `<div class="md-prop"><span class="md-prop-key">${escapeHtml(k)}</span><span class="md-prop-val">${value(k, data[k])}</span></div>`).join('')}</div>`;
}

export function renderMarkdown(src, opts = {}) {
  const outer = texMath;
  if (opts.texMath) texMath = true;
  try {
    return renderNote(src, opts);
  } finally {
    texMath = outer;
  }
}

function renderNote(src, opts) {
  const o = { ...opts, depth: opts.depth || 0 };
  // citeLookup(key) → .bib entry: [@key] citations, numbered, with a reference list at the end.
  const ownsCitations = !o.citations && typeof o.citeLookup === 'function';
  if (ownsCitations) o.citations = createCitations(o.citeLookup);
  let lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  let base = 1;
  let html = '';
  if (o.vault) {
    const fm = parseFrontmatter(lines.join('\n'));
    if (fm.endLine) {
      html += o.depth ? '' : renderProperties(fm.data, o);
      lines = lines.slice(fm.endLine);
      base = fm.endLine + 1;
    }
    const state = { inComment: false };
    let fence = '';
    lines = lines.map((line) => {
      const f = line.match(FENCE_RE);
      if (fence) {
        if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = '';
        return line;
      }
      if (f && !state.inComment) {
        fence = f[1];
        return line;
      }
      const blanked = blankComments(line, state);
      return blanked.trim() || !line.trim() ? blanked : '';
    });
  }
  html += renderBlocks(lines, base, o);
  return ownsCitations && !o.depth ? html + o.citations.bibliography() : html;
}

export function mdToLatex(src) {
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let inCode = false;
  let inList = null;
  const esc = (t) =>
    t
      .replace(/\\/g, '\\textbackslash{}')
      .replace(/([&%$#_{}])/g, '\\$1')
      .replace(/~/g, '\\textasciitilde{}')
      .replace(/\^/g, '\\textasciicircum{}');
  const inlineTex = (t) => {
    // [@key] → \cite{key}, kept away from the escaping below.
    const kept = [];
    t = citationsToLatex(t).replace(/\\cite(?:\[[^\]]*\]){0,2}\{[^}]*\}/g, (m) => `\u0000${kept.push(m) - 1}\u0000`);
    let s = esc(t);
    s = s.replace(/`([^`]+)`/g, '\\texttt{$1}');
    s = s.replace(/\*\*([^*]+)\*\*/g, '\\textbf{$1}');
    s = s.replace(/(^|[^*])\*([^*]+)\*/g, '$1\\textit{$2}');
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '\\href{$2}{$1}');
    return s.replace(/\u0000(\d+)\u0000/g, (_m, k) => kept[Number(k)]);
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^```/.test(line)) {
      if (!inCode) {
        inCode = true;
        out.push('\\begin{verbatim}');
      } else {
        inCode = false;
        out.push('\\end{verbatim}');
      }
      continue;
    }
    if (inCode) {
      out.push(line);
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const cmds = ['section', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];
      out.push(`\\${cmds[h[1].length - 1]}{${inlineTex(h[2])}}`);
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      if (inList !== 'itemize') {
        if (inList) out.push(`\\end{${inList}}`);
        out.push('\\begin{itemize}');
        inList = 'itemize';
      }
      out.push(`  \\item ${inlineTex(line.replace(/^\s*[-*+]\s+/, ''))}`);
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      if (inList !== 'enumerate') {
        if (inList) out.push(`\\end{${inList}}`);
        out.push('\\begin{enumerate}');
        inList = 'enumerate';
      }
      out.push(`  \\item ${inlineTex(line.replace(/^\s*\d+[.)]\s+/, ''))}`);
      continue;
    }
    if (inList) {
      out.push(`\\end{${inList}}`);
      inList = null;
    }
    if (!line.trim()) {
      out.push('');
      continue;
    }
    if (/^(---|\*\*\*)\s*$/.test(line)) {
      out.push('\\bigskip\\hrule\\bigskip');
      continue;
    }
    if (/^>\s?/.test(line)) {
      out.push(`\\begin{quote}\n${inlineTex(line.replace(/^>\s?/, ''))}\n\\end{quote}`);
      continue;
    }
    out.push(inlineTex(line) + '\n');
  }
  if (inList) out.push(`\\end{${inList}}`);
  if (inCode) out.push('\\end{verbatim}');
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}
