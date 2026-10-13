# Multi-market paper perpetuals experiment

## Archived paper-perps strategy: filtered breakout v2

The active experiment now uses the requested no-leverage spot pullback
rules; see [SPOT_PULLBACK.md](SPOT_PULLBACK.md). Perps commands remain
available for explicitly resuming those separate archived experiments.

The default multi-market CLI now selects `novi-breakout-v2`. Existing named
v1 sessions retain their frozen crossover rules and state.

```powershell
npm.cmd run perps-holdout -- --session novi-breakout-v2 --strategy breakout
npm.cmd run paper-markets -- --session novi-breakout-v2 --days 21
npm.cmd run perps-report -- --session novi-breakout-v2
```

V2 enters a new 20-candle closing high/low on completed 15-minute perpetual
candles, only in the direction of hourly EMA20 versus EMA50. Hourly values
come from completed, clock-aligned hourly closes; no forming hours enter
the filter. A price-path efficiency threshold of 0.35 rejects choppy
movement. It needs 204 historical 15-minute bars, loaded on startup.

Volatility is the RMS of the last 20 close-to-close percentage changes,
not ATR. The initial stop is two volatility units, with a 0.6% floor;
entries needing a stop wider than 4% are rejected. The target is three
initial-stop distances. After one stop-distance favourable movement, a
trailing exit follows the best observed mark by two volatility units
(minimum 0.6%). The initial stop never loosens. Positions time out after
24 hours and each market waits an hour after an exit before re-entry.
The selected exit parameters and favourable mark survive restarts.

Notional is capped by both the existing 5% margin allocation at 2x leverage
and a nominal 0.1%-of-equity stop-risk budget including estimated round-trip
costs and current spread. This is a sizing estimate, not a guaranteed loss
limit. Funding and gaps can exceed it. At most two positions can be open,
with at most one long and one short across the markets, to reduce stacking
similar directional exposure. Spreads over 0.1% block entry. All shared
account caps remain active. The planned target must exceed five times
estimated fees/slippage; it is not a forecast of expected profit.

The two previously failed February 2024/2025 windows are development
comparisons, not unseen validation after this redesign. October 1–8, 2025
and June 1–8, 2026 are additional dates declared before fetching results.
No parameter search or retuning between windows is performed. Reduced
drawdown may partly reflect lower exposure and fewer trades; it does not
establish alpha. Every result, including a loss or zero-trade window, is
retained. Historical exits still omit intraminute touches.

This workflow uses Bybit's public mainnet SOLUSDT, BTCUSDT and ETHUSDT
perpetual market data. It sends no orders, loads no wallet, and needs no API
key. It is separate from `paper-perps`, which still uses a spot-price proxy.
Balances and reports are in USDT, not guaranteed USD cash value.

## Run and resume

From PowerShell in the project folder:

```powershell
npm.cmd run test-multi-perps
npm.cmd run perps-holdout -- --session novi-perps-v1
npm.cmd run paper-markets -- --session novi-perps-v1 --days 21
```

The holdout command freezes the rules before downloading any history and
writes `paper-logs/multi/novi-perps-v1/rules.json`. It downloads two
predeclared seven-day windows: August 1–8 and September 1–8, 2026, UTC.
It fits no parameters and does not choose a winner between these windows.
These are temporal holdouts selected for this experiment; we cannot prove
they were never previously inspected. The forward period is the genuinely
new observation period after freezing. Negative holdout results do not
prevent a paper experiment, and are not a reason to increase exposure.

The initial August/September windows overlap an earlier SOL spot backtest
documented in this repository. Two additional predeclared windows, February
1–8 of 2024 and 2025, fall outside the recorded local validation windows:

```powershell
npm.cmd run perps-holdout -- --session novi-unseen-v1 --older-holdouts
```

These use the identical trading/risk parameters; only validation dates
differ. `periods.json` freezes the selected dates before fetching data.
Repeat runs read the saved dates, even without `--older-holdouts`. This is
stronger separation from documented prior tests, not a claim to know every
historical dataset anyone has inspected.

The forward command runs for 21 calendar days from its first start. Stop
with Ctrl+C and use the same command to resume the saved balance, positions,
funding cursor, cooldowns and deadline. Changing `--days` on resume does not
extend the deadline. Downtime consumes calendar time and is reported as
missing coverage. At the deadline it closes positions at the next valid
quote and writes the final report. It cannot close during a feed outage.
`--once` fetches one observation and exits, useful for a connectivity check.

Keep the computer awake and connected. This command does not install a
Windows service or restart itself after a reboot. Do not run two instances
of the same session; a process lock prevents that. To stop an instance
launched in the background, stop the PID saved in `forward.lock`; an abrupt
stop is recoverable on the next start.

