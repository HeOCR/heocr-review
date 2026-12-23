/**
 * Handwriting realism rating (docs/runbooks/hw-rating.md): the rounds list and the rating
 * screen. Keyboard first: a pair is answered with the arrows (or 1/2, = for a tie), a score with 1–5; S skips,
 * X marks a broken sample, Backspace undoes the last answer. On a phone every answer is a large button.
 */
import { diffText, sides } from "../../shared/diff";
import type { PaintOutcome } from "../../shared/hw-paint";
import { HW_FIX_MAX_LENGTH, HW_FLAG_REASONS, HW_NOTE_MAX_LENGTH, HW_TIE, OCR_REVIEW_CHOICES, type HwBatch, type HwHome, type HwQueue, type HwRosterEntry, type HwTrial } from "../../shared/hw_rating";
import { ApiFailure, del, get, post } from "../api";
import { bdi, h, mount } from "../dom";
import { t, type StringKey } from "../i18n";
import { findLineBox, readingScale, type LineBox } from "../linebox";
import type { ReviewHooks, ReviewScreen } from "./common";
import { letterPanel } from "./hw-letter";
import { paintEditor } from "./hw-paint";

const API = "/api/hw-rating";
const SCORE_LABELS: StringKey[] = ["hw_s1", "hw_s2", "hw_s3", "hw_s4", "hw_s5"];
let pointedFont: Promise<void> | undefined;

function loadPointedFont(): Promise<void> {
  pointedFont ??= new FontFace("HeOCR Pointed Hebrew", 'url("/fonts/NotoSerifHebrew-400-v2.woff2") format("woff2")').load()
    .then((font) => { document.fonts.add(font); })
    .catch((error: unknown) => {
      pointedFont = undefined;
      throw error;
    });
  return pointedFont;
}

function failure(root: HTMLElement, hooks: ReviewHooks, error: unknown, retry: () => void) {
  if (error instanceof ApiFailure && error.status === 401) return hooks.signedOut();
  const text = error instanceof ApiFailure && error.status === 404 ? t("hw_no_sessions")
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

/**
 * #hw: for an admin, the rounds, the roster and open/close; a contributor goes straight to their current batch
 * and never sees the list. Exports go only through scripts/export-hw-rating.ts.
 */
export function hwHomeView(hooks: ReviewHooks): ReviewScreen {
  const root = h("section", { class: "realism hw", "aria-labelledby": "hw-heading" });
  let disposed = false;

  async function load() {
    mount(root, h("p", { role: "status" }, t("loading")));
    try {
      const home = await get<HwHome>(API);
      if (disposed) return;
      if (home.rater && !home.admin) return await toBatch();
      draw(home);
    } catch (error) {
      if (!disposed) failure(root, hooks, error, () => void load());
    }
  }

  async function toBatch() {
    const next = await withTerms(hooks, () => post<HwBatch>(`${API}/batch`));
    if (disposed) return;
    if (next.session) return location.replace(`#hw/s/${encodeURIComponent(next.session)}`);
    mount(root, h("h1", { id: "hw-heading" }, t("hw_title")), h("p", {}, t("hw_all_done")));
  }

  function draw(home: HwHome) {
    const heading = h("h1", { id: "hw-heading" }, t("hw_title"));
    if (!home.rater) return mount(root, heading, h("p", {}, t("hw_no_sessions")));
    const list = home.sessions.length ? h("ul", { class: "hw-sessions" }, ...home.sessions.map((s) => h("li", {},
      h("span", { class: "hw-session-title", dir: "auto" }, s.title),
      h("span", { class: "realism-counter" }, bdi(t("hw_progress", { completed: s.completed, total: s.total }))),
      s.status === "open"
        ? h("a", { class: "act primary", href: `#hw/s/${encodeURIComponent(s.id)}` }, t(s.completed ? "hw_continue" : "hw_start"))
        : h("span", { class: "muted" }, t("hw_closed")),
      home.admin ? adminSessionTools(s.id, s.status) : null,
    ))) : h("p", {}, t("hw_no_sessions"));
    mount(root, heading, list, home.admin ? adminPanel() : h("span"));
  }

  function adminSessionTools(id: string, status: "open" | "closed") {
    return h("span", { class: "hw-admin-tools" },
      h("button", { type: "button", class: "act quiet", onclick: async () => {
        await post(`${API}/s/${encodeURIComponent(id)}/status`, { status: status === "open" ? "closed" : "open" });
        void load();
      } }, t(status === "open" ? "hw_close" : "hw_open")));
  }

  function adminPanel() {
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
      h("h3", {}, t("hw_raters")),
      raters);
  }

  void load();
  return { el: root, dispose: () => { disposed = true; } };
}

