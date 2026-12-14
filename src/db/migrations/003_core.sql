-- Pre-launch: no earlier database exists, so Yahoo keys, frozen bodies and same-day sends are not backfilled.
CREATE TABLE suppressed_contacts (contact_hmac TEXT PRIMARY KEY) STRICT;
CREATE INDEX findings_key ON findings(product_key,captured_at);
CREATE INDEX findings_run ON findings(run_id);
CREATE INDEX snapshots_live ON snapshots(uploaded_at) WHERE pruned_at IS NULL;
ALTER TABLE findings ADD COLUMN evidence_json TEXT CHECK(json_valid(evidence_json));

-- Subscriber flags disappear on expiry or cascade. Only admin can lift suppression
-- or clear a changed can size.
CREATE TRIGGER last_flag_removed AFTER DELETE ON flags
BEGIN
 UPDATE product_state SET flagged=0
 WHERE product_key=(SELECT product_key FROM findings WHERE id=OLD.finding_id)
 AND suppression_reason IS NULL AND NOT EXISTS (
  SELECT 1 FROM flags JOIN findings ON finding_id=id WHERE findings.product_key=product_state.product_key
 );
END;
ALTER TABLE alert_queue ADD COLUMN reserved_at INTEGER;
