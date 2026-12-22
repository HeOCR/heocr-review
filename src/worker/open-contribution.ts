import { OPEN_CONSENT_VERSION, openConsentHash } from "../shared/open-contribution";
import type { Env } from "./env";

export function openContributionEnabled(env: Env, url: URL) {
  return env.OPEN_CONTRIBUTION_ENABLED === "1" && env.RATERS_HW_ONLY === "1" &&
    (url.origin === "https://review.heocr.org" ||
      env.ENVIRONMENT === "development" && ["127.0.0.1","localhost","[::1]"].includes(url.hostname));
}

export function notebookConfigured(env: Env, url: URL) {
  const pin = /^[a-f0-9]{64}$/;
  return openContributionEnabled(env, url) && Boolean(env.TRAIN_CAPTURE_MEDIA &&
    pin.test(env.NOTEBOOK_CATALOG_SHA256 ?? "") && pin.test(env.NOTEBOOK_ADMISSION_SHA256 ?? ""));
}

/** The adult handwriting drive: open contribution is on and the training photo bucket is bound. */
export function adultConfigured(env: Env, url: URL) {
  return openContributionEnabled(env, url) && Boolean(env.TRAIN_CAPTURE_MEDIA);
}

export async function hasOpenConsent(db: D1Database, reviewer: string) {
  return Boolean(await db.prepare(`SELECT 1 FROM open_contribution_consents WHERE reviewer_id=?1 AND version=?2
    AND ((language='he' AND copy_sha256=?3) OR (language='en' AND copy_sha256=?4))`)
    .bind(reviewer,OPEN_CONSENT_VERSION,openConsentHash("he"),openConsentHash("en")).first());
}
