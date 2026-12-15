import { HW_DIGITS, HW_LETTERS, LETTER_FLAGS, type LetterAnswer } from "../../shared/hw-letter";
import type { hwExport } from "./schema";

type Rating = ReturnType<typeof hwExport>;
type Observation = LetterAnswer & { value: number; target: string; synthetic: boolean };

function summarize(rows: Observation[]) {
  const scores = rows.reduce((n, r) => n + r.value, 0);
  const correct = rows.filter(r => r.identification === r.target).length;
  const flags = LETTER_FLAGS.map(flag => ({ flag, count: rows.filter(r => r.flags.includes(flag)).length }))
    .filter(f => f.count).sort((a, b) => b.count - a.count);
  return { n: rows.length, correct, identification_rate: rows.length ? correct / rows.length : null,
    mean_score: rows.length ? scores / rows.length : null, flags };
}

/** Private aggregates. Keep a repeat for reliability only, even when the first presentation was skipped. */
export function letterReport(data: Rating, dropped: Set<string>) {
  const items = new Map(data.items.map(i => [i.item_id, i.meta as { target: string; synthetic: boolean }]));
  const observations: Observation[] = [];
  const first = new Map<string, LetterAnswer | null>();
  let pairs = 0, agreed = 0, skipped = 0;
  for (const answer of [...data.answers].sort((a, b) => a.position - b.position)) {
    if (answer.kind !== "letter" || dropped.has(answer.rater)) continue;
    const key = JSON.stringify([answer.rater, answer.item_a]);
    const previous = first.get(key);
    if (previous !== undefined) {
      if (previous && answer.letter) {
        pairs++;
        if (answer.letter.identification === previous.identification) agreed++;
      }
      continue;
    }
    first.set(key, answer.letter ?? null);
    if (answer.skipped || !answer.letter || answer.score === null) { skipped++; continue; }
    const { target, synthetic } = items.get(answer.item_a)!;
    observations.push({ target, synthetic, ...answer.letter, value: answer.score });
  }
  const alphabet = [...HW_LETTERS, ...HW_DIGITS];
  const responses = [...alphabet, "unreadable"];
  const synthetic = observations.filter(o => o.synthetic);
  const real = observations.filter(o => !o.synthetic);
  const realMean = summarize(real).mean_score;
  const matrix = (rows: Observation[]) => Object.fromEntries(alphabet.map(target =>
    [target, Object.fromEntries(responses.map(key => [key, rows.filter(o => o.target === target && o.identification === key).length]))]));
  return {
    skipped, repeat_pairs: pairs, repeat_identification_matches: agreed,
    synthetic: summarize(synthetic), controls: summarize(real),
    confusion: { synthetic: matrix(synthetic), controls: matrix(real) },
    letters: alphabet.map(target => {
      const generated = summarize(synthetic.filter(r => r.target === target));
      const controls = summarize(real.filter(r => r.target === target));
      return { target, synthetic: generated, controls,
        versus_all_controls: generated.mean_score !== null && realMean !== null ? generated.mean_score - realMean : null,
        mean_difference: generated.mean_score !== null && controls.mean_score !== null
        ? generated.mean_score - controls.mean_score : null };
    }),
  };
}
