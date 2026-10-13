# Frozen-rule paper experiment: October 13, 2026

The active experiment has since switched to the user-requested **spot,
no-leverage Bollinger/RSI mean-reversion** workflow. See
[SPOT_MEAN_REVERSION_RESULTS.md](SPOT_MEAN_REVERSION_RESULTS.md).
Both perpetual background sessions described below are stopped; their
historical data and saved accounts remain available.

## Replacement strategy: filtered breakout v2

The previous crossover strategy suffered frequent stop-outs: in February
2025 it had 98 stops against 39 targets. Trading fees plus slippage consumed
29.82 USDT; its net loss was 48.92 USDT, so execution costs were not the only
problem. This motivated slower, trend-confirmed entries and less exposure
during high volatility, not more leverage or a search for a profitable coin.

V2 uses completed 15-minute breakouts, completed-hour EMA20/50 trend
confirmation, a price-path efficiency filter, RMS-return-volatility stops,
a 3R target, a trailing exit after 1R favourable movement, and a 24-hour
time exit. Stop-risk sizing includes estimated costs. Same-direction
positions across coins are capped at one. See the full rules in
[MULTI_MARKET_PERPS.md](MULTI_MARKET_PERPS.md).

Rules were frozen before retrieving these results, hash:
`c59507f0ec5fb86a9d6bdaf5e7dd5c4cf507d4b5bf399b2fbf2f1376f0cfb8e1`.
Parameters were not retuned after seeing any of these windows.

| UTC window (end exclusive) | Role | Old net P&L | V2 net P&L | Old peak drawdown | V2 peak drawdown | Old trades | V2 trades |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Feb 1–8, 2024 | Development comparison | -23.45 | -4.90 | 2.387% | 0.880% | 50 | 17 |
| Feb 1–8, 2025 | Development comparison | -48.92 | -4.00 | 6.298% | 0.931% | 140 | 29 |
| Oct 1–8, 2025 | Newly declared validation | -36.75 | -5.26 | 3.675% | 0.797% | 59 | 24 |
| Jun 1–8, 2026 | Newly declared validation | -15.74 | +2.15 | 3.013% | 0.492% | 104 | 26 |

P&L is net USDT from a fresh $1,000 paper account per window. V2 paid
1.9758, 2.9372, 2.8324 and 2.6337 USDT in trading fees respectively. Losing
hours were 42, 37, 47 and 27 of 168 hours per window. No hour reached +50.
The new control windows reuse exactly the same raw perpetual candles and
settled funding as V2, under the original frozen crossover rules.

This is better loss control in these samples, not demonstrated consistent
profitability: three of four V2 windows still lost money. Fewer trades,
lower risk-based sizing and less directional stacking contribute to lower
drawdown; do not interpret the difference as a pure signal-quality gain.
These short tests have simplified fills/liquidation and omit intraminute
stop touches. The redesign uses hindsight from the old failure windows;
those windows cannot be labelled unseen validation for V2.

Artifacts: `paper-logs/multi/novi-breakout-v2/` and the comparison control
`paper-logs/multi/novi-crossover-control-v2/`. The previous experiment's
data and account journal remain intact; its background process was stopped.
The replacement began its own 21-day paper session October 13 at 13:19
Singapore time, ending November 3 at 13:19. No real orders are sent.

```powershell
npm.cmd run perps-report -- --session novi-breakout-v2
Get-Content paper-logs/multi/novi-breakout-v2/console.log -Tail 10 -Wait
```

Build, runner type-check, old simulator tests and the new targeted tests
passed. New checks cover chop/trend rejection, history warmup, smaller
high-volatility positions, same-direction exposure, and persisted trailing
and time exits. A live exchange observation passed before launch.

## Original crossover experiment (preserved)

Provider: Bybit public mainnet USDT linear perpetuals, SOLUSDT/BTCUSDT/ETHUSDT.
One $1,000 simulated account per historical window. Rules were frozen before
data retrieval; no parameter fitting between windows. SHA-256 rules hash:
`1dc9571c6e2134aa9695644ab1a3f722a10a65a772f17648acb498f316e44250`.

| UTC window (end exclusive) | Net P&L | Return | Peak drawdown | Trading fees | Funding paid (negative = received) | Losing hours / complete hours | Closed trades |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Aug 1–8, 2026 | +4.10 USDT | +0.410% | 0.637% | 2.1703 USDT | -0.0899 USDT | 82 / 168 | 18 |
| Sep 1–8, 2026 | -15.18 USDT | -1.518% | 2.409% | 4.6157 USDT | -0.0124 USDT | 89 / 168 | 39 |

Average net hourly P&L: +0.0244 USDT in August and -0.0904 USDT in September.
Worst hours: -1.9109 and -2.7252 USDT respectively. No hour reached +50 USDT.
Fees, spread assumptions, slippage and funding are included in net P&L.
Assumed slippage totals were 1.8086 and 3.8465 USDT, already included.
Both tests ended flat, so hourly P&L sums reconcile with final net P&L.

| Market | August net P&L | September net P&L |
| --- | ---: | ---: |
| SOLUSDT | +2.05 USDT | -10.28 USDT |
| BTCUSDT | -2.25 USDT | -1.66 USDT |
| ETHUSDT | +4.30 USDT | -3.24 USDT |

The August/September windows overlap a previously documented SOL spot
backtest. Two further windows outside the repository's recorded validation
periods were declared in `novi-unseen-v1/periods.json` before downloading
their data. Trading and risk parameters stayed identical:

| Additional UTC window | Net P&L | Return | Peak drawdown | Trading fees | Losing hours / complete hours | Closed trades |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Feb 1–8, 2024 | -23.45 USDT | -2.345% | 2.387% | 5.9199 USDT | 96 / 168 | 50 |
| Feb 1–8, 2025 | -48.92 USDT | -4.892% | 6.298% | 16.2638 USDT | 93 / 168 | 140 |

Average hourly P&L was -0.1396 and -0.2912 USDT. Worst hours were -2.9645
and -7.8144 USDT. Neither additional window reached +50 USDT in an hour.
Funding paid was -0.1377 and +0.0521 USDT, respectively, included in P&L.
Slippage was 4.9333 and 13.5532 USDT, also included. Each window starts with
a fresh $1,000 account; these returns are not a continuous compounded run.
Full artifacts are under `paper-logs/multi/novi-unseen-v1/`.

These results do not establish a profitable strategy. The historical
runner omits intraminute stop touches, has no historical order book, and
uses approximate settlement marks and simplified liquidation. The dates
are predeclared temporal holdouts; prior noninspection cannot be proven.
See [MULTI_MARKET_PERPS.md](MULTI_MARKET_PERPS.md) for rules and limitations.

Full cached data, hourly CSV/JSON and event journals are in the local,
Git-ignored directory `paper-logs/multi/novi-perps-v1/`. Reproduce with
`npm.cmd run perps-holdout -- --session novi-perps-v1`.

The original forward session began October 13, 2026 at 13:01 Singapore time
and was originally scheduled through November 3 at 13:01. Its background
process was stopped when V2 was launched; the saved account remains
available for inspection or explicit resume. It did not complete a
several-week test. Interruptions are incomplete coverage. Read its saved report with
`npm.cmd run perps-report -- --session novi-perps-v1`.

Validation: TypeScript build and runner type-check, multi-market offline
tests, existing perps tests, and both existing self-test suites passed.
A real public perpetual quote observation also passed before forward start.
