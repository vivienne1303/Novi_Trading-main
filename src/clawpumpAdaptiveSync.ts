import { Connection, PublicKey } from "@solana/web3.js";
import { loadConfig } from "./config.js";
import { fetchBinanceCandlesRange } from "./backtest/fetchCandles.js";
import { runBacktest } from "./backtest/backtestEngine.js";
import { computeStats } from "./backtest/stats.js";
import { computeTradeLevels } from "./tradeLevels.js";
import { validationConfig } from "./backtest/breakoutSweep.js";
import { getOnChainSolBalance, getOnChainUsdcBalance } from "./balanceCheck.js";
import { findAgentByName, chatWithAgent, listAutomations, deleteAutomation } from "./clawpumpRest.js";
import { loadCheckpoint, saveCheckpoint } from "./checkpointState.js";
import { logger } from "./logger.js";

const SOL_SYMBOL = "SOLUSDT";
const BACKTEST_CANDLES = 2000; // ~21 days on 15m candles, ~83 days on 1h candles

// Self-tuning bounds for mean-reversion's band multiplier. Widening it
// requires deeper, rarer pullbacks (higher quality, fewer trades);
// narrowing it catches more, shallower setups.
const BAND_MULT_MIN = 1.0;
const BAND_MULT_MAX = 3.5;
const BAND_MULT_STEP = 0.2;

/**
 * One full adaptive cycle:
 *  1. HARD STOP CHECK, before anything else — unchanged from before.
 *  2. Run a REAL local backtest (Novi confirmed via chat that it has no
 *     backtesting capability of its own — "I can't run a true historical
 *     backtest with the tools exposed in this runtime" — so this has to
 *     happen locally; there's no alternative).
 *  3. SELF-TUNE: if the backtest's expectancy is negative, widen the
 *     mean-reversion band multiplier (seek deeper, higher-quality
 *     pullbacks). If solidly positive, narrow it slightly (allow more
 *     trades). This value is PERSISTED across cycles in the checkpoint
 *     file, so it genuinely evolves instead of re-deriving the same
 *     answer every time from unchanging parameters — which is what was
 *     happening before and looked like "the same feedback every time".
 *  4. Send Novi the backtest results (including what changed and why)
 *     plus hard safety bounds, and have it set matching automations.
 */
