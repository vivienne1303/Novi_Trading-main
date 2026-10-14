## Local Novi website

Run `npm run web` and open http://127.0.0.1:3000. See [WEBSITE.md](WEBSITE.md) for authentication, paper data, demo mode, and integration limits.

# Novi — Autonomous Solana Trading Agent (Paper Trading)

For the current fee-aware **spot Bollinger/RSI mean-reversion** experiment
across SOL/ETH/BTC, with no leverage and one position, see
[SPOT_MEAN_REVERSION.md](SPOT_MEAN_REVERSION.md).
Start with `npm run spot-backtest`, then `npm run paper-spot`.

Novi watches live Solana token prices, decides BUY/SELL/HOLD using a
rule-based strategy, and executes trades against a **simulated** wallet —
no real funds, no real transactions. It's built so the "rules and risk"
logic is exactly what you'd swap a real Jupiter swap execution into later.

For the local SOL paper-trading workflow and a plain-language explanation of
the rules, see [LOCAL_TRADING.md](LOCAL_TRADING.md). Use `npm run paper` to
force simulation regardless of your `.env` live-trading setting.

For SOL/BTC/ETH paper perpetuals using exchange marks, published funding,
shared account limits, frozen historical tests and resumable 21-day forward
testing, see [MULTI_MARKET_PERPS.md](MULTI_MARKET_PERPS.md).

## How it works

```
priceFeed.ts   → pulls live USD prices from Jupiter's Price API v3
strategy.ts    → trend-filtered SMA crossover + RSI → BUY / SELL / HOLD
riskManager.ts → gatekeeper: daily loss circuit-breaker, max open
                 positions, per-mint loss cooldown, volatility gate,
                 position sizing
portfolio.ts   → simulated wallet: opens/closes positions, tracks P&L,
                 enforces a hard stop-loss + a rising trailing stop
agent.ts       → main loop: fetch prices → check exits → evaluate
                 strategy → risk-check entries → log everything
```

### The strategy: trend-filtered pullback entries

A fast SMA crossing above a slow SMA suggests emerging momentum, but a
BUY only fires when price is **also above a longer-term trend SMA**
(`SMA_TREND_PERIOD`, default 50 ticks) — i.e. the agent only trades
*with* the prevailing direction, never against it. RSI additionally
blocks entries into already-overbought conditions and exits into
already-oversold ones.

This is a deliberate lower-frequency, lower-noise design: it takes fewer
trades than a bare crossover strategy, but each one is filtered through
an extra layer meant to avoid classic whipsaw losses (buying a dip that
keeps dipping, selling a pullback that was actually still an uptrend).

**No strategy here (or anywhere) guarantees profit.** This reduces
certain categories of risk — it does not eliminate market risk.

### The risk rules
- **Position sizing**: each trade risks a fixed % of the portfolio
  (`MAX_POSITION_PCT`).
- **Hard stop-loss**: set at entry (`STOP_LOSS_PCT`), never loosens —
  the absolute worst case for any single trade.
- **Trailing stop**: as a winning position's price rises, its effective
  stop rises too (`TRAILING_STOP_PCT` below the peak seen so far),
  locking in gains progressively instead of exiting at one fixed target.
- **Volatility gate**: if recent volatility exceeds `MAX_VOLATILITY_RATIO`,
  the entry is skipped entirely rather than just sized down — choppy
  conditions are avoided, not risked.
- **Loss cooldown**: after a losing trade on a mint, that mint is paused
  from new entries for `COOLDOWN_TICKS` ticks, to avoid immediately
  re-buying into a continuing downtrend.
- **Max open positions**: caps concurrent exposure (`MAX_OPEN_POSITIONS`).
- **Daily loss circuit-breaker**: if realized losses in a day exceed
  `MAX_DAILY_LOSS_PCT` of the day's starting balance, the agent stops
  opening new positions until the next day.

Note: `SMA_TREND_PERIOD=50` means the agent needs ~50 ticks of price
history before it can evaluate the trend filter at all. At the default
`POLL_INTERVAL_MS=15000` that's ~12–13 minutes of warm-up; at the faster
demo-tuned polling from earlier in this project, proportionally less —
but this strategy is inherently slower to act than the bare-crossover
version, by design.

