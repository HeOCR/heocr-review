import { sha256Hex } from "./sha256";

export const OPEN_CONSENT_VERSION = "2026-12-14-v1";
export const OPEN_CONSENT = {
  he: {title:"הסכמה להשתתפות",body:"אני בן או בת 18 לפחות. כל הסימונים, הדירוגים, הטקסטים וההעלאות שלי כאן משוחררים לפי CC0 1.0.",
    accept:"אני מסכימ/ה",github:"כניסה עם GitHub"},
  en: {title:"Consent to contribute",body:"I am at least 18 years old. I release everything I label, rate, write or upload here under CC0 1.0.",
    accept:"I agree",github:"Sign in with GitHub"},
} as const;
export const OPEN_CONSENT_DIGEST = sha256Hex(JSON.stringify(OPEN_CONSENT));
export const openConsentHash = (lang: keyof typeof OPEN_CONSENT) => sha256Hex(OPEN_CONSENT[lang].body);
