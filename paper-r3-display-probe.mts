import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { jpeg } from "./scripts/lib/synth-realism-import.ts";
const root = resolve("../bundle");
const manifest = JSON.parse(readFileSync(resolve(root, "manifest.json"), "utf8"));
mkdirSync("../display");
for (const item of manifest.images.filter((row: {arm_id: string | null}) => row.arm_id !== null)) {
  writeFileSync(`../display/${item.item_id}.jpg`, await jpeg(root, item, false));
}