## Backtesting

Before trusting any strategy with real money, test it against real
history. `npm run backtest` runs your exact `strategy.ts` / `riskManager.ts`
/ `portfolio.ts` logic — the same code the live agent uses — against
historical candles instead of live prices, so the result reflects the
actual rules you'd be trading with, not a simplified simulation.

```bash
npm run backtest                          # SOLUSDT, 1h candles, ~83 days
npm run backtest SOLUSDT 1d 365           # SOLUSDT, daily candles, ~1 year
npm run backtest SOLUSDT 15m 2000         # SOLUSDT, 15-min candles, ~3 weeks
```

It fetches candles from Binance's public market-data API (free, no key
needed, deep multi-year history) and prints:

- **Total return** and **max drawdown** (largest peak-to-trough decline)
- **Win rate**, and average % gain/loss per winning/losing trade
- The exact strategy and risk parameters used, read from your `.env`

**Limitations to know about:**
- It uses Binance's centralized-exchange price as a proxy for SOL's
  market price, not the exact DEX-quoted price your live agent trades
  against via Jupiter — they're tightly arbitraged together but not
  identical tick-for-tick.
- Each candle's close price stands in for one "tick" (the same way the
  live agent treats one price poll as one tick), so it doesn't capture
  intra-candle price movement.
- Novi doesn't have enough historical trading data on any exchange for
  a meaningful backtest yet — this is really only useful for an
  established, liquid asset like SOL right now.
- **A good historical backtest is not a promise of future results.**
  Markets change; a strategy that worked over the tested period can
  still lose money going forward.

## Choosing and validating a strategy (breakout mode)

Every mean-reversion backtest lost money once realistic swap costs (~0.6% per
round trip) were counted: its high win rate came from wins *smaller than the
fee*. The alternative is **breakout** mode — buy on a new N-period high, exit
only via a fixed stop or fixed target — whose wins are large compared with the
fee and which maps directly onto the static price automations ClawPump can hold.

Order of operations (nothing here needs real money):

```bash
npm run selftest                 # offline: checks the trading logic itself (seconds)
npm run regime-check             # tests breakout across crashes, ranges AND rallies
npm run sweep-breakout           # optional: explore settings on one window (see caveat)
npm run backtest SOLUSDT,ETHUSDT,BTCUSDT 1h 2000 2025-03-01   # any single window; last arg = end date
```

**Read `regime-check`, not `sweep-breakout`, when deciding.** Testing showed a
single-window sweep flags a lot of settings as "consistent" on pure random data
whenever that window happened to drift upward — and the recent window is a
strong rally. `regime-check` demands profitability across several very
different windows, which produced almost no false positives on random data
while still finding a real edge when one existed.

If `regime-check` reports **0 robust settings, that is the answer**: don't
trade breakout live. Passing is not a guarantee either; keep position sizes small.

`adapt-novi` also has an **evidence gate** (`REQUIRE_POSITIVE_BACKTEST`): it refuses
to arm automations when the strategy's own recent backtest loses money.

**Known limitation of static price automations:** they are stateless. The
take-profit / stop-loss sells can't be made conditional on the buy having
happened, so in rare sequences one could fire without a position and sell a
small amount (the strategy quantity, ~5% of portfolio) of the SOL you funded
the wallet with. Each cycle deletes and recreates them, which clears leftovers.

## Setup

```bash
npm install
cp .env.example .env   # edit watchlist mints / risk params as you like
npm run dev             # runs directly with tsx
# or
npm run build && npm start
```

## Adding the Novi token itself
Once Novi has a live liquidity pool on a Solana DEX (Raydium/Orca/Meteora),
add its SPL mint address to `WATCHLIST_MINTS` in `.env` and the agent will
start pricing and trading it like any other token — no code changes needed.

## Connecting Novi

**Simplest, reliable path:** get Novi's mint address directly from its
token page on clawpump.tech or pump.fun (it's always displayed on the
page, usually with a copy button) and add it to `.env`:

```
NOVI_MINT=<the mint address>
WATCHLIST_MINTS=So11111111111111111111111111111111111111112,<the mint address>
```

That's it — the agent prices and trades Novi through the same
Jupiter-based pipeline (`priceFeed.ts`, `executionEngine.ts`) as any
other token, no API key required for paper trading.

