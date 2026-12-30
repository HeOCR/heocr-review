import type { TrialLine } from "../../shared/public-tasks";
import { get } from "../api";
import { h, mount } from "../dom";
import { t } from "../i18n";

/** No vote, ticket, session or per-question request. All five scans arrive together. */
export async function examples(): Promise<TrialLine[]> {
  const {lines}=await get<{lines:TrialLine[]}>("/api/public-tasks/trial");
  if (lines.length!==5) throw new Error("incomplete trial");
  return lines;
}

function excerpt(line: TrialLine, index: number) {
  return h("img",{src:line.image,alt:t("trial_image",{n:index+1}),dir:"auto"});
}

/** Each approved pair differs by a single letter. Show it on the original
 * reading regardless of which button was pressed. No result or score is kept. */
function feedback(line: TrialLine, index: number) {
  const correct=[...line.readings[line.correct]];
  const other=[...line.readings[line.correct===0 ? 1 : 0]];
  const difference=correct.findIndex((c,i)=>other[i]!==c);
  return h("div",{class:"trial-result"},excerpt(line,index),
    h("div",{},h("span",{class:"small"},t("trial_feedback")),
      h("strong",{lang:"he",dir:"rtl"},...correct.map((c,i)=>i===difference?h("mark",{},c):c)),
      h("span",{class:"sr"},t("trial_difference",{letter:correct[difference]??""}))));
}

export function trialView(signIn:()=>DocumentFragment, unavailable:()=>void) {
  const root=h("section",{class:"trial"},h("p",{role:"status"},t("loading")));
  let refresh=()=>{root.textContent=t("loading");};
  void examples().then(lines=>{
    if (!root.isConnected) return;
    const local=h("p",{class:"trial-local small muted"},t("trial_local"));
    const credit=h("p",{class:"trial-credit small muted"},t("trial_credit"));
    const result=h("div",{role:"status","aria-atomic":"true",class:"trial-answer",id:"trial-feedback"});
    const panel=h("div",{class:"trial-panel"});
    const progress=h("div",{class:"trial-progress"});
    const intro=h("p",{class:"trial-intro"},t("trial_intro"));
    const skip=h("button",{type:"button",class:"act quiet trial-skip",onclick:()=>finish(false)},t("trial_skip"));
    function finish(completed:boolean) {
      refresh=()=>{ translate(); finish(completed); };
      const heading=h("h1",{tabindex:"-1","aria-describedby":completed?"trial-feedback":null},t("trial_continue"));
      if (completed) mount(result,feedback(lines[4]!,4));
      const end=h("div",{class:"trial-end"},heading,signIn(),
        h("button",{type:"button",class:"act quiet",onclick:()=>start(true)},t("trial_repeat")));
      mount(root,...(completed?[result]:[]),end,local,credit);
      heading.focus();
    }
    function draw(i:number, focus:boolean) {
      refresh=()=>{ translate(); draw(i,false); };
      if (i) mount(result,feedback(lines[i-1]!,i-1));
      const line=lines[i]!;
      const label=t("trial_steps",{n:i+1});
      mount(progress,h("span",{class:"trial-step"},label),
        h("span",{class:"trial-track","aria-hidden":"true"},...lines.map((_,j)=>h("i",{class:j<=i?"filled":""}))));
      const heading=h("h1",{id:"trial-question",tabindex:"-1"},
        h("span",{class:"sr"},label+". "),t("trial_prompt"));
      const readings=h("div",{class:"trial-readings",role:"group","aria-labelledby":"trial-question",dir:"rtl"},
        ...line.readings.map(text=>h("button",{type:"button",class:"act trial-option",lang:"he",dir:"rtl",
          onclick:(event:Event)=>{
            if (!readings.isConnected || (event as MouseEvent).detail>1) return;
            if (i===lines.length-1) finish(true);
            else draw(i+1,true);
          }},text)));
      mount(panel,heading,h("div",{class:"trial-scan"},excerpt(line,i)),readings);
      if (focus) heading.focus({preventScroll:true});
    }
    function translate() {
      local.textContent=t("trial_local");
      credit.textContent=t("trial_credit");
      intro.textContent=t("trial_intro");
      skip.textContent=t("trial_skip");
    }
    function start(focus:boolean) {
      result.replaceChildren();
      mount(root,intro,progress,panel,result,local,skip,credit);
      draw(0,focus);
    }
    start(false);
  }).catch(()=>{ if (root.isConnected) unavailable(); });
  return {el:root,refresh:()=>refresh()};
}
