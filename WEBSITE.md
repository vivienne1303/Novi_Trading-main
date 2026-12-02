# Novi local website

Public hosted interface: https://novi-trading-web.officiallyrichard.chatgpt.site

See [LIVE_WEBSITE_SETUP.md](LIVE_WEBSITE_SETUP.md) for the deployed interface,
setup responsibilities and the outstanding payment/trading integrations.
The hosted interface includes a demo and wallet connection; your local paper
account and its password endpoint are not exposed by the public deployment.

## Wallet and membership setup

The landing page supports Phantom and Solflare injected browser-extension
connections and displays the selected public Solana address. Wallet rejection,
account changes and disconnection are handled. No signing or transaction method
is invoked; a connection is not verified wallet authentication or trading
authority. Refresh loses the in-memory selection. Existing password-protected
paper account access remains separate from the connected wallet.

Low risk / low reward, medium risk / medium reward, and high risk / high reward
are selectable product previews, not active strategy configurations. Numerical
limits require validation in separate paper experiments. Labels do not promise
returns or preservation of funds.

Wallet trading requires a subscription in the proposed product flow. Checkout
will use **20 USDC per calendar month on Solana mainnet**, paid to
`BjE9givgn76we7v5tFAWe8km5wyP7cnaWDZqGm3ZGz5N`. Renewals require a new
wallet-approved payment; automatic payment collection is not authorized.
Jupiter spot swaps with **unattended, revocable limits** are the selected
execution model. A subscription is not spending authority.
Checkout
and execution remain disabled pending payment integration, verified
server-side entitlements, wallet challenge authentication, and the selected
venue/authorization model. No subscription is charged or fabricated. The
existing Bybit paper history is not the connected wallet's portfolio.
Validate the wallet UI logic with `node scripts/membershipSelfTest.mjs`.
Restart the website server to load its new `/membership.js` static route.

### Integration status after product configuration

`GET /api/product` returns the fixed billing terms and explicit disabled
capability state. Checkout and trading authorization requests return HTTP 409.
`src/web/product.ts` validates the public recipient and implements a pure
payment-verification component: canonical mainnet USDC mint, six decimals,
exact 20-USDC sender debit and receiver credit, signing payer, invoice
reference, successful finality, and invoice time window. It does not query
RPC, issue invoices, or activate entitlements. The input must be produced by
trusted mainnet RPC, never supplied by the browser. Calendar-month extension
clamps to month end, e.g. January 31 to February 28.

Before enabling checkout, implement durable invoice and signature records,
mainnet genesis verification, RPC finality lookup and polling, atomic replay
prevention, wallet challenge authentication, wallet-bound entitlement checks,
and renewal/cancellation/status recovery. The provided verification component
is tested with synthetic observations, not a real payment. No invoice is
currently issued and users should not manually pay this address for service.

For unattended execution, integrate an on-chain vault/session-permission
adapter that enforces allowed assets/programs, per-trade spend, cumulative
spend, slippage, expiration and owner revocation. A plain SPL delegate is
not sufficient to enforce that policy. No user's private key is collected,
and the existing server-key execution engine is not a customer-wallet adapter.
Worker-side daily loss monitoring additionally needs fresh portfolio marks,
durable order reservations, reconciliation, and fail-closed handling of
uncertain transactions. Revocation prevents future authorized transactions;
already landed transactions cannot be undone. Define and paper-validate
numerical limits for each tier before presenting them as active trading modes.
The current local server has neither a deployed permission program nor a
multi-user scheduler or production identity/storage integration.

Run `npm run test-web`, `node scripts/membershipSelfTest.mjs`, and
`node scripts/subscriptionSelfTest.mjs` after building.

Run from the repository root:

```powershell
npm install
# Add values from .env.web.example to your server-only .env, or set:
$env:NOVI_WEB_PASSWORD = "your-long-unique-password"
npm run web
```

