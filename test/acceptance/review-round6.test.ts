import { expect, it } from 'vitest';
import { ResendEmail } from '../../src/adapters/resend.js';
import { adminAction, adminSnapshot } from '../../src/core/admin.js';
import { sendQueuedEmail } from '../../src/core/delivery.js';
import { startScheduler } from '../../src/core/scheduler.js';
import { day, one, run } from '../../src/core/shared.js';
import { amazon, rakuten, sample, setup } from './support.js';

type Harness = ReturnType<typeof setup>;
function queued(h: Harness) {
  return one<{ id: string }>(h.d, "SELECT id FROM alert_queue WHERE status='queued'")!.id;
}
function alerts(h: Harness) {
  return h.d.email.messages.filter(m => m.subject === 'Neutonic Japan stock alert');
}
async function gone(h: Harness) {
  const msg = 'No featured offers available';
  const s = sample(amazon, { outcome: 'not_in_stock', evidence_availability: msg }, +h.d.now());
  s.html = s.html.replace('id="availability">在庫あり', 'id="buybox">その他の出品者 ' + msg);
  await h.make(s).submit();
  expect(h.count('findings', "verification='verified' AND outcome='not_in_stock'")).toBe(1);
}

it('delivers a cap-held change with fresh evidence after a single verified absence', async () => {
  const h = setup();
  await h.subscribe();
  run(h.d, 'UPDATE subscribers SET new_subscriber_alerted_at=?', +h.d.now());
  for (let i = 0; i < 3; i++)
    run(h.d, "INSERT INTO alert_deliveries(id,subscriber_id,sent_at,kind) SELECT ?,id,?,'alert' FROM subscribers",
      String(i), +h.d.now());
  const held = await h.make().submit();
  await h.flush();
  h.advance(1000);
  await gone(h);
  h.advance(1000);
  const latest = await h.make().submit();
  expect(one(h.d, 'SELECT finding_id FROM pending_products')).toEqual({ finding_id: held });
  h.advance(7 * day);
  await h.flush();
  expect(alerts(h)).toHaveLength(1);
  expect(alerts(h)[0]!.text).toContain('/' + latest);
  expect(one(h.d, "SELECT finding_id FROM alert_deliveries WHERE kind='digest'")).toEqual({ finding_id: latest });
  expect(h.count('pending_products')).toBe(0);
});

it('keeps a temporarily ineligible product and its queue until verification recovers', async () => {
  const h = setup();
  await h.subscribe();
  await h.make().submit();
  h.advance(1000);
  await gone(h);
  const id = queued(h);
  await h.flush();
  expect(alerts(h)).toHaveLength(0);
  expect(h.count('pending_products')).toBe(1);
  expect(queued(h)).toBe(id);
  h.advance(600000);
  const latest = await h.make().submit();
  await h.flush();
  expect(alerts(h)[0]!.text).toContain('/' + latest);
});

it('releases a rejected Resend reservation and restores catalog items without replacing newer offers', async () => {
  const h = setup();
  await h.make().submit();
  const other = await h.make(sample(rakuten)).submit();
  await h.subscribe();
  await h.job('new_subscriber_alerts');
  const id = queued(h), before = h.count('email_budget');
  const send = h.d.email.send.bind(h.d.email);
  let reject!: () => void;
  const response = new Promise<Response>(resolve => {
    reject = () => resolve(new Response(null, { status: 422 }));
  });
  const resend = new ResendEmail('test', 'test', () => response);
  h.d.email.send = resend.send.bind(resend);
  const sending = sendQueuedEmail(h.d, id);
  h.advance(1000);
  const s = sample(amazon, { price_jpy: 6000, evidence_price: '￥6,000' }, +h.d.now());
  s.html = s.html.replace('￥5,000', '￥6,000');
  const latest = await h.make(s).submit();
  expect(one(h.d, 'SELECT finding_id FROM pending_products')).toEqual({ finding_id: latest });
  reject();
  await sending;
  expect(h.count('pending_products', "finding_id='" + latest + "'")).toBe(1);
  expect(h.count('email_budget')).toBe(before);
  expect(h.count('alert_deliveries')).toBe(0);
  expect(h.count('subscribers', 'new_subscriber_alerted_at IS NULL')).toBe(1);
  expect(h.count('pending_products', 'catalog_only=0')).toBe(1);
  expect(h.count('pending_products', 'catalog_only=1')).toBe(1);
  expect(one(h.d, 'SELECT message_ciphertext,first_attempt_at FROM alert_queue WHERE id=?', id))
    .toEqual({ message_ciphertext: null, first_attempt_at: null });
  const next = queued(h);
  expect(next).not.toBe(id);
  h.d.email.send = send;
  h.advance(60000);
  await h.flush();
  expect(alerts(h)[0]!.text).toContain('/' + latest);
  expect(alerts(h)[0]!.text).toContain('/' + other);
  expect(alerts(h)[0]!.idempotencyKey).toBe(next);
  expect(h.count('alert_queue', "status='failed'")).toBe(0);
  expect(h.count('alert_deliveries')).toBe(1);
  expect(h.count('subscribers', 'new_subscriber_alerted_at IS NOT NULL')).toBe(1);
});

