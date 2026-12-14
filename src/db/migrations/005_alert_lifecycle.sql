-- Retention can discard the admin failure without authorizing another welcome.
ALTER TABLE subscribers ADD COLUMN catalog_blocked INTEGER NOT NULL DEFAULT 0 CHECK(catalog_blocked IN (0,1));
UPDATE subscribers SET catalog_blocked=1
 WHERE EXISTS (SELECT 1 FROM alert_queue WHERE subscriber_id=subscribers.id AND last_error_code='rejected')
 AND NOT EXISTS (SELECT 1 FROM alert_queue WHERE subscriber_id=subscribers.id AND status IN ('queued','sending'));

-- A lost response consumes cap space without claiming a confirmed delivery.
CREATE TABLE ambiguous_alerts (
 job_id TEXT PRIMARY KEY,
 subscriber_id TEXT NOT NULL REFERENCES subscribers(id) ON DELETE CASCADE,
 first_attempt_at INTEGER NOT NULL
) STRICT;
CREATE INDEX ambiguous_alerts_cap ON ambiguous_alerts(subscriber_id,first_attempt_at);

-- Recover the latest evidence for existing queues. A later error can reset
-- gone_streak, so use consecutive checks to identify historical stock resets.
WITH checks AS (
 SELECT f.rowid AS seq, f.product_key, f.decision,
        f.verification='verified' AND f.outcome IN ('not_in_stock','delisted') AS absent
 FROM findings f JOIN products p ON p.key=f.product_key
 JOIN retailer_runs r ON r.run_id=f.run_id AND r.retailer=p.retailer
 WHERE r.search_status='ok' AND f.verification!='pending'
), history AS (
 SELECT *, lag(absent) OVER (PARTITION BY product_key ORDER BY seq) AS previous_absent FROM checks
), changes AS (
 SELECT product_key, max(CASE WHEN decision='overridden' THEN seq END) AS manual,
        max(CASE WHEN absent AND previous_absent THEN seq END) AS gone
 FROM history GROUP BY product_key
)
UPDATE product_state AS s SET latest_finding_id=CASE
 WHEN changes.gone>coalesce(changes.manual,0) THEN NULL
 ELSE (SELECT id FROM findings WHERE rowid=changes.manual) END
FROM changes WHERE s.product_key=changes.product_key AND s.latest_verified_in_stock_at IS NULL;
UPDATE product_state SET latest_finding_id=NULL WHERE in_stock=0 AND latest_verified_in_stock_at IS NOT NULL;
