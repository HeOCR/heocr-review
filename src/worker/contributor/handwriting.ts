import { handwritingAgeBands, handwritingSets, kidsAgeBands, type ContributorSplit, type HandwritingOffer, type HandwritingSet } from "../../shared/contributor";
import type { Ctx } from "../api";
import { base64url, base64urlDecode, hmacSha256, hmacVerify, randomId, requireSecret } from "../crypto";
import { HttpError, json, readJson } from "../http";
import { enforce } from "../ratelimit";
import { gone, hash, invalid, parseContributorManifest, pinnedJSON, submissionBucket, type Manifest, type Task, type Writer } from "./config";

const digest = /^[a-f0-9]{64}$/;
const splits = ["train", "dev", "eval_open"] as const;
const pairing = /^(cw-[a-f0-9]{32})\.([A-Za-z0-9_-]{43})$/;
const invite = /^[a-f0-9]{32}$/;
const maxWriters = 50;
const calibrationLine = 30;
const attemptLimit = { bucket: "handwriting-enrol", max: 8, windowS: 60 };
const noStore = { "cache-control": "private, no-store", "cdn-cache-control": "no-store" };
type Sheets = Record<HandwritingSet, Extract<Task, { kind: "handwriting" }>[]>;
type Plan = {
  schema: "heocr.handwriting_signup.v1";
  approval: Manifest["approval"] & { allocationAmendmentSha256: string };
  policy: Manifest["policy"];
  writerLimit: number;
  capacity: { split: ContributorSplit; max: number }[];
  setsBySplit: Partial<Record<ContributorSplit, HandwritingSet[]>>;
  lineRoles: { "30": "calibration" };
  invites: string[];
  cohort?: { sha256: string; maxUses: number; expiresAt: string };
  /** Kids' cohort (restricted-eval #960, amendment 3): the pinned per-band slot list. Absent = kids' collection OFF. */
  kids?: { slotsSha256: string };
  sheets: Sheets;
};
type KidsBand = typeof kidsAgeBands[number];
type KidsSlots = Record<KidsBand, ContributorSplit[]>;
/** Amendment 3's 8-sheet packs: the primary set (roster set_id) and the allowed second sets (TRAIN: the kid's pick). */
export const KIDS_PACKS = {
  train: { primary: "E", second: ["A", "B"] },
  dev: { primary: "C", second: ["G"] },
  eval_open: { primary: "D", second: ["F"] },
} as const satisfies Record<ContributorSplit, { primary: HandwritingSet; second: readonly HandwritingSet[] }>;
export const KIDS_ORDER_PREFIX = "20261125:hw3-kids-order:";
const kidsSlotSplit = { TRAIN: "train", DEV: "dev", TEST: "eval_open" } as const;
const isKidsBand = (band: unknown): band is KidsBand => kidsAgeBands.some(b => b === band);
type RosterRow = {
  ordinal: number; writer: string; ageBand: typeof handwritingAgeBands[number]; set: HandwritingSet; split: ContributorSplit;
  slot: number | null; second: HandwritingSet | null;
};

function validExpiry(value: string) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().replace(/\.000Z$/, "Z") === value.replace(/\.000Z$/, "Z");
}

function splitForSets(plan: Plan) {
  const bySet = new Map<HandwritingSet, ContributorSplit>();
  if (!plan.setsBySplit || Object.keys(plan.setsBySplit).length !== plan.capacity.length) throw gone();
  for (const {split} of plan.capacity) {
    const sets = plan.setsBySplit[split];
    if (!Array.isArray(sets) || !sets.length) throw gone();
    for (const set of sets) {
      if (!handwritingSets.includes(set) || bySet.has(set)) throw gone();
      bySet.set(set,split);
    }
  }
  if (plan.kids) for (const [split,pack] of Object.entries(KIDS_PACKS) as [ContributorSplit,(typeof KIDS_PACKS)[ContributorSplit]][]) {
    for (const set of [pack.primary,...pack.second]) {
      const old = bySet.get(set);
      if (old && old !== split) throw gone();
      bySet.set(set,split);
    }
  }
  const sheetSets = Object.keys(plan.sheets);
  if (sheetSets.length !== bySet.size || sheetSets.some(set => !bySet.has(set as HandwritingSet))) throw gone();
  return bySet;
}

