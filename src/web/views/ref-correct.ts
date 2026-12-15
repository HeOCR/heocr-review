/**
 * Reference correction (docs/runbooks/ref-correct.md): #rc lists the owner's rounds, #rc/<round> its pages by
 * disagreement, #rc/<round>/<page> the page image beside its lines. Every change saves itself. Enter confirms a line
 * and moves on, Shift+Enter adds a line below inside the same row, and the readers' variants are one tap away.
 */
import { STATUS_RANK, UNREADABLE_SPAN, type AnswerSource, type RcLine, type RcPage, type RcRound, type RcRoundSummary } from "../../shared/ref-correct";
import { ApiFailure, get, post } from "../api";
import { bdi, h, mount } from "../dom";
import { t, type StringKey } from "../i18n";
import type { ReviewHooks, ReviewScreen } from "./common";

const API = "/api/ref-correct";
const ZOOMS = [1, 1.5, 2, 3, 4];
const SAVE_DELAY_MS = 700;
const enc = encodeURIComponent;
const STATUS_LABEL: Record<RcLine["status"], StringKey> = {
  numbers: "rc_status_numbers", text: "rc_status_text", single: "rc_status_single", agreed: "rc_status_agreed",
};

function failure(root: HTMLElement, hooks: ReviewHooks, error: unknown, retry: () => void) {
  if (error instanceof ApiFailure && error.status === 401) return hooks.signedOut();
  const key: StringKey = error instanceof ApiFailure && error.status === 404 ? "rc_not_found" : "sr_retry";
  mount(root, h("p", { role: "status" }, t(key)), h("button", { type: "button", class: "act", onclick: retry }, t("retry")));
}

async function withTerms<T>(hooks: ReviewHooks, call: () => Promise<T>): Promise<T> {
  try { return await call(); }
  catch (error) {
    if (!(error instanceof ApiFailure) || error.code !== "terms_required") throw error;
    await hooks.needTerms();
    return call();
  }
}

const progress = (done: number, total: number) => h("span", { class: "rc-progress" }, t("rc_progress", { done, total }));

/** Same RTL line editor and variant selection for private pages and admitted public crops.
 * Each caller owns its save behaviour and has separate endpoints and media. */
export function referenceInput(value: string, n: number) {
  const input = h("textarea", { dir: "rtl", lang: "he", rows: 1, spellcheck: "false", "aria-label": t("rc_line", { n }) });
  input.value = value;
  return input;
}

export function readingChip(text: string, label: string, select: () => void) {
  return h("button", { type: "button", class: "rc-chip", title: label, onclick: select },
    h("span", { dir: "rtl", lang: "he" }, text), h("small", {}, label));
}

/** #rc: the rounds assigned to this reviewer. */
export function rcHomeView(hooks: ReviewHooks): ReviewScreen {
  const root = h("section", { class: "rc rc-home", "aria-labelledby": "rc-heading" });
  let disposed = false;
  async function load() {
    mount(root, h("p", { role: "status" }, t("loading")));
    try {
      const { rounds } = await withTerms(hooks, () => get<{ rounds: RcRoundSummary[] }>(API));
      if (disposed) return;
      mount(root, h("h1", { id: "rc-heading" }, t("rc_title")),
        rounds.length ? h("ul", { class: "rc-rounds" }, ...rounds.map((r) => h("li", {},
          h("a", { href: `#rc/${enc(r.id)}` }, bdi(r.title)), " ", progress(r.reviewed, r.lines),
          r.status === "closed" ? h("span", { class: "rc-badge" }, t("rc_closed")) : null)))
          : h("p", { class: "muted" }, t("rc_none")));
    } catch (error) {
      if (!disposed) failure(root, hooks, error, () => void load());
    }
  }
  void load();
  return { el: root, dispose: () => { disposed = true; } };
}

