import { tokenColorReader } from './token-color.js';

/** Warm syntax colours for the automatic themes (each ≥ 4.5:1 except comments and braces, ≥ 3.4:1). */
export function claudeSyntax(dark) {
  const c = dark
    ? { text: 'ebe9e1', comment: '85837b', cmd: 'e08a6d', env: 'cf9a7c', name: 'a3b886', math: '8fb4d9', num: 'dcaa62', delim: '9c9a92', mdelim: '7fa6cc', variable: 'c2a3d1', bad: 'e5786b' }
    : { text: '1f1e1d', comment: '87867f', cmd: 'b5532f', env: '96492c', name: '5d7043', math: '3f6b96', num: '9a6114', delim: '87867f', mdelim: '4a76a3', variable: '7d5a8c', bad: 'b53b30' };
  return [
    { token: '', foreground: c.text },
    { token: 'comment', foreground: c.comment, fontStyle: 'italic' },
    { token: 'keyword.control', foreground: c.cmd },
    { token: 'keyword.env', foreground: c.env },
    { token: 'keyword.env.name', foreground: c.name },
    { token: 'tag', foreground: c.env },
    { token: 'string', foreground: c.name },
    { token: 'string.math', foreground: c.math },
    { token: 'number', foreground: c.num },
    { token: 'number.math', foreground: c.num },
    { token: 'delimiter', foreground: c.delim },
    { token: 'delimiter.math', foreground: c.mdelim },
    { token: 'type', foreground: c.math },
    { token: 'attribute.name', foreground: c.num },
    { token: 'variable', foreground: c.variable },
    { token: 'invalid', foreground: c.bad },
    { token: 'emphasis', fontStyle: 'italic' }
  ];
}

/**
 * Claude style: the automatic code themes (texora-light / texora-dark) take the warm workspace
 * palette. Other code themes keep their own colours.
 */
export function claudeEditorColors() {
  if (document.documentElement.dataset.style !== 'claude') return null;
  const color = tokenColorReader();
  const panel = color('--editor-bg'), ink = color('--text'), muted = color('--text-4'), soft = color('--text-2');
  const widget = color('--inset'), border = color('--border'), strong = color('--border-strong');
  const line = color('--claude-line'), selection = color('--claude-selection'), list = color('--claude-list');
  const accent = color('--accent-2');
  return {
    'editor.background': panel, 'editor.foreground': ink,
    'editorGutter.background': panel, 'editorStickyScroll.background': panel,
    'editorLineNumber.foreground': muted, 'editorLineNumber.activeForeground': soft,
    'editor.lineHighlightBackground': line, 'editor.lineHighlightBorder': line,
    'editorCursor.foreground': accent,
    'editor.selectionBackground': selection, 'editor.inactiveSelectionBackground': line,
    'editor.selectionHighlightBackground': line,
    'editorIndentGuide.background1': border, 'editorIndentGuide.activeBackground1': strong,
    'editorWidget.background': widget, 'editorWidget.border': border,
    'editorHoverWidget.background': widget, 'editorHoverWidget.border': border,
    'editorSuggestWidget.background': widget, 'editorSuggestWidget.border': border,
    'editorSuggestWidget.selectedBackground': list, 'editorSuggestWidget.selectedForeground': ink,
    'list.hoverBackground': line, 'list.activeSelectionBackground': list, 'list.activeSelectionForeground': ink,
    'focusBorder': strong,
    // bracket-pair colours: one quiet tone instead of the default blue/purple/gold cycle
    'editorBracketHighlight.foreground1': muted, 'editorBracketHighlight.foreground2': muted,
    'editorBracketHighlight.foreground3': muted, 'editorBracketHighlight.foreground4': muted,
    'editorBracketHighlight.foreground5': muted, 'editorBracketHighlight.foreground6': muted,
    'editorBracketMatch.background': line, 'editorBracketMatch.border': strong
  };
}
