import { tokenColorReader } from './token-color.js';

/** Xcode-like syntax colours for the automatic themes (Xcode "Default" light / dark palettes). */
export function appleSyntax(dark) {
  const c = dark
    ? { text: 'dfdfe0', comment: '7f8c98', cmd: 'fc5fa3', name: '5dd8ff', string: 'fc6a5d', math: 'd0bf69', delim: '98989d', mdelim: 'a167e6', attr: 'fd8f3f', variable: '67b7a4', bad: 'ff453a' }
    : { text: '262626', comment: '5d6c79', cmd: '9b2393', name: '0b4f79', string: 'c41a16', math: '1c00cf', delim: '6e6e73', mdelim: '3900a0', attr: '643820', variable: '326d74', bad: 'd70015' };
  return [
    { token: '', foreground: c.text },
    { token: 'comment', foreground: c.comment },
    { token: 'keyword.control', foreground: c.cmd },
    { token: 'keyword.env', foreground: c.cmd },
    { token: 'keyword.env.name', foreground: c.name },
    { token: 'tag', foreground: c.cmd },
    { token: 'string', foreground: c.string },
    { token: 'string.math', foreground: c.math },
    { token: 'number', foreground: c.math },
    { token: 'number.math', foreground: c.math },
    { token: 'delimiter', foreground: c.delim },
    { token: 'delimiter.math', foreground: c.mdelim },
    { token: 'type', foreground: c.name },
    { token: 'attribute.name', foreground: c.attr },
    { token: 'variable', foreground: c.variable },
    { token: 'invalid', foreground: c.bad },
    { token: 'emphasis', fontStyle: 'italic' }
  ];
}

/** Apple style: editor chrome for the automatic themes; the cursor takes the system accent. */
export function appleEditorColors() {
  if (document.documentElement.dataset.style !== 'apple') return null;
  const color = tokenColorReader();
  const panel = color('--editor-bg'), ink = color('--text'), muted = color('--text-4'), soft = color('--text-2');
  const widget = color('--surface-1'), border = color('--border'), strong = color('--border-strong');
  const line = color('--apple-line'), selection = color('--apple-selection'), list = color('--apple-list');
  const accent = color('--accent');
  return {
    'editor.background': panel, 'editor.foreground': ink,
    'editorGutter.background': panel, 'editorStickyScroll.background': panel,
    'editorLineNumber.foreground': muted, 'editorLineNumber.activeForeground': soft,
    'editor.lineHighlightBackground': line, 'editor.lineHighlightBorder': line,
    'editorCursor.foreground': accent,
    'editor.selectionBackground': selection, 'editor.inactiveSelectionBackground': list,
    'editorIndentGuide.background1': border, 'editorIndentGuide.activeBackground1': strong,
    'editorWidget.background': widget, 'editorWidget.border': border,
    'editorHoverWidget.background': widget, 'editorHoverWidget.border': border,
    'editorSuggestWidget.background': widget, 'editorSuggestWidget.border': border,
    'editorSuggestWidget.selectedBackground': accent, 'editorSuggestWidget.selectedForeground': '#ffffff',
    'editorSuggestWidget.selectedIconForeground': '#ffffff',
    'list.hoverBackground': list, 'list.activeSelectionBackground': accent, 'list.activeSelectionForeground': '#ffffff',
    'focusBorder': accent,
    'editorBracketHighlight.foreground1': muted, 'editorBracketHighlight.foreground2': muted,
    'editorBracketHighlight.foreground3': muted, 'editorBracketHighlight.foreground4': muted,
    'editorBracketHighlight.foreground5': muted, 'editorBracketHighlight.foreground6': muted,
    'editorBracketMatch.background': line, 'editorBracketMatch.border': strong
  };
}
