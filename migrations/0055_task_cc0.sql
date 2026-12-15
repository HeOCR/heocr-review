-- Keep the historical receipt. A later click must never relicense earlier work.
-- Decisions and page-paste records already carry immutable terms_version fields.
ALTER TABLE public_task_votes ADD COLUMN consent_version TEXT NOT NULL DEFAULT 'pending-consent';
ALTER TABLE public_task_items ADD COLUMN origin TEXT;
ALTER TABLE hw_rating_answers ADD COLUMN consent_version TEXT NOT NULL DEFAULT 'pending-consent';
ALTER TABLE hw_rating_answers ADD COLUMN note_consent_version TEXT NOT NULL DEFAULT 'pending-consent';
ALTER TABLE page_checks ADD COLUMN consent_version TEXT NOT NULL DEFAULT 'pending-consent';
ALTER TABLE page_added_lines ADD COLUMN consent_version TEXT NOT NULL DEFAULT 'pending-consent';
ALTER TABLE synth_ranking_answers ADD COLUMN consent_version TEXT NOT NULL DEFAULT 'pending-consent';
ALTER TABLE synth_realism_trials ADD COLUMN consent_version TEXT NOT NULL DEFAULT 'pending-consent';
ALTER TABLE synth_realism_trials ADD COLUMN feedback_consent_version TEXT NOT NULL DEFAULT 'pending-consent';
ALTER TABLE ref_correct_answers ADD COLUMN consent_version TEXT NOT NULL DEFAULT 'pending-consent';
ALTER TABLE ref_correct_pages ADD COLUMN language_consent_version TEXT NOT NULL DEFAULT 'pending-consent';
ALTER TABLE ref_correct_lines ADD COLUMN language_consent_version TEXT NOT NULL DEFAULT 'pending-consent';
ALTER TABLE ref_correct_lines ADD COLUMN mark_consent_version TEXT NOT NULL DEFAULT 'pending-consent';

-- v1 explicitly covered labels, ratings, writing and uploads. Verify exact copy and time.
CREATE VIEW previous_open_cc0 AS SELECT reviewer_id,version,accepted_at FROM open_contribution_consents
 WHERE version='2026-12-14-v1' AND (
   (language='he' AND copy_sha256='e8e7f74ef49af229d270a2661304a8e9da3ca034f4bb14773077ebc7faaa5731') OR
   (language='en' AND copy_sha256='1beb33ad0506d16b5c52db9b7eb591c018611f5d09da8281e2019c2fb5ed672c'));
UPDATE public_task_votes AS v SET consent_version='2026-12-14-v1'
 WHERE EXISTS (SELECT 1 FROM previous_open_cc0 WHERE reviewer_id=v.rater_id AND accepted_at<=v.answered_at);
UPDATE hw_rating_answers AS a SET consent_version='2026-12-14-v1'
 WHERE EXISTS (SELECT 1 FROM previous_open_cc0 WHERE reviewer_id=a.rater_id AND accepted_at<=a.answered_at);
DROP VIEW previous_open_cc0;
-- Earlier review terms covered decisions and typed text. Undated notes, masks and
-- auxiliary marks stay pending unless an independent owner dedication applies.
CREATE VIEW previous_review_cc0 AS SELECT reviewer_id,min(created_at) AS accepted FROM consent_events
 WHERE kind='contribution_terms' AND terms_version='2026-11-18-v1' GROUP BY reviewer_id;
UPDATE hw_rating_answers AS a SET consent_version='2026-11-18-v1'
 WHERE consent_version='pending-consent' AND paint_mask_key IS NULL AND EXISTS
 (SELECT 1 FROM previous_review_cc0 WHERE reviewer_id=a.rater_id AND unixepoch(accepted,'subsec')*1000<=a.answered_at);
UPDATE page_checks AS a SET consent_version='2026-11-18-v1'
 WHERE EXISTS(SELECT 1 FROM previous_review_cc0 WHERE reviewer_id=a.reviewer_id AND accepted<=a.created_at);
