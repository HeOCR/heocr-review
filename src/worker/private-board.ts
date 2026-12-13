/**
 * The private open-leaderboard page. Only the restricted reference reviewer (the same allow-list as reference
 * correction), signed in on the production origin with the current terms, gets it; everyone else, signed out included,
 * gets 404. The page is a self-contained HTML file in the protected bucket, served never cached and with no network.
 */
import { TERMS_VERSION } from "../shared/terms";
import type { Ctx } from "./api";
import { readSession } from "./auth/session";
import { getReviewer } from "./db";
import { HttpError } from "./http";
import { LIMITS, enforce } from "./ratelimit";
import { referenceReviewerAllowed } from "./restricted_reference";

/** Pages: he and en (the board), v2 (a draft of the board under revised rules, side by side with it). */
export const BOARD_PAGES = ["he", "en", "v2"] as const;
export type BoardPage = typeof BOARD_PAGES[number];
export const BOARD_KEY = (page: BoardPage) => `private-board/open-leaderboard-${page}.html`;

export async function board(ctx: Ctx, page: string): Promise<Response> {
  if (!BOARD_PAGES.some(p => p === page)) throw new HttpError(404, "not_found");
  const id = await readSession(ctx.env, ctx.request, ctx.now);
  const reviewer = id ? await getReviewer(ctx.env.DB, id) : null;
  if (!reviewer || reviewer.blocked || reviewer.terms_version !== TERMS_VERSION || !referenceReviewerAllowed(ctx.env, ctx.url, reviewer.id)) {
    throw new HttpError(404, "not_found");
  }
  enforce(LIMITS.readMinute, reviewer.id, ctx.now);
  const object = await ctx.env.RESTRICTED_REFERENCE_MEDIA!.get(BOARD_KEY(page as BoardPage));
  if (!object) throw new HttpError(404, "not_found");
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const html = (await object.text()).replace(/<script(?=[\s>])/g, `<script nonce="${nonce}"`).replace(/<style(?=[\s>])/g, `<style nonce="${nonce}"`);
  return new Response(html, { headers: {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    "cache-control": "private, no-store",
    "cdn-cache-control": "no-store",
    "cloudflare-cdn-cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-robots-tag": "noindex, nofollow",
    "referrer-policy": "no-referrer",
  } });
}
