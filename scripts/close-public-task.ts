/**
 * Close (or reopen) one kind of a public task round (docs/runbooks/public-tasks.md). Votes and exports stay.
 *
 *   npx tsx scripts/close-public-task.ts --round <id> --kind <kind> --reason <why> [--target production --yes-production]
 *   npx tsx scripts/close-public-task.ts --round <id> --kind <kind> --reopen [--target production --yes-production]
 */
import { taskKind } from "../src/shared/public-tasks";
import { parseArgs, str, target } from "./lib/args";
import { inline } from "./lib/sql";
import { d1Query } from "./lib/wrangler";

const { flags } = parseArgs(process.argv.slice(2));
const to = target(flags), round = str(flags, "round"), kind = str(flags, "kind");
if (!taskKind(kind)) throw new Error("--kind must be a public task kind");
const q = (sql: string, ...values: string[]) => d1Query<Record<string, unknown>>(to, inline(sql, ...values))[0]!;
const state = () => q(`SELECT COUNT(*) AS items,SUM((SELECT COUNT(*) FROM public_task_votes v WHERE v.item=i.id AND v.answer IS NOT NULL)>0) AS labelled,
  EXISTS (SELECT 1 FROM closed_public_tasks WHERE round_id=?1 AND kind=?2) AS closed
  FROM public_stream_items i WHERE round_id=?1 AND kind=?2 AND gold IS NULL`, round, kind)[0]!;
if (!state().items) throw new Error("no such round and kind");
if (flags.reopen === true) q("DELETE FROM closed_public_tasks WHERE round_id=?1 AND kind=?2", round, kind);
else q("INSERT OR IGNORE INTO closed_public_tasks(round_id,kind,reason,closed_at) VALUES (?1,?2,?3,?4)",
  round, kind, str(flags, "reason"), new Date().toISOString());
console.log(JSON.stringify({ round, kind, ...state() }));
