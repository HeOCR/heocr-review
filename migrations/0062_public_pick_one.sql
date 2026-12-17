-- Pick-one goes public per round: two agreeing public votes settle an item; a disagreement goes to the owner.
-- Owner answers always win and keep the item out of the public stream.
CREATE TABLE pick_rounds (
  round TEXT PRIMARY KEY,
  public INTEGER NOT NULL DEFAULT 0 CHECK(public IN (0,1)),
  credit_he TEXT CHECK(credit_he IS NULL OR length(credit_he) BETWEEN 1 AND 200),
  credit_en TEXT CHECK(credit_en IS NULL OR length(credit_en) BETWEEN 1 AND 200),
  dash_rule INTEGER NOT NULL DEFAULT 0 CHECK(dash_rule IN (0,1)),
  CHECK(public=0 OR (credit_he IS NOT NULL AND credit_en IS NOT NULL))
);
INSERT INTO pick_rounds(round) SELECT DISTINCT round FROM pick_slices;
-- A slice the owner keeps for himself is never shown publicly.
ALTER TABLE pick_slices ADD COLUMN owner_keep INTEGER NOT NULL DEFAULT 0 CHECK(owner_keep IN (0,1));
-- The scan each line came from, credited on public items. Public items need one.
ALTER TABLE pick_items ADD COLUMN source_url TEXT CHECK(source_url IS NULL OR source_url GLOB 'https://archive.org/*');
-- A later package can supersede unanswered items without deleting them or their votes.
ALTER TABLE pick_items ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1));
-- Every earlier answer is the owner's: only the owner could answer before this migration.
ALTER TABLE pick_answers ADD COLUMN owner INTEGER NOT NULL DEFAULT 1 CHECK(owner IN (0,1));
ALTER TABLE pick_answers ADD COLUMN consent_version TEXT;
ALTER TABLE pick_answers ADD COLUMN licence TEXT CHECK(licence IS NULL OR licence='CC0-1.0');
CREATE INDEX pick_answers_owner ON pick_answers(owner,item_id);

-- Public votes that count: not the owner's, not from a dropped rater.
CREATE VIEW pick_public_votes AS
SELECT a.* FROM pick_answers a
WHERE a.owner=0 AND NOT EXISTS (SELECT 1 FROM hw_rater_drops d WHERE d.rater_id=a.reviewer_id);

-- Per active item: its owner answer, public vote count and whether two public votes disagree.
CREATE VIEW pick_status AS
SELECT i.id, i.round, i.slice, i.ord, s.owner_keep, r.public,
  (SELECT a.choice FROM pick_answers a WHERE a.item_id=i.id AND a.owner=1 ORDER BY a.answered_at DESC LIMIT 1) AS owner_choice,
  (SELECT count(*) FROM pick_public_votes v WHERE v.item_id=i.id) AS votes,
  (SELECT count(DISTINCT v.choice) FROM pick_public_votes v WHERE v.item_id=i.id) AS choices
FROM pick_items i
JOIN pick_slices s ON s.round=i.round AND s.slice=i.slice AND s.active=1
JOIN pick_rounds r ON r.round=i.round
WHERE i.active=1;
