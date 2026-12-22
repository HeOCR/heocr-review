import { pointingTools, watchKeyboard } from "./pointing";
import { frame, perspective, projectBox, rectification, validQuad, type LinePage, type Point, type Quad, type Revision } from "../../shared/complete-lines";
import { ApiFailure, get, post } from "../api";
import { h, mount } from "../dom";
import { lang } from "../i18n";
import type { ReviewScreen } from "./common";

const tr=(he:string,en:string)=>lang()==="he"?he:en;
export const linesTitle=(owner:boolean)=>owner?tr("השלמת שורות · פרטי","Complete lines · private"):tr("השלמת שורות","Complete the lines");
const dist=([a,b]:Point,[x,y]:Point)=>Math.hypot(a-x,b-y);
const btn=(label:string,run:()=>void)=>h("button",{class:"act",type:"button",onclick:run},label);

/** Use one bounded source raster per preview size for the lifetime of the page. */
function sample(image:HTMLImageElement,limit:number) {
  const s=Math.min(1,limit/Math.max(image.naturalWidth,image.naturalHeight));
  const src=h("canvas",{width:Math.max(1,Math.round(image.naturalWidth*s)),height:Math.max(1,Math.round(image.naturalHeight*s))});
  const from=src.getContext("2d")!;
  from.drawImage(image,0,0,src.width,src.height);
  return from.getImageData(0,0,src.width,src.height);
}

function rectify(canvas:HTMLCanvasElement,src:ImageData,page:LinePage,data:Revision,limit:number,showDone:boolean,overlay=true) {
  const transform=rectification(data.corners);
  const {width,height}=transform;
  const scale=Math.min(1,limit/Math.max(width,height));
  canvas.width=Math.max(1,Math.round(width*scale));
  canvas.height=Math.max(1,Math.round(height*scale));
  const ctx=canvas.getContext("2d")!;
  const out=ctx.createImageData(canvas.width,canvas.height),map=perspective(data.corners);
  const pixels=src.data;
  for(let y=0;y<canvas.height;y++)for(let x=0;x<canvas.width;x++){
    const [px,py]=map((x+.5)/canvas.width,(y+.5)/canvas.height);
    const sx=Math.max(0,Math.min(src.width-1,Math.floor(px*src.width/page.width)));
    const sy=Math.max(0,Math.min(src.height-1,Math.floor(py*src.height/page.height)));
    const i=(sy*src.width+sx)*4,j=(y*canvas.width+x)*4;
    out.data[j]=pixels[i]!;out.data[j+1]=pixels[i+1]!;out.data[j+2]=pixels[i+2]!;out.data[j+3]=255;
  }
  ctx.putImageData(out,0,0);
  if(!overlay)return;
  const draw=(box:Quad,accepted:boolean,dashed=false)=>{
    const points=projectBox(transform,box);
    if(!points)return;
    ctx.beginPath();
    for(const [x,y] of points)ctx.lineTo(x*canvas.width/width,y*canvas.height/height);
    ctx.closePath();
    ctx.setLineDash(dashed?[6,4]:[]);
    ctx.strokeStyle=accepted?"#087f5b":"#0257ce";
    ctx.lineWidth=limit>500?2:1.5;
    ctx.stroke();
  };
  if(showDone)for(const box of page.hints?.done??[])draw(box,true);
  for(const line of data.lines) {
    const source=line.source===null?undefined:page.hints?.sources[line.source];
    draw(line.box,false,source==="projection"||source==="proposal");
  }
}

