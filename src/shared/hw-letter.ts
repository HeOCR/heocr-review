export const HW_LETTERS = [..."אבגדהוזחטיכךלמםנןסעפףצץקרשת"];
export const HW_DIGITS = [..."0123456789"];
export const LETTER_FLAGS = ["extra_stroke", "broken_stroke", "proportions", "different_letter", "printed"] as const;
export type LetterFlag = typeof LETTER_FLAGS[number];
export interface LetterAnswer {
  identification: string;
  flags: LetterFlag[];
}

export function isCharacter(x: unknown): x is string {
  return typeof x === "string" && (HW_LETTERS.includes(x) || HW_DIGITS.includes(x));
}

export function isLetterAnswer(x: unknown): x is LetterAnswer {
  if (!x || typeof x !== "object" || Array.isArray(x)) return false;
  const { identification, flags } = x as Partial<LetterAnswer>;
  return Object.keys(x).length === 2 && (isCharacter(identification) || identification === "unreadable") &&
    Array.isArray(flags) && flags.length <= LETTER_FLAGS.length && new Set(flags).size === flags.length &&
    flags.every(flag => LETTER_FLAGS.includes(flag));
}
