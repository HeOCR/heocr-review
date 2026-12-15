import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { OPEN_CONSENT_VERSION } from "../../src/shared/open-contribution";

const pin="a".repeat(64), old="2026-12-14-v1";
const hash="e8e7f74ef49af229d270a2661304a8e9da3ca034f4bb14773077ebc7faaa5731";
function beforeMigration() {
  const db=new DatabaseSync(":memory:");
  for (const file of readdirSync("migrations").sort()) {
    if (file.startsWith("0055_")) break;
    db.exec(readFileSync("migrations/"+file,"utf8"));
  }
  return db;
}
const migrate=(db:DatabaseSync)=>db.exec(readFileSync("migrations/0055_task_cc0.sql","utf8"));
it("pins the contemporaneous receipt, independently preserves a note and scopes owner tags",()=>{
  const db=beforeMigration();
  try {
    db.prepare("INSERT INTO hw_rating_sessions(id,title,manifest_sha256,status,trials,imported_at) VALUES ('r','demo',?,'closed',1,'today')").run(pin);
    for (const [id,sha,accepted] of [["a",hash,7],["b",hash,9],["c",pin,7]] as const) {
      db.prepare("INSERT INTO reviewers(id,created_at,last_seen_at) VALUES (?,'today','today')").run(id);
      db.prepare("INSERT INTO open_contribution_consents VALUES (?,?,?,'he',?)").run(id,old,sha,accepted);
      db.prepare("INSERT INTO hw_rating_answers(session_id,rater_id,position,revision,value,answered_at,note) VALUES ('r',?,1,1,4,8,'old')").run(id);
    }
    migrate(db);
    expect(db.prepare("SELECT consent_version FROM hw_rating_answers ORDER BY rater_id").all().map(r=>r.consent_version))
      .toEqual([old,"pending-consent","pending-consent"]);
    db.exec("INSERT INTO review_owner_accounts VALUES ('b')");
    expect(db.prepare("SELECT * FROM owner_cc0_ratings").all()).toEqual([]);
    db.prepare("INSERT INTO owner_cc0_material VALUES (?,'pd')").run(pin);
    expect(db.prepare("SELECT rater_id,dedication FROM owner_cc0_ratings").all())
      .toEqual([{rater_id:"b",dedication:"owner-cc0-2026-12-15"}]);
    expect(db.prepare("SELECT * FROM public_rating_export").all()).toEqual([]);
    db.prepare("UPDATE reviewers SET terms_version=?").run(OPEN_CONSENT_VERSION);
    db.exec("UPDATE hw_rating_answers SET answered_at=NULL,value=NULL WHERE rater_id='a'");
    db.exec("UPDATE hw_rating_answers SET answered_at=10,value=5,note=note WHERE rater_id='a'");
    expect(db.prepare("SELECT consent_version,note_consent_version FROM hw_rating_answers WHERE rater_id='a'").get())
      .toEqual({consent_version:OPEN_CONSENT_VERSION,note_consent_version:"pending-consent"});
    db.exec("UPDATE hw_rating_answers SET note='fresh' WHERE rater_id='c'");
    expect(db.prepare("SELECT consent_version,note_consent_version FROM hw_rating_answers WHERE rater_id='c'").get())
      .toEqual({consent_version:"pending-consent",note_consent_version:OPEN_CONSENT_VERSION});
  } finally { db.close(); }
});

it("requires fresh privacy clearance after a text edit, including at the same timestamp",()=>{
  const db=beforeMigration();
  try {
    migrate(db);
    db.prepare("INSERT INTO public_task_rounds(id,manifest_sha256,bundle_sha256,total) VALUES ('r',?,?,2)").run(pin,pin);
    db.exec(`INSERT INTO public_task_items(id,round_id,kind,media,gold,origin)
      VALUES ('t','r','transcribe','[]',NULL,'train_pd'),('g','r','verify','[]','no','synthetic')`);
    db.prepare("UPDATE public_task_rounds SET admission_sha256=?").run(pin);
    db.prepare("INSERT INTO public_task_votes(item,rater_id,answer,answered_at,consent_version) VALUES ('t','rv_12345678','a',7,?),('g','rv_12345678','no',7,?)")
      .run(OPEN_CONSENT_VERSION,OPEN_CONSENT_VERSION);
    const read=()=>db.prepare("SELECT item,answer,licence FROM public_task_export").all();
    expect(read()).toEqual([]);
    db.exec("INSERT INTO public_text_clearance VALUES ('t','rv_12345678',7)");
    expect(read()).toEqual([{item:"t",answer:"a",licence:"CC0-1.0"}]);
    db.exec("UPDATE public_task_votes SET answer='b' WHERE item='t'");
    expect(read()).toEqual([]);
  } finally { db.close(); }
});

it.each([750,751])("binds only the complete documented single-owner history (%i records)",count=>{
  const db=beforeMigration();
  try {
    db.exec(`INSERT INTO reviewers(id,created_at,last_seen_at) VALUES ('a','then','then');
      INSERT INTO batches(id,task_type,title,source_json,imported_at) VALUES ('r','demo','demo','{}','then');
      INSERT INTO items(id,batch_id,external_id,title,payload_json) VALUES (1,'r','i','demo','{}');
      INSERT INTO proposals(id,batch_id,item_id,external_id,category,confidence,rank,payload_json,media_json,content_sha256)
        VALUES (1,'r',1,'p','demo','demo',1,'{}','{}','${pin}');
      WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<${count})
        INSERT INTO decisions(id,proposal_id,reviewer_id,value,proposal_sha256,terms_version,created_at,decided_on,superseded_at)
        SELECT 'd'||i,1,'a','yes','${pin}','2026-11-07-v1','2026-11-08','2026-11-08','2026-11-09' FROM seq;`);
    migrate(db);
    expect(db.prepare("SELECT DISTINCT consent_version FROM decision_consent").all())
      .toEqual([{consent_version:count===751?"owner-cc0-2026-11-12":"pending-consent"}]);
    db.prepare("INSERT INTO owner_cc0_material VALUES (?,'pd')").run(pin);
    expect(db.prepare("SELECT count(*) AS n FROM owner_cc0_decisions").get()?.n).toBe(count===751?751:0);
  } finally { db.close(); }
});