/** #rc/<round>: pages with lines left first, the most number, amount and date disagreements first. */
export function rcRoundView(roundId: string, hooks: ReviewHooks): ReviewScreen {
  const root = h("section", { class: "rc rc-queue", "aria-labelledby": "rc-heading" });
  let disposed = false;
  async function load() {
    mount(root, h("p", { role: "status" }, t("loading")));
    try {
      const { round, pages } = await withTerms(hooks, () => get<RcRound>(`${API}/r/${enc(roundId)}`));
      if (disposed) return;
      hooks.where?.(null);
      const count = (n: number, key: StringKey, cls: string) => (n ? h("span", { class: `rc-badge ${cls}` }, t(key, { n })) : null);
      mount(root,
        h("p", { class: "small" }, h("a", { href: "#rc" }, t("rc_title"))),
        h("h1", { id: "rc-heading" }, bdi(round.title)),
        h("p", {}, progress(round.reviewed, round.lines)),
        h("ol", { class: "rc-pages" }, ...pages.map((p) => h("li", { class: p.reviewed === p.lines ? "done" : "" },
          h("a", { href: `#rc/${enc(round.id)}/${enc(p.pageId)}` }, bdi(p.pageId, "ltr")), " ",
          p.language === "ara"
            ? h("span", { class: "rc-badge arabic" }, t("rc_arabic"))
            : [count(p.numberMismatches, "rc_count_numbers", "numbers"), count(p.textMismatches, "rc_count_text", "text"),
                count(p.agreedOpen, "rc_count_agreed", "agreed"), count(p.arabicLines, "rc_count_arabic", "arabic"),
                count(p.notOnPageLines, "rc_count_not_on_page", "absent")],
          progress(p.reviewed, p.lines)))));
    } catch (error) {
      if (!disposed) failure(root, hooks, error, () => void load());
    }
  }
  void load();
  return { el: root, dispose: () => { disposed = true; } };
}

interface Row {
  line: RcLine;
  el: HTMLLIElement;
  input: HTMLTextAreaElement;
  unreadable: boolean;
  arabic: boolean;
  notOnPage: boolean;
  source: AnswerSource;
  revision: number;
  timer: number | undefined;
  saving: Promise<void>;
  state: HTMLElement;
  cells: HTMLElement;
}

