import { cleanTyped, marked, markOptions, NIQQUD_KEYS, PICK_COUNT_CAP, PICK_FIX_MAX, PICK_NOTE_MAX, type PickChoice, type PickItem,
  type PickKind } from "../../shared/pick-one";
import { ApiFailure, get, post } from "../api";
import { h, mount } from "../dom";
import { lang } from "../i18n";
import type { ReviewScreen } from "./common";

const tr=(he:string,en:string)=>lang()==="he"?he:en;
const n=(x:number)=>x.toLocaleString("en-US");
const count=(x:number)=>x>PICK_COUNT_CAP?n(PICK_COUNT_CAP)+"+":n(x);
export const pickTitle=(owner=true)=>owner?tr("בחירת קריאה · פרטי","Pick the reading · private"):tr("בחירת קריאה","Pick the reading");
/** Each public kind is its own task card; the owner's round page shows whichever kind its lines are. */
export const kindTitle=(kind:PickKind,owner=false)=>kind==="pick"?pickTitle(owner):
  (kind==="confirm"?tr("בדיקת מקפים ומירכאות","Check dashes and quotes"):kind==="choose"?tr("בחירה מתוך כמה","Pick 1 of 4"):
    tr("הקלדת השורה","Type the line"))+(owner?tr(" · פרטי"," · private"):"");
const btn=(label:string,run:()=>void,cls="act")=>h("button",{class:cls,type:"button",onclick:run},label);

/** One reading with the characters that differ from the other reading highlighted. */
function reading(label:string,text:string,spans:Array<[number,number]>,choice:PickChoice,key:string) {
  return h("div",{class:"po-reading","data-choice":choice},
    h("span",{class:"po-label",dir:"ltr"},key+" · "+label),
    h("p",{class:"po-text",dir:"rtl",lang:"he"},...marked(text,spans).map(part=>part.diff?h("mark",{},part.text):part.text)));
}

export type PickScope = {kind:"owner"; round:string} | {kind:"public"; task?:PickKind};

/**
 * Look at the crop and pick A, Gemini or neither, with an optional note. Each reviewer gets a random batch of lines
 * that nobody else sees; one answer decides a line. The owner works per round and can go Back to change his answers.
 */