/** The pinned kids_slots_v1.json (eval's bytes, by sha), as splits per band. */
async function kidsSlots(bucket: R2Bucket, pin: string): Promise<KidsSlots> {
  const file = await pinnedJSON(bucket, "handwriting-kids-slots", pin, 16 * 1024) as
    { schema?: string; bands?: Record<string, unknown> } | null;
  const bands = file?.bands;
  if (file?.schema !== "heocr.handwriting_v3.kids_slots.v1" || !bands || Object.keys(bands).length !== 2) throw gone();
  const out = {} as KidsSlots;
  for (const band of kidsAgeBands) {
    const list = bands[band.replace("_","-")];
    if (!Array.isArray(list) || !list.length || list.length > maxWriters ||
        !list.every(v => typeof v === "string" && Object.hasOwn(kidsSlotSplit, v))) throw gone();
    out[band] = list.map(v => kidsSlotSplit[v as keyof typeof kidsSlotSplit]);
  }
  return out;
}

/** A kid's 8 sheets in seeded order: rank each page by sha256(seed + ":" + page), seed = sha256(prefix + writer code). */
export async function kidsSheetOrder<T extends { page: string }>(writer: string, tasks: T[], prefix = KIDS_ORDER_PREFIX): Promise<T[]> {
  const seed = await hash(prefix + writer);
  const keyed = await Promise.all(tasks.map(async task => [await hash(seed + ":" + task.page), task] as const));
  return keyed.sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0).map(([,task]) => task);
}

