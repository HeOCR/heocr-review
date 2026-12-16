import { h } from "../dom";
import { lang } from "../i18n";

const tr = (he:string,en:string) => lang()==="he"?he:en;
const marks = [
  ["\u05b0","שווא","Sheva"],["\u05b4","חיריק","Hiriq"],["\u05b5","צירי","Tsere"],
  ["\u05b6","סגול","Segol"],["\u05b7","פתח","Patah"],["\u05b8","קמץ","Qamats"],
  ["\u05b9","חולם","Holam"],["\u05bb","קובוץ","Qubuts"],["\u05bc","דגש","Dagesh"],
  ["\u05c1","שין ימנית","Shin dot"],["\u05c2","שין שמאלית","Sin dot"],["\u05bd","מתג","Meteg"],
  ["\u05b1","חטף סגול","Hataf segol"],["\u05b2","חטף פתח","Hataf patah"],["\u05b3","חטף קמץ","Hataf qamats"],
  ["\u05c7","קמץ קטן","Qamats qatan"],["\u05bf","רפה","Rafe"],["\u05ba","חולם חסר","Holam haser"],
  ["־","מקף","Maqaf"],["״","גרשיים","Gershayim"],["׳","גרש","Geresh"],
  ["–","קו מפריד קצר","En dash"],["—","קו מפריד ארוך","Em dash"],
] as const;
const isPoint = (s:string) => /^[\u05b0-\u05bd\u05bf\u05c1\u05c2\u05c7]$/u.test(s);

/** Add points after the letter at the caret or the last selected letter.
 * Never replace selected text, reorder existing marks, or remove a consonant. */
export function pointingTools(field:HTMLTextAreaElement) {
  field.autocapitalize="off";
  field.setAttribute("autocorrect","off");
  field.spellcheck=false;
  const label=tr("ניקוד וסימנים","Niqqud and symbols");
  const panel=h("div",{class:"point-grid",dir:"rtl",role:"group","aria-label":label,hidden:true});
  const hint=h("span",{class:"point-hint",role:"status"});
  const toggle=h("button",{type:"button",class:"point-toggle","aria-expanded":"false"},label);
  const tools=h("div",{class:"point-tools"},toggle,panel,hint);
  const edit=(mark:string)=>{
    const at=field.selectionEnd, before=field.value.slice(0,at);
    hint.textContent="";
    field.focus({preventScroll:true});
    if((!mark && !isPoint(before.slice(-1))) || (isPoint(mark) && !/[א-ת]\p{M}*$/u.test(before))){
      hint.textContent=mark?tr("הציבו את הסמן אחרי אות.","Place the cursor after a Hebrew letter."):
        tr("הציבו את הסמן אחרי סימן ניקוד.","Place the cursor after a vowel mark.");
      return;
    }
    if(mark && field.value.length>=field.maxLength) {
      hint.textContent=tr("השורה מלאה.","Line length limit reached.");
      return;
    }
    field.setRangeText(mark,mark?at:at-1,at,"end");
    field.dispatchEvent(new Event("input",{bubbles:true}));
  };
  for(const [mark,he,en] of marks){
    const name=tr(he,en);
    panel.append(h("button",{type:"button",title:name,"aria-label":name,onclick:()=>edit(mark)},
      isPoint(mark)?"◌"+mark:mark));
  }
  const remove=tr("מחיקת סימן ניקוד","Remove last point");
  panel.append(h("button",{type:"button",title:remove,"aria-label":remove,onclick:()=>edit("")},"⌫"));
  // A tap must not dismiss the keyboard or reset the insertion point.
  tools.onpointerdown=e=>{if(field===document.activeElement)e.preventDefault();};
  toggle.onclick=()=>{
    panel.hidden=!panel.hidden;
    toggle.setAttribute("aria-expanded",String(!panel.hidden));
    hint.textContent="";
    if(document.activeElement===field) reveal(field);
  };
  return tools;
}

function reveal(field:HTMLTextAreaElement){
  requestAnimationFrame(()=>{
    if(field!==document.activeElement || !field.isConnected)return;
    const view=window.visualViewport, height=view?.height??innerHeight;
    const top=(view?.offsetTop??0)+8, bottom=top+height-16;
    const box=field.getBoundingClientRect();
    const end=field.nextElementSibling?.getBoundingClientRect().bottom??box.bottom;
    const target=Math.min(end,box.top+height-16);
    if(box.top<top || target>bottom) window.scrollBy(0,box.top-top-Math.max(0,(height-16-(target-box.top))/2));
  });
}

/** Android can resize the layout viewport. iOS often resizes only the visual viewport. */
export function watchKeyboard(root:HTMLElement){
  const update=()=>{
    const field=document.activeElement;
    const view=window.visualViewport;
    const editing=field instanceof HTMLTextAreaElement && root.contains(field);
    // When the keyboard overlays a short document there may be no scroll
    // range left for the editor. Do not compensate for ordinary pinch zoom.
    const covered=editing && view && view.scale===1 ? innerHeight-view.height : 0;
    root.style.paddingBottom=covered>0?covered+"px":"";
    if(editing)reveal(field);
  };
  root.addEventListener("focusin",update);
  window.addEventListener("resize",update);
  window.visualViewport?.addEventListener("resize",update);
  return ()=>{
    root.removeEventListener("focusin",update);
    window.removeEventListener("resize",update);
    window.visualViewport?.removeEventListener("resize",update);
  };
}