export function pickOneView(scope:PickScope,signedOut:()=>void):ReviewScreen {
  const owner=scope.kind==="owner";
  const root=h("section",{class:"pick-one"});
  const api="/api/pick-one/"+(owner?scope.round:"public");
  const task=scope.kind==="public"?scope.task??"pick":"pick";
  // A volunteer's card asks for one kind of line; the owner's round page takes its lines as they come.
  const nextPath="/next"+(task!=="pick"?"?kind="+task:"");
  const heading=h("h1",{},kindTitle(task,owner));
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
      h("a",{href:item.sourceUrl,target:"_blank",rel:"noopener noreferrer"},item.sourceUrl.startsWith("https://commons.wikimedia.org/")?tr("דף הקובץ ב־Wikimedia Commons","the file page on Wikimedia Commons"):tr("הסריקה ב־archive.org","the scan on archive.org"))));
    return parts;
  }

  function show(item:PickItem) {
    heading.textContent=kindTitle(item.kind??"pick",owner);
    const crop=h("img",{class:"po-crop",alt:tr("השורה בסריקה","The line in the scan"),src:api+"/"+encodeURIComponent(item.id)+"/crop"});
    const aSpans=item.diff.map(([,s,e])=>[s,e] as [number,number]);
    const gSpans=item.diff.map(([,,,s,e])=>[s,e] as [number,number]);
    const note=h("textarea",{class:"po-note",rows:2,maxLength:PICK_NOTE_MAX,dir:"auto",
      placeholder:tr("הערה (לא חובה)","Note (optional)")}) as HTMLTextAreaElement;
    note.value=item.answer?.note??"";
    const status=h("p",{class:"po-status",role:"status"});
    const choose=async(choice:PickChoice,fix?:string)=>{
      if(busy) return;
      busy=true; status.textContent="";
      try {
        await post(api+"/"+encodeURIComponent(item.id)+"/answer",{choice,note:note.value,...(fix?{fix}:{})});
        if(owner) history.push(item.id);
        if(active) await load(nextPath);
      } catch(error) {
        if(error instanceof ApiFailure && error.status===401) return signedOut();
        // The batch expired and someone else took this line: move on.
        if(error instanceof ApiFailure && error.status===409) { if(active) await load(nextPath); return; }
        status.textContent=tr("השמירה נכשלה. אפשר לנסות שוב.","Not saved. Try again.");
      } finally { busy=false; }
    };
    if(item.kind==="confirm") return confirmMark(item,crop,aSpans,note,status,choose);
    if(item.kind==="type") return typeLine(item,crop,aSpans,note,status,choose);
    if(item.kind==="choose") return chooseOne(item,crop,note,status,choose);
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

  /**
   * Pick 1 of 4: look at the crop and press the candidate that matches it exactly, "None of these" or "Can't tell".
   * Several people answer each item; the candidates are shown as they are, and the keys 1-4, 5 and 6 answer.
   */
  function chooseOne(item:PickItem,crop:HTMLElement,note:HTMLTextAreaElement,status:HTMLElement,
    choose:(choice:PickChoice,fix?:string)=>Promise<void>) {
    const candidates=item.candidates??[];
    const options:Array<[PickChoice,string,string]>=[...candidates.map((text,k):[PickChoice,string,string]=>[("o"+(k+1)) as PickChoice,text,String(k+1)]),
      ["neither",tr("אף אחת מאלה","None of these"),"5"],["unsure",tr("לא ברור","Can't tell"),"6"]];
    const buttons=h("div",{class:"po-candidates"},...options.map(([c,label,key])=>{
      const word=c.startsWith("o");
      const b=h("button",{class:"act po-choice"+(word?" po-candidate":""),type:"button",...(word?{dir:"rtl",lang:"he"}:{}),
        onclick:()=>void choose(c)},word?label:key+" · "+label);
      if(item.answer?.choice===c) b.classList.add("po-saved");
      return b;
    }));
    const back=owner && history.length?btn(tr("חזרה","Back"),()=>void load("/"+encodeURIComponent(history.pop()!)),"act po-back"):null;
    mount(root,heading,h("p",{class:"po-intro"},tr("בחרו את הקריאה שתואמת בדיוק את מה שבתמונה.","Choose the reading that matches the image exactly.")),
      progress(item),h("div",{class:"po-crop-wrap"},crop),
      ...(item.context?[h("p",{class:"po-context",dir:"rtl",lang:"he"},item.context)]:[]),...context(item),
      buttons,note,status,
      ...(item.answer?[h("p",{class:"po-saved-note"},tr("יש תשובה שמורה. בחירה חדשה תחליף אותה.","Saved answer shown. A new choice replaces it."))]:[]),
      h("div",{class:"po-foot"},back,h("p",{class:"po-meta",dir:"ltr"},item.id+" · "+item.type)),home());
    onKey=e=>{
      if(e.target===note || e.altKey || e.ctrlKey || e.metaKey) return;
      const hit=options.find(([,,key])=>key===e.key);
      if(hit){ e.preventDefault(); void choose(hit[0]); }
    };
    document.addEventListener("keydown",onKey);
  }

  /**
   * Confirm-mark: one reading whose uncertain marks (a dash, a quote) are highlighted. Correct, wrong or can't tell;
   * "wrong" opens the line for fixing, with the usual alternatives for each highlighted mark one click away.
   */
  function confirmMark(item:PickItem,crop:HTMLElement,spans:Array<[number,number]>,note:HTMLTextAreaElement,status:HTMLElement,
    choose:(choice:PickChoice,fix?:string)=>Promise<void>) {
    const chars=[...item.a], picked=spans.map(([s,e])=>chars.slice(s,e).join(""));
    const line=()=>{ const out=chars.slice(); for (let k=spans.length-1;k>=0;k--) out.splice(spans[k]![0],spans[k]![1]-spans[k]![0],picked[k]!); return out.join(""); };
    const fix=h("textarea",{class:"po-fix",rows:2,maxLength:PICK_FIX_MAX,dir:"rtl",lang:"he",spellcheck:"false",
      "aria-label":tr("השורה המתוקנת","The fixed line")}) as HTMLTextAreaElement;
    fix.value=item.answer?.fix ?? item.a;
    const options=spans.map(([s,e],k)=>{
      const mark=chars.slice(s,e).join(""), alts=markOptions(mark);
      if(!alts.length) return null;
      const row=h("div",{class:"po-marks"},h("span",{class:"po-label"},tr(`סימן ${k+1}:`,`Mark ${k+1}:`)));
      for (const alt of alts) row.append(btn(alt,()=>{
        picked[k]=alt; fix.value=line();
        row.querySelectorAll("button").forEach(b=>b.classList.toggle("po-saved",b.textContent===alt));
      },"act po-mark"));
      return row;
    }).filter((row):row is HTMLDivElement=>row!==null);
    const save=()=>{ const value=fix.value.trim(); void choose("wrong",value && value!==item.a?value:undefined); };
    const panel=h("div",{class:"po-fix-panel",hidden:true},
      h("p",{class:"po-intro"},tr("בחרו את הסימן הנכון או תקנו את השורה, ואז שמרו.","Pick the right mark or fix the line, then save.")),
      ...options,fix,h("div",{class:"po-choices"},btn(tr("שמירה: שגוי","Save: wrong"),save,"act po-choice"),
        btn(tr("ביטול","Cancel"),()=>{ panel.hidden=true; },"act")));
    const choices:Array<[PickChoice,string,string]>=[["correct",tr("נכון","Correct"),"1"],["wrong",tr("שגוי","Wrong"),"2"],
      ["unsure",tr("לא ברור","Can't tell"),"3"]];
    const pick=(c:PickChoice)=>{ if(c==="wrong"){ panel.hidden=false; fix.focus(); } else void choose(c); };
    const buttons=h("div",{class:"po-choices"},...choices.map(([c,label,key])=>{
      const b=btn(key+" · "+label,()=>pick(c),"act po-choice");
      if(item.answer?.choice===c) b.classList.add("po-saved");
      return b;
    }));
    const back=owner && history.length?btn(tr("חזרה","Back"),()=>void load("/"+encodeURIComponent(history.pop()!)),"act po-back"):null;
    mount(root,heading,h("p",{class:"po-intro"},tr("האם כל סימן מודגש (מקף או מירכאות) מופיע בדיוק כך בתמונה?",
      "Is every highlighted mark (a dash or a quote) exactly as printed in the image?")),
      progress(item),h("div",{class:"po-crop-wrap"},crop),
      h("div",{class:"po-reading","data-choice":"confirm"},
        h("p",{class:"po-text",dir:"rtl",lang:"he"},...marked(item.a,spans).map(part=>part.diff?h("mark",{},part.text):part.text))),
      ...context(item),buttons,panel,note,status,
      ...(item.answer?[h("p",{class:"po-saved-note"},tr("יש תשובה שמורה. בחירה חדשה תחליף אותה.","Saved answer shown. A new choice replaces it."))]:[]),
      h("div",{class:"po-foot"},back,h("p",{class:"po-meta",dir:"ltr"},item.id+" · "+item.type)),home());
    onKey=e=>{
      if(e.target===note || e.target===fix || e.altKey || e.ctrlKey || e.metaKey) return;
      const hit=choices.find(([,,key])=>key===e.key);
      if(hit){ e.preventDefault(); pick(hit[0]); }
    };
    document.addEventListener("keydown",onKey);
  }

  /**
   * Type the line: the best reading is prefilled; the person types the whole line as printed, niqqud included. Phone
   * keyboards rarely have niqqud, so a palette inserts it at the cursor. Ctrl/⌘+Enter sends. The field grows with the
   * line, and the crop scrolls sideways on a narrow screen.
   */
  function typeLine(item:PickItem,crop:HTMLElement,spans:Array<[number,number]>,note:HTMLTextAreaElement,status:HTMLElement,
    choose:(choice:PickChoice,fix?:string)=>Promise<void>) {
    const field=h("textarea",{class:"po-type",rows:2,maxLength:PICK_FIX_MAX,dir:"rtl",lang:"he",spellcheck:"false",autocomplete:"off",
      autocapitalize:"off",autocorrect:"off",enterkeyhint:"done","aria-label":tr("השורה כפי שהיא בתמונה","The line as printed")}) as HTMLTextAreaElement;
    field.value=item.answer?.fix ?? item.a;
    const grow=()=>{ field.style.height="auto"; field.style.height=field.scrollHeight+2+"px"; };
    field.addEventListener("input",grow);
    field.addEventListener("keydown",e=>{
      if(e.key!=="Enter") return;
      e.preventDefault(); // one line: Enter never adds a line break
      if(e.ctrlKey || e.metaKey) send();
    });
    const insert=(mark:string)=>{
      const start=field.selectionStart ?? field.value.length, end=field.selectionEnd ?? start;
      field.setRangeText(mark,start,end,"end");
      field.dispatchEvent(new Event("input"));
      field.focus();
    };
    const keys=h("div",{class:"po-niqqud",role:"group","aria-label":tr("ניקוד","Niqqud")},...NIQQUD_KEYS.map(mark=>{
      // Points sit on a letter (shin and sin dots on ש); maqaf, geresh and gershayim stand alone.
      const label=["\u05BE","\u05F3","\u05F4"].includes(mark)?mark:(mark==="\u05C1"||mark==="\u05C2"?"\u05E9":"\u05D0")+mark;
      const b=btn(label,()=>insert(mark),"act po-key");
      b.setAttribute("aria-label",tr("הוספת ","Insert ")+"U+"+mark.codePointAt(0)!.toString(16).toUpperCase().padStart(4,"0"));
      // Keep the caret in the field: the press must not take the focus.
      b.addEventListener("pointerdown",e=>e.preventDefault());
      return b;
    }));
    const palette=h("details",{class:"po-palette"},h("summary",{},tr("ניקוד וסימנים","Niqqud and marks")),keys);
    const send=()=>{
      const text=cleanTyped(field.value);
      if(!text){ status.textContent=tr("הקלידו את השורה, או בחרו \"לא קריא\".","Type the line, or choose \"Can't read\"."); field.focus(); return; }
      void choose("submit",text);
    };
    const saved=(c:PickChoice,b:HTMLButtonElement)=>{ if(item.answer?.choice===c) b.classList.add("po-saved"); return b; };
    const buttons=h("div",{class:"po-choices"},
      saved("submit",btn(tr("שליחה","Submit"),send,"act po-choice primary")),
      saved("unreadable",btn(tr("לא קריא","Can't read"),()=>void choose("unreadable"),"act po-choice")),
      saved("not_one_line",btn(tr("לא שורה אחת","Not one line"),()=>void choose("not_one_line"),"act po-choice")),
      btn(tr("איפוס לקריאה","Reset to the reading"),()=>{ field.value=item.a; grow(); field.focus(); },"act po-reset"));
    const hint=spans.length?h("div",{class:"po-reading","data-choice":"hint"},
      h("span",{class:"po-label"},tr("חלקים מסופקים","Doubtful parts")),
      h("p",{class:"po-text",dir:"rtl",lang:"he"},...marked(item.a,spans).map(part=>part.diff?h("mark",{},part.text):part.text))):null;
    const back=owner && history.length?btn(tr("חזרה","Back"),()=>void load("/"+encodeURIComponent(history.pop()!)),"act po-back"):null;
    mount(root,heading,h("p",{class:"po-intro"},tr("הקלידו את כל השורה בדיוק כפי שהיא בתמונה, כולל ניקוד אם יש. הקריאה הטובה ביותר כבר בשדה.",
      "Type the whole line exactly as printed, with niqqud where it is printed. The best reading is already in the field.")),
      progress(item),h("div",{class:"po-crop-wrap"},crop),...(hint?[hint]:[]),field,palette,...context(item),buttons,note,status,
      ...(item.answer?[h("p",{class:"po-saved-note"},tr("יש תשובה שמורה. שליחה חדשה תחליף אותה.","Saved answer shown. A new answer replaces it."))]:[]),
      h("div",{class:"po-foot"},back,h("p",{class:"po-meta",dir:"ltr"},item.id+" · "+item.type)),home());
    grow();
  }

  void load(nextPath);
  return {el:root,dispose(){active=false;unbind();}};
}
