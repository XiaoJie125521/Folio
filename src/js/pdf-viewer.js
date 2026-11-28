// PDF.js reads the original PDF; pixels are redrawn at each zoom, with a text layer.
import {ctx} from './ctx.js';
let library;
async function pdfLibrary(){
  if(!library)library=import(/* @vite-ignore */ new URL('pdfjs/pdf.mjs',document.baseURI).href).then(pdf=>{
    pdf.GlobalWorkerOptions.workerSrc=new URL('pdfjs/pdf.worker.mjs',document.baseURI).href;return pdf;
  });
  return library;
}
export async function openVectorPdf(view,file,options={}){
  const position=view.pdfIdentity===options.identity?view.capturePosition():null;
  const zoom=view.zoom;
  view.clear();view.zoom=position?zoom:1;
  view.pdfIdentity=options.identity||file;view.pdfFile=file;view.standalone=!!options.standalone;
  const token=view.renderToken;
  view.showPlaceholder('正在读取 PDF…');view.setBusy(true);
  try{
    const pdf=await pdfLibrary();if(token!==view.renderToken)return;
    const base=new URL('pdfjs/',document.baseURI).href;
    view.loadingTask=pdf.getDocument({url:ctx.api.assetUrl(file),cMapUrl:base+'cmaps/',cMapPacked:true,standardFontDataUrl:base+'standard_fonts/',wasmUrl:base+'wasm/',isEvalSupported:false,enableXfa:false});
    const documentPdf=await view.loadingTask.promise;
    if(token!==view.renderToken){await documentPdf.destroy();return;}
    view.pdfDocument=documentPdf;
    const fragment=document.createDocumentFragment();
    for(let index=1;index<=documentPdf.numPages;index++){
      const page=await documentPdf.getPage(index);if(token!==view.renderToken)return;
      const viewport=page.getViewport({scale:1});
      const el=document.createElement('div');el.className='pdf-page vector-page';
      el.dataset.page=index;el.dataset.widthPt=viewport.width;el.dataset.heightPt=viewport.height;
      el.style.aspectRatio=`${viewport.width} / ${viewport.height}`;
      const label=document.createElement('span');label.className='page-no';label.textContent=index;el.append(label);
      view.pages.push({index,widthPt:viewport.width,heightPt:viewport.height});view.pageEls.push(el);fragment.append(el);
    }
    view.stage.append(fragment);view.pageTotal.textContent=documentPdf.numPages;view.hidePlaceholder();
    view.relayout();view.restorePosition(position);
    view.pageObserver=new IntersectionObserver(entries=>{
      for(const entry of entries){
        const el=entry.target;el._visible=entry.isIntersecting;
        if(entry.isIntersecting)queuePaint(view,el,pdf,token);
        else releasePage(el);
      }
    },{root:view.stage,rootMargin:'700px 0px'});
    for(const el of view.pageEls)view.pageObserver.observe(el);
    // Pages keep their old pixels (stretched by CSS) until the redraw at the new size is ready.
    view.drawVector=()=>{for(const el of view.pageEls){if(el._visible)queuePaint(view,el,pdf,token);else releasePage(el);}};
    view.scheduleDetail=()=>scheduleDetail(view,token);
    if(!view._detailScroll){view._detailScroll=()=>view.scheduleDetail?.();view.stage.addEventListener('scroll',view._detailScroll,{passive:true});}
    view.updateDocumentStatus(options.standalone?'只读 PDF · '+file.split(/[\\/]/).pop():'当前编译 PDF',options.at);
    return true;
  }catch(error){
    if(token!==view.renderToken)return;
    view.showPlaceholder(error.name==='PasswordException'?'此 PDF 需要密码，请使用外部阅读器打开':'PDF 读取失败：'+error.message);
    ctx.emit('toast',{type:'error',title:'PDF 预览失败',body:error.message});return false;
  }finally{if(token===view.renderToken)view.setBusy(false);}
}
function releasePage(el){
  dropDetail(el);
  el._drawVersion=(el._drawVersion||0)+1;
  el._task?.cancel();el._task=null;el._textLayer?.cancel();el._textLayer=null;el._paintedWidth=0;el._box=null;
  for(const canvas of el.querySelectorAll('canvas')){canvas.width=0;canvas.height=0;}
  for(const child of el.querySelectorAll('.pdf-canvas-box,.textLayer,.pdf-link'))child.remove();
}
/** Drop a page's text layer and links (they are laid out for one size) but keep its pixels. */
function clearOverlays(el){
  el._textLayer?.cancel();el._textLayer=null;
  for(const child of el.querySelectorAll('.textLayer,.pdf-link'))child.remove();
}
function dropCanvas(canvas){canvas.width=0;canvas.height=0;canvas.remove();}

