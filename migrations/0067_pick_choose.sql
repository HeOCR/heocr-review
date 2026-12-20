-- Pick 1 of 4 ("choose"): a crop with 3-4 candidate readings plus "none of these" / "can't tell". Several volunteers answer
-- each item (3, or up to 30 for a known-answer item); the answers are combined offline (Dawid-Skene). SQLite cannot widen a
-- CHECK: pick_rounds and pick_answers are rebuilt with every row kept; the new item fields are plain added columns.
PRAGMA defer_foreign_keys = true;

CREATE TABLE pick_rounds_v3 (
  round TEXT PRIMARY KEY,
  public INTEGER NOT NULL DEFAULT 0 CHECK(public IN (0,1)),
  credit_he TEXT CHECK(credit_he IS NULL OR length(credit_he) BETWEEN 1 AND 200),
  credit_en TEXT CHECK(credit_en IS NULL OR length(credit_en) BETWEEN 1 AND 200),
  dash_rule INTEGER NOT NULL DEFAULT 0 CHECK(dash_rule IN (0,1)),
  kind TEXT NOT NULL DEFAULT 'pick' CHECK(kind IN ('pick','confirm','type','choose')),
  CHECK(public=0 OR (credit_he IS NOT NULL AND credit_en IS NOT NULL))
);
INSERT INTO pick_rounds_v3(round,public,credit_he,credit_en,dash_rule,kind)
  SELECT round,public,credit_he,credit_en,dash_rule,kind FROM pick_rounds;
DROP TABLE pick_rounds;
ALTER TABLE pick_rounds_v3 RENAME TO pick_rounds;

DROP VIEW pick_valid_answers;
CREATE TABLE pick_answers_v4 (
  item_id TEXT NOT NULL REFERENCES pick_items(id),
  reviewer_id TEXT NOT NULL REFERENCES reviewers(id),
  choice TEXT NOT NULL CHECK(choice IN ('A','Gemini','neither','correct','wrong','unsure','submit','unreadable','not_one_line','o1','o2','o3','o4')),
  note TEXT NOT NULL DEFAULT '' CHECK(length(note)<=1000),
  answered_at TEXT NOT NULL,
  owner INTEGER NOT NULL DEFAULT 1 CHECK(owner IN (0,1)),
  consent_version TEXT,
  licence TEXT CHECK(licence IS NULL OR licence='CC0-1.0'),
  fix TEXT CHECK(fix IS NULL OR (choice IN ('wrong','submit') AND length(fix) BETWEEN 1 AND 2000)),
  CHECK(choice<>'submit' OR fix IS NOT NULL),
  PRIMARY KEY(item_id,reviewer_id)
);
INSERT INTO pick_answers_v4(item_id,reviewer_id,choice,note,answered_at,owner,consent_version,licence,fix)
  SELECT item_id,reviewer_id,choice,note,answered_at,owner,consent_version,licence,fix FROM pick_answers;
DROP TABLE pick_answers;
ALTER TABLE pick_answers_v4 RENAME TO pick_answers;

CREATE VIEW pick_valid_answers AS
SELECT a.* FROM pick_answers a
WHERE a.owner=1 OR NOT EXISTS (SELECT 1 FROM hw_rater_drops d WHERE d.rater_id=a.reviewer_id);

-- JSON array of 3-4 candidate strings; NULL for every other kind. The known answer ('o1'..'o4' or 'neither') is never sent to a client.
ALTER TABLE pick_items ADD COLUMN candidates TEXT CHECK(candidates IS NULL OR json_valid(candidates));
ALTER TABLE pick_items ADD COLUMN gold TEXT CHECK(gold IS NULL OR gold IN ('o1','o2','o3','o4','neither'));
ALTER TABLE pick_items ADD COLUMN work_id TEXT CHECK(work_id IS NULL OR length(work_id) BETWEEN 1 AND 80);
ALTER TABLE pick_items ADD COLUMN context TEXT CHECK(context IS NULL OR length(context) BETWEEN 1 AND 2000);
