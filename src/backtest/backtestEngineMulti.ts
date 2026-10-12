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
import type { EquityPoint, BacktestResult, OpenPositionSummary } from "./backtestEngine.js";

/**
 * Same logic as backtestEngine.ts's runBacktest, but for several symbols
 * sharing ONE portfolio and ONE risk state — mirroring exactly how the
 * live agent already trades a multi-token watchlist. This is the correct
 * way to test "more trade opportunities without loosening quality per
 * symbol": each symbol still has to clear the same bar, there's just more
 * than one chance per tick for something to clear it.
 *
 * All symbols must have candles of the same interval and (ideally) the
 * same aligned timestamps — fetch them all with the same interval/count.
 */
export function runMultiSymbolBacktest(
  candlesBySymbol: Map<string, Candle[]>,
  config: AgentConfig,
  intervalMs: number
): BacktestResult {
  const backtestConfig: AgentConfig = { ...config, pollIntervalMs: intervalMs };
  const portfolio = new PaperPortfolio(config.startingBalanceUsdc);
  const riskState = newRiskState(config.startingBalanceUsdc);
  const priceHistories = new Map<string, number[]>();
  const maxHistory = Math.max(config.smaSlowPeriod, config.rsiPeriod, config.smaTrendPeriod, config.breakoutPeriod) + 10;
  const equityCurve: EquityPoint[] = [];
  let costBlockedCount = 0;
  let buySignals = 0;
  const rejections: Record<string, number> = {};

  const symbols = [...candlesBySymbol.keys()];
  const seriesLength = Math.min(...symbols.map((s) => candlesBySymbol.get(s)!.length));

  for (let i = 0; i < seriesLength; i++) {
    // Use the first symbol's timestamp for this tick as the shared clock.
    const now = candlesBySymbol.get(symbols[0])![i].openTime;
    const currentPrices = new Map<string, number>();
    for (const symbol of symbols) {
      currentPrices.set(symbol, candlesBySymbol.get(symbol)![i].close);
    }

    rollDailyStateIfNeeded(riskState, portfolio.totalEquity(currentPrices), now);
    updateDrawdownKillSwitch(riskState, config, portfolio.totalEquity(currentPrices));

    for (const symbol of symbols) {
      const price = currentPrices.get(symbol)!;
      const history = priceHistories.get(symbol) ?? [];
      history.push(price);
      if (history.length > maxHistory) history.shift();
      priceHistories.set(symbol, history);

      const exitTrigger = portfolio.checkExitTriggers(symbol, price);
      if (exitTrigger) {
        const closed = portfolio.closePosition(symbol, price, exitTrigger, now, config.dexSwapCostPct);
        if (closed) {
          recordClosedTradePnl(riskState, closed.pnlUsdc);
          if (closed.pnlUsdc < 0) startCooldown(riskState, symbol, backtestConfig, now);
        }
        continue;
      }

      const decision = evaluateStrategy(symbol, history, backtestConfig);
      if (decision?.costBlocked) costBlockedCount++;
      if (config.exitOnSignal && decision?.signal === "SELL" && portfolio.openPositions.has(symbol)) {
        const closed = portfolio.closePosition(symbol, price, "SIGNAL_EXIT", now, config.dexSwapCostPct);
        if (closed) {
          recordClosedTradePnl(riskState, closed.pnlUsdc);
          if (closed.pnlUsdc < 0) startCooldown(riskState, symbol, backtestConfig, now);
        }
      } else if (decision?.signal === "BUY" && !portfolio.openPositions.has(symbol)) {
        const vol = stddev(history, Math.min(10, history.length)) ?? 0;
        const volatilityRatio = price > 0 ? vol / price : 0;

        const risk = checkEntry(
          backtestConfig,
          riskState,
          portfolio.totalEquity(currentPrices),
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

    equityCurve.push({ time: now, equity: portfolio.totalEquity(currentPrices) });
  }

  const finalPrices = new Map<string, number>();
  for (const symbol of symbols) {
    const candles = candlesBySymbol.get(symbol)!;
    finalPrices.set(symbol, candles[seriesLength - 1]?.close ?? 0);
  }

  const openPositionsAtEnd: OpenPositionSummary[] = [...portfolio.openPositions.values()].map(
    (pos) => {
      const currentPrice = finalPrices.get(pos.mint) ?? pos.entryPrice;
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
    finalEquity: portfolio.totalEquity(finalPrices),
    openPositionsAtEnd,
    costBlockedCount,
    buySignals,
    rejections,
  };
}