export async function handwritingPlan(ctx: Ctx) {
  const env = ctx.env;
  const pin = env.CONTRIBUTOR_HANDWRITING_CONFIG_SHA256;
  if (!pin) return null;
  if (!digest.test(pin) || !env.TRAIN_CAPTURE_MEDIA || env.CONTRIBUTOR_CONFIG_SHA256) throw gone();
  const plan = await pinnedJSON(env.TRAIN_CAPTURE_MEDIA, "handwriting-signup", pin, 128 * 1024) as Plan | null;
  if (plan?.schema !== "heocr.handwriting_signup.v1" ||
      typeof plan.approval?.allocationAmendmentSha256 !== "string" || !digest.test(plan.approval.allocationAmendmentSha256) ||
      plan.lineRoles?.[calibrationLine] !== "calibration" || Object.keys(plan.lineRoles).length !== 1 ||
      !Number.isInteger(plan.writerLimit) ||
      plan.writerLimit < 1 || plan.writerLimit > maxWriters || !Array.isArray(plan.capacity) ||
      plan.capacity.length < 1 || plan.capacity.length > splits.length ||
      plan.capacity.some(entry => !entry || !splits.includes(entry.split) ||
        !Number.isInteger(entry.max) || entry.max < 1 || entry.max > maxWriters ||
        !submissionBucket(env, entry.split)) ||
      new Set(plan.capacity.map(entry => entry.split)).size !== plan.capacity.length ||
      plan.capacity.reduce((total, entry) => total + entry.max, 0) < plan.writerLimit ||
      !Array.isArray(plan.invites) || plan.invites.length > maxWriters ||
      !plan.invites.every(value => typeof value === "string" && digest.test(value)) ||
      new Set(plan.invites).size !== plan.invites.length ||
      (plan.cohort === undefined ? !plan.invites.length : !plan.cohort ||
        typeof plan.cohort.sha256 !== "string" || !digest.test(plan.cohort.sha256) ||
        plan.invites.includes(plan.cohort.sha256) || !Number.isInteger(plan.cohort.maxUses) ||
        plan.cohort.maxUses < 1 || plan.cohort.maxUses > maxWriters || !validExpiry(plan.cohort.expiresAt)) ||
      !plan.sheets || typeof plan.sheets !== "object" ||
      (plan.kids !== undefined && (!plan.kids || typeof plan.kids.slotsSha256 !== "string" || !digest.test(plan.kids.slotsSha256)))) throw gone();
  const splitBySet = splitForSets(plan);
  const kids = plan.kids ? await kidsSlots(env.TRAIN_CAPTURE_MEDIA, plan.kids.slotsSha256) : null;
  if (kids && Object.values(kids).flat().some(split => !submissionBucket(env, split))) throw gone();
  // Reuse the approved terms and handwriting-sheet validation for every page in the set.
  const writers = handwritingSets.filter(set => splitBySet.has(set)).map((set, i) => {
    const tasks = plan.sheets[set];
    if (!Array.isArray(tasks) || tasks.length !== 4 ||
        tasks.some((task, j) => task?.kind !== "handwriting" || task.page !== `HW-V3-${set}0${j + 1}` ||
          task.id !== task.page)) throw gone();
    return { id: "cw-" + String(i).repeat(32), writerAccount: "rv_" + String(i).repeat(8),
      guardianAccount: null, ageBand: "18_plus", split: splitBySet.get(set)!, tasks };
  });
  const sheetPins = writers.flatMap(writer => writer.tasks.map(task => task.sheetSha256));
  if (new Set(sheetPins).size !== sheetPins.length) throw gone();
  const manifest = await parseContributorManifest({schema:"heocr.contributor.v1",approval:plan.approval,policy:plan.policy,writers});
  // Sheet hashes alone cannot detect a sentence shared by two otherwise distinct sheets.
  const lineSplits = new Map<string,ContributorSplit>();
  const calibration = writers[0]!.tasks[0]!.sentences[calibrationLine - 1];
  for (const writer of writers) for (const task of writer.tasks) {
    if (task.sentences[calibrationLine - 1] !== calibration) throw gone();
    for (const sentence of task.sentences.slice(0,calibrationLine - 1)) {
      const line = sentence.normalize("NFC").trim().replace(/\s+/gu," ");
      const split = lineSplits.get(line);
      if (split && split !== writer.split) throw gone();
      lineSplits.set(line,writer.split);
    }
  }
  return { plan, pin, splitBySet, kids, manifest: { ...manifest, writers: [] as Writer[] } };
}

export type HandwritingPlan = NonNullable<Awaited<ReturnType<typeof handwritingPlan>>>;

// The server determines the split before consulting set loads. Use the same
// selection in the offer read and in the write so a stale offer cannot move a writer.
const offerScope = `split_room AS (
    SELECT json_extract(choice.value,'$.split') AS split
    FROM json_each(?2) AS choice
    LEFT JOIN contributor_handwriting_roster r ON r.split=json_extract(choice.value,'$.split') AND r.config_sha256=?1
      AND r.kids_slot IS NULL
    GROUP BY choice.key HAVING COUNT(r.split) < json_extract(choice.value,'$.max')
    ORDER BY COUNT(r.split), choice.key LIMIT 1
  ), set_loads AS (
    SELECT split_room.split, choices.value AS set_id, COUNT(r.set_id) AS uses
    FROM split_room JOIN json_each(?3, '$.' || split_room.split) AS choices
    LEFT JOIN contributor_handwriting_roster r ON r.set_id=choices.value AND r.split=split_room.split AND r.config_sha256=?1
      AND r.kids_slot IS NULL
    GROUP BY split_room.split, choices.key
  ), offer AS (
    SELECT split,set_id FROM set_loads
    WHERE uses=(SELECT MIN(uses) FROM set_loads)
      AND (SELECT COUNT(*) FROM contributor_handwriting_roster WHERE config_sha256=?1 AND kids_slot IS NULL) < ?4
      AND (SELECT COUNT(*) FROM contributor_handwriting_roster WHERE config_sha256=?1 AND invite_sha256=?5) < ?6
      AND NOT EXISTS (SELECT 1 FROM contributor_handwriting_revoked_invites WHERE config_sha256=?1 AND invite_sha256=?5)
      AND EXISTS (SELECT 1 FROM reviewers WHERE id=?7 AND handwriting_opted_out=0)
      AND NOT EXISTS (SELECT 1 FROM contributor_enrolments WHERE writer_account=?7 OR guardian_account=?7)
  )`;

