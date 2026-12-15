import type { Ctx } from "../api";
import { canonicalContributorOrigin } from "../contributor/config";
import type { Env } from "../env";
import { availability, download, issue, sheetCount, upload } from "./contribution";
import { operatorPage, operatorScript, volunteerPage, volunteerScript } from "./page";
import { operator, sweep } from "./operator";
import { fail, role, textResponse } from "./policy";
import { notebookConfigured, openContributionEnabled } from "../open-contribution";

export { hasPublicHwOperator } from "./policy";

export const isPublicHw = (path: string) => /^\/(?:api\/)?write(?:\/|$)/.test(path);
export const publicHwStorage = (env: Env) => env.PUBLIC_HW_COVERS && env.PUBLIC_HW_STAGING
  ? { covers: env.PUBLIC_HW_COVERS, staging: env.PUBLIC_HW_STAGING } : null;

export async function publicHwMaintenance(env: Env, now: number) {
  const storage = publicHwStorage(env);
  // Deletion continues if issuing or the public routes are switched off.
  if (storage) await sweep(env.DB, storage, now);
}

export async function publicHw(ctx: Ctx) {
  const { env, url, request } = ctx;
  const storage = publicHwStorage(env);
  if (!storage || !canonicalContributorOrigin(env, url)) return fail(404, "not_found");
  const path = url.pathname;
  if (path.startsWith("/api/write/operator/")) return operator(ctx, storage, await role(ctx));
  if (request.method === "GET" && path === "/write/operator" && !url.search) {
    return textResponse(operatorPage, "text/html; charset=utf-8");
  }
  if (request.method === "GET" && path === "/write/public-hw-operator.js" && !url.search) {
    return textResponse(operatorScript, "application/javascript; charset=utf-8");
  }
  // Keep operator, purge and receipt handling for historical contributions.
  if (openContributionEnabled(env, url)) return fail(410, "issue_closed");
  const key = env.PUBLIC_HW_KEY;
  if (env.PUBLIC_HW_ENABLED !== "1" || !key || key.length < 32 || url.search) return fail(404, "not_found");
  if (request.method === "GET") {
    if (path === "/write" || path === "/write/upload") return textResponse(
      volunteerPage(path.endsWith("/upload"), notebookConfigured(env, url)), "text/html; charset=utf-8");
    if (path === "/write/public-hw.js") return textResponse(volunteerScript, "application/javascript; charset=utf-8");
    if (path === "/api/write/pdf") return download(ctx, key, storage);
    if (path === "/api/write/availability") return availability(ctx);
    if (path === "/api/write/sheets") return sheetCount(ctx, key);
  }
  if (request.method === "POST") {
    if (path === "/api/write/issue") return issue(ctx, key);
    if (path === "/api/write/upload/cover") return upload(ctx, key, storage, "cover");
    if (path === "/api/write/upload/sheet") return upload(ctx, key, storage, 1);
    const sheet = /^\/api\/write\/upload\/sheet\/([2-5])$/.exec(path);
    if (sheet) return upload(ctx, key, storage, Number(sheet[1]));
  }
  return fail(404, "not_found");
}
