import type { GenreChoice, NotebookPrompt } from "../shared/notebook";
import { gone, hash, pinnedJSON } from "./contributor/config";
import type { Ctx } from "./api";
import { HttpError } from "./http";

const digest = /^[a-f0-9]{64}$/;
const token = /^[a-zA-Z0-9_-]{1,100}$/;
const text = (value: unknown, limit: number): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= limit && !/[\p{Cc}\p{Cf}]/u.test(value);
type Block = { genre: string; sha256: string; ids: string[] };
type Index = { schema: string; manifest_sha256: string; split: string; public: boolean; genres: GenreChoice[]; blocks: Block[] };
type Admission = { kept: number; keep_ids_sha256: string; roster_sha256: string; units_sha256: string;
  source_commit: string; receipt_sha256: string; schema: string; manifest_sha256: string; index_sha256: string; scope: string; origin: string };

export async function catalog(ctx: Ctx, bucket: R2Bucket) {
  const catalogSha256 = ctx.env.NOTEBOOK_CATALOG_SHA256!, admissionSha256 = ctx.env.NOTEBOOK_ADMISSION_SHA256!;
  const receipt = await pinnedJSON(bucket, "notebook/admissions", admissionSha256, 16 * 1024) as Admission | null;
  if (receipt?.schema !== "heocr.notebook_admission.v2" || receipt.scope !== "writer_prompt_catalog_only" ||
      !digest.test(receipt.keep_ids_sha256) || !digest.test(receipt.units_sha256) || !digest.test(receipt.receipt_sha256) ||
      !/^[a-f0-9]{40}$/.test(receipt.source_commit) || receipt.manifest_sha256 !== catalogSha256 || !digest.test(receipt.index_sha256) || receipt.origin !== "train_pd") throw gone();
  const index = await pinnedJSON(bucket, "notebook/indexes", receipt.index_sha256, 2 * 1024 * 1024) as Index | null;
  if (index?.schema !== "heocr.notebook_index.v2" || index.manifest_sha256 !== catalogSha256 ||
      index.split !== "TRAIN" || index.public !== true || !Array.isArray(index.genres) || !Array.isArray(index.blocks) ||
      !index.genres.every(g => g && typeof g.id === "string" && token.test(g.id) && text(g.title?.he, 80) && text(g.title?.en, 80))) throw gone();
  const genres = new Set(index.genres.map(g => g.id));
  const ids = new Set<string>();
  const present = new Set<string>();
  for (const block of index.blocks) {
    if (!block || !genres.has(block.genre) || !digest.test(block.sha256) ||
        !Array.isArray(block.ids) || !block.ids.length || block.ids.length > 32) throw gone();
    present.add(block.genre);
    for (const id of block.ids) {
      if (typeof id !== "string" || !token.test(id) || ids.has(id)) throw gone();
      ids.add(id);
    }
  }
  if (!genres.size || genres.has("mixed") || genres.size !== index.genres.length || present.size !== genres.size ||
      (ctx.env.ENVIRONMENT === "production" && genres.size !== 7) || ids.size !== receipt.kept ||
      await hash([...ids].sort().join("\n") + "\n") !== receipt.roster_sha256) throw gone();
  return { catalogSha256, admissionSha256, choices: [{ id:"mixed", title:{he:"מעורב", en:"Mixed"} }, ...index.genres],
    blocks: index.blocks };
}

function randomPosition(n: number) {
  const x = new Uint32Array(1);
  do { crypto.getRandomValues(x); } while (x[0]! >= Math.floor(2 ** 32 / n) * n);
  return x[0]! % n;
}

export async function drawPages(bucket: R2Bucket, blocks: Block[], genre: string, seen: Set<string>, count: number) {
  const remaining = blocks.filter(b => genre === "mixed" || b.genre === genre)
    .flatMap(block => block.ids.flatMap((id, offset) => seen.has(id) ? [] : [{ block, offset }]));
  if (remaining.length < count) throw new HttpError(409, "notebook_exhausted");
  // A partial shuffle samples without replacement. Read only the selected blocks.
  const reads = new Map<string, Promise<unknown>>();
  return Promise.all(Array.from({ length: count }, async () => {
    const pos = randomPosition(remaining.length);
    const { block, offset } = remaining[pos]!;
    remaining[pos] = remaining[remaining.length - 1]!;
    remaining.pop();
    if (!reads.has(block.sha256)) reads.set(block.sha256, pinnedJSON(bucket, "notebook/blocks", block.sha256, 512 * 1024));
    const rows = await reads.get(block.sha256);
    if (!Array.isArray(rows) || rows.length !== block.ids.length) throw gone();
    const page = rows[offset] as NotebookPrompt;
    if (page?.page_id !== block.ids[offset] || page.genre !== block.genre || !text(page.title, 400) || !text(page.author, 300) ||
        page.source?.rights !== "public-domain" || !Array.isArray(page.lines) ||
        page.lines.length < 30 || page.lines.length > 40 || !page.lines.every(line => text(line, 160))) throw gone();
    return page;
  }));
}
