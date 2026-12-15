import { TASK_KINDS, TASK_SET, type TaskCard, type TaskKind, type TaskSummary } from "../../shared/public-tasks";
import { ApiFailure, get, post } from "../api";
import { bdi, h, mount } from "../dom";
import { t } from "../i18n";
import { letterPanel } from "./hw-letter";
import { readingChip, referenceInput } from "./ref-correct";
import type { ReviewScreen } from "./common";

const api = "/api/public-tasks";
const minutes: Record<TaskKind,number> = {handwriting:2,glyph:1,letter:2,pair:2,niqqud:6,correct:4,transcribe:5,verify:1};
const title = (kind: TaskKind) => kind==="correct" ? t("rc_title") : t(`stream_${kind}`);

export function publicTaskList() {
  const root=h("div",{class:"stream-list","aria-live":"polite"},t("loading"));
  async function load() {
    try {
      const {tasks,rounds,ratings}=await get<{tasks:TaskSummary[];rounds?:{id:string;kind:TaskKind;n:number}[];ratings?:boolean}>(api);
      const links=TASK_KINDS.flatMap(kind => {
        const entry=tasks.find(item => item.kind===kind);
        if (!entry?.queued) return [];
        const count=Math.min(TASK_SET,entry.queued);
        return [h("a",{class:"card pick",href:"#task/"+kind},h("strong",{},title(kind)),
          h("span",{class:"small"},t("stream_time",{count,minutes:Math.ceil(minutes[kind]*count/TASK_SET)})))];
      });
      for (const {id,kind,n} of rounds??[]) {
        const count=Math.min(TASK_SET,n);
        const label=id.match(/^hw-(r[0-9]+)-/)?.[1]?.toUpperCase()??id;
        links.push(h("a",{class:"card pick",href:"#task/"+kind+"/"+id},h("strong",{},title(kind)," · ",bdi(label,"ltr")),
          h("span",{class:"small"},t("stream_time",{count,minutes:Math.ceil(minutes[kind]*count/TASK_SET)}))));
      }
      if (ratings) links.push(h("a",{class:"card pick",href:"#hw"},t("hw_title")));
      mount(root,...links);
      root.hidden=!links.length;
    } catch {
      mount(root,h("button",{type:"button",class:"act",onclick:load},t("retry")));
    }
  }
  void load();
  return root;
}

export function publicTaskView(kind: TaskKind, signedOut: () => void, round?:string): ReviewScreen {
  const root=h("section",{class:"rc stream-task"});
  let disposed=false, busy=false, done=0;
  const back=()=>h("a",{href:"#open"},t("all_tasks"));
  function finish(more:boolean) {
    mount(root,h("h1",{},title(kind)),h("p",{role:"status"},t(more?"stream_done":"no_tasks_left")),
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
        notice.textContent=t(e instanceof ApiFailure && e.status===400?"stream_invalid":"sr_retry");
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
        const row=h("div",{class:"rc-row text"},input);
        if (task.variant && task.prompt) row.append(h("div",{class:"rc-chips"},[task.prompt,task.variant].map((text,i)=>
          readingChip(text,i?"OCR":t("stream_reference"),()=>{input.value=text;input.focus();}))));
        row.append(h("button",{class:"act primary",type:"button",onclick:confirm},t("rc_confirm")));
        box.append(row);
      }
    }
    if (task.attribution) box.append(h("p",{class:"small",dir:"auto"},task.attribution));
    box.append(button(t("hw_skip"),null),notice);
    mount(root,h("h1",{},title(kind)),h("span",{class:"small"},t("stream_progress",{n:done+1,total:TASK_SET})),
      box,h("p",{class:"small"},t("stream_checks")),back());
  }
  void load();
  return {el:root,dispose:()=>{disposed=true;}};
}
