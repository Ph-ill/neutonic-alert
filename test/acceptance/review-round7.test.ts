import { expect, it, vi } from 'vitest';
import { ResendEmail } from '../../src/adapters/resend.js';
import { adminAction, adminSnapshot, review } from '../../src/core/admin.js';
import { sendQueuedEmail } from '../../src/core/delivery.js';
import { day, one, run } from '../../src/core/shared.js';
import { amazon, rakuten, sample, setup, start } from './support.js';

type Harness = ReturnType<typeof setup>;
const alerts = (h: Harness) => h.d.email.messages.filter(m => m.subject === 'Neutonic Japan stock alert');
const queued = (h: Harness) => one<{ id: string }>(h.d, "SELECT id FROM alert_queue WHERE status='queued'")!.id;

function rejectStock(h: Harness, status: number) {
  const calls: typeof h.d.email.messages = [];
  const send = h.d.email.send.bind(h.d.email);
  const resend = new ResendEmail('test', 'test', async () => new Response(null, { status }));
  h.d.email.send = async m => {
    if (m.unsubscribeUrl === null) return send(m);
    calls.push(m);
    return resend.send(m);
  };
  return { calls, send };
}

async function override(h: Harness) {
  const broken = sample();
  broken.html = broken.html.replace('corePrice_desktop', 'newSelector');
  const findingId = await h.make(broken).submit();
  const actor = { subject: 'phill', email: h.d.config.adminEmail };
  await adminSnapshot(h.d, actor, findingId);
  await adminAction(h.d, actor, { action: 'override', findingId, confirmation: 'OVERRIDE' });
  return findingId;
}

it.each([400, 401, 403, 422])('stops after one Resend %i even across catalog scans', async status => {
  const h = setup();
  await h.subscribe();
  const finding = await h.make().submit(), id = queued(h);
  const { calls } = rejectStock(h, status);
  for (const delay of [0, 60000, 600000, day]) {
    h.advance(delay);
    await h.job('new_subscriber_alerts');
    await h.flush();
  }
  expect(calls.map(m => m.idempotencyKey)).toEqual([id]);
  expect(h.count('alert_queue')).toBe(1);
  expect(one(h.d, 'SELECT id,status,attempts,failed_at FROM alert_queue'))
    .toEqual({ id, status: 'failed', attempts: 1, failed_at: start });
  expect(one(h.d, 'SELECT finding_id FROM pending_products')).toEqual({ finding_id: finding });
  expect(h.count('alert_deliveries')).toBe(0);
  expect(h.count('subscribers', 'new_subscriber_alerted_at IS NULL')).toBe(1);
  expect(h.count('email_budget', "job_key='alert_queue:" + id + "'")).toBe(0);
  expect(h.d.email.messages.filter(m => m.to === h.d.config.adminEmail).map(m => m.text))
    .toEqual(['Resend rejected alert ' + id]);
  expect(review(h.d).failures).toEqual([{ id, kind: 'alert' }]);
});

it('retains recent failures and deletes failed jobs seven days after failure', async () => {
  const h = setup();
  await h.subscribe();
  await h.make().submit();
  const id = queued(h);
  h.advance(day);
  run(h.d, "UPDATE alert_queue SET status='failed',failed_at=? WHERE id=?", +h.d.now(), id);
  h.advance(6 * day);
  await h.job('retention');
  expect(review(h.d).failures).toEqual([{ id, kind: 'alert' }]);
  h.advance(day);
  await h.job('retention');
  expect(h.count('alert_queue')).toBe(0);
  expect(review(h.d).failures).toEqual([]);
});

