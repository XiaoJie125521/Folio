import assert from 'node:assert/strict';
import fs from 'node:fs';

// keys.js reads the platform when it loads, so load one copy as a Mac and one as Windows.
async function load(platform) {
  Object.defineProperty(globalThis, 'navigator', { value: { platform, userAgent: '' }, configurable: true, writable: true });
  const source = fs.readFileSync(new URL('../src/js/keys.js', import.meta.url), 'utf8') + `\n// ${platform}`;
  return import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
}
const mac = await load('MacIntel');
const win = await load('Win32');
assert.equal(mac.IS_MAC, true);
assert.equal(win.IS_MAC, false);

// Windows keeps the notation the shortcuts are written in.
for (const keys of ['Ctrl+Shift+S', 'Ctrl+H', 'Ctrl+G', 'Ctrl+Alt+F', 'Ctrl+Tab', 'Shift+Alt+Down', 'Ctrl+=', 'Ctrl+,', 'F11', 'Shift+F5', 'Ctrl+B / I / U'])
  assert.equal(win.formatKeys(keys), keys);

// A Mac shows Apple's symbols in Apple's order (⌃⌥⇧⌘), with the Mac convention where ⌘ is taken.
const shown = {
  'Ctrl+S': '⌘S', 'Ctrl+Shift+S': '⇧⌘S', 'Ctrl+Alt+B': '⌥⌘B', 'Ctrl+,': '⌘,', 'Ctrl+=': '⌘=', 'Ctrl+/': '⌘/',
  'Alt+Z': '⌥Z', 'Shift+Alt+Down': '⌥⇧↓', 'Shift+F5': '⇧F5', 'F11': 'F11', 'Ctrl+Enter': '⌘↩',
  'Ctrl+Tab': '⌃⇥', 'Ctrl+Shift+Tab': '⌃⇧⇥', 'Ctrl+G': '⌃G', 'Ctrl+H': '⌥⌘F', 'Ctrl+Alt+F': '⌥⇧F',
  'Ctrl+B / I / U': '⌘B / I / U', 'Ctrl+F / Ctrl+H': '⌘F / ⌥⌘F', '双击行号': '双击行号'
};
for (const [keys, label] of Object.entries(shown)) assert.equal(mac.formatKeys(keys), label, keys);
// A recorded shortcut is already in Mac keys: ⌥⌘F stays ⌥⌘F, and "Control" is ⌃.
assert.equal(mac.formatKeys('Ctrl+Alt+F', { recorded: true }), '⌥⌘F');
assert.equal(mac.formatKeys('Control+Shift+K', { recorded: true }), '⌃⇧K');

assert.equal(mac.platformText('云端编译请手动点击编译或按 Ctrl+S，避免触发限流。'), '云端编译请手动点击编译或按 ⌘S，避免触发限流。');
assert.equal(mac.platformText('按 F11 退出全屏（Ctrl+Shift+F 可恢复侧栏搜索）'), '按 F11 退出全屏（⇧⌘F 可恢复侧栏搜索）');
assert.equal(mac.platformText('Ctrl + Enter'), '⌘↩');
assert.equal(win.platformText('按 Ctrl+S 保存'), '按 Ctrl+S 保存');

// Pressed keys: ⌘ is the primary key on a Mac and ⌃ stays Control, so ⌃A/⌃E/⌃K still edit text.
const key = (k, more = {}) => ({ key: k, code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...more });
assert.equal(mac.eventCombo(key('s', { metaKey: true })), mac.platformCombo('Ctrl+S'));
assert.equal(mac.eventCombo(key('s', { ctrlKey: true })), 'control+s');
assert.notEqual(mac.eventCombo(key('k', { ctrlKey: true })), mac.platformCombo('Ctrl+K'));
assert.equal(win.eventCombo(key('s', { ctrlKey: true })), win.platformCombo('Ctrl+S'));
// ⌥ types a character on a Mac (⌥Z is "Ω", ⌥⌘B is "∫"), so the physical key counts.
assert.equal(mac.eventCombo(key('Ω', { code: 'KeyZ', altKey: true })), mac.platformCombo('Alt+Z'));
assert.equal(mac.eventCombo(key('∫', { code: 'KeyB', altKey: true, metaKey: true })), mac.platformCombo('Ctrl+Alt+B'));
assert.equal(mac.eventCombo(key('¡', { code: 'Digit1', altKey: true, metaKey: true })), mac.platformCombo('Ctrl+Alt+1'));
assert.equal(mac.eventCombo(key('ƒ', { code: 'KeyF', altKey: true, metaKey: true })), mac.platformCombo('Ctrl+H'));
assert.equal(mac.eventCombo(key('Tab', { ctrlKey: true })), mac.platformCombo('Ctrl+Tab'));
assert.equal(mac.eventCombo(key('Meta', { metaKey: true })), '');
assert.equal(mac.primaryKey(key('Enter', { ctrlKey: true })), false);
assert.equal(mac.primaryKey(key('Enter', { metaKey: true })), true);
assert.equal(win.primaryKey(key('Enter', { ctrlKey: true })), true);
assert.equal(win.normalizeCombo('Shift + Ctrl+S'), 'ctrl+shift+s');
assert.equal(win.normalizeCombo('Ctrl++'), 'ctrl++');

// Moving shortcuts to the Mac convention must not make two built-in commands share one key.
const source = fs.readFileSync(new URL('../src/js/commands.js', import.meta.url), 'utf8');
const keymap = [...source.matchAll(/\['([^']+)', '([\w.:]+)'\]/g)].map((m) => [m[1], m[2].split(':')[0]]);
assert.ok(keymap.length > 20, 'keymap found');
for (const keys of [win, mac]) {
  const owner = new Map();
  for (const [combo, id] of keymap) {
    const pressed = keys.platformCombo(combo);
    assert.ok(!owner.has(pressed) || owner.get(pressed) === id, `${pressed} is bound to ${owner.get(pressed)} and ${id}`);
    owner.set(pressed, id);
  }
}
console.log('PASS shortcut labels and keys per platform: ⌘ on macOS, Ctrl on Windows');
