import { Readable } from 'node:stream';
import { expect, it } from 'vitest';
import { setup, sample, yahoo } from './support.js';
import { acceptReport, botStatus, uploadSnapshot } from '../../src/core/bot.js';
import { adminAction } from '../../src/core/admin.js';
import { openDatabase } from '../../src/db/database.js';
import { day, notify, one, run } from '../../src/core/shared.js';

function yahooOffer(store: string, price = 5000, t?: number) {
  const s = sample(yahoo, {}, t);
  s.page.product_id = store + '/drink';
  s.page.requested_url = s.page.final_url = s.page.final_url.replace('/shop/', '/' + store + '/');
  s.page.price_jpy = price;
  s.page.evidence_price = '￥' + price.toLocaleString('en-US');
  s.html = s.html.replaceAll('/shop/', '/' + store + '/').replace('"id":"shop"', '"id":"' + store + '"')
    .replaceAll('5000', String(price)).replace('￥5,000', s.page.evidence_price);
  return s;
}
it.each(['together', 'successive'])('Yahoo stores sharing an srid retain independent identities in %s reports', async mode => {
  const h = setup();
  await h.subscribe();
  const a = h.make(yahooOffer('shop'));
  const b = h.make(yahooOffer('other', 6000));
  if (mode === 'together') {
    a.report.retailers[0]!.pages.push(b.s.page);
    await acceptReport(h.d, a.report);
    await a.upload();
    await uploadSnapshot(h.d, { key: yahoo + ':other/drink', runId: a.report.run_id,
      contentLength: undefined, stream: Readable.from([b.s.html]), contentType: 'text/html' });
  } else {
    await a.submit();
    await b.submit();
  }
  await h.flush();
  expect(h.d.email.messages.slice(1)).toHaveLength(1);
  const text = h.d.email.messages[1]!.text;
  expect(text).toContain('https://store.shopping.yahoo.co.jp/shop/drink.html\nピーチ\n5000 JPY');
  expect(text).toContain('https://store.shopping.yahoo.co.jp/other/drink.html\nピーチ\n6000 JPY');
  h.advance(1000);
  await h.make(yahooOffer('shop', 5500, +h.d.now())).submit();
  h.advance(1000);
  await h.make(yahooOffer('other', 6600, +h.d.now())).submit();
  expect(one(h.d, 'SELECT in_stock,last_verified_price_jpy FROM product_state WHERE product_key=?', yahoo + ':shop/drink'))
    .toEqual({ in_stock: 1, last_verified_price_jpy: 5500 });
  expect(one(h.d, 'SELECT in_stock,last_verified_price_jpy FROM product_state WHERE product_key=?', yahoo + ':other/drink'))
    .toEqual({ in_stock: 1, last_verified_price_jpy: 6600 });
  for (const store of ['shop', 'other']) await adminAction(h.d, { subject: 'admin', email: h.d.config.adminEmail }, {
    action: 'add_known_product', key: yahoo + ':' + store + '/drink', url: yahooOffer(store).page.final_url,
  });
  expect((await botStatus(h.d)).known_products.map(p => p.key)).toEqual([yahoo + ':other/drink', yahoo + ':shop/drink']);
});
it.each([['12缶', 12, '12 cans'], ['6本', 6, '6 bottles'], ['2パック', 2, '2 packs'], ['3個', 3, '3 items'], ['', null, 'Pack size not listed']] as const)(
  'renders verified quantity %s in email and Telegram', async (evidence, count, expected) => {
    const h = setup();
    await h.subscribe();
    const s = sample();
    s.page.title = s.page.evidence_title = s.page.title.replace('12缶', evidence);
    s.page.evidence_pack = evidence;
    s.page.pack_count = count;
    s.html = s.html.replaceAll('12缶', evidence);
    await h.make(s).submit();
    await h.flush();
    expect(h.d.email.messages[1]!.text).toContain('\n' + expected + '\n');
    expect(h.d.telegram.messages).toEqual([expect.stringContaining('\n' + expected)]);
  },
);

it.each([false, true])('unchanged checks preserve one email and Telegram intent (failed first attempt: %s)', async (failFirst) => {
  const h = setup();
  await h.subscribe();
  run(h.d, 'UPDATE subscribers SET new_subscriber_alerted_at=?', +h.d.now());
  const intent = await h.make().submit();
  const attempts: { text: string; idempotencyKey: string }[] = [];
  const accepted = new Map<string, string>();
  h.d.email.send = async m => {
    attempts.push({ text: m.text, idempotencyKey: m.idempotencyKey });
    const prior = accepted.get(m.idempotencyKey);
    if (prior) {
      expect(m.text).toBe(prior);
      return 'replay-' + m.idempotencyKey;
    }
    accepted.set(m.idempotencyKey, m.text);
    h.d.email.messages.push(m);
    if (failFirst) throw Error('Accepted, response lost');
    return 'accepted-' + m.idempotencyKey;
  };
  if (failFirst) {
    h.d.telegram.result = { ok: false, reason: 'delivery_failed', attempts: 4 };
    await h.flush();
    h.d.telegram.result = { ok: true };
    // Operator recovery of a definitive rejection. The frozen text is sent again only because the provider rejected it.
    run(h.d, "UPDATE admin_jobs SET status='queued' WHERE kind='telegram'");
  }
  h.advance(60000);
  const newer = await h.make().submit();
  expect(newer).not.toBe(intent);
  await h.flush();
  await h.flush();
  expect(h.count('alert_deliveries')).toBe(1);
  expect(accepted.size).toBe(1);
  expect(h.d.email.messages.slice(1)).toHaveLength(1);
  const text = h.d.email.messages[1]!.text;
  expect(text).toContain('5000 JPY\n12 cans');
  expect(text).toContain('/' + (failFirst ? intent : newer));
  if (failFirst) expect(attempts[1]).toMatchObject({ text: attempts[0]!.text, idempotencyKey: attempts[0]!.idempotencyKey });
  expect(h.d.telegram.messages).toHaveLength(failFirst ? 2 : 1);
  expect(new Set(h.d.telegram.messages).size).toBe(1);
  expect(h.d.telegram.messages[0]).toContain('5000 JPY\n12 cans');
  expect(h.count('admin_jobs', "kind='telegram' AND status='sent'")).toBe(1);
});