```powershell
$traderPid = [int](Get-Content paper-logs/multi/novi-perps-v1/forward.lock)
Stop-Process -Id $traderPid
```

Create another session name for a separate experiment. A session refuses
to resume if the frozen rules differ from the source defaults. Never edit
the original rules or cherry-pick a profitable period and call it validation.

## Fixed rules and shared account

One $1,000 simulated account trades up to three positions, one per market.
Entries use 5/20 SMA crossovers on **completed five-minute perpetual trade
candles**; signals execute on the following available quote. The historical
runner uses the following minute's trade open. No forming-candle close is
used as a completed signal. No signal is replayed after a long outage.

Each position allocates 5% of current net account equity as isolated margin
at 2x leverage. Stops are 1%, targets 2%, and re-entry cooldowns five minutes.
All markets share a 50% gross-notional cap and 25% margin cap relative to
net equity. Entry checks include estimated closing costs. If price changes
push exposure over a cap, positions are flattened on the next valid poll.
A 3% loss from the day's boundary-equity estimate flattens the account and
blocks entries for the UTC day; a 10% peak-equity drawdown flattens it and
permanently blocks new entries in this experiment. Limits are checked at
observed prices and can be exceeded by gaps. They do not guarantee a maximum loss.

Per-market P&L, trading fees, funding, wins and closed trades are available
in the JSON report's final snapshot. Markets share the same cash and risk
budget, so there is no fictitious independent balance for each coin.

## Data and accounting

- Live marks and bid/ask quotes come from the perpetual ticker endpoint.
- Historical prices come from perpetual trade and mark-price minute klines.
- Published settled funding rates are applied once to positions open before
  each settlement. Positive funding means long pays and short receives.
- Settlement notional uses the exchange's minute-open mark at the funding
  timestamp, an approximation of its exact settlement mark. Current predicted
  funding is not substituted for historical settled funding. Funding-history
  publication delay blocks committing an overdue settlement exit.
- Trading fee is an assumed 0.06% per side and extra slippage 0.05% per side.
  Live fills also cross the observed spread. These are not your account's
  verified exchange fee tier, and historical spreads/order-book depth are absent.
- Displayed equity is **estimated net equity if all positions closed**,
  including exit fees, slippage and funding already settled. Paid trading
  fees are reported separately; future exit fees are estimates included in
  equity, not yet counted as paid. Slippage is a separate execution cost;
  do not subtract it from net P&L again.
- Liquidation uses marks and simplified fixed maintenance of 0.5%, forfeiting
  isolated margin. Exchange risk tiers, liquidation fees, ADL and exact
  settlement mechanics are not simulated.
- Historical exits are checked at minute opens and the final close;
  intraminute stop/target touches are omitted. Live exits are checked on
  successful roughly 15-second polls. Offline positions are retained until
  resume, not retrospectively closed at an imagined stop.

Official endpoint references:
[tickers](https://bybit-exchange.github.io/docs/v5/market/tickers),
[trade klines](https://bybit-exchange.github.io/docs/v5/market/kline),
[mark klines](https://bybit-exchange.github.io/docs/v5/market/mark-kline),
[funding history](https://bybit-exchange.github.io/docs/v5/market/history-fund-rate).

## Reports

```powershell
npm.cmd run perps-report -- --session novi-perps-v1
```

Reports live under `paper-logs/multi/novi-perps-v1/`:

- `holdout-results.json`: combined historical results and limitations.
- `holdout-0-hourly.csv` and `holdout-1-hourly.csv`: historical hourly results.
- `forward-hourly.csv` and `.json`: forward results, refreshed hourly/on stop.
- `forward.jsonl`: committed account snapshots and events; restart recovery source.
- `data-*.json`: cached provider candles and settled funding for reproducibility.

Each hourly row includes net P&L, percent return, paid fees, signed funding,
slippage, within-hour drawdown, cumulative peak drawdown and coverage.
Summary includes losing hours, worst hour, average net hourly P&L and hours
earning at least $50. Hours are UTC (add eight hours for Singapore).
Hour boundaries use the preceding observed quote, so attribution is an
approximation at the sampling resolution. Initial/final partial hours and
hours with data gaps are labelled incomplete with blank returns rather
than fabricated zero profit. Net account P&L remains visible in the summary.

The stream journal is authoritative. Truncated crash records are ignored;
the report counts malformed records. Rules and state are not reset on restart.
Provider errors commit no changed account state and never fall back to spot prices.

Build and offline checks:

```powershell
npm.cmd run build
npm.cmd run test-multi-perps
npm.cmd run test-perps
```
