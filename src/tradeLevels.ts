import { evaluateStrategy } from "./strategy.js";
import type { AgentConfig } from "./types.js";

export interface TradeLevels {
  /** Direction of the buy trigger relative to the live price. */
  buyCondition: "at_or_below" | "at_or_above";
  buyTriggerPrice: number;
  takeProfitPrice: number;
  stopLossPrice: number;
  /** Exact SOL quantity the buy acquires — sells are sized to this, never "100% of holdings". */
  qtySol: number;
  strategyDescription: string;
}

/**
 * Converts the active strategy into concrete static price triggers that a
 * price automation can hold. Pure (no network), so it can be tested offline.
 *
 * Invariants this guarantees (checked in scripts/selfTest.ts):
 *  - the BUY trigger never fires the instant it's armed: it sits below the
 *    live price for mean reversion, above it for breakout
 *  - the TAKE-PROFIT is above both the live price and the buy price
 *  - the STOP-LOSS is below the buy price
 *
 * Returns null when the mode can't be expressed as static triggers (trend
 * mode: a moving-average crossover isn't a price level) or there isn't
 * enough history yet.
 */
export function computeTradeLevels(
  priceHistory: number[],
  currentPrice: number,
  config: AgentConfig,
  tradeSizeUsdc: number
): TradeLevels | null {
  const decision = evaluateStrategy("SOL", priceHistory, config);
  if (!decision) return null;

  if (config.strategyMode === "meanreversion") {
    if (decision.lowerBand === undefined) return null;
    // If price is already below the lower band, "buy at or below X" would
    // fire immediately — so keep the trigger just under the live price.
    const buy = Math.min(decision.lowerBand, currentPrice * 0.998);
    const requiredEdge = config.minEdgeMultiple * config.dexSwapCostPct;
    // Target: the mean, but never at/below the live price (instant fire) and
    // never less than the cost-aware minimum edge over the buy price.
    const tp = Math.max(decision.smaFast, buy * (1 + requiredEdge), currentPrice * 1.005);
    return {
      buyCondition: "at_or_below",
      buyTriggerPrice: buy,
      takeProfitPrice: tp,
      stopLossPrice: buy * (1 - config.stopLossPct),
      qtySol: tradeSizeUsdc / buy,
      strategyDescription:
        "a mean-reversion approach: buy only after price drops well below its recent average, " +
        "and sell when it recovers toward that average",
    };
  }

  if (config.strategyMode === "breakout") {
    if (decision.breakoutLevel === undefined) return null;
    // Buy only on strength: at the recent high, and never at/below the live
    // price (which would fire immediately).
    const buy = Math.max(decision.breakoutLevel, currentPrice * 1.002);
    return {
      buyCondition: "at_or_above",
      buyTriggerPrice: buy,
      takeProfitPrice: buy * (1 + config.takeProfitPct),
      stopLossPrice: buy * (1 - config.stopLossPct),
      qtySol: tradeSizeUsdc / buy,
      strategyDescription:
        `a breakout approach: buy only when price pushes above its recent ${config.breakoutPeriod}-hour ` +
        "high, with a fixed stop-loss and a fixed take-profit capping both the downside and the upside of each trade",
    };
  }

  return null; // trend mode isn't expressible as static price triggers
}
