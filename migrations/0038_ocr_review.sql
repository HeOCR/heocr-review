-- OCR review uses the signed-in rating queue, with access limited to project admins.
ALTER TABLE hw_rating_sessions ADD COLUMN mode TEXT NOT NULL DEFAULT 'rating'
  CHECK(mode IN ('rating', 'pointed', 'error_triage'));
ALTER TABLE hw_rating_trials ADD COLUMN reference_text TEXT;
