-- Fixed-work signup enqueues before subscriber lookup; payload includes encrypted contact.
-- Cleanup on leaving must delete matching contact_hmac requests in the same transaction.
CREATE TABLE signup_requests (
 id TEXT PRIMARY KEY, contact_hmac TEXT NOT NULL CHECK(length(contact_hmac)=64),
 payload_ciphertext BLOB NOT NULL, created_at INTEGER NOT NULL, due_at INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','processing','failed')),
 first_attempt_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0, failed_at INTEGER, last_error_code TEXT
) STRICT;
CREATE INDEX signup_requests_due ON signup_requests(status,due_at);
CREATE INDEX signup_requests_contact ON signup_requests(contact_hmac);
