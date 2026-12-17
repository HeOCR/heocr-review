import { marked, PICK_NOTE_MAX, type PickChoice, type PickItem, type PickMode } from "../../shared/pick-one";
import { ApiFailure, get, post } from "../api";
import { h, mount } from "../dom";
import { lang } from "../i18n";
import type { ReviewScreen } from "./common";

const tr=(he:string,en:string)=>lang()==="he"?he:en;
const n=(x:number)=>x.toLocaleString("en-US");
export const pickTitle=(owner=true)=>owner?tr("בחירת קריאה · פרטי","Pick the reading · private"):tr("בחירת קריאה","Pick the reading");
const btn=(label:string,run:()=>void,cls="act")=>h("button",{class:cls,type:"button",onclick:run},label);
const choiceLabel=(c:PickChoice)=>c==="neither"?tr("אף אחת","Neither"):c;

/** One reading with the characters that differ from the other reading highlighted. */
function reading(label:string,text:string,spans:Array<[number,number]>,choice:PickChoice,key:string) {
  return h("div",{class:"po-reading","data-choice":choice},
    h("span",{class:"po-label",dir:"ltr"},key+" · "+label),
    h("p",{class:"po-text",dir:"rtl",lang:"he"},...marked(text,spans).map(part=>part.diff?h("mark",{},part.text):part.text)));
}

export type PickScope = {kind:"owner"; round:string} | {kind:"public"};

/**
 * Look at the crop and pick A, Gemini or neither, with an optional note.
 * The owner works through disputes and kept slices (or every open line); volunteers vote under the CC0 consent.
 */
