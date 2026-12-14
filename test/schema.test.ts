import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import { migrate, openDatabase } from '../src/db/database.js';
let db: Database.Database;
beforeEach(() => { db = openDatabase(':memory:'); });
afterEach(() => { db.close(); });
const subscriber = () => db.prepare(`INSERT INTO subscribers (id,channel,contact_ciphertext,contact_hmac,unsubscribe_ciphertext,unsubscribe_hmac,created_at) VALUES ('s','email',?,?,?, ?,0)`).run(Buffer.from('cipher'), 'a'.repeat(64), Buffer.from('cipher'), 'b'.repeat(64));
describe('req 25 schema', () => {
  it('migrates every implied storage domain once, transactionally and idempotently', () => {
    const applied = db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
    migrate(db);
    expect(db.prepare('SELECT * FROM schema_migrations ORDER BY version').all()).toEqual(applied);
    expect(applied).toHaveLength(5);
    const namesOf = (table: string) => db.prepare('PRAGMA table_info(' + table + ')').all().map(row => (row as { name: string }).name);
    expect(namesOf('alert_queue')).toContain('message_ciphertext');
    expect(namesOf('admin_jobs')).toContain('message_text');
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => (row as { name: string }).name);
    expect(names).toEqual(expect.arrayContaining(['email_budget','signup_requests','subscribers','tombstones','tokens','code_attempts','rate_limit','runs','reports','retailer_runs','retailer_state','products','known_products','product_state','findings','snapshots','alert_queue','pending_products','alert_deliveries','flags','overrides','snapshot_views','admin_jobs','scheduler_state','bot_nonces','audit']));
  });
  it('stores contact and unsubscribe ciphertext as blobs; HMAC lookups unique; no plaintext contact column', () => {
    subscriber(); expect(() => subscriber()).toThrow();
    const columns = db.prepare('PRAGMA table_info(subscribers)').all().map(row => (row as { name: string }).name);
    expect(columns).not.toContain('email'); expect(columns).not.toContain('phone'); expect(columns).not.toContain('contact');
    expect(() => db.prepare("UPDATE subscribers SET contact_ciphertext='plaintext'").run()).toThrow();
    expect(() => db.prepare("UPDATE subscribers SET contact_hmac='short'").run()).toThrow();
  });
  it('allows only one queued or sending email per subscriber', () => {
    subscriber();
    const insert = db.prepare("INSERT INTO alert_queue (id,subscriber_id,kind,status,created_at,due_at) VALUES (?,'s',?,?,0,0)");
    insert.run('a', 'alert', 'sending');
    expect(() => insert.run('b', 'digest', 'queued')).toThrow(/UNIQUE/);
    db.prepare("UPDATE alert_queue SET status='sent'").run();
    insert.run('b', 'digest', 'queued');
    expect(() => insert.run('c', 'new_subscriber', 'queued')).toThrow(/UNIQUE/);
  });
  it('req 14 deleting a subscriber atomically cascades queues, pending products, flags and delivery records; tombstone persists', () => {
    subscriber();
    db.prepare("INSERT INTO runs (id,checked_at,received_at) VALUES ('r',0,0)").run();
    db.prepare("INSERT INTO products VALUES ('p','amazon.co.jp','ASIN','https://amazon.co.jp/dp/ASIN',250,0)").run();
    db.prepare("INSERT INTO findings (id,run_id,product_key,outcome,requested_url,final_url,http_status,captured_at,page_json,snapshot_deadline,expires_at) VALUES ('f','r','p','error','url','url',200,0,'{}',0,0)").run();
    db.prepare("INSERT INTO tokens VALUES (?, 's','confirm',0,NULL,NULL,NULL)").run('c'.repeat(64));
    db.prepare("INSERT INTO flags VALUES ('s','f',0)").run();
    db.prepare("INSERT INTO pending_products VALUES ('s','p','f',0)").run();
    db.prepare("INSERT INTO alert_deliveries (id,subscriber_id,finding_id,sent_at,kind) VALUES ('d','s','f',0,'alert')").run();
    db.prepare("INSERT INTO alert_queue (id,subscriber_id,kind,created_at,due_at,payload_ciphertext) VALUES ('q','s','confirmation',0,0,?)").run(Buffer.from('cipher'));
    db.transaction(() => { db.prepare('INSERT INTO tombstones VALUES (?,0)').run('a'.repeat(64)); db.prepare("DELETE FROM subscribers WHERE id='s'").run(); })();
    for (const table of ['tokens','flags','pending_products','alert_deliveries','alert_queue']) expect(db.prepare(`SELECT * FROM ${table}`).all()).toHaveLength(0);
    expect(db.prepare('SELECT * FROM tombstones').all()).toHaveLength(1);
  });
  it('req 3 wrong-code counters survive subscriber deletion and enforce five-attempt ceiling', () => {
    subscriber(); db.prepare('INSERT INTO code_attempts VALUES (?,0,5,86400000)').run('a'.repeat(64));
    db.prepare('DELETE FROM subscribers').run(); expect(db.prepare('SELECT * FROM code_attempts').all()).toHaveLength(1);
    expect(() => db.prepare('UPDATE code_attempts SET wrong_attempts=6').run()).toThrow();
  });
  it('req 4 queues encrypted signup work before subscriber lookup', () => {
    db.prepare('INSERT INTO signup_requests (id,contact_hmac,payload_ciphertext,created_at,due_at) VALUES (?,?,?,?,?)').run('request', 'a'.repeat(64), Buffer.from('encrypted'), 0, 0);
    expect(db.prepare('SELECT * FROM subscribers').all()).toHaveLength(0);
    expect(db.prepare('SELECT status FROM signup_requests').get()).toEqual({ status: 'queued' });
    expect(() => db.prepare("UPDATE signup_requests SET payload_ciphertext='plaintext'").run()).toThrow();
  });
  it('req 27 persists nonce replay detection with expiry', () => {
    db.prepare("INSERT INTO bot_nonces VALUES ('nonce',300000)").run();
    expect(() => db.prepare("INSERT INTO bot_nonces VALUES ('nonce',300000)").run()).toThrow();
  });
  it('req 9, 10, 21 preserves Japanese report JSON and rejects invalid enums and JSON', () => {
    db.prepare("INSERT INTO runs (id,checked_at,received_at) VALUES ('r',0,0)").run();
    const body = JSON.stringify({ title: 'ニュートニック バラエティパック 12缶' });
    db.prepare('INSERT INTO reports (run_id,body_json,body_sha256) VALUES (?,?,?)').run('r', body, 'd'.repeat(64));
    expect(db.prepare('SELECT body_json FROM reports').get()).toEqual({ body_json: body });
    expect(() => db.prepare("UPDATE reports SET body_json='broken'").run()).toThrow();
    expect(() => db.prepare("INSERT INTO retailer_runs VALUES ('r','amazon.com','ok','[]')").run()).toThrow();
    expect(() => db.prepare("INSERT INTO retailer_runs VALUES ('r','amazon.co.jp','unknown','[]')").run()).toThrow();
  });
  it('req 31 rejects snapshots beyond 2 MiB and non-UTF-8 encodings', () => {
    // CHECK constraints execute before FK checks, so no unrelated finding setup is required.
    const insert = db.prepare("INSERT INTO snapshots VALUES ('f','r','p','path',?,?,?,0,0,'url',NULL)");
    expect(() => insert.run('e'.repeat(64), 2097153, 'UTF-8')).toThrow(/CHECK/);
    expect(() => insert.run('e'.repeat(64), 1, 'Shift_JIS')).toThrow(/CHECK/);
  });
});
