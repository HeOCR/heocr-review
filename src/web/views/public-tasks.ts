import { pointingTools, watchKeyboard } from "./pointing";
import { linesTitle } from "./complete-lines";
import { PICK_BATCH, PICK_COUNT_CAP } from "../../shared/pick-one";
import { kindTitle, pickTitle } from "./pick-one";
import { TASK_KINDS, TASK_SET, type TaskCard, type TaskKind, type TaskSummary } from "../../shared/public-tasks";
import { ApiFailure, get, post } from "../api";
import { bdi, h, mount } from "../dom";
import { t } from "../i18n";
import { icon, type IconName } from "../icons";
import type { MeResponse } from "../../shared/api";
import type { RcRoundSummary } from "../../shared/ref-correct";
import type { HwHome } from "../../shared/hw_rating";
import { letterPanel } from "./hw-letter";
import { readingChip, referenceInput } from "./ref-correct";
import type { ReviewScreen } from "./common";

const api = "/api/public-tasks";
const minutes: Record<TaskKind,number> = {handwriting:2,glyph:1,letter:2,pair:2,niqqud:6,correct:4,transcribe:5,verify:1};
const title = (kind: TaskKind) => kind==="correct" ? t("hub_reference") : t(`stream_${kind}`);
const icons: Record<TaskKind,IconName> = {handwriting:"edit",glyph:"pieces",letter:"unreadable",pair:"split",
  niqqud:"niqqud",correct:"add-line",transcribe:"copy",verify:"exact"};

export function duration(n:number) {
  return h("span",{class:"hub-minutes"},icon("clock",{sm:true}),n===1?t("hub_one"):t("hub_time",{n}));
}

/** `capped`: `left` is a count that stopped at PICK_COUNT_CAP+1 and shows as "1,000+". */
export function hubCard(href:string,name:string,ic:IconName,left:number|null,estimate:number,capped=false) {
  return h("a",{href,class:"hub-card"},
    h("span",{class:"hub-symbol"},icon(ic)),h("strong",{},name),
    h("span",{class:"hub-metrics"},duration(estimate),
      left===null?null:h("span",{class:"hub-left"},t("hub_left",{n:capped && left>PICK_COUNT_CAP
        ?PICK_COUNT_CAP.toLocaleString("en-US")+"+":left.toLocaleString("en-US")}))));
}

type Round={id:string;kind:TaskKind;n:number};
type Catalogue={tasks:TaskSummary[];rounds?:Round[];ratingItems?:number;plenaryLines?:number;publicPages?:number;privatePages?:number;pickRounds?:{round:string;n:number}[];pickLines?:number;
  confirmLines?:number;typeLines?:number;chooseLines?:number};
