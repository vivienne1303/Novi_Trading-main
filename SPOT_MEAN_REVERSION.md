# Fee-aware Bollinger Bands + RSI paper strategy

## Capability audit and missing infrastructure

Current provider: Bybit public **spot** market data. Verified trading listings
are SOLUSDT (base SOL), ETHUSDT (base ETH) and BTCUSDT (base BTC), all quoted
in USDT. These are exchange spot asset listings, not wrapped/bridged BTC or
ETH token mints on Solana. No on-chain custody or withdrawal capability is
claimed. USDT was previously approved as the paper quote currency.

| Capability | Status |
| --- | --- |
| Historical/live completed OHLCV | Public Bybit spot candles; missing/gapped data rejects signals |
| Executable prices | Actual public spot best bid/ask and available top-level quantity |
| Order restrictions | Verified public amount minimum and base quantity increments |
| Actual account fee tier | **Unavailable**; user-approved paper assumption of 0.10% per side |
| Account balances, order status, confirmed venue fills | **Not connected**; simulated cash, IDs and fills only |
| Persistent tracking | Committed JSONL state, restart recovery, consumed signals and pending IDs |
| Continuous monitoring | Local process; verify its PID and latest observation timestamp |
| Reliable exchange stop-loss execution | **Not implemented**; local paper triggers depend on data/uptime |
| Venue-native protection | **Not connected**; no real order endpoint is called |

Public instrument metadata at setup: minimum order amount 5 USDT for all
three pairs. Quantity steps: SOL 0.0001, ETH 0.00001, BTC 0.000001. Restrictions
are queried again at forward startup. `capabilities.json` records the
verified instruments, missing account access, process PID and observation
timestamp. Its timestamp is a past observation, not a guarantee of liveness.

A future live implementation would require authenticated actual fees,
balances, fills and order reconciliation, plus native protective orders
and outage recovery. This request authorizes **paper only**. The current
implementation provides the paper workflow despite those missing live
capabilities; it cannot be promoted to live mode by passing a backtest.

## Exact frozen configuration

One $1,000 simulated USDT account; spot only, no shorts or leverage, at most
one position across all three assets. New entries are evaluated once per
new completed five-minute candle. Regime candles are fifteen minutes.

| Setting | Value |
| --- | --- |
| Bollinger Bands | SMA20 ±2 population standard deviations of 5m closes |
| RSI | 14 periods, Wilder smoothing |
| ATR | 14 periods, Wilder smoothing; first true-range average seeds the series |
| ADX | 14 periods, Wilder directional movement, true range and DX smoothing |
| History | At least 200 contiguous completed candles in each timeframe |
| Regime | Latest completed 15m ADX strictly below 20 |
| Shock exclusion | B high-low greater than 2.5 × ATR before B rejects the signal |
| Stop | min(low A, low B) −0.25 × ATR on B |
| Target | B's middle Bollinger Band, fixed for the position |
| Risk budget | 0.25% of current net equity, including estimated stop-exit costs |
| Position-value cap | 20% of net equity; available cash/reserves/minimums also apply |
| Entry deadline | 30 seconds, fixed maximum purchase price, no chasing |
| Position timeout | 60 minutes after first fill |
| Post-exit cooldown | 15 minutes across all assets |
| Daily entries | At most ten filled entries, Asia/Singapore calendar day |
| Daily loss pause | 1% of daily equity baseline, including unrealized P&L and fees |
| Consecutive loss pause | Sixty minutes after three net losing trades |
| Paper taker fee | User-approved **assumption**: 0.10% per side |
| Extra fill slippage | Assumed 0.02% per side |
| Historical spread | Assumed 0.02% total bid/ask spread |
| Fixed entry/exit platform/network costs | Explicitly zero for this exchange-spot paper model |
| Required quote reserve | Explicitly zero; cash still reserves trading fees |

The live adapter loads 200 native five-minute and 200 native fifteen-minute
candles per asset. The historical runner loads 3,030 warmup minute candles
and aggregates clock-aligned frames while using minute data for exits.
Indicators use the latest 200 candles of their timeframe, with documented
Wilder seeding. A partial
five- or fifteen-minute group never enters an indicator. No formed signal
is replayed after a long outage or after exit/failed entry. Paper cash-flow
adjustment supports neutral deposit/withdrawal accounting; no actual cash
flows or external transfer API are used in this experiment.

## Entry and economics

A is the previous completed 5m candle, B the latest. Require A close below
A's lower band and RSI A below 30. B must close above B's lower band, above
A's close, and recover to RSI above 30. Then apply the ADX, shock and cost
filters. This strategy does not retain the previous pullback trend or
volume rules and does not require a bullish BTC trend.

The executable entry estimate `E` is the current ask plus modeled entry
slippage. Stop `L` and target `M` are fixed from A/B; require `L < E < M`
and reject a current executable bid already below the stop.

```text
G = (M-E)/E
S = (E-L)/E
Require G >= 3*Cwin
Require (G-Cwin)/(S+Closs) >= 1.5
```

`E` already includes ask-side spread and entry slippage. Exits trigger
against executable bids at `L`/`M`, so those price components are not charged
again in `Cwin`/`Closs`. Costs include entry fees, exit fees/slippage scaled
to target/stop prices, any additional percentage platform costs and fixed
costs divided by proposed notional. Unknown/invalid costs reject the trade.
Fees are charged in quote-equivalent USDT, a paper accounting convention.

