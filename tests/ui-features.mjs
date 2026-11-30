import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/** Ribbon engine removal, rendered symbol palette, PDF full screen and
 *  presentation, removable recent projects and starting on the welcome page. */
export default async function ({ evalJs, sleep, send, press, shot }) {
  async function until(expr, label = expr) { for (let i = 0; i < 150; i++) { if (await evalJs(expr)) return; await sleep(40); } throw Error('Timed out: ' + label); }
  const gesture = (expression) => send('Runtime.evaluate', { expression, userGesture: true, awaitPromise: true, returnByValue: true });

  // The ribbon keeps one place to choose the engine: the compile options menu.
  assert.equal(await evalJs('!!document.querySelector("#engineBtn,.ribbon .engine-btn")'), false, 'duplicate engine selector removed');
  assert.ok(await evalJs('!!document.querySelector(".split-btn [data-menu=build]")'));

  // Symbols are typeset by KaTeX on one sheet; hovering shows the LaTeX code. The sidebar's
  // symbols panel uses the same grid, so every lookup stays inside the dialog.
  await evalJs('window.__folio.dialogs.openSymbols("greek")');
  await until('document.querySelectorAll("#modalLayer .symbol-math .symbol-btn .katex").length>=30');
  for (const group of ['operators', 'relations', 'arrows', 'calculus', 'structures', 'spacing']) {
    await evalJs(`document.querySelector('#modalLayer .symbol-tabs [data-group="${group}"]').click()`);
    await until('!!document.querySelector("#modalLayer .symbol-math .symbol-btn")');
    assert.equal(await evalJs('document.querySelectorAll("#modalLayer .symbol-math .symbol-fallback").length'), 0, group + ' renders with KaTeX');
    assert.equal(await evalJs('[...document.querySelectorAll("#modalLayer .symbol-btn")].filter(b=>!b.querySelector(".katex")).length'), 0);
  }
  assert.equal(await evalJs('getComputedStyle(document.querySelector("#modalLayer .symbol-math .symbol-btn")).borderTopWidth'), '0px', 'cells are not boxed');
  await evalJs(`document.querySelector('#modalLayer .symbol-tabs [data-group="structures"]').click()`);await sleep(200);
  const target = await evalJs('(()=>{const r=document.querySelector("#modalLayer .symbol-math .symbol-btn").getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()');
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...target }); await sleep(450);
  const readout = await evalJs('({code:document.querySelector(".symbol-readout .sr-tex").textContent,tip:document.querySelector("#modalLayer .symbol-math .symbol-btn").dataset.tip||document.querySelector("#modalLayer .symbol-math .symbol-btn").title})');
  assert.equal(readout.code, '\\frac{}{}', 'hover shows the LaTeX code without placeholders');
  assert.equal(readout.tip, '\\frac{}{}', 'tooltip carries the same code');
  await shot('.capture/features-symbols.png');
  await evalJs('window.__folio.dialogs.close()');

  // PDF full screen and presentation.
  const pdf = path.resolve('samples/demo/main.pdf');
  if (fs.existsSync(pdf)) {
    await evalJs(`window.__folio.preview.openPdf(${JSON.stringify(pdf)},{standalone:true})`);
    await until('window.__folio.preview.pageEls.length>1 && !!window.__folio.preview.pdfDocument', 'pdf open');
    const total = await evalJs('window.__folio.preview.pageEls.length');
    const normalWidth = await evalJs('innerWidth');
    const enterFullscreen = () => gesture('document.querySelector("[data-cmd=\\"preview.fullscreen\\"]").click()');
    // Not awaited through CDP: a lost exit never settles its promise and would stall the run.
    const exitFullscreen = () => evalJs('window.__exited=false;document.exitFullscreen().then(()=>{window.__exited=true});true');
    const normalAgain = `window.__exited && !document.fullscreenElement && Math.abs(innerWidth-${normalWidth})<=1`;
    const presenting = '!!document.fullscreenElement?.classList.contains("pdf-present")';

    // macOS animates into and out of full screen (about 0.7 s). Leaving while the window is
    // still entering used to strand the page in full screen with the window back to normal.
    await enterFullscreen();
    await until('document.fullscreenElement?.id==="previewPane"', 'pane full screen');
    await exitFullscreen();
    await until(normalAgain, 'leaving mid-animation puts page and window back to normal');

    await enterFullscreen();
    await until('document.fullscreenElement?.id==="previewPane"', 'pane full screen');
    // Let this enter finish, so the exit below is an ordinary one that is still animating
    // when the presentation starts.
    await sleep(1200); await shot('.capture/features-pdf-fullscreen.png');
    await exitFullscreen();
    await until('window.__exited && !document.fullscreenElement', 'leave full screen');

    // A presentation started while the window is still leaving used to be closed when the
    // leave animation ended; it now waits for it. Checked again after the steps below.
    await evalJs('window.__folio.preview.scrollToPage(1)');
    await until('window.__folio.preview.current===1', 'back on page 1');
    await gesture('document.querySelector("[data-cmd=\\"preview.present\\"]").click()');
    await until(presenting, 'presentation takes the screen');
    await until('!!document.querySelector(".pdf-present .pp-page")', 'first slide');
    assert.equal(await evalJs('document.querySelector(".pp-count")?.textContent'), '1 / ' + total, 'presentation opens on page 1');
    const fits = '(()=>{const p=document.querySelector(".pp-page")?.getBoundingClientRect();if(!p)return false;const w=p.width,h=p.height,vw=innerWidth,vh=innerHeight;return w<=vw+1&&h<=vh+1&&(Math.abs(h-vh)<=2||Math.abs(w-vw)<=2)})()';
    const size = '(()=>{const p=document.querySelector(".pp-page")?.getBoundingClientRect();return p?JSON.stringify({w:p.width,h:p.height,vw:innerWidth,vh:innerHeight}):"no slide"})()';
    await until(fits, 'slide fits the screen').catch(async (err) => { throw Error(err.message + ': ' + await evalJs(size)); });
    await sleep(300); await shot('.capture/features-present.png');
    await press('ArrowRight', 'ArrowRight', 39);
    await until(`document.querySelector(".pp-count")?.textContent==="2 / ${total}"`, 'next slide');
    await press('End', 'End', 35);
    await until(`document.querySelector(".pp-count")?.textContent==="${total} / ${total}"`, 'last slide');
    await press('ArrowRight', 'ArrowRight', 39); await sleep(150);
    assert.equal(await evalJs('document.querySelector(".pp-count")?.textContent'), total + ' / ' + total, 'stops at the last page');
    assert.ok(await evalJs(presenting), 'presentation started right after leaving full screen stays open');
    await press('Escape', 'Escape', 27);
    await until('!document.querySelector(".pdf-present") && !document.fullscreenElement', 'leave presentation');
  } else console.log('skip PDF full screen / presentation: samples/demo/main.pdf not found');

  // Recent projects can be removed from the welcome page; nothing on disk changes.
  const recent = ['C:/folio-test/alpha', 'C:/folio-test/beta', 'C:/folio-test/gamma'].map((p, i) => ({ path: p, name: p.split('/').pop(), at: 1 + i }));
  await evalJs(`window.__folio.api.settings.set('ui.recent',${JSON.stringify(recent)})`);
  // Earlier steps leave edited buffers; close without the unsaved-changes prompt.
  await evalJs('(()=>{for(const d of window.__folio.state.docs.values())d.dirty=false;window.__folio.cmd("project.close");return true})()');
  await until('!!document.querySelector("#editorEmpty:not(.hidden)")', 'welcome page');
  await until('document.querySelectorAll("#emptyRecent .empty-recent-row").length===3', 'three recent rows');
  await shot('.capture/features-welcome-recent.png');
  await evalJs('document.querySelector("#emptyRecent [data-remove=\\"C:/folio-test/beta\\"]").click()');
  await until('document.querySelectorAll("#emptyRecent .empty-recent-row").length===2', 'row removed');
  const stored = await evalJs('window.__folio.api.project.info().then(i=>i.recent.map(r=>r.path))');
  assert.deepEqual(stored, ['C:/folio-test/alpha', 'C:/folio-test/gamma'], 'removal is saved');

  // Launch lands on the welcome page unless the user turns reopening back on.
  assert.equal(await evalJs('window.__folio.api.info().then(i=>i.settings.general.reopenLastProject)'), false);
  console.log('PASS ribbon engine removal, KaTeX symbol palette with code readout, PDF full screen and presentation, removable recent projects, welcome page on launch');
}
