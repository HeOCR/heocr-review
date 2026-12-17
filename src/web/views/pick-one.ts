import { marked, PICK_NOTE_MAX, type PickChoice, type PickItem } from "../../shared/pick-one";
import { ApiFailure, get, post } from "../api";
import { h, mount } from "../dom";
import { lang } from "../i18n";
import type { ReviewScreen } from "./common";

const tr=(he:string,en:string)=>lang()==="he"?he:en;
const n=(x:number)=>x.toLocaleString("en-US");
export const pickTitle=()=>tr("בחירת קריאה · פרטי","Pick the reading · private");
const btn=(label:string,run:()=>void,cls="act")=>h("button",{class:cls,type:"button",onclick:run},label);

/** One reading with the characters that differ from the other reading highlighted. */
function reading(label:string,text:string,spans:Array<[number,number]>,choice:PickChoice,key:string) {
  return h("div",{class:"po-reading","data-choice":choice},
    h("span",{class:"po-label",dir:"ltr"},key+" · "+label),
    h("p",{class:"po-text",dir:"rtl",lang:"he"},...marked(text,spans).map(part=>part.diff?h("mark",{},part.text):part.text)));
}

/** Owner-only: look at the crop and pick A, Gemini or neither. One slice at a time, no typing except an optional note. */
export function pickOneView(round:string,signedOut:()=>void):ReviewScreen {
  const root=h("section",{class:"pick-one"});
  const api="/api/pick-one/"+round;
  const heading=h("h1",{},pickTitle());
  const home=()=>h("a",{href:"#tasks"},tr("לכל המשימות","All tasks"));
  const history:string[]=[];
  let active=true,busy=false,slice:number|null=null,onKey:((e:KeyboardEvent)=>void)|null=null;
  const unbind=()=>{ if(onKey) document.removeEventListener("keydown",onKey); onKey=null; };

  function failed(error:unknown,retry:()=>void) {
    if(!active) return;
    if(error instanceof ApiFailure && error.status===401) return signedOut();
    mount(root,heading,h("p",{role:"alert"},tr("השורה לא זמינה.","Line unavailable.")),btn(tr("ניסיון נוסף","Retry"),retry),home());
  }

  async function load(path:string,back=false) {
    unbind();
    mount(root,heading,h("p",{role:"status"},tr("טוענים שורה…","Loading line…")));
    try {
      const {item}=await get<{item:PickItem|null}>(api+path);
      if(!active) return;
      if(!item) return mount(root,heading,h("p",{},tr("כל השורות הושלמו.","All lines are done.")),home());
      // Announce a finished slice once, when the queue first moves past it (not after Back).
      if(!back && slice!==null && item.slice>slice && !item.answer) {
        const finished=slice;
        slice=item.slice;
        return mount(root,heading,h("p",{role:"status"},tr(`חלק ${finished+1} הושלם.`,`Slice ${finished+1} is done.`)),
          btn(tr("להמשיך לחלק הבא","Continue to the next slice"),()=>show(item)),home());
      }
      slice=Math.max(slice??item.slice,item.slice);
      show(item);
    } catch(error) { failed(error,()=>void load(path,back)); }
  }

  function show(item:PickItem) {
    const crop=h("img",{class:"po-crop",alt:tr("השורה בסריקה","The line in the scan"),src:api+"/"+encodeURIComponent(item.id)+"/crop"});
    const aSpans=item.diff.map(([,s,e])=>[s,e] as [number,number]);
    const gSpans=item.diff.map(([,,,s,e])=>[s,e] as [number,number]);
    const note=h("textarea",{class:"po-note",rows:2,maxLength:PICK_NOTE_MAX,dir:"auto",
      placeholder:tr("הערה (לא חובה)","Note (optional)")}) as HTMLTextAreaElement;
    note.value=item.answer?.note??"";
    const status=h("p",{class:"po-status",role:"status"});
    const choose=async(choice:PickChoice)=>{
      if(busy) return;
      busy=true; status.textContent="";
      try {
        await post(api+"/"+encodeURIComponent(item.id)+"/answer",{choice,note:note.value});
        history.push(item.id);
        if(active) await load("/next");
      } catch(error) {
        if(error instanceof ApiFailure && error.status===401) return signedOut();
        status.textContent=tr("השמירה נכשלה. אפשר לנסות שוב.","Not saved. Try again.");
      } finally { busy=false; }
    };
    const choices:Array<[PickChoice,string,string]>=[["A","A","1"],["Gemini","Gemini","2"],["neither",tr("אף אחת","Neither"),"3"]];
    const buttons=h("div",{class:"po-choices"},...choices.map(([c,label,key])=>{
      const b=btn(key+" · "+label,()=>void choose(c),"act po-choice");
      if(item.answer?.choice===c) b.classList.add("po-saved");
      return b;
    }));
    const progress=h("p",{class:"po-progress"},
      tr(`חלק ${item.slice+1} מתוך ${item.slices}`,`Slice ${item.slice+1} of ${item.slices}`)+" · "+
      tr(`${n(item.sliceDone)} / ${n(item.sliceTotal)} בחלק`,`${n(item.sliceDone)} / ${n(item.sliceTotal)} in this slice`)+" · "+
      tr(`${n(item.done)} / ${n(item.total)} בסך הכול`,`${n(item.done)} / ${n(item.total)} overall`));
    const meter=h("progress",{class:"po-meter",max:item.sliceTotal,value:item.sliceDone});
    const back=history.length?btn(tr("חזרה","Back"),()=>void load("/"+encodeURIComponent(history.pop()!),true),"act po-back"):null;
    const saved=item.answer?h("p",{class:"po-saved-note"},tr("יש תשובה שמורה. בחירה חדשה תחליף אותה.","Saved answer shown. A new choice replaces it.")):null;
    const meta=h("p",{class:"po-meta",dir:"ltr"},item.id+" · "+item.type);
    mount(root,heading,progress,meter,h("div",{class:"po-crop-wrap"},crop),
      reading("A",item.a,aSpans,"A","1"),reading("Gemini",item.gemini,gSpans,"Gemini","2"),
      buttons,note,status,...(saved?[saved]:[]),h("div",{class:"po-foot"},back,meta),home());
    onKey=e=>{
      if(e.target===note || e.altKey || e.ctrlKey || e.metaKey) return;
      const pick=choices.find(([,,key])=>key===e.key);
      if(pick){ e.preventDefault(); void choose(pick[0]); }
    };
    document.addEventListener("keydown",onKey);
  }

  void load("/next");
  return {el:root,dispose(){active=false;unbind();}};
}