export async function handwritingOptedOut(ctx: Ctx, actor: string) {
  return (await ctx.env.DB.prepare("SELECT handwriting_opted_out FROM reviewers WHERE id=?")
    .bind(actor).first<number>("handwriting_opted_out")) === 1;
}

/** One attempt limit for every cohort's invitation, counted before the code is looked at. */
export async function readInvitation(ctx: Ctx, actor: string) {
  enforce(attemptLimit, actor, ctx.now);
  return readJson(ctx.request);
}

async function invitation(ctx: Ctx, signup: HandwritingPlan, actor: string, body: Record<string, unknown>) {
  const { inviteCode, ageBand } = body;
  if (typeof inviteCode !== "string" || !invite.test(inviteCode) || !handwritingAgeBands.some(band => band === ageBand)) throw invalid();
  const pin = await hash(inviteCode);
  const cohort = signup.plan.cohort?.sha256 === pin ? signup.plan.cohort : null;
  if (cohort ? Date.parse(cohort.expiresAt) <= ctx.now : !signup.plan.invites.includes(pin)) throw gone();
  const args = [signup.pin, JSON.stringify(signup.plan.capacity), JSON.stringify(signup.plan.setsBySplit),
    signup.plan.writerLimit, pin, cohort?.maxUses ?? 1, actor] as const;
  return { body, args, ageBand };
}

const unavailable = () => new HttpError(409,"handwriting_slot_unavailable");

// Kids: the next unused slot of the band, in signup order. Withdrawn kids keep their roster row, so a slot is never reused.
const kidsGuards = `(SELECT COUNT(*) FROM contributor_handwriting_roster WHERE config_sha256=?1 AND invite_sha256=?2) < ?3
    AND NOT EXISTS (SELECT 1 FROM contributor_handwriting_revoked_invites WHERE config_sha256=?1 AND invite_sha256=?2)
    AND EXISTS (SELECT 1 FROM reviewers WHERE id=?4 AND handwriting_opted_out=0)
    AND NOT EXISTS (SELECT 1 FROM contributor_enrolments WHERE writer_account=?4 OR guardian_account=?4)`;

async function kidsSlot(ctx: Ctx, signup: HandwritingPlan, band: KidsBand, args: readonly unknown[]) {
  const row = await ctx.env.DB.prepare(`SELECT
      (SELECT COALESCE(MAX(kids_slot),0)+1 FROM contributor_handwriting_roster WHERE config_sha256=?1 AND age_band=?5) AS slot,
      (${kidsGuards}) AS open`).bind(signup.pin,args[4],args[5],args[6],band).first<{slot:number;open:number}>();
  const split = row?.open === 1 ? signup.kids![band][row.slot - 1] : undefined;
  if (!row || !split) throw unavailable();
  return { slot: row.slot, split };
}
const kidsOffer = (split: ContributorSplit): HandwritingOffer =>
  ({ split, sets: split === "train" ? [...KIDS_PACKS.train.second] : [KIDS_PACKS[split].primary] });

export async function handwritingOffer(ctx: Ctx, signup: HandwritingPlan, actor: string, body: Record<string, unknown>): Promise<HandwritingOffer> {
  const { args, ageBand } = await invitation(ctx,signup,actor,body);
  if (isKidsBand(ageBand)) {
    // Every minor goes through the kids' block (amendment 3); with no kids block pinned, minors cannot enrol.
    if (!signup.kids) throw unavailable();
    return kidsOffer((await kidsSlot(ctx,signup,ageBand,args)).split);
  }
  const { results } = await ctx.env.DB.prepare(`WITH ${offerScope} SELECT split,set_id FROM offer ORDER BY set_id`)
    .bind(...args).all<{split:ContributorSplit;set_id:HandwritingSet}>();
  if (!results.length) throw unavailable();
  return { split:results[0]!.split, sets:results.map(row => row.set_id) };
}

