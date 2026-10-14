# Run locally and understand the algorithm

## Paper perpetuals experiment

### Micro and macro paper modes

To experiment with both horizons and configurable leverage:

```powershell
npm.cmd run paper-perps -- --mode dual --leverage 5 --margin 50 --entry trend
```

These are experimental simulation settings, not calibrated recommendations.
Leverage accepts 1–5x. `dual` splits $1,000 into independent $500 micro and
macro accounts. With $50 margin at 5x, each position has $250 notional.
The micro account uses 15-second samples, a 0.3% stop and 0.6% target;
macro uses five-minute samples, a 2% stop and 4% target. Both use 5/20
sample averages. Micro warms up in roughly five minutes, macro in roughly
95 minutes. Network delay increases these times. These are sampled spot
quotes, not completed candles; macro exits are still checked every poll.

`--entry trend` enters in the direction of the averages after warmup,
even if a crossover occurred before warmup finished. `--entry cross`
(default) waits for a new crossover. After exiting, each account waits
at least one sampling interval before re-entry. Trend entry may repeatedly
enter a losing trend; no profitability or account drawdown guarantee exists.
Use `--mode micro` or `--mode macro` to give one horizon the full balance.
Manual `--long-now`/`--short-now` opens a demo in each selected account.

Terminal and JSONL records now show combined P&L and account return using
estimated net equity if closed, including exit fees and slippage. Equity
also shows the mark-to-market value. During outages, the last valuation is
stale; stops cannot execute. Returns include assumed funding when positions
are updated. Round-trip fees and slippage consume approximately 0.22% of
price movement before funding. Higher leverage increases both P&L and these
costs relative to margin, so it does not make a sub-cost move profitable.
The two accounts can hold opposite positions and both incur costs.

The command without options now uses the experimental `frequent` profile:
3/10 price-check averages, 15-second samples, trend entries, a 0.3% stop and
$1 net profit target per trade. It keeps $100 margin, 2x leverage, one position and a one-sample
cooldown after exit. Ten observations warm up the averages; subsequent flat
checks can enter an existing trend. More opportunities also mean more fee
exposure; profitability has not been established. The original configuration
remains available with `npm.cmd run paper-perps -- --mode classic --entry cross`.
All `paper-perps` modes now replace their percentage take-profit with $1 net
per trade, including entry/exit fees, slippage and accrued funding. Stops and
liquidation remain active. The target triggers at the first observed quote
meeting $1, so realized simulated profit may exceed $1. Restart the command
to load this change; this simulator resets its account on restart.
`npm.cmd run test-perps` runs automated checks, including a synthetic trend
replay comparing completed trades; it does not start paper trading.

`npm.cmd run paper-perps` starts a separate SOL perps simulator with $1,000
fake cash. For an immediate demo entry, use:

```powershell
npm.cmd run paper-perps -- --long-now
# OR, to profit from a falling simulated price:
npm.cmd run paper-perps -- --short-now
```

It uses $100 isolated margin and 2x leverage ($200 entry notional), one
position at a time. Long gains on rising prices; short gains on falling prices.
Automatic entries use 5/20-poll SMA crossovers in either direction after at
least 21 samples. Exits occur at a 2% adverse or 4% favourable price move.
It does not use the spot bot's trend/RSI filters or risk manager.

Costs are assumed: 0.06% per-side notional fees, 0.05% per-side slippage,
and continuous funding of +0.01% per eight hours (long pays, short receives).
Liquidation occurs when remaining isolated collateral reaches 0.5% of current
notional plus the exit fee; this simplified model forfeits the remaining
isolated margin. Other paper cash is protected. No exchange is connected.

Jupiter/Binance spot prices proxy a perps mark price. Real perps basis,
funding, liquidation penalties and settlement mechanics differ. Stops are
checked only on successful polls and can be missed during outages. This is
not a validated strategy or an exchange-accurate backtest.

Each session logs JSONL to `paper-logs/` (ignored by Git). Restart resets the
account; Ctrl+C stops monitoring and does not close or resume the position.
Your real Novi wallet is never accessed. Test with `npm.cmd run test-perps`.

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

The paper feed retries Jupiter once with a five-second timeout per request.
If SOL is still unavailable, it tries Binance SOLUSDT as a paper-only proxy
(USDT approximated as USD), logging the source switch. If both fail, it skips
the tick; stops cannot be evaluated while prices are unavailable. Polls run
sequentially. Run `npm.cmd run build` then
`node scripts/priceFeedSelfTest.mjs` for the offline feed failure checks.

To try one immediate simulated SOL entry, stop the existing process with
Ctrl+C, then run `npm.cmd run paper -- --buy-now`. It buys at the first valid
quote if risk checks approve, using the configured position allocation (10%
by default). Normal automatic exit rules still apply. This is a manual demo,
not evidence that the strategy found an opportunity. Restarting resets the
simulated account; it does not change Novi's real wallet.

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
