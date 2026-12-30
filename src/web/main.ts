import { completeLinesView } from "./views/complete-lines";
import { pickOneView } from "./views/pick-one";
import { assignedCards, duration, hubCard, publicTaskList, publicTaskView, nextReadingTask, sharedProgress } from "./views/public-tasks";
import { trialView } from "./views/trial";
import { taskKind } from "../shared/public-tasks";
import { contributorTitle, contributorView } from "./views/contributor";
import { PAGE_SWEEP_BATCHES } from "../shared/page-sweep";
import { pageSweepView } from "./views/page-sweep";
import { PAGE_PASTE_TRAIN } from "../shared/page_paste_train";
import { SYNTH_REALISM } from "../shared/synth_realism";
import type { BatchSummary, ConfigResponse, MeResponse, ProposalView } from "../shared/api";
import { ApiFailure, get, post } from "./api";
import { TASK_DEDICATION, OPEN_CONSENT, OPEN_CONSENT_VERSION, openConsentHash } from "../shared/open-contribution";
import { h, mount } from "./dom";
import { lang, t } from "./i18n";
import { icon, mark, type IconName } from "./icons";
import { applyPrefs, contributorLanguage, loadHideCompleted, loadPrefs, saveContributorLanguage, saveHideCompleted, savePrefs, type Prefs } from "./prefs";
import { adminView } from "./views/admin";
import type { ReviewScreen } from "./views/common";
import { lineConsensusView } from "./views/consensus";
import { CONVENTIONS } from "./views/conventions";
import { lineVerifyView } from "./views/line";
import { pageReviewView } from "./views/page";
import { reviewView } from "./views/review";
import { settingsView } from "./views/settings";
import { signInView } from "./views/signin";
import { ADULT_COPY, adultView } from "./views/adult";
import { NOTEBOOK_COPY, notebookView } from "./views/notebook";
import { pagePasteTrainView } from "./views/page_paste_train";
import { synthRealismView } from "./views/synth_realism";
import { realismRankingView } from "./views/realism-ranking";
import { hwHomeView, hwRateView } from "./views/hw-rating";
import { rcHomeView, rcPageView, rcRoundView } from "./views/ref-correct";
import { termsView } from "./views/terms";

const app = document.getElementById("app")!;
const dedication = h("div", {class:"task-dedication"});
const help = h("a",{href:"#conventions",class:"task-help",onclick:(event:Event)=>{
  event.preventDefault();
  const dialog=h("dialog",{class:"task-rules","aria-label":t("conv")},conventionsView(),
    currentHash().startsWith("task/niqqud")?h("strong",{},t("hub_rules_marks")):null,
    h("button",{class:"act",onclick:()=>dialog.close()},t("hub_close")));
  dialog.addEventListener("close",()=>dialog.remove(),{once:true});
  document.body.append(dialog);
  dialog.showModal();
}},"?");
const tools=h("div",{class:"task-tools",hidden:true},dedication,help);
app.before(tools);
const nav = document.getElementById("nav")!;
const top = document.querySelector<HTMLElement>(".top")!;
const foot = document.getElementById("foot")!;
const where = document.querySelector<HTMLElement>(".top .where")!;
let config: ConfigResponse;
let me: MeResponse | null = null;
let dispose: (() => void) | null = null;
let refreshTrial: (() => void) | null = null;
let prefs: Prefs = loadPrefs();
let writerLanguage = contributorLanguage();
const currentHash = () => location.hash.slice(1);
/** Where a signed-out visitor was going (#hw/s/<round>, say): kept across the Google sign-in, put back after it. */
const AFTER_SIGN_IN = "heocr-review.after-sign-in";
function keepTarget(hash: string): void {
  try {
    if (hash) sessionStorage.setItem(AFTER_SIGN_IN, hash);
  } catch {
    /* storage blocked: the hash in the address bar still carries it */
  }
}
function restoreTarget(): void {
  try {
    const kept = sessionStorage.getItem(AFTER_SIGN_IN);
    sessionStorage.removeItem(AFTER_SIGN_IN);
    if (kept && !currentHash()) history.replaceState(null, "", `#${kept}`);
  } catch {
    /* nothing kept */
  }
}
const printRoute = (hash: string) => /^print-handwriting(?:\/(?:2|5|10|15|20|30))?$/.test(hash);
const publicRoute = (hash:string) => hash==="open" || hash==="tasks" || hash==="uploads" || hash.startsWith("task/");
const hwRoute = (hash: string) => hash === "hw" || hash.startsWith("hw/");
const contributorRoute = (hash = currentHash()) =>
  hash === "contributor" || hash === "contributor/settings" || me?.contributorWriter === true;
