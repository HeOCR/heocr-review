import PROMPTS from "../shared/adult-prompts.v1_2.json";
import { ADULT_SHEETS, type AdultPrompt } from "../shared/adult";

/** Prompts safe to show on screen: the ten Hebrew Wikinews prompts (CC BY) stay on the printed sheets, which credit them. */
export const onScreenPrompts = (): AdultPrompt[] => PROMPTS.filter(p => p.cc0).map(({ id, text }) => ({ id, text }));

/** The prompt ids on printed sheet `n` (1-based), as make_pdf.py cuts them: eight a sheet, in id order. */
export const sheetPromptIds = (n: number): string[] =>
  Number.isInteger(n) && n >= 1 && n <= ADULT_SHEETS ? PROMPTS.slice((n - 1) * 8, n * 8).map(p => p.id) : [];
export const knownPrompt = (id: string) => PROMPTS.some(p => p.id === id);

export const PROMPT_COUNT = PROMPTS.length;
export const sheetCount = Math.ceil(PROMPTS.length / 8) === ADULT_SHEETS ? ADULT_SHEETS : (() => { throw new Error("ADULT_SHEETS does not match the prompt data"); })();
