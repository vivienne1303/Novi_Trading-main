import type { AgentConfig, ClosedTrade } from "../types.js";
import { takeProfitPctFor, trailingStopPctFor } from "../config.js";
import type { Candle } from "./fetchCandles.js";
import { evaluateStrategy } from "../strategy.js";
import { stddev } from "../indicators.js";
import {
  checkEntry,
  newRiskState,
  recordClosedTradePnl,
  rollDailyStateIfNeeded,
  startCooldown,
  updateDrawdownKillSwitch,
} from "../riskManager.js";
import { PaperPortfolio } from "../portfolio.js";

export interface EquityPoint {
  time: number;
  equity: number;
}

export interface OpenPositionSummary {
  mint: string;
  entryPrice: number;
  currentPrice: number;
  unrealizedPnlPct: number;
}

export interface BacktestResult {
  trades: ClosedTrade[];
  equityCurve: EquityPoint[];
  startingEquity: number;
  finalEquity: number;
  openPositionsAtEnd: OpenPositionSummary[];
  costBlockedCount: number; // setups that existed but failed only the cost-edge filter
  buySignals: number; // BUY signals that reached the risk gate
  rejections: Record<string, number>; // why those signals were blocked, by RiskCheckResult.code
}

/**
 * Runs the SAME evaluateStrategy / checkEntry / PaperPortfolio logic used
 * live, but stepping through historical candles instead of live polling.
 * Each candle's close price is treated as one "tick" — the same way the
 * live agent treats one price poll as one tick. `intervalMs` (the candle's
 * real-world duration) stands in for POLL_INTERVAL_MS so time-based rules
 * like the loss cooldown scale correctly against the historical timeline.
 */
export function runBacktest(
  candles: Candle[],
  config: AgentConfig,
  intervalMs: number,
  symbol: string
): BacktestResult {
  const backtestConfig: AgentConfig = { ...config, pollIntervalMs: intervalMs };
  const portfolio = new PaperPortfolio(config.startingBalanceUsdc);
  const riskState = newRiskState(config.startingBalanceUsdc);
  const priceHistory: number[] = [];
  const maxHistory = Math.max(config.smaSlowPeriod, config.rsiPeriod, config.smaTrendPeriod, config.breakoutPeriod) + 10;
  const equityCurve: EquityPoint[] = [];
  let costBlockedCount = 0;
  let buySignals = 0;
  const rejections: Record<string, number> = {};

  for (const candle of candles) {
    const now = candle.openTime;
    const price = candle.close;

    priceHistory.push(price);
    if (priceHistory.length > maxHistory) priceHistory.shift();

    const priceMap = new Map([[symbol, price]]);
    rollDailyStateIfNeeded(riskState, portfolio.totalEquity(priceMap), now);
    updateDrawdownKillSwitch(riskState, config, portfolio.totalEquity(priceMap));

    // 1. Exits take priority, exactly as in the live agent loop.
    const exitTrigger = portfolio.checkExitTriggers(symbol, price);
    if (exitTrigger) {
      const closed = portfolio.closePosition(symbol, price, exitTrigger, now, config.dexSwapCostPct);
      if (closed) {
        recordClosedTradePnl(riskState, closed.pnlUsdc);
        if (closed.pnlUsdc < 0) startCooldown(riskState, symbol, backtestConfig, now);
      }
    } else {
      // 2. Evaluate the strategy signal.
      const decision = evaluateStrategy(symbol, priceHistory, backtestConfig);
      if (decision?.costBlocked) costBlockedCount++;
      if (config.exitOnSignal && decision?.signal === "SELL" && portfolio.openPositions.has(symbol)) {
        const closed = portfolio.closePosition(symbol, price, "SIGNAL_EXIT", now, config.dexSwapCostPct);
        if (closed) {
          recordClosedTradePnl(riskState, closed.pnlUsdc);
          if (closed.pnlUsdc < 0) startCooldown(riskState, symbol, backtestConfig, now);
        }
      } else if (decision?.signal === "BUY" && !portfolio.openPositions.has(symbol)) {
        const vol = stddev(priceHistory, Math.min(10, priceHistory.length)) ?? 0;
        const volatilityRatio = price > 0 ? vol / price : 0;

        const risk = checkEntry(
          backtestConfig,
          riskState,
          portfolio.totalEquity(priceMap),
          portfolio.openPositions.size,
          volatilityRatio,
          symbol,
          now
        );

        buySignals++;
        if (!risk.approved) {
          const code = risk.code ?? "other";
          rejections[code] = (rejections[code] ?? 0) + 1;
        }
        if (risk.approved && risk.positionSizeUsdc) {
          portfolio.openPosition(
            symbol,
            price,
            risk.positionSizeUsdc,
            config.stopLossPct,
            trailingStopPctFor(config),
            now,
            takeProfitPctFor(config)
          );
        }
      }
    }

    equityCurve.push({ time: now, equity: portfolio.totalEquity(priceMap) });
  }

  // Mark any still-open position to market at the final candle so the
  // reported final equity reflects it, without pretending it was "closed"
  // by the strategy.
  const lastCandle = candles[candles.length - 1];
  const finalPriceMap = new Map([[symbol, lastCandle?.close ?? 0]]);
  const finalEquity = portfolio.totalEquity(finalPriceMap);

  const openPositionsAtEnd: OpenPositionSummary[] = [...portfolio.openPositions.values()].map(
    (pos) => {
      const currentPrice = finalPriceMap.get(pos.mint) ?? pos.entryPrice;
      return {
        mint: pos.mint,
        entryPrice: pos.entryPrice,
        currentPrice,
        unrealizedPnlPct: ((currentPrice - pos.entryPrice) / pos.entryPrice) * 100,
      };
    }
  );

  return {
    trades: portfolio.closedTrades,
    equityCurve,
    startingEquity: config.startingBalanceUsdc,
    finalEquity,
    openPositionsAtEnd,
    costBlockedCount,
    buySignals,
    rejections,
  };
}