const writerPrefs = () => contributorRoute() && (!config?.openContribution || me?.contributorWriter);
const viewPrefs = () => writerPrefs() ? { ...prefs, lang: writerLanguage } : prefs;

/**
 * Screens adopted to the design render in main.doc (general pages) or main.task with body.task (task screens: line
 * verification, volunteer lines, reference audit, page review). Admin renders in main.legacy, styled by
 * css/bridge.css: it is desktop only and not adapted (design SPEC §9).
 */
type Look = "doc" | "task" | "legacy";
function show(look: Look, ...nodes: Node[]): void {
  dispose?.();
  dispose = null;
  refreshTrial = null;
  app.className = look;
  document.body.classList.toggle("task", look === "task");
  // The legacy views are Hebrew-first and laid out right to left; they keep that until they are adopted.
  if (look === "legacy") {
    app.lang = "he";
    app.dir = "rtl";
  } else {
    app.removeAttribute("lang");
    app.removeAttribute("dir");
    setWhere(null);
  }
  tools.hidden = !me || !(me.termsCurrent || me.openConsentCurrent);
  help.hidden = look!=="task" && !currentHash().startsWith("task/") &&
    currentHash()!=="notebook" && !printRoute(currentHash()) && !contributorRoute();
  help.title = t("conv");
  help.setAttribute("aria-label",t("conv"));
  dedication.textContent = TASK_DEDICATION[lang()];
  mount(app, ...nodes);
  window.scrollTo(0, 0);
}

/** The top bar's middle: the open batch's title (isolated: it is document text) and, on a task, where in it. */
let whereTitle: string | null = null;
function setWhere(title: string | null, line: string | null = null): void {
  whereTitle = title;
  where.replaceChildren(...(title ? [h("b", {}, h("bdi", {}, title)), ...(line ? [h("span", {}, line)] : [])] : []));
}

function renderNav(): void {
  const current = currentHash();
  const contributor = contributorRoute(current);
  applyPrefs(viewPrefs());
  renderFoot();
  const locked = contributor && !me;
  top.hidden = foot.hidden = locked;
  document.body.classList.toggle("contributor-signin", locked);
  const assigned = me?.contributorWriter || (contributor && !config?.openContribution);
  const homeHash = assigned ? "contributor" : me?.hwOnly && !config?.openContribution ? "hw" : "tasks";
  for (const home of top.querySelectorAll<HTMLAnchorElement>(".home, .brand")) home.href = "#"+homeHash;
  if (!me) {
    nav.replaceChildren();
    if (config.openContribution && current==="open") {
      const other=lang()==="he" ? "en" : "he";
      nav.append(h("button",{type:"button",class:"act quiet",lang:other,onclick:()=>setPrefs({...prefs,lang:other})},
        t("trial_language")));
    }
    return;
  }
  const link = (href: string, ic: IconName | null, label: string, active=current===href) =>
    h("a", { href: "#"+href, "aria-label": label, ...(active ? { "aria-current": "page" } : {}) },
      ic ? icon(ic, { sm: true }) : null, h("span", {}, label));
  const other = lang() === "he" ? "en" : "he";
  const account = h("details",{class:"account"},
    h("summary",{"aria-label":t("hub_account"),title:t("hub_account")},h("span",{class:"avatar","aria-hidden":true})),
    h("div",{class:"account-options"},
      ...(me.isAdmin ? [link("admin",null,t("admin")),link("settings",null,t("settings"))] : []),
      h("button",{type:"button",lang:other,onclick:()=>setPrefs({...prefs,lang:other})},other==="en"?"English":"עברית"),
      h("button",{type:"button",onclick:()=>setPrefs({...viewPrefs(),theme:prefs.theme==="dark"?"light":"dark"},false)},t("hub_theme")),
      h("button",{type:"button",onclick:()=>void post("/api/auth/logout").then(signedOut,signedOut)},t("signout"))));
  const links = [link(homeHash,"tasks",assigned ? contributorTitle() : t("tasks"),
    current===homeHash || !current || current==="open" || current.startsWith("task/"))];
  if (!assigned && config?.openContribution) links.push(link("uploads","page",t("hub_upload"),
    current==="uploads" || current==="notebook" || printRoute(current) || contributor));
  else if (!assigned && config?.contributorEnabled && !me.hwOnly) links.push(link("contributor","page",t("hub_upload")));
  nav.replaceChildren(...links,account);
}

