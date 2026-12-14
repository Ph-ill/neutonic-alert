# Source fixture outcomes

Copied byte-for-byte from `/workspace/neutonic/fixtures/` (13 Dec 2026 curl captures). These are not rendered browser captures and do not yet contain the bot capture-comment contract. Run B adds >=12 rendered dry-run pages and synthetic variants; do not label these original captures verified stock or fabricate render confirmation. Parser verification below describes structural extraction, separate from the Neutonic brand gate and capture gate.

| File | Expected outcome |
| --- | --- |
| `amazon_B0GC7DPQYF.html` | `error`: US destination / USD; no state change. Empty price container and quick-view overlay cannot prove stock. |
| `rakuten_soukaidrink_4560292291297_.html` | `unverified`: rendered offer price empty; extract own title/embedded data, ignore recommendation bundle prices and banner alt. Non-Neutonic product fails brand gate. |
| `rakuten_redbull-shop_rb235052-24_.html` | `unverified`: empty rendered price/cart placeholders; never substitute lossleader/subscription/related prices. Non-Neutonic brand rejected. |
| `yahoo_sakemakino_monster-355-1.html` | Own title and embedded title must structurally agree, own offer extractable; non-Neutonic product rejected by brand gate. Review negative must not change own stock signal. |
| `yahoo_softdrink_4897036690017.html` | Own inner p title structurally verifies (parent div differs); main stock true overrides unrelated variant false; non-Neutonic product rejected by brand gate. Select upcart with addCart form. |
| `yahoo_kaminidoramawo-ys_a4c4a4eba4.html` | `error`: store landing/non-product URL. |
| `yahoo_store_root.html` | `error`: store root/non-product URL. |
| `yahoo_y-furusato_1230065.html` | `error`: furusato mirror host outside allowlist. |
| `rakuten_search.html` | Search audit/candidate extraction only, cannot verify product stock. Rendered browser search confirmation still needed. |
| `yahoo_search.html` | Search audit/candidates only; inspect bot-check/error, never treat search-only listing as stock. |
| `yahoo_search2.html` | Second search capture, audit/candidates only; any bot-check is retailer search error. |

The plan also references a translated Yahoo page with a Japanese title; no such separate fixture was supplied. Its explicit acceptance TODO requires translated chrome to fail. Acceptance tests list all additional variants, capture mismatch checks, stock transitions and launch coverage.
