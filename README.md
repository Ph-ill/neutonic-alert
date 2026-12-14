# Neutonic Japan alerts

Email alerts for Neutonic stock at Amazon Japan, Rakuten and Yahoo Shopping, with a separate public alert copy to Phill's existing Telegram group. Email uses Resend; SMS is disabled by default. The service reads uploaded HTML snapshots and never fetches retailer URLs. The settled specification is [docs/PLAN.md](docs/PLAN.md).

The API returns JSON. The application starts the SQLite-backed scheduler and provider workers in the same process. Run one instance per database. Before launch, confirm each retailer against browser-rendered captures and complete the manual dry run, UI and deployment checks in the plan.

## Develop and test

Use Node **22.24.0** (`nvm use` selects Node 22), npm and a native build toolchain (Python 3, make, C++ for better-sqlite3 if a prebuilt binary is unavailable).

```sh
npm ci
npx playwright install chromium
cp .env.example .env
# Fill required entries; set DATABASE_PATH=./data/neutonic.db and SNAPSHOT_DIRECTORY=./data/snapshots locally.
node --env-file=.env --import=tsx src/main.ts
npm run typecheck
npm run lint
npm test
npm run build
```

The service binds port **80**. Local OS policy must allow your non-root user to bind that port; the Compose example sets the container namespace's unprivileged port threshold. `/healthz` returns `{"ok":true}`. `npm run dev` uses tsx watch; export the environment first (it does not automatically load .env). `npm start` starts the compiled service.

Tests use in-memory SQLite, temporary snapshot directories, fake providers, the [unaltered captures](test/fixtures/README.md) and synthetic DOM variants. Global fetch is blocked in tests except for explicit mocks. Final visual sign-off, operations and live provider checks remain manual. Numbered SQL migrations run once per database. File databases use WAL and foreign keys. Contact data and unsubscribe tokens use AES-256-GCM with HMAC lookup.

## Browser UI

Open `/` for signup, `/privacy` for retention and contact details, `/terms` for SMS terms and `/unsubscribe` for instructions. An explicit `Accept: text/html` selects server-rendered pages on signup, code confirmation, personal links, admin dashboard and snapshot routes. JSON remains the default on those routes. Admin writes use the existing JSON-only endpoint. The warning dialog opens from the escaped snapshot.

The app serves its own styles, artwork, Fredoka font and admin script. The signup challenge uses [Cloudflare’s required hosted Turnstile script](https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/). Configure the public site key and matching secret together. The widget appears when interaction is needed.

To replay the UI flows locally with mock providers and capture PNGs for [visual comparison](docs/mockups/candy/contact-sheet.png), set `UI_SHOTS` as shown below. The browser test runs as part of `npm test` and only saves screenshots when this variable is set. It blocks external requests, exercises the admin override, checks reduced motion and target sizes, and checks horizontal overflow at 360, 430 and 1280 pixels.

```sh
UI_SHOTS=/tmp/ui-shots npx vitest run test/acceptance/ui.test.ts
```

## API handoff