export function publicTaskList(me?:MeResponse|null) {
  const root=h("div",{class:"stream-list","aria-live":"polite"},t("loading"));
  async function load() {
    try {
      const {tasks,rounds,ratingItems,plenaryLines,publicPages,privatePages,pickRounds,pickLines,confirmLines,typeLines,chooseLines}=await get<Catalogue>(api);
      const links=TASK_KINDS.flatMap<HTMLElement>(kind => {
        const entry=tasks.find(item => item.kind===kind);
        if (!entry?.queued) return [];
        const count=Math.min(TASK_SET,entry.queued);
        const href="#task/"+kind;
        const card=hubCard(href,title(kind),icons[kind],entry.queued+entry.reserve,Math.ceil(minutes[kind]*count/TASK_SET));
        const choices=(rounds??[]).filter(r=>r.kind===kind);
        if (!choices.length) return [card];
        const more=h("details",{class:"hub-rounds"},h("summary",{},t("hub_rounds")),
          ...choices.map(({id,n})=>h("a",{href:href+"/"+id},bdi(id.match(/^hw-(r[0-9]+)-/)?.[1]?.toUpperCase()??id,"ltr"),
            h("span",{},t("hub_left",{n})))));
        return [h("div",{class:"hub-group"},card,more)];
      });
      if (ratingItems && !me?.isAdmin) links.push(hubCard("#hw",t("hub_ratings"),"tasks",ratingItems,2));
      if (plenaryLines) links.unshift(hubCard("#task/correct/plenary",t("stream_plenary"),"exact",plenaryLines,
        Math.ceil(minutes.correct*Math.min(plenaryLines,TASK_SET)/TASK_SET)));
      if (publicPages) links.unshift(hubCard("#task/lines",linesTitle(false),"add-line",publicPages,8));
      if (privatePages) links.unshift(hubCard("#task/lines/owner",linesTitle(true),"add-line",privatePages,8));
      // Public lines come in leased batches; about three seconds a line. Never sent to the owner.
      if (pickLines) links.push(hubCard("#task/pick/public",pickTitle(false),"exact",pickLines,Math.ceil(Math.min(pickLines,PICK_BATCH)*3/60),true));
      // About four seconds a mark check, about half a minute a typed line.
      if (confirmLines) links.push(hubCard("#task/marks/public",kindTitle("confirm"),"flag",confirmLines,
        Math.ceil(Math.min(confirmLines,PICK_BATCH)*4/60),true));
      if (typeLines) links.push(hubCard("#task/type/public",kindTitle("type"),"edit",typeLines,
        Math.ceil(Math.min(typeLines,PICK_BATCH)*30/60),true));
      // About five seconds an item; three people answer each.
      if (chooseLines) links.push(hubCard("#task/choose/public",kindTitle("choose"),"exact",chooseLines,
        Math.ceil(Math.min(chooseLines,PICK_BATCH)*5/60),true));
      // Owner-only: a card per round, taking batches from the same pool. About two seconds a line.
      for (const {round,n} of [...(pickRounds??[])].reverse())
        links.unshift(hubCard("#task/pick/"+round,pickTitle()+" · "+round,"exact",n,Math.ceil(Math.min(n,PICK_BATCH)*2/60)));
      mount(root,...links);
      if (!links.length) root.append(h("p",{class:"muted"},t("stream_none")));
    } catch {
      mount(root,h("button",{type:"button",class:"act",onclick:load},t("retry")));
    }
  }
  void load();
  return root;
}

/** Assigned lists are fetched only for the current authorized account. */
export function assignedCards(me:MeResponse) {
  const group=h("div",{class:"stream-list hub-assigned"});
  const load=async(href:string,name:string,ic:IconName,estimate:number,getCount:()=>Promise<number>)=>{
    let n:number|null=null;
    try { n=await getCount(); } catch { /* Preserve access if the count request fails. */ }
    const card=hubCard(href,name,ic,n,estimate);
    if(n===null) card.querySelector(".hub-metrics")?.append(h("span",{},t("hub_unknown")));
    group.append(card);
  };
  if(me.refCorrect) void load("#rc",t("hub_rc"),"edit",minutes.correct,async()=>
    (await get<{rounds:RcRoundSummary[]}>("/api/ref-correct")).rounds
    .reduce((sum,r)=>sum+(r.status==="open"?Math.max(0,r.lines-r.reviewed):0),0));
  if(me.isAdmin) void load("#hw",t("hub_ratings"),"tasks",2,async()=>
    (await get<HwHome>("/api/hw-rating")).sessions
    .reduce((sum,s)=>sum+(s.status==="open"?Math.max(0,s.total-s.completed):0),0));
  return group;
}