/** #hw/s/<session>: one trial at a time, the next one's images already loading. */
export function hwRateView(session: string, hooks: ReviewHooks): ReviewScreen {
  const root = h("section", { class: "realism hw", "aria-labelledby": "hw-heading" });
  const base = `${API}/s/${encodeURIComponent(session)}`;
  const cache = new Map<number, { abort: AbortController; urls: string[]; images: Promise<HTMLImageElement[]> }>();
  let disposed = false;
  let busy = false;
  /** A typed fix survives saving a note on the same trial (the trial is drawn again). */
  let keptFix: { position: number; text: string } | null = null;
  let keys: ((event: KeyboardEvent) => boolean) | null = null;
  let paintView: ReturnType<typeof paintEditor> | null = null;

  function prefetch(trial: HwTrial) {
    const cached = cache.get(trial.position);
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
    cache.set(trial.position, { abort, urls, images });
    return images;
  }

  function drop(position: number) {
    const entry = cache.get(position);
    entry?.abort.abort();
    entry?.urls.forEach((url) => URL.revokeObjectURL(url));
    cache.delete(position);
  }

  /** Whether the server took this answer or note: an answer moves on to another trial, a note is the stored one. */
  function took(position: number, payload: Record<string, unknown>, { current }: HwQueue) {
    return current?.position !== position || (payload.note_only === true &&
      (current.note ?? current.review?.note ?? "") === String(payload.note).trim());
  }

  /**
   * When the reply to an earlier note is lost, the server has a newer revision than this page and leaves the next
   * write out. Its reply carries the newest revision, so the write goes once more with that.
   */
  async function write(position: number, payload: Record<string, unknown>) {
    const path = `${base}/t/${position}/answer`;
    const updated = await post<HwQueue>(path, payload);
    return took(position, payload, updated) ? updated
      : post<HwQueue>(path, { ...payload, revision: updated.current!.revision });
  }

  async function load() {
    keys = null;
    paintView?.dispose();
    paintView = null;
    mount(root, h("p", { role: "status" }, t("loading")));
    try {
      const state = await withTerms(hooks, () => get<HwQueue>(`${base}/next`));
      if (!disposed) draw(state);
    } catch (error) {
      if (!disposed) failure(root, hooks, error, () => void load());
    }
  }

  function draw(state: HwQueue, noteSavedAt: number | null = null) {
    keys = null;
    paintView?.dispose();
    paintView = null;
    const { current, next, previous, total, completed, batch } = state;
    for (const position of [...cache.keys()]) {
      if (![current?.position, next?.position].includes(position)) drop(position);
    }
    const status = h("p", { class: "realism-status", role: "status" });
    // A contributor has no list to go back to: #hw would send them to this same batch.
    const back = batch === null ? h("a", { href: "#hw", class: "act quiet" }, t("hw_back")) : null;
    const undoButton = previous ? h("button", { type: "button", class: "act quiet ranking-undo", "aria-keyshortcuts": "Backspace",
      onclick: () => void save(`${base}/t/${previous.position}/undo`, { revision: previous.revision }) }, t("hw_undo")) : null;
    const counter = h("div", { class: "realism-counter", role: "status" },
      bdi(t("hw_counter", { current: current ? completed + 1 : completed, total })));
    const bar = h("div", { class: "ranking-bar" }, back, counter, undoButton);
    const buttons: HTMLButtonElement[] = [];
    let noteField: HTMLTextAreaElement | null = null;
    let fixField: HTMLTextAreaElement | null = null;
    let stalePaint = false;
    let letter: ReturnType<typeof letterPanel> | undefined;

    async function save(path: string, payload: Record<string, unknown>, savedNote?: string, shownAt?: number) {
      if (busy) return;
      busy = true;
      paintView?.setBusy(true);
      buttons.forEach((b) => { b.disabled = true; });
      if (noteField) noteField.disabled = true;
      if (fixField) fixField.disabled = true;
      if (undoButton) undoButton.disabled = true;
      status.textContent = "";
      try {
        const updated = await (current && path.endsWith("/answer") ? write(current.position, payload) : post<HwQueue>(path, payload));
        if (!disposed) draw(updated, savedNote !== undefined && updated.current?.position === current?.position &&
          (updated.current?.note ?? updated.current?.review?.note ?? "") === savedNote.trim() ? shownAt ?? null : null);
      } catch (error) {
        if (error instanceof ApiFailure && error.status === 401) return hooks.signedOut();
        stalePaint = !!current?.paint && error instanceof ApiFailure && error.code === "paint_stale";
        status.textContent = t(stalePaint ? "paint_stale" : error instanceof ApiFailure && error.status === 429 ? "sr_slow" : "sr_retry");
        if (stalePaint) status.append(" ", h("button", { type: "button", class: "act quiet", onclick: () => void load() }, t("retry")));
        buttons.forEach((b) => { b.disabled = false; });
        letter?.refresh();
        if (noteField) noteField.disabled = false;
        if (fixField) fixField.disabled = false;
        if (undoButton) undoButton.disabled = false;
      } finally {
        busy = false;
        if (status.isConnected) paintView?.setBusy(stalePaint);
      }
    }

    if (!current) {
      keys = (event) => {
        if (event.key !== "Backspace" || !previous) return false;
        void save(`${base}/t/${previous.position}/undo`, { revision: previous.revision });
        return true;
      };
      mount(root, bar, h("h1", { id: "hw-heading" }, t(batch === null ? "hw_done" : "hw_batch_done")), status,
        h("a", { href: "#hw", class: "act primary" }, t(batch === null ? "hw_back" : "hw_next_batch")));
      return;
    }

    const trial = current;
    if (trial.paint) {
      const { width, height } = trial.paint;
      const editorSlot = h("div", {});
      const note = h("textarea", { id: "hw-note", rows: 2, maxlength: HW_NOTE_MAX_LENGTH, dir: "auto", disabled: true });
      noteField = note;
      const submit = (outcome: PaintOutcome) => {
        if (!paintView || stalePaint || paintView.painting()) return;
        void save(`${base}/t/${trial.position}/answer`, {
          revision: trial.revision, outcome,
          ...(outcome === "painted" ? { strokes: paintView.strokes } : {}),
          ...(outcome !== "skip" ? { note: note.value } : {}),
        });
      };
      const sendButton = (label: StringKey, outcome: PaintOutcome, cls: string) =>
        h("button", { type: "button", class: cls, disabled: true, onclick: () => submit(outcome) }, t(label));
      const savePaint = sendButton("paint_save", "painted", "act primary");
      const clean = sendButton("paint_clean", "clean", "act");
      const skip = sendButton("hw_skip", "skip", "act quiet");
      buttons.push(savePaint, clean, skip);
      const sync = () => {
        const ready = paintView && !busy && !stalePaint && !paintView.painting();
        const marked = ready && paintView?.marked();
        note.disabled = !paintView || busy || stalePaint;
        savePaint.disabled = !ready || !marked;
        clean.disabled = !ready || !!marked;
        skip.disabled = !ready;
      };
      status.textContent = t("loading");
      // The text the synthetic line is meant to say, from the cohort's label (synthetic TRAIN text).
      const lineText = trial.paint.text ? h("figure", { class: "hw-paint-text" },
        h("figcaption", {}, t("paint_line_text")), h("p", { dir: "rtl", lang: "he" }, trial.paint.text)) : null;
      mount(root, bar, h("h1", { id: "hw-heading" }, t("paint_title")), ...(lineText ? [lineText] : []), editorSlot,
        h("div", { class: "hw-notes" }, h("label", { for: "hw-note" }, t("ocr_note")), note),
        h("div", { class: "hw-paint-actions" }, savePaint, clean, skip), status);
      void prefetch(trial).then(([image]) => {
        if (disposed || !status.isConnected) return;
        if (!image || image.naturalWidth !== width || image.naturalHeight !== height) throw new Error("Paint crop changed dimensions");
        paintView = paintEditor(image, width, height, sync);
        editorSlot.append(paintView.node);
        status.textContent = "";
        paintView.setBusy(false);
      }).catch((error: unknown) => {
        if (disposed || !status.isConnected) return;
        drop(trial.position);
        failure(root, hooks, error, () => void load());
      });
      if (next) {
        const preload = prefetch(next);
        void preload.catch(() => { if (cache.get(next.position)?.images === preload) drop(next.position); });
      }
      return;
    }
    const pair = trial.kind === "pair";
    const line = trial.unit === "line";
    let shownAt: number | null = null;
    const latency = () => Math.min(86_400_000, Math.max(0, Math.round(performance.now() - (shownAt ?? performance.now()))));
    // The note saves by itself (about 1 s after the last keystroke, and on blur) without drawing the trial again:
    // each write bumps the trial's revision, so the next write carries the revision the last one returned.
    let rev = trial.revision;
    let chain: Promise<void> = Promise.resolve();
    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    const send = (extra: Record<string, unknown>) => {
      if (busy || shownAt === null) return;
      clearTimeout(saveTimer);
      // An answer waits for a note write in flight, then carries the note text and the newest revision.
      void chain.then(() => {
        if (busy || disposed) return;
        return save(`${base}/t/${trial.position}/answer`, {
          revision: rev, latency_ms: latency(), ...(noteField ? { note: noteField.value } : {}), ...extra,
        });
      });
    };

    const review = trial.review;
    const evidence = review ? reviewEvidence(trial) : null;
    // Both a pointed label and a pointed comparison need the pointed font before they show.
    const pointed = review?.mode === "pointed" || review?.mode === "pointed_compare";
    const draft = review?.mode === "draft_check";
    const compare = review?.mode === "pointed_compare";
    // A draft check offers "HeOCR is right" only when HeOCR read something.
    const choices = review ? (OCR_REVIEW_CHOICES[review.mode] as readonly string[])
      // "HeOCR is right, the draft is wrong" needs a HeOCR reading that differs from the draft.
      .filter((choice) => !(draft && choice === "reference_wrong" && (!(trial.prompt ?? "").trim() ||
        (trial.prompt ?? "").normalize("NFC").trim() === (review?.reference ?? "").normalize("NFC").trim()))) : null;
    const fix = draft || compare ? h("textarea", { id: "hw-fix", rows: 2, dir: "rtl", lang: "he", maxlength: HW_FIX_MAX_LENGTH,
      autocomplete: "off", spellcheck: "false", disabled: true },
      keptFix?.position === trial.position ? keptFix.text : review?.fix ?? (compare ? trial.prompt : review?.reference) ?? "") as HTMLTextAreaElement : null;
    keptFix = null;
    fixField = fix;
    const fixes = fix ? h("div", { class: "hw-notes ocr-fix" }, h("label", { for: "hw-fix" }, t(compare ? "ocr_compare_fix" : "ocr_fix")), fix,
      h("p", { class: "muted" }, t(compare ? "ocr_compare_fix_hint" : "ocr_fix_hint"))) : null;
    const wrong = choices ? choices.indexOf(compare ? "both_wrong" : "wrong") : -1;
    // The fix field starts from our pointing in a comparison: a fix is kept only if it differs from both pointings.
    const start = (compare ? trial.prompt : review?.reference) ?? "";
    // The fix field starts with the draft: an edited draft goes with "wrong" as the fix, an unchanged one does not.
    const same = (a: string, b: string) => a.normalize("NFC").trim() === b.normalize("NFC").trim();
    const edited = () => !!fix && !!fix.value.trim() && !same(fix.value, start) && !(compare && same(fix.value, review?.reference ?? ""));
    const answer = (i: number) => send((draft || compare) && i === wrong && edited() ? { value: i, fix: fix!.value } : { value: i });
    const heading = h("h1", { id: "hw-heading" }, t(review ? `ocr_${review.mode}_q` : pair ? "hw_pair_q" : "hw_score_q"));
    const prompt = !review && trial.prompt
      ? h("p", { class: "hw-prompt" }, t("hw_prompt", { text: "" }), h("bdi", { class: "hw-prompt-text", dir: "auto" }, trial.prompt))
      : null;
    const stage = h("div", { class: `hw-stage hw-${trial.unit} hw-${trial.kind}`, dir: "ltr" });
    const answers = h("div", { class: choices ? "hw-answers ocr-answers" : "hw-answers" });
    const note = review || trial.note !== undefined
      ? h("textarea", { id: "hw-note", rows: 2, maxlength: HW_NOTE_MAX_LENGTH, dir: "auto", disabled: true },
        trial.note ?? review?.note ?? "") : null;
    noteField = note;
    const tick = h("span", { class: "hw-note-tick", role: "status" });
    let noteSaved = trial.note ?? review?.note ?? "";
    const autosave = () => {
      clearTimeout(saveTimer);
      chain = chain.then(async () => {
        if (!note || shownAt === null || disposed || busy || note.value.trim() === noteSaved.trim()) return;
        const value = note.value;
        try {
          const payload = { revision: rev, latency_ms: latency(), note_only: true, note: value };
          const updated = await write(trial.position, payload);
          if (updated.current?.position === trial.position) rev = updated.current.revision;
          if (!took(trial.position, payload, updated)) throw new Error("note not saved");
          noteSaved = value;
          if (!disposed && note.value === value) tick.textContent = t("ocr_note_tick");
        } catch (error) {
          if (error instanceof ApiFailure && error.status === 401) return hooks.signedOut();
          if (!disposed) tick.textContent = t("sr_retry");
        }
      });
    };
    note?.addEventListener("input", () => { tick.textContent = ""; clearTimeout(saveTimer); saveTimer = setTimeout(autosave, 1000); });
    note?.addEventListener("blur", autosave);
    const notes = note ? h("div", { class: "hw-notes" },
      h("label", { for: "hw-note" }, t("ocr_note"), " ", tick),
      note,
      button(t("ocr_save_note"), null, () => {
        if (shownAt === null) return;
        const value = note.value;
        if (fixField) keptFix = { position: trial.position, text: fixField.value };
        clearTimeout(saveTimer);
        void chain.then(() => save(`${base}/t/${trial.position}/answer`,
          { revision: rev, latency_ms: latency(), note_only: true, note: value }, value, shownAt ?? undefined));
      }, "act quiet")) : null;
    // A flag takes one more tap: why the sample is broken (keys 1–5 while the reasons show; Esc or X closes them).
    let picking = false;
    const reasons = h("div", { class: "hw-reasons", hidden: true, role: "group", "aria-label": t("hw_flag_why") },
      h("span", { class: "hw-reasons-q" }, t("hw_flag_why")),
      ...HW_FLAG_REASONS.map((reason, i) => button(`${i + 1} · ${t(`hw_reason_${reason}`)}`, String(i + 1),
        () => send({ skip: true, flag: true, flag_reason: reason }), "act quiet hw-reason")));
    const pick = (open: boolean) => {
      picking = open;
      reasons.hidden = !open;
      if (open) reasons.querySelector<HTMLButtonElement>(".hw-reason")?.focus();
    };
    const extras = h("div", { class: "hw-extras" },
      button(t("hw_skip"), "S", () => send({ skip: true }), "act quiet"),
      review ? null : button(t("hw_flag"), "X", () => pick(!picking), "act quiet", t("hw_flag_hint")),
      review ? null : reasons);
    const hint = review ? null
      : h("p", { class: "ranking-keys hw-keys" }, t(!pair ? "hw_keys_score" : line ? "hw_keys_pair_line" : "hw_keys_pair_glyph"));

    function button(label: string, key: string | null, onclick: () => void, cls = "act", title?: string) {
      const b = h("button", { type: "button", class: cls, disabled: true, title: title ?? null, "aria-keyshortcuts": key, onclick }, label);
      buttons.push(b);
      return b;
    }

    status.textContent = t("loading");
    const credit = trial.attribution ? [h("small", { dir: "auto" }, trial.attribution)] : [];
    if (trial.kind === "letter") mount(root, bar, status, ...credit);
    else mount(root, bar, heading, ...credit, ...(prompt ? [prompt] : []), stage, ...(evidence && !pointed ? [evidence] : []),
      answers, ...(fixes ? [fixes] : []), extras, ...(notes ? [notes] : []), status, ...(hint ? [hint] : []));
    const images = prefetch(trial);
    if (next) {
      const preload = prefetch(next);
      void preload.catch(() => { if (cache.get(next.position)?.images === preload) drop(next.position); });
    }
    // Showing a system fallback would let the rendering influence the reviewer’s answer.
    void Promise.all([images, pointed ? loadPointedFont() : undefined]).then(([ready]) => {
      if (disposed || !status.isConnected) return;
      if (pointed && evidence) stage.after(evidence);
      status.textContent = noteSavedAt === null ? "" : t("ocr_note_saved");
      if (trial.kind === "letter") {
        letter = letterPanel(ready[0]!, buttons, send);
        status.before(letter.panel);
      } else if (pair) {
        ready.forEach((image, slot) => {
          const choose = button(t("hw_this_one"), line ? (slot ? "ArrowDown" : "ArrowUp") : (slot ? "ArrowRight" : "ArrowLeft"),
            () => send({ value: slot }), "act hw-choose");
          stage.append(h("figure", { class: "hw-sample" }, h("span", { class: "hw-image" }, image), choose));
        });
        answers.append(button(t("hw_tie"), "=", () => send({ value: HW_TIE }), "act hw-tie"));
      } else {
        stage.append(h("figure", { class: "hw-sample" },
          review && line ? readableLine(ready[0]!)
            : h("span", { class: line && ready[0]!.naturalHeight >= PAGE_MIN_HEIGHT ? "hw-image hw-page" : "hw-image" }, ready[0]!)));
        if (choices) {
          choices.forEach((choice, i) => answers.append(button(t(draft && choice === "reference_wrong" ? "ocr_draft_heocr_right" : `ocr_${choice}` as StringKey),
            String(i + 1), () => answer(i), choice === "reference_wrong" ? "act ocr-reference-wrong" : "act")));
          fix?.addEventListener("keydown", (event) => {
            if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); if (edited()) answer(wrong); }
          });
        } else {
          SCORE_LABELS.forEach((label, i) => {
            const b = button("", String(i + 1), () => send({ value: i + 1 }), "act hw-scorebtn");
            b.append(h("span", { class: "hw-score-n" }, String(i + 1)), h("span", { class: "hw-score-label" }, t(label)));
            answers.append(b);
          });
        }
      }
      // The first frame after the images are in, or a short timer when the tab paints rarely (a background tab).
      let armed = false;
      const arm = () => {
        if (armed || disposed || !status.isConnected) return;
        armed = true;
        shownAt = noteSavedAt ?? performance.now();
        if (noteField) noteField.disabled = busy;
        if (fixField) fixField.disabled = busy;
        buttons.forEach((b) => { b.disabled = busy; });
        letter?.refresh();
        keys = (event) => {
          const k = event.key;
          if (k === "Backspace" && previous) { void save(`${base}/t/${previous.position}/undo`, { revision: previous.revision }); return true; }
          if (letter) return false;
          if (picking) {
            if (/^[1-5]$/.test(k)) { send({ skip: true, flag: true, flag_reason: HW_FLAG_REASONS[Number(k) - 1] }); return true; }
            if (k === "Escape" || k === "x" || k === "X" || event.code === "KeyX") { pick(false); return true; }
            return false;
          }
          if (k === "s" || k === "S" || event.code === "KeyS") { send({ skip: true }); return true; }
          if (choices) {
            const index = /^[1-7]$/.test(k) ? Number(k) - 1 : -1;
            if (index < 0 || index >= choices.length) return false;
            answer(index);
            return true;
          }
          if (k === "x" || k === "X" || event.code === "KeyX") { pick(true); return true; }
          if (pair) {
            const first = line ? "ArrowUp" : "ArrowLeft", second = line ? "ArrowDown" : "ArrowRight";
            if (k === first || k === "1") { send({ value: 0 }); return true; }
            if (k === second || k === "2") { send({ value: 1 }); return true; }
            if (k === "=" || k === "0" || (!line && k === "ArrowUp")) { send({ value: HW_TIE }); return true; }
            return false;
          }
          if (/^[1-5]$/.test(k)) { send({ value: Number(k) }); return true; }
          return false;
        };
      };
      requestAnimationFrame(arm);
      setTimeout(arm, 50);
    }, (error: unknown) => {
      if (disposed || !status.isConnected) return;
      drop(trial.position);
      if (error instanceof ApiFailure && error.status === 401) return hooks.signedOut();
      status.textContent = t("sr_retry");
      status.append(" ", h("button", { type: "button", class: "act", onclick: () => void load() }, t("retry")));
    });
  }

  function keydown(event: KeyboardEvent) {
    if (!keys || event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
    // No answer is given while the enlarged image is open.
    if (document.querySelector("dialog.hw-zoom[open]")) return;
    if (keys(event)) event.preventDefault();
  }
  window.addEventListener("keydown", keydown);
  void load();
  return { el: root, dispose: () => {
    disposed = true;
    paintView?.dispose();
    window.removeEventListener("keydown", keydown);
    for (const position of [...cache.keys()]) drop(position);
  } };
}