/*
 * Sharpness. A canvas looks sharp only when each of its pixels lands on exactly one screen pixel.
 * At a fractional device pixel ratio (90% UI scale on a Retina screen is 1.8) a page usually
 * starts part-way into a screen pixel, and the browser then resamples the whole canvas, which
 * softens every glyph. So the page's pixels live in a box snapped to whole screen pixels: the
 * box is a whole number of screen pixels in size, and it is nudged by under one pixel so that
 * its corner sits on a pixel boundary. The nudge is redone when scrolling stops. Its geometry
 * is kept in percentages of the page, so a pinch still stretches it with the page.
 */
const layoutWidth=el=>Math.round(parseFloat(el.style.width||el.getBoundingClientRect().width)*100)/100;
function deviceBox(el){
  const dpr=window.devicePixelRatio||1,rect=el.getBoundingClientRect();
  return {dpr,rect,x0:Math.round(rect.left*dpr),y0:Math.round(rect.top*dpr),w:Math.max(1,Math.round(rect.width*dpr)),h:Math.max(1,Math.round(rect.height*dpr))};
}
function placeBox(node,d){
  const {rect,dpr}=d,W=rect.width||1,H=rect.height||1,pct=(n,of)=>(n/of*100).toFixed(5)+'%';
  Object.assign(node.style,{left:pct(d.x0/dpr-rect.left,W),top:pct(d.y0/dpr-rect.top,H),width:pct(d.w/dpr,W),height:pct(d.h/dpr,H)});
}
/** After a scroll the page may sit at a new fraction of a pixel: move its box back onto the grid. */
function resnap(el){
  const box=el._box;if(!box||!box.node.isConnected)return;
  const d=deviceBox(el);
  if(d.w===box.w&&d.h===box.h)placeBox(box.node,d);
}

