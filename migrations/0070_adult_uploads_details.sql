-- Optional details a writer may give about a photo (all may stay NULL): ink colour, notebook paper, written on both sides.
ALTER TABLE adult_uploads ADD COLUMN ink TEXT CHECK(ink IN ('blue','black'));
ALTER TABLE adult_uploads ADD COLUMN notebook INTEGER CHECK(notebook IN (0,1));
ALTER TABLE adult_uploads ADD COLUMN two_sided INTEGER CHECK(two_sided IN (0,1));
