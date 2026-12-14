import { createHmac } from 'node:crypto';
import type { CoreDependencies as D, RequestContext } from './contracts.js';
import { limit, equal, fail, hmac, now, one, result, run, site } from './shared.js';
export function removeContact(d: D, hash: string, reason: 'leave' | 'bounce' | 'expired') {
  d.db.transaction(() => {
    run(d, 'DELETE FROM signup_requests WHERE contact_hmac=?', hash);
    run(d, 'DELETE FROM subscribers WHERE contact_hmac=?', hash);
    if (reason === 'leave') run(d, 'INSERT OR REPLACE INTO tombstones VALUES (?,?)', hash, now(d));
  })();
}
export async function unsubscribePage(_d: D, _token: string) {
  return result(200, 'Unsubscribe');
}
export async function unsubscribe(d: D, token: string, _oneClick: boolean, c: RequestContext) {
  if (!limit(d, 'ip', c.ip, 'unsubscribe', 30)) fail(429);
  const sub = one<{ contact_hmac: string }>(
    d,
    'SELECT contact_hmac FROM subscribers WHERE unsubscribe_hmac=?',
    hmac(d, token),
  );
  if (sub) removeContact(d, sub.contact_hmac, 'leave');
  return result(200, 'Unsubscribed');
}
export async function smsWebhook(d: D, signature: string, body: unknown) {
  const tw = d.config.twilio;
  if (!d.config.smsEnabled || !tw || !body || typeof body !== 'object') fail(403);
  const fields = body as Record<string, string>;
  const data =
    site +
    '/sms/webhook' +
    Object.keys(fields)
      .sort()
      .map((k) => k + fields[k])
      .join('');
  if (!equal(createHmac('sha1', tw.authToken).update(data).digest('base64'), signature)) fail(403);
  if (fields.From && /^stop$/i.test(fields.Body?.trim() ?? '')) removeContact(d, hmac(d, fields.From), 'leave');
  return result(200, 'OK');
}
