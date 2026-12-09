-- Why a rater flagged a handwriting sample as broken (one tap after the flag): the reward model's missing signal.
-- Null when the answer is not a flag, or for flags given before reasons existed.
ALTER TABLE hw_rating_answers ADD COLUMN flag_reason TEXT
  CHECK(flag_reason IS NULL OR flag_reason IN ('broken_letter', 'blob', 'stray_marks', 'digits', 'other'));