export function pickOneView(scope:PickScope,signedOut:()=>void):ReviewScreen {
  const owner=scope.kind==="owner";
  const root=h("section",{class:"pick-one"});
  const api="/api/pick-one/"+(owner?scope.round:"public");
  const heading=h("h1",{},pickTitle(owner));
  const home=()=>h("a",{href:"#tasks"},tr("לכל המשימות","All tasks"));
  const history:string[]=[];
  let active=true,busy=false,slice:number|null=null,onKey:((e:KeyboardEvent)=>void)|null=null;
  let view:PickMode=owner && /[?&]mode=all\b/.test(location.hash) ? "all" : "queue";
  const q=()=>owner && view==="all" ? "?mode=all" : "";
  const unbind=()=>{ if(onKey) document.removeEventListener("keydown",onKey); onKey=null; };

  function failed(error:unknown,retry:()=>void) {
    if(!active) return;
    if(error instanceof ApiFailure && error.status===401) return signedOut();
    mount(root,heading,h("p",{role:"alert"},tr("השורה לא זמינה.","Line unavailable.")),btn(tr("ניסיון נוסף","Retry"),retry),home());
  }

  function modes() {
    if(!owner) return null;
    const pick=(m:PickMode,label:string)=>m===view?h("strong",{},label):btn(label,()=>{ view=m; slice=null; history.length=0; void load("/next"); },"link");
    return h("p",{class:"po-modes"},pick("queue",tr("התור שלי: מחלוקות וחלקים שמורים","My queue: disputes and kept slices"))," · ",
      pick("all",tr("כל השורות לפי הסדר","All lines in order")));
  }

  async function load(path:string,back=false) {
    unbind();
    mount(root,heading,h("p",{role:"status"},tr("טוענים שורה…","Loading line…")));
    try {
      const {item}=await get<{item:PickItem|null}>(api+path+q());
      if(!active) return;
      if(!item) return mount(root,heading,...(owner?[modes()!]:[]),h("p",{},owner&&view==="queue"
        ?tr("אין מחלוקות או שורות שמורות כרגע.","No disputes or kept lines right now.")
        :tr("כל השורות הושלמו.","All lines are done.")),home());
      // Owner, all lines: announce a finished slice once, when the order first moves past it (not after Back).
      if(owner && view==="all" && !back && slice!==null && item.slice>slice && !item.answer) {
        const finished=slice;
        slice=item.slice;
        return mount(root,heading,h("p",{role:"status"},tr(`חלק ${finished+1} הושלם.`,`Slice ${finished+1} is done.`)),
          btn(tr("להמשיך לחלק הבא","Continue to the next slice"),()=>show(item)),home());
      }
      slice=Math.max(slice??item.slice,item.slice);
      show(item);
    } catch(error) { failed(error,()=>void load(path,back)); }
  }

  function progress(item:PickItem) {
    if(!owner) return h("p",{class:"po-progress"},tr(`${n(item.left??0)} שורות פתוחות`,`${n(item.left??0)} lines open`));
    const where=view==="queue"
      ?tr(`${n(item.left??0)} בתור`,`${n(item.left??0)} in the queue`)
      :tr(`חלק ${item.slice+1} מתוך ${item.slices}`,`Slice ${item.slice+1} of ${item.slices}`)+" · "+
        tr(`${n(item.sliceDone)} / ${n(item.sliceTotal)} בחלק`,`${n(item.sliceDone)} / ${n(item.sliceTotal)} in this slice`);
    return h("p",{class:"po-progress"},where+" · "+tr(`${n(item.done)} / ${n(item.total)} הוכרעו`,`${n(item.done)} / ${n(item.total)} decided`));
  }

  function context(item:PickItem) {
    const parts:HTMLElement[]=[];
    if(item.dashRule) parts.push(h("p",{class:"po-rule"},
      tr("אם ההבדל היחיד הוא מקף או קו מפריד, בחרו ב־Gemini.","If the only difference is a dash or maqaf, choose Gemini.")));
    if(item.credit && item.sourceUrl) parts.push(h("p",{class:"po-credit"},tr("מקור: ","Source: ")+(lang()==="he"?item.credit.he:item.credit.en)+" · ",
      h("a",{href:item.sourceUrl,target:"_blank",rel:"noopener noreferrer"},tr("הסריקה ב־archive.org","the scan on archive.org"))));
    if(item.disputed || item.votes?.length) parts.push(h("p",{class:"po-votes"+(item.disputed?" po-disputed":"")},
      (item.disputed?tr("מחלוקת · ","Disputed · "):"")+tr("הצבעות הציבור: ","Public votes: ")+item.votes!.map(choiceLabel).join(" · ")));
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
        // Someone else settled this line first: move on.
        if(!owner && error instanceof ApiFailure && error.status===409) { if(active) await load("/next"); return; }
        status.textContent=tr("השמירה נכשלה. אפשר לנסות שוב.","Not saved. Try again.");
      } finally { busy=false; }
    };
    const choices:Array<[PickChoice,string,string]>=[["A","A","1"],["Gemini","Gemini","2"],["neither",tr("אף אחת","Neither"),"3"]];
    const buttons=h("div",{class:"po-choices"},...choices.map(([c,label,key])=>{
      const b=btn(key+" · "+label,()=>void choose(c),"act po-choice");
      if(item.answer?.choice===c) b.classList.add("po-saved");
      return b;
    }));
    const meter=owner && view==="all"?h("progress",{class:"po-meter",max:item.sliceTotal,value:item.sliceDone}):null;
    const back=owner && history.length?btn(tr("חזרה","Back"),()=>void load("/"+encodeURIComponent(history.pop()!),true),"act po-back"):null;
    const keep=owner?btn(item.kept?tr(`לשחרר את חלק ${item.slice+1} לציבור`,`Release slice ${item.slice+1} to the public`)
      :tr(`לשמור את חלק ${item.slice+1} לעצמי`,`Keep slice ${item.slice+1} for me`),async()=>{
        try { await post(`${api}/slice/${item.slice}/keep`,{keep:!item.kept}); if(active) show({...item,kept:!item.kept}); }
        catch { status.textContent=tr("השמירה נכשלה. אפשר לנסות שוב.","Not saved. Try again."); }
      },"act po-keep"):null;
    const saved=item.answer?h("p",{class:"po-saved-note"},tr("יש תשובה שמורה. בחירה חדשה תחליף אותה.","Saved answer shown. A new choice replaces it.")):null;
    const meta=h("p",{class:"po-meta",dir:"ltr"},item.id+" · "+item.type);
    const nodes:Node[]=[heading,...(owner?[modes()!]:[h("p",{class:"po-intro"},
      tr("בחרו את הקריאה שתואמת בדיוק את השורה בתמונה.","Choose the reading that matches the line in the image exactly."))]),
      progress(item),...(meter?[meter]:[]),h("div",{class:"po-crop-wrap"},crop),
      reading("A",item.a,aSpans,"A","1"),reading("Gemini",item.gemini,gSpans,"Gemini","2"),...context(item),
      buttons,note,status,...(saved?[saved]:[]),h("div",{class:"po-foot"},back,keep,meta),home()];
    mount(root,...nodes);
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
