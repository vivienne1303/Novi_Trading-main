# Novi unattended vault integration

Implemented on October 30, 2026. The owner vault controls were published as Site
version 13 at `https://novi.quest/vault.html`. Automatic execution is still off
pending the owner's vault, limits, trading rules and dedicated executor setup.
No real wallet was connected, signed, funded or traded by the assistant.

Novi uses a separate Swig smart wallet. Phantom retains its ordinary root
authority. A second, session-based role can authorize a dedicated Novi executor
for Jupiter swaps. The owner can remove that role and can withdraw USDC or WSOL
without the executor. Never export a Phantom private key to Novi.

## Available locally

- `npm run web`, then open `http://127.0.0.1:3000/vault`.
- Connect Phantom explicitly. Sign in with the existing local dashboard password
  to prepare actions or inspect public vault state. The local login is operator
  authentication, not customer wallet authentication.
- Create an empty vault; add an inactive limited role; activate its session;
  revoke its role; withdraw native USDC or wrapped SOL to the owner.
- Action previews build unsigned transactions. Owner approval is disabled unless
  `NOVI_VAULT_OWNER_ACTIONS=true` is explicitly configured later. Connecting,
  previewing or approving an owner action never starts the trading runner.
- The separate runner polls explicit SOL/USDC price rules. Each rule executes
  once; optional dependencies wait for a prior rule's finalized success.

This is an initial operator-controlled integration. It does not implement the
website's proposed Bollinger/RSI strategy, subscription service, stop-loss
management or customer deployment. Existing paper demo values remain separate.

## Configuration without activation

Copy the following names into your local secret configuration only when ready.
No `.env` file has been edited for you:

```dotenv
NOVI_VAULT_OWNER_ACTIONS=false
NOVI_VAULT_LIVE_ENABLED=false
NOVI_VAULT_RPC_URL=
NOVI_VAULT_EXECUTOR_PUBLIC_KEY=
# Only a separate executor key, never the Phantom owner's key:
NOVI_VAULT_EXECUTOR_SECRET_KEY=
# Optional Jupiter API key for higher request limits:
JUPITER_API_KEY=
```

The RPC must have the Solana mainnet genesis hash. Owner-action builders and the
runner check it. No RPC requests are made by the test suite.

`NOVI_VAULT_EXECUTOR_PUBLIC_KEY` is public and appears in local controls. No
secret key is returned by an HTTP route. The runner loads the dedicated secret
only with `--live`; it never falls back to `WALLET_SECRET_KEY`.

## Owner lifecycle for later testing

1. Configure the RPC and a dedicated executor public key. Keep live execution
   disabled. Preview creation of an empty vault.
2. When separately ready to sign owner transactions, enable owner actions.
   Create the vault in Phantom and confirm finality. Use its **config address**
   in the page; inspect it to obtain the separate wallet and token addresses.
3. Add an inactive limited role with the chosen tier. The transaction also
   initializes USDC and WSOL token accounts with owner-paid rent. Inspect roles
   after finality and record the new role ID.
4. Activate that role for the dedicated executor. This requires another owner
   signature. Expiry is at most **1,000,000 slots**, not a fixed seven-day period.
5. Deposits are a separate owner action outside this UI. Initially use no funds.
   USDC/WSOL must go to the inspected vault token accounts; native SOL is not
   automatically wrapped. The executor requires its own transaction-fee SOL.
6. Before any funded use, verify the deployed program/version, upgrade authority,
   applicable audit coverage, revocation and withdrawal behavior, swap CPI and
   simulation on a chain test setup. The automated checks here mock RPC; they do
   not prove deployed-program compatibility or economic safety.

Swig program: `swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB`.
SDK pinned to `@swig-wallet/classic@2.2.0`. No Swig program was deployed by Novi.

## Automation configuration

Create a local JSON file after the vault addresses are known. These placeholders
must be replaced. Set your own positive price thresholds and future expiry;
they are deliberately left unspecified here. Amounts are atomic token units.

```json
{
  "vault": {
    "owner": "PHANTOM_OWNER_PUBLIC_KEY",
    "vault": "SWIG_CONFIG_ADDRESS",
    "roleId": 1,
    "executor": "DEDICATED_EXECUTOR_PUBLIC_KEY",
    "tier": "low",
    "expiresAt": 0,
    "enabled": false
  },
  "pollSeconds": 30,
  "rules": [
    { "id": "campaign-1-entry", "side": "buy", "amount": "1000000", "solUsdAtOrBelow": 0 },
    { "id": "campaign-1-exit", "side": "sell", "amount": "10000000", "solUsdAtOrAbove": 0, "afterOrderId": "campaign-1-entry" }
  ]
}
```