function queuePaint(view,el,pdf,token){
  view._paintQueue=(view._paintQueue||Promise.resolve()).catch(()=>{}).then(async()=>{
    if(token!==view.renderToken||!el.isConnected||!el._visible)return;
    // Mid-pinch, a page that already shows something waits for the gesture to end.
    if(view.pinching&&el.querySelector('canvas'))return;
    const width=layoutWidth(el);if(!width||el._paintedWidth===width)return;
    el._drawVersion=(el._drawVersion||0)+1;el._task?.cancel();el._task=null;el._paintedWidth=0;clearOverlays(el);
    const version=el._drawVersion;
    const current=()=>token===view.renderToken&&version===el._drawVersion&&el.isConnected;
    try{
      const page=await view.pdfDocument.getPage(Number(el.dataset.page));if(!current())return;
      const scale=width/Number(el.dataset.widthPt),viewport=page.getViewport({scale});
      const d=deviceBox(el);
      // One canvas pixel per screen pixel, up to 8 million pixels; past that the detail layer takes over.
      const fit=Math.min(1,Math.sqrt(8000000/(d.w*d.h)));
      const canvas=document.createElement('canvas');canvas.setAttribute('aria-label','第 '+el.dataset.page+' 页');
      canvas.width=Math.max(1,Math.round(d.w*fit));canvas.height=Math.max(1,Math.round(d.h*fit));
      const sx=canvas.width/viewport.width,sy=canvas.height/viewport.height;
      const task=el._task=page.render({canvasContext:canvas.getContext('2d',{alpha:false}),viewport,transform:[sx,0,0,sy,0,0],background:'white'});
      try{await task.promise;}catch(error){dropCanvas(canvas);throw error;}
      if(!current()){dropCanvas(canvas);return;}
      // The sharp detail canvas stays (stretched) until scheduleDetail redraws it for this size.
      const node=document.createElement('div');node.className='pdf-canvas-box';node.append(canvas);
      const old=el.querySelector('.pdf-canvas-box'),detail=old?.querySelector('.pdf-detail');
      if(detail)node.append(detail);
      if(old){for(const c of old.querySelectorAll('canvas'))dropCanvas(c);old.remove();}
      placeBox(node,deviceBox(el));el.prepend(node);
      el._box={node,w:d.w,h:d.h};el._baseRatio=d.dpr*fit;
      const text=document.createElement('div');text.className='textLayer';text.style.setProperty('--total-scale-factor',scale);el.append(text);
      const textLayer=el._textLayer=new pdf.TextLayer({textContentSource:page.streamTextContent(),container:text,viewport});
      await textLayer.render();if(!current())return;
      for(const annotation of await page.getAnnotations({intent:'display'})){
        if(!current())return;if(annotation.subtype!=='Link')continue;
        const rect=viewport.convertToViewportRectangle(annotation.rect),link=document.createElement('a');
        link.className='pdf-link';link.href='#';link.style.left=Math.min(rect[0],rect[2])+'px';link.style.top=Math.min(rect[1],rect[3])+'px';link.style.width=Math.abs(rect[2]-rect[0])+'px';link.style.height=Math.abs(rect[3]-rect[1])+'px';
        link.title=annotation.url||'跳转到引用位置';
        link.onclick=async event=>{event.preventDefault();event.stopPropagation();
          if(annotation.url){if(/^(https?:|mailto:)/i.test(annotation.url))await ctx.api.openExternal(annotation.url);}
          else if(annotation.dest){const dest=typeof annotation.dest==='string'?await view.pdfDocument.getDestination(annotation.dest):annotation.dest;if(!dest||!current())return;const index=typeof dest[0]==='number'?dest[0]:await view.pdfDocument.getPageIndex(dest[0]);view.scrollToPage(index+1);}
        };link.ondblclick=e=>e.stopPropagation();el.append(link);
      }
      if(current()){el._paintedWidth=width;el.dataset.rendered='true';view.onPagePainted?.(el);scheduleDetail(view,token);}
    }catch(error){if(current()&&error.name!=='RenderingCancelledException'&&error.name!=='AbortException'){el.dataset.error=error.message;view.updateDocumentStatus('页面渲染失败：'+error.message);}}
  });
}
/*
 * Sharp detail layer. A whole-page canvas is capped at 8 million pixels, so on a large zoom it holds
 * fewer pixels than the screen and the page goes soft. For such pages a second canvas covers only
 * the part in view (plus a margin) at one pixel per screen pixel, inside the page's snapped box.
 * It is placed in percentages of that box, so a zoom or pinch stretches it along with the page
 * until it is redrawn, a moment after scrolling or zooming stops.
 */