Sizing starts with the 20% equity and cash/reserve caps. With fixed costs
`F`, the analytical stop-risk bound is `(riskBudget-F)/(S+variableCloss)`.
This is the fixed-cost-aware solution of the requested sizing formula.
The engine rounds quantity down, recomputes costs at that actual value and
verifies the risk bound/minimum order amount again. Fixed costs are charged
once per entry/exit order, not once for every partial fill. Size is never
increased after a loss or after an initial order has been submitted.

Among eligible assets, rank by net reward-to-risk; ties prefer lower
target-exit cost, then a deterministic symbol order for exact ties. The
target is never raised to turn a failed cost test into a pass.

## Paper order handling and exits

Lifecycle: SCAN → ENTRY_PENDING → POSITION_OPEN → EXIT_PENDING → COOLDOWN.
Entry has a fixed ceiling and at least one second modeled latency. At
most 10% of observed top-of-book liquidity can fill per paper observation.
Unfilled entries expire at thirty seconds. A partial fill is immediately
protected locally and its remainder is cancelled early as a conservative
policy, rather than increasing exposure or averaging down.

After fill, recheck price, fees, costs and risk. Original stop and target
remain unchanged; better fills cannot move them. Invalid post-fill economics
queue a controlled exit and halt new entries. Missing/corrupt local
protective fields do the same. Native venue protection is unavailable;
these are simulated triggers, not exchange orders or guaranteed loss limits.

First exit condition wins: executable bid reaches stop or target, a newly
completed 5m close is below min(low A, low B), or sixty minutes have elapsed.
Existing exposure is still managed during entry pauses or another market's
data outage. Missing fresh executable data prevents invented fills. Exits
can exceed intended stops during gaps, insufficient liquidity or outages.

Order IDs, fills, partial quantities, consumed signals and limits persist.
Pending paper orders are reconciled with the saved ledger on resume; a
timeout never creates a duplicate order. After closing, related paper
orders are cleared and the simulated balance/inventory state is checked.
Actual venue reconciliation remains missing and is not falsely claimed.

## Validation and reports

Frozen baseline dates: December 1–15, 2025 and April 1–15, 2026, UTC,
end exclusive. Rules/dates were frozen before fetching results. They were
not used to select parameters for this implementation; prior inspection
by anyone cannot be proven. Each starts with fresh $1,000 paper cash.

Tests include combined selection, individual assets, cash, full-account
buy-and-hold and a 20%-invested/80%-cash benchmark. Historical spot minute
data provides finer exit checks than the 5m signals. If both stop and
target touch in a minute, stop is counted first. Stop gaps use the worse
open. Spread, subsecond latency, available liquidity and fills are modeled,
not observed historical order-book executions. Terminal benchmark/portfolio
closes explicitly assume sufficient liquidity where minimums allow it.

One-at-a-time sensitivity tests use band deviations 1.8/2.2, ADX thresholds
18/22 and RSI levels 28/32. These are descriptive checks, not a sweep to
select a profitable rule. The paper runner always keeps baseline settings.
Aim for 200 simulated trades across conditions; zero or sparse samples
cannot establish an edge. Earlier screening thresholds (positive windows,
profit factor >1.2, drawdown <5%) remain reported, never authorizing live mode.

Reports include net returns, win rate, average net wins/losses, profit
factor, drawdown, asset/regime results, benchmarks, sensitivity and rejection
counts. When no trades exist, rates/averages/profit factor are unavailable;
zero drawdown from holding cash is not evidence of a profitable strategy.

```powershell
npm.cmd run test-mean
npm.cmd run spot-backtest -- --session novi-spot-mean-v2 --strategy mean-reversion
npm.cmd run paper-spot -- --session novi-spot-mean-v2 --days 21
npm.cmd run spot-report -- --session novi-spot-mean-v2
npm.cmd run spot-stop -- --session novi-spot-mean-v2
```

The default spot CLI now selects this session; named older sessions retain
their original frozen rules. Do not launch another copy of an active
session. A stopped process preserves positions; resume maintains its
original deadline and pending IDs. Keep the machine awake and online;
no Windows service or automatic reboot restart is installed.

Files: `paper-logs/spot/novi-spot-mean-v2/`. `capabilities.json` holds the audit;
`rules.json` the frozen baseline; `backtest-results.json` includes all
results/sensitivities; hourly CSV/JSON and journals preserve observations.
`forward.jsonl` is authoritative for recovery. `forward-screening.json`
holds current evidence. Incomplete hours/outages are flagged.

Every completed-candle evaluation emits WAIT, PAPER_BUY, HOLD, PAPER_EXIT
or PAUSED, followed by asset, completed candle timestamp, indicator readings,
entry/stop/target, size, Cwin/Closs, net ratio and reason. `none`/`unknown`
means no proposed trade or unavailable information, not a fabricated value.
PAPER_BUY with an explicit pending reason is not a confirmed fill; a separate
fill event confirms the simulated quantity. Fill/exit events also emit
evaluation lines. Raw quotes and paper assumptions remain distinguishable.

```powershell
Get-Content paper-logs/spot/novi-spot-mean-v2/console.log -Tail 10 -Wait
```

References requested by the user:
[Kraken, section 8: mean reversion](https://www.kraken.com/learn/day-trading-strategies),
[Binance: Bollinger Bands](https://www.binance.com/en/academy/glossary/bollinger-bands).
These educational references do not validate this strategy's profitability.