export function completeLinesView(owner:boolean,signedOut:()=>void):ReviewScreen {
  const root=h("section",{class:"line-completion"});
  const api="/api/complete-lines/"+(owner?"owner":"public");
  const home=()=>h("a",{href:"#tasks"},tr("לכל המשימות","All tasks"));
  const heading=h("h1",{},linesTitle(owner));
  let active=true,cleanup=()=>{};
  async function load(after?:string) {
    cleanup();
    mount(root,heading,h("p",{role:"status"},tr("טוענים עמוד…","Loading page…")));
    try {
      const {page}=await get<{page:LinePage|null}>(api+"/next"+(after?"?after="+after:""));
      if (!active) return;
      if (!page) return mount(root,heading,h("p",{},tr("אין כרגע עמודים נוספים.","No more pages right now.")),home());
      if (page.hints?.recapture) {
        return mount(root,heading,h("p",{role:"status"},tr(
          "הצילום מטושטש מדי. יש לצלם מחדש. אין להקליד מהשערה.",
          "This page needs a clearer photo. Skip it without guessing the text.")),
          btn(tr("דילוג","Skip"),()=>void load(page.id)),home());
      }
      const image=new Image();
      image.src=api+"/"+page.id+"/image";
      await image.decode();
      if (!active) return;
      if (image.naturalWidth!==page.width || image.naturalHeight!==page.height) throw new Error("image mismatch");
      cleanup=editor(root,heading,page,image,async revision=>{
        await post(api+"/"+page.id+"/answer",page.hints?{...revision,countConfirmed:true}:revision);
        if (active) await load();
      },()=>void load(page.id));
    } catch(error) {
      if (!active) return;
      if (error instanceof ApiFailure && error.status===401) return signedOut();
      mount(root,heading,h("p",{role:"alert"},tr("העמוד לא זמין.","Page unavailable.")),
        btn(tr("ניסיון נוסף","Retry"),()=>void load()),home());
    }
  }
  void load();
  return {el:root,dispose(){active=false;cleanup();}};
}

