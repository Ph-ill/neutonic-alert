CREATE TABLE suppressed_contacts (contact_hmac TEXT PRIMARY KEY) STRICT;
CREATE INDEX findings_key ON findings(product_key,captured_at);
CREATE INDEX findings_run ON findings(run_id);
CREATE INDEX snapshots_live ON snapshots(uploaded_at) WHERE pruned_at IS NULL;
ALTER TABLE findings ADD COLUMN evidence_json TEXT CHECK(json_valid(evidence_json));
