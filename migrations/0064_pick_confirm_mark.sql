-- Confirm-mark: a pick-one round can show one reading with its uncertain marks highlighted (a dash or a quote the readers
-- agree on but the crop may not), answered "correct", "wrong" (with an optional fixed line) or "unsure".
PRAGMA defer_foreign_keys = true;
ALTER TABLE pick_rounds ADD COLUMN kind TEXT NOT NULL DEFAULT 'pick' CHECK(kind IN ('pick','confirm'));

-- SQLite cannot widen a CHECK in place: rebuild pick_answers with the new choices and the fix, keeping every row.
DROP VIEW pick_valid_answers;
CREATE TABLE pick_answers_v2 (
  item_id TEXT NOT NULL REFERENCES pick_items(id),
  reviewer_id TEXT NOT NULL REFERENCES reviewers(id),
  choice TEXT NOT NULL CHECK(choice IN ('A','Gemini','neither','correct','wrong','unsure')),
  note TEXT NOT NULL DEFAULT '' CHECK(length(note)<=1000),
  answered_at TEXT NOT NULL,
  owner INTEGER NOT NULL DEFAULT 1 CHECK(owner IN (0,1)),
  consent_version TEXT,
  licence TEXT CHECK(licence IS NULL OR licence='CC0-1.0'),
  fix TEXT CHECK(fix IS NULL OR (choice='wrong' AND length(fix) BETWEEN 1 AND 2000)),
  PRIMARY KEY(item_id,reviewer_id)
);
INSERT INTO pick_answers_v2(item_id,reviewer_id,choice,note,answered_at,owner,consent_version,licence)
  SELECT item_id,reviewer_id,choice,note,answered_at,owner,consent_version,licence FROM pick_answers;
DROP TABLE pick_answers;
ALTER TABLE pick_answers_v2 RENAME TO pick_answers;

CREATE VIEW pick_valid_answers AS
SELECT a.* FROM pick_answers a
WHERE a.owner=1 OR NOT EXISTS (SELECT 1 FROM hw_rater_drops d WHERE d.rater_id=a.reviewer_id);
