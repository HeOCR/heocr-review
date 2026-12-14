ALTER TABLE reviewers ADD COLUMN identity_tag TEXT;
ALTER TABLE contributor_enrolments ADD COLUMN open_contribution INTEGER NOT NULL DEFAULT 0 CHECK(open_contribution IN (0,1));

CREATE TABLE open_contribution_consents (
  reviewer_id TEXT NOT NULL,
  version TEXT NOT NULL,
  copy_sha256 TEXT NOT NULL CHECK(length(copy_sha256)=64),
  language TEXT NOT NULL CHECK(language IN ('he','en')),
  accepted_at INTEGER NOT NULL,
  PRIMARY KEY(reviewer_id, version)
);

CREATE TABLE hw_rater_drops (
  rater_id TEXT PRIMARY KEY,
  dropped_at INTEGER NOT NULL
);

ALTER TABLE hw_rating_sessions ADD COLUMN public INTEGER NOT NULL DEFAULT 0 CHECK(public IN (0,1));
ALTER TABLE hw_rating_sessions ADD COLUMN public_admission_sha256 TEXT CHECK(length(public_admission_sha256)=64);

CREATE TRIGGER admit_rating_round BEFORE UPDATE OF public,public_admission_sha256 ON hw_rating_sessions
WHEN NEW.public=1 AND (NEW.public_admission_sha256 IS NULL OR NEW.mode='paint' OR
  NOT EXISTS (SELECT 1 FROM hw_rating_items WHERE session_id=NEW.id) OR
  (SELECT COUNT(*) FROM hw_rating_trials WHERE session_id=NEW.id) <> NEW.trials OR
  EXISTS (SELECT 1 FROM hw_rating_items WHERE session_id=NEW.id AND r2_key <> (
    'public-contribution/rating/' || NEW.id || '/' || sha256 || CASE content_type
      WHEN 'image/png' THEN '.png' WHEN 'image/jpeg' THEN '.jpg' ELSE '.webp' END)))
BEGIN SELECT RAISE(ABORT,'public rating requires the complete admitted TRAIN namespace'); END;

CREATE TRIGGER admit_rating_round_after_import BEFORE INSERT ON hw_rating_sessions WHEN NEW.public=1
BEGIN SELECT RAISE(ABORT,'import all admitted items before opening the round'); END;

-- An admitted manifest's rows stay pinned even after an operator closes the round.
CREATE TRIGGER admitted_rating_item_update BEFORE UPDATE ON hw_rating_items
WHEN (SELECT public_admission_sha256 FROM hw_rating_sessions WHERE id=OLD.session_id) IS NOT NULL
  OR (SELECT public_admission_sha256 FROM hw_rating_sessions WHERE id=NEW.session_id) IS NOT NULL
BEGIN SELECT RAISE(ABORT,'admitted public round items are immutable'); END;
CREATE TRIGGER admitted_rating_item_insert BEFORE INSERT ON hw_rating_items
WHEN (SELECT public_admission_sha256 FROM hw_rating_sessions WHERE id=NEW.session_id) IS NOT NULL
BEGIN SELECT RAISE(ABORT,'admitted public round items are immutable'); END;
CREATE TRIGGER admitted_rating_item_delete BEFORE DELETE ON hw_rating_items
WHEN (SELECT public_admission_sha256 FROM hw_rating_sessions WHERE id=OLD.session_id) IS NOT NULL
BEGIN SELECT RAISE(ABORT,'admitted public round items are immutable'); END;
CREATE TRIGGER admitted_rating_trial_update BEFORE UPDATE ON hw_rating_trials
WHEN (SELECT public_admission_sha256 FROM hw_rating_sessions WHERE id=OLD.session_id) IS NOT NULL
  OR (SELECT public_admission_sha256 FROM hw_rating_sessions WHERE id=NEW.session_id) IS NOT NULL
BEGIN SELECT RAISE(ABORT,'admitted public round trials are immutable'); END;
CREATE TRIGGER admitted_rating_trial_insert BEFORE INSERT ON hw_rating_trials
WHEN (SELECT public_admission_sha256 FROM hw_rating_sessions WHERE id=NEW.session_id) IS NOT NULL
BEGIN SELECT RAISE(ABORT,'admitted public round trials are immutable'); END;
CREATE TRIGGER admitted_rating_trial_delete BEFORE DELETE ON hw_rating_trials
WHEN (SELECT public_admission_sha256 FROM hw_rating_sessions WHERE id=OLD.session_id) IS NOT NULL
BEGIN SELECT RAISE(ABORT,'admitted public round trials are immutable'); END;