const DETAIL_PIXELS=16000000;
function scheduleDetail(view,token){
  clearTimeout(view._detailTimer);
  view._detailTimer=setTimeout(()=>{
    if(token!==view.renderToken||view.pinching)return;
    for(const el of view.pageEls)if(el._visible){resnap(el);queueDetail(view,el,token);}
  },140);
}
function dropDetail(el){
  el._detailVersion=(el._detailVersion||0)+1;
  el._detailTask?.cancel();el._detailTask=null;
  if(el._detail){dropCanvas(el._detail.canvas);el._detail=null;}
}
function queueDetail(view,el,token){
  view._paintQueue=(view._paintQueue||Promise.resolve()).catch(()=>{}).then(async()=>{
    if(token!==view.renderToken||!el.isConnected||!el._visible||view.pinching)return;
    // The page's own paint at this size schedules the detail again when it finishes.
    const width=el._paintedWidth,box=el._box;if(!width||width!==layoutWidth(el)||!box)return;
    if((el._baseRatio||0)>=(window.devicePixelRatio||1)*0.98){dropDetail(el);return;}
    const d=deviceBox(el);if(d.w!==box.w||d.h!==box.h)return;
    const sr=view.stage.getBoundingClientRect(),dpr=d.dpr;
    // The view, in screen pixels relative to the box's corner.
    const vis={x0:Math.max(0,Math.floor(sr.left*dpr)-d.x0),x1:Math.min(d.w,Math.ceil(sr.right*dpr)-d.x0),y0:Math.max(0,Math.floor(sr.top*dpr)-d.y0),y1:Math.min(d.h,Math.ceil(sr.bottom*dpr)-d.y0)};
    if(vis.x1<=vis.x0||vis.y1<=vis.y0){dropDetail(el);return;}
    const old=el._detail;
    if(old&&old.width===width&&old.x0<=vis.x0+1&&old.y0<=vis.y0+1&&old.x1>=vis.x1-1&&old.y1>=vis.y1-1)return;
    // A margin of a quarter view on each side keeps short scrolls sharp; shrink it to stay in budget.
    let mx=sr.width*dpr*0.25,my=sr.height*dpr*0.25,region;
    for(let i=0;i<4;i++){
      region={x0:Math.floor(Math.max(0,vis.x0-mx)),y0:Math.floor(Math.max(0,vis.y0-my)),x1:Math.ceil(Math.min(d.w,vis.x1+mx)),y1:Math.ceil(Math.min(d.h,vis.y1+my))};
      if((region.x1-region.x0)*(region.y1-region.y0)<=DETAIL_PIXELS)break;
      mx/=2;my/=2;
    }
    const rw=region.x1-region.x0,rh=region.y1-region.y0;
    const k=Math.min(1,Math.sqrt(DETAIL_PIXELS/(rw*rh)));
    el._detailTask?.cancel();
    const version=el._detailVersion=(el._detailVersion||0)+1;
    const current=()=>token===view.renderToken&&version===el._detailVersion&&el.isConnected&&el._paintedWidth===width&&el._box===box;
    try{
      const page=await view.pdfDocument.getPage(Number(el.dataset.page));if(!current())return;
      const viewport=page.getViewport({scale:width/Number(el.dataset.widthPt)});
      const sx=box.w/viewport.width*k,sy=box.h/viewport.height*k;
      const canvas=document.createElement('canvas');canvas.className='pdf-detail';canvas.setAttribute('aria-hidden','true');
      canvas.width=Math.max(1,Math.round(rw*k));canvas.height=Math.max(1,Math.round(rh*k));
      const task=el._detailTask=page.render({canvasContext:canvas.getContext('2d',{alpha:false}),viewport,transform:[sx,0,0,sy,-region.x0*k,-region.y0*k],background:'white'});
      try{await task.promise;}catch(error){dropCanvas(canvas);throw error;}
      el._detailTask=null;
      if(!current()){dropCanvas(canvas);return;}
      const pct=(n,of)=>(n/of*100).toFixed(5)+'%';
      Object.assign(canvas.style,{left:pct(region.x0,box.w),top:pct(region.y0,box.h),width:pct(rw,box.w),height:pct(rh,box.h)});
      if(old)dropCanvas(old.canvas);
      box.node.append(canvas);
      el._detail={canvas,width,...region};
    }catch(error){if(error?.name!=='RenderingCancelledException'&&error?.name!=='AbortException')console.warn('PDF detail render failed',error);}
  });
}

export function disposeVectorPdf(view){
  clearTimeout(view._detailTimer);view.scheduleDetail=null;
  view.pageObserver?.disconnect();view.pageObserver=null;
  for(const el of view.pageEls)releasePage(el);
  view.drawVector=null;view._paintQueue=Promise.resolve();
  const loading=view.loadingTask;view.loadingTask=null;view.pdfDocument=null;
  loading?.destroy().catch(()=>{});
}

const pdfThumbCache = new Map();
/** Render the first page of a PDF figure to a cached PNG data URL for hover previews. */
export async function renderPdfThumbnail(file, cacheKey = '') {
  const key = cacheKey || file;
  if (pdfThumbCache.has(key)) return pdfThumbCache.get(key);
  const pdf = await pdfLibrary();
  const base = new URL('pdfjs/', document.baseURI).href;
  const task = pdf.getDocument({
    url: ctx.api.assetUrl(file),
    cMapUrl: base + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: base + 'standard_fonts/',
    wasmUrl: base + 'wasm/',
    isEvalSupported: false,
    enableXfa: false
  });
  let doc = null;
  try {
    doc = await task.promise;
    const page = await doc.getPage(1);
    const baseVp = page.getViewport({ scale: 1 });
    const maxDim = 640;
    const scale = Math.min(2, maxDim / Math.max(baseVp.width || 1, baseVp.height || 1));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: 'white' }).promise;
    const url = canvas.toDataURL('image/png');
    canvas.width = 0;
    canvas.height = 0;
    if (pdfThumbCache.size > 60) pdfThumbCache.delete(pdfThumbCache.keys().next().value);
    pdfThumbCache.set(key, url);
    return url;
  } finally {
    await doc?.destroy().catch(() => {});
    await task?.destroy().catch(() => {});
  }
}

