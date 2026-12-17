import { marked, PICK_COUNT_CAP, PICK_NOTE_MAX, type PickChoice, type PickItem } from "../../shared/pick-one";
import { ApiFailure, get, post } from "../api";
import { h, mount } from "../dom";
import { lang } from "../i18n";
import type { ReviewScreen } from "./common";

const tr=(he:string,en:string)=>lang()==="he"?he:en;
const n=(x:number)=>x.toLocaleString("en-US");
const count=(x:number)=>x>PICK_COUNT_CAP?n(PICK_COUNT_CAP)+"+":n(x);
export const pickTitle=(owner=true)=>owner?tr("בחירת קריאה · פרטי","Pick the reading · private"):tr("בחירת קריאה","Pick the reading");
const btn=(label:string,run:()=>void,cls="act")=>h("button",{class:cls,type:"button",onclick:run},label);

/** One reading with the characters that differ from the other reading highlighted. */
function reading(label:string,text:string,spans:Array<[number,number]>,choice:PickChoice,key:string) {
  return h("div",{class:"po-reading","data-choice":choice},
    h("span",{class:"po-label",dir:"ltr"},key+" · "+label),
    h("p",{class:"po-text",dir:"rtl",lang:"he"},...marked(text,spans).map(part=>part.diff?h("mark",{},part.text):part.text)));
}

export type PickScope = {kind:"owner"; round:string} | {kind:"public"};

/**
 * Look at the crop and pick A, Gemini or neither, with an optional note. Each reviewer gets a random batch of lines
 * that nobody else sees; one answer decides a line. The owner works per round and can go Back to change his answers.
 */
export function pickOneView(scope:PickScope,signedOut:()=>void):ReviewScreen {
  const owner=scope.kind==="owner";
  const root=h("section",{class:"pick-one"});
  const api="/api/pick-one/"+(owner?scope.round:"public");
  const heading=h("h1",{},pickTitle(owner));
  const home=()=>h("a",{href:"#tasks"},tr("לכל המשימות","All tasks"));
  const history:string[]=[];
  let active=true,busy=false,onKey:((e:KeyboardEvent)=>void)|null=null;
  const unbind=()=>{ if(onKey) document.removeEventListener("keydown",onKey); onKey=null; };

  function failed(error:unknown,retry:()=>void) {
    if(!active) return;
    if(error instanceof ApiFailure && error.status===401) return signedOut();
    mount(root,heading,h("p",{role:"alert"},tr("השורה לא זמינה.","Line unavailable.")),btn(tr("ניסיון נוסף","Retry"),retry),home());
  }

  async function load(path:string) {
    unbind();
    mount(root,heading,h("p",{role:"status"},tr("טוענים שורה…","Loading line…")));
    try {
      const {item}=await get<{item:PickItem|null}>(api+path);
      if(!active) return;
      if(!item) return mount(root,heading,h("p",{},tr("אין כרגע שורות פתוחות. תודה!","No open lines right now. Thank you!")),home());
      show(item);
    } catch(error) { failed(error,()=>void load(path)); }
  }

  function progress(item:PickItem) {
    const parts=[tr(`${n(item.batchLeft)} שורות בחבילה שלכם`,`${n(item.batchLeft)} lines in your batch`),
      tr(`${count(item.open)} פתוחות`,`${count(item.open)} open`)];
    if(owner && item.total) parts.push(tr(`${n(item.done??0)} / ${n(item.total)} הוכרעו`,`${n(item.done??0)} / ${n(item.total)} decided`));
    return h("p",{class:"po-progress"},parts.join(" · "));
  }

  function context(item:PickItem) {
    const parts:HTMLElement[]=[];
    if(item.dashRule) parts.push(h("p",{class:"po-rule"},
      tr("אם ההבדל היחיד הוא מקף או קו מפריד, בחרו ב־Gemini.","If the only difference is a dash or maqaf, choose Gemini.")));
    if(item.credit && item.sourceUrl) parts.push(h("p",{class:"po-credit"},tr("מקור: ","Source: ")+(lang()==="he"?item.credit.he:item.credit.en)+" · ",
      h("a",{href:item.sourceUrl,target:"_blank",rel:"noopener noreferrer"},tr("הסריקה ב־archive.org","the scan on archive.org"))));
    return parts;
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
        if(owner) history.push(item.id);
        if(active) await load("/next");
      } catch(error) {
        if(error instanceof ApiFailure && error.status===401) return signedOut();
        // The batch expired and someone else took this line: move on.
        if(error instanceof ApiFailure && error.status===409) { if(active) await load("/next"); return; }
        status.textContent=tr("השמירה נכשלה. אפשר לנסות שוב.","Not saved. Try again.");
      } finally { busy=false; }
    };
    const choices:Array<[PickChoice,string,string]>=[["A","A","1"],["Gemini","Gemini","2"],["neither",tr("אף אחת","Neither"),"3"]];
    const buttons=h("div",{class:"po-choices"},...choices.map(([c,label,key])=>{
      const b=btn(key+" · "+label,()=>void choose(c),"act po-choice");
      if(item.answer?.choice===c) b.classList.add("po-saved");
      return b;
    }));
    const back=owner && history.length?btn(tr("חזרה","Back"),()=>void load("/"+encodeURIComponent(history.pop()!)),"act po-back"):null;
    const saved=item.answer?h("p",{class:"po-saved-note"},tr("יש תשובה שמורה. בחירה חדשה תחליף אותה.","Saved answer shown. A new choice replaces it.")):null;
    const meta=h("p",{class:"po-meta",dir:"ltr"},item.id+" · "+item.type);
    mount(root,heading,...(owner?[]:[h("p",{class:"po-intro"},
      tr("בחרו את הקריאה שתואמת בדיוק את השורה בתמונה.","Choose the reading that matches the line in the image exactly."))]),
      progress(item),h("div",{class:"po-crop-wrap"},crop),
      reading("A",item.a,aSpans,"A","1"),reading("Gemini",item.gemini,gSpans,"Gemini","2"),...context(item),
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
