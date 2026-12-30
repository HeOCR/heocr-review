import { completeLines } from "./complete-lines";
import { pickAnswer, pickCrop, pickItem, pickNext, pickPublicAnswer, pickPublicCrop, pickPublicNext } from "./pick-one";
import { hasPublicHwOperator, isPublicHw, publicHw, publicHwMaintenance } from "./public-handwriting";
import { addPublicHwPrivacy } from "./public-handwriting/page";
import { hasPh1OperatorBearer, isPh1Path, ph1Intake } from "./ph1";
import { hasPh2OperatorBearer, isPh2Path, ph2Intake } from "./ph2";
import { contributeIntake, hasContributeOperatorBearer, isContributePath } from "./contribute";
import { contributor, guardContributorLegacy, isContributorAPI } from "./contributor";
import { hasRosterBearer, ROSTER_OPERATOR_PATH, rosterOperator } from "./contributor/roster-operator";
import { sweepRead, sweepWrite, sweepImage } from "./page-sweep";
import { handwriting, isHandwritingPath } from "./handwriting";
import { isCapturePath, registeredCaptures } from "./registered-captures";
import { blockedAssetPath, RESTRICTED_MEDIA_PATH } from "./restricted_reference";
import * as api from "./api";
import { startGithub } from "./auth/github";
import * as tasks from "./public-tasks";
import * as hw from "./hw-rating";
import * as rc from "./ref-correct";
import { board } from "./private-board";
import type { Ctx } from "./api";
import type { Env } from "./env";
import { HttpError, errorResponse, json } from "./http";
import { isD1QuotaError, secondsToUtcMidnight } from "./ratelimit";
import { openContributionEnabled } from "./open-contribution";
import { adultCount, adultState, adultUpload } from "./adult";
import { notebookIssue, notebookPage, notebookPrompts, notebookUpload } from "./notebook";

type Handler = (ctx: Ctx, ...params: string[]) => Promise<Response>;

const int = (s: string) => (/^\d{1,15}$/.test(s) ? Number(s) : NaN);
const OLD_CONTRIBUTION_PATH = /^\/(?:app\/contribut|(?:app\/)?uploads?(?:\.html)?(?:\/|$))/i;

