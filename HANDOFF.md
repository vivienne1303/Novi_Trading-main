# Handoff: Novi trading agent

Read this first. It summarises a long earlier conversation. It contains no secrets.

## Who / what
- User is building "Novi", an autonomous Solana trading agent for the ClawPump / AnsemHack hackathon. Windows + PowerShell, project at `C:\UnityProj\Novi_Trading`, Node/TypeScript.
- Real portfolio is only about $35 (about 16 USDC + 0.156 SOL) in Novi's ClawPump agent wallet. Position sizes are about $1-2. Keep all advice sized for that.
- User wants exact, copy-pasteable Windows steps and blunt honesty about risk. **Never promise profit.** Never ask them to paste keys or `.env` contents into chat (one ClawPump API key was already leaked in chat and rotated).

## Architecture (see README.md)
- `src/strategy.ts`: three modes: `trend`, `meanreversion`, `breakout`. `src/riskManager.ts`, `src/portfolio.ts`: risk gates, stops, take-profit.
- `src/backtest/*`: engines, stats, sweep. `scripts/`: CLIs (`selfTest`, `regimeCheck`, `sweepBreakout`, `adaptNoviFromBacktest`, `listAutomations`, `cancelAutomations`, ...).
- Live path = `npm run adapt-novi` (`src/clawpumpAdaptiveSync.ts`): computes trigger prices locally (`src/tradeLevels.ts`), deletes old *trading* automations, messages Novi via ClawPump chat to create 3 price automations (buy / take-profit / stop-loss).

## Hard-won facts about ClawPump
- Novi's wallet private key is NOT exportable, so we cannot sign swaps ourselves. Automations created through the agent's chat are the only working route to trade from Novi's wallet.
- REST API `https://clawpump.tech/api/v1` (Bearer `cpk_` key): list/delete automations, chat, list agents work. The list endpoint returns metadata only, not trigger prices. Trading automations are `actionType: "tool_call"` / `triggerType: "price_threshold"`. Social/research ones are `actionType: "agent_prompt"`.
- **Never delete `agent_prompt` automations.** An earlier bug deleted the user's X-post and scanner automations. Filter to `tool_call` only.
- Novi has NO backtesting ability (it said so). All backtesting is local, on Binance candles.
- Free tier = 3 chat turns/day; each adapt-novi cycle uses one. Novi declines vague instructions, so messages need exact prices, amounts, and sell quantities (never "100% of position", which would sell the funded SOL).
- Automations are stateless: a stop/target sell can fire with no open position and sell about one position's worth of funded SOL. Documented limitation.

## Strategy findings
- Swap cost assumed 0.6% round trip (`DEX_SWAP_COST_PCT`), deducted from every trade.
- Mean reversion's high win rate (63%) was illusory: average win +0.44% is below the 0.6% fee, so net expectancy is about -0.56%/trade. All mean-reversion backtests were negative. Do not revert to it.
- New `breakout` mode: buy on a new N-period high, fixed stop and fixed target only. Break-even win rate about 37% for 5% stop / 10% target. **Only validated on synthetic data so far.**
- Calibration on random no-edge data: a single-window sweep produced 13-20 "consistent" settings out of 30 whenever the window drifted up (false positives). The recent real window was a strong rally. So use `npm run regime-check` (crashes + range + rallies), which gave ~1 false positive per 300 tests but still found a real edge in trending data.
- The first real `regime-check` returned 0 trades everywhere. Cause: a tiny balance x small `MAX_POSITION_PCT` made every trade under the $1 minimum. Fixed: validation runs use fixed settings (`validationConfig`) and zero-trade results are reported as "measured nothing", never as a finding.

## Safety features in place
Hard stop (`HARD_STOP_PCT_OF_LAST_CHECKPOINT`, checked once per cycle only, not real time; funded SOL counts toward value), evidence gate (`REQUIRE_POSITIVE_BACKTEST`), trigger-price invariants (a buy trigger never fires instantly, take-profit above live price), trend mode refused for live, `.novi-checkpoint.json` state file.

## Testing tools
`npm run selftest` (offline, 40+ checks, mutation-tested), `npm run regime-check`, `npm run sweep-breakout`, `npm run backtest SYMS 1h 2000 [endDate]`. Earlier sandboxes had no internet, so everything was tested on synthetic data via stub servers. If network is now allowed, run the real thing (`api.binance.com`, `data.binance.vision`).

## Where things stand / next steps
1. Run `regime-check` on REAL data. If 0 settings are ROBUST (with adequate trade counts), tell the user plainly not to trade breakout live.
2. If some are ROBUST, prefer a plateau of neighbouring settings; set `STRATEGY_MODE=breakout`, `BREAKOUT_PERIOD`, `TAKE_PROFIT_PCT`, `STOP_LOSS_PCT` in `.env`; then `npm run adapt-novi` (costs 1 chat turn).
3. User's real `.env` values are unknown to you. Ask them to verify `MAX_POSITION_PCT`, `STARTING_BALANCE_USDC`, `RPC_URL` (must be mainnet, no doubled `RPC_URL=`), `CLAWPUMP_API_KEY`.
4. Open question: whether static automations can ever be made robust enough vs. simply holding cash. Be willing to say "no edge found".

## Update (28 Sep 2026)
- Real-data `regime-check` (via data.binance.vision; api.binance.com is geo-blocked from the sandbox): 0/30 breakout settings ROBUST, 56–313 trades each. Breakout is dead; don't use adapt-novi breakout live.
- Daily-candle study (SOL 2021–26, ETH/BTC 2018–26): "hold only above SMA50" was the most consistent trend filter (lower drawdowns, more CAGR), but weaker in the recent half; any single week is ~50% up regardless of trend state.
- New `npm run week` (scripts/weekPlan.ts, src/week/*): one-week SOL plan with drift-safe execution (price-guarded market buy, exits only after on-chain fill, orphan-leg cleanup, no selling funded SOL). Tested offline (`weekSelfTest`, mutation-checked) and end-to-end against a simulated ClawPump/Novi/RPC. NOT yet tested against the real Novi: first real use should be `run` (dry) then a small `run --send`, and confirm Novi performs an immediate swap via chat and honours ABORT.
- `CLAWPUMP_API_BASE` env override added to clawpumpRest.ts (for testing).
