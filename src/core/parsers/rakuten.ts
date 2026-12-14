import type { SnapshotInput } from '../contracts.js';
import { availability, cart, documentFor, enabled, price } from './common.js';
interface Sku {
  title: string;
  attributes?: { title: string; value: string; unit?: string }[];
  unlimitedInventoryFlag: boolean;
  purchaseInfo?: {
    newPurchaseSku?: { quantity: number };
    purchaseBySellType?: { purchaseCondition: string; normalPurchase?: { price?: { minPrice: number } } };
  };
}
export function parseRakuten(input: SnapshotInput) {
  const { $, json, text, clean, p, signals } = documentFor(input);
  const data = json<{ newApi: { itemInfoSku: Sku }; shop: { shopName: string; shopUrl: string } }>(
    '#item-page-app-data',
  );
  const item = data.newApi?.itemInfoSku,
    info = item?.purchaseInfo,
    purchase = info?.purchaseBySellType;
  const attrs = item?.attributes ?? [];
  const meta = (field: string) => $('#offers meta[itemprop=' + field + ']').attr('content');
  clean();
  p.titleBlock = p.title = text('#item-name-area span.normal_reserve_item_name');
  p.embeddedTitle = item?.title ?? null;
  p.brand = attrs.find((a) => a.title === 'ブランド名')?.value ?? null;
  p.detailBlock = [text('.item_desc'), ...attrs.map((a) => a.value + (a.unit ?? ''))].join(' ').trim();
  p.seller = p.sellerBlock = data.shop?.shopName ?? null;
  if (data.shop?.shopUrl !== p.productId?.split('/')[0]) p.failedRules.push('shop');
  const rendered = text('[irc=ItemPriceNormalSubscription]'),
    area = '[irc=AddToCartPurchaseButtonFixed]';
  p.offerBlock = [rendered, text(area), text('[irc*=Inventory]')].join(' ');
  p.displayedPriceJpy = price(rendered);
  p.embeddedPriceJpy = purchase?.normalPurchase?.price?.minPrice ?? null;
  if (Number(meta('price')) !== p.embeddedPriceJpy || meta('priceCurrency') !== 'JPY')
    p.failedRules.push('offer metadata');
  const qty = info?.newPurchaseSku?.quantity,
    condition = purchase?.purchaseCondition;
  const values = [
    condition === undefined ? undefined : condition === 'enabled',
    item?.unlimitedInventoryFlag === true ? true : qty === undefined ? undefined : qty > 0,
    availability(meta('availability')),
  ];
  if (!$(area).length) p.failedRules.push('cart placeholder');
  if ($(area).children().length || text(area)) values.push(cart.test(text(area + ' button' + enabled)));
  signals(values);
  return p;
}
