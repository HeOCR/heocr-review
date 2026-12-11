ALTER TABLE hw_rating_answers ADD COLUMN note TEXT CHECK(note IS NULL OR length(note) <= 2000);
ALTER TABLE hw_rating_answers ADD COLUMN reference_wrong INTEGER NOT NULL DEFAULT 0 CHECK(reference_wrong IN (0, 1));
