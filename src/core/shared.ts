import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import type { CoreDependencies as D } from './contracts.js';
export const hour = 3600000,
  day = 24 * hour,
  site = 'https://neutonic.coolphill.com';
export const now = (d: D) => d.now().getTime();
export const result = (statusCode: number, message: string) => ({ statusCode, message });
export function fail(statusCode: number): never {
  throw Object.assign(new Error('Request rejected'), { statusCode });
}
export function one<T>(d: D, sql: string, ...params: unknown[]) {
  return d.db.prepare(sql).get(...params) as T | undefined;
}
export function rows<T>(d: D, sql: string, ...params: unknown[]) {
  return d.db.prepare(sql).all(...params) as T[];
}
export function run(d: D, sql: string, ...params: unknown[]) {
  return d.db.prepare(sql).run(...params).changes;
}
export function hmac(d: D, s: string) {
  return createHmac('sha256', d.config.lookupKey).update(s).digest('hex');
}
export function equal(a: string, b: string) {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export function seal(d: D, text: string) {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', d.config.dataKey, iv);
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), body]);
}
export function open(d: D, data: Buffer) {
  if (data[0] !== 1) throw Error('Bad ciphertext');
  const c = createDecipheriv('aes-256-gcm', d.config.dataKey, data.subarray(1, 13));
  c.setAuthTag(data.subarray(13, 29));
  return Buffer.concat([c.update(data.subarray(29)), c.final()]).toString();
}
export function limit(
  d: D,
  scope: 'contact' | 'global' | 'network' | 'ip' | 'bot',
  id: string,
  action: string,
  max: number,
  period = hour,
  consume = true,
) {
  const t = now(d),
    start = t - (t % period),
    key = [scope, hmac(d, id), action, start];
  if (!consume)
    return !one(
      d,
      'SELECT 1 FROM rate_limit WHERE scope=? AND subject_hmac=? AND action=? AND window_start=? AND count>=?',
      ...key,
      max,
    );
  return !!run(
    d,
    `INSERT INTO rate_limit VALUES (?,?,?,?,?,1) ON CONFLICT DO UPDATE SET count=count+1 WHERE count<?`,
    ...key,
    start + period,
    max,
  );
}
export function notify(d: D, kind: string, text: string, id: string = randomUUID()) {
  run(
    d,
    `INSERT OR IGNORE INTO admin_jobs(id,kind,payload_json,status,created_at,due_at) VALUES (?,?,?,'queued',?,?)`,
    id,
    kind,
    JSON.stringify({ text }),
    now(d),
    now(d),
  );
}
export function retry(d: D, table: 'alert_queue' | 'admin_jobs', id: string) {
  const job = one<{ attempts: number; first_attempt_at: number }>(d, `SELECT * FROM ${table} WHERE id=?`, id);
  if (!job) return;
  const t = now(d),
    end = job.first_attempt_at + day,
    delay = ([1, 5, 30][job.attempts - 1] ?? 60) * 60000;
  run(
    d,
    `UPDATE ${table} SET status=?,due_at=?,failed_at=?,last_error_code='delivery_failed' WHERE id=?`,
    t >= end ? 'failed' : 'queued',
    Math.min(t + delay, end),
    t >= end ? t : null,
    id,
  );
  if (table === 'alert_queue' && t >= end)
    run(
      d,
      `UPDATE subscribers SET confirmation_failed_at=? WHERE id IN (SELECT subscriber_id FROM alert_queue WHERE id=? AND kind='confirmation')`,
      t,
      id,
    );
}
