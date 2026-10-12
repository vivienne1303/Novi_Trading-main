import { sma, rsi, stddev } from "./indicators.js";
import type { AgentConfig, StrategyDecision } from "./types.js";

/**
 * Dispatches to whichever strategy mode is configured. Both modes share
 * the same risk manager, position sizing, stop-loss, and trailing stop —
 * only the entry/exit LOGIC differs between them.
 */
export function evaluateStrategy(
  mint: string,
  priceHistory: number[],
  config: AgentConfig
): StrategyDecision | null {
  if (config.strategyMode === "meanreversion") {
    return evaluateMeanReversionStrategy(mint, priceHistory, config);
  }
  if (config.strategyMode === "breakout") {
    return evaluateBreakoutStrategy(mint, priceHistory, config);
  }
  return evaluateTrendStrategy(mint, priceHistory, config);
}

/**
 * Trend-filtered pullback strategy (the default, lower-risk mode): a fast
 * SMA crossing above a slow SMA suggests emerging upward momentum, but a
 * BUY is only allowed when price is also above a longer-term trend SMA —
 * i.e. we only trade WITH the prevailing direction, not against it. This
 * trades less often, but skips a large share of the whipsaw losses a
 * crossover-only strategy takes in choppy/downward markets. Historically
 * this style has a LOW win rate but occasional large winners — that's the
 * expected shape of the results, not a sign something is wrong.
 */
export function evaluateTrendStrategy(
  mint: string,
  priceHistory: number[],
  config: AgentConfig
): StrategyDecision | null {
  const fast = sma(priceHistory, config.smaFastPeriod);
  const slow = sma(priceHistory, config.smaSlowPeriod);
  const trend = sma(priceHistory, config.smaTrendPeriod); // null until enough history
  const r = rsi(priceHistory, config.rsiPeriod);
  const currentPrice = priceHistory[priceHistory.length - 1];

  if (fast === null || slow === null || r === null) {
    return null; // not enough history yet even for the short-term signal
  }

  const prevHistory = priceHistory.slice(0, -1);
  const prevFast = sma(prevHistory, config.smaFastPeriod);
  const prevSlow = sma(prevHistory, config.smaSlowPeriod);

  let signal: StrategyDecision["signal"] = "HOLD";
  let reason = "No crossover detected.";

  if (prevFast !== null && prevSlow !== null) {
    const crossedUp = prevFast <= prevSlow && fast > slow;
    const crossedDown = prevFast >= prevSlow && fast < slow;
    const trendOk = trend !== null && currentPrice > trend;

    if (crossedUp && trend === null) {
      reason = `Bullish crossover, but trend filter needs ${config.smaTrendPeriod} ticks of ` +
        `history first — skipping entry until then.`;
    } else if (crossedUp && !trendOk) {
      reason = `Bullish crossover but price ${currentPrice.toFixed(4)} is below the ` +
        `trend SMA ${trend!.toFixed(4)} — skipping entry.`;
    } else if (crossedUp && trendOk && r >= config.rsiOverbought) {
      reason = `Bullish crossover in an uptrend, but RSI ${r.toFixed(1)} is overbought — skipping entry.`;
    } else if (crossedUp && trendOk && r < config.rsiOverbought) {
      signal = "BUY";
      reason = `Fast SMA crossed above slow SMA (${fast.toFixed(4)} > ${slow.toFixed(4)}) ` +
        `while price is above the trend SMA with RSI ${r.toFixed(1)} (not overbought).`;
    } else if (crossedDown && r > config.rsiOversold) {
      signal = "SELL";
      reason = `Fast SMA crossed below slow SMA (${fast.toFixed(4)} < ${slow.toFixed(
        4
      )}) with RSI ${r.toFixed(1)} (not oversold).`;
    } else if (crossedDown && r <= config.rsiOversold) {
      reason = `Bearish crossover but RSI ${r.toFixed(1)} is oversold — skipping exit signal.`;
    }
  }

  return { mint, signal, reason, smaFast: fast, smaSlow: slow, smaTrend: trend, rsi: r };
}

/**
 * Mean-reversion strategy (the higher-frequency, higher-risk mode): bets
 * that a price stretched far below its recent average, combined with an
 * oversold RSI, will snap back toward that average — the opposite premise
 * of trend-following. Bollinger-style bands (SMA ± N standard deviations)
 * define "stretched"; RSI confirms momentum has genuinely been beaten down,
 * not just drifted. Exit is on reversion (price back at/above the average,
 * or RSI recovering past a neutral level), not on a big trend continuing.
 *
 * COST-AWARE ENTRY FILTER: a mean-reversion trade only has real value if
 * the expected reversion move is meaningfully bigger than what it costs to
 * make the round trip on a real DEX (LP fee + slippage, config.dexSwapCostPct).
 * A "correct" call on a tiny reversion can still be a net loser after costs.
 * This mode requires the potential move back to the average to be at least
 * config.minEdgeMultiple times the assumed round-trip cost before it will
 * even consider entering — trades that are directionally right but too
 * small to be worth the fee are skipped, not taken.
 *
 * This fires far more often than the trend strategy — ranges and pullbacks
 * happen constantly — and historically has a HIGHER win rate with SMALLER
 * average wins. The real risk: it buys dips by design, so a genuine crash
 * or strong breakout (not a range) produces a string of real losses, not
 * just a skipped trade.
 */
