'use strict';
/**
 * Rules about the repository itself. Each one used to be a sentence in an agent's notes; here a
 * broken rule fails the build and says which rule it was.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const exists = (file) => fs.existsSync(path.join(root, file));
const pkg = JSON.parse(read('package.json'));

function trackedFiles() {
  try {
    return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\0').filter(Boolean);
  } catch {
    const skip = new Set(['node_modules', '.git', 'dist', 'release', '.tmp', '.capture', '.claude', '.cache']);
    const out = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const rel = dir ? `${dir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) { if (!skip.has(entry.name)) walk(rel); } else out.push(rel);
      }
    };
    walk('');
    return out;
  }
}
const tracked = trackedFiles().filter(exists);

/* ----- Folio is the only name. TeXora survives only where its MIT licence requires it. */
const OLD_NAME = /texora|latex-editor/i;
const OLD_NAME_ALLOWED = {
  LICENSE: /^Copyright \(c\) 2026 TeXora Studio$/,
  'README.md': /由 TeXora（MIT）发展而来，原作者的版权声明保留在 LICENSE 中/
};
const TEXT = /\.(c?js|mjs|json|md|html|css|ya?ml|tex|lua|nsh|txt|sty|cls|bib)$|^LICENSE$/i;
const self = path.relative(root, __filename).split(path.sep).join('/');
for (const file of tracked.filter((f) => TEXT.test(f) && f !== 'package-lock.json' && f !== self)) {
  read(file).split('\n').forEach((line, i) => {
    if (OLD_NAME.test(line)) {
      assert.ok(OLD_NAME_ALLOWED[file]?.test(line.trim()), `${file}:${i + 1} still uses an old name: ${line.trim().slice(0, 120)}`);
    }
  });
}
assert.match(read('LICENSE'), /^Copyright \(c\) 2026 TeXora Studio$/m, 'the MIT licence keeps the original copyright line');

/* ----- the README states the version that package.json ships */
const readme = read('README.md');
assert.equal(readme.match(/当前版本 (\d+\.\d+\.\d+)/)?.[1], pkg.version, 'README 当前版本 matches package.json');
for (const [, v] of readme.matchAll(/Folio-Setup-(\d+\.\d+\.\d+)\.exe/g)) assert.equal(v, pkg.version, 'README installer name matches package.json');

/* ----- every npm script the documents mention exists, and every relative link resolves */
const docs = ['README.md', 'THIRD_PARTY_NOTICES.md', ...tracked.filter((f) => /^docs\/.*\.md$/.test(f)), 'src/public/quiver/FOLIO-PATCHES.md'];
for (const doc of docs) {
  const text = read(doc);
  for (const [, name] of text.matchAll(/npm run ([\w:.-]+)/g)) assert.ok(pkg.scripts[name], `${doc} mentions npm run ${name}, which package.json lacks`);
  for (const [, name] of text.matchAll(/\bnpm (start|test)\b/g)) assert.ok(pkg.scripts[name], `${doc} mentions npm ${name}`);
  for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    const file = path.posix.join(path.posix.dirname(doc), decodeURI(target.split('#')[0]));
    assert.ok(exists(file), `${doc} links to ${target}, which does not exist`);
  }
}

/* ----- quiver: what FOLIO-PATCHES.md says was changed from upstream is still true */
{
  const dir = 'src/public/quiver';
  const ui = read(`${dir}/ui.mjs`);
  const html = read(`${dir}/index.html`);
  assert.match(ui, /import\("\.\/KaTeX\/katex\.mjs"\)/, 'quiver loads KaTeX from ./KaTeX');
  const keys = new Set([...ui.matchAll(/localStorage\.(?:get|set|remove)Item\("([^"]+)"/g)].map((m) => m[1]));
  assert.deepEqual([...keys].sort(), ['quiver-settings', 'quiver-version-previous-use'], 'quiver keeps its own storage keys');
  assert.match(ui, /window\.quiverUI = ui;/, 'quiver exposes window.quiverUI for export');
  assert.doesNotMatch(html, /serviceWorker|rel="manifest"/, 'quiver registers no service worker or manifest');
  assert.ok(!exists(`${dir}/manifest.json`) && !exists(`${dir}/test`), 'no manifest.json or upstream test folder');
  assert.ok(fs.readdirSync(path.join(root, dir, 'KaTeX', 'fonts')).every((n) => n.endsWith('.woff2')), 'KaTeX ships woff2 fonts only');
}

/* ----- styles: palettes hold colours, system.css holds everything else and no hue of its own */
const PALETTES = ['apple', 'claude', 'gemini'];
const COLOUR_PROPS = new Set(['background', 'background-color', 'background-image', 'color', 'border-color', 'outline-color', 'fill', 'stroke', 'caret-color', 'accent-color']);
const declarations = (css) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|[;{])\s*(--[\w-]+|[a-z][a-z-]*)\s*:\s*([^;{}]*)/g)]
  .map((m) => ({ prop: m[1], value: m[2].trim() }));
