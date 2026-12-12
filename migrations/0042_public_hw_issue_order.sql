-- Issue order is kept apart from the code number, so a batch can serve all of its TRAIN codes before its DEV codes.
-- Codes registered before this keep their number as their order. A pulled code is never issued and is skipped.
ALTER TABLE public_hw_codes ADD COLUMN issue_order INTEGER;
ALTER TABLE public_hw_codes ADD COLUMN pulled_at INTEGER;
UPDATE public_hw_codes SET issue_order=n;
CREATE UNIQUE INDEX public_hw_issue_order ON public_hw_codes(issue_order);
