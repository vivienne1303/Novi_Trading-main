# Novi customer service launch

Domain and TLS are active at https://novi.quest as of October 14, 2026.
The deployed Site is public and static. Wallet connection shares an address;
it is neither wallet authentication nor permission to trade.

The selected product is unattended Solana spot trading with revocable limits.
Swig has been selected for an initial local owner-controlled integration.
See `NOVI_VAULT_SETUP.md` for the implemented unsigned Phantom owner actions,
Jupiter execution path, preview runner and their enforcement limitations.
Owner vault controls are now published at https://novi.quest/vault.html as Site
version 13 (October 30, 2026). The unattended runner has not been deployed or
activated; it awaits the owner's public vault details, approved limits/rules
and dedicated executor setup. Checkout must remain disabled until
service delivery is available. Existing paper results do not validate a live strategy.

## Integration boundary

The local Swig runner is an explicit-price-rule pilot, separate from the public
service and the proposed strategy below. It uses slot-based session expiry and
software per-order/price checks; it does not implement every proposed on-chain
constraint or portfolio/strategy control. The hosted static Site now provides
browser-based owner actions through Phantom; no server executor is included.

## Proposed pilot configuration

These are product starting settings, not validated financial recommendations
or active execution policies. Published in the website's wallet section.

| Limit | Low | Medium | High |
| --- | --- | --- | --- |
| Per buy, USDC | 25 | 50 | 100 |
| Cumulative buys per 7 days, USDC | 100 | 250 | 500 |
| Per sell, SOL | 0.25 | 0.5 | 1 |
| Cumulative sells per 7 days, SOL | 1 | 2.5 | 5 |
| Position allocation, % of starting authorized portfolio | 5 | 10 | 15 |
| Planned entry loss before costs, % of starting portfolio | 0.25 | 0.5 | 0.75 |
| Stop distance, % | 2 | 3 | 4 |
| Profit target distance, % | 4 | 6 | 8 |
| UTC daily net loss pause, % of start-of-day portfolio | 1 | 2 | 3 |
| Maximum new entries per UTC day | 2 | 3 | 4 |

All tiers allow only native USDC and SOL/WSOL, with 0.5% maximum slippage,
one open position, and authorization expiring 7 x 24 hours after approval.
Buy turnover includes reinvested proceeds. Sell caps are separate and can
prevent automated exits if exhausted. Owners must retain a withdrawal path.

Entry uses completed 5-minute Bollinger(20,2) lower-band re-entry and RSI(14)
recovery through 30, with completed 15-minute ADX(14) below 20 and 200
contiguous candles per timeframe. Skip shock candles over 2.5 x prior ATR(14),
data older than 30 seconds, price impact over 0.5%, or gross reward below
3 x estimated round-trip costs. Cooldown is 30 minutes after a close.
Exit at the stop, profit target or 4-hour timeout. Exit polling is proposed
at 15 seconds; it is not currently running. Stops are not guaranteed loss
limits. Authorization expiry/revocation blocks automated exits too.

Size buys by the minimum of per-buy cap, allocation cap, planned risk divided
by stop distance, available funds and remaining spend allowance. Apply
SOL sell caps independently. The vault must enforce token-denominated caps;
portfolio loss/allocation calculations require a verified price source.

### Vault adapter status

`src/web/customerTrading.ts` now provides an operator-side execution controller.
It defaults to disabled and paused, requires an explicitly supplied mainnet
vault adapter, reads chain permissions before and after simulation, and records
an order durably before submission. Orders are never automatically resubmitted.
Unsettled orders block further execution; submission errors pause the controller.
Finality reconciliation is available for recorded signatures. An unknown outcome
without a signature requires manual inspection of chain history and vault nonce.
Process restart returns the controller to paused. A crash can leave an execution
lock: reconcile chain state before manually removing it. Use one durable directory
and one operator process; this file journal is not a distributed database.

