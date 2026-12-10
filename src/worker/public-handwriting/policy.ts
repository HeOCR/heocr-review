import type { Ctx } from "../api";
import { base64url, hex, hmacSha256 } from "../crypto";
import { hash } from "../contributor/config";
import { HttpError } from "../http";
import { codeFor, signatureMessage, TOKEN } from "../../shared/public-handwriting";

export const DAY = 86400_000;
// Delete early enough for retries before the amendment's seven-day ceiling.
export const COVER_MAX_AGE = 5 * DAY;
export const EXPIRY = 30 * DAY;
export const photoLimit = 15 * 1024 * 1024;
export const headers = {
  "cache-control": "private, no-store",
  "cdn-cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
  "x-robots-tag": "noindex, nofollow",
};
export const fail = (status: number, code: string): never => { throw new HttpError(status, code); };
export const textResponse = (body: string, type: string) => new Response(body, {
  headers: { ...headers, "content-type": type, "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" },
});
export const digest = /^[0-9a-f]{64}$/;
const encoder = new TextEncoder();
const shape = /^heocr_hw3_(primary|audit|intake)_[A-Za-z0-9_-]{43}$/;
export const hasPublicHwOperator = (request: Request) =>
  /^Bearer +heocr_hw3_/i.test(request.headers.get("authorization") ?? "");

export type Role = "primary" | "audit" | "intake";
export async function role(ctx: Ctx): Promise<Role> {
  const token = ctx.request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  const which = shape.exec(token)?.[1] as Role | undefined;
  const { PUBLIC_HW_PRIMARY_SHA256, PUBLIC_HW_AUDIT_SHA256, PUBLIC_HW_INTAKE_SHA256 } = ctx.env;
  const pins = { primary: PUBLIC_HW_PRIMARY_SHA256, audit: PUBLIC_HW_AUDIT_SHA256, intake: PUBLIC_HW_INTAKE_SHA256 };
  const pin = which && pins[which];
  if (!which || !pin || !digest.test(pin) ||
      !crypto.subtle.timingSafeEqual(encoder.encode(await hash(token)), encoder.encode(pin))) return fail(404, "not_found");
  return which;
}

// Truncated 128-bit HMAC in the printed upload token. Canonical re-encoding is required for truncated checks.
export async function tokenFor(key: string, code: string) {
  return `${code}.${base64url(new Uint8Array(await hmacSha256(key, signatureMessage(code))).subarray(0, 16))}`;
}

export async function tokenNumber(key: string, header: string | null) {
  const m = TOKEN.exec(header ?? "");
  const code = m?.[1];
  if (!code || codeFor(Number(code.slice(2))) !== code || code === "HW0000" ||
      !crypto.subtle.timingSafeEqual(encoder.encode(await tokenFor(key, code)), encoder.encode(header!))) {
    return fail(400, "invalid_code");
  }
  return Number(code.slice(2));
}

export async function dailyKey(ctx: Ctx, key: string) {
  const ip = ctx.request.headers.get("CF-Connecting-IP") ??
    (ctx.env.ENVIRONMENT === "development" ? "local" : fail(503, "unavailable"));
  const day = new Date(ctx.now).toISOString().slice(0, 10);
  const salted = hex(await hmacSha256(key, `heocr:hw3-public:limit-day:${day}`));
  return { day, client: hex(await hmacSha256(salted, ip)) };
}
