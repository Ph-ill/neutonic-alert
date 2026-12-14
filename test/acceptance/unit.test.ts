import { describe, it } from 'vitest';

// Run B enables these after implementing core logic. Expected behavior is the contract.
describe('unit acceptance from PLAN Testing', () => {
  // Expected: Turnstile runs first; email accepted, SMS off rejects phone with the specified message; when enabled +1/+81 accepted, local formats ask country code, abc invalid, other countries rejected.
  it.todo("req 1 signup classification");

  // Expected: Generate 128-bit unsubscribe tokens; AES-256-GCM authenticated encryption; HMAC lookups; confirm tokens single-use and hashed; GET never consumes; TTL starts on send.
  it.todo("req 25, 2, 13 tokens");

  // Expected: Five wrong SMS codes across resends in 24h invalidate the current code and block new codes until the contact window ends; SMS code expires at 15 min.
  it.todo("req 3 code attempts");

  // Expected: Standalone Latin case-insensitive or Japanese bounded token required; title look-alike markers rejected unless allowlisted seller is confirmed in snapshot; buyable/unavailable both or neither yields unverified.
  it.todo("req 6 brand and signal rules");

  // Expected: NFKC, whitespace and bracketed promo normalization; containment with shorter at least 60 percent and brand required; each original title passes brand/look-alike rules independently.
  it.todo("req 6, 10 title comparison");

  // Expected: Require location widget, お届け先, recognized NNN-NNNN or prefecture, and currencyOfPreference JPY; country/city/日本/empty/missing => error.
  it.todo("req 6 Amazon location");

  // Expected: Enabled cart button and signals only in item blocks; ignore reviews, banner alt, rails and page chrome; evidence pack/flavors must occur in own title/detail.
  it.todo("req 6, 11 block-scoped matching");

  // Expected: Compare displayed featured offer price against last verified in-stock baseline; >=5 percent alerts including exactly 5 percent; rejected prices never update baseline; seller-only change does not alert.
  it.todo("req 10 price baseline");

  // Expected: NFKC lowercase trim and set comparison; ordering/duplicates irrelevant; transitions to or from empty never alert.
  it.todo("req 10 flavors");

  // Expected: Restock alerts once; identical report no alert; two consecutive verified gone checks reset; seven errors/not_found/blocked or seven unverified gone checks mark stale without resetting in-stock.
  it.todo("req 10 diff stale gone");

  // Expected: Verified in-stock, two verified gone checks or admin clear remove stale; single verified gone does not clear it.
  it.todo("req 10 stale clearing");

  // Expected: Suppressed key still updates state but never alerts; only Phill clears suppression.
  it.todo("req 16 suppression");

  // Expected: Verify bearer plus HMAC-SHA256 over METHOD newline PATH newline TIMESTAMP newline NONCE newline SHA256(raw body); replay rejected; +/-5 min accepted boundary, outside rejected.
  it.todo("req 27 bot signatures");

  // Expected: Retailer plus product_id; ASIN canonical Amazon id; Rakuten shop/item case preserved; Yahoo srid equals URL item; separate pack/flavor products remain separate keys.
  it.todo("req 8, 10 product key");

  // Expected: At most three alert/digest/new-subscriber sends in any rolling seven days; held changes coalesce into one digest when capacity returns.
  it.todo("req 12 weekly cap");

  // Expected: Unsubscribe retains only contact HMAC and date; fresh double opt-in required for resignup then tombstone removed.
  it.todo("req 13, 25 tombstone");

});
