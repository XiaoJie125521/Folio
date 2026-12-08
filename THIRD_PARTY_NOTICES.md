# Third-party notices

Folio bundles and/or invokes the following third-party components.
Each is distributed under its own license; this file is informational only.

## Bundled in the application package

| Component | Version | License | Use |
| --- | --- | --- | --- |
| Electron | 38.8.6 | MIT | Desktop runtime (Chromium + Node.js) |
| Chromium | bundled with Electron | BSD-3-Clause and others | Rendering engine |
| Node.js | bundled with Electron | MIT | Main-process runtime |
| KaTeX | 0.19.1 | MIT | Instant floating math previews |
| quiver | commit acf2b0d | MIT | Commutative diagram editor (`src/public/quiver/`, Folio changes in `FOLIO-PATCHES.md`) |
| adm-zip | 0.6.1 | MIT | Import and compare Overleaf project archives |
| Monaco Editor | 0.57.0 | MIT | Source editor |
| PDF.js / pdfjs-dist | 5.4.624 | Apache-2.0 | Offline PDF reading, scalable rendering and selectable text |
| Spectrum CSS tokens (`@spectrum-css/tokens`) | 16.0.2 | Apache-2.0 | Size, type, radius, spacing, shadow and motion values of the interface (`src/styles/spectrum.css`, a subset) |
| continuity-craft | commit 228f4f3 | MIT | Optical effects: the shaders and motion of the PDF lens, colour loupe, SyncTeX wire and welcome page follow its optics demos |
| Vite | 7.3.1 | MIT | Renderer bundler |
| electron-builder | 26.18.0 | MIT | Installer packaging |

Monaco Editor and Electron ship with their own `LICENSES.chromium.html` and
license files inside the installed application directory (`resources/`,
`LICENSE.electron.txt`, `LICENSES.chromium.html`).

PDF.js is vendored from the official npm distribution. Its license, CMap,
standard-font and WebAssembly component notices are retained in `dist/pdfjs/`.

## Invoked from the local TeX toolchain (not bundled)

Folio calls tools from the user's own TeX distribution and system. No binaries
from these projects are redistributed with Folio.

| Tool | Project | License |
| --- | --- | --- |
| `xelatex`, `pdflatex`, `lualatex`, `latexmk`, `bibtex`, `biber` | TeX Live / MiKTeX | GPL / LPPL and others |
| `synctex` | TeX Live / MiKTeX | MIT-like (SyncTeX) |
| `pdftoppm`, `pdftocairo`, `pdfinfo` | Poppler | GPL-2.0 |
| `chktex` | ChkTeX | GPL-2.0 |
| `latexdiff` | CTAN latexdiff | GPL |
| `mpm`, `miktex`, `tlmgr` | MiKTeX / TeX Live | respective licenses |
| Git | Git for Windows | GPL-2.0 |
| `ltex-ls-plus` (optional, installed by the user) | LTeX+ / LanguageTool | MPL-2.0 / LGPL-2.1 |

## Fonts and assets

- The demo figure in `samples/demo/figures/spectrum.png` is generated for Folio
  and may be used freely with the demo project.
- The application icon is an original Folio asset.
- Documents produced by Folio embed fonts according to the user's TeX setup;
  users are responsible for complying with the licenses of fonts they use.

## AI services

Folio does not bundle any model. AI features call the endpoint configured by
the user (OpenAI, DeepSeek, Anthropic, Google, Moonshot or a compatible service)
and are subject to that provider's terms and privacy policy.

KaTeX copyright and license: [docs/licenses/KaTeX-LICENSE.txt](docs/licenses/KaTeX-LICENSE.txt).

quiver copyright (c) 2018 varkor, MIT License: [src/public/quiver/LICENSE](src/public/quiver/LICENSE).

## Saira


## Lucide

Interface icons are drawn from Lucide 1.72.0 (https://lucide.dev), Copyright (c) Lucide Icons and Contributors, ISC License; portions derived from Feather (MIT). License text: [docs/licenses/Lucide-LICENSE.txt](docs/licenses/Lucide-LICENSE.txt). The `emph`, `tt`, `restore`, punctuation, `ribbon`, `word-count`, `auto-compile`, `focus`, `popout`, `page-break`, `noindent`, `vspace`, `blank-lines`, `align-columns`, `formula-scan`, `sync-to-pdf` and `sync-to-code` glyphs are original Folio drawings in Lucide's style.

## Spectrum

The interface's sizes, type scale, corner radii, spacing, drop shadows and motion timing are Adobe Spectrum 2 design tokens, copied as a subset from `@spectrum-css/tokens` 16.0.2 (https://github.com/adobe/spectrum-css), Copyright Adobe, Apache License 2.0. The selectors were changed to Folio's own; the values are unchanged. Spectrum's colours, icons and the Adobe Clean typeface are not used. License text: [docs/licenses/Spectrum-LICENSE.txt](docs/licenses/Spectrum-LICENSE.txt).

## continuity-craft

The PDF magnifier's glass lens, the colour loupe, the SyncTeX wire and the welcome page's dot field and tilting cards (`src/js/optics.js`, `pdf-magnifier.js`, `pdf-loupe.js`, `sync-wire.js`, `welcome-optics.js`) are written after the optics demos of continuity-craft (https://github.com/WoYun520/continuity-craft, commit 228f4f3, `src/demos/engine-5-6.js`), Copyright (c) 2026 Continuity Craft Contributors, MIT License. The code is Folio's own rewrite for its pages; the distance-field bevel, the per-channel bending and the shape of each effect come from there. License text: [docs/licenses/ContinuityCraft-LICENSE.txt](docs/licenses/ContinuityCraft-LICENSE.txt).
