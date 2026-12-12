-- Reference correction: the owner can mark a line as not on the page (the readers invented it). The line counts as
-- done and adds no text to the reference; any saved answer is kept but ignored. Reversible (docs/runbooks/ref-correct.md).
ALTER TABLE ref_correct_lines ADD COLUMN not_on_page INTEGER NOT NULL DEFAULT 0 CHECK(not_on_page IN (0, 1));
ALTER TABLE ref_correct_lines ADD COLUMN not_on_page_at INTEGER;
