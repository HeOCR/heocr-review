-- Amendment 10. These rows never contain names, contact info, text from a cover, or an IP.
CREATE TABLE public_hw_codes (
  n INTEGER PRIMARY KEY CHECK (n BETWEEN 1 AND 999999),
  split TEXT NOT NULL CHECK (split IN ('train', 'dev')),
  pdf_sha TEXT NOT NULL,
  lines_sha TEXT NOT NULL,
  issued_at INTEGER,
  received_at INTEGER,
  received_seq INTEGER UNIQUE,
  audit_seq INTEGER UNIQUE,
  primary_decision TEXT CHECK (primary_decision IN ('accept', 'reject')),
  reject_reason TEXT,
  audit_decision TEXT CHECK (audit_decision IN ('accept', 'reject')),
  audit_reason TEXT,
  -- Stays NULL while deletion is pending. Only an accepted final row can be exported.
  outcome TEXT CHECK (outcome IN ('accepted', 'rejected', 'held', 'quality_dropped', 'withdrawn')),
  delete_pending TEXT CHECK (delete_pending IN ('accepted', 'rejected', 'held', 'quality_dropped', 'withdrawn')),
  cover_deleted_at INTEGER,
  clean_sha TEXT,
  replacement INTEGER NOT NULL DEFAULT 0 CHECK (replacement IN (0, 1))
);
CREATE INDEX public_hw_issue ON public_hw_codes(issued_at,n);
CREATE INDEX public_hw_queue ON public_hw_codes(outcome,delete_pending,received_seq);
CREATE INDEX public_hw_audit ON public_hw_codes(audit_seq,outcome);
CREATE TABLE public_hw_slots (
  n INTEGER NOT NULL REFERENCES public_hw_codes(n),
  slot TEXT NOT NULL CHECK (slot IN ('cover','sheet')),
  sha TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  PRIMARY KEY (n,slot)
);
-- Daily HMACs are separate from the contribution and are purged by the scheduled task.
CREATE TABLE public_hw_daily (
  day TEXT NOT NULL,
  ip_key TEXT NOT NULL,
  issue_n INTEGER REFERENCES public_hw_codes(n),
  issue_attempt TEXT,
  uploads INTEGER NOT NULL DEFAULT 0 CHECK (uploads BETWEEN 0 AND 4),
  PRIMARY KEY (day,ip_key)
);
-- Canonical prompt hashes prevent assignment reuse even across import batches.
CREATE TABLE public_hw_prompt_hashes (
  sha TEXT PRIMARY KEY,
  n INTEGER NOT NULL REFERENCES public_hw_codes(n)
);