Open http://127.0.0.1:3000. The public introduction and clearly labelled Demo
work without credentials. Sign in to inspect your local paper session. For a
compiled run use `npm run build` then `npm run web:start`. Validate with
`npm run test-web` and `npm run test-mean`.

## Render paper preview

Create a separate **Free Web Service** in Render with the **Node** runtime.
Use the repository root and a branch containing the preview changes. Keep the
existing Novi Sites deployment and domain pointed at production.

| Render setting | Value |
| --- | --- |
| Build Command | `npm ci --include=dev && npm run build` |
| Start Command | `node dist/web/server.js` |
| Health Check Path | Leave blank to use TCP |

Set `NOVI_WEB_PASSWORD` in the Render dashboard to a long, randomly generated
password. Use `novi` as the username in the browser prompt. Render supplies
`RENDER`, `RENDER_EXTERNAL_HOSTNAME` and `PORT` automatically. Optionally set
`NODE_VERSION` to `22.22.2` to match the locally tested runtime. Store the preview
password in Render only. The preview needs no wallet, RPC, exchange, or Jupiter
credentials.

Open the Render-generated HTTPS URL. It serves the SOL paper dashboard at
`/` and `/paper`. Its authenticated routes are limited to the paper
dashboard, its assets, and the paper session API. The runner starts with
1,000 simulated USDC per session, and sessions reset after a service restart.
Free-tier cold starts can delay the first request.

### Public SOL paper trading

Use a separate Free Web Service for public access, with the same build and
start commands and `NOVI_WEB_PUBLIC_PAPER=true`. Leave that flag unset on
the password-protected preview. The public service uses its Render-generated
HTTPS hostname and needs no password or credentials. Wallet, checkout, and
real-order routes are unavailable.

Each browser session starts with 1,000 simulated USDC and is identified by a
server-issued, secure HTTP-only cookie. The public service allows three
concurrent runners. A runner is stopped after five minutes without a session
request, checked every 30 seconds. A service restart clears all sessions.
Publish the homepage link only after verifying the public Render URL.

### Optional email signup on the public Render app

The paper page links to `/email-signup` when server email settings are present.
Visitors can select SOL price alerts, Novi Daily, or both. A
confirmation link expires after one hour. The unsubscribe link removes both
topics and cancels any pending confirmation. Paper trading requires no signup.

To enable signup on the public service, attach a persistent disk to a paid,
single-instance Render web service and mount it at `/var/data`. Set
`NOVI_EMAIL_STORE=/var/data/novi-subscriptions.json`, `RESEND_API_KEY` to a
server-side Resend sending key, and `NOVI_EMAIL_FROM` to a sender on a domain
verified in Resend. Keep `NOVI_WEB_PUBLIC_PAPER=true` and the existing build
and start commands. Keep the subscription file private since it contains
email addresses and unsubscribe tokens.

To enable the private subscriber dashboard, set `NOVI_DAILY_ADMIN_PASSWORD`
on the public Render service to a unique random password of at least 24
characters. Visit `/admin/novi-daily` over HTTPS and sign in as
`vivienne@xcorp.sg` with that password. The dashboard shows confirmed Novi
Daily addresses only. It works with automatic delivery disabled.

Set `NOVI_EMAIL_DELIVERY_ENABLED=true` to start background delivery in the
same web process. Set `JUPITER_API_KEY` for production price requests and
`NOVI_SOLANA_RPC_URL` to a mainnet RPC that supports `getBlockTime`. Prices
are sampled once a minute. The monitor ignores quotes older than two
minutes and unavailable timestamps. It starts with a baseline, then emails
when successive observed prices cross the confirmed USD target in the
selected direction. It can miss movements between samples or while offline.
Subscribers with an older SOL subscription must submit and confirm a target.

