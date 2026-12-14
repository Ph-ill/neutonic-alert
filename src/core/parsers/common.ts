import { load } from 'cheerio/slim';
import type { ParsedProduct, Retailer, SnapshotInput } from '../contracts.js';
export const norm = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase().replace(/,/g, '');
export const hosts = {
  'amazon.co.jp': ['amazon.co.jp', 'www.amazon.co.jp'],
  'rakuten.co.jp': ['item.rakuten.co.jp', 'rakuten.co.jp', 'www.rakuten.co.jp', 'search.rakuten.co.jp'],
  'shopping.yahoo.co.jp': ['store.shopping.yahoo.co.jp', 'shopping.yahoo.co.jp'],
};
export function allowed(r: Retailer, url: string) {
  try {
    const u = new URL(url);
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.port &&
      hosts[r].includes(u.hostname) &&
      !/[\s\\<>"\p{Cc}]/u.test(url)
    );
  } catch {
    return false;
  }
}
export function identity(r: Retailer, url: string) {
  if (!allowed(r, url)) return null;
  const { pathname: p, hostname: h } = new URL(url);
  if (r === 'amazon.co.jp') return p.match(/^\/(?:[^/]+\/)?(?:dp|gp\/product)\/([A-Z0-9]{10})\/?$/)?.[1] ?? null;
  if (r === 'rakuten.co.jp' && h === 'item.rakuten.co.jp') return p.match(/^\/([\w-]+\/[\w.-]+)\/?$/)?.[1] ?? null;
  if (r === 'shopping.yahoo.co.jp' && h === 'store.shopping.yahoo.co.jp')
    return p.match(/^\/([\w-]+\/[\w.-]+)\.html$/)?.[1] ?? null;
  return null;
}
export function price(text: string) {
  const m = norm(text).match(/(?:¥\s*(\d+)(?![\d.])|(?<![\d.])(\d+)\s*円)(?:\s*[-~〜–]\s*¥?\s*(\d+)(?![\d.]))?/);
  if (!m) return null;
  const n = Number(m[1] ?? m[2]);
  return Math.min(n, Number(m[3] ?? n)) || null;
}
export function documentFor(input: SnapshotInput) {
  const $ = load(input.html);
  const json = <T>(sel: string): Partial<T> => {
    try {
      return JSON.parse($(sel).first().text()) ?? {};
    } catch {
      return {};
    }
  };
  const text = (sel: string) =>
    $(sel)
      .map((_, e) => $(e).text().trim())
      .get()
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  const visible = () =>
    $(
      'script,style,noscript,template,[hidden],[aria-hidden=true],input[type=hidden],#all-offers-display,.a-carousel-container,[class*=quick-view],[class*=recommend],[class*=subscriptionPurchase],.aok-hidden,.a-hidden,[class*=lossleader_price],[id^=rnkInShopPrice],[class*=coupon],[class*=points],del,s',
    ).remove();
  const clean = () => {
    visible();
    $('[style]').each((_, e) => {
      if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test($(e).attr('style') ?? '')) $(e).remove();
    });
  };
  const canonical = $('link[rel=canonical]').attr('href') ?? input.page.final_url;
  const p: ParsedProduct = {
    title: '',
    embeddedTitle: null,
    brand: null,
    seller: null,
    productId: identity(input.retailer, canonical),
    displayedPriceJpy: null,
    embeddedPriceJpy: null,
    flavors: [],
    packCount: null,
    canMl: null,
    buyable: false,
    unavailable: false,
    japanese: /^ja/i.test($('html').attr('lang') ?? ''),
    japanDelivery: true,
    titleBlock: null,
    offerBlock: null,
    detailBlock: null,
    sellerBlock: null,
    failedRules: [],
  };
  if (p.productId !== identity(input.retailer, input.page.final_url)) p.failedRules.push('canonical URL');
  function signals(values: (boolean | undefined)[]) {
    p.buyable = values.every((x) => x === true);
    p.unavailable = values.includes(false);
    if (p.unavailable && values.includes(true)) p.failedRules.push('availability conflict');
  }
  return { $, json, text, clean, p, signals };
}
export function availability(s?: string) {
  return /(?:^|\/)InStock$/.test(s ?? '')
    ? true
    : /(?:^|\/)(?:OutOfStock|SoldOut)$/.test(s ?? '')
      ? false
      : undefined;
}
export const enabled = ':not([disabled]):not([aria-disabled=true]):not(.disabled)';
export const cart = /カートに入れる|買い物かごに入れる|在庫あり/;