document.addEventListener("click",event=>{
  const account=nav.querySelector<HTMLDetailsElement>("details[open]");
  if (account && !account.contains(event.target as Node)) account.open=false;
});
document.addEventListener("keydown",event=>{
  const account=nav.querySelector<HTMLDetailsElement>("details[open]");
  if (!account && !document.querySelector("dialog.task-rules[open]")) return;
  event.stopPropagation();
  if (account && event.key==="Escape") {
    account.open=false;
    account.querySelector("summary")?.focus();
  }
},true);

/** The footer in the interface language (the static page carries both until the app starts). */
function renderFoot(): void {
  const sep = () => " · ";
  foot.replaceChildren(
    h("a", { href: "#conventions" }, t("conv")), sep(),
    h("a", { href: "/" }, t("about")),
    sep(),
    h("a", { href: "/privacy" }, t("privacy")),
    sep(),
    h("a", { href: "/terms" }, t("terms")),
    sep(),
    h("a", { href: "https://github.com/HeOCR/heocr-review", rel: "noopener" }, "GitHub"),
    sep(),
    h("span", {}, t("no_analytics")),
  );
}

/** A preference changed in settings: apply it, keep it, and redraw what depends on the language. */
function setPrefs(next: Prefs, redraw = true): void {
  const contributor = writerPrefs();
  if (contributor) {
    writerLanguage = next.lang;
    saveContributorLanguage(writerLanguage);
  }
  prefs = contributor ? { ...next, lang: prefs.lang } : next;
  savePrefs(prefs);
  renderNav();
  if (redraw && refreshTrial) refreshTrial();
  else if (redraw) void route();
}

/** The typing conventions (eval's registered Hebrew sheet: what to type for marks that have no key). */
function conventionsView(): HTMLElement {
  return h(
    "section",
    { class: "card" },
    h("h1", {}, t("conv_h")),
    h("p", {}, t("conv_p")),
    h("dl", { class: "conventions", lang: "he", dir: "rtl" }, ...CONVENTIONS.flatMap(([what, type]) => [h("dt", {}, what), h("dd", {}, type)])),
  );
}

function signedIn(next: MeResponse): void {
  restoreTarget();
  me = next;
  renderNav();
  route();
}

function signedOut(): void { showSignIn(false); }

function showSignIn(invite: boolean): void {
  if (contributorRoute()) history.replaceState(null, "", "#contributor");
  else if (invite || currentHash()!=="open") keepTarget(currentHash());
  me = null;
  renderNav();
  const mode = contributorRoute() ? "contributor" : config.openContribution &&
    (publicRoute(currentHash()) || currentHash() === "notebook" || currentHash() === "adult" || printRoute(currentHash())) ? "open" : "review";
  const ordinary=()=>show("doc", signInView(config, signedIn, mode), ...(mode==="open" && publicRoute(currentHash()) ?
    [h("h2",{},t("tasks")),publicTaskList()] : []));
  if (!invite && mode==="open" && currentHash()==="open") {
    // Google returns in this tab. GitHub comes back to /app/ with no hash.
    const finish=(next:MeResponse)=>{
      history.replaceState(null,"","#continue-reading");
      signedIn(next);
    };
    const trial=trialView(()=>signInView(config,finish,"trial",()=>keepTarget("continue-reading")),ordinary);
    show("doc",trial.el);
    refreshTrial=trial.refresh;
    return;
  }
  ordinary();
}

function guardianChoice(returning = false): HTMLButtonElement {
  const label = returning
    ? (lang() === "he" ? "אישור הורה או אפוטרופוס" : "Guardian consent")
    : (lang() === "he" ? "אני מתחת לגיל 18 ויש לי אישור מהורה או מאפוטרופוס" : "I am under 18 and my parent/guardian approves");
  return h("button", {type:"button", class:"act quiet guardian-choice", onclick:() => {
    if (!me) return;
    show("doc", contributorView(me.reviewerId, true, signedOut, {guardian:true, back:()=>void route()}));
  }}, label);
}

