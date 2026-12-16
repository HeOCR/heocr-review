import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";

it("restores only the two pinned auto-closures for the owner without republishing them",()=>{
  const db=new DatabaseSync(":memory:");
  try {
    for(const file of readdirSync("migrations").sort()){
      if(file.startsWith("0060_")) break;
      db.exec(readFileSync("migrations/"+file,"utf8"));
    }
    const insert=(name:string,letter:boolean,pin:string,receipt:string)=>{
      const kind=letter?"glyph":"handwriting", unit=letter?"glyph":"line";
      db.prepare("INSERT INTO hw_rating_sessions(id,title,manifest_sha256,status,trials,imported_at) VALUES (?,'fixture',?,'closed',1,'today')").run(name,pin);
      db.prepare(`INSERT INTO hw_rating_items(session_id,item_id,unit,r2_key,content_type,sha256,meta_json)
        VALUES (?,'x',?,?,'image/png',?,'{"synthetic":true,"split":"train"}')`)
        .run(name,unit,"public-contribution/rating/"+name+"/"+pin+".png",pin);
      db.prepare("INSERT INTO hw_rating_trials(session_id,position,trial_id,kind,unit,item_a,blind_letter) VALUES (?,1,'a','score',?,'x',?)")
        .run(name,unit,Number(letter));
      db.prepare("INSERT INTO public_task_rounds(id,manifest_sha256,bundle_sha256,total,rating_manifest_sha256) VALUES (?,?,?,1,?)").run(name,pin,pin,pin);
      db.prepare("INSERT INTO public_task_items(id,round_id,kind,media,positions,synthetic,origin) VALUES (?,?,?,?,'[1]',1,'synthetic')")
        .run(pin,name,kind,JSON.stringify([{sha256:pin}]));
      db.prepare("UPDATE public_task_rounds SET admission_sha256=? WHERE id=?").run(receipt,name);
      db.prepare("UPDATE hw_rating_sessions SET public_admission_sha256=? WHERE id=?").run(receipt,name);
    };
    insert("hw-public-letters-01",true,"a".repeat(64),"6758a41d79713a71cad3f03fef0cd69b05c0ffbf0a6d07ff320763b6e4516692");
    insert("hw-public-gen3-01",false,"b".repeat(64),"c6d31a74f7287e3edacdee36a449ba70b80a74cc0dc2c2f0f3f9bf780e8d7583");
    insert("withdrawn",false,"c".repeat(64),"d".repeat(64));
    db.exec(readFileSync("migrations/0060_synthetic_by_type.sql","utf8"));
    expect(db.prepare("SELECT kind FROM admitted_task_due ORDER BY kind").all()).toEqual([{kind:"handwriting"},{kind:"letter"}]);
    expect(db.prepare("SELECT kind FROM public_task_due").all()).toEqual([]);
    expect(db.prepare("SELECT id FROM hw_rating_sessions WHERE status='closed'").all()).toEqual([{id:"withdrawn"}]);
  } finally { db.close(); }
});
