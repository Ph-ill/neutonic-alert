import { expect, it } from 'vitest';
import { migrate } from '../../src/db/database.js';
import { adminAction, review } from '../../src/core/admin.js';
import { acceptReport } from '../../src/core/bot.js';
import { sendQueuedEmail, weeklyCap } from '../../src/core/delivery.js';
import { day, one, run } from '../../src/core/shared.js';
import { alerts, override, queued, rejectStock } from './delivery-support.js';
import { amazon, key, rakuten, sample, setup, start } from './support.js';

type Harness = ReturnType<typeof setup>;
async function absence(h: Harness) {
  const msg = 'No featured offers available';
  const s = sample(amazon, { outcome: 'not_in_stock', evidence_availability: msg }, +h.d.now());
  s.html = s.html.replace('id="availability">在庫あり', 'id="buybox">その他の出品者 ' + msg);
  await h.make(s).submit();
}

it.each(['error', 'blocked', 'unverified', 'one absence'] as const)(
  'sends a budget-held override to email and Telegram after %s', async outcome => {
    const h = setup();
    await h.make().submit();
    await h.subscribe();
    h.d.telegram.messages.length = 0;
    const finding = await override(h);
    h.d.config.resendDailyLimit = 0;
    await sendQueuedEmail(h.d, queued(h));
    expect(h.count('pending_products')).toBe(1);
    h.advance(1000);
    if (outcome === 'one absence') await absence(h);
    else if (outcome === 'unverified') {
      const s = sample(amazon, {}, +h.d.now());
      s.html = s.html.replace('corePrice_desktop', 'changed');
      await h.make(s).submit();
    } else await acceptReport(h.d, h.make(sample(amazon, { outcome }, +h.d.now())).report);
    h.advance(day);
    h.d.config.resendDailyLimit = 95;
    await h.flush();
    expect(h.d.telegram.messages).toEqual([expect.stringContaining('manually verified')]);
    expect(h.count('admin_jobs', "kind='telegram' AND status='sent'")).toBe(2);
    expect(alerts(h)).toHaveLength(1);
    expect(alerts(h)[0]!.text).toContain('/' + finding);
    expect(one(h.d, 'SELECT finding_id,manually_verified FROM alert_deliveries'))
      .toEqual({ finding_id: finding, manually_verified: 1 });
    expect(h.count('pending_products')).toBe(0);
  },
);

it('does not revive an override after confirmed absence and a subsequent error', async () => {
  const h = setup();
  await h.subscribe();
  await override(h);
  await absence(h);
  await absence(h);
  await acceptReport(h.d, h.make(sample(amazon, { outcome: 'error' })).report);
  await h.flush();
  expect(alerts(h)).toHaveLength(0);
  expect(h.d.telegram.messages).toEqual([]);
  expect(h.count('admin_jobs', "kind='telegram' AND status='failed'")).toBe(1);
  expect(h.count('pending_products')).toBe(0);
});

it('offers unchanged stock when stale clears after an override-only first email', async () => {
  const h = setup();
  await h.make(sample(rakuten)).submit();
  run(h.d, 'UPDATE product_state SET stale=1');
  await h.subscribe();
  await override(h);
  await h.flush();
  expect(alerts(h)[0]!.text).toContain('manually verified');
  h.advance(600000);
  const latest = await h.make(sample(rakuten, {}, +h.d.now())).submit();
  expect(h.count('pending_products')).toBe(0);
  await h.job('new_subscriber_alerts');
  await h.flush();
  expect(alerts(h)).toHaveLength(2);
  expect(alerts(h)[1]!.text).toContain('/' + latest);
  expect(h.count('alert_deliveries', "kind='new_subscriber'")).toBe(1);
  expect(h.count('subscribers', 'new_subscriber_alerted_at=' + +h.d.now())).toBe(1);
});

it('delivers a fresh catalog item after an admin clears a subscriber flag', async () => {
  const h = setup();
  const token = await h.subscribe();
  const finding = await h.make().submit();
  await h.flush();
  await h.subscribe('new@example.test');
  await h.job('new_subscriber_alerts');
  await h.app.inject({ method: 'POST', url: '/f/' + token + '/' + finding });
  await h.flush();
  expect(h.count('flags')).toBe(1);
  expect(h.count('pending_products', 'catalog_only=1')).toBe(1);
  await adminAction(h.d, { subject: 'phill', email: h.d.config.adminEmail }, { action: 'clear_suppression', key });
  h.advance(60000);
  await h.flush();
  expect(h.count('product_state', 'flagged=0 AND suppressed=0')).toBe(1);
  expect(h.count('flags')).toBe(1);
  expect(alerts(h).map(m => m.to)).toEqual(['a@example.test', 'new@example.test']);
  expect(alerts(h)[1]!.text).toContain('/' + finding);
  expect(h.count('pending_products')).toBe(0);
  expect(h.count('alert_deliveries')).toBe(2);
});

