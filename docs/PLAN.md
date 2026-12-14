# Neutonic Japan stock alert: project plan (final, v15)

## Goal and scope
Public page https://neutonic.coolphill.com: enter an email or phone to be alerted when a Japanese retailer has the UK drink **Neutonic** in stock, with retailer, link, flavors, JPY price and pack size. UI: zany oversized clay style.

**Facts (13 Dec 2026):** Neutonic doesn't ship to Japan ([support](https://neutonic-support.gorgias.help/en-US/where-is-neutonic-available-7754717)); Amazon.co.jp lists the 12-can pack (B0GC7DPQYF), currently unavailable.

**Out of scope:** purchases, accounts, marketing.
Check tags: U unit, I integration, L load, S schema/snapshot, UI screenshot, O ops, R review.

## Requirements
1. **Signup.** One input for email or phone. `SMS_ENABLED` (default **false**): the phone option is hidden and phone input is rejected with "Phone alerts aren't available yet, please use email." Cases (SMS on): email → email; +81/+1 → phone; local format → "Include your country code, e.g. +81…"; `abc` → "Enter a valid email or phone number"; other countries rejected. **[I]**
2. **Double opt-in.** Email: single-use link; GET shows "Confirm my alerts", only POST confirms. SMS: 6-digit code, 15 min. Valid 48 h **from send time**. Unconfirmed rows deleted 48 h after sending; queued confirmations kept while queued but dropped after **7 days**; failed sends deleted 7 days after failing; never sent, 7 days after signup. **[I]**
3. **Code attempts.** Max 5 wrong tries per contact per 24 h across re-sends; at 5 the code is invalidated and new codes blocked for the rest of that 24 h. **[U, I]**
4. **No status leakage.** Identical replies for unknown, pending and confirmed contacts. Response path does fixed work only (parse, verify Turnstile, enqueue, reply); lookups and sending run in the background. A failed Turnstile check gets "Verification failed, please try again", the same for every contact; identical-reply tests exclude it. Turnstile is verified before the contact is parsed and doesn't depend on it. **[I, L]**
5. **Daily check.** 09:00 JST daily, only with ≥1 active confirmed subscriber (deactivated/bounced contacts don't count). `check_needed` reveals only "someone is subscribed"; never public or logged. **[I]**
6. **In stock.** All must hold:
   - "Neutonic"/"ニュートニック" as a standalone token in title or brand (Latin case-insensitive).
   - No look-alike marker in the title ("風", "互換", "対応", "-style", "inspired", "similar to", "compatible"), unless the seller is on the official-store allowlist **and the snapshot's seller block confirms it** (default: sold by Amazon.co.jp, or a Rakuten/Yahoo store named "Neutonic…"; Phill approves additions).
   - **Japanese titles:** "standalone" = bounded by a string edge, a non-katakana, non-Latin character, or a following pack/flavor keyword (バラエティパック, パック, 缶, 本, flavors). "ニュートニックバラエティパック12缶" matches; "ニュートニック風" fails the marker rule.
   - **Japanese-language page, from the snapshot:** `<html lang>` starts with "ja" (Amazon `ja-jp`, Rakuten `ja`; Yahoo if present). Yahoo product pages have no `lang`, so the site checks page chrome, never the title: `header.PageFrame__header` / `[class^="SearchHeader"]` must show **all three** of カート, お気に入り and 注文履歴, and `footer.PageFrame__footer` **both** 利用規約 and プライバシーポリシー. A translated page fails even with Japanese names in its title. Fixture: translated Yahoo page with a Japanese title.
   - **JPY and Japan delivery:** the **displayed** offer price must carry ¥, ￥ or 円; metadata `priceCurrency` is only a cross-check. On Amazon the site reads the location widget (`#glow-ingress-line1` "お届け先", `#glow-ingress-line2`) and `currencyOfPreference`. Anything other than a recognised Japanese postal code (`NNN-NNNN`) or prefecture in `#glow-ingress-line2` (country or city name, "日本" alone, empty), a missing or empty location widget, or a missing or non-JPY `currencyOfPreference` → **`error`**, no state change. `amazon_B0GC7DPQYF.html` (アメリカ合衆国, USD) → `error`. Mirror domains (hosts off the req. 8 allowlist, e.g. `amazon.com`, `furusato.shopping.yahoo.co.jp`) → `error`.
   - **Buyable/unavailable signals are per retailer** (block table), from the item's own offer block and embedded data.
   - Buyable text ("カートに入れる", "買い物かごに入れる", "在庫あり") counts only on an **enabled cart button inside the offer block**, not page chrome.
   - Negative signals ("Currently unavailable", "在庫切れ", "入荷待ち", "予約", "pre-order", "中古", "used", "売り切れ") only from the **item's own title, offer and detail blocks**; reviews, banner `alt`, recommendations ignored. Fixtures: Yahoo review "在庫切れ"; Rakuten banner `alt` "予約限定". **[U, S]**
7. **Outcomes and redirects.** `in_stock`; `not_in_stock` (explicit unavailable signal); `not_found` (a 200 product-URL page on an allowlisted host whose item title block is missing, with no unavailable or delisted signal: a soft 404 or empty shell); `delisted` (404/410, "取り扱いできません"); `blocked`; `error`. `not_found`, `blocked` and `error` never change state and count toward stale. `delisted` changes state only when verified (req. 10).
   - `final_url` host must be on the retailer allowlist; otherwise `error`.
   - Product URLs: Amazon `/dp/<ASIN>` or `/gp/product/`, Rakuten `item.rakuten.co.jp/<shop>/<item>`, Yahoo `store.shopping.yahoo.co.jp/<store>/<item>.html`. Redirect to a search or top page → **`error`** (not delisted).
   - Redirect to another product page on the same retailer → `error`; opened next run, same key if same ASIN/JAN. **[U, S]**
8. **Allowed retailers:** `amazon.co.jp`, `rakuten.co.jp`, `shopping.yahoo.co.jp` (incl. item/store subdomains). New ones by PR with snapshots, after Phill's OK. **[S, R]**
9. **Search coverage.** Per retailer: search "Neutonic" and "ニュートニック" (2 result pages each), then every candidate and known product URL. Each retailer entry lists the **search result URLs seen** (`search_results`) and `search_status` (`ok`/`blocked`/`error`), stored for audit in `/admin`. A blocked or bot-check search page is a **search error** for that retailer: known products still checked, no state changes, digest lists it. Searches blocked **3 runs in a row** email Phill. Fallback: Phill or Devvo can add product URLs by hand to `known_products` in `/admin` or by PR. A known product URL missing from both search results and re-opened pages is flagged in the digest. **[S, R, I]**
10. **Triggers.** Alert when a key turns in-stock, or, if `in_stock` in the current accepted report, its price changes ≥5% or its flavors change. Identical re-report: no alert.
    - **Price:** the **displayed offer price** (featured offer in the item's offer block, e.g. Amazon's buy box) vs the last verified in-stock price, parsed from the snapshot as baseline; unverified or rejected prices never update it. Seller change alone isn't an alert; range → lowest; points/coupons ignored. `price_jpy` must equal the parsed price.
    - **Flavors:** set compare after lowercase, trim, NFKC; to/from empty isn't a change.
    - **Snapshot gate:** `in_stock`, and state-changing `not_in_stock`/`delisted`, need an HTML snapshot passing the content check. Missing or failed after 1 h → "unverified" in `/admin`; alerts and resets wait.
    - **Gone:** 2 consecutive verified `not_in_stock`/`delisted` checks reset a key; gone reports failing verification **7 runs in a row** → **stale**.
    - **Stale:** `not_found`/`blocked`/`error` 7 runs in a row; no new-subscriber alerts until the flag clears.
    - **Clearing stale:** a stale flag clears on any verified `in_stock`, when 2 verified `not_in_stock`/`delisted` checks reset the key, or when Phill clears it in `/admin`.
    - **Verifying `delisted`:** the snapshot needs no product blocks. It is verified if the capture comment `final_url` is on an allowlisted host, matches the key's URL, and equals the report's `final_url`; and either the page shows "取り扱いできません", or the reported `http_status` is 404/410 and the page text shows a 404/410 marker ("ページが見つかりません", "お探しのページ"). `not_found` is exempt from the snapshot gate.
    - **Review queue:** Phill reviews `/admin` daily; unverified, flagged or stale findings go in one daily digest. Unreviewed unverified findings **expire after 7 days** without alerting or state change. Phill approves, rejects or fixes selectors. **Approval never skips the content check.** Overrides apply to one finding at a time. Alerting on a failed finding needs a separate **override** button with a warning listing the failed rules, available only after Phill opens the snapshot, and a typed confirmation ("OVERRIDE"); overrides are logged (who, when, failed rules) and shown in the digest with subscribers reached and the failed rules. Override alerts say "manually verified" in the email and are **excluded from new-subscriber alerts**. After a selector fix, expired findings are **re-checked automatically** against stored snapshots and alert if still in stock. **2+ findings from one retailer unverified in a row** → "layout change?" email to Phill, **at most one per retailer per week**; that retailer's expired in-stock findings are **held** until the fix (a selector PR, not overrides).
    - **New subscribers:** one alert if anything non-stale, unflagged, unsuppressed and verified is in stock **and its latest verified in-stock check is ≤48 h old**; checked every 10 min; counts toward weekly cap. **[U, I, S]**
11. **Alert contents.** Retailer, link, flavors, JPY price, pack size. `evidence_pack` (`pack_count` with 缶/本/個/パック) and `evidence_flavors` must each be in the **item's own title or detail block**, else "Pack size not listed" / "Flavor not listed". Changed `can_ml` on the same key is flagged. Footer: unsubscribe link, postal-address line (req. 17), reply-unsubscribe unsupported note. **[I, S]**
12. **Weekly cap.** Max 3 per subscriber per rolling 7 days; held changes go as one digest when allowed. **[U]**
13. **Unsubscribe and resignup.** Every alert (SMS too) has a personal web link; email has RFC 8058 one-click headers. The link opens a confirm button; one-click POST unsubscribes at once. SMS "Reply STOP". Unsubscribe deletes the row, keeps a tombstone (contact HMAC + date); resignup needs fresh double opt-in, then removes it. **[I]**
14. **Cleanup on leaving.** Unsubscribe, STOP, deactivation or pending expiry deletes that subscriber's queued messages, digests and flags atomically. **[I]**
15. **Wrong alerts and admin.** `/f/<token>/<finding_id>` uses the subscriber's own token; GET button, POST flags; one per subscriber per finding; flags deleted after 1 year or on unsubscribe; 2+ distinct flaggers suppress (Phill may after one if <2 active subscribers). `/admin`: Cloudflare Access (Phill only) plus app check of `Cf-Access-Jwt-Assertion`, else 403. `/admin` shows evidence and snapshot for flagged, stale and unverified keys, with snapshot HTML **escaped or in a sandboxed iframe** (`sandbox` without scripts). It lists the override log (req. 10). **[I]**
16. **Suppression.** Per key; no alerts, state keeps updating; only Phill clears. **[U]**
17. **Notices.** Privacy note: stored data, purpose, retention (tombstones while running; deleted contacts may remain in encrypted backups up to 8 weeks; rate-limit IP records kept 48 h), no sharing, unsubscribe. Footer: "Unofficial fan alert page, not affiliated with Neutonic". Emails add a postal-address line (**Phill decides:** his address, a PO box, or none; PO box recommended). Before SMS: Terms page and SMS clause. **[R]**
18. **Mockups.** ≥5 clay styles before app code, each showing every page and state (incl. `/admin`, 429) at desktop and 360 px, 4.5:1 contrast, labelled controls. Phill chooses. **[R]**
19. **UI acceptance.** Only by Phill's side-by-side approval against his chosen mockup. **[UI, R]**
20. **Mobile.** 360–430 px: no horizontal scroll, targets ≥44 px, text ≥16 px, input visible with keyboard. **[UI]**
21. **Japanese text.** "ニュートニック バラエティパック 12缶" survives storage, display, email/SMS. **[U, I]**
22. **Defaults.** Overseas sellers on Japanese sites count if JPY. UI English. SMS allowlist +1, +81. **[I, R]**
23. **Stack.** Node.js + SQLite, one container, port 80. **[O]**
24. **Rate limits.** IP from `CF-Connecting-IP` (cloudflared only); Turnstile on signup; over limit → 429. Per-IP and per-/24 caps apply before global. If the global cap is hit, signups get the generic reply, confirmations queue for the next day, and Phill gets one admin email. **[I]**

| Endpoint / action | Per IP | Per /24 (IPv4) or /48 (IPv6) | Per contact | Global |
|---|---|---|---|---|
| `POST /api/signup` | 5/h | 20 confirmation sends/day | 3 confirmation sends/day | 80 confirmation emails/day; 50 SMS/day |
| `POST /api/confirm-code` | 20/h | – | 5/h | – |
| `POST /c/<token>` | 30/h | – | – | – |
| `GET/POST /u/<token>` | 30/h | – | – | – |
| `GET/POST /f/<token>/<id>` | 30/h | – | 10 flags/day | – |
| `POST /sms/webhook` | provider signature | – | – | – |
| bot endpoints | – | – | signed auth (req. 27) | 200/h |

25. **Stored data.** Contact: HMAC + AES-256-GCM copy. Unsubscribe token: 128-bit, AES-256-GCM + HMAC lookup. Confirm tokens and tombstones: HMAC. **[U, R]**
26. **Token hygiene.** Logs redact `/u/`, `/c/`, `/f/` tokens; those pages send `Referrer-Policy: no-referrer`, `Cache-Control: no-store`. **[I]**
27. **Bot auth.** Bot never sees subscriber data. Bearer + HMAC-SHA256 over `METHOD\nPATH\nTIMESTAMP\nNONCE\nSHA256(BODY)`; ±5 min against litterbox's NTP clock. Drift past ±5 min → 401; the bot checks the 401's `Date` header and, if skew exceeds 5 min, messages Phill in Grok Bot immediately. Otherwise req. 35 applies. **[U, I]**
28. **No fetching of retailer pages.** The site never fetches bot or user URLs; it reads only uploaded snapshots. **[R: no outbound URL client in code review or test]**
29. **Startup check.** Exit with error if a required secret is missing/malformed. **[O]**
30. **Queue jobs.** Failed jobs retry at 1, 5, 30 min, then hourly; after 24 h marked failed, shown in `/admin`, daily email to Phill. **[I]**
31. **Snapshot storage.** ≤2 MB each (upload rules below), 90 days; worst case 50 pages/day × 2 MB × 90 ≈ 9 GB, inside the 12 GB cap (req. 32). **[I, O]**
32. **Disk cap.** Snapshots are kept up to 90 days (req. 31); pruning under the cap only touches decided ones older than 30 days. Snapshot files are capped at **12 GB hard**. Over it, the site first deletes the oldest snapshots of decided findings (approved, rejected, expired) older than 30 days (never held findings, req. 10); if still over, it refuses the upload (HTTP 507), finding unverified. If held snapshots alone exceed the cap, the oldest held ones are deleted and Phill emailed. At 80% (9.6 GB) Phill gets one email per fill. Undecided or recent snapshots are never pruned, except held ones in that case. **[I, O]**
33. **Other.** Accessible (keyboard, labels, 4.5:1, reduced motion); no committed secrets; non-root; PR branches with CI. **[UI, R]**
34. **Regular commits.** Small focused commits, ≥1 per working session per slice. **[R: PR history]**
35. **36 h stale alert.** If no report with at least one verified page has been accepted for 36 h while ≥1 active subscriber exists, the scheduler emails Phill, at most once a day until a report is accepted. Separate from the per-key 7-run stale rule. **[I]**

## Bot report and snapshot contract
`POST /api/bot/report`, max 64 KB:
```json
{"run_id":"uuid","checked_at":"ISO-8601","retailers":[{"retailer":"amazon.co.jp","search_results":["https://…"],"search_status":"ok",
 "pages":[{"product_id":"B0GC7DPQYF","outcome":"in_stock|not_in_stock|not_found|delisted|blocked|error",
 "requested_url":"https://…","final_url":"https://…","http_status":200,"captured_at":"ISO-8601",
 "seller":"Amazon.co.jp","title":"…","brand_text":"Neutonic","flavors":["Mixed"],
 "pack_count":12,"can_ml":250,"price_jpy":4980,"availability_text":"在庫あり","condition_text":"新品",
 "evidence_title":"…","evidence_price":"￥4,980","evidence_availability":"在庫あり",
 "evidence_flavors":"ピーチ","evidence_pack":"12缶","snapshot_sha256":"…"}]}]}
```
- `GET /api/bot/status` → `{"check_needed":bool,"known_products":[{"key":…,"url":…}]}`.
- **Runs:** duplicate `run_id` → 409. `captured_at` ≤2 h before `checked_at` ≤2 h before receipt; both with UTC offset.
- **Snapshots:** rendered DOM after load → `POST /api/bot/snapshot?run_id=…&key=…`, stored `snapshots/<run_id>/<key>.html`; HTML only, current run, before decision. Identical retry → 200; different second upload → 409; sha256 recomputed. Snapshots are UTF-8 (the rendered DOM serialised as UTF-8); any other declared or detected encoding is rejected as unverified. The bot prepends `<!-- neutonic-capture final_url=… captured_at=… -->`; checked against the report and used in spot-checks. **Size:** over **2 MB** → 413 (by `Content-Length` or streaming, never fully buffered); finding unverified.
- **Product blocks.** Evidence must be inside the item's own blocks. Selectors come from curl captures (13 Dec 2026) of 2 Rakuten, 2 Yahoo and the Amazon product pages; phase 3 rendered fixtures must confirm them. `yahoo_kaminidoramawo-ys_….html` is a store landing page (non-product fixture) → `error`, since its URL isn't a product URL; `yahoo_y-furusato_1230065.html` → furusato, `error` fixture.

| Retailer | Title / brand | Offer: displayed price | Buyable → `in_stock` | Unavailable → `not_in_stock` | Detail (flavors, pack) | Seller | Product id |
|---|---|---|---|---|---|---|---|
| Amazon.co.jp | `span#productTitle` (not hidden `input#productTitle`); brand `#bylineInfo` | buy-box price in `#corePrice_desktop` (fallbacks `#corePrice_feature_div` / `#corePriceDisplay_desktop_feature_div`), must show ¥/￥/円 | `#availability` says "在庫あり"/"残り…点", with an enabled `#add-to-cart-button` and a featured-offer seller. Empty `#availability`, or a missing featured seller, → unverified. "Empty" = no visible text after removing `script`, `style`, hidden elements and `#all-offers-display` | "現在在庫切れです。" / "Currently unavailable" in `#availability` or `#outOfStock`; "おすすめ出品はありません" / "No featured offers available" in `#buybox` or `#desktop_buybox` (even with "その他の出品者") → `not_in_stock` | `#detailBullets_feature_div` / `#productOverview_feature_div` | "Ships from / Sold by" (出荷元 / 販売元): `#merchantInfo`, `#sellerProfileTriggerId`, `#merchant-info` or `#offer-display-features`; **never `#bylineInfo`** (brand) | ASIN in canonical URL |
| Rakuten | `newApi.itemInfoSku.title` and visible `#item-name-area span.normal_reserve_item_name`, compared by the title rule below; keyword span `span.normal_reserve_catch_copy` ignored; brand: `attributes` ブランド名 | **rendered** price inside `[irc="ItemPriceNormalSubscription"]` (exact element confirmed by the phase 3 rendered fixture), which must show ¥/￥/円; cross-checked with `#offers meta[itemprop="price"]` and `purchaseInfo.purchaseBySellType.normalPurchase.price.minPrice`. Empty or missing rendered price → unverified. Excluded: `.lossleader_price*` prices of related items in a shop recommendation strip (5,521 / 11,042 / 16,563円 for 24, 48, 72 packs), `subscriptionPurchase`, `[id^="rnkInShopPrice"]` | All of: `purchaseCondition` = "enabled"; `newPurchaseSku.quantity` > 0 (or `unlimitedInventoryFlag` true); `#offers meta[itemprop="availability"]` ends in `InStock`; and, if `[irc="AddToCartPurchaseButtonFixed"]` has rendered content, an enabled cart button there | `purchaseCondition` ≠ "enabled", quantity 0, availability `OutOfStock`/`SoldOut`, or rendered "売り切れ"/"在庫切れ"; 予約 / 中古 visible in the item's own title, offer or detail blocks (no pre-order/used JSON field in the captures) | `itemInfoSku.attributes` (ブランド名, 総入数) and `.item_desc` | `shop.shopName` / `shop.shopUrl` in the same JSON | `<shop>/<item>` from the canonical URL, case as stored (`ratItemId` is not the item code and is ignored) |
| Yahoo! Shopping | visible title is only the inner `p[class^="styles_name__"]` (not the parent `div`, which adds promo text); brand `#itm_ov` | `#prcdsp` (価格 … 円), cross-checked with `__NEXT_DATA__` `item.applicablePrice` and `#item-json-ld` `offers.price` | `props.pageProps.item.stock.isAvailable` = true (the page's own item), JSON-LD `availability` = InStock, and an enabled `button[data-cl-params*="ext_act:item_cart"]` ("カートに入れる") inside the cart summary (`#upcart` holding `form[name="addCart"]`) | that `isAvailable` = false, JSON-LD OutOfStock, or "在庫切れ"/"売り切れ" in the offer area | `#anchor-itemInfo` (商品情報) | `#strinfmj` store name | store/item in canonical URL |

  - **Value mapping:** all buyable conditions hold → `in_stock`; an unavailable signal and no buyable one → `not_in_stock`; both or neither → **unverified**. Pre-order (Yahoo `item.isPreOrder`, 予約) and used (Yahoo `item.isUsed`, 中古) → `not_in_stock`.
  - **Two sources:** the content check reads the visible rendered offer text and the embedded JSON/metadata; embedded sources are `#item-page-app-data`, `#offers` meta, `__NEXT_DATA__` and JSON-LD; a visible source may be skipped only if the table marks it optional (none today). Any disagreement on price, availability or seller → unverified. Both Rakuten captures had empty price, cart and inventory placeholders; phase 3 fixtures must record what they render. The rendered-button condition is skipped **only when the placeholder is empty**; a rendered but disabled or missing button → `not_in_stock`, or unverified if signals conflict.
  - **Title comparison (Yahoo and Rakuten):** compare the visible title (`p[class^="styles_name__"]` on Yahoo; Rakuten visible title) with the embedded one (Yahoo `item.name`; Rakuten `itemInfoSku.title`). Apply NFKC, collapse whitespace, strip bracketed promo segments 【…】 〔…〕 ［…］ and ＼…／, then the titles **match if one contains the other, the shorter is ≥ 60% of the longer one's length, and the shorter contains the brand token**; otherwise unverified. The brand and look-alike checks run on each source separately, on the unstripped normalised text. All four saved Yahoo/Rakuten fixtures match. Both Yahoo fixtures must verify; the softdrink page (div ≠ p) is a fixture; a different-product pair ("ニュートニック" vs "ニュートニック ピーチ 12缶") must stay unverified.
  - **Excluded:** Rakuten shop recommendations; Yahoo related items, reviews, store menus; Amazon "all offers", carousels.
  - **Yahoo product identity:** `product_id` is `store/srid` throughout reports, known products, admin keys and snapshot upload keys (`shopping.yahoo.co.jp:store/srid`). The seller ID must match `store`. **Yahoo item code:** the fixtures have no `item.code`; the code is `pageProps.item.srid` (= `sellerManagedItemId`), equal to `<item>` in canonical `/<store>/<item>.html`. Stock comes only from `pageProps.item.stock`, never variant lists (softdrink fixture: variant `4897036694428-2c` is `false`, main item in stock). The offer block is the `#upcart` containing `form[name="addCart"]`; the first `#upcart` match is not assumed.
  - **Amazon location:** before checking, the bot sets delivery to **100-0001** (Tokyo) and keeps that cookie. "その他の出品者" offers are **out of scope at launch**.
  - **Amazon price unconfirmed:** the saved Amazon page has `#corePrice_desktop` (empty) and neither other id. The Amazon price block stays unconfirmed until the phase 3 in-stock Japan-delivery fixture records which container holds the price; missing price block → unverified. In the saved page those phrases sit in the quick-view overlay, outside the offer block. Phase 3 adds a fixture with no featured offer.
  - A missing required block → unverified. If phase 3 finds no stable block for a retailer, **that retailer stays unverified** until fixed; **Codex tells Devvo and Phill at the end of phase 3**.
- **Text matching:** NFKC, whitespace collapsed, ￥/¥ unified, commas stripped, Latin case folded; prices as whole number tokens.
- **Content check:** evidence in the matching block; req. 6 rules on the item's own blocks; price and availability from the same offer block, visible and embedded agreeing; titles matching by the title rule; flavors/pack evidence in the item's own title or detail; reported `seller` in the seller block; `product_id` matches canonical URL or `final_url` (Rakuten `<shop>/<item>`); outcome matches the per-retailer signals. Failure → unverified.
- **Reject whole report (400):** bad retailer/outcome/URL, off-allowlist `final_url`, bad times, >50 pages.
- **Known product missing:** report accepted; missing key recorded as `error` for that run, in the digest, counts toward stale.
- **Product key** = `retailer + product_id`; variety vs single-flavor packs separate.
- **Dry run:** ≥12 fixture pages (three retailers × in-stock, unavailable, look-alike, plus a search-only listing) and a **blocked-search day**, checked against Devvo's manual reading; any mismatch blocks launch. It must also confirm that the **bot's browser** loads Rakuten and Yahoo search pages, recorded before launch.
- **Launch check:** at least one rendered in-stock fixture per retailer must verify. Any retailer whose blocks were never confirmed against rendered pages is listed as "unverified at launch" in the launch notes to Phill.

## Data flow
- **Daily 09:00 JST:** status → search + known products → report → snapshots → content check → diff → queue.
- **Scheduler** (site container; Codex builds, Devvo owns): 10-min new-subscriber alerts and snapshot timeouts; daily suppression sync and digest; hourly stale, expiry, disk, retention.

All email classes share a persistent provider budget of 95/day by default (`RESEND_DAILY_LIMIT`), five under Resend's 100/day cap so a send in flight at UTC midnight stays inside it. Capacity defers a new send until the next window without counting a failed attempt. A retry of a possibly accepted idempotency key within 24 hours reuses its original reservation and does not take a second day's slot. The 80/day confirmation cap is a separate product limit.

## Providers and decisions
**Phill decided (13 Dec 2026, 10:08 PM CT):** repo `Ph-ill/neutonic-alert`, **public**; email via **Resend free tier** (100/day, 3,000/month) instead of Cloudflare, so no Workers Paid; **email only at launch** (`SMS_ENABLED` off); UI style = mockup 1 (clay candy shop). Resend SPF/DKIM records and bounce/suppression handling replace the Cloudflare equivalents below; if subscribers exceed ~90 per alert day, revisit (batch across days or upgrade) with Phill's OK.
- **Email:** Cloudflare Email Service; **Workers Paid ($5/month minimum)**, 3,000/month included ([pricing](https://developers.cloudflare.com/email-service/platform/pricing/)); one-click headers supported. Fallback Resend free, 100/day; switch if Cloudflare fails for 24 h or costs more, by PR with Phill's OK.
- **Setup (Boglim):** sending domain `neutonic.coolphill.com`, SPF/DKIM; DMARC `_dmarc.neutonic.coolphill.com` `p=none`, later `quarantine` after 2 clean weeks. From `Neutonic Japan Alert <alerts@neutonic.coolphill.com>`.
  - No inbound mail (`coolphill.com` has no MX, 13 Dec 2026): bounces come only from the daily suppression sync.
- **Bounces:** Cloudflare suppression list, "Drop suppressed recipients" on; daily sync deactivates bounced contacts. A deactivated contact can sign up again through fresh double opt-in only once it leaves the suppression list; while deactivated it doesn't count as subscribed. It gets the generic reply either way.
- **Telegram (Phill, 13 Dec 2026):** every verified alert is also posted to Phill's existing group (chat_id `-1002220894500`) by his existing bot **@laylerr_bot** (formerly @Angel_Dimi_Bot; code in litterbox `~/Projects/dimiangelbot`, container `dimibot`, unchanged). The site calls the Telegram Bot API `sendMessage` directly with `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` from its root-only `.env` (Boglim copies the token at deploy; nobody pastes it in chat). Same content as the email minus any subscriber data; definitive rejections retry 3x with backoff and that failure goes in the daily digest. A timeout or lost response is marked sent-unknown and never auto-resent. Telegram never blocks email. The site's "Join on Telegram" link is optional and only shown if Phill supplies an invite link. Test: mocked Bot API (U/I).
- **SMS:** Twilio toll-free (~$2.15/mo + $0.0083/segment; Japan ~$0.089). Unticked consent checkbox with Twilio's required disclosure; privacy note carries Twilio's verbatim opt-in exclusion; web unsubscribe in every SMS. Individual verification may be refused.

**Phill decides:** email provider and **Workers Paid ($5/month)**; SMS at launch (proposed off) and sole-proprietor application; repo visibility; mockup; tunnel hostname; Access; Email Routing on `coolphill.com`; **repo name** (proposed `neutonic-alert`); **email footer postal line** (his address, a PO box, or none); **off-server backup copy** (R2 default, free tier; ThinkPad; or accept single-disk risk) — **launch gate**; Devvo asks Phill at the start of 6a and again before 6b if open.

## Secrets
| Secret | Created by |
|---|---|
| `DATA_KEY`, `LOOKUP_KEY`; bot bearer + HMAC secret; `age` backup key (offline with Phill), and R2 API token if R2 is chosen | Boglim |
| Turnstile, email send and suppression-read tokens; Twilio keys (if SMS); Access audience/team domain; GHCR `read:packages` token (private repo only) | Phill |

Secrets sit in a root-only `.env` on litterbox; rotate only if exposed (GHCR yearly).

## Hosting, deploy, operations
| Step | Work | Owner |
|---|---|---|
| 0 | Free disk ≥ **13 GB** data volume (12 GB snapshot cap + 1 GB DB/logs) + **13 GB** local backups + **2 GB** images = **28 GB**; Boglim records `df -h`, and the caps are estimates until then | Boglim |
| 1 | Repo (Phill if needed); CI publishes `ghcr.io/ph-ill/neutonic-alert`; visibility matches repo | Codex |
| 2 | Pinned tag; `restart: unless-stopped`, 256 MB, logs 10 MB × 3; DNS, email, Turnstile | Boglim |
| 3 | `/healthz` + HEALTHCHECK 60 s; existing monitoring alerts Phill | Boglim |
| 4 | Pre-deploy backup, then rollback (repin previous tag or restore) | Boglim |
| 5 | Hostname → `http://neutonic-site:80`; Access policy | Phill |
| 6 | Checker bot, runbook skill, 09:00 JST routine | Devvo |
| 7 | Stale check, review digest, expiry, retention | in-site scheduler: Codex builds, Devvo owns |
| 8 | Nightly `sqlite3 .backup` + snapshot rsync, age-encrypted, `/srv/backups/neutonic/` (**same disk**); 14 daily + 8 weekly via hard links; 13 GB holds if daily churn < ~1%. Size checked at first restore and monthly; over 13 GB → email Phill | Boglim |
| 8c | Copy nightly backups off-server to **Cloudflare R2** (default) or Phill's ThinkPad, as Phill decides (**launch gate**); failure emails Phill. Otherwise Phill accepts the single-disk risk | Boglim |
| 8d | Restore test of DB and snapshots before launch and monthly | Boglim |
| 8b | Weekly check of backup files | Devvo |

If the site API is unreachable, the checker bot messages Phill in Grok Bot.

## Phases
0 plan review (Devvo) → 1 ≥5 mockups (Devvo) → 2 repo, CI, GHCR (Codex) → 3 backend + rendered fixtures (Codex) → 4 UI (Codex) → 5 bot, routine, dry run (Devvo) → 6a deploy (Boglim) → 6b hostname, Access, launch (Phill; needs backup decision). One PR per slice, green CI. Repo name: `neutonic-alert` (pick).

## Testing
- **Unit:** signup classification, tokens, code attempts, brand and signal rules, title comparison, Amazon location, block-scoped matching, price baseline, flavors, diff/stale/gone, stale clearing, suppression, bot signatures, product key, cap, tombstone.
- **Integration:** signup to unsubscribe incl. bounce-deactivated resignup; queued/failed cleanup; identical replies, Turnstile failure; rate-limit rows; run/snapshot idempotency, 409s, >2 MB → 413; snapshot gate; digest, expiry, layout-change email, expired re-check; 36 h stale alert; search blocked 3 runs; new-subscriber 48 h freshness; admin JWT, snapshot sandbox, override rules; disk cap pruning, held-only overflow, 80% email; startup check; retention; no outbound URL fetch.
- **Load:** ≥500 signups per class; pairwise KS test plus median difference < 20 ms.
- **Schema/snapshots (≥12 dry-run rendered pages plus synthetic variants, ~60):** text vs embedded disagreement; Rakuten bundle price, keyword span, signal conflicts, disabled cart button, empty rendered price → unverified; Amazon chrome cart text, empty availability or no featured seller → unverified; review/banner negatives ignored; translated Yahoo page; Amazon US location, missing widget, unrecognised location → error; Amazon in-stock with quick-view other sellers; Amazon price container recorded; both Yahoo fixtures verify; Yahoo div vs p differ; title mismatch → unverified; capture comment mismatch; Yahoo variant unavailable; "NEUTONIC"; store landing page → error; not_found soft 404; verified delisted 404 (status + text); two verified delisted reset then restock alerts; stale-by-unverified-gone → verified delisted → restock → new subscribers alerted; Rakuten 予約 text; Amazon no-featured-offer phrasing in buybox → not_in_stock; non-UTF-8 snapshot; Yahoo first `#upcart` not assumed; furusato → error; blocked-search day; bad host/URL; stale capture; known product missing; "ニュートニックバラエティパック12缶"; "Neutonic風"; "compatible with Neutonic"; evidence only in a rail; seller/product-id mismatch; missing block; search-only listing; price range; 予約; 中古; redirects; null pack_count; blank/old snapshot; non-Japanese chrome, non-yen price; Amazon brand link as seller.
- **UI/ops/live:** 360/1280 px vs mockup, accessibility, disk check/cap, health, restart, rollback, restore, off-server copy, backup size, HTTPS, Access, DMARC, commits, clock drift, signup→alert→unsubscribe.

## Risks
A compromised or hallucinating bot could upload fabricated but consistent report and snapshot HTML; **accepted residual risk**, checked by Phill's spot-checks (first 3 alerts, then weekly) with the capture comment. Rare Japan stock. Retailer blocking. Look-alikes. HTML changes (→ unverified). Cloudflare email beta. SMS verification for an individual; TCPA. No inbound mail. Snapshot disk use; single-disk loss if no off-server backup.