export function evaluateMeanReversionStrategy(
  mint: string,
  priceHistory: number[],
  config: AgentConfig
): StrategyDecision | null {
  const basis = sma(priceHistory, config.meanReversionPeriod);
  const dev = stddev(priceHistory, config.meanReversionPeriod);
  const r = rsi(priceHistory, config.rsiPeriod);
  const currentPrice = priceHistory[priceHistory.length - 1];

  if (basis === null || dev === null || r === null) {
    return null; // not enough history yet
  }

  const lowerBand = basis - config.meanReversionBandMult * dev;
  const upperBand = basis + config.meanReversionBandMult * dev;

  let signal: StrategyDecision["signal"] = "HOLD";
  let reason = `Price ${currentPrice.toFixed(4)} within bands ` +
    `[${lowerBand.toFixed(4)}, ${upperBand.toFixed(4)}] — no reversion setup.`;

  // Potential upside if price fully reverts to the average, as a fraction
  // of current price — this is what has to clear the cost bar.
  const potentialEdge = (basis - currentPrice) / currentPrice;
  const requiredEdge = config.minEdgeMultiple * config.dexSwapCostPct;

  if (currentPrice <= lowerBand && r < config.meanReversionRsiOversold) {
    if (potentialEdge < requiredEdge) {
      reason = `Price at/below lower band with RSI ${r.toFixed(1)} oversold, but potential ` +
        `reversion (${(potentialEdge * 100).toFixed(2)}%) is below the cost-aware minimum ` +
        `(${(requiredEdge * 100).toFixed(2)}% = ${config.minEdgeMultiple}x assumed ` +
        `${(config.dexSwapCostPct * 100).toFixed(2)}% round-trip cost) — not worth the fee, skipping.`;
      return {
        mint,
        signal,
        reason,
        smaFast: basis,
        smaSlow: basis,
        smaTrend: null,
        rsi: r,
        lowerBand,
        upperBand,
        costBlocked: true,
      };
    } else {
      signal = "BUY";
      reason = `Price ${currentPrice.toFixed(4)} at/below lower band ${lowerBand.toFixed(4)} ` +
        `with RSI ${r.toFixed(1)} oversold. Potential reversion ${(potentialEdge * 100).toFixed(2)}% ` +
        `clears the ${(requiredEdge * 100).toFixed(2)}% cost-aware minimum.`;
    }
  } else if (currentPrice <= lowerBand && r >= config.meanReversionRsiOversold) {
    reason = `Price below lower band but RSI ${r.toFixed(1)} isn't oversold yet — waiting for confirmation.`;
  } else if (currentPrice >= basis || r >= config.meanReversionRsiExit) {
    signal = "SELL";
    reason = `Price ${currentPrice.toFixed(4)} reverted to/above the average ${basis.toFixed(4)} ` +
      `(or RSI ${r.toFixed(1)} recovered) — reversion complete, exiting.`;
  }

  return {
    mint,
    signal,
    reason,
    smaFast: basis,
    smaSlow: basis,
    smaTrend: null,
    rsi: r,
    lowerBand,
    upperBand,
  };
}

/**
 * Breakout strategy (designed around DEX costs): buy when price closes above
 * the highest close of the previous `breakoutPeriod` periods — a new local high,
 * i.e. momentum confirming — and exit ONLY via a fixed stop-loss or a fixed
 * take-profit target (set at entry from STOP_LOSS_PCT / TAKE_PROFIT_PCT).
 *
 * Why this shape:
 *  - With ~0.6% round-trip swap costs, a strategy needs wins much larger than
 *    the fee. Mean reversion targets ~1% moves, which the fee eats; a breakout
 *    with a 10% target is barely dented by it.
 *  - Expect a LOW win rate (roughly a third of trades) with wins bigger than
 *    losses. That is the normal, healthy shape for this style — not a bug. It
 *    only makes money if the win rate clears break-even for the chosen
 *    stop/target (e.g. ~37% for a 5% stop and 10% target, net of costs).
 *  - Fixed stop + fixed target are exactly what static ClawPump price
 *    automations can hold, so the backtest mirrors what can really be deployed.
 *
 * This mode never emits SELL — exits are purely stop/target, so EXIT_ON_SIGNAL
 * has no effect here. It also has known weaknesses: it loses in choppy,
 * range-bound markets (false breakouts), and a backtest window that happens to
 * be a strong uptrend will flatter it. Test across different regimes.
 */
export function evaluateBreakoutStrategy(
  mint: string,
  priceHistory: number[],
  config: AgentConfig
): StrategyDecision | null {
  const period = config.breakoutPeriod;
  if (priceHistory.length < period + 1) return null; // need a full lookback plus the current bar

  const currentPrice = priceHistory[priceHistory.length - 1];
  const prior = priceHistory.slice(-(period + 1), -1); // previous N closes, excluding the current one
  let priorHigh = -Infinity;
  for (const p of prior) if (p > priorHigh) priorHigh = p;

  const avg = sma(priceHistory, period) ?? currentPrice;
  const r = rsi(priceHistory, config.rsiPeriod) ?? 50;

  const isBreakout = currentPrice > priorHigh;
  const reason = isBreakout
    ? `Close ${currentPrice.toFixed(4)} broke above the prior ${period}-period high ` +
      `${priorHigh.toFixed(4)} — momentum breakout.`
    : `Close ${currentPrice.toFixed(4)} is below the prior ${period}-period high ` +
      `${priorHigh.toFixed(4)} — no breakout.`;

  return {
    mint,
    signal: isBreakout ? "BUY" : "HOLD",
    reason,
    smaFast: avg,
    smaSlow: avg,
    smaTrend: null,
    rsi: r,
    breakoutLevel: priorHigh,
  };
}
