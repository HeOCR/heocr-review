import type { Env } from "./env";

export function isAdmin(env: Env, reviewerId: string): boolean {
  return (env.ADMIN_REVIEWER_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .includes(reviewerId);
}

/** RATERS_HW_ONLY=1: everyone but the admins gets only the handwriting rating. Every other task is hidden from them
 * and refused by the server (an old link answers 404). Admins keep everything. */
export function hwOnly(env: Env, reviewerId: string): boolean {
  return env.RATERS_HW_ONLY === "1" && !isAdmin(env, reviewerId);
}
