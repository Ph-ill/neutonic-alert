-- Keep ambiguous coverage independently of queue retention, only while pending.
CREATE TABLE expired_alert_products (
 subscriber_id TEXT NOT NULL, product_key TEXT NOT NULL,
 job_id TEXT NOT NULL, finding_id TEXT NOT NULL REFERENCES findings(id),
 PRIMARY KEY(subscriber_id,product_key),
 FOREIGN KEY(subscriber_id,product_key) REFERENCES pending_products(subscriber_id,product_key) ON DELETE CASCADE
) STRICT;

-- An offer can arrive while a frozen job owns the unique active queue slot.
ALTER TABLE alert_queue ADD COLUMN follow_up INTEGER NOT NULL DEFAULT 0 CHECK(follow_up IN (0,1));
