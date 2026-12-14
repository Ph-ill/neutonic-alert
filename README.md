# Neutonic Japan alerts

Email alerts for Neutonic stock at Amazon Japan, Rakuten and Yahoo Shopping, with a separate public alert copy to Phill's existing Telegram group. Email uses Resend; SMS is disabled by default. The service reads uploaded HTML snapshots and never fetches retailer URLs. The settled specification is [docs/PLAN.md](docs/PLAN.md).

Run A provides infrastructure, provider adapters, schema, typed core contracts and acceptance TODOs. Only `/healthz` is active. Core modules throw `Error("TODO core")`; routes and scheduler are deliberately unwired. This scaffold is not a launchable alert service. Run B implements core behavior and enables the acceptance tests; UI and deployment follow in their own slices.

## Develop and test

Use Node **22.24.0** (`nvm use` selects Node 22), npm and a native build toolchain (Python 3, make, C++ for better-sqlite3 if a prebuilt binary is unavailable).

```sh
npm ci
cp .env.example .env
# Fill required entries; set DATABASE_PATH=./data/neutonic.db and SNAPSHOT_DIRECTORY=./data/snapshots locally.
node --env-file=.env --import=tsx src/main.ts
npm run typecheck
npm run lint
npm test
npm run build
```

The service binds port **80**. Local OS policy must allow your non-root user to bind that port; the Compose example sets the container namespace's unprivileged port threshold. `/healthz` returns `{"ok":true}`. `npm run dev` uses tsx watch; export the environment first (it does not automatically load .env). `npm start` starts the compiled service.

Tests use in-memory SQLite and injected HTTP fakes. The test setup blocks global fetch, so no real provider requests run. Acceptance cases are `it.todo` with requirement numbers and explicit expectations; rendered fixtures and live checks remain deferred. See [fixture mapping](test/fixtures/README.md). SQLite foreign keys are enabled, file databases use WAL, and numbered SQL migrations run transactionally once per version. Encryption/token operations are core TODOs; the schema requires BLOB storage for ciphertext (encryption itself is a core TODO) and contains no plaintext contact field.

## Environment

Copy [.env.example](.env.example); no usable secrets are provided. Startup fails before listening on missing/malformed required app credentials. Errors identify the variable without printing its value.

| Variables | Format / purpose |
| --- | --- |
| `DATA_KEY`, `LOOKUP_KEY` | Independent 32-byte hex keys: AES-256-GCM and HMAC lookup |
| `BOT_BEARER_TOKEN`, `BOT_HMAC_SECRET` | Bearer at least 32 non-whitespace characters; HMAC key 32 bytes hex |
| `TURNSTILE_SECRET_KEY` | Siteverify secret, at least 32 non-whitespace characters |
| `RESEND_API_KEY` | Resend sending credential, `re_…` |
| `RESEND_SUPPRESSION_READ_TOKEN` | Separate suppression-read credential, `re_…` |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Existing bot token and numeric group id, copied by Boglim; no bot code changes |
| `ACCESS_AUDIENCE`, `ACCESS_TEAM_DOMAIN` | Cloudflare Access AUD (64 hex) and `<team>.cloudflareaccess.com` |
| `SMS_ENABLED` | Exactly `true`/`false`, default false |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | Required only with SMS enabled; AC + 32 hex, 32 hex, E.164 sender |
| `DATABASE_PATH`, `SNAPSHOT_DIRECTORY` | Default `/data/neutonic.db`, `/data/snapshots` |
| `NEUTONIC_IMAGE` | Compose-only deployment image tag/digest |

The plan names only DATA_KEY and LOOKUP_KEY explicitly; the other application names above make its secret purposes concrete. The offline age backup private key, optional R2 credentials and public-registry authentication are outside application startup. Boglim owns backup tooling; no backup secrets are needed by this container. No postal address is invented: run B must carry Phill's chosen postal line into alert templates.

Adapters call only fixed Resend, Telegram and Turnstile endpoints with 10-second timeouts. Resend includes one-click headers and paginates suppression reads using its separate token. Telegram makes an initial attempt plus three retries at 1/2/4 seconds and returns a digest-ready failure, so its queue can run independently of email. The run B delivery functions must preserve that separation. Public Telegram text must never contain contacts or personal links. Provider references: [Resend suppressions](https://resend.com/changelog/suppression-list-support), [Resend API schema](https://github.com/resend/resend-openapi/blob/main/resend.yaml).

## CI and Boglim deployment

PR checks run typecheck, lint, tests, build and container build. A main push publishes `ghcr.io/ph-ill/neutonic-alert:sha-<commit>` and `:main` after checks. **First publication needs one package visibility change:** GitHub defaults GHCR packages to private even for a public repository; Phill sets the package's Settings → Change visibility → Public after the first main build. The publish workflow verifies anonymous access and fails that step until public visibility is set. See [GitHub package visibility](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility). No main merge or publication is performed by run A.

Boglim deploys the digest-pinned Node 22 non-root image using [compose.example.yaml](compose.example.yaml), one persistent `/data` volume, `restart: unless-stopped`, 256 MB and 10 MB × 3 logs. Select an immutable SHA tag or digest, not the mutable main tag. Attach the service to Boglim's existing cloudflared network and route to `http://neutonic-site:80`; no host port is published. Configure Access for Phill and DNS/email/Turnstile outside this repo. Healthcheck polls every 60 seconds. Docker is not required to run unit tests.

Before launch Boglim records the 28 GB disk budget, takes a pre-deploy backup, configures nightly encrypted SQLite `.backup` plus snapshot rsync, 14 daily/8 weekly retention and monthly restore checks. Verify rollback by repinning the prior image or restoring DB/snapshots. Off-server backup choice, postal line, rendered retailer fixtures and UI approval remain launch gates from the plan. This run does not access litterbox, Cloudflare or existing Telegram bot code.

## Handoff notes

- The provider decision is settled: Resend replaces superseded Cloudflare email prose, including suppression sync. The requirement 24 global confirmation limit remains 200/day in the contract, while Resend's chosen free tier allows 100 total/day; run B needs a provider-budget queue across all email types without changing the settled product requirement.
- Storage sizes use 2 MiB per upload and 12 GiB hard cap (80% = 9.6 GiB). The plan writes MB/GB without declaring binary/decimal units; this scaffold records the binary-unit assumption for run B.
- Supplied curl captures are source fixtures, not the required rendered dry-run matrix. Both Yahoo title/offer parsers must verify these unrelated products structurally; the Neutonic brand gate still rejects them. Rakuten rendered price and Amazon Japan in-stock price selectors remain unconfirmed.
- Run B should replace TODO signatures if needed while preserving the report snake_case wire contract, streamed snapshot limits, fixed-work signup response, bot isolation and all test expectations. No retailer-fetching client, UI or SMS delivery implementation is included.
