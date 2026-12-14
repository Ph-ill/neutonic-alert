-- Queue dedupe keys identify notification transitions, independently of current evidence.
-- Freeze rendered messages before an attempt can reach the provider.
ALTER TABLE alert_queue ADD COLUMN message_ciphertext BLOB;
ALTER TABLE admin_jobs ADD COLUMN message_text TEXT;
