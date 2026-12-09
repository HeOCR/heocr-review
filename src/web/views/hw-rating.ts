/**
 * Handwriting rating (docs/runbooks/hw-rating.md): the rounds list, the invite redemption, and the rating screen.
 * Keyboard first, a large button for every answer on a phone:
 * - pair: A or ← for A, B or → for B, = for about the same;
 * - line: Y or N for readable, 1–5 for realism (sent when both are given);
 * - sheet: 1–5 for the style, tap the wrong letters, Enter to send.
 * S skips, X marks a broken image, Backspace goes back one step to change an answer.
 */
import { HW_SAME, cellIndex, type HwHome, type HwInvite, type HwQueue, type HwRosterEntry, type HwTrial } from "../../shared/hw_rating";
import { ApiFailure, del, get, post } from "../api";
import { bdi, h, mount } from "../dom";
import { t, type StringKey } from "../i18n";
import type { ReviewHooks, ReviewScreen } from "./common";

const API = "/api/hw-rating";
const SCORE_LABELS: StringKey[] = ["hw_s1", "hw_s2", "hw_s3", "hw_s4", "hw_s5"];

function failure(root: HTMLElement, hooks: ReviewHooks, error: unknown, retry: () => void) {
  if (error instanceof ApiFailure && error.status === 401) return hooks.signedOut();
  const text = error instanceof ApiFailure && error.status === 404 ? t("hw_not_rater")
    : t(error instanceof ApiFailure && error.status === 429 ? "sr_slow" : "sr_retry");
  mount(root, h("p", { role: "status" }, text), h("button", { type: "button", class: "act", onclick: retry }, t("retry")));
}

async function withTerms<T>(hooks: ReviewHooks, call: () => Promise<T>): Promise<T> {
  try { return await call(); }
  catch (error) {
    if (!(error instanceof ApiFailure) || error.code !== "terms_required") throw error;
    await hooks.needTerms();
    return call();
  }
}

