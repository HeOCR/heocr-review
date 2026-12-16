-- Derived only from the validated page corners and line boxes on each answer.
-- Keep the original revision intact, including answers predating this projection.
ALTER TABLE line_answers ADD COLUMN rectification TEXT
  CHECK (rectification IS NULL OR json_valid(rectification));
