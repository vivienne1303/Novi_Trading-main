# Fee-aware spot pullback paper experiment

This implements the user-supplied trend/dip/recovery rules using Bybit
SOLUSDT, ETHUSDT and BTCUSDT **spot** markets. USDT is the supported quote
equivalent; it is not guaranteed to equal USD/USDC. No leverage, shorts,
perpetual funding, real orders, wallet access or account API keys are used.
Only the strongest qualifying setup may hold a position at a time.

The user approved an assumed 0.10% taker fee per side for paper testing.
It is **not an authenticated actual account fee tier**. Additional assumed
slippage is 0.02% per side. Live spread is taken from actual spot bid/ask
books; historical spread is assumed 0.02% round trip. Bybit exchange spot
execution has no blockchain network/priority fee in this model; extra
platform costs are set to zero. No maker-fee discount is assumed for a
marketable limit order.

## Commands

```powershell
npm.cmd run test-spot
npm.cmd run spot-backtest -- --session novi-spot-pullback-v1
npm.cmd run paper-spot -- --session novi-spot-pullback-v1 --days 21
npm.cmd run spot-report -- --session novi-spot-pullback-v1
```

Use `--once` on `paper-spot` for one connectivity observation. Stop a
foreground process with Ctrl+C, or request a background stop with:

```powershell
npm.cmd run spot-stop -- --session novi-spot-pullback-v1
```

Stopping preserves the simulated account and any position; it does not
invent a closing fill. Resume with the same `paper-spot` command. The
original 21-day deadline, pending order IDs, quantities, daily limits and
loss streak survive restart. A lock prevents two copies of the same session.
Keep the machine awake with internet access. A reboot requires manual resume.

## Exact signal and exit rules

Signals use only completed one-minute candles. Completed five-minute
candles are aggregated on UTC five-minute boundaries; incomplete groups
never enter the trend indicators. Retained history is 300 one-minute
candles. EMAs initialize from the first retained close. ATR14 uses true
range with Wilder smoothing seeded by the first fourteen true ranges.

Entry requires all of the supplied filters: 5m EMA20 above EMA50, EMA20
above its value three completed bars ago, last 5m close above EMA20; a touch
below the 1m EMA20 within three candles; recovery above EMA20 and the
previous high; volume above the median of the prior twenty candles;
recovery no more than 0.5 ATR above EMA20. SOL/ETH also need BTC's completed
5m EMA20 above EMA50. No additional entry is allowed while inventory exists.

The proposed executable entry includes the current ask plus extra slippage.
`C` is round-trip fee + spread + slippage + specified extra costs as a
fraction of notional. Bid/ask spread is not separately deducted from the
ledger again. The stop is the lower of entry minus one ATR and the last
three candles' low minus 0.1 ATR. `S` is its fractional distance from entry.

```text
T = max(3*C, C + 1.5*(S+C))
value = min(equity*0.0025/(S+C), equity*0.20, available cash after entry fees)
```

Targets wider than three ATR are rejected. Recent resistance is defined
conservatively as the nearest prior candle high above the recovery close
in the preceding sixty minutes; a level before the target rejects entry.
This is an explicit implementation of the otherwise unspecified resistance
lookback. Rank qualifying assets by `(T-C)/C`, using a symbol tie-break
only when scores are exactly equal. Do not preferentially select SOL.

Stops and targets use executable bids. Exit earlier on two completed 1m
closes below EMA20 or twenty minutes since the first fill. No averaging
down. Global cooldown is five minutes after a completed exit. Three net
losses in succession trigger a sixty-minute pause. New entries pause at
1% daily net-equity loss (including paid and estimated exit costs) or ten
filled entries per UTC day; existing exposure remains managed. UTC day
equity is estimated from the previous observation at the boundary.
Stops and sizing are intended limits, not guarantees against gaps/outages.

## Paper order lifecycle

`SCAN -> ENTRY_PENDING -> POSITION_OPEN -> EXIT_PENDING -> COOLDOWN`.

