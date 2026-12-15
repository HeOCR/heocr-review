/** Bind decoded capture pages to privately staged references before screening and TRAIN CLEAN. */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs, str } from "./lib/args";
import { bindPrintPack } from "./lib/print-pack-intake";

const { flags } = parseArgs(process.argv.slice(2));
const read = (key: string) => readFileSync(str(flags,key));
const bound = bindPrintPack(read("manifest"),read("admission"),JSON.parse(read("intake").toString("utf8")),
  JSON.parse(read("page-codes").toString("utf8")));
writeFileSync(str(flags,"out"),JSON.stringify(bound,null,2)+"\n",{mode:0o600,flag:"wx"});
console.log(`${bound.package_id}: ${bound.captures.length} matched TRAIN captures, ${bound.auxiliary_pages} auxiliary pages`);
