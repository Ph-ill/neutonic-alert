import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { CoreDependencies as D, ProductState, ReportPage, Retailer, Verification } from './contracts.js';
import { day, now, notify, one, run } from './shared.js';
import { verifyContent } from './rules.js';
import { decideProduct, queueAlerts } from './decisions.js';
// Bump only the affected retailer in a selector fix.
export const selectorVersion: Record<Retailer, string> = {
  'amazon.co.jp': '1',
  'rakuten.co.jp': '1',
  'shopping.yahoo.co.jp': '1',
};
export interface Finding {
  id: string;
  run_id: string;
  product_key: string;
  retailer: Retailer;
  canonical_url: string;
  page_json: string;
  outcome: ReportPage['outcome'];
  decision: string;
  verification: string;
  expected_sha256: string | null;
  snapshot_deadline: number;
  expires_at: number;
  failed_rules_json: string;
  captured_at: number;
  search_status: string;
}
export const lookup = `SELECT f.*,p.retailer,p.canonical_url,r.search_status FROM findings f JOIN products p ON p.key=f.product_key LEFT JOIN retailer_runs r ON r.run_id=f.run_id AND r.retailer=p.retailer`;
export function current(d: D, f: Finding) {
  return !one(
    d,
    'SELECT 1 FROM findings WHERE product_key=? AND rowid>(SELECT rowid FROM findings WHERE id=?)',
    f.product_key,
    f.id,
  );
}
export function state(d: D, key: string): ProductState {
  const row = one<{
    in_stock: number;
    last_verified_price_jpy: number | null;
    flavors_json: string;
    can_ml: number | null;
    gone_streak: number;
    stale_streak: number;
    unverified_gone_streak: number;
    stale: number;
    flagged: number;
    suppressed: number;
    latest_verified_in_stock_at: number | null;
  }>(d, 'SELECT * FROM product_state JOIN products ON product_key=key WHERE key=?', key)!;
  return {
    key,
    inStock: !!row.in_stock,
    verifiedPriceJpy: row.last_verified_price_jpy,
    flavors: JSON.parse(row.flavors_json),
    canMl: row.can_ml,
    goneStreak: row.gone_streak,
    staleStreak: row.stale_streak,
    unverifiedGoneStreak: row.unverified_gone_streak,
    stale: !!row.stale,
    flagged: !!row.flagged,
    suppressed: !!row.suppressed,
    latestVerifiedInStockAt: row.latest_verified_in_stock_at ? new Date(row.latest_verified_in_stock_at) : null,
  };
}
function layout(d: D, r: Retailer, verified: boolean) {
  const t = now(d);
  run(
    d,
    'UPDATE retailer_state SET unverified_streak=CASE WHEN ? THEN 0 ELSE unverified_streak+1 END WHERE retailer=?',
    +verified,
    r,
  );
  run(d, 'UPDATE retailer_state SET layout_hold=1 WHERE retailer=? AND unverified_streak>=2', r);
  if (
    run(
      d,
      'UPDATE retailer_state SET last_layout_email_at=? WHERE retailer=? AND unverified_streak>=2 AND (last_layout_email_at IS NULL OR last_layout_email_at<=?)',
      t,
      r,
      t - 7 * day,
    )
  )
    notify(d, 'Layout change?', r);
}
export function assess(_d: D, f: Finding, html: string): Verification {
  const page: ReportPage = JSON.parse(f.page_json);
  const v = verifyContent({ html, page, retailer: f.retailer });
  if (f.canonical_url !== page.final_url && f.outcome === 'delisted') {
    v.verified = false;
    v.failedRules.push('key URL');
  }
  if (f.search_status !== 'ok') {
    v.verified = false;
    v.failedRules.push('search failed');
  }
  return v;
}
export function snapshot(d: D, id: string) {
  const file = one<{ path: string; sha256: string }>(
    d,
    'SELECT path,sha256 FROM snapshots WHERE finding_id=? AND pruned_at IS NULL',
    id,
  );
  if (!file) return null;
  const bytes = readFileSync(file.path);
  if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) return null;
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
export function finish(d: D, f: Finding, v: Verification, exempt = false) {
  if (!current(d, f)) return;
  const t = now(d),
    p = v.parsed;
  const ok = v.verified,
    decided = ok || exempt;
  run(
    d,
    `UPDATE findings SET verification=?,decision=?,failed_rules_json=?,decided_at=?,selector_version=?,evidence_json=?,held=0 WHERE id=?`,
    ok ? 'verified' : 'unverified',
    decided ? 'approved' : 'undecided',
    JSON.stringify(v.failedRules),
    decided ? t : null,
    selectorVersion[f.retailer],
    p ? JSON.stringify({ price: p.displayedPriceJpy, pack: p.packCount, packUnit: p.packUnit ?? null, flavors: p.flavors }) : null,
    f.id,
  );
  if (ok && f.decision !== 'expired')
    run(
      d,
      'UPDATE runs SET verified_pages=verified_pages+1,accepted_at=coalesce(accepted_at,?) WHERE id=?',
      t,
      f.run_id,
    );
  if (f.search_status && f.search_status !== 'ok') return;
  if (!exempt) layout(d, f.retailer, ok);
  const previous = state(d, f.product_key);
  if (ok && p?.canMl && previous.canMl && p.canMl !== previous.canMl)
    run(d, "UPDATE product_state SET suppression_reason='can_ml changed' WHERE product_key=?", f.product_key);
  const decision = decideProduct(
    previous,
    {
      ...v,
      outcome:
        ok || (v.outcome === 'error' && v.failedRules.includes('delivery')) || v.outcome === 'not_found'
          ? v.outcome
          : f.outcome,
    },
    new Date(f.captured_at),
  );
  const s = decision.state;
  run(
    d,
    `UPDATE product_state SET in_stock=?,last_verified_price_jpy=?,flavors_json=?,latest_verified_in_stock_at=?,latest_finding_id=CASE WHEN ? THEN ? WHEN ?>=2 THEN NULL ELSE latest_finding_id END,gone_streak=?,stale_streak=?,unverified_gone_streak=?,stale=?,flagged=? WHERE product_key=?`,
    +s.inStock,
    s.verifiedPriceJpy,
    JSON.stringify(s.flavors),
    s.latestVerifiedInStockAt?.getTime() ?? null,
    +(ok && v.outcome === 'in_stock'),
    f.id,
    s.goneStreak,
    s.goneStreak,
    s.staleStreak,
    s.unverifiedGoneStreak,
    +s.stale,
    +s.flagged,
    s.key,
  );
  run(d, 'UPDATE products SET can_ml=? WHERE key=?', s.canMl, s.key);
  if (decision.alert) queueAlerts(d, f.id, decision);
}
export function unverified(d: D, f: Finding, reason: string, exempt = false) {
  finish(d, f, { verified: false, parsed: null, outcome: f.outcome, failedRules: [reason] }, exempt);
}