function openConsentView(resume?: () => void): HTMLElement {
  const language = lang(), copy = OPEN_CONSENT[language];
  const notice = h("p", {role:"status"});
  const button = h("button", {type:"submit",class:"act primary",disabled:true},copy.accept);
  const check = h("input", {type:"checkbox",required:true,onchange:() => { button.disabled = !check.checked; }});
  return h("form", {class:"card open-consent",onsubmit:async (event:Event) => {
    event.preventDefault();
    if (!check.checked || button.disabled) return;
    button.disabled = true;
    check.disabled = true;
    try {
      const next = await post<MeResponse>("/api/me/open-consent", {version:OPEN_CONSENT_VERSION, language,
        copySha256:openConsentHash(language),accept:true});
      if (!button.isConnected) return;
      if (resume && next.openConsentCurrent) {
        me = next;
        renderNav();
        resume();
      } else signedIn(next);
    } catch (error) {
      if (error instanceof ApiFailure && error.status === 401) return signedOut();
      notice.textContent = t("sr_retry");
      check.disabled = button.disabled = false;
    }
  }},h("h1",{},copy.title),h("p",{class:"small muted"},copy.body),
    h("label",{class:"check"},check," ",language === "he"
      ? "אני מסכים/ה לשחרר את התשובות שלי לנחלת הכלל (CC0) ואני בן/בת 18 לפחות"
      : "I agree to release my answers to the public domain (CC0) and I am 18 or older"),
    h("div",{class:"stack"},button,config.contributorEnabled ? guardianChoice() : null),notice);
}

function openTaskPicker(unassigned = false): Node[] {
  return [h("h1",{class:"hub-title"},t("tasks")),
    sharedProgress(),publicTaskList(me),
    ...(me?.openConsentCurrent && (me.refCorrect || me.isAdmin) ? [assignedCards(me)] : []),
    h("div",{class:"stream-list hub-contribute"},
      ...(config.adult ? [hubCard("#adult",ADULT_COPY[lang()].hub,"edit",null,10)] : []),
      hubCard("#uploads",t("hub_pages"),"page",null,10),...(unassigned ? [] : contributionCard())),
    ...(unassigned && config.contributorEnabled ? [guardianChoice(true)] : [])];

}

function uploads(): Node[] {
  const tasks = [...(config.adult ? [hubCard("#adult",ADULT_COPY[lang()].hub,"edit",null,10)] : []),
    hubCard("/contribute?lang="+lang(),t("hub_photo"),"page",null,3)];
  if (config.notebook && !me?.isAdmin) tasks.push(
    hubCard("#notebook",t("hub_notebook"),"edit",null,20),
    hubCard("#print-handwriting",t("hub_print"),"copy",null,20));
  return [h("h1",{},t("hub_upload")),h("div",{class:"stream-list"},...tasks,...contributionCard())];
}

/** Enrolment is an explicit action. Simply listing the choices must not create a writer. */
function contributionCard(): HTMLElement[] {
  if (!config.openIntake || me?.isAdmin) {
    return config.contributorEnabled && !me?.hwOnly ? [hubCard("#contributor",contributorTitle(),"tasks",null,5)] : [];
  }
  const notice = h("p",{role:"status"});
  const join = async () => {
    const retry = h("button",{type:"button",class:"act",hidden:true,onclick:()=>void join()},t("retry"));
    show("doc",notice,retry);
    notice.textContent = t("loading");
    try {
      await post("/api/contributor/v1/open-intake");
      if (notice.isConnected) location.hash = "contributor";
    } catch (error) {
      if (error instanceof ApiFailure && error.status === 401) return signedOut();
      notice.textContent = t("sr_retry");
      retry.hidden = false;
    }
  };
  const enroll = h("button",{class:"hub-card",type:"button",onclick:() => {
    if (!me?.openConsentCurrent) return show("doc",openConsentView(join));
    void join();
  }},h("span",{class:"hub-symbol"},icon("tasks")),h("strong",{},contributorTitle()),duration(5));
  return [enroll];
}

