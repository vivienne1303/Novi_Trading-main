# Run locally and understand the algorithm

This is a rules-based bot. It needs market prices, but does not need an AI
API to decide trades. Historical SOL candles come from Binance's public API;
the current paper price feed uses Jupiter. Keyless availability depends on
the provider. Running locally does not mean running without internet.

## Windows setup

Install Node.js if necessary, then open PowerShell in this project:

```powershell
npm.cmd ci --ignore-scripts
npm.cmd run build
npm.cmd run selftest
npm.cmd run backtest -- SOLUSDT 1h 2000
npm.cmd run regime-check -- SOLUSDT
npm.cmd run paper
```

If Node is installed in its standard location but is missing from PATH:

```powershell
$env:Path = 'C:\Program Files\nodejs;' + $env:Path
```

Configuration is optional: defaults work without a `.env`. To customize,
copy `env.example.txt` to `.env` and edit locally. The `paper` command forces
simulation and a SOL-only watchlist even if `.env` enables live trading.
It runs until Ctrl+C. Do not use `adapt-novi`, `recalibrate-novi`, or commands
with `--send` for this local paper experiment: those manage remote trading.

## What the code actually does

`src/strategy.ts` emits a decision plus its reason. The default is `trend`:

1. Collect enough prices for the indicators (50 polls for the default trend average).
2. BUY only when the 5-period average crosses above the 20-period average,
   current price is above the 50-period average, and RSI is below 70.
3. SELL on a downward crossover if RSI is above 30 and signal exits are enabled.
4. Independently, check the hard stop and trailing stop on every observed price.
5. Before buying, the risk manager checks exposure, volatility, cooldown,
   trade limits and loss limits. A BUY signal can therefore be rejected.

`STRATEGY_MODE=breakout` instead buys above the highest of the previous
`BREAKOUT_PERIOD` closes. It exits via a fixed stop or target, with no
trailing stop. `meanreversion` buys sufficiently oversold dips with a
cost-aware entry filter; it does not have demonstrated profitability here.

With the defaults, 10% position allocation means $100 allocated from a
$1,000 account. A 5% price stop implies about $5 loss on that position
before costs and price gaps; it does not mean 10% of the account is at risk.
A stop is checked at observed prices and can lose more than its threshold.

## How to judge a backtest

The backtester uses the same strategy and portfolio modules, deducting the
configured round-trip cost from closed trades (default 0.6%). Look at net
return, drawdown, trade count, and results across distinct market windows.
Compare with holding SOL and holding cash over the same period. A high
win rate alone says little if the losses or costs exceed the wins.

The handoff records a previous real-data run with **0 of 30 robust breakout
settings**. That is historical project evidence, not a freshly reproduced
result. Do not select a profitable-looking window and assume an edge.
Freeze rules before testing a separate, unseen period; paper trade after that.

Important simulation limits:

- Each candle close is one tick; intrabar stops are not simulated.
- Signal generation and fills use the same close: real execution has latency.
- Open positions are marked to market; their future exit costs are not deducted.
- Hourly backtests and 15-second paper polls have different strategy horizons.
  Setting the polling delay to an hour does not align polls to completed candles.
- Flat estimated costs omit variable liquidity, gas and execution failures.

Paper trading checks operation; it does not prove profitability. No real-money
execution is needed for any command in the setup sequence above.

## Local validation, 12 October 2026

- TypeScript build and both offline self-test suites passed.
- Default trend strategy, SOLUSDT, 2,000 hourly candles (21 July to 12 October):
  $10,000 simulated starting equity became $9,846.04 (-1.54%), max drawdown
  1.88%, 18 closed trades, 3 wins / 15 losses. One position remained open.
  The latest candle may still have been forming; this is an exploratory run.
- SOL-only regime check: 0 of 30 breakout settings were ROBUST across five
  windows ending June 2022, December 2022, June 2023, December 2023 and now.
  This check uses fixed validation risk settings, not the default agent's
  full loss/volatility gates, as explained in its console output.

These runs provide no evidence to enable real-money execution.