- Entry is a simulated marketable limit with a fixed price ceiling.
  It waits at least one second before filling and is cancelled after
  fifteen seconds. No raising the ceiling to chase an unfilled order.
- Costs, protective prices and risk sizing are recalculated before a fill.
  Quantity cannot exceed the initial request or instrument minimum/precision
  rules. Sizing checks both entry and stop notional against the minimum.
- At most 10% of observed top-of-book quantity is available to a simulated
  fill. Partial entry inventory gets a stop and target immediately; its
  unfilled remainder is cancelled to avoid later averaging down.
- Simulated exit orders retain their ID through partial fills and retries.
  Min-order amounts and residual dust are considered. Insufficient
  executable liquidity leaves the order pending, not falsely filled.
- Paper fees are charged in quote-equivalent USDT on both legs. Actual
  Bybit commission assets can differ; this is an accounting approximation.
- No exchange order endpoint is called. Reconciliation checks the simulated
  cash/inventory/protection state, not real exchange balances. Native
  exchange protection and authenticated fee/balance/order reconciliation
  would be required for a separate future live implementation.
- Stale or missing data blocks entries. Available fresh books still manage
  held inventory when another market or candle fetch fails. Live requests
  have short bounded timeouts; outages can prevent protective exits.

## Historical simulation and evidence

Frozen validation windows are November 1–15, 2025 and May 1–15, 2026, UTC,
end exclusive. Each starts with $1,000 paper cash. The combined selector and
SOL/ETH/BTC separately are all tested, with BTC trend data retained for
each individual asset test. These dates were not used to adjust parameters;
prior inspection by anyone cannot be guaranteed.

Historical fills use the first post-signal minute open as a latency proxy,
an assumed spread and at most 0.1% of that minute's volume. That volume is
an execution-model assumption rather than information used by the signal.
No historical order book or true subsecond chronology is available. A
touched entry price alone never guarantees a fill. Minute OHLC checks
stop first when stop and target both touch; stops gap at the worse open.
Final-period inventory receives a labelled terminal liquidity assumption
where a compliant close is possible; remaining inventory stays visible.
These assumptions are not an exchange-accurate simulator or actual returns.

The report evaluates the requested screening gate: at least 200 combined
closed trades, positive net results in both frozen validation periods,
profit factor above 1.2 from net closed-trade P&L, and drawdown below 5%.
Forward evidence is recorded separately and cannot promote the agent to
live trading. No live execution exists, regardless of screening results.
Zero-trade windows explicitly fail the trade-count and profitability gates.

## Artifacts and monitoring

Files are under `paper-logs/spot/novi-spot-pullback-v1/`:

- `rules.json`: rules/fees frozen before retrieving history.
- `backtest-results.json`: combined and individual results, rejection counts,
  net profit factor, screening gate and simulation limitations.
- `historical-*-hourly.csv` / `.json`: net hourly returns, fees and drawdown.
- `historical-*.jsonl`: signal/rejection/order/fill/result records.
- `forward.jsonl`: committed account state and every paper order event.
- `forward-hourly.csv` / `.json`: observed forward returns and coverage.
- `forward-screening.json`: historical gate plus current forward evidence.
- `console.log` / `errors.log`: background output when launched with redirects.

```powershell
Get-Content paper-logs/spot/novi-spot-pullback-v1/console.log -Tail 10 -Wait
```

Hourly boundaries use nearby observations. Gaps and partial hours are
labelled incomplete rather than shown as fabricated zero returns. Journal
state is authoritative; crash-truncated rows are ignored during recovery.

Primary references:
[Bybit spot fee explanation](https://www.bybit.com/en-GB/help-center/article/Bybit-Spot-Fees-Explained?category=fab47a9a78e803e784),
[order books](https://bybit-exchange.github.io/docs/v5/market/orderbook),
[instrument limits](https://bybit-exchange.github.io/docs/v5/market/instrument),
[spot candles](https://bybit-exchange.github.io/docs/v5/market/kline).