- Submit JSON with `contact` and `turnstileToken` to `POST /api/signup`. SMS signups also require `"consent": "yes"`. The worker performs contact lookups and limits confirmation emails to 80 per UTC day. GET requests to personal links show the action. POST performs it. The unsubscribe endpoint also accepts form-encoded one-click POSTs.
- Only the checker calls `GET /api/bot/status`, at 09:00 JST. Use `Authorization: Bearer …`, `X-Timestamp` (Unix seconds), a fresh `X-Nonce` and `X-Signature` (lowercase hex HMAC-SHA256). Sign the uppercase method, exact request target including the encoded query string, timestamp, nonce and lowercase hex SHA256 of the raw body, joined with newlines. GET uses the empty body hash.
- Follow the [report contract](docs/PLAN.md#bot-report-and-snapshot-contract). Keys are `retailer:product_id`. Use the ASIN, case-preserved Rakuten shop/item or Yahoo store/srid. Submit the report first, then UTF-8 text/html with its capture comment and matching SHA256 to `/api/bot/snapshot?run_id=…&key=…`. Encode each query value. An identical upload retries safely with a new nonce. A changed upload requires a new run.
- Protect all admin routes with Cloudflare Access. The app checks the signed assertion and Phill's email. Review findings at `GET /admin`. Open escaped evidence and failed rules at `GET /admin/snapshots/:findingId`. POST JSON to `/admin/actions` with `action` and `findingId` for approve, reject or override. Override additionally requires `confirmation` equal to `OVERRIDE`. Product actions take `key` for clear_stale, suppress, clear_suppression or add_known_product (also needs `url`).
- For selector fixes, bump only that retailer's entry in `selectorVersion` in `src/core/findings.ts`. Hourly expiry rechecks the latest stored expired in-stock finding for each affected product. Superseded findings cannot alert.

## Environment

Copy [.env.example](.env.example); no usable secrets are provided. Startup fails before listening on missing/malformed required app credentials. Errors identify the variable without printing its value.

| Variables | Format / purpose |
| --- | --- |
| `DATA_KEY`, `LOOKUP_KEY` | Independent 32-byte hex keys: AES-256-GCM and HMAC lookup |
| `BOT_BEARER_TOKEN`, `BOT_HMAC_SECRET` | Bearer at least 32 non-whitespace characters; HMAC key 32 bytes hex |
| `TURNSTILE_SITE_KEY` | Public site key for the signup widget |
| `TURNSTILE_SECRET_KEY` | Siteverify secret, at least 32 non-whitespace characters |
| `RESEND_API_KEY` | Resend sending credential, `re_…` |
| `RESEND_SUPPRESSION_READ_TOKEN` | Separate suppression-read credential, `re_…` |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Existing bot token and numeric group id, copied by Boglim; no bot code changes |
| `ACCESS_AUDIENCE`, `ACCESS_TEAM_DOMAIN` | Cloudflare Access AUD (64 hex) and `<team>.cloudflareaccess.com` |
| `ADMIN_EMAIL` | Required Phill-only Access identity and destination for service notices |
| `POSTAL_ADDRESS` | Optional postal line pending Phill’s decision |
| `CLOUDFLARED_IP` | Exact direct tunnel peer IP. Set this for deployment to trust CF-Connecting-IP. Otherwise limits use the socket peer |
| `SMS_ENABLED` | Exactly `true`/`false`, default false |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | Required only with SMS enabled; AC + 32 hex, 32 hex, E.164 sender |
| `DATABASE_PATH`, `SNAPSHOT_DIRECTORY` | Default `/data/neutonic.db`, `/data/snapshots` |
| `NEUTONIC_IMAGE` | Compose-only deployment image tag/digest |

The plan names only DATA_KEY and LOOKUP_KEY explicitly; the other application names above make its secret purposes concrete. The offline age backup private key, optional R2 credentials and public-registry authentication are outside application startup. Boglim owns backup tooling; no backup secrets are needed by this container.

Provider requests use 10-second timeouts. Access keys come from the configured team domain. SMS delivery calls Twilio only when enabled. Resend includes one-click headers and paginates suppression reads using its separate token. Telegram retries only a definitive rejection, three times at 1/2/4 seconds, and that failure is digest-ready so its queue can run independently of email. A timeout or lost response is at-most-once: the job is marked sent-unknown and is not sent again. Public Telegram text must never contain contacts or personal links. Provider references: [Resend suppressions](https://resend.com/changelog/suppression-list-support), [Resend API schema](https://github.com/resend/resend-openapi/blob/main/resend.yaml).

## CI and Boglim deployment

PR checks run typecheck, lint, tests, build and container build. A main push publishes `ghcr.io/ph-ill/neutonic-alert:sha-<commit>` and `:main` after checks. **First publication needs one package visibility change:** GitHub defaults GHCR packages to private even for a public repository; Phill sets the package's Settings → Change visibility → Public after the first main build. The publish workflow verifies anonymous access and fails that step until public visibility is set. See [GitHub package visibility](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility).

Boglim deploys the digest-pinned Node 22 non-root image using [compose.example.yaml](compose.example.yaml), one persistent `/data` volume, `restart: unless-stopped`, 256 MB and 10 MB × 3 logs. Select an immutable SHA tag or digest, not the mutable main tag. Attach the service to Boglim's existing cloudflared network and route to `http://neutonic-site:80`; no host port is published. Configure Access for Phill and DNS/email/Turnstile outside this repo. Healthcheck polls every 60 seconds. Docker is not required to run unit tests.

Before launch Boglim records the 28 GB disk budget, takes a pre-deploy backup, configures nightly encrypted SQLite `.backup` plus snapshot rsync, 14 daily/8 weekly retention and monthly restore checks. Verify rollback by repinning the prior image or restoring DB/snapshots. Off-server backup choice, postal line, rendered retailer fixtures and UI approval remain launch gates from the plan. This run does not access litterbox, Cloudflare or existing Telegram bot code.

## Handoff notes

- The provider decision is settled: Resend replaces superseded Cloudflare email prose, including suppression sync. All email classes share a persistent UTC daily budget (`RESEND_DAILY_LIMIT`, default 95 of the provider's 100, leaving margin for a send in flight at midnight). Capacity defers a new send until midnight without counting a failed attempt. A retry of a possibly accepted idempotency key within 24 hours reuses its original reservation and does not take a second day's slot. The 80/day confirmation product cap is separate.
- Storage sizes use 2 MiB per upload and 12 GiB hard cap (80% = 9.6 GiB). The plan writes MB/GB without declaring binary/decimal units; this scaffold records the binary-unit assumption for run B.
- Supplied curl captures are source fixtures, not the required rendered dry-run matrix. Both Yahoo title/offer parsers must verify these unrelated products structurally; the Neutonic brand gate still rejects them. Rakuten rendered price and Amazon Japan in-stock price selectors remain unconfirmed.
