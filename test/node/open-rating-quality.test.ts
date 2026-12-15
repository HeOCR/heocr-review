import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { readPublicAdmission } from "../../scripts/import-hw-rating";
import { raterQuality, type QualityAnswer } from "../../src/tasks/hw_rating/quality";
import { manifestProblems } from "../../src/tasks/hw_rating/schema";

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

it("requires an exact, complete release admission and limits comparable repeats",() => {
  const items = Array.from({length:19},(_,i) => ({item_id:`i${i}`,unit:"line" as const,path:`images/i${i}.png`,sha256:sha(`i${i}`)}));
  const trials = items.map((item,i) => ({trial_id:`t${i}`,kind:"score" as const,item_a:item.item_id}));
  const round = {schema:"hw_rating_manifest.v1" as const,session_id:"fixture",title:"fixture",items,
    trials:[...trials,{...trials[0]!,trial_id:"repeat"}]};
  expect(manifestProblems(round,true)).toEqual([]);
  expect(manifestProblems({...round,trials:[...round.trials,{...trials[1]!,trial_id:"excess"}]},true)).toContain(
    "at most 5% of trials may repeat the same stimulus once");
  const proofs = Object.fromEntries(items.map(i => [i.item_id,{sha256:i.sha256,origin:"synthetic"}]));
  const pin = sha(JSON.stringify(round));
  const receipt = {schema:"heocr.public_round_admission.v1",session_id:round.session_id,manifest_sha256:pin,items:proofs};
  const admitted = Buffer.from(JSON.stringify(receipt));
  expect(() => readPublicAdmission(admitted,sha(admitted.toString()),round,pin)).not.toThrow();
  proofs.i0!.origin = "dev";
  const denied = Buffer.from(JSON.stringify(receipt));
  expect(() => readPublicAdmission(denied,sha(denied.toString()),round,pin)).toThrow(/admit every image/);
});

it("compares logical choices on repeated pairs and preserves a dropped rater",() => {
  const result: QualityAnswer = {rater_id:"rv_11111111",item_a:"a",item_b:"b",prompt:null,reference_text:null,
    value:0,reference_wrong:0,skipped:0,dropped_at:10,answered_at:1};
  expect(raterQuality([result,{...result,item_a:"b",item_b:"a",value:1}])).toEqual([
    {rater:"rv_11111111",dropped:true,repeat_pairs:1,agreements:1,consistency:1},
  ]);
  expect(raterQuality([result,{...result,skipped:1}])[0]?.consistency).toBeNull();
});

it("excludes DEV labels and requires visible CC BY credit while refusing unsupported licences and splits",async()=>{
  const {publicOrigin}=await import("../../src/shared/public-round");
  expect(publicOrigin("dev_pd","dev",undefined)).toBe(false);
  expect(publicOrigin("train_pd","dev",undefined)).toBe(false);
  expect(publicOrigin("synthetic","test",undefined)).toBe(false);
  expect(publicOrigin("cc_by_nc","train",undefined)).toBe(false);
  expect(publicOrigin("cc_by","train",undefined)).toBe(false);
  expect(publicOrigin("cc_by","dev","Example artist · https://creativecommons.org/licenses/by/4.0/")).toBe(false);
  expect(publicOrigin("cc_by","train","Example artist · https://creativecommons.org/licenses/by/4.0/")).toBe(true);
});

it("requires synthetic admission as well as a synthetic declaration for blind letters", () => {
  const item = {item_id:"a",path:"images/a.png",unit:"glyph" as const,sha256:sha("a"),
    meta:{task:"blind_letter",synthetic:true,split:"train",target:"ם",source_id:"fresh"}};
  const round = {schema:"hw_rating_manifest.v1" as const,session_id:"letters",title:"fixture",items:[item],
    trials:[{trial_id:"t",kind:"letter" as const,item_a:"a"}]};
  const pin = sha(JSON.stringify(round));
  const check = (origin: string) => {
    const body = JSON.stringify({schema:"heocr.public_round_admission.v1",session_id:round.session_id,
      manifest_sha256:pin,items:{a:{sha256:item.sha256,origin,attribution:"Study credit"}}});
    return readPublicAdmission(Buffer.from(body),sha(body),round,pin);
  };
  expect(check("synthetic")).toBe("Study credit");
  expect(() => check("train_pd")).toThrow(/admit every image/);
});
