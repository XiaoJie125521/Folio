# quiver in Folio

[quiver](https://github.com/varkor/quiver) by varkor, MIT licence (see `LICENSE`), commit
`acf2b0dc6bc4cb482cef78da045402c80933eb07`. `quiver.sty` comes from the repository's `package/`
folder. `KaTeX/` is copied from Folio's own `katex` dependency (MIT, see `KaTeX/LICENSE`),
woff2 fonts only.

Folio opens `index.html` in an iframe (see `src/js/quiver.js`). Changes from upstream:

1. `ui.mjs` loads KaTeX from `./KaTeX/katex.mjs` instead of the site root.
2. `ui.mjs` keeps its local storage under `quiver-settings` and `quiver-version-previous-use`,
   so it does not share keys with Folio, which runs on the same origin.
3. `ui.mjs` sets `window.quiverUI` so Folio can export the diagram.
4. `index.html` no longer registers a service worker or a web app manifest (`manifest.json` removed).

The test folder is not included.
