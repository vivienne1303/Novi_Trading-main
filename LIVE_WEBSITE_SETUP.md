# Novi live website setup

Detailed RPC setup: [SOLANA_RPC_SETUP.md](SOLANA_RPC_SETUP.md).
The revocable-permission reference policy is in `src/web/tradingPermission.ts`;
it is unit-tested but is not a deployed Solana vault or customer execution adapter.

Live public URL: https://novi.quest

Custom domain and HTTPS are active. The generated chatgpt.site address remains
an alternate hosted address. Customer service launch dependencies and the
vault integration sequence are documented in [CUSTOMER_SERVICE_LAUNCH.md](CUSTOMER_SERVICE_LAUNCH.md).

Published through the Sites plugin, version 1, October 14, 2026.
The public URL works without running your laptop. Anyone with the URL can
visit. This is the hosted web interface, not an activated trading service.

## What works now

- Black-and-pink landing page and interactive, clearly labeled demo.
- Phantom and Solflare browser-extension address connection.
- Low, medium, and high risk/reward selection previews.
- Published subscription terms: 20 USDC per calendar month, manual renewal,
  recipient `BjE9givgn76we7v5tFAWe8km5wyP7cnaWDZqGm3ZGz5N`.

No hosting account, DNS change or server password is required to view this
URL. In a browser with Phantom or Solflare installed, select the wallet and
approve its connection prompt. No transaction is signed. Browser-extension
interaction and responsive appearance have not been visually tested here.

## What you need to arrange for actual service

| Part | Your setup | Implementation still needed |
| --- | --- | --- |
| Receiving wallet | Confirm you control the specified public address; never share its private key | Invoice creation, reference-based finalized mainnet payment lookup, durable receipt deduplication and wallet-bound entitlement activation |
| Solana RPC | Create a mainnet RPC endpoint with adequate transaction-history access (e.g. your chosen RPC provider); keep its API key in server-only secret storage | Genesis verification, reliable finality lookup, balance and transaction monitoring, retry handling |
| Jupiter | Obtain a Jupiter API key in the provider's developer portal; keep it server-only | Execution adapter compatible with the selected permission/vault design, quote validation, simulation and transaction reconciliation |
| Revocable authority | Select or commission an on-chain vault/session-permission integration; users approve their own bounded authorization | Enforce asset/program allowlist, per-trade and total spend, slippage, expiry and revocation on chain; isolated user positions |
| Risk tiers | Specify intended allocation, loss, spending and duration limits; validate each tier in paper experiments | Apply validated limits in both permission enforcement and portfolio monitoring; current selections are previews |
| Trading worker and storage | Arrange always-on hosting and durable database access, independent of your laptop | Multi-user scheduler, wallet authentication, persistent invoices/receipts/entitlements, order reservations and recovery |
| Optional branding | Choose a custom domain if desired | Check host support before changing DNS; the supplied hosted URL already works |

RPC and Jupiter credentials are **not required for the current public preview**.
Setting API keys alone will not enable checkout or autonomous trading.
The existing `WALLET_SECRET_KEY` signer belongs to the standalone bot; do not
use it to impersonate customer wallets or ask customers to export keys.
Do not send subscription payments manually yet: checkout is unavailable and
a direct transfer currently cannot activate service.

## Where the parts live

| File | Purpose |
| --- | --- |
| `src/web/product.ts` | Subscription constants, calendar-month calculation and payment-verification component; availability remains disabled |
| `web/membership.js` | Wallet connection, risk-tier preview and subscription UI |
| `src/web/server.ts` | Local password-protected paper dashboard, product API and disabled checkout/authorization routes |
| `.env.web.example` | Local dashboard password/port/session settings only; not cloud trading or payment setup |
| `sites/novi-web/source/` | Isolated source snapshot used by the hosted interface |
| `sites/novi-web/build.mjs` | Creates hosted assets, labels the preview and replaces local password login with backend-status explanation |
| `sites/novi-web/.openai/hosting.json` | Persisted Site identity; reuse for subsequent deployments |

The public static deployment serves no private journal or local account API.
Its demo charts are illustrative. Connecting a wallet does not bind that
address to the owner's Bybit paper session. No `.env`, wallet keys, private
trading logs or repository history were uploaded.

## Local dashboard and future updates

The local dashboard remains available with `npm.cmd run web` at
http://127.0.0.1:3000. Its password is set using `NOVI_WEB_PASSWORD`; keep
that password out of the public frontend. The running local paper agent is
independent of the hosted site.

For frontend updates, copy the four approved `web/` files into
`sites/novi-web/source/`, run its build, validate generated JavaScript, and
publish through the Sites source helper using the existing project ID.
Do not replace the isolated source with the entire trading repository.

Checks passed: hosted build and JavaScript syntax; local website API/security
tests, wallet UI unit tests and subscription-verification unit tests were
completed earlier. Sites returned a successful production deployment. No
real payment, delegated permission or customer trade has been exercised.