/** Where the image outlines the reviewed line, read from its pixels (the image is a same-origin blob). */
function outline(image: HTMLImageElement): LineBox | null {
  const { naturalWidth: w, naturalHeight: h0 } = image;
  if (!w || !h0) return null;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h0;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0);
  try {
    return findLineBox(ctx.getImageData(0, 0, w, h0).data, w, h0);
  } catch {
    return null;
  }
}

/** Single-line samples are at most 124 px tall. A taller "line" sample is a page of several lines, shown at the column width. */
const PAGE_MIN_HEIGHT = 160;

/**
 * A review line at reading size: the outlined line at least 72 CSS pixels tall, so a wide line scrolls sideways
 * (starting at its right, where Hebrew starts) instead of shrinking to fit a phone. A tap opens the whole image
 * full screen with zoom.
 */
function readableLine(image: HTMLImageElement): HTMLElement {
  const box = outline(image);
  const frame = h("div", { class: "hw-image hw-readable", dir: "rtl" });
  const open = h("button", { type: "button", class: "hw-zoom-open", title: t("enlarge"), "aria-label": t("enlarge"),
    onclick: () => zoomLine(image, box) }, image);
  frame.append(open);
  const size = () => {
    const width = frame.clientWidth - 16;
    if (width <= 0) return;
    const scale = readingScale(box, { width: image.naturalWidth, height: image.naturalHeight }, width, window.innerHeight);
    image.style.width = `${Math.round(image.naturalWidth * scale)}px`;
    image.style.height = `${Math.round(image.naturalHeight * scale)}px`;
  };
  new ResizeObserver(size).observe(frame);
  return frame;
}