Run `npm run test-customer-trading` for network-free mock-adapter checks.
This controller is not wired to public HTTP routes, Phantom, or a strategy runner.
It does not make the deployed Site capable of trading yet. Phantom-assisted
signing requires individual transaction approval. The separate Swig integration
in `src/web/swigVault.ts` and `src/web/swigTrading.ts` now implements owner-signed
session lifecycle builders and a disabled-by-default execution path, without
claiming to satisfy this stronger prototype interface. No live enablement or
wallet funding was performed.

`src/web/tradingPermission.ts` declares `CustomerVaultAdapter` for chain reads,
simulation, execution, finality reconciliation and owner-signed revocation.
Its policy checks are a reference model, not deployed chain enforcement.
`executeCustomerTrade()` still rejects all customer execution.

The chosen vault must enforce approved mints and swap programs, destination
ownership, per-trade and cumulative spending limits, nonce/replay protection,
expiry, slippage and immediate owner revocation. A plain token delegation
does not enforce this whole policy. Never route customer orders through the
standalone bot's WALLET_SECRET_KEY.

## Required implementation sequence

1. Select an existing permission/vault program compatible with Jupiter swaps,
   or commission and review one. Record its public program ID, deployment
   network, upgrade authority, review report and withdrawal/revocation design.
   Confirm that execution cannot redirect proceeds outside the user's vault.
2. Agree numerical Low/Medium/High limits and permitted tokens. Test each
   strategy on the actual Solana assets and costs. Current UI tiers have no
   executable numerical configuration.
3. Migrate the hosted static Site to a server deployment with durable D1
   storage. Preserve Site identity, domain and public audience. Implement
   authenticated, user-scoped records and wallet proof using a signed,
   expiring, single-use challenge bound to this origin and user. Connecting
   an extension alone must not prove ownership.
4. Configure mainnet RPC and Jupiter API credentials through Sites runtime
   secrets. Verify the mainnet genesis hash; do not expose API keys to clients.
   Use current Jupiter API documentation, not retired endpoint examples.
5. Implement durable invoices and transaction receipts. Verify finalized
   mainnet USDC payments using the existing verification component, bind
   each reference to the authenticated wallet, and issue an entitlement
   atomically with globally unique transaction-signature deduplication.
   Persist calendar-month renewal and expiry. Accept no payments before
   trading delivery is enabled.
6. Implement the adapter and a durable scheduler. Atomically reserve orders
   and budgets before submission, re-read chain permissions, simulate,
   submit once, reconcile ambiguous submissions and finalized transactions,
   and recover after restart without duplicate swaps. Record all outcomes.
7. Provide customer balances, subscription status, permission caps/expiry,
   order history, pause, withdrawal and owner-signed on-chain revocation.
   Explain that pausing new orders differs from revoking spending authority.
8. Verify on a test deployment: ownership proof replay, cross-user access,
   duplicate payments, invoice expiry, failed swaps, stale quotes, RPC
   failure, restart recovery, revoked/expired permissions and breached caps.
   Complete wallet-browser and mobile QA. Then use a bounded mainnet pilot
   with explicit owner-funded test authorization before enabling customers.
9. Supply operator identity, support contact, actual data-retention policy,
   billing/refund rules and service terms; publish accurate policies before
   collecting payments. Set monitoring and incident response ownership.

## Current verification

DNS and the Sites custom-domain API confirm active domain and SSL.
Local policy regression tests cover malformed expiry/amounts, caps, replay,
revocation, slippage, and asset/program/destination restrictions.
No customer vault, payment entitlement store, trading scheduler or mainnet
customer execution has been deployed. No customer funds were moved.

## Public resources

- Jupiter swap API: https://developers.jup.ag/docs/swap
- Solana delegate scope: https://solana.com/docs/tokens/basics/approve-delegate
- Solana subscription architecture: https://solana.com/docs/payments/subscriptions/overview
