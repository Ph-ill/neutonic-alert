import type { ParsedProduct, Retailer, SnapshotInput, Verification } from './contracts.js';
import { parseYahoo } from './parsers/yahoo.js';
import { parseAmazon } from './parsers/amazon.js';
import { parseRakuten } from './parsers/rakuten.js';
import { documentFor, identity, norm, price } from './parsers/common.js';
export const productKey = (r: Retailer, id: string) => r + ':' + id;
const brand = (s: string) =>
  /(?:^|[^a-z0-9])neutonic(?![a-z0-9])|(?:^|[^ァ-ヿa-z])ニュートニック(?=$|[^ァ-ヿa-z]|バラエティパック|パック|ピーチ|マンゴー|オレンジ|ベリー|ミックス|トロピカル|レモン)/.test(
    norm(s),
  );
const strip = (s: string) =>
  norm(s)
    .replace(/【[^】]*】|〔[^〕]*〕|\[[^\]]*\]|\\[^/]*\//g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
export function compareTitles(a: string, b: string) {
  const [short = '', long = ''] = [strip(a), strip(b)].sort((a, b) => a.length - b.length);
  return brand(short) && short.length >= long.length * 0.6 && long.includes(short);
}
export function inStockRules(p: ParsedProduct, r: Retailer): Verification {
  const failedRules = [...p.failedRules];
  const seller = norm(p.seller ?? '');
  const official =
    !!seller &&
    norm(p.sellerBlock ?? '').includes(seller) &&
    (r === 'amazon.co.jp' ? seller === 'amazon.co.jp' : /^neutonic/.test(seller));
  const titles = [p.title, ...(p.embeddedTitle ? [p.embeddedTitle] : [])];
  if (!p.title || titles.some((x) => !brand(x) && !brand(p.brand ?? ''))) failedRules.push('brand');
  if (!official && titles.some((x) => /風|互換|対応|-style|inspired|similar to|compatible/.test(norm(x))))
    failedRules.push('look-alike');
  if (r !== 'amazon.co.jp' && (!p.embeddedTitle || !compareTitles(p.title, p.embeddedTitle)))
    failedRules.push('title disagreement');
  if (!p.japanese || !p.japanDelivery) failedRules.push('language or delivery');
  const own = norm([...titles, p.offerBlock, p.detailBlock].join(' '));
  const excluded = /予約|pre[- ]?order|中古|\bused\b/.test(own);
  const negative = p.unavailable || excluded || /currently unavailable|在庫切れ|入荷待ち|売り切れ/.test(own);
  const positive = p.buyable && !excluded;
  if (positive === negative) failedRules.push('availability');
  if (!p.offerBlock?.trim() || !p.titleBlock) failedRules.push('required blocks');
  if (positive) {
    if (!p.seller || !p.sellerBlock || !p.detailBlock) failedRules.push('seller or detail');
    if (!p.displayedPriceJpy || (r !== 'amazon.co.jp' && p.displayedPriceJpy !== p.embeddedPriceJpy))
      failedRules.push('price');
  }
  return {
    verified: !failedRules.length,
    outcome: !p.japanDelivery ? 'error' : negative ? 'not_in_stock' : positive ? 'in_stock' : 'error',
    failedRules,
    parsed: p,
  };
}
export function verifyContent(input: SnapshotInput): Verification {
  const { html, retailer: r, page: q } = input;
  const bad = (rule: string): Verification => ({
    verified: false,
    outcome: 'error',
    failedRules: [rule],
    parsed: null,
  });
  const id = identity(r, q.final_url);
  if (!id || identity(r, q.requested_url) !== id) return bad('redirect');
  const expected = id;
  if (expected !== q.product_id) return bad('product id');
  if (
    !html.trimStart().startsWith(`<!-- neutonic-capture final_url=${q.final_url} captured_at=${q.captured_at} -->`)
  )
    return bad('capture');
  if (!/<(?:html|body|div|p|span)\b/i.test(html)) return bad('blank');
  try {
    if (q.outcome === 'delisted') {
      const { clean, $ } = documentFor(input);
      clean();
      const text = $.root().text();
      if (
        !text.includes('取り扱いできません') &&
        (![404, 410].includes(q.http_status) || !/ページが見つかりません|お探しのページ/.test(text))
      )
        return bad('delisted marker');
      return { verified: true, outcome: 'delisted', parsed: null, failedRules: [] };
    }
    if (q.http_status !== 200) return bad('status');
    const p = { 'amazon.co.jp': parseAmazon, 'rakuten.co.jp': parseRakuten, 'shopping.yahoo.co.jp': parseYahoo }[
      r
    ](input);
    if (!p.japanDelivery) return bad('delivery');
    if (!p.title && !p.unavailable && !/在庫切れ|売り切れ|取り扱いできません/.test(p.offerBlock ?? ''))
      return { ...bad('missing title'), outcome: 'not_found' };
    const v = inStockRules(p, r),
      errors = v.failedRules;
    if (v.outcome !== q.outcome) errors.push('outcome');
    const has = (block: string | null, s: string) => !!norm(s) && norm(block ?? '').includes(norm(s));
    if (!has(p.title, q.evidence_title) || norm(q.title) !== norm(p.title)) errors.push('title evidence');
    if (
      !has(p.offerBlock, q.evidence_availability) &&
      !(v.outcome === 'not_in_stock' && has(p.title + ' ' + p.detailBlock, q.evidence_availability))
    )
      errors.push('availability evidence');
    if (v.outcome === 'in_stock') {
      if (/予約|pre[- ]?order|中古|\bused\b/.test(norm(q.condition_text + ' ' + q.availability_text)))
        errors.push('condition conflict');
      if (!has(p.sellerBlock, q.seller) || norm(p.seller ?? '') !== norm(q.seller)) errors.push('seller evidence');
      if (
        q.price_jpy !== p.displayedPriceJpy ||
        price(q.evidence_price) !== p.displayedPriceJpy ||
        !has(p.offerBlock, q.evidence_price)
      )
        errors.push('price evidence');
    }
    const own = (s: string) => has(p.title, s) || has(p.detailBlock, s);
    if (
      q.pack_count &&
      own(q.evidence_pack) &&
      new RegExp('(?:^|\\D)' + q.pack_count + '\\s*(缶|本|個|パック)').test(norm(q.evidence_pack)) &&
      [p.title, p.detailBlock ?? ''].some((block) =>
        new RegExp('(?:^|\\D)' + q.pack_count + '\\s*(缶|本|個|パック)').test(norm(block)),
      )
    )
      {
        p.packCount = q.pack_count;
        p.packUnit = norm(q.evidence_pack).match(new RegExp('(?:^|\\D)' + q.pack_count + '\\s*(缶|本|個|パック)'))![1];
      }
    if (own(q.evidence_flavors)) p.flavors = q.flavors.filter((f) => has(q.evidence_flavors, f));
    p.canMl = q.can_ml;
    v.verified = !errors.length;
    return v;
  } catch {
    return bad('malformed markup');
  }
}