/** The terms changed mid-session: show them over the review, then put the review back as it was. */
function needTerms(): Promise<void> {
  return new Promise((resolve) => {
    const kept = Array.from(app.childNodes);
    const keptLook = { className: app.className, task: document.body.classList.contains("task") };
    // The terms are a general page: shown in main.doc over the task, which comes back as it was.
    app.className = "doc";
    document.body.classList.remove("task");
    mount(
      app,
      termsView(me!, (next) => {
        me = next;
        renderNav();
        app.className = keptLook.className;
        document.body.classList.toggle("task", keptLook.task);
        mount(app, ...kept);
        resolve();
      }),
    );
  });
}

async function route(): Promise<void> {
  const invite=currentHash().startsWith("hw/join/");
  if (invite) {
    history.replaceState(null, "", config.openContribution ? "#open" : "#hw");
  }
  renderNav();
  const hash = currentHash();
  const contributor = contributorRoute(hash);
  if (hash === "conventions") return show("doc", conventionsView());
  if (!me) return showSignIn(invite);
  if (!me.isAdmin && (hash === "settings" || hash === "contributor/settings")) {
    history.replaceState(null,"",contributor ? "#contributor" : "#tasks");
    return route();
  }
  if (hash === "settings" || hash === "contributor/settings") return show("doc", settingsView(me, viewPrefs(), {
    changed: (next) => ((me = next), renderNav()), prefsChanged: (next) => setPrefs(next, false), signedOut,
  }, contributor));
  if (contributor && config.openContribution && !me.contributorWriter && !me.openConsentCurrent)
    return show("doc", openConsentView());
  if (contributor) return show("doc", contributorView(me.reviewerId, config.contributorEnabled === true, signedOut,
    config.openContribution && !me.contributorWriter ? {unassigned:()=>show("doc",...openTaskPicker(true))} : undefined));
  if (config.openContribution && hash==="continue-reading") {
    if (!me.openConsentCurrent) return show("doc",openConsentView());
    const pending=h("p",{role:"status"},t("loading"));
    show("doc",pending);
    const target=await nextReadingTask();
    if (!pending.isConnected || currentHash()!==hash) return;
    history.replaceState(null,"","#"+target);
    return route();
  }
  if (config.openContribution && !me.openConsentCurrent && (!hash || hash==="tasks" || hash==="open"))
    return show("doc",...openTaskPicker());
  if (config.openContribution && publicRoute(hash)) {
    if (hash==="uploads") return show("doc",...(me.openConsentCurrent ? uploads() : [openConsentView()]));
    if (hash==="task/lines" || hash==="task/lines/owner") {
      if (!me.openConsentCurrent) return show("doc",openConsentView());
      const view=completeLinesView(hash.endsWith("/owner"),signedOut);
      show("doc",view.el);
      dispose=view.dispose;
      return;
    }
    // Two more public kinds of line, each its own task card, under the same CC0 consent.
    const kindCard=/^task\/(marks|type|choose)\/public$/.exec(hash);
    if (kindCard) {
      if (!me.openConsentCurrent) return show("doc",openConsentView());
      const view=pickOneView({kind:"public",task:kindCard[1]==="marks"?"confirm":kindCard[1]==="choose"?"choose":"type"},signedOut);
      show("doc",view.el);
      dispose=view.dispose;
      return;
    }
    const pick=/^task\/pick\/([a-z0-9][a-z0-9-]{2,63})$/.exec(hash);
    if (pick) {
      // "public" is the volunteers' pool under the CC0 consent; any other round is the owner's page for that round.
      if (pick[1]==="public" && !me.openConsentCurrent) return show("doc",openConsentView());
      const view=pickOneView(pick[1]==="public"?{kind:"public"}:{kind:"owner",round:pick[1]!},signedOut);
      show("doc",view.el);
      dispose=view.dispose;
      return;
    }
    const [kind="",round]=hash.slice(5).split("/");
    if (hash.startsWith("task/") && taskKind(kind)) {
      if (!me.openConsentCurrent) return show("doc",openConsentView());
      const view=publicTaskView(kind,signedOut,round);
      show("doc",view.el);
      dispose=view.dispose;
      return;
    }
    if (me.hwOnly) return show("doc",...openTaskPicker());
  }
  if (hash === "adult") {
    if (!config.adult) return show("doc", h("p", { role: "status" }, ADULT_COPY[lang()].unavailable));
    if (!me.openConsentCurrent) return show("doc", openConsentView());
    const view = adultView(signedOut);
    show("doc", view.el);
    dispose = view.dispose;
    return;
  }
  if (hash === "notebook" || printRoute(hash)) {
    if (!config.notebook || me.isAdmin) return show("doc", h("p", { role: "status" }, NOTEBOOK_COPY[lang()].unavailable));
    if (!me.openConsentCurrent) return show("doc", openConsentView());
    const view = notebookView(signedOut, printRoute(hash) ? Number(hash.split("/")[1] ?? 1) : 0);
    show("doc", view.el);
    dispose = view.dispose;
    return;
  }
  if (hash === "admin" && me.isAdmin) return show("legacy", adminView());
  if (config.openContribution && me.hwOnly && (hash === "open" || !hash || !me.termsCurrent ||
      (hash === "hw" && !me.openConsentCurrent))) {
    if (!me.openConsentCurrent) return show("doc", openConsentView());
    return show("doc", ...openTaskPicker());
  }
  if (config.openContribution && !me.openConsentCurrent) return show("doc", openConsentView());
  if (!me.termsCurrent) {
    return show("doc", termsView(me, (next) => signedIn(next)));
  }
  // A rater with only the handwriting rating: every other address goes to their rating.
  if (me.hwOnly && !hwRoute(hash)) {
    history.replaceState(null, "", "#hw");
    return route();
  }
  if (me.refCorrect && (hash === "rc" || hash.startsWith("rc/"))) {
    const hooks = { needTerms, signedOut, where: (line: string | null) => setWhere(t("rc_title"), line) };
    const at = /^rc\/([A-Za-z0-9._-]{1,100})(?:\/([A-Za-z0-9._-]{1,60}))?$/.exec(hash);
    const view = at?.[2] ? rcPageView(at[1]!, at[2], hooks) : at ? rcRoundView(at[1]!, hooks) : rcHomeView(hooks);
    show("task", view.el);
    setWhere(t("rc_title"));
    dispose = view.dispose;
    return;
  }
  if (hwRoute(hash)) {
    const hooks = { needTerms, signedOut, where: (line: string | null) => setWhere(whereTitle, line) };
    const rate = /^hw\/s\/([A-Za-z0-9._-]{1,100})$/.exec(hash);
    const view = rate ? hwRateView(rate[1]!, hooks) : hwHomeView(hooks);
    show("task", view.el);
    setWhere(t("hw_title"));
    dispose = view.dispose;
    return;
  }
  try {
    const { batches } = await get<{ batches: BatchSummary[] }>("/api/batches");
    const linked = /^p\/(\d{1,12})$/.exec(hash);
    // #b/<batch>, or #b/<batch>/s/<subset> to work through one subset of it (a filter on the queue), or in a triage
    // batch #b/<batch>/q/fix for the desktop fix queue (the triage queue is the default).
    const chosen = /^b\/([A-Za-z0-9._-]{1,100})(?:\/s\/([A-Za-z0-9._-]{1,100})|\/q\/(triage|fix|check))?$/.exec(hash);
    let batch: BatchSummary | undefined;
    if (linked) {
      try {
        const { proposal } = await get<{ proposal: ProposalView }>(`/api/proposals/${linked[1]}`);
        batch = batches.find((b) => b.id === proposal.batchId);
      } catch (err) {
        // A link to a line that is no longer served (taken out of its batch, or closed): drop the stale link and show
        // the tasks, instead of "Failed to load".
        if (err instanceof ApiFailure && (err.status === 404 || err.status === 409)) {
          history.replaceState(null, "", location.pathname + location.search);
          return route();
        }
        throw err;
      }
    } else if (chosen) batch = batches.find((b) => b.id === chosen[1]);
    else if (!config.openContribution && batches.length === 1 && hash !== "tasks") batch = batches[0];
    if (!batch) {
      if (config.openContribution) {
        return show("doc",...openTaskPicker(),...(batches.length?[picker(batches,me.reviewerId,true)]:[]));
      }
      if (!batches.length) return show("doc", stateScreen("tasks", t("empty_h"), t("empty_p")));
      return show("doc", picker(batches, me.reviewerId));
    }
    const subset = chosen?.[2] ? (batch.subsets.find((s) => s.id === chosen[2]) ?? null) : null;
    const hooks = { needTerms, signedOut, where: (line: string | null) => setWhere(whereTitle, line) };
    const startAt = linked ? Number(linked[1]) : undefined;
    const queue = batch.triage ? ((chosen?.[3] as "triage" | "fix" | undefined) ?? "triage")
      : batch.pageSweep && chosen?.[3] === "fix" ? "fix" : batch.referenceTyping && chosen?.[3] === "check" ? "check" : undefined;
    const sweep = batch.pageSweep && !linked && !chosen?.[3] && desktopSweep();
    const view: ReviewScreen = sweep ? pageSweepView(batch, hooks) :
      batch.taskType === PAGE_PASTE_TRAIN ? pagePasteTrainView(batch, hooks)
        : batch.taskType === SYNTH_REALISM
        ? batch.realismMode === "ranking" ? realismRankingView(batch, hooks) : synthRealismView(batch, hooks)
        : batch.taskType === "page_review"
        ? pageReviewView(batch, hooks, startAt, subset?.id)
        : batch.taskType === "line_consensus"
          ? lineConsensusView(batch, hooks, startAt)
          : batch.taskType === "line_verify"
            ? lineVerifyView(batch, hooks, startAt, queue)
            : reviewView(batch, hooks, startAt);
    const head = sweep ? [] : batch.triage ? [queueNav(batch, linked ? undefined : queue === "check" ? undefined : queue)] :
      batch.referenceTyping ? [h("nav", { class: "subsetnav small" },
        h("a", { href: `#b/${encodeURIComponent(batch.id)}` }, t("batch")),
        h("a", { href: `#b/${encodeURIComponent(batch.id)}/q/check` }, t("type_line")))] :
      batch.pageSweep && desktopSweep() ? [sweepLink(batch)] :
      batch.subsets.length ? [subsetNav(batch, linked ? undefined : (subset?.id ?? ""))] : [];
    show("task", ...head.map((n) => h("div", { class: "batchhead" }, n)), view.el);
    setWhere(batch.title);
    dispose = view.dispose;
  } catch (err) {
    if (err instanceof ApiFailure && err.status === 401) return signedOut();
    show("doc", stateScreen("warning", t("load_failed"), t("e_srv_hint"), true));
  }
}

