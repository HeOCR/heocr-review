ALTER TABLE hw_rating_sessions ADD COLUMN notes_enabled INTEGER NOT NULL DEFAULT 0 CHECK(notes_enabled IN (0, 1));