/** #hw: the rounds the rater can work on, how far each rater is, and, for an admin, invites, roster, export, open/close. */
export function hwHomeView(hooks: ReviewHooks): ReviewScreen {
  const root = h("section", { class: "realism hw", "aria-labelledby": "hw-heading" });
  let disposed = false;

  async function load() {
    mount(root, h("p", { role: "status" }, t("loading")));
    try {
      const home = await get<HwHome>(API);
      if (!disposed) draw(home);
    } catch (error) {
      if (!disposed) failure(root, hooks, error, () => void load());
    }
  }

  function draw(home: HwHome) {
    const heading = h("h1", { id: "hw-heading" }, t("hw_title"));
    if (!home.rater) return mount(root, heading, h("p", {}, t("hw_not_rater")));
    const list = home.rounds.length ? h("ul", { class: "hw-sessions" }, ...home.rounds.map((r) => h("li", {},
      h("span", { class: "hw-session-title", dir: "auto" }, r.title),
      h("span", { class: "realism-counter" }, bdi(t("hw_progress", { completed: r.completed, total: r.total }))),
      r.status === "open"
        ? h("a", { class: "act primary", href: `#hw/r/${encodeURIComponent(r.id)}` }, t(r.completed ? "hw_continue" : "hw_start"))
        : h("span", { class: "muted" }, t("hw_closed")),
      home.admin ? adminRoundTools(r.id, r.status) : null,
      r.raters.length ? h("p", { class: "hw-done-by small muted" }, t("hw_done_by"), " ",
        ...r.raters.flatMap((x, i) => [i ? ", " : "", h(x.id === home.self ? "b" : "span", {}, bdi(`${x.id}: ${x.done}`, "ltr"))])) : null,
    ))) : h("p", {}, t("hw_no_sessions"));
    mount(root, heading, list, home.admin ? adminPanel() : h("span"));
  }

  function adminRoundTools(id: string, status: "open" | "closed") {
    return h("span", { class: "hw-admin-tools" },
      h("a", { class: "act quiet", href: `${API}/r/${encodeURIComponent(id)}/export`, download: `${id}-hw_ratings.jsonl` }, t("hw_export")),
      h("button", { type: "button", class: "act quiet", onclick: async () => {
        await post(`${API}/r/${encodeURIComponent(id)}/status`, { status: status === "open" ? "closed" : "open" });
        void load();
      } }, t(status === "open" ? "hw_close" : "hw_open")));
  }

  function adminPanel() {
    const out = h("div", { class: "hw-invite-out", role: "status" });
    const raters = h("ul", { class: "hw-raters" });
    async function loadRoster() {
      const { raters: list } = await get<{ raters: HwRosterEntry[] }>(`${API}/raters`);
      mount(raters, ...list.map((r) => h("li", {}, bdi(r.id, "ltr"), " · ", bdi(t("hw_answers", { n: r.answers })),
        h("button", { type: "button", class: "act quiet", onclick: async () => {
          await del(`${API}/raters/${r.id}`);
          void loadRoster();
        } }, t("hw_remove")))));
    }
    void loadRoster().catch(() => undefined);
    return h("section", { class: "hw-admin" },
      h("h2", {}, t("hw_admin_h")),
      h("button", { type: "button", class: "act", onclick: async () => {
        const invite = await post<HwInvite>(`${API}/invites`);
        const field = h("input", { type: "text", readonly: true, value: invite.url, dir: "ltr", class: "hw-invite-url" });
        const copy = h("button", { type: "button", class: "act quiet", onclick: async () => {
          await navigator.clipboard?.writeText(invite.url);
          copy.textContent = t("hw_copied");
        } }, t("hw_copy"));
        mount(out, h("p", {}, t("hw_invite_made", { date: new Date(invite.expires_at).toLocaleDateString() })), field, copy);
        field.select();
      } }, t("hw_invite")),
      out,
      h("h3", {}, t("hw_raters")),
      raters);
  }

  void load();
  return { el: root, dispose: () => { disposed = true; } };
}

/** #hw/join/<code>: redeem an invite, then go to the rounds. */
export function hwJoinView(code: string, hooks: ReviewHooks): ReviewScreen {
  const root = h("section", { class: "realism hw" }, h("p", { role: "status" }, t("hw_joining")));
  let disposed = false;
  void post(`${API}/join`, { code }).then(() => {
    if (!disposed) location.replace("#hw");
  }, (error: unknown) => {
    if (disposed) return;
    if (error instanceof ApiFailure && error.status === 401) return hooks.signedOut();
    mount(root, h("h1", {}, t("hw_title")), h("p", {}, t(error instanceof ApiFailure && error.status === 400 ? "hw_invite_bad" : "sr_retry")));
  });
  return { el: root, dispose: () => { disposed = true; } };
}

