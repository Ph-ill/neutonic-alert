import type { Decision, ProductState, Verification } from './contracts.js';
export { queueAlerts, sendQueuedEmail, sendQueuedTelegram, weeklyCap } from './delivery.js';
const flavors = (xs: string[]) =>
  [...new Set(xs.map((x) => x.normalize('NFKC').trim().toLowerCase()).filter(Boolean))].sort();
export function decideProduct(previous: ProductState, v: Verification, now: Date): Decision {
  const s = { ...previous };
  let alert: Decision['alert'] = null;
  const gone = ['not_in_stock', 'delisted'].includes(v.outcome);
  s.goneStreak = gone && v.verified ? s.goneStreak + 1 : 0;
  s.staleStreak = ['not_found', 'blocked', 'error'].includes(v.outcome) ? s.staleStreak + 1 : 0;
  s.unverifiedGoneStreak = gone && !v.verified ? s.unverifiedGoneStreak + 1 : 0;
  if (s.staleStreak >= 7 || s.unverifiedGoneStreak >= 7) s.stale = true;
  if (s.goneStreak >= 2) {
    s.inStock = false;
    s.stale = false;
  }
  const p = v.parsed;
  if (v.verified && v.outcome === 'in_stock' && p?.displayedPriceJpy) {
    const old = flavors(s.flavors),
      next = flavors(p.flavors);
    if (s.canMl && p.canMl && s.canMl !== p.canMl) s.flagged = true;
    if (!s.inStock) alert = 'restock';
    else if (s.verifiedPriceJpy && Math.abs(p.displayedPriceJpy - s.verifiedPriceJpy) * 20 >= s.verifiedPriceJpy)
      alert = 'price';
    else if (old.length && next.length && JSON.stringify(old) !== JSON.stringify(next)) alert = 'flavors';
    Object.assign(s, {
      inStock: true,
      stale: false,
      verifiedPriceJpy: p.displayedPriceJpy,
      flavors: p.flavors,
      canMl: p.canMl ?? s.canMl,
      latestVerifiedInStockAt: now,
    });
  }
  return { state: s, alert: s.suppressed || s.flagged ? null : alert, flagged: s.flagged };
}
