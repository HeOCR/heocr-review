/**
 * Pick 1 of 4 aggregation: a one-coin Dawid-Skene model. Each rater has one accuracy; a wrong answer is spread evenly over the
 * other classes. Classes are the item's candidates plus "none" (the last class). "Can't tell" answers are left out: they say nothing.
 * Known-answer items fix their class, so they set the raters' accuracies and are never themselves aggregated.
 * Accuracies are smoothed with a Beta(PRIOR_RIGHT, PRIOR_WRONG) prior so a rater with two answers is not trusted blindly.
 */
export interface DSAnswer {item: string; rater: string; /** 0..classes-1 */ label: number}
export interface DSItem {id: string; classes: number; /** Known answer, if any. */ gold?: number}
export interface DSResult {
  items: Map<string, {label: number; probability: number; answers: number}>;
  accuracy: Map<string, number>;
}
const PRIOR_RIGHT = 3, PRIOR_WRONG = 1, ITERATIONS = 30;

export function dawidSkene(items: DSItem[], answers: DSAnswer[]): DSResult {
  const byItem = new Map<string, DSAnswer[]>(), byId = new Map(items.map(it => [it.id, it]));
  for (const a of answers) {
    const it = byId.get(a.item);
    if (!it || !Number.isInteger(a.label) || a.label < 0 || a.label >= it.classes) continue;
    byItem.set(a.item, [...(byItem.get(a.item) ?? []), a]);
  }
  const raters = [...new Set(answers.map(a => a.rater))];
  const accuracy = new Map(raters.map(r => [r, PRIOR_RIGHT / (PRIOR_RIGHT + PRIOR_WRONG)]));
  const posterior = new Map<string, number[]>();
  const point = (it: DSItem, c: number) => Array.from({length: it.classes}, (_, k) => (k === c ? 1 : 0));
  const mean = (it: DSItem) => Array.from({length: it.classes}, () => 1 / it.classes);

  for (let step = 0; step < ITERATIONS; step++) {
    // E step: the class posterior of every item from the current accuracies.
    for (const it of items) {
      if (it.gold !== undefined) { posterior.set(it.id, point(it, it.gold)); continue; }
      const log = Array.from({length: it.classes}, () => 0);
      for (const a of byItem.get(it.id) ?? []) {
        const acc = accuracy.get(a.rater)!, wrong = Math.log((1 - acc) / Math.max(1, it.classes - 1)), right = Math.log(acc);
        for (let c = 0; c < it.classes; c++) log[c]! += c === a.label ? right : wrong;
      }
      const top = Math.max(...log), weights = log.map(x => Math.exp(x - top)), total = weights.reduce((x, y) => x + y, 0);
      posterior.set(it.id, weights.map(w => w / total));
    }
    // M step: each rater's expected right answers, smoothed.
    const right = new Map<string, number>(), seen = new Map<string, number>();
    for (const [id, list] of byItem) {
      const post = posterior.get(id) ?? mean(byId.get(id)!);
      for (const a of list) {
        right.set(a.rater, (right.get(a.rater) ?? 0) + post[a.label]!);
        seen.set(a.rater, (seen.get(a.rater) ?? 0) + 1);
      }
    }
    for (const r of raters)
      accuracy.set(r, (PRIOR_RIGHT + (right.get(r) ?? 0)) / (PRIOR_RIGHT + PRIOR_WRONG + (seen.get(r) ?? 0)));
  }
  const out = new Map<string, {label: number; probability: number; answers: number}>();
  for (const it of items) {
    if (it.gold !== undefined) continue;
    const post = posterior.get(it.id) ?? mean(it);
    let best = 0;
    post.forEach((p, k) => { if (p > post[best]!) best = k; });
    out.set(it.id, {label: best, probability: post[best]!, answers: byItem.get(it.id)?.length ?? 0});
  }
  return {items: out, accuracy};
}
