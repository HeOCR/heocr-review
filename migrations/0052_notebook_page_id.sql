-- Historical assignments have no catalog-v2 identifier. A page stays spent across
-- catalog revisions, genre filters, concurrent tabs, notebook and print.
ALTER TABLE notebook_pages ADD COLUMN page_id TEXT;
CREATE UNIQUE INDEX notebook_writer_page ON notebook_pages(writer_id, page_id)
  WHERE page_id IS NOT NULL;
