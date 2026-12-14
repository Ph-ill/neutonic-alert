import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { load } from 'cheerio/slim';
import { amazon, rakuten, yahoo, sample, check, setup, key } from './support.js';
import { verifyContent, compareTitles, inStockRules } from '../../src/core/rules.js';
import { parseYahoo } from '../../src/core/parsers/yahoo.js';
import { parseAmazon } from '../../src/core/parsers/amazon.js';
import { parseRakuten } from '../../src/core/parsers/rakuten.js';
import { identity, norm } from '../../src/core/parsers/common.js';
import { acceptReport } from '../../src/core/bot.js';
import { day, hour } from '../../src/core/shared.js';
import { state } from '../../src/core/findings.js';
import type { Retailer } from '../../src/core/contracts.js';
const raw = (name: string) =>
  new TextDecoder(name.startsWith('rakuten_') ? 'euc-jp' : 'utf8').decode(
    readFileSync('test/fixtures/' + name + '.html'),
  );
function fixture(r: Retailer, name: string) {
  const s = sample(r);
  s.html = raw(name);
  s.page.final_url = load(s.html)('link[rel=canonical]').attr('href') ?? '';
  return s;
}
const soft = () => fixture(yahoo, 'yahoo_softdrink_4897036690017');
const gone = () => {
  const s = sample(amazon, { outcome: 'delisted', http_status: 404 });
  s.html = s.html.split('<html')[0] + '<html>ページが見つかりません</html>';
  return s;
};
it('req 6 text embedded disagreement', async () => {
  for (const [a, b] of [
    ['5000', '4000'],
    ['InStock', 'OutOfStock'],
    ['>Shop<', '>Other<'],
  ] as const)
    expect(check(yahoo, a, b).verified).toBe(false);
});
it('req 6 Rakuten bundle price', async () => {
  const v = check(
    rakuten,
    '￥5,000',
    '<span class="lossleader_price">5,521円</span>￥5,000<span id="rnkInShopPrice1">900円</span>',
  );
  expect(v.verified).toBe(true);
  expect(v.parsed?.displayedPriceJpy).toBe(5000);
});
it('req 6 Rakuten keyword span', async () => {
  expect(
    check(
      rakuten,
      '>Neutonic ピーチ 12缶</span>',
      '>Other</span><span class="normal_reserve_catch_copy">Neutonic</span>',
    ).verified,
  ).toBe(false);
});
it('req 6 Rakuten signal conflicts', async () => {
  expect(check(rakuten, '250ml', '在庫切れ').failedRules).toContain('availability');
});
it('req 6 Rakuten disabled cart', async () => {
  expect(check(rakuten, '<button>', '<button disabled>').failedRules).toContain('availability conflict');
  expect(check(rakuten, '<button>カートに入れる</button>', '').parsed?.buyable).toBe(true);
});
it('req 6 Rakuten empty rendered price', async () => {
  for (const name of ['rakuten_soukaidrink_4560292291297_', 'rakuten_redbull-shop_rb235052-24_']) {
    const p = parseRakuten(fixture(rakuten, name));
    expect(p.displayedPriceJpy).toBeNull();
    expect(p.embeddedPriceJpy).toBeGreaterThan(0);
    expect(p.title).toBe(p.embeddedTitle);
    expect(inStockRules(p, rakuten).verified).toBe(false);
  }
});
it('req 6 Amazon chrome cart text', async () => {
  expect(check(amazon, 'add-to-cart-button', 'chrome').verified).toBe(false);
});
it('req 6 Amazon empty availability', async () => {
  for (const tag of [
    '<script>在庫あり</script>',
    '<span hidden>在庫あり</span>',
    '<div id="all-offers-display">在庫あり</div>',
  ])
    expect(check(amazon, '在庫あり', tag).parsed?.buyable).toBe(false);
});
it('req 6 Amazon missing featured seller', async () => {
  expect(check(amazon, 'sellerProfileTriggerId', 'unknown').verified).toBe(false);
});
it('req 6 review banner negatives', async () => {
  expect(check(yahoo, '</html>', '<div>review 在庫切れ</div></html>').verified).toBe(true);
  expect(check(rakuten, '250ml', '<img alt="予約限定">250ml').verified).toBe(true);
});
it('req 6 translated Yahoo', async () => {
  for (const s of ['注文履歴', 'お気に入り', 'カート ', '利用規約', 'プライバシーポリシー'])
    expect(check(yahoo, s, 'translated').parsed?.japanese).toBe(false);
});
it('req 6 Amazon US location', async () => {
  const s = sample();
  s.html = s.html.split('<html')[0] + raw('amazon_B0GC7DPQYF');
  expect(parseAmazon(s).japanDelivery).toBe(false);
  expect(verifyContent(s).outcome).toBe('error');
});
it('req 6 Amazon missing widget', async () => {
  for (const x of ['glow-ingress-line1', 'glow-ingress-line2', 'JPY', 'currencyOfPreference'])
    expect(check(amazon, x, '').outcome).toBe('error');
});
it('req 6 Amazon unrecognized location', async () => {
  for (const x of ['日本', '東京', 'アメリカ合衆国', ''])
    expect(check(amazon, '100-0001', x).outcome).toBe('error');
});
it('req 6 Amazon quick-view sellers', async () => {
  expect(
    check(
      amazon,
      '</html>',
      '<section>おすすめ出品はありません</section><div id="all-offers-display">在庫切れ</div></html>',
    ).verified,
  ).toBe(true);
});
it('req 6 Amazon price container recorded', async () => {
  for (const id of ['corePrice_desktop', 'corePrice_feature_div', 'corePriceDisplay_desktop_feature_div'])
    expect(check(amazon, 'corePrice_desktop', id).verified).toBe(true);
  expect(check(amazon, 'corePrice_desktop', 'unknown').verified).toBe(false);
});
it('req 6 both Yahoo fixtures verify', async () => {
  for (const s of [soft(), fixture(yahoo, 'yahoo_sakemakino_monster-355-1')]) {
    const p = parseYahoo(s);
    expect(norm(p.title)).toBe(norm(p.embeddedTitle!));
    expect(p.japanese).toBe(true);
    expect(p.buyable).toBe(true);
    expect(p.displayedPriceJpy).toBe(p.embeddedPriceJpy);
    expect(p.failedRules).toEqual([]);
    expect(inStockRules(p, yahoo).failedRules).toContain('brand');
  }
});
it('req 6 Yahoo div versus p', async () => {
  const s = soft(),
    $ = load(s.html);
  const p = $('p[class^=styles_name__]');
  expect(parseYahoo(s).title).toBe(p.text());
  expect(p.parent().text()).not.toBe(p.text());
});
it('req 6 title mismatch', async () => {
  expect(compareTitles('ニュートニック', 'ニュートニック ピーチ 12缶')).toBe(false);
});
it('req 10, 31 capture comment mismatch', async () => {
  for (const s of ['final_url', 'captured_at']) expect(check(amazon, s, 'wrong').failedRules).toContain('capture');
});
it('req 6 Yahoo variant unavailable', async () => {
  const s = soft();
  expect(s.html).toContain('4897036694428-2c');
  expect(parseYahoo(s).buyable).toBe(true);
});
it('req 6 uppercase brand', async () => {
  expect(check(yahoo, 'Neutonic', 'NEUTONIC').verified).toBe(true);
});
it('req 7 store landing page', async () => {
  for (const name of ['yahoo_store_root', 'yahoo_kaminidoramawo-ys_a4c4a4eba4'])
    expect(verifyContent(fixture(yahoo, name)).outcome).toBe('error');
});
it('req 7 not_found soft 404', async () => {
  expect(check(amazon, 'productTitle', 'missing').outcome).toBe('not_found');
});
it('req 10 verified delisted 404', async () => {
  const s = gone();
  expect(verifyContent(s).verified).toBe(true);
  s.html = s.html.replace('ページが見つかりません', 'ok');
  expect(verifyContent(s).verified).toBe(false);
});
it('req 10 delisted reset restock', async () => {
  const { make, d, count } = setup();
  await make().submit();
  await make(gone()).submit();
  expect(state(d, key).inStock).toBe(true);
  await make(gone()).submit();
  expect(state(d, key).inStock).toBe(false);
  await make().submit();
  await make().submit();
  expect(count('admin_jobs', "kind='telegram'")).toBe(2);
});
it('req 10 stale unverified gone to restock', async () => {
  const { make, d, subscribe, job, count } = setup();
  await make().submit();
  for (let i = 0; i < 7; i++) {
    const s = gone();
    s.html = s.html.replace('ページが見つかりません', '?');
    await make(s).submit();
  }
  expect(state(d, key).stale).toBe(true);
  await make(gone()).submit();
  await make(gone()).submit();
  expect(state(d, key).stale).toBe(false);
  await make().submit();
  await subscribe();
  await job('new_subscriber_alerts');
  expect(count('alert_queue', "kind='new_subscriber'")).toBe(1);
});
it('req 6 Rakuten reservation text', async () => {
  expect(check(rakuten, '250ml', '予約').outcome).toBe('not_in_stock');
});
it('req 6 Amazon no featured offer', async () => {
  for (const msg of ['おすすめ出品はありません', 'No featured offers available']) {
    const s = sample(amazon, { outcome: 'not_in_stock', evidence_availability: msg });
    s.html = s.html.replace('id="availability">在庫あり', 'id="buybox">その他の出品者 ' + msg);
    expect(verifyContent(s)).toMatchObject({ verified: true, outcome: 'not_in_stock' });
  }
});
it('req 31 non UTF-8 snapshot', async () => {
  for (const raw of [Buffer.from([255]), Buffer.from('<meta charset="Shift_JIS">')]) {
    const { d, make, count } = setup();
    const x = make();
    await acceptReport(d, x.report);
    await expect(x.upload(raw)).rejects.toMatchObject({ statusCode: 400 });
    expect(count('findings', "failed_rules_json LIKE '%encoding%'")).toBe(1);
  }
});
it('req 6 Yahoo first upcart', async () => {
  expect(check(yahoo, '<html>', '<html><div id="upcart">在庫切れ</div>').verified).toBe(true);
});
it('req 8 furusato fixture', async () => {
  expect(verifyContent(fixture(yahoo, 'yahoo_y-furusato_1230065')).verified).toBe(false);
  expect(identity(yahoo, 'https://furusato.shopping.yahoo.co.jp/shop/drink.html')).toBeNull();
});
it('req 9 blocked search day', async () => {
  const { make, d, job, count } = setup();
  await make(sample(), 'blocked').submit();
  expect(state(d, key).inStock).toBe(false);
  await job('daily_digest');
  expect(count('admin_jobs', "payload_json LIKE '%blocked%'")).toBe(1);
});
it('req 7, 8 bad host or URL', async () => {
  const { make, d } = setup();
  const x = make();
  x.s.page.final_url = 'https://amazon.com/dp/B0GC7DPQYF';
  await expect(acceptReport(d, x.report)).rejects.toMatchObject({ statusCode: 400 });
});
it('req 31 stale capture', async () => {
  const { make, d } = setup();
  for (const date of [
    '2026-12-14T00:00:00',
    new Date(+d.now() - 2 * hour - 1).toISOString(),
    new Date(+d.now() + 1).toISOString(),
  ]) {
    const x = make();
    x.s.page.captured_at = date;
    await expect(acceptReport(d, x.report)).rejects.toMatchObject({ statusCode: 400 });
  }
});
it('req 9 known product missing', async () => {
  const { make, d, count } = setup();
  await make().submit();
  const x = make();
  x.report.retailers[0]!.pages = [];
  await acceptReport(d, x.report);
  expect(state(d, key).staleStreak).toBe(1);
  expect(count('findings', "outcome='error'")).toBe(1);
});
it('req 6 Japanese joined pack token', async () => {
  expect(compareTitles('ニュートニックバラエティパック12缶', 'ニュートニックバラエティパック12缶')).toBe(true);
});
it('req 6 Japanese look alike', async () => {
  for (const name of ['Neutonic風', 'ニュートニック風'])
    expect(check(yahoo, 'Neutonic', name).failedRules).toContain('look-alike');
});
it('req 6 compatible title', async () => {
  expect(check(yahoo, 'Neutonic', 'compatible with Neutonic').failedRules).toContain('look-alike');
  expect(check(yahoo, 'Neutonic', 'compatible with Neutonic').verified).toBe(false);
});
it('req 11 evidence only in rail', async () => {
  expect(
    check(amazon, '</html>', '<aside>24缶 Mixed</aside></html>', {
      pack_count: 24,
      evidence_pack: '24缶',
      evidence_flavors: 'Mixed',
      flavors: ['Mixed'],
    }).parsed,
  ).toMatchObject({ packCount: null, flavors: [] });
});
it('req 6 seller mismatch', async () => {
  expect(check(yahoo, '', '', { seller: 'Other' }).failedRules).toContain('seller evidence');
});
it('req 6 product id mismatch', async () => {
  expect(check(amazon, '', '', { product_id: 'B000000000' }).verified).toBe(false);
  expect(check(yahoo, '"srid":"drink"', '"srid":"other"').verified).toBe(false);
});
it('req 6 missing block', async () => {
  for (const block of ['productTitle', 'productOverview_feature_div', 'sellerProfileTriggerId', 'availability'])
    expect(check(amazon, block, 'unknown').verified).toBe(false);
});
it('req 7 search only listing', async () => {
  for (const name of ['yahoo_search', 'yahoo_search2', 'rakuten_search']) {
    const s = sample(name.startsWith('y') ? yahoo : rakuten);
    s.html = s.html.split('<html')[0] + raw(name);
    expect(verifyContent(s).verified).toBe(false);
  }
});
it('req 10 price range', async () => {
  expect(check(amazon, '￥5,000', '￥5,000〜￥6,000<span class="coupon">￥50</span>').verified).toBe(true);
  expect(check(amazon, '', '', { price_jpy: 500 }).verified).toBe(false);
});
it('req 6 reservation', async () => {
  expect(check(yahoo, '"isPreOrder":false', '"isPreOrder":true').outcome).toBe('not_in_stock');
});
it('req 6 used', async () => {
  expect(check(yahoo, '"isUsed":false', '"isUsed":true').outcome).toBe('not_in_stock');
});
it('req 7 redirects', async () => {
  for (const path of ['/', '/search', '/dp/B000000000'])
    expect(check(amazon, '', '', { final_url: 'https://amazon.co.jp' + path }).failedRules).toContain('redirect');
});
it('req 11 null pack count', async () => {
  expect(check(amazon, '', '', { pack_count: null }).parsed?.packCount).toBeNull();
});
it('req 10, 31 blank old snapshot', async () => {
  expect(verifyContent({ ...sample(), html: '' }).verified).toBe(false);
  const { d, make, advance } = setup();
  const x = make();
  advance(day);
  await expect(acceptReport(d, x.report)).rejects.toMatchObject({ statusCode: 400 });
});
it('req 6 non Japanese chrome', async () => {
  expect(check(amazon, 'ja-jp', 'en-US').verified).toBe(false);
});
it('req 6 non yen price', async () => {
  expect(check(rakuten, '￥5,000', '5000').verified).toBe(false);
  expect(check(yahoo, 'JPY', 'USD').verified).toBe(false);
});
it('req 6 Amazon brand as seller', async () => {
  expect(check(amazon, 'sellerProfileTriggerId', 'bylineInfo').parsed?.seller).toBe('');
});
it.todo('req 6, 9 rendered dry run matrix');
it('requires whole price and pack tokens and a selling merchant', () => {
  expect(check(amazon, '￥5,000', '￥5,000.95').verified).toBe(false);
  expect(check(amazon, '', '', { pack_count: 2, evidence_pack: '2缶' }).parsed?.packCount).toBeNull();
  expect(check(amazon, '</html>', '<div id="merchant-info">販売元 Other</div></html>').failedRules).toContain(
    'seller conflict',
  );
});