UPDATE ref_correct_answers AS a SET consent_version='2026-11-18-v1'
 WHERE EXISTS(SELECT 1 FROM previous_review_cc0 c JOIN ref_correct_rounds r ON c.reviewer_id=r.reviewer_id
 WHERE r.id=a.round_id AND unixepoch(c.accepted,'subsec')*1000<=a.saved_at);
UPDATE synth_ranking_answers AS a SET consent_version='2026-11-18-v1'
 WHERE EXISTS(SELECT 1 FROM previous_review_cc0 c WHERE c.reviewer_id=a.reviewer_id
 AND unixepoch(c.accepted,'subsec')*1000<=a.chosen_at);
UPDATE synth_realism_trials AS a SET consent_version='2026-11-18-v1'
 WHERE EXISTS(SELECT 1 FROM previous_review_cc0 c WHERE c.reviewer_id=a.reviewer_id
 AND unixepoch(c.accepted,'subsec')*1000<=a.chosen_at);
DROP VIEW previous_review_cc0;

-- docs/decisions/2026-11-12-cc0.md records exactly 751 original decisions
-- by the sole maintainer. Match the complete snapshot or leave the binding
-- to the operator. No personal identifiers or admin role assumptions.
INSERT OR IGNORE INTO review_owner_accounts(reviewer_id)
 SELECT MIN(reviewer_id) FROM decisions
 WHERE terms_version='2026-11-07-v1' AND created_at<'2026-11-13'
 HAVING COUNT(*)=751 AND COUNT(DISTINCT reviewer_id)=1
   AND NOT EXISTS(SELECT 1 FROM review_owner_accounts);
-- An older round needs independent proof of material rights.
CREATE TABLE owner_cc0_material (
  manifest_sha256 TEXT PRIMARY KEY CHECK(length(manifest_sha256)=64),
  basis TEXT NOT NULL CHECK(basis IN ('pd','cc0','own'))
);
-- Paint imports require own synthetic images with an explicit TRAIN split.
INSERT OR IGNORE INTO owner_cc0_material
 SELECT s.manifest_sha256,'own' FROM hw_rating_sessions s
 WHERE s.mode='paint' AND s.review_split='train'
 AND EXISTS(SELECT 1 FROM hw_rating_items WHERE session_id=s.id)
 AND NOT EXISTS(SELECT 1 FROM hw_rating_items WHERE session_id=s.id AND
    (json_extract(meta_json,'$.synthetic') IS NOT 1 OR json_extract(meta_json,'$.split') IS NOT 'train'));
CREATE VIEW owner_cc0_ratings AS
 SELECT a.session_id,a.position,a.rater_id,'owner-cc0-2026-12-15' AS dedication
 FROM hw_rating_answers a JOIN review_owner_accounts o ON o.reviewer_id=a.rater_id
 JOIN hw_rating_sessions s ON s.id=a.session_id
 WHERE s.review_split='train' AND (
   EXISTS(SELECT 1 FROM owner_cc0_material m WHERE m.manifest_sha256=s.manifest_sha256)
   OR EXISTS(SELECT 1 FROM public_task_rounds r JOIN public_task_items i ON i.round_id=r.id
     JOIN json_each(i.positions) p ON p.value=a.position
     WHERE r.id=s.id AND r.rating_manifest_sha256=s.manifest_sha256 AND r.admission_sha256 IS NOT NULL
       AND r.split='train' AND i.origin IN ('synthetic','train_pd','train_cc0')));
-- No source text, raw submissions, or reviewer identities in these tags.
CREATE VIEW owner_cc0_corrections AS
 SELECT a.round_id,a.page_id,a.n,'owner-cc0-2026-12-15' AS dedication
 FROM ref_correct_answers a JOIN ref_correct_rounds r ON r.id=a.round_id
 JOIN review_owner_accounts o ON o.reviewer_id=r.reviewer_id
 JOIN owner_cc0_material m ON m.manifest_sha256=r.manifest_sha256;
