import { Readable } from 'node:stream';
import { expect, it } from 'vitest';
import { setup, sample, yahoo } from './support.js';
import { acceptReport, botStatus, uploadSnapshot } from '../../src/core/bot.js';
import { adminAction } from '../../src/core/admin.js';
import { migrate } from '../../src/db/database.js';
import { one, run } from '../../src/core/shared.js';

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
it('Yahoo stores sharing an srid retain independent report, snapshot, admin and delivery identities', async () => {
  const h = setup();
  await h.subscribe();
  const a = h.make(yahooOffer('shop'));
  const b = h.make(yahooOffer('other', 6000));
  a.report.retailers[0]!.pages.push(b.s.page);
  await acceptReport(h.d, a.report);
  await a.upload();
  await uploadSnapshot(h.d, { key: yahoo + ':other/drink', runId: a.report.run_id,
    stream: Readable.from([b.s.html]), contentType: 'text/html' });
  await h.flush();
  expect(h.d.email.messages.slice(1).map(m => m.text)).toEqual([
    expect.stringContaining('https://store.shopping.yahoo.co.jp/shop/drink.html\nピーチ\n5000 JPY'),
    expect.stringContaining('https://store.shopping.yahoo.co.jp/other/drink.html\nピーチ\n6000 JPY'),
  ]);
  h.advance(1000);
  await h.make(yahooOffer('shop', 5500, +h.d.now())).submit();
  h.advance(1000);
  await h.make(yahooOffer('other', 6600, +h.d.now())).submit();
  expect(one(h.d, 'SELECT last_verified_price_jpy FROM product_state WHERE product_key=?', yahoo + ':shop/drink'))
    .toEqual({ last_verified_price_jpy: 5500 });
  expect(one(h.d, 'SELECT last_verified_price_jpy FROM product_state WHERE product_key=?', yahoo + ':other/drink'))
    .toEqual({ last_verified_price_jpy: 6600 });
  for (const store of ['shop', 'other']) await adminAction(h.d, { subject: 'admin', email: h.d.config.adminEmail }, {
    action: 'add_known_product', key: yahoo + ':' + store + '/drink', url: yahooOffer(store).page.final_url,
  });
  expect((await botStatus(h.d)).known_products.map(p => p.key)).toEqual([yahoo + ':other/drink', yahoo + ':shop/drink']);
});
it('migrates legacy Yahoo identities and references without losing snapshots or pending delivery', async () => {
  const h = setup();
  await h.subscribe();
  await h.make(yahooOffer('shop')).submit();
  h.d.db.transaction(() => {
    h.d.db.exec('PRAGMA defer_foreign_keys=ON');
    const old = yahoo + ':drink', current = yahoo + ':shop/drink';
    run(h.d, 'UPDATE products SET key=?,product_id=? WHERE key=?', old, 'drink', current);
    for (const table of ['findings', 'snapshots', 'product_state'])
      run(h.d, `UPDATE ${table} SET product_key=? WHERE product_key=?`, old, current);
    run(h.d, 'UPDATE known_products SET key=? WHERE key=?', old, current);
    run(h.d, "UPDATE findings SET page_json=json_set(page_json,'$.product_id','drink')");
    run(h.d, "DELETE FROM schema_migrations WHERE version='004_yahoo_identity.sql'");
  })();
  migrate(h.d.db);
  expect(h.d.db.pragma('foreign_key_check')).toEqual([]);
  expect(one(h.d, 'SELECT product_key FROM snapshots')).toEqual({ product_key: yahoo + ':shop/drink' });
  expect(one(h.d, "SELECT json_extract(page_json,'$.product_id') AS id FROM findings")).toEqual({ id: 'shop/drink' });
  await h.flush();
  expect(h.d.email.messages[1]!.text).toContain('/shop/drink.html');
  expect(h.count('alert_deliveries')).toBe(1);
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