**Note on `clawpumpClient.ts`:** this project also includes an
experimental integration with ClawPump's own MCP tool server, intended
as a fallback for tokens still on pump.fun's bonding curve that Jupiter
hasn't indexed yet. As of this writing, ClawPump's documented MCP
endpoint (`clawpump.tech/api/mcp`) returns a 404 in practice, and a
third-party listing shows a different, auth-gated URL instead — the
platform's routes appear to be in flux. If Novi's price doesn't show up
via the Jupiter path above (meaning it likely hasn't migrated off the
bonding curve yet), check ClawPump's Discord/docs for their current
working endpoint before relying on `clawpumpClient.ts`, or use
dexscreener.com / pump.fun's own API as an alternative price source in
the meantime.



Real on-chain execution is already implemented in `wallet.ts` and
`executionEngine.ts` — it's just off by default. The strategy and risk
manager are untouched either way; only the fill mechanism changes.

1. **Generate a dedicated trading wallet.** Never reuse a personal one.
   ```bash
   solana-keygen new --outfile novi-trading-wallet.json
   ```
   Convert it to the base58 format the agent expects, e.g. with
   `solana-keygen` or a small script using `bs58` + the JSON secret key.

2. **Fund it on devnet first.**
   ```bash
   solana airdrop 2 <YOUR_WALLET_PUBKEY> --url devnet
   ```

3. **Set the live-trading env vars** in `.env`:
   ```
   LIVE_TRADING=true
   RPC_URL=https://api.devnet.solana.com
   WALLET_SECRET_KEY=<base58 secret key>
   SLIPPAGE_BPS=75
   ```

4. **Run it and watch the logs closely.** Every trade prints a Solscan
   link so you can verify fills on-chain in real time.

5. **Only after devnet runs cleanly**, switch `RPC_URL` to a mainnet
   endpoint (Helius/QuickNode recommended over the public RPC) and fund
   the wallet with a small, deliberately limited amount of real SOL/USDC.

Before scaling up further:
- Store `WALLET_SECRET_KEY` in a real secrets manager, never in `.env`
  on a shared or production machine.
- Add retry/backoff around failed swaps (the current code fails safe —
  it won't mark a position open/closed if the on-chain swap errors).
- Wire `logger.ts` to a Discord/Telegram webhook so you get alerted on
  every trade and every error without watching a terminal.

## Two separate systems for Novi — know which one you're using

This project has two different mechanisms that both mention Novi, built at
different points as the design evolved. Only one is currently validated
to work:

**`agent.ts`'s direct ClawPump execution path** (inside `routedLiveBuy` /
`routedLiveSell`) — tries to call ClawPump's `swap_execute` tool directly
for Novi trades. This requires signing with Novi's own wallet private
key, which ClawPump does not expose for agent-generated wallets.
**This path is non-functional for Novi** and will throw if reached (it
only activates if `LIVE_TRADING=true` and Novi's mint is in
`WATCHLIST_MINTS`). Everything else this function does — SOL/ETH/BTC via
raw Jupiter — is unaffected and works normally.

**The automation recalibration system** (`clawpumpAutomationSync.ts`,
run via `npm run recalibrate-novi`) — the validated, working mechanism.
It's a separate script/process from `agent.ts` entirely. It computes
signals from your real backtested strategy, then tells Novi via chat to
create price-trigger automations that ClawPump's own infrastructure
executes autonomously — sidestepping the private-key problem since
ClawPump signs for its own agent internally.

**If you want Novi to trade autonomously right now, run
`npm run recalibrate-novi`, not `npm run dev`.** The two don't conflict
— `npm run dev` still works for paper trading and for live-trading
SOL/ETH/BTC directly — but they're independent processes, and only the
recalibration script actually gets Novi trading.

## Backtest-driven adaptation (npm run adapt-novi)

A more advanced alternative to `recalibrate-novi`: instead of our script
computing exact trigger levels itself, `scripts/adaptNoviFromBacktest.ts`
runs a real backtest, sends Novi the *results* (win rate, avg gain/loss,
drawdown — not raw price data), and asks Novi's own model to analyze
patterns and adjust its automations, within hard constraints we still
enforce in the message (max position size, max daily loss, minimum
stop-loss). Don't run this alongside `recalibrate-novi` — they'll both
try to manage the same automations.

