import { expect, it } from 'vitest';
import { sendQueuedEmail } from '../../src/core/delivery.js';
import { day, one, rows, run } from '../../src/core/shared.js';
import { alerts, override, queued, rejectStock } from './delivery-support.js';
import { amazon, rakuten, sample, setup, start } from './support.js';

it('follows a frozen first alert with only the stock that became eligible during retry', async () => {
  const h = setup();
  await h.make(sample(rakuten)).submit();
  run(h.d, 'UPDATE product_state SET stale=1');
  await h.subscribe();
  const first = await h.make().submit();
  const id = queued(h), { calls, send } = rejectStock(h, 429);
  await h.flush();
  h.advance(60000);
  const latest = await h.make(sample(rakuten, {}, +h.d.now())).submit();
  await h.job('new_subscriber_alerts');
  expect(h.count('pending_products')).toBe(0);
  h.d.email.send = send;
  await sendQueuedEmail(h.d, id);
  expect(calls).toEqual([alerts(h)[0]]);
  expect(alerts(h)[0]!.text).toContain('/' + first);
  expect(alerts(h)[0]!.text).not.toContain(rakuten);
  expect(one(h.d, 'SELECT finding_id,catalog_only FROM pending_products'))
    .toEqual({ finding_id: latest, catalog_only: 0 });
  expect(h.count('subscribers', 'new_subscriber_alerted_at=' + +h.d.now())).toBe(1);
  await h.flush();
  await h.job('new_subscriber_alerts');
  await h.flush();
  expect(alerts(h)).toHaveLength(2);
  expect(alerts(h)[1]!.text).toContain('/' + latest);
  expect(alerts(h)[1]!.text).not.toContain(amazon);
  expect(rows(h.d, 'SELECT finding_id FROM alert_deliveries ORDER BY rowid'))
    .toEqual([{ finding_id: first }, { finding_id: latest }]);
  expect(h.count('pending_products')).toBe(0);
  expect(h.count('email_budget')).toBe(3);
});

it('sends a manual override on both channels without clearing a single flag', async () => {
  const h = setup();
  const token = await h.subscribe();
  const first = await h.make().submit();
  await h.flush();
  await h.app.inject({ method: 'POST', url: '/f/' + token + '/' + first });
  const finding = await override(h);
  await h.flush();
  expect(h.count('flags')).toBe(1);
  expect(h.count('product_state', 'flagged=1 AND suppressed=0')).toBe(1);
  expect(alerts(h)).toHaveLength(2);
  expect(alerts(h)[1]!.text).toContain('/' + finding);
  expect(alerts(h)[1]!.text).toContain('manually verified');
  expect(h.d.telegram.messages).toHaveLength(2);
  expect(h.d.telegram.messages[1]).toContain('manually verified');
  expect(h.count('admin_jobs', "kind='telegram' AND status='sent'")).toBe(2);
  expect(one(h.d, 'SELECT finding_id FROM alert_deliveries WHERE manually_verified=1'))
    .toEqual({ finding_id: finding });
  expect(h.count('overrides', 'subscribers_reached=1')).toBe(1);
  expect(h.count('pending_products')).toBe(0);
});

it('charges confirmation caps only when provider capacity becomes available', async () => {
  const h = setup();
  h.d.config.resendDailyLimit = 1;
  run(h.d, "INSERT INTO email_budget VALUES (?, 'admin_jobs:used')", start);
  await h.signup();
  await h.flush();
  const id = queued(h);
  expect(h.d.email.messages).toHaveLength(0);
  expect(h.count('email_budget')).toBe(1);
  expect(one(h.d, 'SELECT attempts,reserved_at,due_at FROM alert_queue'))
    .toEqual({ attempts: 0, reserved_at: null, due_at: start + day });
  expect(h.count('rate_limit', "action='send'")).toBe(0);
  h.advance(day);
  await h.flush();
  expect(h.d.email.messages).toMatchObject([{ subject: 'Confirm my alerts', idempotencyKey: id }]);
  expect(one(h.d, 'SELECT job_key FROM email_budget WHERE window_start=?', start + day))
    .toEqual({ job_key: 'alert_queue:' + id });
  expect(rows(h.d, "SELECT scope,count,window_start FROM rate_limit WHERE action='send' ORDER BY scope"))
    .toEqual(['contact', 'global', 'network'].map(scope => ({ scope, count: 1, window_start: start + day })));
});

it('keeps the reservation when unsubscribe wins a race with an ambiguous response at expiry', async () => {
  const h = setup();
  const token = await h.subscribe();
  await override(h);
  const id = queued(h), send = h.d.email.send.bind(h.d.email);
  h.d.email.send = async m => {
    await send(m);
    await h.app.inject({ method: 'POST', url: '/u/' + token });
    h.advance(day);
    throw Error('lost response');
  };
  await sendQueuedEmail(h.d, id);
  expect(alerts(h).map(m => m.idempotencyKey)).toEqual([id]);
  expect(h.count('tombstones')).toBe(1);
  expect(h.count('subscribers')).toBe(0);
  expect(h.count('alert_queue')).toBe(0);
  expect(h.count('pending_products')).toBe(0);
  expect(h.count('ambiguous_alerts')).toBe(0);
  expect(h.count('alert_deliveries')).toBe(0);
  expect(h.count('overrides', 'subscribers_reached=0')).toBe(1);
  expect(h.count('email_budget', "job_key='alert_queue:" + id + "'")).toBe(1);
});

it.each([400, 401, 403, 422])('frees capacity and reports Resend %i after unsubscribe', async status => {
  const h = setup();
  const token = await h.subscribe();
  await h.make().submit();
  const id = queued(h);
  rejectStock(h, status);
  const reject = h.d.email.send;
  h.d.email.send = async m => {
    await h.app.inject({ method: 'POST', url: '/u/' + token });
    return reject(m);
  };
  await sendQueuedEmail(h.d, id);
  expect(h.count('subscribers')).toBe(0);
  expect(h.count('alert_queue')).toBe(0);
  expect(h.count('pending_products')).toBe(0);
  expect(h.count('email_budget', "job_key='alert_queue:" + id + "'")).toBe(0);
  expect(h.count('admin_jobs', "id='rejected:" + id + "'")).toBe(1);
});