it('shares a persistent quota across confirmations, alerts, digests, admin mail and retries over midnight', async () => {
  const h = setup();
  const databasePath = h.d.config.snapshotDirectory + '/budget.sqlite';
  h.d.db.close();
  h.d.db = openDatabase(databasePath);
  h.d.config.resendDailyLimit = 4;
  const accepted = new Map<string, { id: string; text: string }>();
  const windows = new Map<number, number>();
  let quotaRejections = 0;
  let loseResponse = false;
  h.d.email.send = async m => {
    const existing = accepted.get(m.idempotencyKey);
    if (existing) {
      expect(m.text).toBe(existing.text);
      return existing.id;
    }
    const window = Math.floor(+h.d.now() / day), used = windows.get(window) ?? 0;
    if (used >= h.d.config.resendDailyLimit) { quotaRejections++; throw Error('Quota exceeded'); }
    windows.set(window, used + 1);
    accepted.set(m.idempotencyKey, { id: 'accepted-' + accepted.size, text: m.text });
    h.d.email.messages.push(m);
    if (loseResponse) { loseResponse = false; throw Error('Accepted, response lost'); }
    return accepted.get(m.idempotencyKey)!.id;
  };
  await h.subscribe();
  async function price(n: number) {
    const s = sample(undefined, {}, +h.d.now());
    s.page.price_jpy = n;
    s.page.evidence_price = '￥' + n.toLocaleString('en-US');
    s.html = s.html.replace('￥5,000', s.page.evidence_price);
    await h.make(s).submit();
    await h.flush();
  }
  await price(5000);
  h.advance(1000);
  await price(5500);
  h.advance(1000);
  await price(6050);
  expect(h.count('alert_deliveries')).toBe(3);
  // The rolling cap will release at midnight, shortly after the fourth change.
  h.advance(7 * day - 30000 - 2000);
  h.d.config.resendDailyLimit = 2;
  await price(6655);
  expect(h.count('pending_products')).toBe(1);
  await h.signup('b@example.test');
  notify(h.d, 'Before midnight', 'Admin notice before midnight', 'before-midnight');
  await h.flush();
  await h.signup('c@example.test');
  notify(h.d, 'After capacity', 'Retain this admin notice', 'deferred-admin');
  await h.flush();
  expect(one(h.d, 'SELECT status,attempts,last_error_code,due_at FROM admin_jobs WHERE id=?', 'deferred-admin'))
    .toEqual({ status: 'queued', attempts: 0, last_error_code: 'provider_capacity', due_at: +h.d.now() + 30000 });
  expect(h.count('email_budget', 'window_start=' + (+h.d.now() - +h.d.now() % day))).toBe(2);
  h.d.db.close();
  h.d.db = openDatabase(databasePath);
  await h.flush();
  expect(h.count('email_budget', 'window_start=' + (+h.d.now() - +h.d.now() % day))).toBe(2);
  h.advance(30000);
  loseResponse = true; // The confirmation is accepted; retry must reuse its reservation.
  await h.flush();
  expect(h.count('alert_deliveries', "kind='digest'")).toBe(1);
  expect(h.d.email.messages.find(m => m.text.includes('6655 JPY'))!.text).toContain('ピーチ\n6655 JPY\n12 cans');
  expect(one(h.d, 'SELECT status,attempts FROM admin_jobs WHERE id=?', 'deferred-admin'))
    .toEqual({ status: 'queued', attempts: 0 });
  h.advance(60000);
  await h.flush();
  expect(h.count('alert_queue', "kind='confirmation' AND status='queued'")).toBe(0);
  h.advance(day);
  await h.flush();
  expect(one(h.d, 'SELECT status FROM admin_jobs WHERE id=?', 'deferred-admin')).toEqual({ status: 'sent' });
  expect(h.d.email.messages.filter(m => m.text === 'Retain this admin notice')).toHaveLength(1);
  expect(h.count('alert_queue', "status='failed'")).toBe(0);
  expect(quotaRejections).toBe(0);
  expect([...windows.values()]).toEqual([4, 2, 2, 1]);
});
