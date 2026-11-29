/**
 * Keyboard shortcuts on each platform. Built-in shortcuts are written once, in Windows notation
 * ("Ctrl+Shift+S"). On macOS that Ctrl is ⌘, labels use Apple's symbols in Apple's order
 * (⌃⌥⇧⌘), and the few shortcuts whose ⌘ form macOS already uses move to the Mac convention.
 * The real Control key on a Mac is "Control" here, so ⌃A, ⌃E and ⌃K keep moving the cursor.
 */
export const IS_MAC = /Mac/i.test(navigator.platform || navigator.userAgent);

// ⌘Tab switches apps, ⌘H hides the app and ⌘G is Find Next on a Mac, so these follow
// VS Code for Mac instead (and Format moves off ⌥⌘F, which becomes Replace).
const MAC_CONVENTION = {
  'ctrl+tab': 'control+tab',
  'ctrl+shift+tab': 'control+shift+tab',
  'ctrl+g': 'control+g',
  'ctrl+h': 'ctrl+alt+f',
  'ctrl+alt+f': 'shift+alt+f'
};

const MODIFIERS = ['control', 'ctrl', 'shift', 'alt'];
const MAC_ORDER = ['control', 'alt', 'shift', 'ctrl'];
const MAC_SYMBOL = { control: '⌃', alt: '⌥', shift: '⇧', ctrl: '⌘' };
const MAC_KEY = {
  enter: '↩', return: '↩', tab: '⇥', backspace: '⌫', delete: '⌦', space: 'Space',
  up: '↑', down: '↓', left: '←', right: '→', arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→'
};
const WIN_NAME = { ctrl: 'Ctrl', control: 'Ctrl', shift: 'Shift', alt: 'Alt' };

/** "Ctrl + Shift+S" → "ctrl+shift+s": the form combos are compared in. */
export function normalizeCombo(combo) {
  const parts = String(combo || '').toLowerCase().split('+').map((p) => p.trim());
  // "Ctrl++" names the plus key; split leaves two empty parts for it.
  const key = parts.at(-1) === '' && parts.length > 1 ? '+' : parts.at(-1);
  const mods = parts.slice(0, -1).filter((p) => MODIFIERS.includes(p));
  return [...MODIFIERS.filter((m) => mods.includes(m)), key].filter(Boolean).join('+');
}

/** A built-in shortcut as it is pressed on this platform. Shortcuts the user recorded are
 *  already in this platform's keys, so they are compared with normalizeCombo alone. */
export function platformCombo(combo) {
  const normal = normalizeCombo(combo);
  return (IS_MAC && MAC_CONVENTION[normal]) || normal;
}

/** The pressed keys in the same form. ⌥ on a Mac types a character (⌥Z gives "Ω"), so the
 *  physical key names letters and digits then. */
export function eventCombo(e) {
  let key = String(e.key || '');
  if (['Control', 'Shift', 'Alt', 'Meta', 'OS'].includes(key)) return '';
  if (IS_MAC && e.altKey && !/^[a-z0-9]$/i.test(key)) {
    const physical = /^(?:Key([A-Z])|Digit(\d))$/.exec(e.code || '');
    if (physical) key = physical[1] || physical[2];
  }
  key = key.toLowerCase();
  if (key === ' ') key = 'space';
  if (key === '=' && e.shiftKey) key = '+';
  const parts = [];
  if (IS_MAC) {
    if (e.ctrlKey) parts.push('control');
    if (e.metaKey) parts.push('ctrl');
  } else if (e.ctrlKey || e.metaKey) parts.push('ctrl');
  if (e.shiftKey) parts.push('shift');
  if (e.altKey) parts.push('alt');
  return [...parts, key].join('+');
}

/** Ctrl on Windows, ⌘ on a Mac: the key that turns Enter into "send" or a click into "open". */
export function primaryKey(e) {
  return IS_MAC ? !!e.metaKey : !!(e.ctrlKey || e.metaKey);
}

function label(normal) {
  const parts = normal.split('+');
  const key = parts.pop();
  if (!IS_MAC) {
    const name = key.length === 1 ? key.toUpperCase() : key.replace(/^arrow/, '').replace(/^./, (c) => c.toUpperCase());
    return [...parts.map((m) => WIN_NAME[m]), name].join('+');
  }
  const name = MAC_KEY[key] || (key.length === 1 ? key.toUpperCase() : key.replace(/^./, (c) => c.toUpperCase()));
  return MAC_ORDER.filter((m) => parts.includes(m)).map((m) => MAC_SYMBOL[m]).join('') + name;
}

/** How a shortcut reads on this platform: "Ctrl+Shift+S" stays on Windows and is "⇧⌘S" on a
 *  Mac. Alternatives split on " / ", and a part without "+" ("I" in "Ctrl+B / I / U") is kept.
 *  `recorded` marks a shortcut the user recorded, which needs no Mac convention applied. */
export function formatKeys(keys, { recorded = false } = {}) {
  if (!keys) return '';
  return String(keys)
    .split(/\s+\/\s+/)
    .map((part) => (/\+/.test(part) || /^(?:esc|enter|tab|f\d{1,2})$/i.test(part.trim())
      ? label(recorded ? normalizeCombo(part) : platformCombo(part))
      : part))
    .join(' / ');
}

const IN_TEXT = /\b(?:(?:Ctrl|Control|Alt|Shift)\s*\+\s*)+(?:F\d{1,2}\b|Enter\b|Tab\b|Space\b|Up\b|Down\b|Left\b|Right\b|[A-Za-z0-9]\b|[=,\-/.;`[\]\\])/g;

/** Rewrites every shortcut inside a sentence ("按 Ctrl+S 保存" → "按 ⌘S 保存" on a Mac). */
export function platformText(text) {
  if (!IS_MAC || !text) return text;
  return String(text).replace(IN_TEXT, (combo) => label(platformCombo(combo.replace(/\s+/g, ''))));
}
