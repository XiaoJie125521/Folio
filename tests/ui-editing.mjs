import assert from 'node:assert/strict';
import features from './ui-features.mjs';

export default async function (helpers) {
  const {evalJs,sleep,send,press,shot}=helpers;
  async function until(expr) { for(let i=0;i<120;i++){if(await evalJs(expr))return;await sleep(40);}throw Error('Timed out: '+expr); }
  await until('!!window.__folio?.editor?.model');
  await evalJs('Promise.all([window.__folio.api.settings.set("editor.autosave",false),window.__folio.api.settings.set("editor.autoCloseEnd",true),window.__folio.api.settings.set("build.livePreview",false)])');
  const value=()=>evalJs('window.__folio.editor.model.getValue().replace(/\\r\\n/g,"\\n")');
  async function reset(text,offset=text.length){
    await evalJs(`(()=>{const e=window.__folio.editor;clearTimeout(e._autoCloseTimer);e.editor.trigger('test','hideSuggestWidget',{});e.model.setValue(${JSON.stringify(text)});e.editor.setPosition(e.model.getPositionAt(${offset}));e.editor.focus();return true})()`);
  }
  async function shortcut(key,code,vk,modifiers){
    await send('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode:vk,modifiers});
    await send('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode:vk,modifiers});
    await sleep(950);
  }
  // Each platform's own keys: Ctrl+Z / Ctrl+Y on Windows, Cmd+Z / Cmd+Shift+Z on macOS.
  const mac=process.platform==='darwin';
  const undo=()=>shortcut('z','KeyZ',90,mac?4:2);
  const redo=()=>mac?shortcut('Z','KeyZ',90,4|8):shortcut('y','KeyY',89,2);
  // Complete the environment through the actual suggestion widget, then replay
  // history long enough to catch a delayed closure that would erase redo.
  await reset('\\begin{}',7);
  await send('Input.insertText',{text:'equ'});
  await evalJs('window.__folio.editor.editor.trigger("test","editor.action.triggerSuggest",{})');
  await until('!!document.querySelector(".suggest-widget.visible .monaco-list-row")');
  const before=await value();
  await press('Enter','Enter',13);
  await until('window.__folio.editor.model.getValue().includes("\\\\end{equation}")');
  const completed=await value();
  await undo();
  assert.equal(await value(),before,'one undo reverts the completion and generated end');
  await redo();
  assert.equal(await value(),completed,'redo restores exactly one environment');
  await send('Input.insertText',{text:'x'});
  await undo();
  assert.equal(await value(),completed,'body typing is a separate undo step');
  await undo();
  assert.equal(await value(),before,'a second undo still reverts environment creation');
  // Without Enter nothing is closed: a fully typed name, or a suggestion taken with Tab.
  await reset('\\begin{}',7);
  for(const char of 'equation') await send('Input.insertText',{text:char});
  await sleep(950);
  assert.equal(await value(),'\\begin{equation}','a typed environment name is not closed until Enter');
  await reset('\\begin{}',7);
  await send('Input.insertText',{text:'ali'});
  await evalJs('window.__folio.editor.editor.trigger("test","editor.action.triggerSuggest",{})');
  await until('!!document.querySelector(".suggest-widget.visible .monaco-list-row")');
  await press('Tab','Tab',9);
  await sleep(500);
  assert.ok(!(await value()).includes('\\end{'),'a suggestion taken with Tab is not closed');
  await reset('');
  await evalJs('window.__folio.editor.editor.trigger("test","type",{text:"\\\\begin{equation}"});window.__folio.editor.editor.trigger("test","undo",{})');
  await sleep(950);assert.equal(await value(),'','undo cancels a pending closure');

  for(const [definition,name] of [
    ['\\newenvironment{mybox}{}{}','mybox'],
    ['\\NewDocumentEnvironment {custom2} {O{}} {} {}','custom2'],
    ['\\newtheorem*{claim2}{Claim}','claim2'],
    ['','unindexedbox']
  ]) {
    const opening=(definition?definition+'\n':'')+'\\begin{'+name+'}';
    await reset(opening);
    await press('Enter','Enter',13);
    assert.ok((await value()).endsWith('\\end{'+name+'}'),name+' closes on Enter');
    const done=await value();
    await undo();assert.equal(await value(),opening,name+' Enter undo');
    await redo();assert.equal(await value(),done,name+' Enter redo');
  }
  const definition='\\NewDocumentEnvironment{mybox2}{}{}{}\n';
  await reset(definition+'\\begin{}',definition.length+7);
  await send('Input.insertText',{text:'myb'});
  await evalJs('window.__folio.editor.editor.trigger("test","editor.action.triggerSuggest",{})');
  await until('!!document.querySelector(".suggest-widget.visible .monaco-list-row")');
  await press('Enter','Enter',13);
  assert.ok((await value()).includes('\\end{mybox2}'),'custom environment also closes when accepted from suggestions');
  await reset(definition+'\\begin{}',definition.length+7);
  for(const char of 'mybox2') await send('Input.insertText',{text:char});
  await evalJs('window.__folio.editor.editor.trigger("test","editor.action.triggerSuggest",{})');
  await until('!!document.querySelector(".suggest-widget.visible .monaco-list-row")');
  await press('Enter','Enter',13);
  assert.ok((await value()).includes('\\end{mybox2}'),'exact-name candidate Enter closes a character-typed custom environment');
  await evalJs(`(()=>{const c=window.__folio;const model=c.editor.createModel('C:/defs202.tex','\\\\NewDocumentEnvironment {otherfile} {} {} {}');c.state.docs.set('C:/defs202.tex',{model});return true})()`);
  await reset('\\begin{}',7);await send('Input.insertText',{text:'otherf'});
  await evalJs('window.__folio.editor.editor.trigger("test","editor.action.triggerSuggest",{})');
  await until('!!document.querySelector(".suggest-widget.visible .monaco-list-row")');
  await press('Enter','Enter',13);
  assert.ok((await value()).includes('\\end{otherfile}'),'unsaved definition in another open document is available');
  await evalJs('window.__folio.state.docs.get("C:/defs202.tex").model.dispose();window.__folio.state.docs.delete("C:/defs202.tex")');
  const existing='\\begin{mybox}[Title]\n\\end{mybox}';
  await reset(existing,existing.indexOf('\n'));
  await press('Enter','Enter',13);
  assert.equal((await value()).match(/\\end\{mybox\}/g).length,1,'existing end is not duplicated');

  await evalJs('window.__folio.preview.updateDocumentStatus("当前编译 PDF",new Date(2026,10,15,9,34,56).getTime())');
  const status=await evalJs(`(()=>{const e=document.querySelector('#pdfDocumentStatus'),r=e.getBoundingClientRect();return {text:e.textContent,right:r.right,bottom:r.bottom,view:innerWidth,height:innerHeight,inFooter:!!e.closest('.sb-right'),old:!!document.querySelector('#sbGit,#sbTheme'),top:!!document.querySelector('.preview #pdfDocumentStatus')}})()`);
  assert.ok(status.inFooter&&!status.old&&!status.top);
  assert.match(status.text,/09:34$/);assert.doesNotMatch(status.text,/09:34:56/);
  assert.ok(status.right<=status.view&&status.bottom>=status.height-30,'PDF status is at bottom right');
  assert.ok(await evalJs('Math.abs(document.querySelector(".tabstrip").getBoundingClientRect().bottom-document.querySelector(".preview-toolbar").getBoundingClientRect().bottom)<=1'),'PDF toolbar rule aligns with the upper source rule');
  await shot('.capture/editing-workspace.png');
  await send('Emulation.setDeviceMetricsOverride',{width:900,height:800,deviceScaleFactor:1,mobile:false});await sleep(250);
  assert.ok(await evalJs('document.querySelector(".statusbar").scrollWidth<=innerWidth'),'narrow footer fits');
  await shot('.capture/editing-narrow-footer.png');
  await evalJs('window.__folio.preview.updateDocumentStatus("")');
  assert.equal(await evalJs('getComputedStyle(document.querySelector("#pdfDocumentStatus")).display'),'none');

  // Shortcuts are each platform's own: ⌘K opens the palette on a Mac, where ⌃K is left to the
  // editor, and the palette lists ⇧⌘S there but Ctrl+Shift+S on Windows.
  const paletteOpen='!!document.querySelector("#paletteLayer.open #paletteInput")';
  await evalJs('window.__folio.editor.editor.focus()');
  if(mac){await shortcut('k','KeyK',75,2);assert.equal(await evalJs(paletteOpen),false,'⌃K is not the palette on a Mac');}
  await shortcut('k','KeyK',75,mac?4:2);
  assert.ok(await evalJs(paletteOpen),'the primary key + K opens the palette');
  await evalJs('(()=>{const i=document.getElementById("paletteInput");i.value="全部保存";i.dispatchEvent(new Event("input"));return true})()');
  await until('document.getElementById("paletteList")?.textContent.includes("全部保存")');
  assert.ok((await evalJs('document.getElementById("paletteList").textContent')).includes(mac?'⇧⌘S':'Ctrl+Shift+S'),'palette shows this platform\'s keys');
  await press('Escape','Escape',27);
  await until('!document.querySelector("#paletteLayer.open")');
  assert.equal(await evalJs('document.querySelector(".cmdk-keys").textContent'),mac?'⌘K':'CtrlK','search bar hint uses this platform\'s key');

  // Default app: Windows opens its Default apps page. A Mac has no such page, so the row reads
  // which app opens each type now and sets Folio itself (never the development Electron.app).
  await evalJs('window.__folio.settingsUI.open("files")');
  await until('!!document.getElementById("openDefaultApps")');
  if(mac){
    await until('!!document.getElementById("defaultAppsState")?.textContent');
    assert.equal(await evalJs('document.getElementById("openDefaultApps").textContent.trim()'),'设为默认');
    assert.match(await evalJs('document.getElementById("defaultAppsState").textContent'),/\.tex .*打开/,'the row says which app opens .tex now');
    await evalJs('document.getElementById("openDefaultApps").click()');
    await until('[...document.querySelectorAll(".toast")].some(t=>t.textContent.includes("开发版不能设为默认应用"))');
  } else {
    assert.equal(await evalJs('document.getElementById("openDefaultApps").textContent.trim()'),'打开系统设置');
  }
  await evalJs('window.__folio.settingsUI.close()');

  // Word export is its own sidebar panel: a card saying what the export will use, with one button.
  await evalJs('document.querySelector(".act-btn[data-panel=export]").click()');
  await until('!!document.querySelector(".export-card .export-go")');
  const exportCard=await evalJs('({title:document.querySelector(".export-card-title").textContent,facts:document.querySelectorAll(".export-fact").length,sub:document.querySelector(".export-card-sub").textContent})');
  assert.equal(exportCard.title,'Word 文档');
  assert.equal(exportCard.facts,3,'equations, build and pandoc');
  assert.match(exportCard.sub,/\.docx$/,'names the Word file it will write');
  await shot('.capture/export-panel.png');
  await evalJs('document.querySelector(".act-btn[data-panel=files]").click()');

  // Settings → About: the update row (a check is the user's click or the 12-hour timer, never this
  // test) and the switch for automatic checks, on by default.
  await evalJs('window.__folio.settingsUI.open("about")');
  await until('!!document.querySelector("#updateRow [data-update=check]")');
  assert.match(await evalJs('document.querySelector("#updateRow .setting-desc").textContent'),/当前版本 \d+\.\d+\.\d+/);
  assert.ok(await evalJs('!!document.querySelector(\'.update-card .switch[data-setting="general.autoUpdate"].on\')'),'automatic checks are on by default');
  await shot('.capture/settings-update.png');
  // The close button in the corner is the only way out: no footer button that just closes.
  assert.equal(await evalJs('document.querySelectorAll(".settings-modal .modal-foot button").length'),0,'settings footer has no close-only button');
  await evalJs('window.__folio.settingsUI.close()');
  await evalJs('window.__folio.dialogs.openAbout()');
  await until('!!document.querySelector("#modalLayer .modal .modal-close")');
  assert.equal(await evalJs('document.querySelector("#modalLayer .modal .modal-foot")'),null,'About has no footer close button');
  await evalJs('document.querySelector("#modalLayer .modal .modal-close").click()');
  await until('!document.querySelector("#modalLayer .modal")');

  // An idle window must not loop any animation: the hidden build progress bar once kept
  // sliding behind opacity 0 and held a CPU core about 15% busy. While busy it still moves,
  // unless the system asks for reduced motion (Windows CI does), when nothing animates at all.
  const reducedMotion=await evalJs('matchMedia("(prefers-reduced-motion: reduce)").matches');
  const endless='document.getAnimations().filter(a=>a.playState==="running"&&a.effect?.getComputedTiming().iterations===Infinity).map(a=>a.animationName||a.constructor.name)';
  assert.deepEqual(await evalJs(endless),[],'no endless animation while idle');
  await evalJs('window.__folio.preview.setBusy(true)');
  assert.deepEqual(await evalJs(endless),reducedMotion?[]:['progress-slide'],`build progress bar moves while busy (reduced motion: ${reducedMotion})`);
  await evalJs('window.__folio.preview.setBusy(false)');
  assert.deepEqual(await evalJs(endless),[],'progress bar stops when the build ends');
  await features(helpers);
  console.log('PASS environment completion/Enter undo and redo, Enter-only closing, pending undo, custom definitions/suggestions, existing end, footer PDF timestamp and removed status controls');
}
