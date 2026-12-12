-- Reference correction: the owner can mark a whole page, or single lines, as Arabic (docs/runbooks/ref-correct.md).
-- Marked lines need no Hebrew answer; they stay in the export flagged "ara" and out of the Hebrew reference text.
-- Saved answers are never changed by a mark. NULL means Hebrew, the default.
ALTER TABLE ref_correct_pages ADD COLUMN language TEXT CHECK(language IS NULL OR language = 'ara');
ALTER TABLE ref_correct_pages ADD COLUMN language_at INTEGER;
ALTER TABLE ref_correct_lines ADD COLUMN language TEXT CHECK(language IS NULL OR language = 'ara');
ALTER TABLE ref_correct_lines ADD COLUMN language_at INTEGER;
