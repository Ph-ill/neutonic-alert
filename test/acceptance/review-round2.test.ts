import { expect, it } from 'vitest';
import { rakuten, sample, setup, start, yahoo } from './support.js';
import { Telegram } from '../../src/adapters/telegram.js';
import type { HttpClient } from '../../src/adapters/ports.js';
import { adminAction, adminDashboard, adminSnapshot } from '../../src/core/admin.js';
import type { CoreDependencies } from '../../src/core/contracts.js';
import { weeklyCap } from '../../src/core/delivery.js';
import { day, notify, one, run, site } from '../../src/core/shared.js';

function stock<T extends { subject: string }>(messages: T[]) {
  return messages.filter(m => m.subject === 'Neutonic Japan stock alert');
}
function yahooOffer(store: string, t: number, price = 5000) {
  const s = sample(yahoo, {}, t);
  s.page.product_id = store + '/drink';
  s.page.requested_url = s.page.final_url = s.page.final_url.replace('/shop/', '/' + store + '/');
  s.page.price_jpy = price;
  s.page.evidence_price = '￥' + price.toLocaleString('en-US');
  s.html = s.html
    .replaceAll('/shop/', '/' + store + '/')
    .replace('"id":"shop"', '"id":"' + store + '"')
    .replaceAll('5000', String(price))
    .replace('￥5,000', s.page.evidence_price);
  return s;
}
function failureIds(failures: { id: string }[]) {
  return failures.map(f => f.id).sort();
}
async function offer(h: ReturnType<typeof setup>, price: number) {
  const s = sample(undefined, {}, +h.d.now());
  s.page.price_jpy = price;
  s.page.evidence_price = '￥' + price.toLocaleString('en-US');
  s.html = s.html.replace('￥5,000', s.page.evidence_price);
  return h.make(s).submit();
}

it('coalesces a transition burst into one accepted alert and one weekly-cap slot', async () => {
  const h = setup();
  await h.subscribe();
  const accepted: string[] = [];
  const send = h.d.email.send.bind(h.d.email);
  h.d.email.send = async m => {
    const id = await send(m);
    accepted.push(m.idempotencyKey);
    return id;
  };
  const telegramAccepted: string[] = [];
  const sendTelegram = h.d.telegram.sendMessage.bind(h.d.telegram);
  h.d.telegram.sendMessage = async text => {
    const result = await sendTelegram(text);
    if (result.ok) telegramAccepted.push(text);
    return result;
  };
  await offer(h, 5000);
  h.advance(1000);
  await offer(h, 5500);
  expect(h.count('alert_queue', "kind='alert'")).toBe(1);
  expect(h.count('admin_jobs', "kind='telegram'")).toBe(1);
  await h.flush();
  const alerts = stock(h.d.email.messages);
  expect(alerts).toHaveLength(1);
  expect(alerts[0]!.text).toContain('5500 JPY');
  expect(alerts[0]!.text).not.toContain('5000 JPY');
  expect(accepted.filter(id => id === alerts[0]!.idempotencyKey)).toHaveLength(1);
  expect(telegramAccepted).toHaveLength(1);
  expect(telegramAccepted[0]).toContain('5500 JPY');
  expect(h.count('alert_deliveries')).toBe(1);
  const sub = one<{ id: string }>(h.d, 'SELECT id FROM subscribers')!.id;
  expect(await weeklyCap(h.d, sub)).toMatchObject({ allowed: true });
  h.advance(1000);
  await offer(h, 6050);
  await h.flush();
  h.advance(1000);
  await offer(h, 6655);
  await h.flush();
  expect(h.count('alert_deliveries')).toBe(3);
  expect(stock(h.d.email.messages)).toHaveLength(3);
  expect(await weeklyCap(h.d, sub)).toMatchObject({ allowed: false });
  h.advance(1000);
  await offer(h, 7321);
  await h.flush();
  expect(h.count('alert_deliveries')).toBe(3);
  expect(h.count('pending_products')).toBe(1);
  expect(stock(h.d.email.messages)).toHaveLength(3);
  expect(telegramAccepted).toHaveLength(4);
  expect(new Set(accepted).size).toBe(accepted.length);
});

