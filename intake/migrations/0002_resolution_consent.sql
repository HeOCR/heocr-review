-- Human adjudication is a separate submission from a third read.
ALTER TABLE hw_resolution ADD COLUMN consent_version TEXT NOT NULL DEFAULT 'pending-consent';