export async function handwritingSignup(ctx: Ctx, signup: HandwritingPlan, actor: string, body: Record<string, unknown>) {
  const { args, ageBand } = await invitation(ctx,signup,actor,body);
  const { split, set } = body;
  if (!splits.includes(split as ContributorSplit) || !handwritingSets.includes(set as HandwritingSet)) throw invalid();
  const db = ctx.env.DB;
  const writer = randomId("cw-", 16);
  const existing = await db.prepare(`SELECT e.writer_id AS writer FROM contributor_enrolments e
    JOIN contributor_handwriting_roster r ON r.writer_id=e.writer_id
    WHERE writer_account=? AND config_sha256=?`).bind(actor,signup.pin).first<{writer:string}>();
  if (existing) return existing.writer;
  if (isKidsBand(ageBand)) {
    if (!signup.kids) throw unavailable();
    const { slot, split: slotSplit } = await kidsSlot(ctx,signup,ageBand,args);
    const offer = kidsOffer(slotSplit);
    if (split !== slotSplit || !offer.sets.includes(set as HandwritingSet)) throw unavailable();
    const pack = KIDS_PACKS[slotSplit];
    const second = slotSplit === "train" ? set as HandwritingSet : pack.second[0];
    const [assigned] = await db.batch([
      db.prepare(`INSERT INTO contributor_handwriting_roster
          (config_sha256,invite_sha256,writer_id,set_id,age_band,split,kids_slot,kids_second_set)
        SELECT ?1,?2,?6,?7,?5,?8,?9,?10 WHERE ${kidsGuards}
          AND ?9=(SELECT COALESCE(MAX(kids_slot),0)+1 FROM contributor_handwriting_roster WHERE config_sha256=?1 AND age_band=?5)
        ON CONFLICT DO NOTHING`)
        .bind(signup.pin,args[4],args[5],args[6],ageBand,writer,pack.primary,slotSplit,slot,second),
      db.prepare(`INSERT INTO contributor_enrolments(writer_id,writer_account,age_band,split,receipt)
        SELECT writer_id,?,age_band,split,? FROM contributor_handwriting_roster WHERE writer_id=?`)
        .bind(actor,randomId("cw-withdraw-",16),writer),
    ]);
    if (assigned?.meta.changes !== 1) throw unavailable();
    return writer;
  }
  const [assigned] = await db.batch([
    db.prepare(`WITH ${offerScope}
      INSERT INTO contributor_handwriting_roster(config_sha256,invite_sha256,writer_id,set_id,age_band,split)
      SELECT ?1,?5,?8,set_id,?9,split FROM offer WHERE split=?10 AND set_id=?11
      ON CONFLICT DO NOTHING`)
      .bind(...args,writer,ageBand,split,set),
    db.prepare(`INSERT INTO contributor_enrolments(writer_id,writer_account,age_band,split,receipt)
      SELECT writer_id,?,age_band,split,? FROM contributor_handwriting_roster WHERE writer_id=?`)
      .bind(actor,randomId("cw-withdraw-",16),writer),
  ]);
  if (assigned?.meta.changes !== 1) throw unavailable();
  return writer;
}

/** Record a revocation without changing the pinned plan or existing writers. */
export async function revokeHandwritingInvite(ctx: Ctx, signup: HandwritingPlan | null, actor: string,
    family: { pin: string; plan: { invite: { sha256: string } } } | null = null) {
  if (!(ctx.env.ADMIN_REVIEWER_IDS??"").split(",").map(id=>id.trim()).includes(actor)) throw gone();
  const { sha256 } = await readJson(ctx.request);
  if (typeof sha256 !== "string" || !digest.test(sha256)) throw invalid();
  const pin = family && sha256 === family.plan.invite.sha256 ? family.pin :
    signup && (sha256 === signup.plan.cohort?.sha256 || signup.plan.invites.includes(sha256)) ? signup.pin : null;
  if (!pin) throw gone();
  await ctx.env.DB.prepare(`INSERT INTO contributor_handwriting_revoked_invites(config_sha256,invite_sha256,revoked_at)
    VALUES(?,?,?) ON CONFLICT DO NOTHING`).bind(pin,sha256,new Date(ctx.now).toISOString()).run();
  return json({revoked:true},200,noStore);
}