Novi Daily requires its own confirmed opt-in. Each edition opens with one
reviewed crypto headline, its source, and a short explanation of why it
matters. The BTC and ETH snapshot shows Coinbase Exchange hourly closes in
USD, their 24-hour changes and the snapshot time in Singapore. The beginner
lesson uses a Bitcoin chart with 25 hourly closes and labels both endpoints.
Subscribers receive HTML and plain-text versions with an unsubscribe link.

Leave `NOVI_DAILY_SCHEDULE_ENABLED` unset to keep recurring editions off.
When enabled alongside `NOVI_EMAIL_DELIVERY_ENABLED`, the worker checks for
the daily edition during the 10:00 AM minute in `Asia/Singapore` (02:00 UTC).
If the worker misses that minute or the edition is incomplete, it skips that
date. It queues at most one message per confirmed address for each Singapore
date. Queued messages may retry with the same Resend idempotency key until
Singapore midnight. The worker rechecks consent before sending.

Set `NOVI_NEWS_FEED_URL` to an HTTPS JSON array from a trusted editorial
source. Each fact-checked entry needs `title`, `whyItMatters` (plain English,
up to 350 characters), `url` (original HTTPS source), and `publishedAt`
(ISO 8601 with timezone). Scheduled entries also require these fields.

| Field | Value |
| --- | --- |
| `editionDate` | Singapore edition date in `YYYY-MM-DD` format |
| `approved` | JSON boolean `true`, set by the reviewer after checking the story, lesson and link |
| `reviewedAt` | ISO 8601 timestamp with timezone, at or after the story's publication and before the send |
| `lesson` | Object with `title` and `text` tied to the story or chart |
| `fact` | Short, fact-checked crypto fact, up to 350 characters |
| `video` | Object with `title`, `channel`, `duration` (minutes:seconds), and a public `https://www.youtube.com/watch?v=...` URL |

Restrict write access to the editorial feed to reviewers. Reviewers verify the
original source and fact, check the beginner lesson, and play the video to
confirm it teaches a crypto or paper-trading concept covered in the lesson.
Rotate topics such as order books, fees, slippage, wallet safety and how
blockchains work. The worker skips candidates that repeat the previous
queued edition's source link, lesson title, crypto fact or YouTube video.
The email subject uses the edition date without a video suffix. The worker validates the approval fields and
selects the newest approved headline published in the preceding 24 hours.
It fetches and validates the latest completed BTC and ETH hourly closes
from Coinbase at send time. Missing approval, missing fields, incomplete
prices or an unavailable upstream service cause the worker to skip the
edition if the 10:00 AM window closes.

Before enabling production, verify signup, confirmation and unsubscribe on
the live HTTPS service. Run one always-on delivery worker with durable
subscription and delivery state, verified Resend credentials, and network
access to the editorial feed and Coinbase. The current in-process worker
also requires the configured HTTPS Solana RPC. Render Free spins down and
cannot reliably run this schedule. Either move to an always-on service
with a persistent disk, or implement shared durable storage and an
always-on worker before enabling the two delivery flags.

Run `npm run preview-email` for a local HTML preview that uses a historical
SEC announcement and recorded market prices. It fetches public Coinbase
prices and sends no email. After compilation, `node scripts/noviDailyPreview.mjs`
previews the current edition with the configured editorial feed. Its explicit
`--send-test <email>` option sends a one-off preview through a configured
Resend sender without creating a subscription or starting the schedule.

The delivery file (`NOVI_EMAIL_STORE` plus `.delivery`) shares the same
persistent disk. Keep one web instance. The durable queue retries with the
same Resend idempotency key for up to 23 hours. It drops older queued mail
to avoid resending after Resend's deduplication window.

Free Render services sleep after idle traffic and cannot mount a persistent
disk. For this setup, a paid Starter web service and a 1 GB disk start at
US$7.25/month on a Hobby workspace, excluding provider costs. The web
process runs both jobs, so it needs no separate Render cron service.

After compiling TypeScript, run `node scripts/emailSubscriptionsSelfTest.mjs`
and `node scripts/emailDeliverySelfTest.mjs` to test without sending real mail.
Run `node scripts/dailyLessonsSelfTest.mjs` to check the lesson rotation,
daily market observations and news selection without network access.