/** #hw/r/<round>: one trial at a time, the next one's images already loading. */
export function hwRateView(round: string, hooks: ReviewHooks): ReviewScreen {
  const root = h("section", { class: "realism hw", "aria-labelledby": "hw-heading" });
  const base = `${API}/r/${encodeURIComponent(round)}`;
  const cache = new Map<number, { abort: AbortController; urls: string[]; images: Promise<HTMLImageElement[]> }>();
  let disposed = false;
  let busy = false;
  let keys: ((event: KeyboardEvent) => boolean) | null = null;

  function prefetch(trial: HwTrial) {
    const cached = cache.get(trial.step);
    if (cached) return cached.images;
    const abort = new AbortController();
    const urls: string[] = [];
    const images = Promise.all(trial.images.map(async (path) => {
      const response = await fetch(path, { signal: abort.signal });
      if (!response.ok) throw new ApiFailure(response.status, "error");
      const src = URL.createObjectURL(await response.blob());
      urls.push(src);
      const image = h("img", { src, alt: "" });
      await image.decode();
      return image;
    }));
    cache.set(trial.step, { abort, urls, images });
    return images;
  }

  function drop(step: number) {
    const entry = cache.get(step);
    entry?.abort.abort();
    entry?.urls.forEach((url) => URL.revokeObjectURL(url));
    cache.delete(step);
  }

  async function load() {
    keys = null;
    mount(root, h("p", { role: "status" }, t("loading")));
    try {
      const state = await withTerms(hooks, () => get<HwQueue>(`${base}/next`));
      if (!disposed) draw(state);
    } catch (error) {
      if (!disposed) failure(root, hooks, error, () => void load());
    }
  }

  function draw(state: HwQueue) {
    keys = null;
    const { current, next, previous, total, completed, avg_s } = state;
    for (const step of [...cache.keys()]) {
      if (![current?.step, next?.step].includes(step)) drop(step);
    }
    const status = h("p", { class: "realism-status", role: "status" });
    const back = h("a", { href: "#hw", class: "act quiet" }, t("hw_back"));
    const goBack = () => { if (previous) void save(`${base}/t/${previous.step}/undo`, { revision: previous.revision }); };
    const undoButton = previous ? h("button", { type: "button", class: "act quiet ranking-undo", "aria-keyshortcuts": "Backspace",
      onclick: goBack }, t("hw_undo")) : null;
    const counter = h("div", { class: "realism-counter", role: "status" },
      bdi(t("hw_counter", { current: current ? completed + 1 : completed, total })),
      avg_s === null ? null : h("span", { class: "muted hw-avg" }, " · ", bdi(t("hw_avg", { s: avg_s }))));
    const bar = h("div", { class: "ranking-bar" }, back, counter, undoButton);
    const buttons: HTMLButtonElement[] = [];

    async function save(path: string, payload: unknown) {
      if (busy) return;
      busy = true;
      buttons.forEach((b) => { b.disabled = true; });
      if (undoButton) undoButton.disabled = true;
      status.textContent = "";
      try {
        const updated = await post<HwQueue>(path, payload);
        if (!disposed) draw(updated);
      } catch (error) {
        if (error instanceof ApiFailure && error.status === 401) return hooks.signedOut();
        status.textContent = t(error instanceof ApiFailure && error.status === 429 ? "sr_slow" : "sr_retry");
        buttons.forEach((b) => { b.disabled = false; });
        if (undoButton) undoButton.disabled = false;
      } finally {
        busy = false;
      }
    }

    if (!current) {
      keys = (event) => {
        if (event.key !== "Backspace" || !previous) return false;
        goBack();
        return true;
      };
      mount(root, bar, h("h1", { id: "hw-heading" }, t("hw_done")), status, h("a", { href: "#hw", class: "act primary" }, t("hw_back")));
      return;
    }

    const trial = current;
    let shownAt: number | null = null;
    const latency = () => Math.min(86_400_000, Math.max(0, Math.round(performance.now() - (shownAt ?? performance.now()))));
    const send = (extra: Record<string, unknown>) => {
      if (busy || shownAt === null) return;
      void save(`${base}/t/${trial.step}/answer`, { revision: trial.revision, latency_ms: latency(), ...extra });
    };

    function button(label: string | Node[], key: string | null, onclick: () => void, cls = "act", title?: string) {
      const b = h("button", { type: "button", class: cls, disabled: true, title: title ?? null, "aria-keyshortcuts": key, onclick },
        ...(typeof label === "string" ? [label] : label));
      buttons.push(b);
      return b;
    }
    const pressed = (b: HTMLButtonElement, on: boolean) => { b.setAttribute("aria-pressed", String(on)); };

    const heading = h("h1", { id: "hw-heading" }, t(trial.type === "pair" ? "hw_pair_q" : trial.type === "line" ? "hw_line_q" : "hw_score_q"));
    const target = trial.text ? h("p", { class: "hw-prompt" }, h("bdi", { class: "hw-prompt-text", dir: "rtl", lang: "he" }, trial.text)) : null;
    const stage = h("div", { class: `hw-stage hw-${trial.type} hw-${trial.layout}`, dir: "ltr" });
    const answers = h("div", { class: "hw-answers" });
    const extras = h("div", { class: "hw-extras" },
      button(t("hw_skip"), "S", () => send({ skip: true }), "act quiet"),
      button(t("hw_flag"), "X", () => send({ broken: true }), "act quiet", t("hw_flag_hint")));
    const hint = h("p", { class: "ranking-keys hw-keys" }, t(trial.type === "pair" ? "hw_keys_pair" : trial.type === "line" ? "hw_keys_line" : "hw_keys_sheet"));

    status.textContent = t("loading");
    mount(root, bar, heading, target ?? h("span"), stage, answers, extras, status, hint);
    const images = prefetch(trial);
    if (next) {
      const preload = prefetch(next);
      void preload.catch(() => { if (cache.get(next.step)?.images === preload) drop(next.step); });
    }

    // Per-type answer state and keys; `answerKey` returns true when it used the key.
    let answerKey: (event: KeyboardEvent) => boolean = () => false;
    const scoreButtons = (onScore: (n: number) => void) => {
      const row = h("div", { class: "hw-scores" });
      const list = SCORE_LABELS.map((label, i) => button([h("span", { class: "hw-score-n" }, String(i + 1)),
        h("span", { class: "hw-score-label" }, t(label))], String(i + 1), () => onScore(i + 1), "act hw-scorebtn"));
      row.append(...list);
      return { row, list };
    };

    function render(ready: HTMLImageElement[]) {
      if (trial.type === "pair") {
        ready.forEach((image, slot) => {
          const name = slot ? "B" : "A";
          stage.append(h("figure", { class: "hw-sample" }, h("span", { class: "hw-image" }, image),
            button(name, slot ? "B ArrowRight" : "A ArrowLeft", () => send({ choice: slot }), "act hw-choose")));
        });
        answers.append(button(t("hw_tie"), "=", () => send({ choice: HW_SAME }), "act hw-tie"));
        answerKey = (event) => {
          const k = event.key, c = event.code, stack = trial.layout === "stack";
          if (c === "KeyA" || k === "ArrowLeft" || k === "1" || (stack && k === "ArrowUp")) { send({ choice: 0 }); return true; }
          if (c === "KeyB" || k === "ArrowRight" || k === "2" || (stack && k === "ArrowDown")) { send({ choice: 1 }); return true; }
          if (k === "=" || k === "0" || (!stack && k === "ArrowUp")) { send({ choice: HW_SAME }); return true; }
          return false;
        };
      } else if (trial.type === "line") {
        stage.append(h("figure", { class: "hw-sample" }, h("span", { class: "hw-image" }, ready[0]!)));
        let readable: boolean | null = null, realism: number | null = null;
        const maybeSend = () => { if (readable !== null && realism !== null) send({ readable, realism }); };
        const yes = button(t("hw_yes"), "Y", () => setReadable(true), "act hw-yn");
        const no = button(t("hw_no"), "N", () => setReadable(false), "act hw-yn");
        const scores = scoreButtons((n) => setRealism(n));
        function setReadable(v: boolean) { readable = v; pressed(yes, v); pressed(no, !v); maybeSend(); }
        function setRealism(n: number) { realism = n; scores.list.forEach((b, i) => pressed(b, i + 1 === n)); maybeSend(); }
        answers.append(h("div", { class: "hw-yesno" }, yes, no), h("p", { class: "hw-subq" }, t("hw_score_q")), scores.row);
        answerKey = (event) => {
          const k = event.key, c = event.code;
          if (c === "KeyY") { setReadable(true); return true; }
          if (c === "KeyN") { setReadable(false); return true; }
          if (/^[1-5]$/.test(k)) { setRealism(Number(k)); return true; }
          return false;
        };
      } else {
        const grid = trial.grid!;
        const marked = new Set<number>();
        let realism: number | null = null;
        const list = h("p", { class: "hw-marked muted", role: "status" });
        const overlay = h("div", { class: "hw-grid", style: `grid-template-columns: repeat(${grid.cols}, 1fr); grid-template-rows: repeat(${grid.rows}, 1fr);` });
        for (let row = 0; row < grid.rows; row++) {
          for (let col = 0; col < grid.cols; col++) {
            const index = cellIndex(grid, row, col);
            if (index >= grid.cells) { overlay.append(h("span", {})); continue; }
            const cell = button("", null, () => {
              if (marked.has(index)) marked.delete(index); else marked.add(index);
              pressed(cell, marked.has(index));
              const labels = [...marked].sort((a, b) => a - b).map((i) => grid.labels[i]!);
              list.textContent = labels.length ? t("hw_marked", { list: labels.join(" ") }) : "";
            }, "hw-cell", grid.labels[index]);
            cell.setAttribute("aria-label", grid.labels[index]!);
            pressed(cell, false);
            overlay.append(cell);
          }
        }
        stage.append(h("figure", { class: "hw-sample hw-sheet-figure" }, h("span", { class: "hw-image hw-sheet-image" }, ready[0]!, overlay)));
        const submit = button(t("hw_submit"), "Enter", () => { if (realism !== null) send({ realism, bad_cells: [...marked] }); }, "act primary hw-submit");
        const scores = scoreButtons((n) => { realism = n; scores.list.forEach((b, i) => pressed(b, i + 1 === n)); submit.classList.add("ready"); });
        answers.append(h("p", { class: "hw-subq" }, t("hw_sheet_q")), list, h("p", { class: "hw-subq" }, t("hw_score_q")), scores.row, submit);
        answerKey = (event) => {
          const k = event.key;
          if (/^[1-5]$/.test(k)) { scores.list[Number(k) - 1]!.click(); return true; }
          if (k === "Enter" && realism !== null) { submit.click(); return true; }
          return false;
        };
      }
    }

    void images.then((ready) => {
      if (disposed || !status.isConnected) return;
      status.textContent = "";
      render(ready);
      // The first frame after the images are in, or a short timer when the tab paints rarely (a background tab).
      let armed = false;
      const arm = () => {
        if (armed || disposed || !status.isConnected) return;
        armed = true;
        shownAt = performance.now();
        buttons.forEach((b) => { b.disabled = busy; });
        keys = (event) => {
          const k = event.key, c = event.code;
          if (k === "Backspace" && previous) { goBack(); return true; }
          if (c === "KeyS") { send({ skip: true }); return true; }
          if (c === "KeyX") { send({ broken: true }); return true; }
          return answerKey(event);
        };
      };
      requestAnimationFrame(arm);
      setTimeout(arm, 50);
    }, (error: unknown) => {
      if (disposed || !status.isConnected) return;
      drop(trial.step);
      if (error instanceof ApiFailure && error.status === 401) return hooks.signedOut();
      status.textContent = t("sr_retry");
      status.append(" ", h("button", { type: "button", class: "act", onclick: () => void load() }, t("retry")));
    });
  }

  function keydown(event: KeyboardEvent) {
    if (!keys || event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
    // Enter on a focused button clicks it, except on a sheet's letters, where Enter sends the answer (Space marks).
    if (event.key === "Enter" && target?.tagName === "BUTTON" && !target.classList.contains("hw-cell")) return;
    if (keys(event)) event.preventDefault();
  }
  window.addEventListener("keydown", keydown);
  void load();
  return { el: root, dispose: () => {
    disposed = true;
    window.removeEventListener("keydown", keydown);
    for (const step of [...cache.keys()]) drop(step);
  } };
}
