-- Handwriting rating batches (docs/runbooks/hw-rating.md): an invited rater works on one batch of consecutive
-- trial positions at a time; admins keep the full round and get no rows here. Batches are handed out by coverage.
CREATE TABLE hw_rating_batches (
  session_id TEXT NOT NULL,
  rater_id TEXT NOT NULL,
  batch INTEGER NOT NULL CHECK(batch >= 1),
  first_position INTEGER NOT NULL CHECK(first_position >= 1),
  last_position INTEGER NOT NULL,
  assigned_at INTEGER NOT NULL,
  CHECK(last_position >= first_position),
  PRIMARY KEY(session_id, rater_id, batch)
);
CREATE INDEX hw_rating_batches_coverage ON hw_rating_batches(session_id, batch);

-- Answers given before batches existed keep their place: each invited rater gets the 40-trial batches they answered in.
INSERT INTO hw_rating_batches (session_id, rater_id, batch, first_position, last_position, assigned_at)
  SELECT a.session_id, a.rater_id, (a.position - 1) / 40 + 1,
    ((a.position - 1) / 40) * 40 + 1, MIN(((a.position - 1) / 40 + 1) * 40, s.trials), MIN(a.answered_at)
  FROM hw_rating_answers a
    JOIN hw_raters r ON r.reviewer_id = a.rater_id
    JOIN hw_rating_sessions s ON s.id = a.session_id
  WHERE a.answered_at IS NOT NULL
  GROUP BY a.session_id, a.rater_id, (a.position - 1) / 40;