**This is less deterministic than `recalibrate-novi`** — it doesn't run a
local backtest at all anymore (an earlier version did, but with unchanging
strategy parameters it just produced the same stale result every cycle).
Instead, it asks Novi to backtest the strategy itself, using whatever
capability it has, and report back what it found. **We haven't confirmed
Novi has a real backtesting tool** — its reply should say clearly if it
doesn't, rather than fabricate results. Treat this as an experiment, not
a guaranteed-correct pipeline, and check what it actually changed each
cycle via `npx tsx scripts/listAutomations.ts`.

**Includes a permanent hard stop**: if portfolio value ever falls below
`HARD_STOP_PCT_OF_LAST_CHECKPOINT` (default 25%) of the value recorded at
the previous cycle, it cancels Novi's automations and halts entirely —
it will not resume on its own. This state lives in `.novi-checkpoint.json`
in the project folder; delete it and confirm manually if you want to
restart after a halt.

**Real limitation to know about**: the hard stop is only checked once per
cycle (every few hours by default). It cannot react to a fast move that
happens and reverses between check-ins — for tighter protection you'd
need to run cycles more often, which costs more chat turns.

## One-week SOL plan (`npm run week`)

A trend-filtered plan for a single trading week, built so that prices moving *between* Novi
commands can't turn a stale instruction into a bad trade.

**Rules** (from the daily-candle analysis of SOL 2021–2026; a coin-flip-ish edge, not a promise):
enter only when SOL's last *completed* daily close is above both its 20- and 50-day averages; stop at
US$2 below the confirmed SOL entry price; take profit US$1 above that entry price; exit if a
daily close falls below the 20-day average; close everything
at the end of the week. No new entries in the last 48 hours.

**How it handles price drift between commands**
- No fixed prices. Every level comes from a live quote (Binance + Jupiter, must agree within 1%) taken
  seconds before the message.
- The buy is a *price-guarded market swap*: Novi is told to reply `ABORT` if its own price is more than
  1.5% from ours. No buy trigger that can fire late after a spike.
- Stop/take-profit are created only after the buy is **seen on-chain**, sized to the SOL actually
  received and priced from the actual cost. If price is within 0.1% of a level or has passed it while waiting, it sells at
  market instead of setting a trigger that is already wrong.
- Success is checked on-chain and via the automation list, never from Novi's reply alone. If Novi creates
  anything other than exactly 2 exits, they are deleted.
- When one exit leg fires, the other is deleted (by ID, `tool_call` only) so it can't later sell funded
  SOL. `watch` does this every few minutes and costs no chat turns.
- No sell can take the wallet below the SOL it held before the buy.
- Chat turns are counted per UTC day (`CHAT_TURNS_PER_DAY`, default 3); an entry needs 2 left so the
  exits can go in the same day.

**Commands (PowerShell)**
```
npm run week -- start            # begin a 7-day week (or: start 5)
npm run week -- status           # read-only
npm run week -- run              # DRY RUN: shows the exact message it would send
npm run week -- run --send       # do the next step: enter / place exits / raise stop / exit
npm run week -- watch --send     # leave running in a second window (no chat turns)
npm run week -- exit --send      # close the position now and finish the week
```
Run `run --send` once a day after 00:00 UTC (a new daily candle), plus right after a buy to place exits.

**.env**: `WEEK_TRADE_USDC=8` (dollar size; capped at USDC−$0.50 and 50% of the portfolio; falls back to
`MAX_POSITION_PCT`), mainnet `RPC_URL`, `CLAWPUMP_API_KEY`. Optional: `BINANCE_API_BASE`,
`JUPITER_PRICE_URL`, `CHAT_TURNS_PER_DAY`, `WEEK_STATE_FILE` (default `.novi-week.json`).
Don't run `adapt-novi` during the week: it deletes all trading automations, including these exits.

**Limits it cannot remove**: a stop only fires at the next price Novi sees, so a fast drop can fill well
below it; the ABORT guard depends on Novi following it (the on-chain check catches a missing fill, not a
bad price); and one week of results is mostly luck either way.