const ZOOM_STEPS = [1, 1.5, 2, 3, 4] as const;

/** The whole review image in a full-screen dialog: zoom in and out, scroll, Esc or Close to go back. */
function zoomLine(source: HTMLImageElement, box: LineBox | null) {
  let step = 0;
  const image = h("img", { src: source.src, alt: "" });
  const scroller = h("div", { class: "hw-zoom-scroll", dir: "rtl", tabindex: "0" }, image);
  const level = h("span", { class: "zoomlevel", dir: "ltr" });
  const render = () => {
    // Step 1 fits the dialog's width, or makes the outlined line 120 CSS pixels tall if that is larger;
    // never past 4x the image's own pixels.
    const fit = Math.max((scroller.clientWidth || window.innerWidth) / Math.max(1, source.naturalWidth),
      box ? 120 / Math.max(1, box.height) : 0);
    const scale = Math.min(4, fit * ZOOM_STEPS[step]!);
    image.style.width = `${Math.round(source.naturalWidth * scale)}px`;
    level.textContent = `${Math.round(ZOOM_STEPS[step]! * 100)}%`;
    if (box) {
      const centre = (box.y + box.height / 2) * scale;
      scroller.scrollTop = Math.max(0, centre - scroller.clientHeight / 2);
    }
  };
  const zoom = (by: number) => { step = Math.min(ZOOM_STEPS.length - 1, Math.max(0, step + by)); render(); };
  const dialog = h("dialog", { class: "hw-zoom", "aria-label": t("enlarge") },
    h("div", { class: "zoombar" },
      h("button", { type: "button", class: "act quiet", "aria-label": t("zoom_out"), onclick: () => zoom(-1) }, "−"),
      level,
      h("button", { type: "button", class: "act quiet", "aria-label": t("zoom_in"), onclick: () => zoom(1) }, "+"),
      h("button", { type: "button", class: "act", autofocus: true, onclick: () => dialog.close() }, t("close"))),
    scroller);
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "+" || event.key === "=") { event.preventDefault(); zoom(1); }
    if (event.key === "-") { event.preventDefault(); zoom(-1); }
  });
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  requestAnimationFrame(render);
}

