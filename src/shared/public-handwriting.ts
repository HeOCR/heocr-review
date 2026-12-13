import copy from "./public-handwriting.he.json";

export { copy };
export const ASSENT_SHA = "95f22794d2af59e33d14bd888524087fb96fc564617a213b3e437ab7c793ec14";
export const LINE_SHA = "a841e7430b6c2aa14c8a99690a91df2e47c4ed469e5b1e95768c859943ff403b";
export const METHOD = "written line on uploaded cover photo, agent operator";
export const CODE = /^HW(\d{4,6})$/;
export const codeFor = (n: number) => `HW${String(n).padStart(4, "0")}`;
export const pdfKey = (code: string) => `public-hw/packs/${code}.pdf`;
export const linesKey = (code: string) => `public-hw/packs/${code}.json`;
export const coverKey = (code: string) => `public-hw/covers/${code}`;
/** A code has 1 to MAX_SHEETS sheets of LINES_PER_SHEET printed lines. Sheet 1 keeps the original keys and slot. */
export const MAX_SHEETS = 5;
export const LINES_PER_SHEET = 10;
export const SHEETS = [1, 2, 3, 4, 5] as const;
export const sheetSlot = (sheet: number) => sheet === 1 ? "sheet" : `sheet${sheet}`;
export const sheetKey = (code: string, sheet = 1) => `public-hw/sheets/${code}${sheet === 1 ? "" : `-${sheet}`}`;
export const cleanKey = (code: string, sheet = 1) => `public-hw/clean/${code}${sheet === 1 ? "" : `-${sheet}`}`;
export const TOKEN = /^(HW\d{4,6})\.([A-Za-z0-9_-]{22})$/;
export const signatureMessage = (code: string) => `heocr:hw3-public:upload:v1:${code}`;
export const splitInput = (n: number) => `20261210:hw3-public:${n}`;
// Exact integer comparison for first 16 hex / 16^16 < 4/5.
export const splitForHash = (hash: string) =>
  BigInt(`0x${hash.slice(0, 16)}`) * 5n < (1n << 64n) * 4n ? "train" : "dev";