const ROUTES: [string, RegExp, Handler][] = [
  ["GET", /^\/api\/config$/, (c) => api.config(c)],
  ["POST", /^\/api\/auth\/logout$/, (c) => api.signOut(c)],
  ["GET", /^\/api\/auth\/github\/start$/, (c) => startGithub(c)],
  ["GET", /^\/api\/auth\/github\/callback$/, (c) => api.githubCallback(c)],
  ["POST", /^\/api\/auth\/([a-z]+)$/, (c, p) => api.signIn(c, p!)],
  ["GET", /^\/api\/complete-lines\/(owner|public)\/next$/, (c,s)=>completeLines(c,s!)],
  ["GET", /^\/api\/complete-lines\/(owner|public)\/([a-f0-9]{64})\/image$/, (c,s,p)=>completeLines(c,s!,p!)],
  ["POST", /^\/api\/complete-lines\/(owner|public)\/([a-f0-9]{64})\/answer$/, (c,s,p)=>completeLines(c,s!,p!)],
  ["GET", /^\/api\/pick-one\/public\/next$/, (c)=>pickPublicNext(c)],
  ["GET", /^\/api\/pick-one\/public\/([A-Za-z0-9._-]+)\/crop$/, (c,i)=>pickPublicCrop(c,i!)],
  ["POST", /^\/api\/pick-one\/public\/([A-Za-z0-9._-]+)\/answer$/, (c,i)=>pickPublicAnswer(c,i!)],
  ["GET", /^\/api\/pick-one\/([a-z0-9-]+)\/next$/, (c,r)=>pickNext(c,r!)],
  ["GET", /^\/api\/pick-one\/([a-z0-9-]+)\/([A-Za-z0-9._-]+)$/, (c,r,i)=>pickItem(c,r!,i!)],
  ["GET", /^\/api\/pick-one\/([a-z0-9-]+)\/([A-Za-z0-9._-]+)\/crop$/, (c,r,i)=>pickCrop(c,r!,i!)],
  ["POST", /^\/api\/pick-one\/([a-z0-9-]+)\/([A-Za-z0-9._-]+)\/answer$/, (c,r,i)=>pickAnswer(c,r!,i!)],
  ["GET", /^\/api\/public-tasks$/, (c) => tasks.catalogue(c)],
  ["GET", /^\/api\/public-tasks\/trial$/, (c) => tasks.trial(c)],
  ["GET", /^\/api\/public-tasks\/progress$/, (c) => tasks.progress(c)],
  ["GET", /^\/api\/public-tasks\/([a-z]+)\/next$/, (c,kind) => tasks.next(c,kind!)],
  ["POST", /^\/api\/public-tasks\/([a-f0-9]{64})\/answer$/, (c,id) => tasks.answer(c,id!)],
  ["GET", /^\/api\/me$/, (c) => api.getMe(c)],
  ["POST", /^\/api\/me\/terms$/, (c) => api.acceptTerms(c)],
  ["POST", /^\/api\/me\/open-consent$/, (c) => api.acceptOpenConsent(c)],
  ["GET", /^\/api\/adult\/count$/, (c) => adultCount(c)],
  ["GET", /^\/api\/adult$/, (c) => adultState(c)],
  ["POST", /^\/api\/adult\/photo$/, (c) => adultUpload(c)],
  ["GET", /^\/api\/notebook$/, (c) => notebookPrompts(c)],
  ["POST", /^\/api\/notebook\/pages$/, (c) => notebookIssue(c)],
  ["GET", /^\/api\/notebook\/pages\/(NB-[A-F0-9]{12})$/, (c, code) => notebookPage(c, code!)],
  ["POST", /^\/api\/notebook\/pages\/(NB-[A-F0-9]{12})\/photo$/, (c, code) => notebookUpload(c, code!)],
  ["POST", /^\/api\/me\/display-name$/, (c) => api.setDisplayName(c)],
  ["GET", /^\/api\/batches$/, (c) => api.batches(c)],
  ["GET", /^\/api\/page-sweep\/([A-Za-z0-9._-]{1,100})\/next$/, (c, b) => sweepRead(c, b!)],
  ["GET", /^\/api\/page-sweep\/([A-Za-z0-9._-]{1,100})\/pages\/(\d+)$/, (c, b, p) => sweepRead(c, b!, int(p!))],
  ["GET", /^\/api\/page-sweep\/([A-Za-z0-9._-]{1,100})\/pages\/(\d+)\/image$/, (c, b, p) => sweepImage(c, b!, int(p!))],
  ["POST", /^\/api\/page-sweep\/([A-Za-z0-9._-]{1,100})\/pages\/(\d+)$/, (c, b, p) => sweepWrite(c, b!, int(p!))],
  ["GET", /^\/api\/batches\/([A-Za-z0-9._-]{1,100})\/next$/, (c, b) => api.next(c, b!)],
  ["POST", /^\/api\/batches\/([A-Za-z0-9._-]{1,100})\/skips\/clear$/, (c, b) => api.clearSkips(c, b!)],
  ["POST", /^\/api\/batches\/([A-Za-z0-9._-]{1,100})\/pages\/(\d+)\/check$/, (c, b, i) => api.checkPage(c, b!, int(i!))],
  ["POST", /^\/api\/batches\/([A-Za-z0-9._-]{1,100})\/pages\/(\d+)\/lines$/, (c, b, i) => api.addPageLine(c, b!, int(i!))],
  ["POST", /^\/api\/batches\/([A-Za-z0-9._-]{1,100})\/pages\/(\d+)\/done$/, (c, b, i) => api.finishPage(c, b!, int(i!))],
  ["DELETE", /^\/api\/batches\/([A-Za-z0-9._-]{1,100})\/added-lines\/(pl-[0-9a-f]{16})$/, (c, b, l) => api.removePageLine(c, b!, l!)],
  ["GET", /^\/api\/proposals\/(\d+)$/, (c, id) => api.showProposal(c, int(id!))],
  ["GET", new RegExp(`^${RESTRICTED_MEDIA_PATH}/proposals/(\\d+)/(crop|page)$`), (c, id, kind) => api.restrictedProposalImage(c, int(id!), kind as "crop" | "page")],
  ["GET", new RegExp(`^${RESTRICTED_MEDIA_PATH}/batches/([A-Za-z0-9._-]{1,100})/pages/(\\d+)$`), (c, b, i) => api.restrictedCompletenessImage(c, b!, int(i!))],
  ["GET", /^\/api\/proposals\/(\d+)\/proofread-region$/, (c, id) => api.proofreadRegion(c, int(id!), false)],
  ["GET", new RegExp(`^${RESTRICTED_MEDIA_PATH}/proposals/(\\d+)/region$`), (c, id) => api.proofreadRegion(c, int(id!), true)],
  ["POST", /^\/api\/proposals\/(\d+)\/proofread-region\/lines$/, (c, id) => api.writeProofreadLine(c, int(id!))],
  ["DELETE", /^\/api\/proposals\/(\d+)\/proofread-region\/lines\/(pl-[0-9a-f]{16})$/, (c, id, line) => api.writeProofreadLine(c, int(id!), line)],
  ["POST", /^\/api\/proposals\/(\d+)\/decision$/, (c, id) => api.decide(c, int(id!))],
  ["POST", /^\/api\/proposals\/(\d+)\/skip$/, (c, id) => api.skip(c, int(id!))],
  ["PUT", /^\/api\/proposals\/(\d+)\/draft$/, (c, id) => api.saveDraft(c, int(id!))],
  ["DELETE", /^\/api\/proposals\/(\d+)\/draft$/, (c, id) => api.clearDraft(c, int(id!))],
  ["GET", /^\/api\/page-paste-train\/([A-Za-z0-9._-]{1,100})\/next$/, (c, b) => api.trainingNext(c, b!)],
  ["GET", /^\/api\/page-paste-train\/([A-Za-z0-9._-]{1,100})\/pages\/(\d+)$/, (c, b, i) => api.trainingRead(c, b!, int(i!))],
  ["POST", /^\/api\/page-paste-train\/([A-Za-z0-9._-]{1,100})\/pages\/(\d+)$/, (c, b, i) => api.trainingSave(c, b!, int(i!))],
  ["GET", /^\/api\/page-paste-train\/([A-Za-z0-9._-]{1,100})\/pages\/(\d+)\/image$/, (c, b, i) => api.trainingImage(c, b!, int(i!))],
  ["POST", /^\/api\/synth-realism\/([A-Za-z0-9._-]{1,100})\/next$/, (c, b) => api.synthNext(c, b!)],
  ["POST", /^\/api\/synth-realism\/([A-Za-z0-9._-]{1,100})\/trials\/(sr-[0-9a-f]{32})\/choice$/, (c, b, r) => api.synthChoice(c, b!, r!)],
  ["POST", /^\/api\/synth-realism\/([A-Za-z0-9._-]{1,100})\/trials\/(sr-[0-9a-f]{32})\/feedback$/, (c, b, r) => api.synthFeedback(c, b!, r!)],
  ["GET", /^\/api\/synth-realism\/([A-Za-z0-9._-]{1,100})\/trials\/(sr-[0-9a-f]{32})\/asset\/([01])\/(page|line)$/, (c, b, r, side, kind) => api.synthAsset(c, b!, r!, side === "0" ? 0 : 1, kind as "page" | "line")],
  ["GET", /^\/api\/realism-ranking\/([A-Za-z0-9._-]{1,100})\/next$/, (c, b) => api.rankingNext(c, b!)],
  ["POST", /^\/api\/realism-ranking\/([A-Za-z0-9._-]{1,100})\/pairs\/(\d+)\/choice$/, (c, b, p) => api.rankingChoice(c, b!, int(p!))],
  ["POST", /^\/api\/realism-ranking\/([A-Za-z0-9._-]{1,100})\/pairs\/(\d+)\/undo$/, (c, b, p) => api.rankingUndo(c, b!, int(p!))],
  ["GET", /^\/api\/realism-ranking\/([A-Za-z0-9._-]{1,100})\/pairs\/(\d+)\/image\/([01])$/, (c, b, p, s) => api.rankingAsset(c, b!, int(p!), s === "0" ? 0 : 1)],
  ["GET", /^\/api\/hw-rating$/, (c) => hw.home(c)],
  ["POST", /^\/api\/hw-rating\/batch$/, (c) => hw.batch(c)],
  ["GET", /^\/api\/hw-rating\/raters$/, (c) => hw.roster(c)],
  ["DELETE", /^\/api\/hw-rating\/raters\/(rv_[0-9a-f]{8})$/, (c, r) => hw.removeRater(c, r!)],
  ["GET", /^\/api\/hw-rating\/s\/([A-Za-z0-9._-]{1,100})\/next$/, (c, s) => hw.next(c, s!)],
  ["POST", /^\/api\/hw-rating\/s\/([A-Za-z0-9._-]{1,100})\/t\/(\d+)\/answer$/, (c, s, p) => hw.answer(c, s!, int(p!))],
  ["POST", /^\/api\/hw-rating\/s\/([A-Za-z0-9._-]{1,100})\/t\/(\d+)\/undo$/, (c, s, p) => hw.undo(c, s!, int(p!))],
  ["GET", /^\/api\/hw-rating\/s\/([A-Za-z0-9._-]{1,100})\/t\/(\d+)\/image\/([01])$/, (c, s, p, i) => hw.image(c, s!, int(p!), Number(i))],
  ["POST", /^\/api\/hw-rating\/s\/([A-Za-z0-9._-]{1,100})\/status$/, (c, s) => hw.setStatus(c, s!)],
  ["GET", /^\/api\/private-board\/(he|en|v2)$/, (c, l) => board(c, l!)],
  ["GET", /^\/api\/ref-correct$/, (c) => rc.home(c)],
  ["GET", /^\/api\/ref-correct\/r\/([A-Za-z0-9._-]{1,100})$/, (c, r) => rc.round(c, r!)],
  ["GET", /^\/api\/ref-correct\/r\/([A-Za-z0-9._-]{1,100})\/p\/([A-Za-z0-9._-]{1,60})$/, (c, r, p) => rc.page(c, r!, p!)],
  ["GET", /^\/api\/ref-correct\/r\/([A-Za-z0-9._-]{1,100})\/p\/([A-Za-z0-9._-]{1,60})\/image$/, (c, r, p) => rc.image(c, r!, p!)],
  ["POST", /^\/api\/ref-correct\/r\/([A-Za-z0-9._-]{1,100})\/p\/([A-Za-z0-9._-]{1,60})\/l\/(\d+)$/, (c, r, p, n) => rc.save(c, r!, p!, int(n!))],
  ["POST", /^\/api\/ref-correct\/r\/([A-Za-z0-9._-]{1,100})\/p\/([A-Za-z0-9._-]{1,60})\/accept-agreed$/, (c, r, p) => rc.acceptAgreed(c, r!, p!)],
  ["POST", /^\/api\/ref-correct\/r\/([A-Za-z0-9._-]{1,100})\/p\/([A-Za-z0-9._-]{1,60})\/language$/, (c, r, p) => rc.pageLanguage(c, r!, p!)],
  ["POST", /^\/api\/ref-correct\/r\/([A-Za-z0-9._-]{1,100})\/p\/([A-Za-z0-9._-]{1,60})\/l\/(\d+)\/language$/, (c, r, p, n) => rc.lineLanguage(c, r!, p!, int(n!))],
  ["POST", /^\/api\/ref-correct\/r\/([A-Za-z0-9._-]{1,100})\/p\/([A-Za-z0-9._-]{1,60})\/l\/(\d+)\/not-on-page$/, (c, r, p, n) => rc.notOnPage(c, r!, p!, int(n!))],
  ["GET", /^\/api\/admin\/progress$/, (c) => api.adminProgress(c)],
  ["GET", /^\/api\/admin\/batches\/([A-Za-z0-9._-]{1,100})\/export$/, (c, b) => api.adminExport(c, b!)],
  ["GET", /^\/api\/admin\/batches\/([A-Za-z0-9._-]{1,100})\/volunteers$/, (c, b) => api.adminVolunteers(c, b!)],
  ["PUT", /^\/api\/admin\/batches\/([A-Za-z0-9._-]{1,100})\/reviewers\/(rv_[0-9a-f]{8})\/exclusion$/, (c, b, r) => api.adminExclusion(c, b!, r!)],
  ["PUT", /^\/api\/admin\/phist-gold\/([A-Za-z0-9._-]{1,100})$/, (c, g) => api.adminPhistGoldPull(c, g!)],
];

