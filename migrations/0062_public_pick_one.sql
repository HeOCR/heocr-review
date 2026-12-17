-- Pick-one goes public per round. One answer decides a line, the owner's or a volunteer's. Each reviewer works on a
-- random batch leased to them alone, so no line is shown to two people; an abandoned lease expires.
CREATE TABLE pick_rounds (
  round TEXT PRIMARY KEY,
  public INTEGER NOT NULL DEFAULT 0 CHECK(public IN (0,1)),
  credit_he TEXT CHECK(credit_he IS NULL OR length(credit_he) BETWEEN 1 AND 200),
  credit_en TEXT CHECK(credit_en IS NULL OR length(credit_en) BETWEEN 1 AND 200),
  dash_rule INTEGER NOT NULL DEFAULT 0 CHECK(dash_rule IN (0,1)),
  CHECK(public=0 OR (credit_he IS NOT NULL AND credit_en IS NOT NULL))
);
INSERT INTO pick_rounds(round) SELECT DISTINCT round FROM pick_slices;
-- The scan each line came from, credited on public items. Public items need one.
ALTER TABLE pick_items ADD COLUMN source_url TEXT CHECK(source_url IS NULL OR source_url GLOB 'https://archive.org/*');
-- A later package can supersede unanswered items without deleting them.
ALTER TABLE pick_items ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1));
-- Every earlier answer is the owner's: only the owner could answer before this migration.
ALTER TABLE pick_answers ADD COLUMN owner INTEGER NOT NULL DEFAULT 1 CHECK(owner IN (0,1));
ALTER TABLE pick_answers ADD COLUMN consent_version TEXT;
ALTER TABLE pick_answers ADD COLUMN licence TEXT CHECK(licence IS NULL OR licence='CC0-1.0');

CREATE TABLE pick_leases (
  item_id TEXT PRIMARY KEY REFERENCES pick_items(id),
  reviewer_id TEXT NOT NULL REFERENCES reviewers(id),
  claimed_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX pick_leases_reviewer ON pick_leases(reviewer_id,expires_at);

-- Answers that decide a line: the owner's, or a volunteer's who has not been dropped (a dropped rater's line returns to the pool).
CREATE VIEW pick_valid_answers AS
SELECT a.* FROM pick_answers a
WHERE a.owner=1 OR NOT EXISTS (SELECT 1 FROM hw_rater_drops d WHERE d.rater_id=a.reviewer_id);
