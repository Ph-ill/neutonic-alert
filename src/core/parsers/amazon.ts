import type { SnapshotInput } from '../contracts.js';
import { documentFor, enabled, price } from './common.js';
const destination =
  /(?:^|\D)\d{3}-\d{4}(?:$|\D)|北海道|東京都|京都府|大阪府|(?:青森|岩手|宮城|秋田|山形|福島|茨城|栃木|群馬|埼玉|千葉|神奈川|新潟|富山|石川|福井|山梨|長野|岐阜|静岡|愛知|三重|滋賀|兵庫|奈良|和歌山|鳥取|島根|岡山|広島|山口|徳島|香川|愛媛|高知|福岡|佐賀|長崎|熊本|大分|宮崎|鹿児島|沖縄)県/;
export function parseAmazon(input: SnapshotInput) {
  const { $, text, clean, p } = documentFor(input);
  const currency = $('#currencyOfPreference,[name=currencyOfPreference]').attr('value');
  clean();
  p.japanDelivery =
    text('#glow-ingress-line1').includes('お届け先') &&
    destination.test(text('#glow-ingress-line2')) &&
    currency === 'JPY';
  p.titleBlock = p.title = text('span#productTitle');
  p.brand = text('#bylineInfo');
  p.detailBlock = text('#detailBullets_feature_div,#productOverview_feature_div');
  p.sellerBlock = text('#merchantInfo,#sellerProfileTriggerId,#merchant-info,#offer-display-features');
  const profile = text('#sellerProfileTriggerId');
  const merchant = text('#merchantInfo,#merchant-info,#offer-display-features');
  const soldBy = merchant.match(/(?:販売元|sold by)\s*[:：]?\s*(.+?)(?=出荷元|ships from|$)/i)?.[1]?.trim();
  if (profile && soldBy && profile !== soldBy) p.failedRules.push('seller conflict');
  p.seller = profile || soldBy || (/^(?:出荷元|ships from)/i.test(merchant) ? '' : merchant);
  const stock = text('#availability'),
    box = text('#buybox,#desktop_buybox');
  const amount =
    ['#corePrice_desktop', '#corePrice_feature_div', '#corePriceDisplay_desktop_feature_div']
      .map(text)
      .find(Boolean) ?? '';
  p.displayedPriceJpy = price(amount);
  p.offerBlock = [amount, stock, text('#outOfStock'), box].join(' ');
  p.buyable =
    /在庫あり|残り.+点/.test(stock) &&
    !!$('button#add-to-cart-button' + enabled + ',input#add-to-cart-button' + enabled).length &&
    !!p.seller;
  p.unavailable =
    /おすすめ出品はありません|No featured offers available/i.test(box) ||
    /在庫切れ|Currently unavailable/i.test(stock + text('#outOfStock'));
  return p;
}