export async function handle(request: Request, env: Env, exec: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  if ((url.pathname !== ROSTER_OPERATOR_PATH && hasRosterBearer(request)) ||
      (!url.pathname.startsWith("/api/ph1/operator/") && hasPh1OperatorBearer(request)) ||
      (!url.pathname.startsWith("/api/ph2/operator/") && hasPh2OperatorBearer(request)) ||
      (!url.pathname.startsWith("/api/contribute/operator/") && hasContributeOperatorBearer(request)) ||
      (!url.pathname.startsWith("/api/write/operator/") && hasPublicHwOperator(request))) {
    return json({ error: "not_found" }, 404);
  }
  if ((request.method === "GET" || request.method === "HEAD") && OLD_CONTRIBUTION_PATH.test(url.pathname)) {
    return new Response(null, { status: 302, headers: {
      location: `/contribute${url.search || (openContributionEnabled(env,url) ? "?lang=he" : "")}`,
      "cache-control": "private, no-store",
      "referrer-policy": "no-referrer",
    } });
  }
  if ((request.method === "GET" || request.method === "HEAD") &&
      (url.pathname === "/contribute" || url.pathname === "/contribute/") &&
      !url.search && openContributionEnabled(env,url)) {
    return new Response(null, { status: 302, headers: {
      location: "/app/#open",
      "cache-control": "private, no-store",
      "referrer-policy": "no-referrer",
    } });
  }
  if ((request.method === "GET" || request.method === "HEAD") && ["/write/notebook", "/write/print", "/write"].includes(url.pathname) &&
      openContributionEnabled(env, url)) {
    const language = url.searchParams.get("lang") === "en" ? "en" : "he";
    const size = url.searchParams.get("size");
    const suffix = size && /^(2|5|10|15|20|30)$/.test(size) ? "/" + size : "";
    const target = url.pathname === "/write/notebook" ? "notebook" : "print-handwriting" + suffix;
    return new Response(null, {status:302, headers:{location:`/app/?lang=${language}#${target}`,
      "cache-control":"private, no-store", "referrer-policy":"no-referrer"}});
  }
  if (openContributionEnabled(env, url) && (
      (url.pathname === "/api/contribute/upload" && request.headers.get("x-contrib-package")?.startsWith("W-")) ||
      (["/contribute", "/contribute/"].includes(url.pathname) && url.searchParams.get("package")?.startsWith("W-")))) {
    return json({ error:"issue_closed" }, 410);
  }
  const capture = isCapturePath(url.pathname), privateHandwriting = isHandwritingPath(url.pathname);
  const ph1 = isPh1Path(url.pathname), ph2 = isPh2Path(url.pathname), contribute = isContributePath(url.pathname);
  const publicHandwriting = isPublicHw(url.pathname);
  if (!publicHandwriting && !capture && !privateHandwriting && !ph1 && !ph2 && !contribute && !url.pathname.startsWith("/api/")) {
    if (blockedAssetPath(url.pathname)) return json({ error: "not_found" }, 404, {
      "cdn-cache-control": "no-store",
      "cloudflare-cdn-cache-control": "no-store",
    });
    const asset = await env.ASSETS.fetch(request);
    return (url.pathname === "/privacy" || url.pathname === "/privacy.html") ? addPublicHwPrivacy(asset) : asset;
  }
  const ctx: Ctx = { env, request, url, exec, now: Date.now() };
  try {
    if (publicHandwriting) return await publicHw(ctx);
    if (ph1) return await ph1Intake(ctx);
    if (ph2) return await ph2Intake(ctx);
    if (contribute) return await contributeIntake(ctx);
    if (url.pathname === ROSTER_OPERATOR_PATH) return await rosterOperator(ctx);
    if (isContributorAPI(url.pathname)) return await contributor(ctx);
    if (capture || privateHandwriting) {
      await guardContributorLegacy(ctx);
      return capture ? registeredCaptures(request, env, url.pathname) : handwriting(request, env, url.pathname);
    }
    let pathMatched = false;
    for (const [method, pattern, handler] of ROUTES) {
      const m = pattern.exec(url.pathname);
      if (!m) continue;
      pathMatched = true;
      if (method !== request.method) continue;
      await guardContributorLegacy(ctx);
      return await handler(ctx, ...m.slice(1));
    }
    throw pathMatched ? new HttpError(405, "method_not_allowed") : new HttpError(404, "not_found");
  } catch (err) {
    if (err instanceof HttpError) return errorResponse(err);
    const message = err instanceof Error ? err.message : String(err);
    if (/is not configured$/.test(message)) return json({ error: "server_misconfigured" }, 500);
    if (isD1QuotaError(message)) {
      console.error("d1 quota", message);
      return json({ error: "daily_limit", message: "the site's daily database quota is used up" }, 429, { "retry-after": String(secondsToUtcMidnight()) });
    }
    console.error("unhandled", message);
    return json({ error: "internal_error" }, 500);
  }
}

export default {
  fetch: handle,
  scheduled: (event, env, ctx) => {
    ctx.waitUntil(publicHwMaintenance(env, Date.now()));
    if (new Date(event.scheduledTime).getUTCMinutes()===0) ctx.waitUntil(tasks.checkReserve(env));
  },
} satisfies ExportedHandler<Env>;
