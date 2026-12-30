-- Permanent retirement, even if the round is withdrawn and reopened. These are the
-- only prompts the anonymous trial can show. Preserve sealed imports and past votes.
CREATE VIEW retired_trial_checks(ordinal,item,image_sha256,alternative,answer_index) AS VALUES
  (1,'7058c187ffe3ceb2e24e158891f3c670465eeb5fd0c2e7705176cd707f4bb1fd',
     'c6ceeae6bde50f7a7e920a4824110ca1f9eed71d41be9683d79232d3fd0b55a6','בא בשעה',1),
  (2,'c82570e820f5a210a0ee749f252ae8d47494a3256fed8379e891f35be6075569',
     'b226a3c95221640d7bfb774e617de481ca784089fbe3a1b84e5c5b4da25e003b','שר העיד',0),
  (3,'1cd1adce800a6eeb0f3c4bc778f52c33714792b07a81b621ff062bde2e2b37d2',
     '31180588ade8a79d5778270af9f7cf0eb7fd402f987592266cf2afe0f5f48425','ולא זז',0),
  (4,'1b2108ac43d4c5411d5c4990bd0ecb8e852e4c96a96cb10968bdb87ab9b8b0dc',
     '87783a8c02196673821343d2c4a647e9598a5eef1e04b2d86a98a40fdecf39bf','חיה בה',1),
  (5,'6c83467dc665e1451eb5bf1cc0019664f6b9d23eeb2ccca4eb08a5401b34fd44',
     '0be810a62dc3df399f16830b0e0a4b147b8e9028d300c05fdd867b5921dad858','באמת לו',0);

DROP VIEW public_task_due;
DROP VIEW admitted_task_due;
CREATE VIEW admitted_task_due AS
  SELECT i.*,r.bundle_sha256,r.rating_manifest_sha256,coalesce(x.votes,0) AS votes
  FROM public_stream_items i JOIN public_task_rounds r ON r.id=i.round_id
  LEFT JOIN public_task_results x ON i.id=x.item
  WHERE i.id NOT IN (SELECT item FROM retired_trial_checks)
  AND r.public=1 AND r.split='train' AND r.admission_sha256 IS NOT NULL
  AND (r.rating_manifest_sha256 IS NULL OR EXISTS(SELECT 1 FROM hw_rating_sessions s WHERE s.id=r.id
    AND s.public=1 AND s.review_split='train' AND s.status='open' AND s.manifest_sha256=r.rating_manifest_sha256))
  AND (i.gold IS NOT NULL OR (x.consensus IS NULL AND coalesce(x.votes,0)<3
    AND NOT EXISTS (SELECT 1 FROM closed_public_tasks c WHERE c.round_id=i.round_id AND c.kind=i.kind)));
CREATE VIEW public_task_due AS
  SELECT i.* FROM admitted_task_due i WHERE (i.synthetic=0 AND i.rating_manifest_sha256 IS NULL) OR i.gold IS NOT NULL
    OR NOT EXISTS (SELECT 1 FROM retired_synthetic x WHERE x.round_id=i.round_id AND x.kind=i.kind);
