# SOL, ETH and BTC trend research

Research range: July 1–October 13, 2026 UTC (October 14 08:00 Singapore
cutoff). Source: Bybit public SOLUSDT, ETHUSDT and BTCUSDT spot hourly
OHLCV. Each asset has 2,520 research candles plus 250 warmup candles;
all timestamps were checked for continuity. No authenticated account data,
perpetuals, leverage or funding is involved.

## Market observations

| Asset | July–August return | Sept 1–Oct 13 return | Full-period return | Full-period hourly-close drawdown |
| --- | ---: | ---: | ---: | ---: |
| SOL | +39.88% | +3.67% | +45.01% | 17.26% |
| ETH | +56.97% | +1.23% | +58.90% | 13.21% |
| BTC | +34.03% | +5.84% | +41.86% | 7.71% |

The early period supported examining trend following. ETH showed the
largest gain, while SOL suffered substantially deeper pullbacks. BTC had
the lowest annualized hourly-return volatility (about 35% in development,
versus SOL 51% and ETH 48%). These are descriptive statistics, not forecasts.
Later gains slowed substantially; all three had deeper drawdowns than in
development. Breakout entries were consequently vulnerable to reversals.

## Fixed strategy

Choose rules using July–August descriptions, then leave Sept 1–Oct 13 out
of rule selection. This is a chronological research holdout, not proof that
these dates were never previously observed by anyone. No parameter search
or retuning was performed on the test results.

- Use completed **hourly candles**, evaluated once per hour.
- Buy when the latest close exceeds the highest high of the previous
  **24 candles**, the **50-hour SMA exceeds the 200-hour SMA**, and price
  is above the 50-hour SMA.
- Spot longs only, one position per asset, maximum three simultaneous.
- Initial stop: entry minus **2 × 14-hour mean true range**. This ATR
  definition uses a simple average, not Wilder smoothing.
- Exit when an hourly close falls below the 50-hour SMA or reaches the
  stop. There is no fixed profit target; the strategy lets a trend run.
- Signals use only candles already closed; historical fills occur at
  the **next hourly open**. Stop exits are close-based and can lose more
  than the initial risk budget during gaps or within an hour.
- $1,000 shared paper cash, **0.5% estimated stop risk per entry**, up to
  **20% position value per asset** and **60% total exposure**. Stop-risk
  sizing includes estimated entry/exit costs. No same-cycle re-entry after exit.
- Pause entries at a **2% UTC-day loss**, resume next UTC day; existing
  positions still follow exits. This is an entry pause, not a loss guarantee.
- User-approved assumed taker fee **0.10% per side**, plus **0.03% per side**
  modeled spread/slippage. No historical order-book fills or liquidity model.
- Historical periods start with separate $1,000 balances and positions are
  liquidated at period end using the same cost assumptions.

## Results after costs

| Metric | Development: July–August | Holdout: Sept 1–Oct 13 |
| --- | ---: | ---: |
| Final equity | $1,102.06 | $970.17 |
| Net profit/loss | +$102.06 | **−$29.83** |
| Return | +10.21% | **−2.98%** |
| Hourly-close equity drawdown | 4.14% | 3.30% |
| Closed trades | 35 | 24 |
| Win rate | 28.57% | 16.67% |
| Profit factor | 2.62 | 0.41 |
| Fees | $14.43 | $9.42 |
| Modeled spread/slippage cost | $4.33 | $2.83 |
| Losing marked hours | 304 | 158 |
| Mean hourly P&L | +$0.0686 | −$0.0289 |
| Worst marked hour | −$23.33 | −$8.22 |

Holdout monthly net P&L: September **−$18.87**, October 1–13 **−$10.96**.
No $50/hour objective was imposed and these results do not support one.

Full-account buy-and-hold over the same holdout, after the same assumed
entry/exit costs: SOL **+$33.99**, ETH **+$9.67**, BTC **+$55.68**.
These benchmarks use 100% exposure versus the strategy's 60% maximum.
A 60%-invested equal-weight three-asset portfolio with 40% cash would
earn approximately **$19.87**, also exceeding the strategy's result.

**Conclusion:** The trend-following hypothesis did not survive this test.
Its development gains do not establish a tradable edge. Keep this version
as an experimental paper comparison; any revision needs a new future
validation period. The test sample is small and drawdown is measured at
hourly closes, so intra-hour risk can be greater.

## Run it against live charts in paper mode

From the repository root:

```powershell
npm.cmd run build
npm.cmd run test-trend
# One public-data evaluation:
npm.cmd run paper-trend -- --once
# Continuous monitoring:
npm.cmd run paper-trend
```

The live runner fetches Bybit completed hourly candles and fresh bid/ask
quotes, models fills around their midpoint with the stated costs, and
prints equity, net returns, fees, trades and positions every minute.
It evaluates new entries and close-based exits once per completed hour,
using the current quote instead of assuming a missed historical fill.
It does not check stop exits within the hour. A startup may evaluate the
latest completed hour; no older signal is replayed. Quote delays and missing
candles terminate the process rather than fabricate fills. Ctrl+C saves
state and stops monitoring; positions remain simulated and will be managed
when restarted. There are no real protective orders.

Saved state and journal: `paper-logs/trend-research-v1/paper-state.json`
and `paper.jsonl`. The exclusive process lock prevents duplicate runners;
after a forced termination, verify its PID is absent before removing the
stale `paper.lock`. There is no cloud scheduler or dashboard integration.
This command neither imports the live signer nor replaces the existing
Bollinger session. No API keys are needed for public paper data.

```powershell
# Watch paper results from another terminal:
Get-Content .\paper-logs\trend-research-v1\paper.jsonl -Tail 10 -Wait
# Reproduce history and results:
npm.cmd run trend-fetch
npm.cmd run trend-backtest
```

The implementation is `scripts/hourlyTrend.mjs`; fetching and descriptive
analysis are in `scripts/trendResearch.mjs`. Raw candles, frozen settings,
trade records, complete results and hourly CSV files are saved under
`paper-logs/trend-research-v1/`. The historical results file is `results.json`.

Verified: signal warmup, next-quote pricing, fee accounting, exposure caps,
duplicate-position prevention, daily pause/reset and adverse gap exits.
One actual public-data paper evaluation completed with $1,000 equity and
no entry. No sustained forward sample or live-money performance is claimed.