/** #rc/<round>/<page>: the zoomable page beside its lines in reading order. */
export function rcPageView(roundId: string, pageId: string, hooks: ReviewHooks): ReviewScreen {
  const root = h("section", { class: "rc rc-page" });
  const base = `${API}/r/${enc(roundId)}/p/${enc(pageId)}`;
  let disposed = false;
  let rows: Row[] = [];
  let zoom = 0;
  let data: RcPage | null = null;
  /** The whole page is marked as Arabic: every line counts as done and needs no work. */
  let arabicPage = false;
  const done = (row: Row) => row.revision > 0 || row.arabic || row.notOnPage || arabicPage;
  const status = h("span", { class: "rc-save", role: "status", "aria-live": "polite" });
  const counter = h("span", { class: "rc-progress" });
  const frame = h("div", { class: "rc-frame" });
  const highlight = h("div", { class: "rc-hl", hidden: true });
  const level = h("span", { class: "zoomlevel", dir: "ltr" });
  const scroller = h("div", { class: "rc-scroller", tabindex: "0", "aria-label": t("rc_image") }, frame);

  const setZoom = (next: number) => {
    zoom = Math.max(0, Math.min(ZOOMS.length - 1, next));
    frame.style.width = `${ZOOMS[zoom]! * 100}%`;
    level.textContent = `${Math.round(ZOOMS[zoom]! * 100)}%`;
  };
  const count = () => {
    counter.replaceChildren(t("rc_progress", { done: rows.filter(done).length, total: rows.length }));
  };
  const show = (row: Row) => {
    for (const r of rows) r.el.classList.toggle("focus", r === row);
    const box = row.line.box;
    if (!box || !data) return void (highlight.hidden = true);
    const { width, height } = data.page;
    highlight.hidden = false;
    highlight.style.cssText = `left:${(box[0] / width) * 100}%;top:${(box[1] / height) * 100}%;` +
      `width:${((box[2] - box[0]) / width) * 100}%;height:${((box[3] - box[1]) / height) * 100}%`;
    requestAnimationFrame(() => highlight.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" }));
  };
  const paint = (row: Row) => {
    row.el.classList.toggle("done", done(row));
    row.el.classList.toggle("arabic", row.arabic || arabicPage);
    row.el.classList.toggle("absent", row.notOnPage);
    row.el.classList.toggle("unreadable", row.unreadable);
    row.input.disabled = row.unreadable;
    const cells = row.line.kind === "table" ? row.input.value.split("|").length : 0;
    row.cells.textContent = cells ? t("rc_cells", { n: cells }) : "";
  };

  async function save(row: Row, source: AnswerSource) {
    window.clearTimeout(row.timer);
    row.timer = undefined;
    row.source = source;
    const previous = row.saving;
    row.saving = (async () => {
      await previous;
      row.state.textContent = t("rc_saving");
      try {
        const saved = await post<{ revision: number; text: string }>(`${base}/l/${row.line.n}`,
          { text: row.input.value, unreadable: row.unreadable, source: row.source, revision: row.revision });
        row.revision = saved.revision;
        if (document.activeElement !== row.input) row.input.value = saved.text;
        row.state.textContent = "✓";
        status.textContent = t("rc_saved");
        paint(row);
        count();
      } catch (error) {
        row.state.textContent = "!";
        if (error instanceof ApiFailure && error.status === 401) return hooks.signedOut();
        status.textContent = t(error instanceof ApiFailure && error.status === 409 ? "rc_stale" : "rc_save_failed");
      }
    })();
    return row.saving;
  }
  const later = (row: Row) => {
    window.clearTimeout(row.timer);
    row.state.textContent = "…";
    row.timer = window.setTimeout(() => void save(row, "edited"), SAVE_DELAY_MS);
  };
  const focusRow = (index: number) => {
    const row = rows[index];
    if (!row) return;
    if (row.input.disabled) row.el.querySelector<HTMLButtonElement>("button")?.focus();
    else row.input.focus();
    row.el.scrollIntoView({ block: "nearest" });
    show(row);
  };
  /** The next line with no answer, number disagreements first. */
  const nextOpen = () => {
    const open = rows.filter((r) => !done(r))
      .sort((a, b) => STATUS_RANK[a.line.status] - STATUS_RANK[b.line.status] || a.line.n - b.line.n);
    if (open[0]) focusRow(rows.indexOf(open[0]));
    else status.textContent = t("rc_page_done");
  };

  function rowFor(line: RcLine, readers: RcPage["page"]["readers"]): Row {
    const input = referenceInput(line.answer?.text ?? line.proposed, line.n);
    const row: Row = {
      line, input, unreadable: line.answer?.unreadable ?? false, arabic: line.language === "ara", notOnPage: line.notOnPage, source: line.answer?.source ?? "accepted",
      revision: line.answer?.revision ?? 0, timer: undefined, saving: Promise.resolve(),
      state: h("span", { class: "rc-state", "aria-hidden": "true" }, line.answer ? "✓" : ""),
      cells: h("span", { class: "rc-cells" }), el: h("li"),
    };
    const fit = () => { input.style.height = "auto"; input.style.height = `${input.scrollHeight + 2}px`; };
    input.addEventListener("input", () => { fit(); paint(row); later(row); });
    input.addEventListener("focus", () => show(row));
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      void save(row, row.source === "chip" || row.source === "edited" ? row.source : "accepted");
      focusRow(rows.indexOf(row) + 1);
    });
    // The distinct readings with the readers that gave each.
    const variants = new Map<string, string[]>();
    line.variants.forEach((v, i) => { if (v !== null) variants.set(v, [...(variants.get(v) ?? []), readers[i]?.label ?? "?"]); });
    const missing = line.variants.flatMap((v, i) => (v === null ? [readers[i]?.label ?? "?"] : []));
    const chips = variants.size > 1 || (variants.size === 1 && line.status !== "agreed" && line.variants.length > 1)
      ? [...variants].map(([text, who]) => readingChip(text, who.join(", "), () => {
          input.value = text;
          row.unreadable = false;
          fit();
          paint(row);
          void save(row, "chip");
        }))
      : [];
    row.el = h("li", { class: `rc-row ${line.status}`, "data-n": line.n },
      h("div", { class: "rc-meta" }, h("b", { dir: "ltr" }, String(line.n)),
        h("span", { class: `rc-badge ${line.status}` }, t(STATUS_LABEL[line.status])),
        line.kind === "table" ? h("span", { class: "rc-badge" }, t("rc_table")) : null, row.cells,
        missing.length && variants.size ? h("span", { class: "muted small" }, t("rc_missing", { who: missing.join(", ") })) : null,
        row.state),
      input,
      chips.length ? h("div", { class: "rc-chips" }, ...chips) : null,
      h("div", { class: "rc-actions" },
        h("button", { type: "button", class: "act small", onclick: () => {
          void save(row, row.source === "chip" || row.source === "edited" ? row.source : "accepted");
          focusRow(rows.indexOf(row) + 1);
        } }, t("rc_confirm")),
        h("button", { type: "button", class: "act small quiet", "aria-pressed": String(row.unreadable), onclick: (event: Event) => {
          row.unreadable = !row.unreadable;
          (event.currentTarget as HTMLElement).setAttribute("aria-pressed", String(row.unreadable));
          paint(row);
          void save(row, row.source);
        } }, t("rc_unreadable")),
        h("button", { type: "button", class: "act small quiet", title: t("rc_span_hint"), onclick: () => {
          const at = input.selectionStart ?? input.value.length;
          input.setRangeText(UNREADABLE_SPAN, at, input.selectionEnd ?? at, "end");
          input.focus();
          fit();
          later(row);
        } }, UNREADABLE_SPAN),
        h("button", { type: "button", class: "act small quiet rc-arabic", "aria-pressed": String(row.arabic), title: t("rc_line_arabic_hint"),
          onclick: (event: Event) => void markLine(row, event.currentTarget as HTMLButtonElement) }, t("rc_arabic")),
        h("button", { type: "button", class: "act small quiet rc-absent", "aria-pressed": String(row.notOnPage), title: t("rc_not_on_page_hint"),
          onclick: (event: Event) => void markAbsent(row, event.currentTarget as HTMLButtonElement) }, t("rc_not_on_page"))));
    requestAnimationFrame(fit);
    paint(row);
    return row;
  }

  /** Marks one line as Arabic or back. Its answer, if any, is left as it is. */
  async function markLine(row: Row, button: HTMLButtonElement) {
    button.disabled = true;
    try {
      const { language } = await post<{ language: "ara" | null }>(`${base}/l/${row.line.n}/language`, { language: row.arabic ? null : "ara" });
      row.arabic = language === "ara";
      button.setAttribute("aria-pressed", String(row.arabic));
      paint(row);
      count();
      status.textContent = t(row.arabic ? "rc_line_arabic_set" : "rc_line_arabic_unset", { n: row.line.n });
    } catch (error) {
      if (error instanceof ApiFailure && error.status === 401) return hooks.signedOut();
      status.textContent = t("rc_save_failed");
    } finally {
      button.disabled = false;
    }
  }

  /** Marks one line as not on the page (the readers invented it), or back. Its answer, if any, is left as it is. */
  async function markAbsent(row: Row, button: HTMLButtonElement) {
    button.disabled = true;
    try {
      const { notOnPage } = await post<{ notOnPage: boolean }>(`${base}/l/${row.line.n}/not-on-page`, { notOnPage: !row.notOnPage });
      row.notOnPage = notOnPage;
      button.setAttribute("aria-pressed", String(notOnPage));
      paint(row);
      count();
      status.textContent = t(notOnPage ? "rc_not_on_page_set" : "rc_not_on_page_unset", { n: row.line.n });
    } catch (error) {
      if (error instanceof ApiFailure && error.status === 401) return hooks.signedOut();
      status.textContent = t("rc_save_failed");
    } finally {
      button.disabled = false;
    }
  }

  /** Marks the whole page as Arabic or back. Pending edits are saved first; no answer is changed. */
  async function markPage(button: HTMLButtonElement) {
    button.disabled = true;
    try {
      await Promise.all(rows.map((r) => (r.timer !== undefined ? save(r, "edited") : r.saving)));
      const { language } = await post<{ language: "ara" | null }>(`${base}/language`, { language: arabicPage ? null : "ara" });
      await load(false);
      status.textContent = t(language === "ara" ? "rc_page_arabic_set" : "rc_page_arabic_unset");
    } catch (error) {
      button.disabled = false;
      if (error instanceof ApiFailure && error.status === 401) return hooks.signedOut();
      status.textContent = t("rc_save_failed");
    }
  }

  async function acceptAgreed(button: HTMLButtonElement) {
    button.disabled = true;
    try {
      await Promise.all(rows.map((r) => (r.timer !== undefined ? save(r, "edited") : r.saving)));
      const { accepted } = await post<{ accepted: number }>(`${base}/accept-agreed`);
      status.textContent = t("rc_accepted", { n: accepted });
      await load(false);
    } catch (error) {
      button.disabled = false;
      if (error instanceof ApiFailure && error.status === 401) return hooks.signedOut();
      status.textContent = t("rc_save_failed");
    }
  }

  async function load(first = true) {
    if (first) mount(root, h("p", { role: "status" }, t("loading")));
    try {
      const page = await withTerms(hooks, () => get<RcPage>(base));
      if (disposed) return;
      data = page;
      arabicPage = page.page.language === "ara";
      hooks.where?.(page.page.pageId);
      const readers = page.page.readers;
      rows = page.lines.map((line) => rowFor(line, readers));
      const agreedOpen = rows.filter((r) => r.line.status === "agreed" && !done(r)).length;
      const open = page.round.status === "open";
      const img = h("img", { src: `${base}/image`, alt: t("rc_image"), width: page.page.width, height: page.page.height, draggable: "false", decoding: "async" });
      frame.replaceChildren(img, highlight);
      setZoom(zoom);
      const accept = h("button", { type: "button", class: "act", disabled: !open || !agreedOpen }, t("rc_accept_agreed", { n: agreedOpen }));
      accept.addEventListener("click", () => void acceptAgreed(accept));
      const arabic = h("button", { type: "button", class: "act quiet rc-arabic", "aria-pressed": String(arabicPage), disabled: !open },
        t(arabicPage ? "rc_page_arabic_undo" : "rc_page_arabic"));
      arabic.addEventListener("click", () => void markPage(arabic));
      mount(root,
        h("header", { class: "rc-head" },
          h("a", { href: `#rc/${enc(roundId)}`, class: "small" }, bdi(page.round.title)),
          h("h1", {}, bdi(page.page.pageId, "ltr")), counter, status,
          h("div", { class: "rc-tools" }, accept, arabic,
            h("button", { type: "button", class: "act quiet", onclick: nextOpen }, t("rc_next_line")),
            page.next ? h("a", { class: "act quiet", href: `#rc/${enc(roundId)}/${enc(page.next)}` }, t("rc_next_page")) : null),
          h("p", { class: "muted small" }, t("rc_readers", { who: readers.map((r) => r.label).join(", ") }),
            open ? null : h("b", {}, " · ", t("rc_closed"))),
          arabicPage ? h("p", { class: "rc-note" }, t("rc_page_arabic_note")) : null),
        h("div", { class: "rc-split" },
          h("div", { class: "rc-image" },
            h("div", { class: "zoombar" },
              h("button", { type: "button", class: "small", "aria-label": t("rc_zoom_out"), onclick: () => setZoom(zoom - 1) }, "−"),
              level,
              h("button", { type: "button", class: "small", "aria-label": t("rc_zoom_in"), onclick: () => setZoom(zoom + 1) }, "+")),
            scroller),
          h("ol", { class: `rc-lines${arabicPage ? " arabic" : ""}` }, ...rows.map((r) => r.el))));
      if (!open) for (const r of rows) r.el.querySelectorAll<HTMLButtonElement | HTMLTextAreaElement>("button, textarea").forEach((c) => { c.disabled = true; });
      count();
      if (first) nextOpen();
    } catch (error) {
      if (!disposed) failure(root, hooks, error, () => void load());
    }
  }

  const keys = (event: KeyboardEvent) => {
    if (!event.altKey) return;
    if (event.key === "=" || event.key === "+") setZoom(zoom + 1);
    else if (event.key === "-") setZoom(zoom - 1);
    else return;
    event.preventDefault();
  };
  document.addEventListener("keydown", keys);
  void load();
  return {
    el: root,
    dispose: () => {
      disposed = true;
      document.removeEventListener("keydown", keys);
      // Anything still waiting for its delay is saved on the way out.
      for (const r of rows) if (r.timer !== undefined) void save(r, "edited");
    },
  };
}
