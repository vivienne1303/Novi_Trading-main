import { Connection, PublicKey } from "@solana/web3.js";
import { loadConfig } from "./config.js";
import { fetchBinanceCandlesRange } from "./backtest/fetchCandles.js";
import { evaluateStrategy } from "./strategy.js";
import { getOnChainSolBalance, getOnChainUsdcBalance } from "./balanceCheck.js";
import { findAgentByName, chatWithAgent, listAutomations, deleteAutomation } from "./clawpumpRest.js";
import { logger } from "./logger.js";

const SOL_SYMBOL = "SOLUSDT"; // Binance symbol used to compute the signal
const CANDLE_INTERVAL = "15m";
const CANDLE_INTERVAL_MS = 15 * 60 * 1000;
const CANDLES_NEEDED = 200; // comfortably covers even a 50-period trend SMA

/**
 * One full recalibration cycle:
 *  1. Pull recent real SOL price history (same source/interval style as
 *     the backtests).
 *  2. Run the exact same strategy logic (trend or mean-reversion, per
 *     config) to get the CURRENT computed entry/exit levels.
 *  3. Read Novi's actual on-chain balance to size the trade as a % of
 *     real current portfolio value, same discipline as the local agent.
 *  4. Tell Novi via chat to replace its automations with fresh ones at
 *     these levels. This costs one paid chat turn per call — call this
 *     sparingly (a few times a day), not continuously.
 */
export async function recalibrateNoviAutomation(): Promise<void> {
  const config = loadConfig();
  const cpkKey = config.clawpumpApiKey;
  if (!cpkKey) {
    throw new Error("CLAWPUMP_API_KEY is required.");
  }

  logger.info("Fetching recent SOL price history...");
  const candles = await fetchBinanceCandlesRange(SOL_SYMBOL, CANDLE_INTERVAL, CANDLES_NEEDED);
  const priceHistory = candles.map((c) => c.close);
  const currentPrice = priceHistory[priceHistory.length - 1];

  const decision = evaluateStrategy(SOL_SYMBOL, priceHistory, {
    ...config,
    pollIntervalMs: CANDLE_INTERVAL_MS,
  });

  if (!decision) {
    logger.warn("Not enough price history to compute a signal yet. Skipping this cycle.");
    return;
  }

  logger.info(`Strategy mode: ${config.strategyMode}. Decision: ${decision.reason}`);

  const agent = await findAgentByName(cpkKey, "Novi");
  if (!agent) {
    throw new Error('No agent named "Novi" found on this account.');
  }

  const connection = new Connection(config.rpcUrl, "confirmed");
  const ownerPubkey = new PublicKey(agent.walletAddress);
  const [usdcBalance, solBalance] = await Promise.all([
    getOnChainUsdcBalance(connection, ownerPubkey),
    getOnChainSolBalance(connection, ownerPubkey),
  ]);
  const portfolioValueUsdc = usdcBalance + solBalance * currentPrice;

  logger.info(
    `Novi's wallet: ${usdcBalance.toFixed(2)} USDC + ${solBalance.toFixed(4)} SOL ` +
      `(≈$${portfolioValueUsdc.toFixed(2)} total).`
  );

  // Determine buy/sell trigger levels based on the strategy mode. Native
  // price automations only support simple thresholds, which maps cleanly
  // onto mean-reversion's band levels but only approximately onto trend
  // mode's crossover logic (there's no clean single "trigger price" for a
  // crossover event, so trend mode gets a cruder approximation here).
  let buyTriggerPrice: number | null = null;
  let sellTriggerPrice: number | null = null;

  if (config.strategyMode === "meanreversion" && decision.lowerBand && decision.smaFast) {
    buyTriggerPrice = decision.lowerBand;
    sellTriggerPrice = decision.smaFast; // smaFast holds the basis/average in this mode
  } else if (config.strategyMode === "trend") {
    // Approximate: buy near the current price if conditions are trending
    // favorably, sell at the configured trailing-stop distance above that.
    // This is a much rougher fit for trend-following than for mean
    // reversion — flagged clearly in the chat instruction below too.
    buyTriggerPrice = currentPrice * (1 - config.stopLossPct / 2);
    sellTriggerPrice = currentPrice * (1 + config.trailingStopPct);
  }

  if (!buyTriggerPrice || !sellTriggerPrice) {
    logger.warn("Could not compute trigger levels from the current decision. Skipping.");
    return;
  }

  const positionSizeUsdc = Math.min(
    portfolioValueUsdc * config.maxPositionPct,
    usdcBalance // never suggest spending more USDC than the wallet actually has
  );

  if (positionSizeUsdc < 1) {
    logger.warn(
      `Computed position size ($${positionSizeUsdc.toFixed(2)}) is negligible or USDC balance ` +
        `is too low. Skipping this cycle — fund the wallet with more USDC to proceed.`
    );
    return;
  }

  // Cost-aware check, same principle as the local mean-reversion filter:
  // don't bother if the move between buy and sell trigger doesn't clear
  // the assumed round-trip DEX cost.
  const potentialEdge = (sellTriggerPrice - buyTriggerPrice) / buyTriggerPrice;
  const requiredEdge = config.minEdgeMultiple * config.dexSwapCostPct;
  if (potentialEdge < requiredEdge) {
    logger.warn(
      `Potential move (${(potentialEdge * 100).toFixed(2)}%) between trigger levels doesn't clear ` +
        `the cost-aware minimum (${(requiredEdge * 100).toFixed(2)}%). Skipping this cycle rather ` +
        `than setting up a trade too small to be worth the fee.`
    );
    return;
  }

  // Clean up any automations from a previous cycle before creating fresh
  // ones — there's no update endpoint, so this is delete-then-recreate.
  // Only touch TRADING automations (actionType "tool_call") — never
  // informational/social ones (actionType "agent_prompt").
  const existing = await listAutomations(cpkKey, agent.id);
  const tradingOnes = existing.filter((a) => a.actionType === "tool_call");
  for (const a of tradingOnes) {
    logger.info(`Removing previous trading automation ${a.id} (${a.name}) before recalibrating.`);
    await deleteAutomation(cpkKey, a.id);
  }

  const instruction =
    `Update your trading setup for SOL based on fresh analysis:\n` +
    `1. Delete any existing SOL price automations if any remain.\n` +
    `2. Create a price automation: if SOL drops to $${buyTriggerPrice.toFixed(4)} or below, ` +
    `buy $${positionSizeUsdc.toFixed(2)} of SOL.\n` +
    `3. Create a second price automation: if SOL rises to $${sellTriggerPrice.toFixed(4)} or above, ` +
    `sell your SOL position.\n` +
    `Confirm both were created with their exact trigger prices and amounts.`;

  logger.info("Sending recalibration instruction to Novi via chat...");
  logger.info(instruction);

  const reply = await chatWithAgent(cpkKey, agent.id, instruction);
  logger.info(`Novi's reply:\n${reply}`);
}