it('keeps an attempted alert stable when a later transition arrives', async () => {
  const h = setup();
  await h.subscribe();
  const accepted = new Map<string, string>();
  h.d.email.send = async m => {
    const prior = accepted.get(m.idempotencyKey);
    if (prior) {
      expect(m.text).toBe(prior);
      return 'replay-' + m.idempotencyKey;
    }
    accepted.set(m.idempotencyKey, m.text);
    h.d.email.messages.push(m);
    if (m.subject === 'Neutonic Japan stock alert' && accepted.size === 1) throw Error('Accepted, response lost');
    return 'accepted-' + m.idempotencyKey;
  };
  const telegramAccepted: string[] = [];
  const sendTelegram = h.d.telegram.sendMessage.bind(h.d.telegram);
  h.d.telegram.sendMessage = async text => {
    const result = await sendTelegram(text);
    if (result.ok) telegramAccepted.push(text);
    return result;
  };
  const first = await offer(h, 5000);
  await h.flush();
  expect(accepted.size).toBe(1);
  expect([...accepted.values()][0]).toContain('5000 JPY');
  expect([...accepted.values()][0]).toContain('/' + first);
  h.advance(1000);
  const second = await offer(h, 5500);
  expect(h.count('alert_queue', "status='queued' AND message_ciphertext IS NOT NULL")).toBe(1);
  expect(h.count('pending_products')).toBe(1);
  await h.job('new_subscriber_alerts');
  await h.flush();
  h.advance(60000);
  await h.flush();
  expect(accepted.size).toBe(2);
  const bodies = [...accepted.values()];
  expect(bodies.filter(text => text.includes('5000 JPY') && text.includes('/' + first))).toHaveLength(1);
  expect(bodies.filter(text => text.includes('5500 JPY') && text.includes('/' + second))).toHaveLength(1);
  expect(h.count('alert_deliveries')).toBe(2);
  expect(telegramAccepted).toHaveLength(2);
  expect(telegramAccepted[0]).toContain('5000 JPY');
  expect(telegramAccepted[1]).toContain('5500 JPY');
});

it('replays a possibly accepted confirmation across midnight without a second budget slot', async () => {
  const h = setup();
  h.d.config.resendDailyLimit = 1;
  const accepted = new Map<string, { id: string; text: string; window: number }>();
  let quotaRejections = 0;
  let lose = true;
  h.d.email.send = async m => {
    const prior = accepted.get(m.idempotencyKey);
    if (prior) {
      expect(m.text).toBe(prior.text);
      return prior.id;
    }
    const window = Math.floor(+h.d.now() / day);
    if ([...accepted.values()].filter(value => value.window === window).length >= h.d.config.resendDailyLimit) {
      quotaRejections++;
      throw Error('Quota exceeded');
    }
    const id = 'accepted-' + accepted.size;
    accepted.set(m.idempotencyKey, { id, text: m.text, window });
    h.d.email.messages.push(m);
    if (lose) throw Error('Accepted, response lost');
    return id;
  };
  h.advance(day - 30000);
  expect((await h.signup()).statusCode).toBe(202);
  await h.flush();
  expect(accepted.size).toBe(1);
  lose = false;
  h.advance(30000);
  notify(h.d, 'Midnight', 'Admin fills the new window', 'midnight-admin');
  await h.flush();
  h.advance(30000);
  await h.flush();
  expect(quotaRejections).toBe(0);
  expect(accepted.size).toBe(2);
  expect(h.count('email_budget', "job_key LIKE 'alert_queue:%'")).toBe(1);
  expect(h.count('email_budget', "job_key LIKE 'admin_jobs:%'")).toBe(1);
  expect(one(h.d, "SELECT window_start FROM email_budget WHERE job_key LIKE 'alert_queue:%'")).toEqual({ window_start: start });
  expect(one(h.d, "SELECT window_start FROM email_budget WHERE job_key LIKE 'admin_jobs:%'")).toEqual({ window_start: start + day });
  expect(h.count('tokens', "purpose='confirm' AND sent_at IS NOT NULL")).toBe(1);
  const link = h.d.email.messages.find(m => m.subject === 'Confirm my alerts')!.text.split('\n')[1]!.replace(site, '');
  expect((await h.app.inject({ method: 'POST', url: link })).statusCode).toBe(200);
  expect(h.count('subscribers', "status='confirmed'")).toBe(1);
});

