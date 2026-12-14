-- Timestamps: UTC epoch milliseconds; encrypted blobs: versioned IV + tag + ciphertext.
CREATE TABLE subscribers (
 id TEXT PRIMARY KEY, channel TEXT NOT NULL CHECK(channel IN ('email','sms')),
 contact_ciphertext BLOB NOT NULL, contact_hmac TEXT NOT NULL UNIQUE CHECK(length(contact_hmac)=64),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','deactivated')),
 unsubscribe_ciphertext BLOB NOT NULL, unsubscribe_hmac TEXT NOT NULL UNIQUE CHECK(length(unsubscribe_hmac)=64),
 created_at INTEGER NOT NULL, confirmed_at INTEGER, deactivated_at INTEGER,
 confirmation_sent_at INTEGER, confirmation_failed_at INTEGER, new_subscriber_alerted_at INTEGER
) STRICT;
CREATE TABLE tombstones (contact_hmac TEXT PRIMARY KEY CHECK(length(contact_hmac)=64), deleted_at INTEGER NOT NULL) STRICT;
-- No subscriber FK: wrong-code lockouts must survive re-sends and row replacement.
CREATE TABLE code_attempts (contact_hmac TEXT PRIMARY KEY, window_start INTEGER NOT NULL, wrong_attempts INTEGER NOT NULL DEFAULT 0 CHECK(wrong_attempts BETWEEN 0 AND 5), blocked_until INTEGER) STRICT;
CREATE TABLE tokens (
 token_hmac TEXT PRIMARY KEY CHECK(length(token_hmac)=64), subscriber_id TEXT NOT NULL REFERENCES subscribers(id) ON DELETE CASCADE,
 purpose TEXT NOT NULL CHECK(purpose IN ('confirm','sms_code')), created_at INTEGER NOT NULL,
 sent_at INTEGER, expires_at INTEGER, consumed_at INTEGER
) STRICT;
-- Hash IP/network/contact identifiers before insertion; expiry supports 48h IP retention.
CREATE TABLE rate_limit (
 scope TEXT NOT NULL CHECK(scope IN ('ip','network','contact','global','bot')), subject_hmac TEXT NOT NULL,
 action TEXT NOT NULL, window_start INTEGER NOT NULL, expires_at INTEGER NOT NULL, count INTEGER NOT NULL CHECK(count>=0),
 PRIMARY KEY(scope,subject_hmac,action,window_start)
) STRICT;
CREATE INDEX rate_limit_expiry ON rate_limit(expires_at);
CREATE TABLE bot_nonces (nonce_hmac TEXT PRIMARY KEY, expires_at INTEGER NOT NULL) STRICT;
CREATE TABLE runs (id TEXT PRIMARY KEY, checked_at INTEGER NOT NULL, received_at INTEGER NOT NULL, accepted_at INTEGER, verified_pages INTEGER NOT NULL DEFAULT 0 CHECK(verified_pages>=0)) STRICT;
CREATE TABLE reports (id INTEGER PRIMARY KEY, run_id TEXT NOT NULL UNIQUE REFERENCES runs(id), body_json TEXT NOT NULL CHECK(json_valid(body_json)), body_sha256 TEXT NOT NULL CHECK(length(body_sha256)=64)) STRICT;
CREATE TABLE retailer_runs (
 run_id TEXT NOT NULL REFERENCES runs(id), retailer TEXT NOT NULL CHECK(retailer IN ('amazon.co.jp','rakuten.co.jp','shopping.yahoo.co.jp')),
 search_status TEXT NOT NULL CHECK(search_status IN ('ok','blocked','error')), search_results_json TEXT NOT NULL CHECK(json_valid(search_results_json)),
 PRIMARY KEY(run_id,retailer)
) STRICT;
CREATE TABLE retailer_state (retailer TEXT PRIMARY KEY, blocked_search_streak INTEGER NOT NULL DEFAULT 0, unverified_streak INTEGER NOT NULL DEFAULT 0, layout_hold INTEGER NOT NULL DEFAULT 0 CHECK(layout_hold IN (0,1)), selector_version TEXT, last_layout_email_at INTEGER) STRICT;
CREATE TABLE products (
 key TEXT PRIMARY KEY, retailer TEXT NOT NULL CHECK(retailer IN ('amazon.co.jp','rakuten.co.jp','shopping.yahoo.co.jp')),
 product_id TEXT NOT NULL, canonical_url TEXT NOT NULL, can_ml INTEGER CHECK(can_ml>0), created_at INTEGER NOT NULL,
 UNIQUE(retailer,product_id)
) STRICT;
CREATE TABLE known_products (key TEXT PRIMARY KEY REFERENCES products(key), url TEXT NOT NULL, added_by TEXT NOT NULL, added_at INTEGER NOT NULL) STRICT;
CREATE TABLE findings (
 id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), product_key TEXT NOT NULL REFERENCES products(key),
 outcome TEXT NOT NULL CHECK(outcome IN ('in_stock','not_in_stock','not_found','delisted','blocked','error')),
 requested_url TEXT NOT NULL, final_url TEXT NOT NULL, http_status INTEGER NOT NULL CHECK(http_status BETWEEN 100 AND 599), captured_at INTEGER NOT NULL,
 page_json TEXT NOT NULL CHECK(json_valid(page_json)), expected_sha256 TEXT, verification TEXT NOT NULL DEFAULT 'pending' CHECK(verification IN ('pending','verified','unverified')),
 decision TEXT NOT NULL DEFAULT 'undecided' CHECK(decision IN ('undecided','approved','rejected','expired','overridden')),
 failed_rules_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(failed_rules_json)), snapshot_deadline INTEGER NOT NULL,
 expires_at INTEGER NOT NULL, decided_at INTEGER, held INTEGER NOT NULL DEFAULT 0 CHECK(held IN (0,1)),
 selector_version TEXT, rechecked_at INTEGER, UNIQUE(run_id,product_key)
) STRICT;
CREATE INDEX findings_review ON findings(decision,verification,expires_at);
CREATE TABLE snapshots (
 finding_id TEXT PRIMARY KEY REFERENCES findings(id), run_id TEXT NOT NULL REFERENCES runs(id), product_key TEXT NOT NULL REFERENCES products(key),
 path TEXT NOT NULL UNIQUE, sha256 TEXT NOT NULL CHECK(length(sha256)=64), bytes INTEGER NOT NULL CHECK(bytes BETWEEN 0 AND 2097152),
 encoding TEXT NOT NULL CHECK(encoding='UTF-8'), captured_at INTEGER NOT NULL, uploaded_at INTEGER NOT NULL,
 capture_final_url TEXT NOT NULL, pruned_at INTEGER, UNIQUE(run_id,product_key)
) STRICT;
CREATE TABLE product_state (
 product_key TEXT PRIMARY KEY REFERENCES products(key), in_stock INTEGER NOT NULL DEFAULT 0 CHECK(in_stock IN (0,1)),
 last_verified_price_jpy INTEGER CHECK(last_verified_price_jpy>0), flavors_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(flavors_json)),
 latest_verified_in_stock_at INTEGER, latest_finding_id TEXT REFERENCES findings(id), gone_streak INTEGER NOT NULL DEFAULT 0,
 stale_streak INTEGER NOT NULL DEFAULT 0, unverified_gone_streak INTEGER NOT NULL DEFAULT 0,
 stale INTEGER NOT NULL DEFAULT 0 CHECK(stale IN (0,1)), flagged INTEGER NOT NULL DEFAULT 0 CHECK(flagged IN (0,1)),
 suppressed INTEGER NOT NULL DEFAULT 0 CHECK(suppressed IN (0,1)), suppression_reason TEXT
) STRICT;
CREATE TABLE alert_queue (
 id TEXT PRIMARY KEY, subscriber_id TEXT NOT NULL REFERENCES subscribers(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('confirmation','alert','digest','new_subscriber')),
 status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','sent','failed')),
 created_at INTEGER NOT NULL, due_at INTEGER NOT NULL, first_attempt_at INTEGER, sent_at INTEGER, failed_at INTEGER,
 attempts INTEGER NOT NULL DEFAULT 0, payload_ciphertext BLOB, last_error_code TEXT,
 message_ciphertext BLOB
) STRICT;
CREATE INDEX alert_queue_due ON alert_queue(status,due_at);
CREATE UNIQUE INDEX one_active_email ON alert_queue(subscriber_id) WHERE status IN ('queued','sending');
CREATE TABLE pending_products (
 subscriber_id TEXT NOT NULL REFERENCES subscribers(id) ON DELETE CASCADE,
 product_key TEXT NOT NULL REFERENCES products(key), finding_id TEXT NOT NULL REFERENCES findings(id),
 catalog_only INTEGER NOT NULL CHECK(catalog_only IN (0,1)),
 PRIMARY KEY(subscriber_id,product_key)
) STRICT;
CREATE TABLE alert_deliveries (id TEXT PRIMARY KEY, subscriber_id TEXT NOT NULL REFERENCES subscribers(id) ON DELETE CASCADE, finding_id TEXT REFERENCES findings(id), sent_at INTEGER NOT NULL, kind TEXT NOT NULL, provider_id TEXT, manually_verified INTEGER NOT NULL DEFAULT 0 CHECK(manually_verified IN (0,1))) STRICT;
CREATE INDEX alert_deliveries_cap ON alert_deliveries(subscriber_id,sent_at);
CREATE TABLE flags (subscriber_id TEXT NOT NULL REFERENCES subscribers(id) ON DELETE CASCADE, finding_id TEXT NOT NULL REFERENCES findings(id), created_at INTEGER NOT NULL, PRIMARY KEY(subscriber_id,finding_id)) STRICT;
CREATE TABLE snapshot_views (actor TEXT NOT NULL, finding_id TEXT NOT NULL REFERENCES findings(id), viewed_at INTEGER NOT NULL, PRIMARY KEY(actor,finding_id)) STRICT;
CREATE TABLE overrides (id TEXT PRIMARY KEY, finding_id TEXT NOT NULL REFERENCES findings(id), actor TEXT NOT NULL, created_at INTEGER NOT NULL, failed_rules_json TEXT NOT NULL CHECK(json_valid(failed_rules_json)), subscribers_reached INTEGER NOT NULL DEFAULT 0) STRICT;
CREATE TABLE admin_jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), status TEXT NOT NULL, created_at INTEGER NOT NULL, due_at INTEGER NOT NULL, first_attempt_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0, failed_at INTEGER, last_error_code TEXT, message_text TEXT) STRICT;
CREATE TABLE scheduler_state (job TEXT PRIMARY KEY, last_started_at INTEGER, last_completed_at INTEGER, lease_until INTEGER, state_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(state_json))) STRICT;
CREATE TABLE audit (id INTEGER PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, finding_id TEXT REFERENCES findings(id), created_at INTEGER NOT NULL, details_json TEXT NOT NULL CHECK(json_valid(details_json))) STRICT;
-- Each idempotent send reserves at most one slot per UTC quota window.
CREATE TABLE email_budget (
 window_start INTEGER NOT NULL, job_key TEXT NOT NULL, PRIMARY KEY(window_start, job_key)
) STRICT;
-- Audit/details/report JSON must never contain subscriber contacts or personal tokens.