function reviewEvidence(trial: HwTrial): HTMLElement {
  const draft = trial.review?.mode === "draft_check";
  const compare = trial.review?.mode === "pointed_compare";
  const reading = trial.prompt ?? "";
  const reference = trial.review?.reference;
  const panel = (label: StringKey, text: HTMLElement) =>
    h("p", {}, h("span", { class: "muted" }, t(label)), text);
  if (reference == null) {
    return h("div", { class: "ocr-evidence" },
      panel("ocr_label", h("bdi", { class: "ocr-pointed-label", dir: "rtl", lang: "he" }, reading.normalize("NFC"))));
  }
  const { before, after } = sides(diffText(reading.normalize("NFC"), reference.normalize("NFC")));
  // In a draft check the draft comes first, and the differences are marked only when the two readings are close:
  // marking every letter of a far-off reading hides the draft.
  const same = after.reduce((n, run) => n + (run.op === "equal" ? run.text.length : 0), 0);
  const mark = !draft || same >= 0.5 * Math.max(1, reference.length);
  const highlighted = (runs: typeof before) => h("bdi", { dir: "rtl" }, ...runs.map(({ op, text }) =>
    op === "equal" || !mark ? text : h(op === "delete" ? "del" : "ins", {}, text)));
  if (compare) {
    // Ours, then Dicta's, both pointed in the same font, the differing points marked in each.
    const pointedText = (runs: typeof before) => h("bdi", { class: "ocr-pointed-label", dir: "rtl", lang: "he" },
      ...runs.map(({ op, text }) => op === "equal" ? text : h(op === "delete" ? "del" : "ins", {}, text)));
    return h("div", { class: "ocr-evidence ocr-pointed-compare" },
      panel("ocr_compare_ours", pointedText(before)), panel("ocr_compare_dicta", pointedText(after)));
  }
  const readingPanel = panel("ocr_reading", reading ? highlighted(before) : h("span", {}, t("ocr_no_reading")));
  const referencePanel = panel(draft ? "ocr_draft" : "ocr_reference",
    draft && !reference.trim() ? h("span", {}, t("ocr_draft_empty")) : highlighted(after));
  return draft ? h("div", { class: "ocr-evidence ocr-draft-check" }, referencePanel, readingPanel)
    : h("div", { class: "ocr-evidence" }, readingPanel, referencePanel);
}
