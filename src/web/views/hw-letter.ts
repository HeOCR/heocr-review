import { HW_DIGITS, HW_LETTERS, LETTER_FLAGS, type LetterFlag } from "../../shared/hw-letter";
import { HW_SCORES } from "../../shared/hw_rating";
import { h } from "../dom";
import { t } from "../i18n";

/** Neither the intended character nor the control group is sent to the browser. */
export function letterPanel(image: HTMLImageElement, buttons: HTMLButtonElement[],
  send: (extra: Record<string, unknown>) => void) {
  let identification = "";
  let value = 0;
  const flags = new Set<LetterFlag>();
  const choices = new Map<string, HTMLButtonElement>();
  const scores = new Map<number, HTMLButtonElement>();
  function control(label: string, click: () => void, cls: string) {
    const b = h("button", { type: "button", class: cls, disabled: true, onclick: click }, label);
    buttons.push(b);
    return b;
  }
  const submit = control(t("letter_save"), () => {
    if (identification && value) send({ value, letter: { identification, flags: [...flags] } });
  }, "act primary");
  const skip = control(t("hw_skip"), () => send({ skip: true }), "act quiet");
  function refresh() {
    choices.forEach((b, key) => b.setAttribute("aria-pressed", String(key === identification)));
    scores.forEach((b, key) => b.setAttribute("aria-pressed", String(key === value)));
    submit.disabled = !identification || !value;
  }
  function picker(chars: string[], dir: string) {
    return h("div", { class: "hw-letter-grid", dir }, chars.map(key => {
      const b = control(key === "unreadable" ? t("letter_unreadable") : key,
        () => { identification = key; refresh(); }, "act quiet");
      choices.set(key, b);
      return b;
    }));
  }
  const panel = h("div", { class: "hw-letter-panel" },
    h("h1", { id: "hw-heading" }, t("letter_question")),
    h("div", { class: "hw-letter-picture" }, image),
    picker(HW_LETTERS, "rtl"), picker(HW_DIGITS, "ltr"), picker(["unreadable"], "auto"),
    h("div", { class: "hw-letter-score", role: "group", "aria-labelledby": "letter-score-title" },
      h("h2", { id: "letter-score-title" }, t("letter_realism")),
      h("div", { class: "hw-letter-grid", dir: "ltr" }, HW_SCORES.map(n => {
        const b = control(String(n), () => { value = n; refresh(); }, "act quiet");
        scores.set(n, b);
        return b;
      })),
      h("div", { class: "hw-letter-scale", dir: "ltr" }, h("bdi", {}, t("letter_low")), h("bdi", {}, t("letter_high")))),
    h("div", { class: "hw-letter-flags", role: "group", "aria-label": t("letter_optional") },
      h("span", {}, t("letter_optional")), LETTER_FLAGS.map(key => {
        const b = control(t(`letter_${key}`), () => {
          if (flags.has(key)) flags.delete(key);
          else flags.add(key);
          b.setAttribute("aria-pressed", String(flags.has(key)));
        }, "act quiet");
        b.setAttribute("aria-pressed", "false");
        return b;
      })),
    h("div", { class: "hw-letter-actions" }, skip, submit));
  return { panel, refresh };
}
