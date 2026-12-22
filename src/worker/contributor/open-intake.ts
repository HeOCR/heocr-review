import { OPEN_CONSENT, OPEN_CONSENT_VERSION, openConsentHash } from "../../shared/open-contribution";
import type { ContributorSplit } from "../../shared/contributor";
import type { Ctx } from "../api";
import { randomId } from "../crypto";
import { openContributionEnabled } from "../open-contribution";
import { gone, hash, pinnedJSON, type Manifest, type Task, type Writer } from "./config";

export const openSheetPrefix = "public-contribution/intake/sheets/";
const digest = /^[0-9a-f]{64}$/;
const token = /^[A-Za-z0-9_-]{1,64}$/;
type IntakeTask = Extract<Task,{kind:"form"|"handwriting"}> & {sheetSha256:string};
const copy = {
  he:{text:OPEN_CONSENT.he.body,sha256:openConsentHash("he")},
  en:{text:OPEN_CONSENT.en.body,sha256:openConsentHash("en")},
};

async function validTask(value: unknown): Promise<boolean> {
  const t = value as IntakeTask | null;
  if (!t || typeof t.id !== "string" || !token.test(t.id) || typeof t.page !== "string" || !token.test(t.page) ||
      !digest.test(t.sheetSha256 ?? "")) return false;
  if (t.kind === "form") return t.pack === "FORMS-INV" && t.variant === "worksheet" &&
    /^FI-(0[1-9]|1[0-9]|20)-L(0[1-9]|10)-P0[12]$/.test(t.page) && digest.test(t.referenceSha256 ?? "");
  return t.kind === "handwriting" && typeof t.rights === "string" && /^(PD|CC0-1\.0): \S/.test(t.rights) && t.rights.length <= 240 &&
    Array.isArray(t.sentences) && t.sentences.length >= 1 && t.sentences.length <= 30 &&
    t.sentences.every(s => typeof s === "string" && Boolean(s.trim()) && s.length <= 220 && !/[\p{Cc}\p{Cf}]/u.test(s)) &&
    await hash(t.sentences.join("\n")) === t.promptSha256;
}

export function openIntakeConfigured(ctx: Ctx) {
  return openContributionEnabled(ctx.env,ctx.url) && ctx.env.CONTRIBUTOR_APP_ENABLED === "1" &&
    Boolean(ctx.env.TRAIN_CAPTURE_MEDIA && digest.test(ctx.env.OPEN_INTAKE_CONFIG_SHA256 ?? "") &&
      digest.test(ctx.env.OPEN_INTAKE_ADMISSION_SHA256 ?? ""));
}

export async function openTrainConsent(ctx: Ctx, actor: string) {
  const consent = await ctx.env.DB.prepare(`SELECT language,copy_sha256,accepted_at FROM open_contribution_consents
    WHERE reviewer_id=?1 AND version=?2`).bind(actor,OPEN_CONSENT_VERSION)
    .first<{language:"he"|"en";copy_sha256:string;accepted_at:number}>();
  if (!consent || copy[consent.language]?.sha256 !== consent.copy_sha256) return null;
  if (await ctx.env.DB.prepare("SELECT 1 FROM hw_rater_drops WHERE rater_id=?1").bind(actor).first()) return null;
  return consent;
}

export const openTrainWriterId = async (actor: string) => "cw-"+(await hash(`open-contribution:${actor}`)).slice(0,32);

/** Train, except for the writers of the adult page's packs: all they send is dev. SQL over the writer id in ?1. */
const openSplitSQL = "CASE WHEN EXISTS (SELECT 1 FROM adult_pack_writers WHERE writer_id=?1) THEN 'dev' ELSE 'train' END";

/** The split of a live open enrolment, which decides the bucket of every photo; null without one. */
export const openEnrolmentSplit = (db: D1Database, writerId: string) => db.prepare(
  "SELECT split FROM contributor_enrolments WHERE writer_id=? AND open_contribution=1 AND withdrawn_at IS NULL")
  .bind(writerId).first<ContributorSplit>("split");