/** The design's whole-screen state: a framed icon, a title, one sentence, and (on failure) a way to try again. */
function stateScreen(ic: IconName, title: string, text: string, retry = false): HTMLElement {
  return h(
    "section",
    { class: "state" },
    h("span", { class: "mark" }, icon(ic)),
    h("h1", {}, title),
    h("p", { class: "muted" }, text),
    retry ? h("div", { class: "stack" }, h("button", { type: "button", class: "act primary", onclick: () => void route() }, t("retry"))) : null,
  );
}

/** All pages, or one of the batch's subsets ("" = all pages; undefined = a page opened by link). */
function subsetNav(batch: BatchSummary, current: string | undefined): HTMLElement {
  const link = (id: string, label: string) =>
    h("a", { href: id ? `#b/${encodeURIComponent(batch.id)}/s/${encodeURIComponent(id)}` : `#b/${encodeURIComponent(batch.id)}`, ...(current === id ? { "aria-current": "page", class: "on" } : {}) }, label);
  return h(
    "nav",
    { class: "subsetnav small", "aria-label": t("filter") },
    link("", t("all_pages")),
    ...batch.subsets.map((s) => link(s.id, `${s.title} (${s.size})`)),
  );
}

const desktopSweep = () => matchMedia("(min-width: 900px) and (pointer: fine)").matches;
const sweepLink = (batch: BatchSummary) => h("a", { href: `#b/${encodeURIComponent(batch.id)}` },
  lang() === "he" ? "סקירת דף" : "Page sweep");

