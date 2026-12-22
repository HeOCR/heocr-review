-- Photos sent by an admin account are tagged, so the data team decides whether they go in.
ALTER TABLE adult_uploads ADD COLUMN admin INTEGER NOT NULL DEFAULT 0 CHECK(admin IN (0,1));
