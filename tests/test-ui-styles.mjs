import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const { normalizeAccent, accentInk } = await import(pathToFileURL(path.join(process.cwd(), 'src/js/apple-look.js')).href);
const { Store, DEFAULT_SETTINGS } = createRequire(import.meta.url)('../electron/lib/store.js');

/* ----- two interface styles: Claude (default) and Apple */
assert.equal(DEFAULT_SETTINGS.appearance.uiStyle, 'claude');
assert.ok(!('endfieldColor' in DEFAULT_SETTINGS.appearance) && !('accent' in DEFAULT_SETTINGS.appearance));

const profile = (saved) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-styles-'));
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(saved));
  return new Store(dir);
};
for (const old of ['studio', 'endfield', 'something-else']) {
  const store = profile({ appearance: { uiStyle: old, endfieldColor: 'lime', accent: 'rose', theme: 'dark' }, ui: { endfieldTipShown: true } });
  assert.equal(store.get('appearance.uiStyle'), 'claude', old + ' moves to Claude');
  assert.equal(store.get('appearance.theme'), 'dark', 'other appearance settings are kept');
  assert.ok(!('endfieldColor' in store.get('appearance')) && !('accent' in store.get('appearance')), 'old accent settings are dropped');
  assert.ok(!('endfieldTipShown' in (store.get('ui') || {})));
}
assert.equal(profile({ appearance: { uiStyle: 'apple' } }).get('appearance.uiStyle'), 'apple');
assert.equal(profile({ appearance: { uiStyle: 'gemini' } }).get('appearance.uiStyle'), 'gemini', 'the Gemini palette is kept');
assert.equal(profile({}).get('appearance.effects'), 'full', 'theme effects are on by default');
assert.equal(profile({ appearance: { effects: 'off' } }).get('appearance.effects'), 'off', 'turning theme effects off is kept');
assert.equal(profile({}).get('appearance.windowGlass'), true, 'the window uses the system material by default');
assert.equal(profile({ appearance: { windowGlass: false } }).get('appearance.windowGlass'), false, 'turning the window material off is kept');

/* ----- the online update check is gone, and so are its saved settings */
assert.ok(!('autoCheckUpdates' in DEFAULT_SETTINGS.general) && !('lastUpdateCheck' in DEFAULT_SETTINGS.general));
const updated = profile({ general: { autoCheckUpdates: false, lastUpdateCheck: 123, confirmExit: false } });
assert.ok(!('autoCheckUpdates' in updated.get('general')) && !('lastUpdateCheck' in updated.get('general')));
assert.equal(updated.get('general.confirmExit'), false, 'other general settings are kept');

/* ----- an API key encrypted under another app name is dropped instead of stopping startup */
const carried = profile({ ai: { apiKeyEncrypted: Buffer.from('sealed elsewhere').toString('base64'), model: 'm' } });
carried.enableEncryption({
  isEncryptionAvailable: () => true,
  decryptString: () => { throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.'); },
  encryptString: (text) => Buffer.from('enc:' + text)
});
assert.equal(carried.get('ai.apiKey'), '');
assert.equal(carried.get('ai.model'), 'm', 'the rest of the AI settings are kept');

/* ----- Apple style: the OS reports 'RRGGBBAA'; the renderer wants '#rrggbb' */
assert.equal(normalizeAccent('007affff'), '#007aff');
assert.equal(normalizeAccent('#FFC600'), '#ffc600');
assert.equal(normalizeAccent(' 953d96ff '), '#953d96');
for (const bad of [null, undefined, '', 'blue', '#12345', '12345678x', '#0000000']) {
  assert.equal(normalizeAccent(bad), null, String(bad));
}

/* ----- text on an accent fill: white like macOS, dark only where white falls under 3:1 */
assert.equal(accentInk('#007aff'), '#ffffff'); // blue (default)
assert.equal(accentInk('953d96ff'), '#ffffff'); // purple
assert.equal(accentInk('#ff5257'), '#ffffff'); // red
assert.equal(accentInk('#8c8c8c'), '#ffffff'); // graphite
assert.equal(accentInk('ffc600ff'), '#1d1d1f'); // yellow
assert.equal(accentInk(null), '#ffffff'); // no system accent: the CSS fallback is blue

console.log('ui styles: ok');
