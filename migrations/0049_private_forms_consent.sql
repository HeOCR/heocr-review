-- The private form cohort records consent for evaluation only. Existing receipts retain their licence.
DROP VIEW contributor_handwriting_release_candidates;

CREATE TABLE contributor_submissions_new (
  writer_id TEXT NOT NULL REFERENCES contributor_enrolments(writer_id),
  task_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('print','form','line','handwriting')),
  policy_version TEXT NOT NULL,
  policy_licence TEXT NOT NULL CHECK(policy_licence='cc0_open' OR (policy_licence='private_eval_only' AND kind='form')),
  guardian_sha256 TEXT,
  assent_sha256 TEXT NOT NULL,
  reference_sha256 TEXT,
  content_sha256 TEXT NOT NULL UNIQUE,
  storage_key TEXT UNIQUE,
  review_result_json TEXT,
  uploaded_at TEXT NOT NULL,
  PRIMARY KEY(writer_id, task_id),
  CHECK((kind IN ('form','handwriting'))=(reference_sha256 IS NOT NULL)),
  CHECK((kind='line')=(review_result_json IS NOT NULL)),
  CHECK((kind<>'line')=(storage_key IS NOT NULL))
);

INSERT INTO contributor_submissions_new SELECT * FROM contributor_submissions;
DROP TABLE contributor_submissions;
ALTER TABLE contributor_submissions_new RENAME TO contributor_submissions;

CREATE VIEW contributor_handwriting_release_candidates AS
  SELECT s.*, r.config_sha256, r.split
  FROM contributor_submissions s
  JOIN contributor_enrolments e USING(writer_id)
  JOIN contributor_handwriting_roster r USING(writer_id)
  WHERE s.kind='handwriting' AND e.withdrawn_at IS NULL
    AND e.split=r.split AND e.age_band=r.age_band
    AND (s.task_id GLOB ('HW-V3-' || r.set_id || '0[1-4]')
      OR (r.kids_second_set IS NOT NULL AND s.task_id GLOB ('HW-V3-' || r.kids_second_set || '0[1-4]')))
    AND EXISTS (SELECT 1 FROM contributor_handwriting_pins pin
      WHERE pin.config_sha256=r.config_sha256 AND pin.through_ordinal>=r.ordinal)
    AND NOT EXISTS (SELECT 1 FROM contributor_handwriting_publications p
      WHERE p.content_sha256=s.content_sha256);