export function publicTaskView(kind: TaskKind, signedOut: () => void, round?:string): ReviewScreen {
  const root=h("section",{class:"rc stream-task"});
  const unwatch=watchKeyboard(root);
  let disposed=false, busy=false, done=0;
  const heading=kind==="correct" && round==="plenary"?t("stream_plenary"):title(kind);
  const back=()=>h("a",{href:"#tasks"},t("all_tasks"));
  function finish(more:boolean) {
    mount(root,h("h1",{},heading),h("p",{role:"status"},t(more?"stream_done":"no_tasks_left")),
      ...(more?[h("button",{class:"act primary",onclick:()=>{done=0;void load();}},t("stream_more"))]:[]),back());
  }
  async function load() {
    mount(root,h("p",{role:"status"},t("loading")));
    try {
      const {task}=await get<{task:TaskCard|null}>(api+"/"+kind+"/next"+(round?"?round="+encodeURIComponent(round):""));
      if (disposed) return;
      if (!task) return finish(false);
      draw(task);
    } catch (e) {
      if (disposed) return;
      if (e instanceof ApiFailure && e.status===401) return signedOut();
      mount(root,h("button",{class:"act",onclick:load},t("retry")),back());
    }
  }
  function draw(task: TaskCard) {
    busy=false;
    const notice=h("p",{role:"status"});
    const box=h("div",{class:"card stream-item"});
    let refreshLetter: (() => void) | undefined;
    async function send(answer:unknown) {
      if (busy || disposed) return;
      busy=true;
      const fields=box.querySelectorAll<HTMLButtonElement|HTMLTextAreaElement>("button,textarea");
      fields.forEach(control=>{control.disabled=true;});
      try {
        await post(api+"/"+task.id+"/answer",{ticket:task.ticket,answer});
        if (disposed) return;
        done++;
        if (done===TASK_SET) finish(true); else void load();
      } catch (e) {
        if (disposed) return;
        if (e instanceof ApiFailure && e.status===401) return signedOut();
        if (e instanceof ApiFailure && e.status===409) return void load();
        notice.textContent=t(!(e instanceof ApiFailure)?"sr_retry":e.status===400?"stream_invalid":e.code==="daily_limit"?"stream_limit":"sr_retry");
        fields.forEach(control=>{control.disabled=false;});
        refreshLetter?.();
        busy=false;
      }
    }
    const button=(label:string,value:string|null)=>h("button",{class:"act",type:"button",onclick:()=>void send(value)},label);
    const images=task.images.map((src,i)=>h("img",{src,alt:t("stream_image",{n:i+1})}));
    const k=task.kind;
    if (k==="letter") {
      const buttons: HTMLButtonElement[] = [];
      const picker = letterPanel(images[0]!, buttons, value => void send(value.skip ? null : value));
      refreshLetter = picker.refresh;
      const ready = () => {
        if (disposed || busy) return;
        buttons.forEach(button => { button.disabled = false; });
        picker.refresh();
      };
      images[0]!.onload = ready;
      images[0]!.onerror = () => mount(notice, h("button", { class:"act", onclick:load }, t("retry")));
      if (images[0]!.complete && images[0]!.naturalWidth) ready();
      box.append(picker.panel, notice);
      if (task.attribution) box.append(h("small", { dir:"auto" }, task.attribution));
      mount(root, h("span",{class:"small"},t("stream_progress",{n:done+1,total:TASK_SET})),
        box, h("p",{class:"small"},t("stream_checks")), back());
      return;
    }
    const question=k==="pair"?"hw_pair_q":k==="verify"?"stream_verify_q":k==="transcribe"?"stream_copy":
      k==="correct" || k==="niqqud"?"stream_fix":"hw_score_q";
    box.append(h("h2",{},t(question)));
    if (task.prompt && !["correct","niqqud"].includes(k)) box.append(h("p",{class:"stream-prompt"},bdi(task.prompt,"rtl")));
    if (k==="pair") {
      images.forEach((im,i)=>box.append(h("div",{class:"stream-option"},im,button(t("hw_this_one"),i?"b":"a"))));
      box.append(button(t("hw_tie"),"tie"));
    } else {
      box.append(images[0]!);
      if (k==="verify") box.append(h("div",{class:"stream-choices"},button(t("stream_yes"),"yes"),button(t("stream_no"),"no")));
      else if (k==="handwriting" || k==="glyph") {
        box.append(h("div",{class:"stream-choices"},([1,2,3,4,5] as const).map(n=>button(t(`hw_s${n}`),String(n)))));
      } else {
        const input=referenceInput(task.prompt ?? "",done+1);
        input.rows=2;
        input.maxLength=300;
        const confirm=()=>{ if (input.value.trim()) void send(input.value); else notice.textContent=t("stream_invalid"); };
        input.onkeydown=event=>{ if (event.key==="Enter" && !event.isComposing && !event.shiftKey) {event.preventDefault();confirm();} };
        const row=h("div",{class:"rc-row text"},input,pointingTools(input));
        if (task.variant && task.prompt) row.append(h("div",{class:"rc-chips"},[task.prompt,task.variant].map((text,i)=>
          readingChip(text,i?"OCR":t("stream_reference"),()=>{input.value=text;input.focus();}))));
        row.append(h("button",{class:"act primary",type:"button",onclick:confirm},t("rc_confirm")));
        box.append(row);
      }
    }
    if (task.attribution) box.append(h("p",{class:"small",dir:"auto"},task.attribution));
    box.append(button(t("hw_skip"),null),notice);
    mount(root,h("h1",{},heading),h("span",{class:"small"},t("stream_progress",{n:done+1,total:TASK_SET})),
      box,h("p",{class:"small"},t("stream_checks")),back());
  }
  void load();
  return {el:root,dispose:()=>{disposed=true;unwatch();}};
}
