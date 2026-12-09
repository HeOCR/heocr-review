-- Handwriting rating invites may admit several raters (docs/runbooks/hw-rating.md): up to max_uses distinct signed-in
-- reviewers before the link expires. One claim row per reviewer and invite, so a removed rater cannot rejoin with it.
ALTER TABLE hw_rating_invites ADD COLUMN max_uses INTEGER NOT NULL DEFAULT 1 CHECK(max_uses BETWEEN 1 AND 100);
ALTER TABLE hw_rating_invites ADD COLUMN uses INTEGER NOT NULL DEFAULT 0;

CREATE TABLE hw_rating_invite_claims (
  invite_sha256 TEXT NOT NULL,
  reviewer_id TEXT NOT NULL,
  claimed_at INTEGER NOT NULL,
  PRIMARY KEY(invite_sha256, reviewer_id)
);

INSERT INTO hw_rating_invite_claims (invite_sha256, reviewer_id, claimed_at)
  SELECT invite_sha256, claimed_by, claimed_at FROM hw_rating_invites WHERE claimed_by IS NOT NULL;
UPDATE hw_rating_invites SET uses = (SELECT COUNT(*) FROM hw_rating_invite_claims c WHERE c.invite_sha256 = hw_rating_invites.invite_sha256);