const pairingMessage = (pin: string, writer: string) => `handwriting-guardian/v1/${pin}/${writer}`;
export async function guardianCode(ctx: Ctx, pin: string, writer: string) {
  const signature = await hmacSha256(requireSecret(ctx.env.SESSION_SECRET,"SESSION_SECRET"),pairingMessage(pin,writer));
  return writer + "." + base64url(signature);
}

export async function acceptGuardian(ctx: Ctx, signup: HandwritingPlan, actor: string) {
  enforce(attemptLimit, actor, ctx.now);
  const { code, accept, lang, version, sha256 } = await readJson(ctx.request);
  const match = typeof code === "string" && pairing.exec(code);
  if (!match || accept !== true || (lang !== "he" && lang !== "en")) throw invalid();
  const writer = match[1]!, signature = match[2]!;
  if (base64url(base64urlDecode(signature)) !== signature ||
      !await hmacVerify(requireSecret(ctx.env.SESSION_SECRET,"SESSION_SECRET"),
        pairingMessage(signup.pin,writer),base64urlDecode(signature))) throw gone();
  const policy = signup.manifest.policy;
  if (version !== policy.version || sha256 !== policy.guardian[lang].sha256) throw new HttpError(409,"consent_changed");
  const result = await ctx.env.DB.prepare(`UPDATE contributor_enrolments
    SET guardian_account=?1,guardian_version=?2,guardian_sha256=?3,guardian_at=?4
    WHERE writer_id=?5 AND age_band<>'18_plus' AND guardian_account IS NULL AND withdrawn_at IS NULL
      AND EXISTS(SELECT 1 FROM contributor_handwriting_roster WHERE writer_id=?5 AND config_sha256=?6)
      AND EXISTS (SELECT 1 FROM reviewers WHERE id=?1 AND handwriting_opted_out=0)
      AND NOT EXISTS(SELECT 1 FROM contributor_enrolments WHERE writer_account=?1 AND open_contribution=0)`)
    .bind(actor,policy.version+":"+policy.licence,sha256,new Date(ctx.now).toISOString(),writer,signup.pin).run();
  if (result.meta.changes !== 1) throw gone();
  return writer;
}

export async function selfWriters(ctx: Ctx, signup: HandwritingPlan, actor: string) {
  const rows = await ctx.env.DB.prepare(`SELECT e.writer_id AS id, e.writer_account AS writerAccount,
      e.guardian_account AS guardianAccount, r.age_band AS ageBand, r.split, r.set_id AS "set",
      r.kids_slot AS slot, r.kids_second_set AS second
    FROM contributor_handwriting_roster r JOIN contributor_enrolments e USING(writer_id)
    WHERE r.config_sha256=? AND (writer_account=? OR guardian_account=?) ORDER BY r.ordinal`)
    .bind(signup.pin,actor,actor).all<Omit<Writer,"tasks">&{set:HandwritingSet;slot:number|null;second:HandwritingSet|null}>();
  return Promise.all(rows.results.map(async ({set,slot,second,...writer}) => {
    if (signup.splitBySet.get(set) !== writer.split) throw gone();
    if (slot === null && second === null) return {...writer,tasks:signup.plan.sheets[set]};
    if (!validKidsRow(signup,{ageBand:writer.ageBand as RosterRow["ageBand"],set,split:writer.split,slot,second})) throw gone();
    return {...writer,tasks:await kidsSheetOrder(writer.id,[...signup.plan.sheets[set],...signup.plan.sheets[second!]])};
  }));
}