function editor(root:HTMLElement,heading:HTMLElement,page:LinePage,image:HTMLImageElement,
  submit:(r:Revision)=>Promise<void>,skip:()=>void) {
  let w=page.width,hgt=page.height;
  let applied:ReturnType<typeof rectification>|null=null;
  let inverse:ReturnType<typeof perspective>|null=null;
  function onScreen(box:Quad) {
    return applied?projectBox(applied,box):box;
  }
  function toSource(box:Quad) {
    const map=inverse;
    const q=map?box.map(([x,y])=>map(x/w,y/hgt)) as Quad:box;
    return validQuad(q,page.width,page.height)?q:null;
  }
  let data:Revision={corners:page.corners,lines:page.lines};
  let mode:"edit"|"draw"|"corners"|"pan"="edit",selected=data.lines.length?0:-1,zoom=1;
  const history:Revision[]=[];
  const stage=h("div",{class:"lc-stage",dir:"ltr"});
  if(page.width>3*page.height)stage.classList.add("lc-strip");
  stage.style.setProperty("--lc-aspect",String(page.width/page.height));
  const viewport=h("div",{class:"lc-scroll",dir:"ltr"},stage);
  const canvas=h("canvas",{"aria-label":tr("עמוד עם מסגרות שורה","Page with line outlines")});
  const ctx=canvas.getContext("2d")!;
  const full=h("canvas",{"aria-label":tr("תצוגה מיושרת","Rectified preview")});
  const mini=h("canvas",{"aria-label":tr("יישור בזמן אמת","Live deskew preview")});
  const live=h("div",{class:"lc-live"},h("strong",{},tr("תצוגה חיה","Live preview")),mini);
  const knobs=frame(w,hgt).map((_,i)=>{
    const labels=[tr("שמאל למעלה","Top left"),tr("ימין למעלה","Top right"),
      tr("ימין למטה","Bottom right"),tr("שמאל למטה","Bottom left")];
    const knob=h("button",{type:"button",class:"lc-knob","aria-label":labels[i]});
    knob.onkeydown=e=>{
      const dx=Number(e.key==="ArrowRight")-Number(e.key==="ArrowLeft");
      const dy=Number(e.key==="ArrowDown")-Number(e.key==="ArrowUp");
      if(!dx&&!dy)return;
      e.preventDefault();
      const step=e.shiftKey?10:1,q=data.corners.slice() as Quad;
      const [x,y]=q[i]!;
      q[i]=[x+dx*step,y+dy*step];
      if(validQuad(q,w,hgt)){remember();data.corners=q;paint();}
    };
    return knob;
  });
  let smallPixels:ImageData|undefined,fullPixels:ImageData|undefined,animation=0;
  const panel=h("div",{class:"lc-panel"});
  const list=h("div",{class:"lc-list"});
  const status=h("p",{role:"status",class:"lc-status"});
  const help=h("p",{class:"lc-help"});
  const field=h("textarea",{rows:2,dir:"rtl",lang:"he","aria-label":tr("טקסט השורה","Line text"),maxlength:2000});
  const index=h("strong");
  const remove=btn(tr("מחיקת שורה","Remove line"),()=>{
    if (selected<0) return;
    remember();data.lines.splice(selected,1);selected=Math.min(selected,data.lines.length-1);refresh();
  });
  const edit=btn(tr("עריכה","Edit"),()=>setMode("edit"));
  const draw=btn(tr("הוספת שורה","Add line"),()=>setMode("draw"));
  const corners=btn(tr("יישור ותצוגה","Deskew preview"),()=>setMode("corners"));
  const apply=btn(tr("החל יישור","Apply deskew"),()=>{
    warp();setMode("edit");viewport.scrollTo(0,0);
  });
  corners.classList.add("lc-deskew");
  apply.classList.add("primary");
  function warp(){
    applied=rectification(data.corners);
    inverse=perspective(data.corners);
    w=applied.width;hgt=applied.height;
    rectify(full,fullPixels??=sample(image,2600),page,data,2400,false,false);
    canvas.setAttribute("aria-label",tr("תצוגה מיושרת","Rectified preview"));
  }
  const undo=btn(tr("ביטול שינוי","Undo"),()=>{
    const prev=history.pop();if (!prev) return;
    const rewarp=applied && prev.corners!==data.corners;
    verified.checked=false;data=prev;selected=Math.min(selected,data.lines.length-1);
    if(rewarp)warp();
    setMode(mode==="corners"?"corners":"edit");
  });
  const save=btn(tr("שמירה והמשך","Save and continue"),()=>void finish());
  save.classList.add("primary");
  const reset=btn(tr("איפוס פינות","Reset corners"),()=>{remember();data.corners=frame(w,hgt);setMode("corners");});
  const skipPage=btn(tr("דילוג","Skip"),()=>{
    if (!history.length || confirm(tr("לדלג ולוותר על השינויים?","Discard changes and skip?"))) skip();
  });
  const pan=btn(tr("הזזה","Pan"),()=>setMode("pan"));
  let captions=false;
  const textOverlay=btn(tr("טקסט על הדף","Overlay text"),()=>{
    captions=!captions;textOverlay.setAttribute("aria-pressed",String(captions));paint();
  });
  const zoomIn=btn(tr("הגדלה +","Zoom +"),()=>resize(1.5));
  const zoomOut=btn(tr("הקטנה −","Zoom −"),()=>resize(1/1.5));
  const controls=h("div",{class:"lc-bar"},corners,apply,reset,edit,draw,pan,undo,textOverlay,zoomIn,zoomOut);
  let showDone=true;
  let acceptedToggle:HTMLButtonElement|undefined;
  if(page.hints?.done?.length) {
    const toggle=btn(tr("שורות שאושרו","Accepted lines"),()=>{
      showDone=!showDone;toggle.setAttribute("aria-pressed",String(showDone));paint();
    });
    acceptedToggle=toggle;toggle.setAttribute("aria-pressed","true");controls.append(toggle);
  }
  function rotateLine(degrees:number) {
    const line=data.lines[selected];
    if(!line)return;
    const q=onScreen(line.box);
    if(!q)return;
    const cx=q.reduce((n,p)=>n+p[0]/4,0),cy=q.reduce((n,p)=>n+p[1]/4,0);
    const a=degrees*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
    const rotated=q.map(([x,y])=>[cx+(x-cx)*c-(y-cy)*s,cy+(x-cx)*s+(y-cy)*c]) as Quad;
    const result=toSource(rotated);
    if(!result) {
      status.textContent=tr("הסיבוב חורג מהצילום. הזיזו את המסגרת פנימה.","Move the box inward to rotate it within the capture.");
      return;
    }
    remember();line.box=result;paint();
  }
  const rotation=h("div",{class:"lc-bar lc-rotation"},
    btn(tr("סיבוב שמאלה 1°","Rotate left 1°"),()=>rotateLine(-1)),
    btn(tr("סיבוב ימינה 1°","Rotate right 1°"),()=>rotateLine(1)));
  const input=h("div",{class:"lc-input"},index,field,pointingTools(field),rotation,remove);
  const verified=h("input",{type:"checkbox"});
  const count=h("p",{class:"lc-help"});
  const confirmCount=h("label",{class:"check"},verified," ",tr(
    "בדקתי את ההצעות ואת מספר השורות הנראות בצילום.",
    "I checked the suggestions and the number of lines visible in this image."));
  // Complete-page packages: the texts writers were asked to copy where we found no box yet.
  const missingTexts=page.hints?.missing??[];
  const missing=missingTexts.length?h("div",{class:"lc-missing"},
    h("p",{class:"lc-help"},tr(
      "שורות שעוד חסרות: סמנו מסגרת סביב כל אחת (״הוספת שורה״) ולחצו על הטקסט שלה. זה הטקסט שהכותב התבקש להעתיק, אז תקנו לפי מה שכתוב בפועל.",
      "Lines still missing: draw a box around each one (Add line), then tap its text. This is what the writer was asked to copy, so correct it to what is actually written.")),
    ...missingTexts.map(text=>{
      const use=h("button",{class:"act",type:"button",dir:"rtl",lang:"he"},text);
      use.addEventListener("click",()=>{
        const line=data.lines[selected];
        // Only a line just drawn, or one still without text: never overwrite a box we already had.
        if(!line || (line.source!==null && line.text.trim())) {
          status.textContent=tr("סמנו קודם מסגרת חדשה לשורה (״הוספת שורה״).","Draw a new box for the line first (Add line).");return;
        }
        field.value=text;field.dispatchEvent(new Event("input"));field.focus();use.setAttribute("aria-pressed","true");
      });
      return use;
    })):null;
  mount(panel,input,...(missing?[missing]:[]),list);
  mount(root,heading,controls,help,...(page.hints?[count]:[]),h("div",{class:"lc-work"},viewport,live,panel),...(page.hints?[confirmCount]:[]),status,h("div",{class:"lc-bar"},save,skipPage));
  let drag:{start:Point;box:Quad;handle:number;pointer:number;prior:Revision}|null=null;
  let pending:Quad|null=null;
  let typing=false,dirty=false;
  function snapshot():Revision {
    return {corners:data.corners,lines:data.lines.map(line=>({...line}))};
  }
  function remember(before=snapshot()) {
    verified.checked=false;
    history.push(before);if (history.length>30) history.shift();undo.disabled=false;status.textContent="";
  }
  field.addEventListener("input",()=>{
    if (!typing) { remember();typing=true; }
    data.lines[selected]!.text=field.value;
    list.children[selected]!.textContent=label(selected);
    if(captions)paint();
  });
  field.addEventListener("blur",()=>{typing=false;});
  function source(i:number) {
    const n=data.lines[i]!.source;
    return n===null?"added":page.hints?.sources[n]??"extracted";
  }
  function label(i:number) {
    const original=data.lines[i]!.source;
    const reason=original===null?undefined:page.hints?.reasons?.[original];
    const type=source(i);
    const mark=type==="proposal"?tr("הצעה · ","Suggestion · "):type==="projection"?
      tr("מצילום אחר · ","Other capture · "):type==="added"?tr("חדש · ","New · "):"";
    const hint=reason==="edge_clip"?tr("בדיקת קצוות · ","Check edges · "):
      reason==="ref_order_unresolved"?tr("סדר קריאה · ","Reading order · "):
      reason==="off_capture"?tr("צילום חלקי · ","Partial line · "):mark;
    return (i+1)+" · "+hint+(data.lines[i]!.text||tr("ללא טקסט","No text"));
  }
  function resize(factor:number) {
    zoom=Math.max(1,Math.min(5,zoom*factor));stage.style.width=(zoom*100)+"%";paint();
  }
  function setMode(next:typeof mode) {
    mode=next;drag=null;pending=null;
    cancelAnimationFrame(animation);
    live.hidden=next!=="corners";
    stage.classList.toggle("lc-corners",next==="corners");
    if(next==="corners"){
      applied=null;inverse=null;w=page.width;hgt=page.height;
      canvas.setAttribute("aria-label",tr("התאמת ארבע פינות העמוד","Adjust four page corners"));
      zoom=1;stage.style.width="100%";viewport.scrollTo(0,0);
      stage.replaceChildren(canvas,...knobs);
    } else stage.replaceChildren(canvas);
    refresh();
  }
  function refresh() {
    for (const [i,b] of [edit,draw,corners,pan].entries())
      b.setAttribute("aria-pressed",String(mode===["edit","draw","corners","pan"][i]));
    const adjusting=mode==="corners";
    for(const el of [edit,draw,pan,corners,zoomIn,zoomOut,textOverlay,save,confirmCount,count])el.hidden=adjusting;
    if(acceptedToggle)acceptedToggle.hidden=adjusting;
    apply.hidden=!adjusting;
    rotation.hidden=mode!=="edit" || selected<0;
    help.textContent=mode==="pan"?tr("גררו כדי לעבור בין חלקי הדף.","Drag to move around the page."):mode==="draw"?tr("גררו מסגרת סביב שורה חסרה והקלידו את הטקסט.","Drag a box around a missing line and type its text."):
      mode==="corners"?tr("גררו את ארבע הפינות לשולי הדף ולחצו על ״החל יישור״.","Drag the four handles to the page edges, then choose Apply deskew."):
      tr("בחרו שורה וסובבו אותה בעזרת כפתורי הסיבוב. גררו כל פינה בנפרד להתאמת המסגרת.","Select a line to rotate it. Drag the outline to move it or each corner to reshape it.");
    if(page.hints) {
      const n=page.hints.expected;
      const done=page.hints.done;
      const outside=page.hints.outside??0;
      // Whole-page tasks with lines already in training: no dashed suggestions, only green boxes to leave alone.
      const suggested=page.hints.sources.some(s=>s!=="extracted");
      count.textContent=done && !suggested?tr(
        "צפי של עוד "+n+" שורות. "+done.length+" שורות שכבר במאגר האימון מסומנות בירוק: אל תסמנו אותן שוב.",
        "Expected "+n+" more lines. "+done.length+" lines already in training have green outlines: don't mark them again."
      )+(outside?tr(" מחוץ לצילום "+outside+" שורות נוספות."," Another "+outside+" lines fall outside the photo."):""):
        done?tr(
        "לבדיקה "+n+" שורות מקווקוות. בירוק "+done.length+" שורות שכבר אושרו. בדקו את שני קצות השורה. הסירו שורה שאינה קריאה במלואה.",
        "Review "+n+" dashed lines. "+done.length+" accepted lines have solid green outlines. Check both ends. Remove any line you cannot read in full."
      )+(outside?tr(" מחוץ לצילום "+outside+" שורות נוספות."," Another "+outside+" lines fall outside the photo."):""):
        tr("צפי של "+n+" שורות. סמנו רק את מה שנראה בתמונה. הצעות מסומנות בקו מקווקו.",
        "Expected "+n+" lines. Mark only what is visible. Dashed outlines are suggestions.");
    }
    undo.disabled=!history.length;reset.hidden=mode!=="corners";input.hidden=selected<0 || mode!=="edit";
    panel.hidden=adjusting;
    index.textContent=tr("שורה ","Line ")+(selected+1)+" / "+data.lines.length;
    field.value=data.lines[selected]?.text??"";typing=false;
    list.replaceChildren(...data.lines.map((_,i)=>{
      const b=btn(label(i),()=>{
        selected=i;setMode("edit");
        const q=onScreen(data.lines[i]!.box);if(!q)return;
        viewport.scrollTop=(q[0][1]+q[2][1])/2*canvas.clientHeight/hgt-viewport.clientHeight/2;
        viewport.scrollLeft=(q[0][0]+q[2][0])/2*canvas.clientWidth/w-viewport.clientWidth/2;
        field.focus({preventScroll:true});
      });
      b.setAttribute("aria-pressed",String(i===selected));b.dir="auto";return b;
    }));
    const item=list.children[selected] as HTMLElement|undefined;
    if (item) list.scrollTop=item.offsetTop-list.offsetTop-list.clientHeight/2;
    canvas.style.touchAction=mode==="pan"?"pan-x pan-y":"none";
    paint();
  }
  function trace(q:Quad) {
    ctx.beginPath();for (const [x,y] of q) ctx.lineTo(x,y);ctx.closePath();
  }
  function paint() {
    if (!canvas.clientWidth) return;
    const ratio=w/canvas.clientWidth;
    const pixels=Math.max(1,Math.min(3200,Math.floor(4600*w/hgt),Math.round(canvas.clientWidth*Math.max(2,devicePixelRatio))));
    canvas.width=pixels;canvas.height=Math.max(1,Math.round(pixels*hgt/w));
    ctx.scale(canvas.width/w,canvas.height/hgt);ctx.drawImage(applied?full:image,0,0,w,hgt);
    const outline=(q:Quad,chosen:boolean,n?:number)=>{
      const suggested=n!==undefined && ["proposal","projection"].includes(source(n-1));
      ctx.setLineDash(suggested?[6*ratio,4*ratio]:[]);
      trace(q);ctx.lineWidth=(chosen?2.5:1.4)*ratio;
      ctx.strokeStyle=chosen?"#b53800":"#0257ce";ctx.fillStyle=chosen?"#ff960024":"#2783ff10";ctx.fill();ctx.stroke();ctx.setLineDash([]);
      if (n!==undefined && !captions) {
        const x=Math.min(w-24*ratio,q[0][0]),y=Math.max(0,q[0][1]-7*ratio);
        ctx.fillStyle=ctx.strokeStyle;ctx.fillRect(x,y,23*ratio,15*ratio);
        ctx.fillStyle="white";ctx.font="bold "+11*ratio+"px sans-serif";ctx.fillText(String(n),x+2*ratio,y+12*ratio);
      }
      if (chosen) for (const [x,y] of q) {
        ctx.beginPath();ctx.arc(x,y,7*ratio,0,Math.PI*2);ctx.fillStyle="white";ctx.fill();ctx.stroke();
      }
    };
    if (mode==="corners") {
      trace(data.corners);
      ctx.strokeStyle="#0257ce";ctx.lineWidth=2*ratio;ctx.stroke();
      ctx.rect(0,0,w,hgt);ctx.fillStyle="#10204060";ctx.fill("evenodd");
      data.corners.forEach(([x,y],i)=>{
        knobs[i]!.style.left=x/w*100+"%";knobs[i]!.style.top=y/hgt*100+"%";
      });
      cancelAnimationFrame(animation);
      animation=requestAnimationFrame(()=>rectify(mini,smallPixels??=sample(image,800),page,data,420,showDone));
      return;
    }
    if (showDone && page.hints?.done) {
      ctx.lineWidth=ratio;ctx.strokeStyle="#087f5bb0";
      for (const box of page.hints.done) {const q=onScreen(box);if(q){trace(q);ctx.stroke();}}
    }
    const boxes=data.lines.map(line=>onScreen(line.box));
    boxes.forEach((box,i)=>{if(box && i!==selected) outline(box,false,i+1);});
    const chosen=boxes[selected];
    if(chosen)outline(chosen,mode==="edit",selected+1);
    if(pending)outline(pending,true);
    if(captions)for(const [i,{text}] of data.lines.entries()) {
      const box=boxes[i];if(!box)continue;
      const left=Math.min(...box.map(p=>p[0])),top=Math.min(...box.map(p=>p[1]));
      const width=Math.max(...box.map(p=>p[0]))-left;
      const size=Math.min(17*ratio,Math.max(10*ratio,(box[3][1]-top)*.8));
      ctx.save();ctx.fillStyle="#fffffff0";ctx.fillRect(left,top,width,size*1.2);
      ctx.font=size+"px sans-serif";ctx.direction="rtl";ctx.textAlign="right";ctx.fillStyle="#102040";
      ctx.fillText(text,left+width,top+size,width);ctx.restore();
    }
  }
  function point(e:PointerEvent):Point {
    const r=canvas.getBoundingClientRect();
    const x=(e.clientX-r.left)*w/r.width,y=(e.clientY-r.top)*hgt/r.height;
    // A short crop has grips outside the image. Measure the whole drag
    // from the touch point, then clamp only the resulting corner.
    return mode==="corners"?[x,y]:[Math.max(0,Math.min(w,x)),Math.max(0,Math.min(hgt,y))];
  }
  stage.onpointerdown=e=>{
    if (mode==="pan" || drag || !e.isPrimary || e.button!==0) return;
    const p=point(e);
    const activeLine=data.lines[selected];
    let q=mode==="corners"?data.corners:activeLine?onScreen(activeLine.box):null;
    let handle=-1;
    if (q && mode!=="draw") {
      const near=q.map(v=>dist(v,p));const min=Math.min(...near);
      const knob=knobs.indexOf(e.target as HTMLButtonElement);
      if(knob>=0)handle=knob;
      else if(min<22*w/canvas.clientWidth) handle=near.indexOf(min);
    }
    if(mode==="edit" && handle<0) {
      const i=data.lines.findIndex(l=>{const box=onScreen(l.box);if(!box)return false;trace(box);return ctx.isPointInPath(p[0]*canvas.width/w,p[1]*canvas.height/hgt);});
      if(i<0)return;
      selected=i;q=onScreen(data.lines[i]!.box);refresh();
    }
    if(mode==="corners" && handle<0)return;
    stage.setPointerCapture(e.pointerId);
    drag={pointer:e.pointerId,start:p,box:q??frame(w,hgt),handle,prior:snapshot()};dirty=false;
  };
  stage.onpointermove=e=>{
    if (!drag || e.pointerId!==drag.pointer)return;
    const [x,y]=point(e),[a,b]=drag.start;
    if(!dirty && Math.hypot(x-a,y-b)<2*w/canvas.clientWidth)return;
    if(mode==="draw") {
      pending=[[Math.min(x,a),Math.min(y,b)],[Math.max(x,a),Math.min(y,b)],[Math.max(x,a),Math.max(y,b)],[Math.min(x,a),Math.max(y,b)]];
    } else {
      const shift=drag.handle<0;
      const q=drag.box.map(([u,v],i)=>shift?[u+x-a,v+y-b]:drag!.handle===i?
        [Math.max(0,Math.min(w,u+x-a)),Math.max(0,Math.min(hgt,v+y-b))]:[u,v]) as Quad;
      if(!validQuad(q,w,hgt))return;
      if(mode==="corners")data.corners=q;
      else {
        const result=toSource(q);if(!result)return;
        data.lines[selected]!.box=result;
      }
    }
    dirty=true;paint();
  };
  stage.onpointercancel=()=>{if(drag)data=drag.prior;drag=null;pending=null;paint();};
  stage.onpointerup=e=>{
    if(!drag || e.pointerId!==drag.pointer)return;
    const prior=drag.prior;drag=null;
    if(mode==="draw"){
      const added=pending && validQuad(pending,w,hgt)?toSource(pending):null;
      if(!added || data.lines.length>=500){
        status.textContent=data.lines.length>=500 ? tr("המגבלה היא 500 שורות לעמוד.","A page can contain up to 500 lines.")
          : tr("גררו מלבן סביב השורה.","Drag a rectangle around the line.");
        pending=null;paint();return;
      }
      data.lines.push({source:null,box:added,text:""});selected=data.lines.length-1;
      remember(prior);setMode("edit");field.focus();
    } else if(dirty)remember(prior);
  };
  async function finish(){
    if(save.disabled || mode==="corners")return;
    const invalid=data.lines.findIndex(l=>!l.text.trim());
    if (!data.lines.length || invalid>=0) {
      selected=invalid;setMode("edit");status.textContent=tr("הוסיפו טקסט לכל שורה.","Enter text for every line.");
      if(invalid>=0)field.focus();return;
    }
    if(page.hints && !verified.checked) {
      status.textContent=tr("אשרו את מספר השורות לפני השמירה.","Confirm the visible line count before saving.");
      verified.focus();return;
    }
    save.disabled=true;root.inert=true;
    try {await submit(data);}
    catch(error) {
      // Another try cannot help when the page was already saved or closed.
      status.textContent=error instanceof ApiFailure && (error.status===404 || error.status===409)
        ?tr("העמוד כבר נשמר או נסגר. לחצו על ״דילוג״ כדי להמשיך.","This page was already saved or closed. Choose Skip to continue.")
        :tr("השמירה נכשלה. נסו שוב.","Could not save. Please retry.");
    }
    finally {save.disabled=false;root.inert=false;}
  }
  // Keep panning separate from precise editing on touch screens.
  let hand:{x:number;y:number;left:number;top:number}|undefined;
  canvas.addEventListener("pointerdown",e=>{
    if(mode!=="pan" || e.pointerType!=="mouse")return;
    canvas.setPointerCapture(e.pointerId);
    hand={x:e.clientX,y:e.clientY,left:viewport.scrollLeft,top:viewport.scrollTop};
  });
  canvas.addEventListener("pointermove",e=>{
    if(!hand)return;
    viewport.scrollTo(hand.left+hand.x-e.clientX,hand.top+hand.y-e.clientY);
  });
  canvas.addEventListener("lostpointercapture",()=>{hand=undefined;});
  const unwatch=watchKeyboard(root);
  const observer=new ResizeObserver(paint);observer.observe(stage);
  setMode("edit");
  return ()=>{unwatch();observer.disconnect();cancelAnimationFrame(animation);};
}
