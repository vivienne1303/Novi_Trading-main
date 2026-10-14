# Set up Novi's Solana RPC endpoint

An RPC endpoint lets the backend read Solana transactions and balances.
It is not a wallet, a seed phrase, or permission to spend funds.

## 1. Create the endpoint

1. Open https://dashboard.helius.dev/ and create or sign in to your account.
2. Open the dashboard's API Keys section and create/copy a key for Novi.
3. Copy the **Solana mainnet** RPC endpoint associated with that key. The
   Helius URL format is `https://mainnet.helius-rpc.com/?api-key=YOUR_KEY`.
4. Keep the complete URL private. Check your selected plan's request limits
   and transaction-history retention before relying on it for payments.
   Another provider is fine if it supports standard Solana mainnet JSON-RPC.

Provider reference: https://www.helius.dev/blog/faster-getprogramaccounts

## 2. Add it to your local server environment

Open `C:\UnityProj\Novi_Trading-main\.env` in VS Code. Add one line or
update the existing line with this name:

```dotenv
NOVI_SOLANA_RPC_URL=https://mainnet.helius-rpc.com/?api-key=YOUR_ACTUAL_KEY
```

Replace `YOUR_ACTUAL_KEY` with your key and save. Avoid duplicate definitions.
Keep your existing trading settings. Do not put the URL in `web/app.js`,
`web/membership.js`, hosted source assets, Git commits or chat messages.
The repository ignores `.env`.

## 3. Check the endpoint

From a PowerShell terminal in the repository root:

```powershell
npm.cmd run check-solana-rpc
```

The check uses read-only `getGenesisHash`, `getSlot`,
`getSignaturesForAddress`, and, if recipient history exists, `getTransaction`.
It rejects non-mainnet endpoints. It never prints your endpoint or API key.
Successful output identifies Solana mainnet and a finalized slot. If there
is no recipient history, or the provider cannot retrieve the latest
transaction, historical lookup remains unverified; this is reported rather
than treated as payment success.

Common issues:

- Variable missing: confirm the file is named `.env`, not `.env.txt`, and
  run the command from the project root.
- Network/credential/quota failure: verify the full URL and API key in the
  provider dashboard. The script intentionally hides provider error text
  because it can include credentials.
- Wrong network: copy the mainnet endpoint rather than devnet/testnet.

## 4. Understand local versus hosted configuration

The published website currently serves static assets. Saving this variable
on your PC **does not configure the hosted site**. A future hosted payment
backend must receive it as a server-side runtime secret through Sites;
do not upload `.env`. That backend also needs persistent invoices, payment
receipts and verified wallet identities. No hosted RPC secret has been set
by this change.

After the local check succeeds, reply “RPC check passed.” There is no need
to paste the URL or key.

## Revocable unattended trading: implementation status

`src/web/tradingPermission.ts` is an executable **reference policy prototype**.
It checks owner revocation, executor identity, nonce/replay, expiration,
per-asset per-trade and total spend caps, asset/program allowlists,
destination ownership, quote expiry and minimum-output slippage constraints.
It reserves spend conservatively. It is not durable concurrent accounting,
verified quote pricing, an on-chain vault or actual trading authorization.
The customer-execution function still throws instead of using a server key.

Run:

```powershell
npm.cmd run test-permissions
```

These tests validate the prototype only. This Windows environment currently
has Solana CLI but lacks Rust and Anchor. Full implementation still requires
a compile/run toolchain, a real permission/vault program, transaction-level
tests, devnet integration and Jupiter CPI-compatible routing. Passing these
JavaScript tests does not make customer funds ready for mainnet execution.

Official Windows toolchain setup uses WSL:
https://www.anchor-lang.com/docs/installation
and https://solana.com/docs/intro/installation.
Installing WSL can require administrator access and a reboot; it has not
been installed or configured by this change.

Checkout remains disabled while the promised unattended service cannot be
provided. A direct transfer to the receiving wallet cannot currently
activate a subscription. There is no real payment or live customer trade.