export async function adaptNoviFromBacktest(): Promise<void> {
  const config = loadConfig();
  const cpkKey = config.clawpumpApiKey;
  if (!cpkKey) throw new Error("CLAWPUMP_API_KEY is required.");

  const agent = await findAgentByName(cpkKey, "Novi");
  if (!agent) throw new Error('No agent named "Novi" found on this account.');

  const connection = new Connection(config.rpcUrl, "confirmed");
  const ownerPubkey = new PublicKey(agent.walletAddress);

  // --- Step 1: hard stop check ---
  const checkpoint = loadCheckpoint();

  if (checkpoint?.haltedPermanently) {
    logger.error(
      `HALTED (from a previous cycle): ${checkpoint.haltedReason}. ` +
        `Not resuming automatically — delete .novi-checkpoint.json and confirm manually if you want to restart.`
    );
    return;
  }

  const usdcBalance = await getOnChainUsdcBalance(connection, ownerPubkey);
  const solBalance = await getOnChainSolBalance(connection, ownerPubkey);
  const candlesForPrice = await fetchBinanceCandlesRange(SOL_SYMBOL, "1m", 2);
  const currentSolPrice = candlesForPrice[candlesForPrice.length - 1].close;
  const currentPortfolioValue = usdcBalance + solBalance * currentSolPrice;

  logger.info(
    `Current portfolio: ${usdcBalance.toFixed(2)} USDC + ${solBalance.toFixed(4)} SOL ` +
      `≈ $${currentPortfolioValue.toFixed(2)}.`
  );

  if (checkpoint) {
    const floor = checkpoint.lastCheckpointValueUsdc * config.hardStopPctOfLastCheckpoint;
    logger.info(
      `Last checkpoint: $${checkpoint.lastCheckpointValueUsdc.toFixed(2)} (${checkpoint.lastCheckpointAt}). ` +
        `Hard-stop floor: $${floor.toFixed(2)} (${(config.hardStopPctOfLastCheckpoint * 100).toFixed(0)}% of that).`
    );

    if (currentPortfolioValue < floor) {
      const reason =
        `Portfolio value $${currentPortfolioValue.toFixed(2)} fell below the hard-stop floor ` +
        `$${floor.toFixed(2)} (${(config.hardStopPctOfLastCheckpoint * 100).toFixed(0)}% of the ` +
        `$${checkpoint.lastCheckpointValueUsdc.toFixed(2)} recorded at the last cycle, ${checkpoint.lastCheckpointAt}).`;

      logger.error(`HARD STOP TRIGGERED: ${reason}`);
      logger.error("Cancelling Novi's trading automations and halting permanently.");

      const existing = await listAutomations(cpkKey, agent.id);
      const tradingOnes = existing.filter((a) => a.actionType === "tool_call");
      for (const a of tradingOnes) {
        await deleteAutomation(cpkKey, a.id);
        logger.info(`Deleted trading automation ${a.id} (${a.name}).`);
      }

      try {
        await chatWithAgent(
          cpkKey,
          agent.id,
          "STOP: cancel all active price automations immediately and do not create any new " +
            "ones until told otherwise. A hard portfolio-loss limit has been triggered."
        );
      } catch (err) {
        logger.error(`Could not notify Novi via chat: ${(err as Error).message}`);
      }

      saveCheckpoint({
        lastCheckpointValueUsdc: currentPortfolioValue,
        lastCheckpointAt: new Date().toISOString(),
        haltedPermanently: true,
        haltedReason: reason,
        adaptedBandMult: checkpoint?.adaptedBandMult,
      });
      return;
    }
  }

  // --- Step 2: run the real local backtest for the active strategy mode ---
  const mode = config.strategyMode;
  if (mode === "trend") {
    logger.warn(
      "STRATEGY_MODE=trend can't be expressed as static price triggers (a moving-average crossover " +
        "isn't a price level). Set STRATEGY_MODE=breakout (recommended) or meanreversion. Skipping this cycle."
    );
    return;
  }
  const isBreakout = mode === "breakout";
  const interval = isBreakout ? "1h" : "15m";
  const intervalMs = isBreakout ? 3_600_000 : 900_000;
  const backtestDays = Math.round((BACKTEST_CANDLES * intervalMs) / 86_400_000);

  // Mean reversion carries a self-tuned band multiplier across cycles.
  // Breakout parameters stay fixed: tuning them on a handful of trades just
  // chases noise — pick them with `npm run sweep-breakout` instead.
  const currentBandMult = checkpoint?.adaptedBandMult ?? config.meanReversionBandMult;
  // Validation settings (notional balance, no local-only gates) so a small real
  // balance can't make the backtest silently trade nothing and pass as "unproven".
  const vcfg = validationConfig(config, 1);
  const backtestConfig = isBreakout ? vcfg : { ...vcfg, meanReversionBandMult: currentBandMult };

  logger.info(
    `Running backtest: ${SOL_SYMBOL} ${interval}, ${BACKTEST_CANDLES} candles (~${backtestDays} days), ` +
      `mode ${mode}${isBreakout ? "" : `, band multiplier ${currentBandMult.toFixed(2)}`}...`
  );
  const candles = await fetchBinanceCandlesRange(SOL_SYMBOL, interval, BACKTEST_CANDLES);
  const result = runBacktest(candles, backtestConfig, intervalMs, SOL_SYMBOL);
  const stats = computeStats(result.trades, result.equityCurve, vcfg.startingBalanceUsdc);

  const expectancyPct =
    (stats.winRatePct / 100) * stats.avgGainPct + (1 - stats.winRatePct / 100) * stats.avgLossPct;

  logger.info(
    `Backtest: ${stats.totalTrades} trades, ${stats.winRatePct.toFixed(1)}% win rate, ` +
      `expectancy ${expectancyPct.toFixed(3)}%/trade (net of costs), ${stats.maxDrawdownPct.toFixed(2)}% max drawdown.`
  );

  // --- Step 3: self-tune (mean reversion only) ---
  let newBandMult = currentBandMult;
  let tuneReason: string;
  if (isBreakout) {
    tuneReason =
      "Breakout parameters are fixed (no self-tuning): adjusting them from a few trades chases noise.";
  } else {
    tuneReason = "Expectancy roughly neutral — keeping the current band multiplier.";
    if (stats.totalTrades >= 5) {
      if (expectancyPct < 0 && currentBandMult < BAND_MULT_MAX) {
        newBandMult = Math.min(BAND_MULT_MAX, currentBandMult + BAND_MULT_STEP);
        tuneReason =
          `Expectancy negative (${expectancyPct.toFixed(3)}%/trade) — widening band multiplier from ` +
          `${currentBandMult.toFixed(2)} to ${newBandMult.toFixed(2)} to require deeper pullbacks.`;
      } else if (expectancyPct > 0.05 && currentBandMult > BAND_MULT_MIN) {
        newBandMult = Math.max(BAND_MULT_MIN, currentBandMult - BAND_MULT_STEP);
        tuneReason =
          `Expectancy solidly positive (${expectancyPct.toFixed(3)}%/trade) — narrowing band multiplier ` +
          `from ${currentBandMult.toFixed(2)} to ${newBandMult.toFixed(2)} to allow more trades.`;
      }
    } else {
      tuneReason = `Only ${stats.totalTrades} trades — too few to safely adjust the band multiplier.`;
    }
  }
  logger.info(`Self-tune: ${tuneReason}`);

  const persistedBandMult = isBreakout ? checkpoint?.adaptedBandMult : newBandMult;

  // Removes only TRADING automations (actionType "tool_call"); never touches
  // informational/social ones (agent_prompt).
  const clearTradingAutomations = async (why: string) => {
    const all = await listAutomations(cpkKey, agent.id);
    const trading = all.filter((a) => a.actionType === "tool_call");
    for (const a of trading) {
      await deleteAutomation(cpkKey, a.id);
      logger.info(`Deleted trading automation ${a.id} (${a.name}) — ${why}.`);
    }
    if (all.length > trading.length) {
      logger.info(`Left ${all.length - trading.length} non-trading automation(s) untouched.`);
    }
  };

  // --- EVIDENCE GATE: don't put real money behind a strategy whose own
  // recent backtest loses money. Past results don't guarantee future ones,
  // but a negative measured expectancy is a good reason not to trade. ---
  if (config.requirePositiveBacktest && stats.totalTrades >= config.minBacktestTrades && expectancyPct <= 0) {
    logger.warn(
      `EVIDENCE GATE: not arming automations. The ${mode} backtest lost money — ` +
        `${expectancyPct.toFixed(3)}%/trade over ${stats.totalTrades} trades (net of costs). ` +
        `Removing any stale trading automations and leaving the wallet in cash this cycle. ` +
        `(Override with REQUIRE_POSITIVE_BACKTEST=false — not recommended.)`
    );
    await clearTradingAutomations("evidence gate: strategy is not currently profitable");
    saveCheckpoint({
      lastCheckpointValueUsdc: currentPortfolioValue,
      lastCheckpointAt: new Date().toISOString(),
      haltedPermanently: false,
      haltedReason: null,
      adaptedBandMult: persistedBandMult,
    });
    return;
  }
  if (stats.totalTrades === 0 && result.buySignals > 0) {
    logger.warn(
      `${result.buySignals} entry signals fired in the backtest but none became trades (blocked: ` +
        `${JSON.stringify(result.rejections)}). Not arming automations — investigate before trusting this.`
    );
    return;
  }
  if (stats.totalTrades < config.minBacktestTrades) {
    logger.warn(
      `Only ${stats.totalTrades} backtest trades (< ${config.minBacktestTrades}): not enough evidence to ` +
        `judge this strategy either way. Proceeding, but treat it as UNPROVEN.`
    );
  }

  // --- Step 4: compute concrete trigger prices ---
  const maxTradeUsdc = currentPortfolioValue * config.maxPositionPct;
  if (maxTradeUsdc < 1) {
    logger.warn(`Trade size $${maxTradeUsdc.toFixed(2)} is below $1 — too small to be worth the swap fee. Skipping.`);
    return;
  }
  if (usdcBalance < maxTradeUsdc) {
    logger.warn(
      `Wallet holds only ${usdcBalance.toFixed(2)} USDC but a trade needs $${maxTradeUsdc.toFixed(2)}. ` +
        `A buy trigger it can't fund would just fail — fund more USDC first. Skipping.`
    );
    return;
  }

  const priceHistory = candles.map((c) => c.close);
  const levelsConfig = isBreakout ? config : { ...config, meanReversionBandMult: newBandMult };
  const levels = computeTradeLevels(priceHistory, currentSolPrice, levelsConfig, maxTradeUsdc);
  if (!levels) {
    logger.warn("Could not compute trigger prices for the current mode/history. Leaving existing automations as they are.");
    return;
  }

  logger.info(
    `Trigger prices: buy ${levels.buyCondition === "at_or_below" ? "<=" : ">="} $${levels.buyTriggerPrice.toFixed(2)}, ` +
      `take-profit $${levels.takeProfitPrice.toFixed(2)}, stop-loss $${levels.stopLossPrice.toFixed(2)} ` +
      `(live $${currentSolPrice.toFixed(2)}). Sell quantity ${levels.qtySol.toFixed(5)} SOL.`
  );

  // --- Step 5: replace old trading automations, hand Novi exact instructions ---
  await clearTradingAutomations("recalibrating");

  const tradeDetails = result.trades
    .slice(-10)
    .map(
      (t, i) =>
        `${i + 1}. entry $${t.entryPrice.toFixed(2)} -> exit $${t.exitPrice.toFixed(2)} ` +
        `(${t.pnlPct >= 0 ? "+" : ""}${(t.pnlPct * 100).toFixed(2)}%, ${t.closeReason})`
    )
    .join("\n");

  const dir = levels.buyCondition === "at_or_below" ? "drops to or below" : "rises to or above";
  const message =
    `Backtest of our SOL strategy — ${levels.strategyDescription} — over the last ~${backtestDays} days ` +
    `(net of swap costs):\n` +
    `- Trades: ${stats.totalTrades}, win rate ${stats.winRatePct.toFixed(1)}%, ` +
    `avg win +${stats.avgGainPct.toFixed(2)}%, avg loss ${stats.avgLossPct.toFixed(2)}%\n` +
    `- Expectancy: ${expectancyPct.toFixed(3)}% per trade\n` +
    `Recent trades:\n${tradeDetails || "(none)"}\n\n` +
    `Note on tuning: ${tuneReason}\n\n` +
    `Current live SOL price: $${currentSolPrice.toFixed(2)}.\n\n` +
    `I've cleared your old trading automations. Create exactly THREE price automations:\n\n` +
    `1. BUY: if SOL ${dir} $${levels.buyTriggerPrice.toFixed(2)}, buy $${maxTradeUsdc.toFixed(2)} of SOL.\n` +
    `2. TAKE-PROFIT SELL: if SOL rises to or above $${levels.takeProfitPrice.toFixed(2)}, sell exactly ` +
    `${levels.qtySol.toFixed(5)} SOL (the quantity the buy acquires — NOT your whole balance).\n` +
    `3. STOP-LOSS SELL: if SOL drops to or below $${levels.stopLossPrice.toFixed(2)}, sell exactly ` +
    `${levels.qtySol.toFixed(5)} SOL. This is the required ${(config.stopLossPct * 100).toFixed(1)}% stop ` +
    `below the buy trigger.\n\n` +
    `IMPORTANT: your wallet also holds ${solBalance.toFixed(4)} SOL deposited as funding that is NOT part of ` +
    `this strategy. Never sell more than ${levels.qtySol.toFixed(5)} SOL in any single automation.\n\n` +
    `All amounts and prices above are final — use them exactly as given, and don't ask for further ` +
    `clarification unless one is genuinely impossible to create.\n\n` +
    `HARD CONSTRAINTS — do not exceed these:\n` +
    `- Your real balance is ${usdcBalance.toFixed(2)} USDC + ${solBalance.toFixed(4)} SOL ` +
    `(≈$${currentPortfolioValue.toFixed(2)} total).\n` +
    `- Maximum position size per trade: $${maxTradeUsdc.toFixed(2)} ` +
    `(${(config.maxPositionPct * 100).toFixed(0)}% of portfolio value).\n` +
    `- Never risk more than ${(config.maxDailyLossPct * 100).toFixed(0)}% of portfolio value in a single day.\n\n` +
    `Confirm each of the three automation IDs and their exact trigger prices once created.`;

  logger.info("Sending exact trigger instructions to Novi via chat...");
  const reply = await chatWithAgent(cpkKey, agent.id, message);
  logger.info(`Novi's reply:\n${reply}`);

  saveCheckpoint({
    lastCheckpointValueUsdc: currentPortfolioValue,
    lastCheckpointAt: new Date().toISOString(),
    haltedPermanently: false,
    haltedReason: null,
    adaptedBandMult: persistedBandMult,
  });
}