it.each([408, 429])('replays Resend %i with one frozen key and reservation until expiry', async status => {
  const h = setup();
  await h.subscribe();
  await h.make().submit();
  const id = queued(h), { calls } = rejectStock(h, status);
  for (const delay of [1, 5, 30, 60]) {
    await h.flush();
    expect(one(h.d, 'SELECT id,status,due_at FROM alert_queue'))
      .toEqual({ id, status: 'queued', due_at: +h.d.now() + delay * 60000 });
    expect(h.count('email_budget', "job_key='alert_queue:" + id + "'")).toBe(1);
    expect(h.count('pending_products')).toBe(0);
    h.advance(delay * 60000);
  }
  h.advance(start + day - +h.d.now());
  await h.flush();
  await h.job('new_subscriber_alerts');
  h.advance(day);
  await h.flush();
  expect(calls).toEqual(Array(4).fill(calls[0]));
  expect(calls[0]!.idempotencyKey).toBe(id);
  expect(h.count('alert_queue')).toBe(0);
  expect(h.count('email_budget', "job_key='alert_queue:" + id + "'")).toBe(0);
  expect(h.count('alert_deliveries')).toBe(0);
  expect(h.count('pending_products')).toBe(1);
  expect(h.count('subscribers', 'new_subscriber_alerted_at IS NULL')).toBe(1);
});

it('delivers an override alone as the first ordinary alert', async () => {
  const h = setup();
  await h.subscribe();
  const finding = await override(h);
  await h.flush();
  expect(alerts(h)).toHaveLength(1);
  expect(alerts(h)[0]!.text).toContain('manually verified');
  expect(one(h.d, 'SELECT finding_id,kind,manually_verified FROM alert_deliveries'))
    .toEqual({ finding_id: finding, kind: 'alert', manually_verified: 1 });
  expect(h.count('overrides', 'subscribers_reached=1')).toBe(1);
  expect(h.count('pending_products')).toBe(0);
  expect(h.count('subscribers', 'new_subscriber_alerted_at IS NOT NULL')).toBe(1);
});

it('drops only the aged catalog item after a budget delay', async () => {
  const h = setup();
  await h.make().submit();
  h.advance(day + 1000);
  await h.make(sample(rakuten, {}, +h.d.now())).submit();
  await h.subscribe();
  await h.job('new_subscriber_alerts');
  h.d.config.resendDailyLimit = 0;
  await h.flush();
  expect(h.count('pending_products', 'catalog_only=1')).toBe(2);
  h.advance(day);
  h.d.config.resendDailyLimit = 95;
  await h.flush();
  expect(alerts(h)).toHaveLength(1);
  expect(alerts(h)[0]!.text).toContain(rakuten);
  expect(alerts(h)[0]!.text).not.toContain(amazon);
  expect(h.count('pending_products')).toBe(0);
  expect(h.count('alert_queue', "status='queued'")).toBe(0);
  expect(h.count('alert_deliveries')).toBe(1);
});

it('keeps catalog provenance on expiry and excludes covered siblings from a newer alert', async () => {
  const h = setup();
  await h.make().submit();
  await h.make(sample(rakuten)).submit();
  await h.subscribe();
  await h.job('new_subscriber_alerts');
  const id = queued(h), { calls, send } = rejectStock(h, 503);
  await h.flush();
  h.advance(day);
  await h.flush();
  expect(calls).toHaveLength(1);
  expect(h.count('pending_products', 'catalog_only=1')).toBe(2);
  expect(h.count('expired_alert_products', "job_id='" + id + "'")).toBe(2);
  expect(review(h.d).failures).toEqual([]);
  h.d.email.send = send;
  const latest = await h.make().submit();
  await h.job('new_subscriber_alerts');
  await h.flush();
  expect(alerts(h)).toHaveLength(1);
  expect(alerts(h)[0]!.text).toContain('/' + latest);
  expect(alerts(h)[0]!.text).not.toContain(rakuten);
  expect(h.count('alert_deliveries')).toBe(1);
  expect(h.count('pending_products')).toBe(0);
  expect(h.count('expired_alert_products')).toBe(0);
});