CREATE VIEW owner_cc0_decisions AS
 SELECT d.id AS decision_id,'owner-cc0-2026-12-15' AS dedication
 FROM decisions d JOIN review_owner_accounts o ON o.reviewer_id=d.reviewer_id
 JOIN owner_cc0_material m ON m.manifest_sha256=d.proposal_sha256;
-- Keep the original terms field for audit, including the earlier owner relicence.
CREATE VIEW decision_consent AS
 SELECT d.id,d.terms_version,tag.dedication AS owner_dedication,
 CASE WHEN tag.dedication IS NOT NULL THEN tag.dedication
   WHEN d.terms_version IN ('2026-11-12-v1','2026-11-18-v1','2026-12-14-v1','2026-12-15-v2') THEN d.terms_version
   WHEN d.terms_version='2026-11-07-v1' AND d.created_at<'2026-11-13' AND o.reviewer_id IS NOT NULL THEN 'owner-cc0-2026-11-12'
   ELSE 'pending-consent' END AS consent_version
 FROM decisions d LEFT JOIN owner_cc0_decisions tag ON tag.decision_id=d.id
 LEFT JOIN review_owner_accounts o ON o.reviewer_id=d.reviewer_id;
-- A rating and a note can be entered independently, including across an undo.
-- The Worker verifies the new agreement before these writes. A missing receipt
-- cannot grant a licence, even during the migration/deploy interval.
CREATE TRIGGER stamp_hw_insert AFTER INSERT ON hw_rating_answers
 WHEN EXISTS(SELECT 1 FROM reviewers WHERE id=NEW.rater_id AND terms_version='2026-12-15-v2')
 BEGIN
 UPDATE hw_rating_answers SET consent_version='2026-12-15-v2',
   note_consent_version=CASE WHEN NEW.note IS NOT NULL THEN '2026-12-15-v2' ELSE 'pending-consent' END
 WHERE session_id=NEW.session_id AND rater_id=NEW.rater_id AND position=NEW.position;
 END;
CREATE TRIGGER stamp_hw_update AFTER UPDATE OF answered_at,note ON hw_rating_answers
 WHEN EXISTS(SELECT 1 FROM reviewers WHERE id=NEW.rater_id AND terms_version='2026-12-15-v2')
 BEGIN
 UPDATE hw_rating_answers SET
  consent_version=CASE WHEN NEW.answered_at IS NULL OR NEW.answered_at IS OLD.answered_at THEN OLD.consent_version ELSE '2026-12-15-v2' END,
  note_consent_version=CASE WHEN NEW.note IS NOT OLD.note AND NEW.note IS NOT NULL
    THEN '2026-12-15-v2' ELSE OLD.note_consent_version END
 WHERE session_id=NEW.session_id AND rater_id=NEW.rater_id AND position=NEW.position;
 END;

-- Free text must pass a separate identity screen on this exact submission.
CREATE TABLE public_text_clearance (
 item TEXT NOT NULL,rater_id TEXT NOT NULL,answered_at INTEGER NOT NULL,
 PRIMARY KEY(item,rater_id,answered_at)
);
CREATE TRIGGER clear_text_on_edit AFTER UPDATE ON public_task_votes BEGIN
 DELETE FROM public_text_clearance WHERE item=OLD.item AND rater_id=OLD.rater_id;
END;
CREATE TRIGGER clear_text_on_delete AFTER DELETE ON public_task_votes BEGIN
 DELETE FROM public_text_clearance WHERE item=OLD.item AND rater_id=OLD.rater_id;