for (const name of PALETTES) {
  for (const { prop, value } of declarations(read(`src/styles/${name}.css`))) {
    const ok = prop.startsWith('--') || COLOUR_PROPS.has(prop) || (prop === 'border' && /^(0|none)$/.test(value));
    assert.ok(ok, `${name}.css sets ${prop}: ${value}; a palette file sets colours only, the rest belongs in system.css`);
  }
}
const neutral = (r, g, b) => r === g && g === b;
for (const { prop, value } of declarations(read('src/styles/system.css'))) {
  for (const [hex] of value.matchAll(/#[0-9a-f]{3,8}\b/gi)) {
    const h = hex.slice(1).length < 6 ? hex.slice(1).split('').map((c) => c + c).join('') : hex.slice(1);
    assert.ok(neutral(...[0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16))), `system.css ${prop}: ${hex} is a hue; take it from a palette token`);
  }
  for (const [, r, g, b] of value.matchAll(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/g)) {
    assert.ok(neutral(+r, +g, +b), `system.css ${prop}: rgb(${r}, ${g}, ${b}) is a hue; take it from a palette token`);
  }
}

/* ----- an idle window draws nothing. An endless animation keeps the window redrawing every frame,
         even behind opacity 0 (the hidden PDF progress bar held a core ~15% busy). So each one runs
         only in a state that ends, or a rule that matches whenever that state is off pauses it. The
         Electron check in tests/ui-editing.mjs is the real test; this one runs without a window. */
{
  const ENDS = /\[data-building\]|\.building\b|\.active\b|\.loading\b|\.spin\b|\.mz-spinner\b|\.editor-empty\b|\.hero-tint\b/;
  const LAYOUT = /^(left|right|top|bottom|inset|width|height|min-width|min-height|max-width|max-height|margin(-\w+)?|padding(-\w+)?|border(-\w+)?-width|font-size|line-height)$/;
  const rules = [];
  const frames = new Map();
  for (const file of fs.readdirSync(path.join(root, 'src/styles')).filter((n) => n.endsWith('.css'))) {
    const css = read(`src/styles/${file}`).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, name, body] of css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/g)) frames.set(name, body);
    for (const [, head, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selectors = head.trim().split(/,(?![^(]*\))/).map((s) => s.trim()).filter((s) => s && !/^(from|to|\d)/.test(s));
      rules.push({ file, selectors, decls: declarations(`{${body}`) });
    }
  }
  const pausedWhenOff = new Set(rules.filter((r) => r.decls.some((d) => d.prop === 'animation-play-state' && d.value === 'paused'))
    .flatMap((r) => r.selectors.filter((s) => /:not\([^)]*\)/.test(s)).map((s) => s.replace(/:not\([^)]*\)/g, ''))));
  let endless = 0;
  for (const { file, selectors, decls } of rules) {
    for (const { prop, value } of decls) {
      if (!/^animation(-iteration-count)?$/.test(prop) || !/\binfinite\b/.test(value)) continue;
      endless++;
      for (const part of value.split(/,(?![^(]*\))/).filter((p) => /\binfinite\b/.test(p))) {
        const name = part.trim().split(/\s+/).find((w) => frames.has(w));
        for (const step of (frames.get(name) || '').matchAll(/\{([^{}]*)\}/g)) {
          for (const d of declarations(`{${step[1]}`)) assert.doesNotMatch(d.prop, LAYOUT, `@keyframes ${name} loops forever and animates ${d.prop}, which lays the page out again every frame; move it with transform`);
        }
      }
      if (/\bpaused\b/.test(value)) continue;
      for (const s of selectors) {
        assert.ok(ENDS.test(s) || pausedWhenOff.has(s), `${file}: "${s}" loops forever even in an idle window; run it only in a state that ends, or pause it when that state is off`);
      }
    }
  }
  assert.ok(endless >= 10, `found ${endless} endless animations; the CSS scan is broken`);
}

/* ----- the Mac disk images are signed ad hoc: the updater runs codesign --verify --deep --strict
         on the app inside and refuses an unsigned one, which is what happened to v1.0.4 */
assert.equal(pkg.build.mac.identity, '-', 'electron-builder signs the Mac app ad hoc');
assert.equal(pkg.build.mac.hardenedRuntime, false, 'an ad hoc signature with the hardened runtime fails library validation at launch');
assert.match(read('.github/workflows/ci.yml'), /node scripts\/verify-mac-release\.cjs/, 'CI checks the disk images the way the updater does');

/* ----- a sandboxed shell is named as the reason Electron did not start */
{
  const { sandboxHint } = require('../scripts/electron-sandbox.cjs');
  const crash = '[86130:1205/162248.665841:FATAL:base/apple/mach_port_rendezvous_mac.cc:158] Check failed: kr == KERN_SUCCESS. bootstrap_check_in com.github.Electron.MachPortRendezvousServer.86130: Permission denied (1100)';
  assert.match(sandboxHint(crash), /outside the sandbox/);
  assert.equal(sandboxHint('sandbox_extension_issue_file_to_process failed for /x/Electron.app: 1 (Operation not permitted)\nv38.8.6'), '', 'the start-up warning alone is not a failure');
  assert.equal(sandboxHint(''), '');
}

console.log('PASS repository rules: one name, README version and commands, document links, quiver patches, palette/system style layers, no endless animation while idle, ad hoc Mac signing, sandbox hint for Electron.');