it('counts one expired ambiguous key toward the cap from its first attempt', async () => {
  const h = setup();
  await h.subscribe();
  for (const id of ['one', 'two'])
    run(h.d, "INSERT INTO alert_deliveries(id,subscriber_id,sent_at,kind) SELECT ?,id,?,'alert' FROM subscribers", id, start);
  const sub = one<{ id: string }>(h.d, 'SELECT id FROM subscribers')!.id;
  await h.make().submit();
  const id = queued(h), { calls, send } = rejectStock(h, 503);
  await h.flush();
  h.advance(60000);
  await h.flush();
  h.advance(day);
  await h.flush();
  expect(calls.map(m => m.idempotencyKey)).toEqual([id, id]);
  expect(h.count('email_budget', "job_key='alert_queue:" + id + "'")).toBe(0);
  expect(h.count('alert_deliveries')).toBe(2);
  expect(h.count('ambiguous_alerts')).toBe(1);
  expect(one(h.d, 'SELECT job_id,first_attempt_at FROM ambiguous_alerts'))
    .toEqual({ job_id: id, first_attempt_at: start });
  expect(await weeklyCap(h.d, sub)).toEqual({ allowed: false, nextAllowedAt: new Date(start + 7 * day) });
  h.d.email.send = send;
  const next = await h.make(sample(rakuten, {}, +h.d.now())).submit();
  await h.flush();
  expect(alerts(h)).toHaveLength(0);
  h.advance(start + 7 * day - +h.d.now());
  await h.flush();
  expect(alerts(h)).toHaveLength(1);
  expect(alerts(h)[0]!.text).toContain('/' + next);
  expect(alerts(h)[0]!.text).not.toContain(amazon);
  expect(h.count('alert_deliveries')).toBe(3);
  await h.job('retention');
  expect(h.count('ambiguous_alerts')).toBe(0);
});

it('keeps rejected welcome mail blocked through retention until a real offer arrives', async () => {
  const h = setup();
  await h.make().submit();
  await h.subscribe();
  await h.job('new_subscriber_alerts');
  const id = queued(h), { calls, send } = rejectStock(h, 422);
  await h.flush();
  h.advance(8 * day);
  await h.job('retention');
  expect(review(h.d).failures).toEqual([]);
  expect(h.count('alert_queue')).toBe(0);
  expect(h.count('subscribers', 'catalog_blocked=1')).toBe(1);
  expect(h.count('ambiguous_alerts')).toBe(0);
  await h.make().submit();
  await h.job('new_subscriber_alerts');
  await h.flush();
  expect(calls.map(m => m.idempotencyKey)).toEqual([id]);
  expect(h.d.email.messages.filter(m => m.subject === 'Alert rejected')).toHaveLength(1);
  expect(h.count('pending_products', 'catalog_only=1')).toBe(1);
  expect(h.count('alert_deliveries')).toBe(0);
  h.d.email.send = send;
  const next = await h.make(sample(rakuten, {}, +h.d.now())).submit();
  await h.flush();
  expect(alerts(h)).toHaveLength(1);
  expect(alerts(h)[0]!.text).toContain('/' + next);
  expect(h.count('alert_deliveries')).toBe(1);
  expect(h.count('subscribers', 'catalog_blocked=0')).toBe(1);
});

it('retires a first timeout crossing the replay deadline using the original attempt time', async () => {
  const h = setup();
  await h.subscribe();
  const finding = await h.make().submit(), id = queued(h);
  const calls: string[] = [];
  h.d.email.send = async m => {
    calls.push(m.idempotencyKey);
    h.advance(day);
    throw Error('lost response');
  };
  await sendQueuedEmail(h.d, id);
  expect(calls).toEqual([id]);
  expect(one(h.d, 'SELECT job_id,first_attempt_at FROM ambiguous_alerts'))
    .toEqual({ job_id: id, first_attempt_at: start });
  expect(h.count('alert_deliveries')).toBe(0);
  expect(h.count('alert_queue')).toBe(0);
  expect(h.count('email_budget', "job_key='alert_queue:" + id + "'")).toBe(0);
  expect(one(h.d, 'SELECT finding_id FROM pending_products')).toEqual({ finding_id: finding });
});

it.each([1, 2])('migrates a held override after %i verified absence(s) and an error', async count => {
  const h = setup();
  await h.subscribe();
  const finding = await override(h);
  for (let i = 0; i < count; i++) await absence(h);
  await acceptReport(h.d, h.make(sample(amazon, { outcome: 'error' })).report);
  // Recreate the pre-migration state where the override had no verified predecessor.
  h.d.db.exec(`UPDATE product_state SET latest_finding_id=NULL;
    DROP TABLE ambiguous_alerts;
    ALTER TABLE subscribers DROP COLUMN catalog_blocked;
    DELETE FROM schema_migrations WHERE version='005_alert_lifecycle.sql';`);
  migrate(h.d.db);
  await h.flush();
  expect(h.count('pending_products')).toBe(0);
  expect(alerts(h)).toHaveLength(count === 1 ? 1 : 0);
  expect(h.d.telegram.messages).toHaveLength(count === 1 ? 1 : 0);
  if (count === 1) expect(alerts(h)[0]!.text).toContain('/' + finding);
});
