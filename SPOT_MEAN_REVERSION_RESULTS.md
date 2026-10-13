# Bollinger/RSI mean-reversion paper results — October 13, 2026

## Audit, supported markets and current mode

Bybit public spot SOLUSDT, ETHUSDT and BTCUSDT data and instrument metadata
were verified. Base assets are SOL, ETH and BTC exchange spot listings,
not wrapped/bridged token mints on Solana. USDT is the approved quote.
Mode is **paper spot only**: no leverage, short selling, authenticated
account access, real orders or withdrawals.

Available: completed historical/live OHLCV, live bid/ask books, instrument
minimums, persistent paper balances/positions/IDs/fills, and local monitoring.
Missing: actual account fee tier, real balances and order/fill reconciliation,
and exchange-native protective exits. Paper protection depends on fresh
data and a running computer and is not a guaranteed reliable exchange stop.
Fees retain the user's approved 0.10%-per-side assumption, plus 0.02%
modeled extra slippage per side. See [SPOT_MEAN_REVERSION.md](SPOT_MEAN_REVERSION.md)
for the full audit, exact configuration and missing live infrastructure.

## Frozen baseline and validation

Baseline hash:
`467552433c6b1644945202510dcbff719bac8edfcd554786fa836470db66ad6c`.
Rules and chronological evaluation dates were frozen before downloading
results. No baseline parameters were changed after observing outcomes.
Each window starts with a fresh $1,000 simulated USDT account.

| UTC window (end exclusive) | Combined closed trades | Net P&L | Fees paid | Drawdown | Indicator/regime-qualified signals |
| --- | ---: | ---: | ---: | ---: | ---: |
| Dec 1–15, 2025 | 0 | 0 USDT | 0 USDT | 0% | 13 |
| Apr 1–15, 2026 | 0 | 0 USDT | 0 USDT | 0% | 17 |

All thirty qualifying signals failed economics: twenty-seven had gross
reward below three times estimated target-exit cost; three failed the
minimum 1.5 net reward-to-risk ratio. The target remained the original
middle band, and was never raised to force acceptance.

SOL/ETH/BTC were also simulated separately. Each produced zero trades and
zero net profit in both windows. Win rate, average net win/loss and profit
factor are **unavailable**, not successful zero-risk trading metrics.
Trade results by ADX regime have no observations because nothing filled.
Regime-filter rejection counts by asset remain in `backtest-results.json`.

Descriptive one-at-a-time sensitivities: BB deviations 1.8/2.2, ADX limits
18/22, RSI levels 28/32. All six variations also produced zero trades in
both windows. None was selected to replace the requested baseline.

## Cash and buy-and-hold comparison

Values below are net USDT P&L from a full $1,000 buy-and-hold allocation,
with the same assumed fees, slippage and spread. No instrument-sized order
book or historical subsecond execution is claimed. The JSON also reports
a 20%-invested/80%-cash benchmark to reflect the strategy's capital cap.

| Window | Strategy | Cash | SOL hold | ETH hold | BTC hold |
| --- | ---: | ---: | ---: | ---: | ---: |
| December 2025 | 0.00 | 0.00 | -33.60 | +21.43 | -26.80 |
| April 2026 | 0.00 | 0.00 | +3.76 | +100.01 | +83.04 |

Remaining in cash avoided losses in some comparisons and missed gains in
others. It does not establish a trading edge. The 200-trade screening
sample is unmet; unseen-period profitability and positive profit factor
are not established. **Remain in paper mode.** No live implementation
exists and this prompt authorizes no live deployment.

Historical exits use one-minute spot OHLC, conservatively checking stop
first if stop/target both touch. Minute-open latency, volume-based partial
liquidity, spread and commission accounting are assumptions. Current
instrument limits proxy historical limits. Prior noninspection of the
dates cannot be proven. Full individual results, benchmark values,
sensitivity hashes and rejections are under
`paper-logs/spot/novi-spot-mean-v2/backtest-results.json`.

## Forward paper monitoring

The 21-day session was initialized October 13 at 14:49 Singapore time,
scheduled through November 3 at 14:49. Its public-data observation passed
and its background monitor was launched. The previous pullback session
was requested to stop gracefully with all state retained. This is a
record of launch/verification, not a claim that monitoring will continue
through shutdown, reboot or a data outage. Check PID/lock, latest audit
timestamp and logs for current liveness.

```powershell
npm.cmd run spot-report -- --session novi-spot-mean-v2
Get-Content paper-logs/spot/novi-spot-mean-v2/console.log -Tail 10 -Wait
```

Evaluations emit WAIT, PAPER_BUY, HOLD, PAPER_EXIT or PAUSED with candle
timestamp, BB/RSI/ATR/ADX readings, prices, size, cost fractions, net ratio
and reason. Missing or inapplicable values are explicitly `none`/`unknown`.
No fill is reported until the simulated ledger records it. No venue fill
or authenticated balance is fabricated.

Validation passed: TypeScript build and runner type-check; Wilder/BB
reference-value tests; completed-frame, shock, 200-candle and lookahead
tests; frozen stop/target; fixed-cost sizing and reserves; partials,
consumed-signal restart, Singapore day rollover/cash-flow adjustment;
controlled protection-failure exits; original-low and 60-minute exits;
historical ambiguous stop-first execution; and real public spot feeds.
