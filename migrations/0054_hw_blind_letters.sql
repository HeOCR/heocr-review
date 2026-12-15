-- Keep the existing score constraint. The marker distinguishes the two-part blind glyph task.
ALTER TABLE hw_rating_trials ADD COLUMN blind_letter INTEGER NOT NULL DEFAULT 0
  CHECK (blind_letter=0 OR (blind_letter=1 AND kind='score' AND unit='glyph' AND prompt IS NULL AND reference_text IS NULL));
ALTER TABLE hw_rating_answers ADD COLUMN letter_json TEXT
  CHECK (letter_json IS NULL OR (json_valid(letter_json) AND value BETWEEN 1 AND 5 AND skipped=0 AND flagged=0));

-- The original position and media checks in 0053 still apply to every glyph.
-- A linked, admitted blind glyph has a distinct public task and answer format.
ALTER TABLE public_task_items ADD COLUMN synthetic INTEGER NOT NULL DEFAULT 0 CHECK(synthetic IN (0,1));
ALTER TABLE public_task_votes ADD COLUMN realism INTEGER CHECK(realism IS NULL OR realism BETWEEN 1 AND 5);
ALTER TABLE public_task_votes ADD COLUMN letter_json TEXT
  CHECK ((letter_json IS NULL AND realism IS NULL) OR
    (letter_json IS NOT NULL AND json_valid(letter_json) AND realism IS NOT NULL AND
     answer IS NOT NULL AND answer IS json_extract(letter_json,'$.identification')));

CREATE VIEW public_stream_items AS
  SELECT i.id,i.round_id,
    CASE WHEN t.blind_letter=1 THEN 'letter' ELSE i.kind END AS kind,
    i.media,i.prompt,i.variant,i.attribution,i.positions,i.gold,i.synthetic
  FROM public_task_items i JOIN public_task_rounds r ON r.id=i.round_id
  LEFT JOIN hw_rating_trials t ON r.rating_manifest_sha256 IS NOT NULL
    AND t.session_id=i.round_id AND t.position=json_extract(i.positions,'$[0]')
  LEFT JOIN hw_rating_sessions s ON s.id=t.session_id
  WHERE coalesce(t.blind_letter,0)=0 OR
    (r.split='train' AND r.manifest_sha256=s.manifest_sha256 AND r.admission_sha256=s.public_admission_sha256
     AND i.kind='glyph' AND i.synthetic=1 AND i.prompt IS NULL AND i.variant IS NULL
     AND EXISTS (SELECT 1 FROM hw_rating_items a WHERE a.session_id=t.session_id AND a.item_id=t.item_a
       AND json_type(a.meta_json,'$.synthetic')='true' AND json_extract(a.meta_json,'$.split')='train'));

DROP VIEW public_task_due;
DROP VIEW public_task_export;
CREATE VIEW public_task_due AS
  SELECT i.*,r.bundle_sha256,r.rating_manifest_sha256,coalesce(x.votes,0) AS votes
  FROM public_stream_items i JOIN public_task_rounds r ON r.id=i.round_id
  LEFT JOIN public_task_results x ON i.id=x.item
  WHERE r.public=1 AND r.admission_sha256 IS NOT NULL
  AND (r.rating_manifest_sha256 IS NULL OR EXISTS(SELECT 1 FROM hw_rating_sessions s WHERE s.id=r.id
    AND s.public=1 AND s.status='open' AND s.manifest_sha256=r.rating_manifest_sha256))
  AND (i.gold IS NOT NULL OR (x.consensus IS NULL AND coalesce(x.votes,0)<3));

-- Operator-only D1 readback. Keep dropped answers for analysis, never return keys to the browser.
CREATE VIEW public_task_export AS
  SELECT i.round_id,i.kind,v.item,v.rater_id,v.answer,v.realism,v.letter_json,i.positions,r.split,
    EXISTS(SELECT 1 FROM review_owner_accounts o WHERE o.reviewer_id=v.rater_id) AS owner_answer,
    CASE r.split WHEN 'dev' THEN 'labels_only' ELSE 'train' END AS allowed_use,
    EXISTS(SELECT 1 FROM hw_rater_drops d WHERE d.rater_id=v.rater_id) AS dropped,
    i.gold IS NOT NULL AS control,
    CASE WHEN i.gold IS NOT NULL AND v.answer IS NOT NULL THEN v.answer=i.gold END AS control_match,
    CASE WHEN i.gold IS NULL THEN x.consensus END AS consensus
  FROM public_task_votes v JOIN public_stream_items i ON i.id=v.item
  JOIN public_task_rounds r ON r.id=i.round_id
  LEFT JOIN public_task_results x ON v.item=x.item;
