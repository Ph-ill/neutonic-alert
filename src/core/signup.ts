import { randomInt, randomUUID } from 'node:crypto';
import type { CoreDependencies as D, RequestContext } from './contracts.js';
import { issueToken } from './confirm.js';
import { day, fail, hmac, limit, now, one, open, result, rows, run, seal } from './shared.js';

export function classifyContact(
  input: string,
  smsEnabled: boolean,
): { channel: 'sms' | 'email'; normalized: string } | { error: string } {
  const value = input.trim().toLowerCase();
  if (value.length <= 254 && /^[^\s@,;<>\p{Cc}]+@(?:[a-z0-9-]+\.)+[a-z]{2,}$/u.test(value))
    return { channel: 'email', normalized: value };
  const phone = value.replace(/[\s()-]/g, '');
  if (/^\+?\d+$/.test(phone)) {
    if (!smsEnabled) return { error: "Phone alerts aren't available yet, please use email." };
    if (!phone.startsWith('+')) return { error: 'Include your country code, e.g. +81…' };
    if (/^\+(1\d{10}|81[1-9]\d{8,9})$/.test(phone)) return { channel: 'sms', normalized: phone };
  }
  return { error: 'Enter a valid email or phone number' };
}
function network(ip: string) {
  if (!ip.includes(':')) return ip.split('.').slice(0, 3).join('.');
  const [a = '', b = ''] = ip.split('::'),
    left = a ? a.split(':') : [],
    right = b ? b.split(':') : [];
  return [...left, ...Array(8 - left.length - right.length).fill('0'), ...right]
    .slice(0, 3)
    .map((x) => parseInt(x, 16))
    .join(':');
}
export async function queueSignup(
  d: D,
  input: { contact: string; turnstileToken: string; smsConsent?: boolean },
  c: RequestContext,
) {
  if (!limit(d, 'ip', c.ip, 'signup', 5)) fail(429);
  if (!(await d.turnstile.verify(input.turnstileToken, c.ip)))
    return result(400, 'Verification failed, please try again');
  const contact = classifyContact(input.contact, d.config.smsEnabled);
  if ('error' in contact) return result(400, contact.error);
  if (contact.channel === 'sms' && input.smsConsent === false)
    return result(400, 'Please agree to SMS terms or use email.');
  const net = hmac(d, network(c.ip));
  if (!limit(d, 'network', net, 'send', 20, day, false)) fail(429);
  run(
    d,
    'INSERT INTO signup_requests(id,contact_hmac,payload_ciphertext,created_at,due_at) VALUES (?,?,?,?,?)',
    randomUUID(),
    hmac(d, contact.normalized),
    seal(d, JSON.stringify({ ...contact, net })),
    +c.now,
    +c.now,
  );
  return result(202, 'If eligible, you will receive a confirmation.');
}
export async function processSignupQueue(d: D) {
  const t = now(d);
  for (const req of rows<{ id: string; contact_hmac: string; payload_ciphertext: Buffer }>(
    d,
    "SELECT * FROM signup_requests WHERE status='queued' AND due_at<=? ORDER BY created_at LIMIT 500",
    t,
  )) {
    d.db.transaction(() => {
      run(d, 'DELETE FROM signup_requests WHERE id=?', req.id);
      const hash = req.contact_hmac,
        { channel, normalized, net } = JSON.parse(open(d, req.payload_ciphertext));
      if (
        one(d, 'SELECT 1 FROM suppressed_contacts WHERE contact_hmac=?', hash) ||
        one(d, 'SELECT 1 FROM code_attempts WHERE contact_hmac=? AND blocked_until>?', hash, t)
      )
        return;
      const sub = one<{ id: string; status: string }>(d, 'SELECT * FROM subscribers WHERE contact_hmac=?', hash);
      if (sub && sub.status !== 'pending') return;
      const id = sub?.id ?? randomUUID();
      if (
        one(
          d,
          "SELECT 1 FROM alert_queue WHERE subscriber_id=? AND kind='confirmation' AND status IN ('queued','sending')",
          id,
        )
      )
        return;
      if (!sub) {
        const token = issueToken(d, 16);
        run(
          d,
          'INSERT INTO subscribers(id,channel,contact_ciphertext,contact_hmac,unsubscribe_ciphertext,unsubscribe_hmac,created_at) VALUES (?,?,?,?,?,?,?)',
          id,
          channel,
          seal(d, normalized),
          hash,
          token.ciphertext,
          token.hmac,
          t,
        );
      }
      const secret = channel === 'sms' ? String(randomInt(1000000)).padStart(6, '0') : issueToken(d, 24).plaintext;
      run(
        d,
        "INSERT INTO alert_queue(id,subscriber_id,kind,created_at,due_at,payload_ciphertext) VALUES (?,?,'confirmation',?,?,?)",
        req.id,
        id,
        t,
        t,
        seal(d, JSON.stringify({ net, secret })),
      );
    })();
  }
}
