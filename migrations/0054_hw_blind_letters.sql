-- Keep the existing score constraint. The marker distinguishes the two-part blind glyph task.
ALTER TABLE hw_rating_trials ADD COLUMN blind_letter INTEGER NOT NULL DEFAULT 0
  CHECK (blind_letter=0 OR (blind_letter=1 AND kind='score' AND unit='glyph' AND prompt IS NULL AND reference_text IS NULL));
ALTER TABLE hw_rating_answers ADD COLUMN letter_json TEXT
  CHECK (letter_json IS NULL OR (json_valid(letter_json) AND value BETWEEN 1 AND 5 AND skipped=0 AND flagged=0));