export async function openIntakeWriter(ctx: Ctx, actor: string) {
  if (!openIntakeConfigured(ctx)) return null;
  const consent = await openTrainConsent(ctx, actor);
  if (!consent) return null;
  const bucket = ctx.env.TRAIN_CAPTURE_MEDIA!;
  const pin = ctx.env.OPEN_INTAKE_CONFIG_SHA256!, admissionPin = ctx.env.OPEN_INTAKE_ADMISSION_SHA256!;
  const [rawPlan,rawAdmission] = await Promise.all([
    pinnedJSON(bucket,"open-intake",pin,64*1024),pinnedJSON(bucket,"open-intake-admissions",admissionPin,64*1024),
  ]);
  const plan = rawPlan as {schema?:string;split?:string;public?:boolean;tasks?:IntakeTask[]} | null;
  const admission = rawAdmission as {schema?:string;manifest_sha256?:string;assets?:Record<string,string>} | null;
  if (plan?.schema !== "heocr.open_intake.v1" || plan.split !== "TRAIN" || plan.public !== true ||
      !Array.isArray(plan.tasks) || !plan.tasks.length || plan.tasks.length > 20 ||
      !(await Promise.all(plan.tasks.map(validTask))).every(Boolean) || new Set(plan.tasks.map(t => t.id)).size !== plan.tasks.length ||
      admission?.schema !== "heocr.public_intake_admission.v1" || admission.manifest_sha256 !== pin || !admission.assets) throw gone();
  const pins = new Set(plan.tasks.flatMap(t => t.kind === "form" ? [t.sheetSha256,t.referenceSha256] : [t.sheetSha256]));
  if (Object.keys(admission.assets).length !== pins.size ||
      ![...pins].every(sha => ["synthetic","train_cc0","train_pd"].includes(admission.assets![sha]!))) throw gone();
  const id = await openTrainWriterId(actor);
  const split = (await ctx.env.DB.prepare(`SELECT ${openSplitSQL} AS split`).bind(id).first<ContributorSplit>("split"))!;
  const writer: Writer = {id,writerAccount:actor,guardianAccount:null,ageBand:"18_plus",split,tasks:plan.tasks};
  const manifest: Manifest = {schema:"heocr.contributor.v1",approval:{evalSplitSha256:admissionPin,leadGo:"open-intake"},
    policy:{licence:"cc0_open",version:OPEN_CONSENT_VERSION,guardian:copy,assent:copy},writers:[writer]};
  return {writer,manifest,consent};
}

/** The person's own adult enrolment. A guardian gets one too: it rests on the adult consent they accepted for themselves,
 * never on the consent they gave for a child, and each enrolment has its own receipt and withdrawal. */
export async function enrolOpenIntake(ctx: Ctx, entry: {
  writer: Pick<Writer, "id" | "writerAccount">;
  consent: NonNullable<Awaited<ReturnType<typeof openTrainConsent>>>;
}) {
  const {writer,consent} = entry;
  await ctx.env.DB.prepare(`INSERT INTO contributor_enrolments
    (writer_id,writer_account,age_band,split,receipt,assent_version,assent_sha256,assent_at,open_contribution)
    SELECT ?1,?2,'18_plus',${openSplitSQL},?3,?4,?5,?6,1 WHERE NOT EXISTS (
      SELECT 1 FROM contributor_enrolments WHERE writer_account=?2 AND writer_id<>?1)
    ON CONFLICT(writer_id) DO UPDATE SET assent_version=excluded.assent_version,assent_sha256=excluded.assent_sha256,
      assent_at=excluded.assent_at WHERE writer_account=?2 AND open_contribution=1 AND withdrawn_at IS NULL
      AND (assent_version IS NOT ?4 OR assent_sha256 IS NOT ?5)`).bind(writer.id,writer.writerAccount,randomId("cw-withdraw-",16),
    `${OPEN_CONSENT_VERSION}:cc0_open`,consent.copy_sha256,new Date(consent.accepted_at).toISOString()).run();
}