it('accepts one Telegram message when the response is lost and does not send it again', async () => {
  const h = setup();
  await h.subscribe();
  const accepted: string[] = [];
  const http: HttpClient = async (_url, init) => {
    accepted.push(JSON.parse(String(init?.body)).text);
    throw new Error('response lost');
  };
  const deps: CoreDependencies = h.d;
  deps.telegram = new Telegram('123456:' + 'T'.repeat(35), '-100', http, async () => {});
  await h.make().submit();
  await h.flush();
  await h.flush();
  expect(accepted).toHaveLength(1);
  expect(h.count('admin_jobs', "kind='telegram' AND status='sent-unknown'")).toBe(1);
  const { startScheduler } = await import('../../src/core/scheduler.js');
  await startScheduler(h.d).stop();
  expect(accepted).toHaveLength(1);
});

it('marks a Telegram row left in sending before any request as sent-unknown', async () => {
  const h = setup();
  await h.subscribe();
  let calls = 0;
  const http: HttpClient = async () => {
    calls++;
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const deps: CoreDependencies = h.d;
  deps.telegram = new Telegram('123456:' + 'T'.repeat(35), '-100', http, async () => {});
  await h.make().submit();
  expect(calls).toBe(0);
  expect(h.count('admin_jobs', "kind='telegram' AND status='queued'")).toBe(1);
  run(h.d, "UPDATE admin_jobs SET status='sending' WHERE kind='telegram'");
  const { startScheduler } = await import('../../src/core/scheduler.js');
  await startScheduler(h.d).stop();
  expect(h.count('admin_jobs', "kind='telegram' AND status='sent-unknown'")).toBe(1);
  expect(one<{ failed_at: number | null }>(h.d, "SELECT failed_at FROM admin_jobs WHERE kind='telegram'")!.failed_at).not.toBeNull();
  expect(calls).toBe(0);
});

it('merges a later change into a deferred digest as one email and one cap slot', async () => {
  const h = setup();
  await h.subscribe();
  for (const price of [5000, 5500, 6050, 6655]) {
    h.advance(1000);
    await offer(h, price);
    await h.flush();
  }
  expect(h.count('alert_deliveries')).toBe(3);
  expect(h.count('alert_queue', "kind='digest' AND status='queued'")).toBe(1);
  h.advance(7 * day);
  expect(h.count('alert_queue', "kind='digest' AND attempts=0 AND message_ciphertext IS NULL")).toBe(1);
  expect(h.count('alert_queue', "kind='alert' AND status IN ('queued','sending')")).toBe(0);
  h.advance(1000);
  await offer(h, 7321);
  expect(h.count('alert_queue', "status IN ('queued','sending')")).toBe(1);
  expect(h.count('alert_queue', "kind='digest' AND attempts=0 AND message_ciphertext IS NULL")).toBe(1);
  await h.flush();
  const alerts = stock(h.d.email.messages);
  expect(alerts).toHaveLength(4);
  expect(alerts.at(-1)!.text.match(/7321 JPY/g)).toHaveLength(1);
  expect(alerts.at(-1)!.text).not.toContain('6655 JPY');
  expect(h.count('alert_deliveries', 'sent_at>' + (+h.d.now() - 7 * day))).toBe(1);
  expect(h.count('alert_deliveries', "kind='alert'")).toBe(3);
  expect(h.count('alert_deliveries', "kind='digest'")).toBe(1);
  const sub = one<{ id: string }>(h.d, 'SELECT id FROM subscribers')!.id;
  expect(await weeklyCap(h.d, sub)).toMatchObject({ allowed: true });
});

it('appends a different product onto a deferred digest instead of a second alert', async () => {
  const h = setup();
  await h.subscribe();
  for (const price of [5000, 5500, 6050, 6655]) {
    h.advance(1000);
    await offer(h, price);
    await h.flush();
  }
  h.advance(7 * day);
  h.advance(1000);
  await h.make(sample(rakuten, {}, +h.d.now())).submit();
  expect(h.count('alert_queue', "kind='digest'")).toBe(1);
  expect(h.count('alert_queue', "kind='alert' AND status IN ('queued','sending')")).toBe(0);
  await h.flush();
  const text = stock(h.d.email.messages).at(-1)!.text;
  expect(text).toContain('amazon.co.jp');
  expect(text).toContain('rakuten.co.jp');
  expect(h.count('alert_deliveries')).toBe(4);
  expect(h.count('alert_deliveries', "kind='digest'")).toBe(1);
});

it('merges a later change into an unattempted new-subscriber alert', async () => {
  const h = setup();
  await h.make().submit();
  await h.subscribe();
  await h.job('new_subscriber_alerts');
  expect(h.count('alert_queue', "kind='new_subscriber'")).toBe(1);
  h.advance(1000);
  await offer(h, 5500);
  expect(h.count('alert_queue', "kind='new_subscriber'")).toBe(1);
  expect(h.count('alert_queue', "kind='alert'")).toBe(0);
  await h.flush();
  const alerts = stock(h.d.email.messages);
  expect(alerts).toHaveLength(1);
  expect(alerts[0]!.text).toContain('5500 JPY');
  expect(alerts[0]!.text.match(/5500 JPY/g)).toHaveLength(1);
  expect(h.count('alert_deliveries')).toBe(1);
});

it('keeps all products offered during a weekly cap wait in one email', async () => {
  const h = setup();
  await h.subscribe();
  for (const price of [5000, 5500, 6050, 6655]) {
    h.advance(1000);
    await offer(h, price);
    await h.flush();
  }
  expect(h.count('alert_deliveries')).toBe(3);
  expect(h.count('pending_products')).toBe(1);
  for (const store of ['alpha', 'beta', 'gamma']) {
    h.advance(1000);
    await h.make(yahooOffer(store, +h.d.now())).submit();
  }
  await h.flush();
  expect(h.count('pending_products')).toBe(4);
  expect(h.count('alert_deliveries')).toBe(3);
  h.advance(1000);
  await h.make(sample(rakuten, {}, +h.d.now())).submit();
  await h.flush();
  h.advance(7 * day);
  await h.flush();
  const combined = stock(h.d.email.messages).filter(m => m.text.includes('rakuten.co.jp'));
  expect(combined).toHaveLength(1);
  for (const store of ['alpha', 'beta', 'gamma']) expect(combined[0]!.text).toContain('/' + store + '/drink');
  expect(combined[0]!.text.match(/^shopping\.yahoo\.co\.jp$/gm)).toHaveLength(3);
  expect(h.count('pending_products')).toBe(0);
  expect(h.count('alert_deliveries')).toBe(4);
  expect(combined[0]!.text.match(/^amazon\.co\.jp$/gm)).toHaveLength(1);
  expect(combined[0]!.text.match(/^rakuten\.co\.jp$/gm)).toHaveLength(1);
  expect(h.count('alert_deliveries', 'sent_at>' + (+h.d.now() - 7 * day))).toBe(1);
  expect(h.count('alert_deliveries', "kind='digest'")).toBe(1);
});

it('sends one email and one delivery when a budget-deferred alert joins an open digest', async () => {
  const h = setup();
  await h.subscribe();
  for (const price of [5000, 5500, 6050, 6655]) {
    h.advance(1000);
    await offer(h, price);
    await h.flush();
  }
  expect(h.count('alert_deliveries')).toBe(3);
  h.advance(7 * day);
  h.d.config.resendDailyLimit = 0;
  h.advance(1000);
  await h.make(sample(yahoo, {}, +h.d.now())).submit();
  await h.flush();
  expect(h.count('alert_queue', "kind='digest' AND status='queued' AND attempts=0 AND message_ciphertext IS NULL")).toBe(1);
  expect(h.count('alert_queue', "status='queued' AND last_error_code='provider_capacity'")).toBe(1);
  expect(h.count('pending_products')).toBe(2);
  h.advance(1000);
  await offer(h, 7321);
  h.advance(1000);
  await h.make(yahooOffer('shop', +h.d.now(), 5500)).submit();
  h.d.config.resendDailyLimit = 95;
  h.advance(day);
  await h.flush();
  const alerts = stock(h.d.email.messages);
  expect(alerts).toHaveLength(4);
  const text = alerts.at(-1)!.text;
  expect(text.match(/^amazon\.co\.jp$/gm)).toHaveLength(1);
  expect(text.match(/7321 JPY/g)).toHaveLength(1);
  expect(text).not.toContain('6655 JPY');
  expect(text.match(/5500 JPY/g)).toHaveLength(1);
  expect(text.match(/^shopping\.yahoo\.co\.jp$/gm)).toHaveLength(1);
  expect(text).not.toContain('5000 JPY');
  expect(h.count('alert_deliveries')).toBe(4);
  expect(h.count('alert_deliveries', 'sent_at>' + (start + 7 * day))).toBe(1);
});

it('replaces a cap-deferred override with the newer verified price', async () => {
  const h = setup();
  await h.subscribe();
  for (const price of [5000, 5500, 6050]) {
    await offer(h, price);
    await h.flush();
    h.advance(1000);
  }
  const broken = sample(undefined, {}, +h.d.now());
  broken.html = broken.html.replace('corePrice_desktop', 'newSelector');
  const findingId = await h.make(broken).submit();
  const actor = { subject: 'phill', email: h.d.config.adminEmail };
  await adminSnapshot(h.d, actor, findingId);
  await adminAction(h.d, actor, { action: 'override', findingId, confirmation: 'OVERRIDE' });
  await h.flush();
  expect(one(h.d, 'SELECT finding_id FROM pending_products')).toEqual({ finding_id: findingId });
  h.advance(1000);
  const latest = await offer(h, 7321);
  await h.flush();
  expect(h.count('alert_deliveries')).toBe(3);
  h.advance(7 * day);
  await h.flush();
  const alerts = stock(h.d.email.messages);
  expect(alerts).toHaveLength(4);
  expect(alerts.at(-1)!.text.match(/7321 JPY/g)).toHaveLength(1);
  expect(alerts.at(-1)!.text).not.toMatch(/manually verified|5000 JPY/);
  expect(h.count('alert_deliveries')).toBe(4);
  expect(one(h.d, 'SELECT finding_id,manually_verified FROM alert_deliveries WHERE sent_at>?', +h.d.now() - 7 * day))
    .toEqual({ finding_id: latest, manually_verified: 0 });
  expect(h.count('alert_deliveries', 'sent_at>' + (+h.d.now() - 7 * day))).toBe(1);
});

it('replays the same frozen email after the weekly cap reopens across midnight', async () => {
  const h = setup();
  await h.subscribe();
  h.advance(day - 90000);
  const calls: typeof h.d.email.messages = [];
  h.d.email.send = async m => {
    calls.push(m);
    if (calls.length === 1) {
      h.d.email.messages.push(m);
      throw Error('accepted, response lost');
    }
    return 'accepted';
  };
  await offer(h, 5000);
  await h.flush();
  const id = calls[0]!.idempotencyKey;
  const frozen = one(h.d, 'SELECT id,message_ciphertext FROM alert_queue WHERE id=?', id);
  expect(h.count('pending_products')).toBe(0);
  // Simulate three deliveries becoming visible after the first provider attempt.
  const sub = one<{ id: string }>(h.d, 'SELECT id FROM subscribers')!.id;
  for (let i = 0; i < 3; i++)
    run(h.d, "INSERT INTO alert_deliveries(id,subscriber_id,sent_at,kind) VALUES (?,?,?,'alert')",
      'prior-' + i, sub, start - 6 * day + i * 1000);
  h.advance(60000);
  await h.job('new_subscriber_alerts');
  await h.flush();
  expect(calls).toHaveLength(1);
  expect(one(h.d, "SELECT id,message_ciphertext FROM alert_queue WHERE status='queued'")).toEqual(frozen);
  expect((await weeklyCap(h.d, sub)).allowed).toBe(false);
  h.advance(30000);
  h.d.config.resendDailyLimit = 0;
  await h.flush();
  expect(calls).toEqual([calls[0], calls[0]]);
  expect(stock(h.d.email.messages)).toHaveLength(1);
  expect(calls[1]!.text.match(/^amazon\.co\.jp$/gm)).toHaveLength(1);
  expect(one(h.d, "SELECT id,attempts FROM alert_queue WHERE status='sent'")).toEqual({ id, attempts: 2 });
  expect(h.count('email_budget', "job_key='alert_queue:" + id + "'")).toBe(1);
  expect(h.count('alert_deliveries')).toBe(4);
  expect(one(h.d, 'SELECT id FROM alert_deliveries WHERE sent_at=?', +h.d.now())).toEqual({ id });
  expect(h.count('alert_deliveries', 'sent_at>' + (+h.d.now() - 7 * day))).toBe(3);
});

it('includes the full catalog when a live alert sends before the first ten-minute scan', async () => {
  const h = setup();
  await h.make(sample(rakuten)).submit();
  await h.make(sample(yahoo)).submit();
  await h.subscribe();
  h.advance(60000);
  await offer(h, 5500);
  await h.flush();
  await h.job('new_subscriber_alerts');
  await h.flush();
  const alerts = stock(h.d.email.messages);
  expect(alerts).toHaveLength(1);
  for (const retailer of ['amazon.co.jp', rakuten, yahoo])
    expect(alerts[0]!.text.split('\n').filter(line => line === retailer)).toHaveLength(1);
  expect(h.count('alert_deliveries')).toBe(1);
  expect(h.count('alert_deliveries', 'sent_at>' + (+h.d.now() - 7 * day))).toBe(1);
});

it('never repeats an absorbed product in a later email', async () => {
  const h = setup();
  await h.subscribe();
  h.d.config.resendDailyLimit = 1; // Confirmation took the slot.
  await offer(h, 5000);
  await h.flush();
  await h.make(sample(rakuten)).submit();
  await h.job('new_subscriber_alerts');
  h.advance(day);
  await h.flush();
  h.d.config.resendDailyLimit = 95;
  await offer(h, 5500);
  await h.flush();
  expect(h.count('alert_deliveries', 'sent_at>' + (+h.d.now() - 7 * day))).toBe(2);
  h.advance(7 * day);
  await h.flush();
  const alerts = stock(h.d.email.messages);
  expect(alerts).toHaveLength(2);
  expect(alerts[0]!.text.match(/^rakuten\.co\.jp$/gm)).toHaveLength(1);
  expect(alerts[1]!.text).not.toContain(rakuten);
  expect(alerts[1]!.text.match(/5500 JPY/g)).toHaveLength(1);
  expect(h.count('alert_deliveries')).toBe(2);
  expect(h.count('alert_deliveries', 'sent_at>' + (+h.d.now() - 7 * day))).toBe(0);
});

it('rolls back the reservation, frozen message and pending set together on a failed claim', async () => {
  const h = setup();
  await h.subscribe();
  const finding = await offer(h, 5000);
  const before = h.count('email_budget');
  h.d.db.exec(`CREATE TEMP TRIGGER abort_claim BEFORE UPDATE OF status ON alert_queue
    WHEN NEW.status='sending' BEGIN SELECT RAISE(ABORT, 'claim interrupted'); END`);
  await expect(h.flush()).rejects.toThrow('claim interrupted');
  expect(h.count('email_budget')).toBe(before);
  expect(h.count('alert_queue', "status='queued' AND message_ciphertext IS NULL AND attempts=0")).toBe(1);
  expect(one(h.d, 'SELECT finding_id FROM pending_products')).toEqual({ finding_id: finding });
  expect(stock(h.d.email.messages)).toHaveLength(0);
  h.d.db.exec('DROP TRIGGER abort_claim');
  await h.flush();
  expect(stock(h.d.email.messages)).toHaveLength(1);
  expect(h.count('pending_products')).toBe(0);
  expect(h.count('email_budget')).toBe(before + 1);
  expect(h.count('alert_deliveries')).toBe(1);
});

it('lists every current failure in admin and only the last day in the daily digest', async () => {
  const h = setup();
  await h.subscribe();
  const sub = one<{ id: string }>(h.d, 'SELECT id FROM subscribers')!.id;
  const t = +h.d.now();
  const insertJob = h.d.db.prepare(
    `INSERT INTO admin_jobs(id,kind,payload_json,status,created_at,due_at,failed_at) VALUES (?,?,?,?,?,?,?)`,
  );
  insertJob.run('old-job', 'telegram', '{"text":"old"}', 'failed', t - day - 1, t - day - 1, t - day - 1);
  insertJob.run('edge-job', 'telegram', '{"text":"edge"}', 'sent-unknown', t - day, t - day, t - day);
  insertJob.run('new-job', 'telegram', '{"text":"new"}', 'failed', t, t, t);
  const insertAlert = h.d.db.prepare(
    `INSERT INTO alert_queue(id,subscriber_id,kind,created_at,due_at,status,failed_at)
     VALUES (?,?,?,?,?,?,?)`,
  );
  insertAlert.run('old-alert', sub, 'alert', t - day - 1, t - day - 1, 'failed', t - day - 1);
  insertAlert.run('new-alert', sub, 'alert', t, t, 'failed', t);
  await h.job('daily_digest');
  const payload = one<{ payload_json: string }>(h.d, "SELECT payload_json FROM admin_jobs WHERE kind='Daily review'")!;
  const review = JSON.parse(JSON.parse(payload.payload_json).text) as { failures: { id: string }[] };
  const failures = review.failures.map((f) => f.id).sort();
  expect(failures).toEqual(['edge-job', 'new-alert', 'new-job']);
  const dash = await adminDashboard(h.d, { subject: 'phill', email: h.d.config.adminEmail });
  const current = ['edge-job', 'new-alert', 'new-job', 'old-alert', 'old-job'];
  expect(failureIds(dash.failures)).toEqual(current);
  expect(failureIds(dash.review.failures)).toEqual(current);
});

it('retries a definitive Telegram rejection and then stops', async () => {
  const h = setup();
  await h.subscribe();
  let calls = 0;
  const http: HttpClient = async () => {
    calls++;
    return new Response(JSON.stringify({ ok: false }), { status: 400 });
  };
  const deps: CoreDependencies = h.d;
  deps.telegram = new Telegram('123456:' + 'T'.repeat(35), '-100', http, async () => {});
  await h.make().submit();
  await h.flush();
  expect(calls).toBe(4);
  expect(h.count('admin_jobs', "kind='telegram' AND status='failed'")).toBe(1);
  await h.flush();
  expect(calls).toBe(4);
});
