import { examples } from "./trial";
import { pointingTools, watchKeyboard } from "./pointing";
import { linesTitle } from "./complete-lines";
import { PICK_BATCH } from "../../shared/pick-one";
import { kindTitle, pickTitle } from "./pick-one";
import { TASK_KINDS, TASK_SET, type TaskCard, type TaskKind, type TaskSummary } from "../../shared/public-tasks";
import { ApiFailure, get, post } from "../api";
import { bdi, h, mount } from "../dom";
import { t, type StringKey } from "../i18n";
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

// Decorative examples only. Never show a pending item or a private assignment.
const samples:Partial<Record<string,StringKey>>={
  "#task/marks/public":"sample_marks","#task/niqqud":"sample_points",
  "#task/glyph":"sample_glyph","#task/letter":"sample_letter","#task/pair":"sample_pair",
  "#task/handwriting":"sample_hand","#hw":"sample_hand","#uploads":"sample_hand",
  "#adult":"sample_hand","#contributor":"sample_hand","#task/lines":"sample_lines",
  "#task/pick/public":"sample_print","#task/choose/public":"sample_print","#task/verify":"sample_print",
  "#task/correct":"sample_print","#task/correct/plenary":"sample_print",
  "#task/transcribe":"sample_print","#task/type/public":"sample_print",
};
function thumbnail(href:string,ic:IconName) {
  const sample=samples[href];
  if (!sample) return h("span",{class:"hub-symbol"},icon(ic));
  const style=sample==="sample_print"?"hub-print":sample==="sample_hand"?"hub-hand":"";
  return h("span",{class:"hub-symbol hub-example "+style,lang:"he",dir:"rtl","aria-hidden":"true"},
    h("span",{},t(sample)));
}

export function hubCard(href:string,name:string,ic:IconName,left:number|null,estimate:number) {
  return h("a",{href,class:"hub-card"},
    thumbnail(href,ic),h("strong",{},name),
    h("span",{class:"hub-metrics"},duration(estimate),
      left===null?null:h("span",{class:"hub-left"},t("hub_left",{n:left.toLocaleString("en-US")}))));
}

type Round={id:string;kind:TaskKind;n:number};
type Catalogue={tasks:TaskSummary[];rounds?:Round[];ratingItems?:number;plenaryLines?:number;publicPages?:number;privatePages?:number;pickRounds?:{round:string;n:number}[];pickLines?:number;
  confirmLines?:number;typeLines?:number;chooseLines?:number};
/** A signed-in reader continues with another choice. Never guess an owner's
 * private round URL or create a lease until the consent check has passed. */
export async function nextReadingTask() {
  try {
    const c=await get<Catalogue>(api);
    if (c.pickLines) return "task/pick/public";
    if (c.chooseLines) return "task/choose/public";
    if (c.tasks.some(x=>x.kind==="verify" && x.queued)) return "task/verify";
    if (c.tasks.some(x=>x.kind==="correct" && x.queued)) return "task/correct";
  } catch { /* The hub has its own retry action. */ }
  return "tasks";
}

export function sharedProgress() {
  const label=h("p",{class:"hub-progress",role:"status"},t("hub_guide"));
  void get<{lines:number}>(api+"/progress").then(({lines})=>{
    if (lines>0) label.textContent=lines===1?t("hub_together_one"):t("hub_together",{n:lines.toLocaleString("en-US")});
  }).catch(()=>{ /* An unavailable total must never block the list. */ });
  return label;
}

type Entry = {node:HTMLElement;estimate:number;typing:boolean};
export function publicTaskList(me?:MeResponse|null) {
  const root=h("div",{class:"stream-list hub-public","aria-live":"polite"},t("loading"));
  async function load() {
    try {
      const {tasks,rounds,ratingItems,plenaryLines,publicPages,privatePages,pickRounds,pickLines,confirmLines,typeLines,chooseLines}=await get<Catalogue>(api);
      const entries:Entry[]=[];
      function add(href:string,name:string,ic:IconName,estimate:number,typing=false,choices:Round[]=[]) {
        const card=hubCard(href,name,ic,null,estimate);
        const hint=typing ? "hub_type" : ["#task/pick/public","#task/choose/public","#task/verify","#task/pair"].includes(href)?"hub_quick":null;
        if (hint) card.querySelector(".hub-metrics")?.append(h("span",{},t(hint)));
        if (!choices.length) return entries.push({node:card,estimate,typing});
        const more=h("details",{class:"hub-rounds"},h("summary",{},t("hub_rounds")),
          ...choices.map(({id,n})=>h("a",{href:href+"/"+id},bdi(id.match(/^hw-(r[0-9]+)-/)?.[1]?.toUpperCase()??id,"ltr"),
            h("span",{},t("hub_left",{n})))));
        return entries.push({node:h("div",{class:"hub-group"},card,more),estimate,typing});
      }
      const batch=(n:number,seconds:number)=>Math.ceil(Math.min(n,PICK_BATCH)*seconds/60);
      if (pickLines) add("#task/pick/public",pickTitle(false),"exact",batch(pickLines,3));
      if (chooseLines) add("#task/choose/public",kindTitle("choose"),"exact",batch(chooseLines,5));
      if (confirmLines) add("#task/marks/public",kindTitle("confirm"),"flag",batch(confirmLines,4));
      for (const kind of TASK_KINDS) {
        const entry=tasks.find(item=>item.kind===kind);
        if (!entry?.queued) continue;
        const estimate=Math.ceil(minutes[kind]*Math.min(TASK_SET,entry.queued)/TASK_SET);
        add("#task/"+kind,title(kind),icons[kind],estimate,["correct","transcribe","niqqud"].includes(kind),
          (rounds??[]).filter(r=>r.kind===kind));
      }
      if (ratingItems && !me?.isAdmin) add("#hw",t("hub_ratings"),"tasks",2);
      if (plenaryLines) add("#task/correct/plenary",t("stream_plenary"),"exact",
        Math.ceil(minutes.correct*Math.min(plenaryLines,TASK_SET)/TASK_SET),true);
      if (typeLines) add("#task/type/public",kindTitle("type"),"edit",batch(typeLines,30),true);
      if (publicPages) add("#task/lines",linesTitle(false),"add-line",8,true);
      entries.sort((a,b)=>Number(a.typing)-Number(b.typing) || a.estimate-b.estimate);
      const links=entries.map(e=>e.node);
      // Keep owner-only round links, counts and order.
      if (privatePages) links.unshift(hubCard("#task/lines/owner",linesTitle(true),"add-line",privatePages,8));
      for (const {round,n} of [...(pickRounds??[])].reverse())
        links.unshift(hubCard("#task/pick/"+round,pickTitle()+" · "+round,"exact",n,batch(n,2)));
      mount(root,...links);
      if (!links.length) root.append(h("p",{class:"muted"},t("stream_none")));
      const previews=root.querySelectorAll(".hub-print");
      if (me && previews.length) void examples().then(lines=>{
        previews.forEach((thumb,i)=>{
          thumb.replaceChildren(h("img",{src:lines[i%lines.length]!.image,alt:""}));
        });
      }).catch(()=>{ /* Keep the illustrations if the public examples have been withdrawn. */ });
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
