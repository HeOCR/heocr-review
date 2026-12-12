/**
 * Build a reference correction round from plain-text readings (one UTF-8 file per page, one printed line per text
 * line), for a reader that gives no boxes, such as a Tesseract draft. Writes round.json and readers/<page>.<reader>.json
 * into a new private directory. Page ids are the image file names without their extension; each needs <id>.txt.
 *
 *   npx tsx scripts/ref-correct-text-round.ts --images <dir> --texts <dir> --round <id> --title <title>
 *     --reader-id <id> --label <label> --version <version> --out <new dir>
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { READER_SCHEMA, ROUND_SCHEMA, validateReader, validateRound, type ReaderFile, type RoundFile } from "../src/shared/ref-correct";
import { parseArgs, str } from "./lib/args";

/** Non-blank lines of a plain-text reading, as kind "text" lines with no box. */
export function textReader(pageId: string, imageSha256: string, text: string, reader: ReaderFile["reader"]): ReaderFile {
  const lines = text.normalize("NFC").split(/\r?\n/).map((l) => l.replace(/\s+/gu, " ").trim()).filter(Boolean);
  return { schema: READER_SCHEMA, page_id: pageId, image_sha256: imageSha256, reader,
    lines: lines.map((t, i) => ({ n: i + 1, kind: "text" as const, box: null, text: t })) };
}

function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  const images = resolve(str(flags, "images")), texts = resolve(str(flags, "texts")), out = resolve(str(flags, "out"));
  if (existsSync(out)) throw new Error("--out must be a new directory");
  const reader = { id: str(flags, "reader-id"), label: str(flags, "label"), version: str(flags, "version") };
  mkdirSync(join(out, "readers"), { recursive: true, mode: 0o700 });
  const pages: RoundFile["pages"] = [];
  for (const name of readdirSync(images).filter((n) => [".png", ".jpg", ".jpeg"].includes(extname(n).toLowerCase())).sort()) {
    const pageId = name.slice(0, -extname(name).length);
    const sha = createHash("sha256").update(readFileSync(join(images, name))).digest("hex");
    const file = textReader(pageId, sha, readFileSync(join(texts, `${pageId}.txt`), "utf8"), reader);
    validateReader(file, pageId, sha);
    const path = join("readers", `${pageId}.${reader.id}.json`);
    writeFileSync(join(out, path), JSON.stringify(file, null, 1) + "\n", { mode: 0o600 });
    pages.push({ page_id: pageId, image: relative(out, join(images, name)), image_sha256: sha, readers: [path] });
  }
  const round = validateRound({ schema: ROUND_SCHEMA, round: str(flags, "round"), title: str(flags, "title"), pages });
  writeFileSync(join(out, "round.json"), JSON.stringify(round, null, 2) + "\n", { mode: 0o600 });
  console.log(`${pages.length} pages written`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  try { main(); } catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
}
