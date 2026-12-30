export const TASK_KINDS = ["handwriting","glyph","letter","pair","niqqud","correct","transcribe","verify"] as const;
export type TaskKind = typeof TASK_KINDS[number];
export function taskKind(s: string): s is TaskKind {
  return (TASK_KINDS as readonly string[]).includes(s);
}
export const PLENARY_PREFIX = "plenary-lines-";
export const TASK_WINDOW = 200;
export const TASK_SET = 10;
export interface TaskSummary { kind: TaskKind; queued: number; reserve: number }
export interface TaskCard {
  attribution?: string; id: string; ticket: string; kind: TaskKind; images: string[];
  prompt: string | null; variant: string | null;
}
export interface MediaSlice { offset: number; length: number; sha256: string }
export function taskObject(pin: string) {
  return `public-contribution/tasks/${pin}.bin`;
}

/** Only permanently retired, publicly admitted examples. No ticket or task identifier. */
export interface TrialLine { image: string; readings: [string, string]; correct: 0 | 1 }
