import type { ClosedTrade } from "../types.js";
import type { EquityPoint } from "./backtestEngine.js";

export interface BacktestStats {
  totalTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  avgGainPct: number; // average % gain across winning trades
  avgLossPct: number; // average % loss across losing trades (negative)
  totalReturnPct: number;
  maxDrawdownPct: number;
  startingEquity: number;
  finalEquity: number;
}

export function computeStats(
  trades: ClosedTrade[],
  equityCurve: EquityPoint[],
  startingEquity: number
): BacktestStats {
  const wins = trades.filter((t) => t.pnlUsdc > 0);
  const losses = trades.filter((t) => t.pnlUsdc <= 0);

  const avgGainPct = wins.length
    ? (wins.reduce((sum, t) => sum + t.pnlPct, 0) / wins.length) * 100
    : 0;
  const avgLossPct = losses.length
    ? (losses.reduce((sum, t) => sum + t.pnlPct, 0) / losses.length) * 100
    : 0;

  // Max drawdown: largest peak-to-trough decline in equity at any point
  // in the run, expressed as a percentage of that peak.
  let peak = startingEquity;
  let maxDrawdownPct = 0;
  for (const point of equityCurve) {
    if (point.equity > peak) peak = point.equity;
    const drawdown = peak > 0 ? (peak - point.equity) / peak : 0;
    if (drawdown > maxDrawdownPct) maxDrawdownPct = drawdown;
  }

  const finalEquity = equityCurve.length
    ? equityCurve[equityCurve.length - 1].equity
    : startingEquity;
  const totalReturnPct =
    startingEquity > 0 ? ((finalEquity - startingEquity) / startingEquity) * 100 : 0;

  return {
    totalTrades: trades.length,
    wins: wins.length,
    losses: losses.length,
    winRatePct: trades.length ? (wins.length / trades.length) * 100 : 0,
    avgGainPct,
    avgLossPct,
    totalReturnPct,
    maxDrawdownPct: maxDrawdownPct * 100,
    startingEquity,
    finalEquity,
  };
}