The example buy is 1 USDC; the example sell is 0.01 WSOL. The exit is a fixed
quantity, not a dynamically sized full-position exit. It is not a stop-loss.
Choose quantities only after checking holdings and limits. USDC quote prices
are not a guaranteed USD valuation.

Commands for validation and previews:

```powershell
npm run vault-runner -- .\vault-config.json --check
npm run vault-runner -- .\vault-config.json --once
```

`--check` is offline. The second command reads chain state, requests a Jupiter
quote and simulates an unsigned swap when its price condition passes. It never
loads a signer or submits a transaction. Without `--once`, preview mode polls.

For later activation, all three opt-ins are required: `vault.enabled=true` in
the JSON file, `NOVI_VAULT_LIVE_ENABLED=true`, and `--live` on the runner command.
The executor must also match the configured public key and active on-chain
session. No activation command has been run.

## Limits and recovery

| Tier | Per buy / aggregate USDC | Per sell / aggregate WSOL |
| --- | --- | --- |
| Low | 25 / 100 | 0.25 / 1 |
| Medium | 50 / 250 | 0.5 / 2.5 |
| High | 100 / 500 | 1 / 5 |

Swig roles grant only Jupiter program access and two finite token allowances.
They grant no authority management, direct System/Token program access,
unlimited spending, subaccount control or native SOL spending. The owner keeps
root authority. Removing the session role revokes future use after processing
on chain; an already submitted transaction may still execute first.

**Enforcement boundary:** Swig enforces aggregate token allowances and slot
expiry. Novi separately checks gross input turnover, per-order caps, calendar
expiry, allowed assets, output destination via simulated balances, 0.5% slippage
and 0.5% price impact. Jupiter's swap instruction supplies its minimum output.
These software checks do not constitute a custom on-chain price/destination
guard. A compromised executor can misuse its remaining Swig allowance through
Jupiter. This does not satisfy every stronger chain-enforcement requirement in
the public service launch proposal; keep public trading and checkout disabled.

Execution uses Jupiter V2 `/build`, wraps the swap in Swig, fetches lookup tables
from RPC, simulates, re-reads permissions, signs and durably records its signature
before one submission. Rejected or uncertain attempts retain reserved budgets.
There is no automatic retry or resubmission. Pending/unknown orders block further
swaps until their recorded signatures are reconciled to finalized outcomes.

```powershell
npm run vault-runner -- .\vault-config.json --pause
npm run vault-runner -- .\vault-config.json --reconcile
```

Pause is a persistent local `PAUSED` file. It blocks buys and sells; it does not
revoke chain authority. After checking chain history and resolving outstanding
orders, the operator may remove that file explicitly to resume a future run.
SIGINT/SIGTERM also set it. A crash may leave `swig-execution.lock`; reconcile
chain history manually before removing a crash lock. Unknown signatures that
never finalize require operator investigation, not a new order ID to retry.

Receipts live in `paper-logs/customer-vaults/<config-address>/swig-orders.json`.
Preserve this directory across restarts and configuration changes. Use one
process on one durable local filesystem; this is not a distributed scheduler.
Gross budgets conservatively accumulate for the directory without automatic
renewal/reset. Do not delete receipts to bypass caps or repeat a rule.

## Verification and remaining deployment work

`npm run test-vault`, `npm run test-customer-trading`, `npm run test-permissions`
and `npm run test-web` cover SDK transaction building, mock chain behavior,
default signing/execution gates, caps, changed permissions, simulation failure,
durable signatures, replay protection, unknown sends and local authentication.
The browser bundle is exercised with a mock DOM/Phantom provider. The browser
access host was unavailable for visual and real-extension verification.

The dependency audit currently reports 18 findings (6 high, 12 moderate),
including upstream/existing Solana and MCP dependency paths. These findings
were not resolved by forcing unrelated major upgrades in this change.

The live website now includes browser-based owner controls at `/vault.html`.
These call the chosen mainnet RPC directly and require Phantom approval for
each owner transaction. No local dashboard password or executor secret is sent
to the website. Public controls can create an empty vault before a runner is
configured. Publishing these controls does not deploy or activate the runner.
Customer access isolation,
wallet ownership authentication, subscription entitlements, production hosting,
distributed storage, real wallet QA and chain integration tests remain separate
launch work. No public wallet execution endpoint is exposed.

References: [Swig protocol](https://github.com/anagrambuild/swig-wallet),
[Swig Jupiter composition](https://build.onswig.com/examples/swap),
[Swig sessions](https://build.onswig.com/examples/sessions),
[Jupiter V2 build API](https://developers.jup.ag/docs/api-reference/swap/build).
