import { randomBytes } from 'node:crypto';
import type { CoreDependencies as D, RequestContext } from './contracts.js';
import { day, hmac, limit, one, run, result, seal, fail } from './shared.js';

export function issueToken(d: D, bytes: number) {
  const plaintext = randomBytes(bytes).toString('base64url');
  return { plaintext, hmac: hmac(d, plaintext), ciphertext: seal(d, plaintext) };
}
export async function confirmationPage(_d: D, _token: string) {
  return result(200, 'Confirm my alerts');
}
function consume(d: D, hash: string, t: number, purpose: string) {
  const sub = one<{ id: string; contact_hmac: string }>(
    d,
    `SELECT s.* FROM subscribers s JOIN tokens ON subscriber_id=s.id
 WHERE status='pending' AND token_hmac=? AND purpose=? AND consumed_at IS NULL AND sent_at IS NOT NULL AND expires_at>?`,
    hash,
    purpose,
    t,
  );
  if (!sub) return false;
  run(d, "UPDATE subscribers SET status='confirmed',confirmed_at=? WHERE id=?", t, sub.id);
  run(d, 'DELETE FROM tokens WHERE subscriber_id=?', sub.id);
  run(d, "DELETE FROM alert_queue WHERE subscriber_id=? AND kind='confirmation'", sub.id);
  run(d, 'DELETE FROM tombstones WHERE contact_hmac=?', sub.contact_hmac);
  return true;
}
const reply = () => result(200, 'If valid, your alerts are confirmed.');
export async function confirmEmail(d: D, token: string, c: RequestContext) {
  if (!limit(d, 'ip', c.ip, 'confirm', 30)) fail(429);
  d.db.transaction(() => consume(d, hmac(d, token), +c.now, 'confirm'))();
  return reply();
}
export async function confirmCode(d: D, contact: string, code: string, c: RequestContext) {
  const hash = hmac(d, contact.replace(/[\s()-]/g, '')),
    t = +c.now;
  if (!limit(d, 'ip', c.ip, 'code', 20) || !limit(d, 'contact', hash, 'code', 5)) fail(429);
  d.db.transaction(() => {
    run(d, 'DELETE FROM code_attempts WHERE contact_hmac=? AND window_start<=?', hash, t - day);
    if (
      !d.config.smsEnabled ||
      one(d, 'SELECT 1 FROM code_attempts WHERE contact_hmac=? AND blocked_until>?', hash, t)
    )
      return;
    if (!one(d, "SELECT 1 FROM subscribers WHERE contact_hmac=? AND channel='sms' AND status='pending'", hash))
      return;
    if (consume(d, hmac(d, hash + ':' + code), t, 'sms_code')) return;
    run(
      d,
      `INSERT INTO code_attempts VALUES (?,?,1,NULL) ON CONFLICT DO UPDATE SET wrong_attempts=wrong_attempts+1,
 blocked_until=CASE WHEN wrong_attempts=4 THEN window_start+? END`,
      hash,
      t,
      day,
    );
    if (one(d, 'SELECT 1 FROM code_attempts WHERE contact_hmac=? AND wrong_attempts=5', hash)) {
      for (const table of ['tokens', 'alert_queue'])
        run(
          d,
          `DELETE FROM ${table} WHERE subscriber_id IN (SELECT id FROM subscribers WHERE contact_hmac=? AND status='pending')`,
          hash,
        );
    }
  })();
  return reply();
}