END;
DROP VIEW public_task_export;
CREATE VIEW public_task_export AS
 SELECT i.round_id,x.kind,v.item,v.rater_id,v.answer,i.positions,r.split,v.realism,v.letter_json,
   o.reviewer_id IS NOT NULL AS owner_answer,
   CASE WHEN o.reviewer_id IS NOT NULL AND i.origin IN ('synthetic','train_pd','train_cc0')
     THEN 'owner-cc0-2026-12-15' END AS owner_dedication,
   v.consent_version,'CC0-1.0' AS licence,'train' AS allowed_use
 FROM public_task_votes v JOIN public_task_items i ON i.id=v.item
 JOIN public_stream_items x ON x.id=i.id
 JOIN public_task_rounds r ON r.id=i.round_id
 LEFT JOIN review_owner_accounts o ON o.reviewer_id=v.rater_id
 WHERE r.public=1 AND r.admission_sha256 IS NOT NULL AND r.split='train'
 AND (r.rating_manifest_sha256 IS NULL OR EXISTS(SELECT 1 FROM hw_rating_sessions s
    WHERE s.id=r.id AND s.public=1 AND s.review_split='train' AND s.manifest_sha256=r.rating_manifest_sha256))
 AND i.origin IN ('synthetic','train_cc0','train_pd','cc_by')
 AND i.gold IS NULL AND v.answer IS NOT NULL
 AND v.consent_version IN ('2026-12-14-v1','2026-12-15-v2')
 AND NOT EXISTS(SELECT 1 FROM hw_rater_drops d WHERE d.rater_id=v.rater_id)
 AND ((i.kind='verify' AND v.answer IN ('yes','no'))
    OR (x.kind='letter' AND v.realism BETWEEN 1 AND 5 AND (v.answer='unreadable' OR
      (length(v.answer)=1 AND v.answer GLOB '[א-ת0-9]')))
    OR (x.kind IN ('handwriting','glyph') AND v.answer IN ('1','2','3','4','5'))
    OR (i.kind='pair' AND v.answer IN ('a','b','tie'))
    OR (i.kind IN ('correct','transcribe','niqqud') AND EXISTS(SELECT 1 FROM public_text_clearance c
      WHERE c.item=v.item AND c.rater_id=v.rater_id AND c.answered_at=v.answered_at)));

-- Only a complete admitted TRAIN round can export numeric ratings. Do not
-- export prompts, typed text, notes, scores on controls, proof materials or masks.
CREATE VIEW public_rating_export AS
 SELECT s.id AS round_id,t.position AS item,t.kind,a.rater_id,CAST(a.value AS TEXT) AS answer,
   'CC0-1.0' AS licence,CASE WHEN o.dedication IS NOT NULL THEN o.dedication ELSE a.consent_version END AS consent_version,
   o.dedication AS owner_dedication
 FROM hw_rating_answers a JOIN hw_rating_sessions s ON s.id=a.session_id
 JOIN hw_rating_trials t ON t.session_id=a.session_id AND t.position=a.position
 LEFT JOIN owner_cc0_ratings o ON o.session_id=a.session_id AND o.rater_id=a.rater_id AND o.position=a.position
 WHERE s.public=1 AND s.public_admission_sha256 IS NOT NULL AND s.review_split='train' AND s.mode='rating'
 AND a.answered_at IS NOT NULL AND a.skipped=0 AND ((t.kind='score' AND a.value BETWEEN 1 AND 5) OR (t.kind='pair' AND a.value IN (0,1,2)))
 AND (o.dedication IS NOT NULL OR a.consent_version IN ('2026-11-18-v1','2026-12-14-v1','2026-12-15-v2'))
 AND NOT EXISTS(SELECT 1 FROM hw_rater_drops d WHERE d.rater_id=a.rater_id);

-- Legacy consumers require a fixed file format. Bind operator clearance to
-- the exact source, proposals and response snapshot, never a batch name alone.
CREATE TABLE public_batch_clearances (
  batch_id TEXT NOT NULL REFERENCES batches(id),
  snapshot_sha256 TEXT NOT NULL CHECK(length(snapshot_sha256)=64),
  split TEXT NOT NULL CHECK(split='train'),
  privacy TEXT NOT NULL CHECK(privacy='no_identities'),
  material TEXT NOT NULL CHECK(material='public'),
  PRIMARY KEY(batch_id,snapshot_sha256)
);
