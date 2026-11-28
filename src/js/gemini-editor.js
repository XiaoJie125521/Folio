import { tokenColorReader } from './token-color.js';

/**
 * Syntax colours for the automatic themes in the Gemini palette: Google's product colours
 * (blue, purple, green, teal, amber; the 200–300 tones on dark). Each is at least 4.5:1 on the
 * editor background.
 */
export function geminiSyntax(dark) {
  const c = dark
    ? { text: 'e3e3e3', comment: '8e918f', cmd: 'a8c7fa', env: 'd7aefb', name: '81c995', math: '78d9ec', num: 'fdd663', delim: 'a3a7aa', mdelim: '8ab4f8', variable: 'f6aea9', attr: 'fcad70', bad: 'f28b82' }
    : { text: '1f1f1f', comment: '686b6e', cmd: '0b57d0', env: '8430ce', name: '146c2e', math: '00707a', num: '9c4c00', delim: '5f6368', mdelim: '1a5fd6', variable: 'b3261e', attr: '9c4c00', bad: 'b3261e' };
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
    { token: 'attribute.name', foreground: c.attr },
    { token: 'variable', foreground: c.variable },
    { token: 'invalid', foreground: c.bad },
    { token: 'emphasis', fontStyle: 'italic' }
  ];
}

/** Gemini palette: editor chrome for the automatic themes (folio-light / folio-dark). */
export function geminiEditorColors() {
  if (document.documentElement.dataset.style !== 'gemini') return null;
  const color = tokenColorReader();
  const panel = color('--editor-bg'), ink = color('--text'), muted = color('--text-4'), soft = color('--text-2');
  const widget = color('--surface-1'), border = color('--border'), strong = color('--border-strong');
  const line = color('--gemini-line'), selection = color('--gemini-selection'), list = color('--gemini-list');
  const accent = color('--accent');
  return {
    'editor.background': panel, 'editor.foreground': ink,
    'editorGutter.background': panel, 'editorStickyScroll.background': panel,
    'editorLineNumber.foreground': muted, 'editorLineNumber.activeForeground': soft,
    'editor.lineHighlightBackground': line, 'editor.lineHighlightBorder': line,
    'editorCursor.foreground': accent,
    'editor.selectionBackground': selection, 'editor.inactiveSelectionBackground': list,
    'editor.selectionHighlightBackground': list,
    'editorIndentGuide.background1': border, 'editorIndentGuide.activeBackground1': strong,
    'editorWidget.background': widget, 'editorWidget.border': border,
    'editorHoverWidget.background': widget, 'editorHoverWidget.border': border,
    'editorSuggestWidget.background': widget, 'editorSuggestWidget.border': border,
    'editorSuggestWidget.selectedBackground': selection, 'editorSuggestWidget.selectedForeground': ink,
    'list.hoverBackground': list, 'list.activeSelectionBackground': selection, 'list.activeSelectionForeground': ink,
    'focusBorder': accent,
    'editorBracketHighlight.foreground1': muted, 'editorBracketHighlight.foreground2': muted,
    'editorBracketHighlight.foreground3': muted, 'editorBracketHighlight.foreground4': muted,
    'editorBracketHighlight.foreground5': muted, 'editorBracketHighlight.foreground6': muted,
    'editorBracketMatch.background': line, 'editorBracketMatch.border': strong
  };
}