/** A kid's roster row matches the pinned slot list and amendment 3's pack for its split. */
function validKidsRow(signup: HandwritingPlan, row: Pick<RosterRow,"ageBand"|"set"|"split"|"slot"|"second">) {
  if (!signup.kids || !isKidsBand(row.ageBand) || row.slot === null || row.second === null) return false;
  const pack = KIDS_PACKS[row.split] as { primary: HandwritingSet; second: readonly HandwritingSet[] };
  return signup.kids[row.ageBand][row.slot - 1] === row.split && pack.primary === row.set && pack.second.includes(row.second);
}

// Adult rows keep the v1 shape, so earlier pins still verify; kids' rows add their slot and second set.
const snapshot = (pin: string, rows: RosterRow[]) =>
  JSON.stringify({schema:"heocr.handwriting_roster.v1",configSha256:pin,rows:rows.map(({ordinal,writer,ageBand,set,split,slot,second}) =>
    ({ordinal,writer,ageBand,set,split,...(slot === null ? {} : {slot,second})}))}) + "\n";

export async function handwritingRoster(ctx: Ctx, signup: HandwritingPlan) {
  const db = ctx.env.DB;
  const rows = (await db.prepare(`SELECT ordinal,writer_id AS writer,age_band AS ageBand,set_id AS "set",split,
      kids_slot AS slot,kids_second_set AS second
    FROM contributor_handwriting_roster WHERE config_sha256=? ORDER BY ordinal`).bind(signup.pin).all<RosterRow>()).results;
  const adults = rows.filter(row => row.slot === null && row.second === null);
  if (adults.length > signup.plan.writerLimit ||
      rows.some(row => signup.splitBySet.get(row.set) !== row.split || !handwritingAgeBands.includes(row.ageBand)) ||
      rows.some(row => (row.slot !== null || row.second !== null) && !validKidsRow(signup,row)) ||
      signup.plan.capacity.some(({split,max}) => adults.filter(row => row.split === split).length > max)) throw gone();
  const prior = await db.prepare(`SELECT roster_sha256,through_ordinal FROM contributor_handwriting_pins
    WHERE config_sha256=? ORDER BY through_ordinal DESC LIMIT 1`).bind(signup.pin)
    .first<{roster_sha256:string;through_ordinal:number}>();
  if (prior && await hash(snapshot(signup.pin,rows.filter(row => row.ordinal <= prior.through_ordinal))) !== prior.roster_sha256) throw gone();
  const previousSha256 = prior?.roster_sha256 ?? null;
  if (ctx.request.method === "GET") {
    const canonical = snapshot(signup.pin,rows);
    return json({canonical, sha256:await hash(canonical), previousSha256, throughOrdinal:rows.at(-1)?.ordinal ?? 0}, 200, noStore);
  }
  const body = await readJson(ctx.request);
  if (!Number.isSafeInteger(body.throughOrdinal) || !rows.some(row => row.ordinal === body.throughOrdinal) ||
      typeof body.sha256 !== "string" || !digest.test(body.sha256)) throw invalid();
  const through = body.throughOrdinal as number;
  if (body.previousSha256 !== previousSha256 || through <= (prior?.through_ordinal ?? 0) ||
      await hash(snapshot(signup.pin,rows.filter(row => row.ordinal <= through))) !== body.sha256)
    throw new HttpError(409,"handwriting_roster_changed");
  const result = await db.prepare(`INSERT INTO contributor_handwriting_pins
    (roster_sha256,config_sha256,through_ordinal,previous_sha256,pinned_at)
    SELECT ?1,?2,?3,?4,?5 WHERE ?4 IS
      (SELECT roster_sha256 FROM contributor_handwriting_pins WHERE config_sha256=?2 ORDER BY through_ordinal DESC LIMIT 1)
    ON CONFLICT DO NOTHING`).bind(body.sha256,signup.pin,through,previousSha256,new Date(ctx.now).toISOString()).run();
  if (result.meta.changes !== 1) throw new HttpError(409,"handwriting_roster_changed");
  return json({sha256:body.sha256,throughOrdinal:through}, 200, noStore);
}
