import { createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { afterEach, expect } from 'vitest';
import { validEnv } from '../env.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { openDatabase } from '../../src/db/database.js';
import { FakeEmail, FakeTelegram, FakeTurnstile } from '../../src/adapters/fakes.js';
import type {
  BotReport,
  BotAuth,
  SnapshotInput,
  Retailer,
  ReportPage,
  ProductState,
} from '../../src/core/contracts.js';
import { acceptReport, sha, uploadSnapshot } from '../../src/core/bot.js';
import { productKey, verifyContent } from '../../src/core/rules.js';
import { runJob } from '../../src/core/scheduler.js';
import { one, site } from '../../src/core/shared.js';
export const amazon = 'amazon.co.jp',
  rakuten = 'rakuten.co.jp',
  yahoo = 'shopping.yahoo.co.jp',
  start = Date.parse('2026-12-14T00:00:00Z');
const ids = { [amazon]: 'B0GC7DPQYF', [rakuten]: 'shop/Drink', [yahoo]: 'shop/drink' };
const urls = {
  [amazon]: 'https://www.amazon.co.jp/dp/' + ids[amazon],
  [rakuten]: 'https://item.rakuten.co.jp/shop/Drink/',
  [yahoo]: 'https://store.shopping.yahoo.co.jp/shop/drink.html',
};
export const key = productKey(amazon, ids[amazon]);
export const empty: ProductState = {
  key,
  inStock: false,
  verifiedPriceJpy: null,
  flavors: [],
  canMl: null,
  goneStreak: 0,
  staleStreak: 0,
  unverifiedGoneStreak: 0,
  flagged: false,
  stale: false,
  suppressed: false,
  latestVerifiedInStockAt: null,
};
export function sample(r: Retailer = amazon, overrides: Partial<ReportPage> = {}, t = start): SnapshotInput {
  const title = 'Neutonic ピーチ 12缶',
    seller = r === amazon ? 'Amazon.co.jp' : 'Shop',
    url = urls[r],
    cart = r === amazon ? '在庫あり' : 'カートに入れる';
  const page: ReportPage = {
    requested_url: url,
    final_url: url,
    captured_at: new Date(t).toISOString(),
    product_id: ids[r],
    outcome: 'in_stock',
    http_status: 200,
    price_jpy: 5000,
    can_ml: 250,
    title,
    brand_text: 'Neutonic',
    availability_text: cart,
    condition_text: '新品',
    evidence_title: title,
    evidence_price: '￥5,000',
    evidence_availability: cart,
    evidence_pack: '12缶',
    evidence_flavors: 'ピーチ',
    seller,
    pack_count: 12,
    flavors: ['ピーチ'],
    snapshot_sha256: null,
    ...overrides,
  };
  const cap = `<!-- neutonic-capture final_url=${url} captured_at=${page.captured_at} -->`;
  const dom = {
    [amazon]: `<html lang="ja-jp"><span id="productTitle">${title}</span><a id="bylineInfo">Neutonic</a>
 <div id="availability">在庫あり</div><button id="add-to-cart-button">カートに入れる</button>
 <div id="glow-ingress-line1">お届け先</div><div id="glow-ingress-line2">100-0001</div><input type="hidden" id="currencyOfPreference" value="JPY">
 <div id="corePrice_desktop">￥5,000</div><div id="sellerProfileTriggerId">Amazon.co.jp</div><div id="productOverview_feature_div">250ml</div>`,
    [yahoo]: `<html><header class="PageFrame__header">カート お気に入り 注文履歴</header><footer class="PageFrame__footer">利用規約 プライバシーポリシー</footer>
 <div>promo<p class="styles_name__a">${title}</p></div><div id="strinfmj">Shop</div><div id="anchor-itemInfo">250ml</div>
 <div id="prcdsp">￥5,000</div><div id="upcart"><form name="addCart"><button data-cl-params="ext_act:item_cart">カートに入れる</button></form></div>
 <script id="__NEXT_DATA__">${JSON.stringify({ props: { pageProps: { seller: { name: seller, id: 'shop' }, item: { name: title, srid: 'drink', stock: { isAvailable: true }, applicablePrice: 5000, isUsed: false, isPreOrder: false } } } })}</script>
 <script id="item-json-ld">{"offers":{"availability":"InStock","price":5000,"priceCurrency":"JPY"}}</script>`,
    [rakuten]: `<html lang="ja"><div id="item-name-area"><span class="normal_reserve_item_name">${title}</span></div>
 <div id="offers"><meta itemprop="availability" content="InStock"><meta itemprop="price" content="5000"><meta itemprop="priceCurrency" content="JPY">
 <div irc="ItemPriceNormalSubscription">￥5,000</div><div irc="AddToCartPurchaseButtonFixed"><button>カートに入れる</button></div></div>
 <div class="item_desc">250ml</div><script id="item-page-app-data">${JSON.stringify({ shop: { shopName: 'Shop', shopUrl: 'shop' }, newApi: { itemInfoSku: { title, purchaseInfo: { newPurchaseSku: { quantity: 1 }, purchaseBySellType: { purchaseCondition: 'enabled', normalPurchase: { price: { minPrice: 5000 } } } } } } })}</script>`,
  };
  return { page, retailer: r, html: cap + dom[r] + '</html>' };
}
export function check(r: Retailer, from = '', to = '', page: Partial<ReportPage> = {}) {
  const s = sample(r, page);
  s.html = s.html.replaceAll(from, to);
  return verifyContent(s);
}
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
});
export function setup() {
  let t = start;
  const dir = mkdtempSync(tmpdir() + '/neutonic-');
  const d = {
    config: loadConfig({ ...validEnv(), CLOUDFLARED_IP: '127.0.0.1', SNAPSHOT_DIRECTORY: dir }),
    now: () => new Date(t),
    db: openDatabase(':memory:'),
    email: new FakeEmail(),
    telegram: new FakeTelegram(),
    turnstile: new FakeTurnstile(),
  };
  const app = buildApp(d);
  cleanup.push(async () => {
    await app.close();
    d.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const job = (j: Parameters<typeof runJob>[1]) => runJob(d, j);
  const flush = () => job('queue_retry');
  const signup = (contact = 'a@example.test', ip = '127.0.0.1') =>
    app.inject({
      method: 'POST',
      url: '/api/signup',
      headers: { 'cf-connecting-ip': ip },
      payload: { contact, turnstileToken: 'test' },
    });
  async function subscribe(contact = 'a@example.test', ip = '127.0.0.1') {
    expect((await signup(contact, ip)).statusCode).toBe(202);
    await flush();
    const msg = d.email.messages.findLast((x) => x.to === contact)!;
    const path = msg.text.split('\n')[1]!.replace(site, '');
    expect((await app.inject({ method: 'POST', url: path })).statusCode).toBe(200);
    return msg.unsubscribeUrl!.split('/').pop()!;
  }
  function make(s = sample(amazon, {}, t), status: 'ok' | 'blocked' | 'error' = 'ok') {
    s.page.snapshot_sha256 = sha(s.html);
    const report: BotReport = {
      checked_at: new Date(t).toISOString(),
      run_id: randomUUID(),
      retailers: [{ retailer: s.retailer, pages: [s.page], search_results: [], search_status: status }],
    };
    const upload = (raw: Buffer | string = s.html, type = 'text/html') =>
      uploadSnapshot(d, {
        key: productKey(s.retailer, s.page.product_id),
        runId: report.run_id,
        contentLength: undefined,
        stream: Readable.from([raw]),
        contentType: type,
      });
    const submit = async () => {
      await acceptReport(d, report);
      await upload();
      return one<{ id: string }>(d, 'SELECT id FROM findings WHERE run_id=?', report.run_id)!.id;
    };
    return { report, upload, submit, s };
  }
  function sign(path: string, rawBody = Buffer.alloc(0), method = 'POST', offset = 0): BotAuth {
    const timestamp = String((t + offset) / 1000),
      nonce = randomUUID();
    const signature = createHmac('sha256', d.config.botHmacSecret)
      .update([method, path, timestamp, nonce, sha(rawBody)].join('\n'))
      .digest('hex');
    return { timestamp, nonce, signature, method, path, rawBody, bearer: d.config.botBearerToken };
  }
  const count = (table: string, where = '1') =>
    (d.db.prepare('SELECT count(*) n FROM ' + table + ' WHERE ' + where).get() as { n: number }).n;
  return {
    d,
    app,
    job,
    flush,
    signup,
    subscribe,
    make,
    sign,
    count,
    advance: (ms: number) => {
      t += ms;
    },
  };
}
