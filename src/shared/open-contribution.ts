import { sha256Hex } from "./sha256";

export const OPEN_CONSENT_VERSION = "2026-12-15-v2";
export const OPEN_CONSENT = {
  he: {title:"הסכמה להשתתפות",body:"אני בן או בת 18 לפחות. אני מקדיש/ה לנחלת הכלל לפי CC0 1.0 את כל התשובות שלי למשימות, התיוגים, התמלולים, התיקונים, הדירוגים, ההערות, החיתוכים, הטקסטים וההעלאות שלי כאן.",
    accept:"אני מסכימ/ה",github:"כניסה עם GitHub"},
  en: {title:"Consent to contribute",body:"I am at least 18 years old. I dedicate all my task answers, labels, transcriptions, corrections, ratings, notes, crops, writing and uploads here to the public domain under CC0 1.0.",
    accept:"I agree",github:"Sign in with GitHub"},
} as const;
export const OPEN_CONSENT_DIGEST = sha256Hex(JSON.stringify(OPEN_CONSENT));
export const openConsentHash = (lang: keyof typeof OPEN_CONSENT) => sha256Hex(OPEN_CONSENT[lang].body);

export const TASK_DEDICATION = {
  he: "התשובות שלך משוחררות לנחלת הכלל (CC0)",
  en: "Your answers are dedicated to the public domain (CC0)",
} as const;
