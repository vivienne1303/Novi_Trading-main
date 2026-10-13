# Spot pullback paper results — October 13, 2026

This session is archived. The active configuration is now the requested
Bollinger/RSI mean-reversion paper strategy; see
[SPOT_MEAN_REVERSION_RESULTS.md](SPOT_MEAN_REVERSION_RESULTS.md).

The user-supplied rules were implemented without loosening the filters to
force trades. Markets: Bybit SOLUSDT/ETHUSDT/BTCUSDT **spot**, no leverage,
one strongest qualifying position. The user approved an assumed 0.10%
taker fee per side, not an authenticated actual fee tier. Extra assumed
slippage is 0.02% per side; historical spread is 0.02% round trip.

Frozen rules hash:
`937a2fbebd80eef4c61255e008151bdd53b372e0b039980800ff7c8a96a4515d`.
Rules and validation dates were frozen before fetching results. No parameter
search or retuning occurred after inspecting these windows.

| UTC period (end exclusive) | Combined closed trades | Net P&L | Trading fees | Drawdown | Complete hours |
| --- | ---: | ---: | ---: | ---: | ---: |
| Nov 1–15, 2025 | 0 | 0 USDT | 0 USDT | 0% | 336 |
| May 1–15, 2026 | 0 | 0 USDT | 0 USDT | 0% | 336 |

SOL, ETH and BTC were also tested individually with the same filters,
BTC market-protection data, costs, minimums and loss limits. Each had zero
filled trades in both periods. There is no measured win rate or positive
profit factor; zero drawdown reflects staying in cash, not a successful
trading strategy.

There were 470 signal setups passing the trend/dip/recovery/volume/chasing
filters across these periods. **Every one was rejected because its planned
cost-aware target exceeded three current one-minute ATRs.** This is an
economic rejection under the selected assumptions, not missing prices.

| Market | November cost-rejected setups | May cost-rejected setups |
| --- | ---: | ---: |
| SOLUSDT | 62 | 77 |
| ETHUSDT | 54 | 94 |
| BTCUSDT | 72 | 111 |

With the historical assumptions, round-trip cost is approximately 0.26%.
Even the minimum `3*C` target is approximately 0.78%; the stop-adjusted
target can be wider. The supplied rule simultaneously requires the target
to fit within three minute ATRs. In these qualifying setups it did not.
The correct action under the supplied strategy was to skip the trade.

The requested evidence gate **fails**: 0 of at least 200 required trades,
no positive unseen-period result, and no demonstrated profit factor above
1.2. It cannot justify live trading. No live-order implementation exists.
Current instrument limits proxy historical limits; historical spread,
slippage, execution latency and liquidity are assumptions, not actual fills.
See [SPOT_PULLBACK.md](SPOT_PULLBACK.md) for exact rules and all limitations.

Full combined/individual results, rejection counts and cached raw spot data:
`paper-logs/spot/novi-spot-pullback-v1/backtest-results.json`.
Hourly CSV/JSON and signal/order event journals are in that same directory.

The new 21-day **paper observation** session began October 13, 2026 at
14:02 Singapore time and is scheduled through November 3 at 14:02.
Its failed historical gate is printed on startup. It may remain in cash
if costs continue to invalidate micro setups. The previous leveraged
perpetual paper process was stopped; its journal and results remain intact.

```powershell
npm.cmd run spot-report -- --session novi-spot-pullback-v1
Get-Content paper-logs/spot/novi-spot-pullback-v1/console.log -Tail 10 -Wait
```

Keep the computer awake and online. Reports flag data gaps and partial
hours. Use `npm.cmd run spot-stop` for a graceful background stop and
`npm.cmd run paper-spot` to resume the saved account and original deadline.

Validation: TypeScript build and runner type-check, spot strategy/account/
provider/backtest/recovery checks, and a real public spot-book observation
passed. Order lifecycle tests include missed and partial fills, duplicate
prevention, minimums, protective exits and daily/streak limits.
