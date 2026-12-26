/** The adult handwriting drive: copy sheets v1.2 (HeOCR/htext data/hw_copy_sheets/adult_drive_v1), 300 prompts, 8 to a sheet. */
export const ADULT_API = "/api/adult";
export const ADULT_GOAL = 40;
/** The page shows its counter from this many writers on: a very low number puts people off. */
export const ADULT_COUNTER_FROM = 5;
export const ADULT_SHEET_VERSION = "adult_drive_v1.2";
/** 300 prompts, eight to a sheet (checked against the prompt data in the worker tests). */
export const ADULT_SHEETS = 38;
export const ADULT_PDF = "https://github.com/HeOCR/htext/raw/main/data/hw_copy_sheets/adult_drive_v1/adult_drive_v1.2.pdf";
export const ADULT_MAX_BYTES = 6 * 1024 * 1024;
/** Photos one writer can send in a day (UTC): room for every copy sheet twice, and free pages. */
export const ADULT_DAY_MAX = 100;
export const adultPromptId = /^ad1-[0-9]{3}$/;

export type AdultPrompt = { id: string; text: string };
export type AdultKind = "sheet" | "prompt" | "free" | "pack";
/** Some writers get their own sheets to copy, instead of the general ones. */
export const ADULT_PACK_SHEETS = 3;
export interface AdultPackSheet { lines: string[]; sent: boolean }
export interface AdultState { goal: number; writers: number; sheets: number; prompts: AdultPrompt[]; pack?: AdultPackSheet[] }
export interface AdultUpload { received: true; duplicate: boolean }