it.each(['queued', 'sending'])('recovers expired %s mail after ambiguous retries', async status => {
  const h = setup();
  await h.subscribe();
  const finding = await h.make().submit();
  const id = queued(h), before = h.count('email_budget');
  const send = h.d.email.send.bind(h.d.email);
  const calls: typeof h.d.email.messages = [];
  const resend = new ResendEmail('test', 'test', async () => new Response(null, { status: 503 }));
  h.d.email.send = async m => {
    if (m.unsubscribeUrl === null) return send(m);
    calls.push(m);
    if (calls.length === 1) throw Error('timeout');
    return resend.send(m);
  };
  await h.flush();
  await h.job('new_subscriber_alerts');
  h.advance(60000);
  await h.flush();
  expect(calls).toEqual([calls[0], calls[0]]);
  expect(queued(h)).toBe(id);
  expect(h.count('pending_products')).toBe(0);
  expect(h.count('subscribers', 'new_subscriber_alerted_at IS NULL')).toBe(1);
  h.advance(day);
  if (status === 'sending') {
    // Simulate a frozen catalog created by a build that consumed the flag at claim.
    run(h.d, 'UPDATE subscribers SET new_subscriber_alerted_at=(SELECT first_attempt_at FROM alert_queue WHERE id=?)', id);
    run(h.d, "UPDATE alert_queue SET status='sending',due_at=? WHERE id=?", +h.d.now() + day, id);
    await startScheduler(h.d).stop();
  } else await sendQueuedEmail(h.d, id);
  expect(calls).toHaveLength(2);
  expect(h.count('email_budget', "job_key LIKE 'alert_queue:%'")).toBe(before);
  expect(h.count('alert_deliveries')).toBe(0);
  expect(one(h.d, 'SELECT finding_id,catalog_only FROM pending_products')).toEqual({ finding_id: finding, catalog_only: 0 });
  expect(h.count('subscribers', 'new_subscriber_alerted_at IS NULL')).toBe(1);
  expect(h.count('alert_queue')).toBe(0);
  h.d.email.send = send;
  h.advance(60000);
  await h.job('new_subscriber_alerts');
  await h.flush();
  expect(alerts(h)).toHaveLength(0);
  expect(h.count('alert_deliveries')).toBe(0);
});

it('holds an override for a separate delivery after catalog acceptance', async () => {
  const h = setup();
  await h.make(sample(rakuten)).submit();
  await h.subscribe();
  const broken = sample();
  broken.html = broken.html.replace('corePrice_desktop', 'newSelector');
  const findingId = await h.make(broken).submit();
  const actor = { subject: 'phill', email: h.d.config.adminEmail };
  await adminSnapshot(h.d, actor, findingId);
  await adminAction(h.d, actor, { action: 'override', findingId, confirmation: 'OVERRIDE' });
  await sendQueuedEmail(h.d, queued(h));
  expect(alerts(h)[0]!.text).toContain(rakuten);
  expect(alerts(h)[0]!.text).not.toContain('manually verified');
  expect(one(h.d, 'SELECT finding_id FROM pending_products')).toEqual({ finding_id: findingId });
  await h.flush();
  expect(alerts(h)[1]!.text).toContain('manually verified');
  expect(h.count('alert_deliveries')).toBe(2);
  expect(h.count('alert_deliveries', 'manually_verified=1')).toBe(1);
  expect(h.count('pending_products')).toBe(0);
});

it('skips the provider when unsubscribe cascades during claim', async () => {
  const h = setup();
  await h.subscribe();
  await h.make().submit();
  const before = h.count('email_budget');
  h.d.db.exec(`CREATE TEMP TRIGGER leave_after_claim AFTER UPDATE OF status ON alert_queue
    WHEN NEW.status='sending' BEGIN DELETE FROM subscribers WHERE id=NEW.subscriber_id; END`);
  await h.flush();
  expect(h.count('alert_queue')).toBe(0);
  expect(h.count('email_budget')).toBe(before);
  expect(alerts(h)).toHaveLength(0);
  expect(h.count('alert_deliveries')).toBe(0);
});

it('replays the frozen body and id after a failed success transaction', async () => {
  const h = setup();
  await h.subscribe();
  await h.make().submit();
  const id = queued(h), before = h.count('email_budget');
  h.d.db.exec(`CREATE TEMP TRIGGER fail_record BEFORE INSERT ON alert_deliveries
    BEGIN SELECT RAISE(ABORT,'record failed'); END`);
  await expect(h.flush()).rejects.toThrow('record failed');
  expect(one(h.d, "SELECT id FROM alert_queue WHERE status='queued' AND message_ciphertext IS NOT NULL"))
    .toEqual({ id });
  expect(h.count('alert_deliveries')).toBe(0);
  expect(h.count('subscribers', 'new_subscriber_alerted_at IS NULL')).toBe(1);
  h.d.db.exec('DROP TRIGGER fail_record');
  await h.flush();
  expect(alerts(h)).toEqual([alerts(h)[0], alerts(h)[0]]);
  expect(h.count('alert_deliveries')).toBe(1);
  expect(h.count('email_budget')).toBe(before + 1);
});