/** A triage batch's two queues: triage (any screen) and the desktop fixes, with what each still holds for me. */
function queueNav(batch: BatchSummary, current: "triage" | "fix" | undefined): HTMLElement {
  const link = (q: "triage" | "fix", label: string) =>
    h("a", { href: `#b/${encodeURIComponent(batch.id)}${q === "fix" || batch.pageSweep ? `/q/${q}` : ""}`, ...(current === q ? { "aria-current": "page", class: "on" } : {}) }, label);
  return h(
    "nav",
    { class: "subsetnav small", "aria-label": t("filter") },
    ...(batch.pageSweep && desktopSweep() ? [sweepLink(batch)] : []),
    link("triage", t("q_triage", { n: batch.triage!.triage })),
    link("fix", t("q_fix", { n: batch.triage!.fix })),
  );
}

/** Every open batch, the ones with work left for this reviewer first. */
function picker(batches: BatchSummary[], reviewerId: string, embedded=false): HTMLElement {
  const remaining = (b: BatchSummary) =>
    Math.max(b.progress.remainingForMe, b.triage ? b.triage.triage + b.triage.fix : 0);
  const hasWork = (b: BatchSummary) =>
    b.progress.ownOnly === true || remaining(b) > 0 || (b.pageSweep?.remainingPages ?? 0) > 0;
  const priority = (b: BatchSummary) => {
    const index = PAGE_SWEEP_BATCHES.findIndex(id => id === b.id);
    return (b.pageSweep?.remainingPages ?? 0) > 0 && index >= 0 ? index : PAGE_SWEEP_BATCHES.length;
  };
  const sorted = [...batches].sort((a, b) => priority(a) - priority(b) ||
    Number(hasWork(b)) - Number(hasWork(a)));
  const checkbox = h("input", { type: "checkbox", checked: loadHideCompleted(reviewerId) });
  const list = h("div", { class: "picker" });
  const renderList = () => {
    const shown = checkbox.checked ? sorted.filter(hasWork) : sorted;
    list.replaceChildren(...shown.map((b) => {
      const p = b.progress;
      const left = remaining(b);
      const sweeps = b.pageSweep?.remainingPages;
      const pages = left === 0 || (desktopSweep() && (sweeps ?? 0) > 0) ? sweeps : undefined;
      // A volunteer batch shows the volunteer's own count only (nothing about other volunteers' work).
      const own = p.ownOnly === true;
      const pct = !own && p.total ? Math.round((p.covered / p.total) * 100) : 0;
      return h(
        "a",
        { class: "card pick", href: `#b/${encodeURIComponent(b.id)}` },
        h("strong", {}, b.taskLabel[lang()]),
        own
          ? h("span", { class: "count" }, h("strong", { class: "num" }, String(p.decidedByMe)), ` ${t("decided")}`)
          : h("span", { class: "count" }, h("strong", { class: "num" }, String(pages ?? left)), pages === undefined ? ` ${t("remain")}` : lang() === "he" ? " עמודים נותרו" : " pages left"),
        h(
          "span",
          { class: "meta" },
          h("bdi", {}, b.title), embedded ? duration(b.taskType==="page_review"?5:2) : null,
          b.taskType === "page_review" ? h("span", { class: "tag" }, icon("desktop", { sm: true }), t("on_desktop")) : null,
        ),
        own ? null : h("span", { class: "bar", role: "progressbar", "aria-label": t("progress"), "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": pct }, h("i", { style: `width:${pct}%` })),
      );
    }));
    if (!shown.length) list.append(h("p", { class: "muted", role: "status" }, t("no_tasks_left")));
  };
  checkbox.addEventListener("change", () => {
    saveHideCompleted(reviewerId, checkbox.checked);
    renderList();
  });
  renderList();
  return h("div", { class: "picker" }, embedded ? h("h2",{},t("hub_batches")) : h("h1", {}, t("pick_h")),
    h("label", { class: "check" }, checkbox, t("hide_completed_tasks")), list);
}

async function start(): Promise<void> {
  const requestedLanguage = new URLSearchParams(location.search).get("lang");
  if (requestedLanguage === "he" || requestedLanguage === "en") {
    prefs = {...prefs,lang:requestedLanguage};
    savePrefs(prefs);
  }
  applyPrefs(viewPrefs());
  document.querySelector(".top .home")?.append(mark());
  renderFoot();
  config = await get<ConfigResponse>("/api/config");
  if (config.environment !== "production") {
    document.body.dataset.env = config.environment;
    document.querySelector(".brand")?.setAttribute("data-env", config.environment);
  }
  try {
    me = await get<MeResponse>("/api/me");
    restoreTarget();
  } catch {
    me = null;
  }
  renderNav();
  window.addEventListener("hashchange", () => void route());
  await route();
}

start().catch(() => show("doc", stateScreen("warning", t("load_failed"), t("e_srv_hint"), true)));
