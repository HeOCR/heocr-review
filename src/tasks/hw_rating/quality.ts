import { ratingStimulus } from "./schema";

export type QualityAnswer = {rater_id:string;item_a:string;item_b:string|null;prompt:string|null;reference_text:string|null;
  value:number|null;reference_wrong:number;skipped:number;dropped_at:number|null;answered_at:number|null};

export function raterQuality(rows: QualityAnswer[]) {
  const raters = new Map<string,{dropped:boolean;checks:Map<string,string[]>}>();
  for (const row of rows) {
    let rater = raters.get(row.rater_id);
    if (!rater) {
      rater = {dropped:row.dropped_at !== null,checks:new Map()};
      raters.set(row.rater_id,rater);
    }
    if (row.answered_at === null || row.skipped || (row.value === null && !row.reference_wrong)) continue;
    const key = ratingStimulus(row.item_a,row.item_b,row.prompt,row.reference_text);
    const choice = row.reference_wrong ? "reference_wrong" : row.item_b === null ? String(row.value) :
      row.value === 0 ? `winner:${row.item_a}` : row.value === 1 ? `winner:${row.item_b}` : "tie";
    const results = rater.checks.get(key) ?? [];
    results.push(choice);
    rater.checks.set(key,results);
  }
  return [...raters].map(([rater,{dropped,checks}]) => {
    const pairs = [...checks.values()].filter(values => values.length === 2);
    const agreements = pairs.filter(([first,second]) => first === second).length;
    return {rater,dropped,repeat_pairs:pairs.length,agreements,consistency:pairs.length ? agreements / pairs.length : null};
  });
}
