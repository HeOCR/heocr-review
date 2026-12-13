-- Multi-sheet codes: one code, one person, 1 to 5 sheets of 10 printed lines each (default 1, as before).
-- Sheet 1 keeps the slot 'sheet'; sheets 2-5 use 'sheet2'..'sheet5', each with its own clean crop hash.
-- A code is received when its cover and all its sheets are in. The per-address daily upload cap allows
-- one cover, five sheets and two retries.
ALTER TABLE public_hw_codes ADD COLUMN sheets INTEGER NOT NULL DEFAULT 1 CHECK (sheets BETWEEN 1 AND 5);

CREATE TABLE public_hw_slots_new (
  n INTEGER NOT NULL REFERENCES public_hw_codes(n),
  slot TEXT NOT NULL CHECK (slot IN ('cover','sheet','sheet2','sheet3','sheet4','sheet5')),
  sha TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  clean_sha TEXT,
  PRIMARY KEY (n,slot)
);
INSERT INTO public_hw_slots_new (n, slot, sha, started_at, finished_at)
SELECT n, slot, sha, started_at, finished_at FROM public_hw_slots;
DROP TABLE public_hw_slots;
ALTER TABLE public_hw_slots_new RENAME TO public_hw_slots;

CREATE TABLE public_hw_daily_new (
  day TEXT NOT NULL,
  ip_key TEXT NOT NULL,
  issue_n INTEGER REFERENCES public_hw_codes(n),
  issue_attempt TEXT,
  uploads INTEGER NOT NULL DEFAULT 0 CHECK (uploads BETWEEN 0 AND 8),
  PRIMARY KEY (day,ip_key)
);
INSERT INTO public_hw_daily_new SELECT day, ip_key, issue_n, issue_attempt, uploads FROM public_hw_daily;
DROP TABLE public_hw_daily;
ALTER TABLE public_hw_daily_new RENAME TO public_hw_daily;
