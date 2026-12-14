-- Preserve finding IDs, queue intent, and snapshot paths while qualifying Yahoo keys.
PRAGMA defer_foreign_keys = ON;
CREATE TEMP TABLE yahoo_keys AS
 SELECT key AS old_key,
 'shopping.yahoo.co.jp:' || substr(canonical_url,
 instr(canonical_url, 'store.shopping.yahoo.co.jp/') + length('store.shopping.yahoo.co.jp/'),
 instr(canonical_url, '.html') - instr(canonical_url, 'store.shopping.yahoo.co.jp/') - length('store.shopping.yahoo.co.jp/')) AS new_key
 FROM products WHERE retailer='shopping.yahoo.co.jp' AND instr(product_id, '/')=0;
UPDATE products SET key=(SELECT new_key FROM yahoo_keys WHERE old_key=key),
 product_id=substr((SELECT new_key FROM yahoo_keys WHERE old_key=key),length('shopping.yahoo.co.jp:')+1)
 WHERE key IN (SELECT old_key FROM yahoo_keys);
UPDATE known_products SET key=(SELECT new_key FROM yahoo_keys WHERE old_key=key) WHERE key IN (SELECT old_key FROM yahoo_keys);
UPDATE findings SET product_key=(SELECT new_key FROM yahoo_keys WHERE old_key=product_key),
 page_json=json_set(page_json,'$.product_id',substr((SELECT new_key FROM yahoo_keys WHERE old_key=product_key),length('shopping.yahoo.co.jp:')+1))
 WHERE product_key IN (SELECT old_key FROM yahoo_keys);
UPDATE snapshots SET product_key=(SELECT new_key FROM yahoo_keys WHERE old_key=product_key) WHERE product_key IN (SELECT old_key FROM yahoo_keys);
UPDATE product_state SET product_key=(SELECT new_key FROM yahoo_keys WHERE old_key=product_key) WHERE product_key IN (SELECT old_key FROM yahoo_keys);
-- reports.body_json remains the immutable, hashed inbound audit record.
DROP TABLE yahoo_keys;