it('sends a distinct pending offer without replaying a possibly accepted override', async () => {
  const h = setup();
  await h.make(sample(rakuten)).submit();
  await h.flush();
  run(h.d, 'UPDATE product_state SET flagged=1');
  await h.subscribe();
  const finding = await override(h);
  const { calls, send } = rejectStock(h, 503);
  await h.flush();
  expect(calls[0]!.text).toContain('manually verified');
  h.advance(day);
  h.d.email.send = send;
  await h.flush();
  run(h.d, 'UPDATE product_state SET flagged=0');
  await h.job('new_subscriber_alerts');
  h.advance(60000);
  await h.flush();
  expect(alerts(h)).toHaveLength(1);
  expect(alerts(h)[0]!.text).toContain(rakuten);
  expect(alerts(h)[0]!.text).not.toContain('manually verified');
  expect(h.count('alert_deliveries', 'manually_verified=0')).toBe(1);
  expect(h.count('overrides', 'subscribers_reached=0')).toBe(1);
  expect(one(h.d, 'SELECT finding_id FROM pending_products')).toEqual({ finding_id: finding });
  expect(h.count('alert_queue', "status='queued'")).toBe(0);
  expect(review(h.d).failures).toEqual([]);
  h.advance(1000);
  const latest = await h.make().submit();
  await h.flush();
  expect(alerts(h)[1]!.text).toContain('/' + latest);
  expect(h.count('alert_deliveries')).toBe(2);
  expect(h.count('pending_products')).toBe(0);
});

it.each(['stale', 'flagged'])('retains a %s change until fresh evidence is available', async flag => {
  const h = setup();
  await h.subscribe();
  run(h.d, 'UPDATE subscribers SET new_subscriber_alerted_at=?', start);
  const first = await h.make().submit();
  run(h.d, 'UPDATE product_state SET ' + flag + '=1');
  await h.flush();
  expect(alerts(h)).toHaveLength(0);
  expect(one(h.d, 'SELECT finding_id FROM pending_products')).toEqual({ finding_id: first });
  h.advance(60000);
  run(h.d, 'UPDATE product_state SET flagged=0');
  const latest = await h.make().submit();
  await h.flush();
  expect(alerts(h)).toHaveLength(1);
  expect(alerts(h)[0]!.text).toContain('/' + latest);
  expect(h.count('pending_products')).toBe(0);
  expect(h.count('alert_deliveries')).toBe(1);
});

it('records missing Telegram evidence as a failure in the digest', async () => {
  const h = setup();
  const finding = await h.make().submit();
  run(h.d, 'UPDATE product_state SET suppressed=1');
  await h.flush();
  expect(h.d.telegram.messages).toEqual([]);
  expect(one(h.d, "SELECT status,failed_at FROM admin_jobs WHERE kind='telegram'"))
    .toEqual({ status: 'failed', failed_at: start });
  await h.job('daily_digest');
  await h.flush();
  const digest = h.d.email.messages.find(m => m.subject === 'Daily review')!;
  expect(JSON.parse(digest.text).failures).toContainEqual({ id: 'telegram:' + finding, kind: 'telegram' });
});

it('skips the success write when unsubscribe commits during provider acceptance', async () => {
  const h = setup();
  const token = await h.subscribe();
  await override(h);
  const id = queued(h), send = h.d.email.send.bind(h.d.email);
  const prepare = vi.spyOn(h.d.db, 'prepare');
  h.d.email.send = async m => {
    const provider = await send(m);
    expect((await h.app.inject({ method: 'POST', url: '/u/' + token })).statusCode).toBe(200);
    prepare.mockClear();
    return provider;
  };
  await sendQueuedEmail(h.d, id);
  expect(alerts(h)).toHaveLength(1);
  expect(h.count('tombstones')).toBe(1);
  expect(h.count('subscribers')).toBe(0);
  expect(h.count('alert_queue')).toBe(0);
  expect(h.count('alert_deliveries')).toBe(0);
  expect(h.count('overrides', 'subscribers_reached=0')).toBe(1);
  expect(h.count('email_budget', "job_key='alert_queue:" + id + "'")).toBe(1);
  // The cascade already makes an UPDATE affect zero rows. Check that none was attempted.
  expect(prepare.mock.calls.some(([sql]) => /^UPDATE alert_queue/i.test(sql))).toBe(false);
});
