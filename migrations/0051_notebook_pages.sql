CREATE TABLE notebook_pages (
  code TEXT PRIMARY KEY,
  writer_id TEXT NOT NULL REFERENCES contributor_enrolments(writer_id) ON DELETE CASCADE,
  catalog_sha256 TEXT NOT NULL CHECK(length(catalog_sha256)=64),
  prompt_id TEXT NOT NULL,
  manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)),
  issued_at INTEGER NOT NULL,
  UNIQUE(writer_id,catalog_sha256,prompt_id)
);
