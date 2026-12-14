import type { SnapshotInput } from '../contracts.js';
import { availability, cart, documentFor, enabled, norm, price } from './common.js';
interface Props {
  seller?: { name: string; id: string };
  item?: {
    name: string;
    srid: string;
    applicablePrice: number;
    stock?: { isAvailable: boolean };
    isUsed: boolean;
    isPreOrder: boolean;
  };
}
export function parseYahoo(input: SnapshotInput) {
  const { $, json, text, clean, p, signals } = documentFor(input);
  const { seller, item } = json<{ props: { pageProps: Props } }>('#__NEXT_DATA__').props?.pageProps ?? {};
  const offer = json<{
    offers: { price: number; priceCurrency: string; availability: string; seller?: { name: string } };
  }>('#item-json-ld').offers;
  $('script,style,noscript').remove();
  if ($('html').attr('lang') === undefined) {
    const header = text('header.PageFrame__header,[class^=SearchHeader]'),
      footer = text('footer.PageFrame__footer');
    p.japanese =
      ['カート', 'お気に入り', '注文履歴'].every((x) => header.includes(x)) &&
      ['利用規約', 'プライバシーポリシー'].every((x) => footer.includes(x));
  }
  clean();
  p.titleBlock = p.title = text('p[class^=styles_name__]');
  p.embeddedTitle = item?.name ?? null;
  p.brand = text('#itm_ov');
  p.detailBlock = text('#anchor-itemInfo');
  p.sellerBlock = text('#strinfmj');
  p.seller = seller?.name ?? p.sellerBlock;
  if (!norm(p.sellerBlock).includes(norm(p.seller)) || (offer?.seller && offer.seller.name !== p.seller))
    p.failedRules.push('seller conflict');
  const [store, code] = p.productId?.split('/') ?? [];
  if (item?.srid !== code || (seller?.id && seller.id !== store)) p.failedRules.push('srid');
  const area = '[id=upcart]:has(form[name=addCart])';
  const button = area + ' button[data-cl-params*="ext_act:item_cart"]';
  p.offerBlock = text('#prcdsp') + ' ' + text(area);
  p.displayedPriceJpy = price(text('#prcdsp'));
  p.embeddedPriceJpy = item?.applicablePrice ?? null;
  if (!offer || Number(offer.price) !== p.embeddedPriceJpy || offer.priceCurrency !== 'JPY')
    p.failedRules.push('offer metadata');
  signals([
    item?.stock?.isAvailable,
    availability(offer?.availability),
    $(button).length ? cart.test(text(button + enabled)) : undefined,
  ]);
  if (item?.isPreOrder || item?.isUsed) {
    p.buyable = false;
    p.unavailable = true;
  }
  return p;
}