## Connected capabilities

The existing Node/TypeScript runtime is reused with built-in HTTP and vanilla
browser components, without new dependencies. `forward.jsonl` supplies latest
paper cash, positions, simulated fees, slippage, equity and events.
`forward-hourly.json` supplies recorded hourly observations. Incomplete hours
and missing hours break chart lines. Bybit public spot completed 5m/15m candles
are fetched on demand, server-side, using the existing provider. The prices are
native exchange SOL/ETH/BTC listings against USDT, not Solana wrapped tokens.
Price charts show completed candle closes. Recorded indicators and reasons are
displayed when available; no confidence scores are inferred.

P&L uses the runner's equity minus initial capital and neutral net cash flows.
Unrealized P&L uses current estimated liquidation proceeds minus remaining cost
and entry fee, including modeled exit costs. Realized P&L is total P&L less
unrealized P&L. Missing quote/cost data must remain unavailable. Valuations are
at the journal timestamp; after 30 seconds they are labelled stale. Paper fees
are assumptions, not an authenticated fee tier. Network costs and reserve are
zero for this exchange paper model, not a measured Solana fee balance.

Authenticated **Pause new trades** writes `web-pause.request`. The updated
spot runner checks it each loop, cancels any pending simulated entry and skips
new entry evaluations while continuing existing position management. It does
not stop the runner, liquidate holdings or cancel external automations. Restart
an older running process to load this change; do not launch a second session.
The website reports a request rather than claiming the runner acknowledged it.
To resume, intentionally remove this file in the selected paper session after
reviewing its state. Requests are idempotent and audited in `web-audit.jsonl`.
Frozen strategy settings remain read-only, consistent with the existing
experiment hash/recovery rules. The allocation calculator validates 1–20% and
previews an upper bound; it does not save settings. Use a new validated paper
experiment for changed rules.

## Missing integrations and live prerequisites

No actual exchange account, wallet balances, live fills, trade approval API,
automation adapter or restricted chat is connected. The repository's separate
Jupiter/Solana signing code and ClawPump automation/chat scripts are not called
by the website. ClawPump chat can cause real tool execution and is deliberately
unavailable here. No live or autonomous mode selector exists. External
automation status is unknown; disconnected is not an assertion that there are
no triggers. This website creates no persistent monitoring jobs. Runner PID
checks and fresh observation times inform status; browser refresh is display
only. No leveraged/perpetual functionality is exposed.

Before adding live trading: implement authenticated account fees, balances,
orders and fills; restricted authorized commands; fresh quote approval with
exact amounts, costs, slippage and minimum received; explicit autonomous limits;
server-side validation, durable idempotency and uncertain-outcome reconciliation;
venue protection and persistent scheduler/outage recovery. Retain supported
server-side signing and never accept wallet private keys in the browser. Add
an authenticated read-only automation adapter before exposing external status,
and verify action schemas and cancellation results before enabling controls.
Existing code alone does not establish these live safeguards.

## Security and deployment boundary

The server binds only to IPv4 loopback, validates Host and mutation Origin,
uses a server-only password, rate-limited login, random expiring HttpOnly
SameSite=Strict session cookies, and a restrictive CSP. It serves only three
explicit static paths and never serializes environment or signing secrets.
Sessions expire after eight hours and on restart; sign-out invalidates them.
Demo has no trading endpoint and its simulated interactions stay in browser
memory. No credentials are persisted in browser storage.

This is a local tool, not a public production deployment. Remote hosting needs
HTTPS/Secure cookies, managed identity, persistent audit storage and broader
access/security review. No real transactions or public deployment were made.
Layout includes mobile breakpoints, keyboard focus, dialog labels, live status
messages, and reduced-motion support. Browser rendering QA depends on an
available browser tool; build/API tests do not replace visual inspection.
