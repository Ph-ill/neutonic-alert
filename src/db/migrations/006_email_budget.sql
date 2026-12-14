-- Each idempotent send reserves at most one slot per UTC quota window.
-- Keep this ledger separate from product limits and queue retention.
CREATE TABLE email_budget (
 window_start INTEGER NOT NULL,
 job_key TEXT NOT NULL,
 PRIMARY KEY(window_start,job_key)
) STRICT;
