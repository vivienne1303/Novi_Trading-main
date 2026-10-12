import type { AgentConfig } from "../types.js";
import type { Candle } from "./fetchCandles.js";
import { runMultiSymbolBacktest } from "./backtestEngineMulti.js";
import { computeStats } from "./stats.js";

export interface SweepGrid {
  breakoutPeriods: number[];
  takeProfitPcts: number[];
  stopLossPcts: number[];
}

export const DEFAULT_GRID: SweepGrid = {
  breakoutPeriods: [24, 48, 72, 120, 168],
  takeProfitPcts: [0.06, 0.1, 0.15],
  stopLossPcts: [0.03, 0.05],
};

/**
 * Settings used when VALIDATING a strategy. The point is to measure the
 * strategy's own edge, not to be distorted by unrelated local risk gates:
 *  - a notional $10,000 balance, so the risk engine's "$1 minimum trade" rule
 *    can't silently reject every entry on a small real balance (this exact
 *    thing produced 0 trades everywhere once)
 *  - no volatility gate, daily-loss halt, trade cap or drawdown halt: those
 *    protect the LOCAL agent loop but do not govern live price automations
 *  - a fixed 8-candle cooldown after a loss, roughly one live re-arm cycle
 * Position SIZE percentage, stop, target and swap costs still come from .env.
 */
export function validationConfig(base: AgentConfig, symbolCount: number): AgentConfig {
  return {
    ...base,
    startingBalanceUsdc: 10_000,
    maxVolatilityRatio: 1,
    cooldownTicks: 8,
    maxTradesPerDay: 100_000,
    maxDailyLossPct: 1,
    maxTotalDrawdownPct: 1,
    maxOpenPositions: Math.max(1, symbolCount),
  };
}

export interface HalfResult {
  trades: number;
  /** BUY signals that reached the risk gate, and why any were blocked. */
  buySignals: number;
  blocked: Record<string, number>;
  winRatePct: number;
  expectancyPct: number; // net of assumed DEX costs, % per trade
  returnPct: number;
  maxDrawdownPct: number;
}

export interface SweepRow {
  breakoutPeriod: number;
  takeProfitPct: number;
  stopLossPct: number;
  first: HalfResult;
  second: HalfResult;
  verdict: "CONSISTENT" | "TOO FEW TRADES" | "NOT CONSISTENT";
}

function sliceAll(candlesBySymbol: Map<string, Candle[]>, from: number, to: number) {
  const out = new Map<string, Candle[]>();
  for (const [sym, c] of candlesBySymbol) out.set(sym, c.slice(from, to));
  return out;
}

function runHalf(
  candlesBySymbol: Map<string, Candle[]>,
  cfg: AgentConfig,
  intervalMs: number
): HalfResult {
  const result = runMultiSymbolBacktest(candlesBySymbol, cfg, intervalMs);
  const stats = computeStats(result.trades, result.equityCurve, cfg.startingBalanceUsdc);
  const wr = stats.winRatePct / 100;
  return {
    trades: stats.totalTrades,
    buySignals: result.buySignals,
    blocked: result.rejections,
    winRatePct: stats.winRatePct,
    expectancyPct: wr * stats.avgGainPct + (1 - wr) * stats.avgLossPct,
    returnPct: stats.totalReturnPct,
    maxDrawdownPct: stats.maxDrawdownPct,
  };
}

/** Equal-weight average buy-and-hold return across symbols over [from, to). */
export function buyAndHoldPct(candlesBySymbol: Map<string, Candle[]>, from: number, to: number): number {
  const rets: number[] = [];
  for (const c of candlesBySymbol.values()) {
    const seg = c.slice(from, to);
    if (seg.length >= 2) rets.push((seg[seg.length - 1].close / seg[0].close - 1) * 100);
  }
  return rets.length ? rets.reduce((a, b) => a + b, 0) / rets.length : 0;
}

/**
 * Runs every combination in the grid on the first half and second half of the
 * data separately. A setting is only "CONSISTENT" if it has enough trades and
 * positive net expectancy in BOTH halves — which guards against picking a
 * setting that only looks good because of one lucky stretch.
 *
 * Caveat: each half starts cold (it must re-build its lookback history), so
 * long lookbacks lose some trades at the start of the second half.
 */
export function runBreakoutSweep(
  candlesBySymbol: Map<string, Candle[]>,
  baseConfig: AgentConfig,
  intervalMs: number,
  grid: SweepGrid = DEFAULT_GRID,
  minTradesPerHalf = 3
): SweepRow[] {
  const len = Math.min(...[...candlesBySymbol.values()].map((c) => c.length));
  const mid = Math.floor(len / 2);
  const firstHalf = sliceAll(candlesBySymbol, 0, mid);
  const secondHalf = sliceAll(candlesBySymbol, mid, len);

  const vbase = validationConfig(baseConfig, candlesBySymbol.size);
  const rows: SweepRow[] = [];
  for (const breakoutPeriod of grid.breakoutPeriods) {
    for (const takeProfitPct of grid.takeProfitPcts) {
      for (const stopLossPct of grid.stopLossPcts) {
        const cfg: AgentConfig = {
          ...vbase,
          strategyMode: "breakout",
          breakoutPeriod,
          takeProfitPct,
          stopLossPct,
          trailingStopPct: 0,
        };
        const first = runHalf(firstHalf, cfg, intervalMs);
        const second = runHalf(secondHalf, cfg, intervalMs);

        let verdict: SweepRow["verdict"];
        if (first.trades < minTradesPerHalf || second.trades < minTradesPerHalf) {
          verdict = "TOO FEW TRADES";
        } else if (first.expectancyPct > 0 && second.expectancyPct > 0) {
          verdict = "CONSISTENT";
        } else {
          verdict = "NOT CONSISTENT";
        }
        rows.push({ breakoutPeriod, takeProfitPct, stopLossPct, first, second, verdict });
      }
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Multi-regime robustness
// ---------------------------------------------------------------------------

export interface RobustnessRow {
  breakoutPeriod: number;
  takeProfitPct: number;
  stopLossPct: number;
  /** Half-windows with enough trades to judge. */
  validSamples: number;
  positiveSamples: number;
  avgExpectancyPct: number;
  worstExpectancyPct: number;
  totalTrades: number;
  verdict: "ROBUST" | "NOT ROBUST" | "INSUFFICIENT DATA";
}

/**
 * Aggregates sweeps run over several DIFFERENT market windows (e.g. a crash, a
 * range, a rally). Each window contributes two samples (its two halves).
 *
 * A setting is ROBUST only if, across the samples that had enough trades, it
 * made money in at least `minPositiveFraction` of them AND on average. Passing
 * on a single rising market proves little (a strategy with no edge passes that
 * often by luck) — passing across crashes AND ranges AND rallies is much
 * harder to fake, though still no guarantee about the future.
 */
export function aggregateAcrossWindows(
  windows: SweepRow[][],
  minTradesPerSample = 3,
  minValidSamples = 6,
  minPositiveFraction = 0.75
): RobustnessRow[] {
  const acc = new Map<string, { row: SweepRow; samples: HalfResult[] }>();
  for (const rows of windows) {
    for (const r of rows) {
      const key = `${r.breakoutPeriod}|${r.takeProfitPct}|${r.stopLossPct}`;
      const entry = acc.get(key) ?? { row: r, samples: [] };
      entry.samples.push(r.first, r.second);
      acc.set(key, entry);
    }
  }

  const out: RobustnessRow[] = [];
  for (const { row, samples } of acc.values()) {
    const valid = samples.filter((h) => h.trades >= minTradesPerSample);
    const positive = valid.filter((h) => h.expectancyPct > 0).length;
    const avg = valid.length ? valid.reduce((a, h) => a + h.expectancyPct, 0) / valid.length : 0;
    const worst = valid.length ? Math.min(...valid.map((h) => h.expectancyPct)) : 0;

    let verdict: RobustnessRow["verdict"];
    if (valid.length < minValidSamples) verdict = "INSUFFICIENT DATA";
    else if (positive / valid.length >= minPositiveFraction && avg > 0) verdict = "ROBUST";
    else verdict = "NOT ROBUST";

    out.push({
      breakoutPeriod: row.breakoutPeriod,
      takeProfitPct: row.takeProfitPct,
      stopLossPct: row.stopLossPct,
      validSamples: valid.length,
      positiveSamples: positive,
      avgExpectancyPct: avg,
      worstExpectancyPct: worst,
      totalTrades: samples.reduce((a, h) => a + h.trades, 0),
      verdict,
    });
  }
  return out;
}

/**
 * Totals across every setting and window. If `trades` is 0 the test measured
 * nothing — that is a configuration/data problem to diagnose, NEVER evidence
 * that a strategy doesn't work. `blocked` says why signals didn't become trades.
 */
export function summarizeBlocked(windows: SweepRow[][]): {
  trades: number;
  signals: number;
  blocked: Record<string, number>;
} {
  let trades = 0;
  let signals = 0;
  const blocked: Record<string, number> = {};
  for (const rows of windows) {
    for (const r of rows) {
      for (const h of [r.first, r.second]) {
        trades += h.trades;
        signals += h.buySignals;
        for (const [k, v] of Object.entries(h.blocked)) blocked[k] = (blocked[k] ?? 0) + v;
      }
    }
  }
  return { trades, signals, blocked };
}

const BLOCK_HELP: Record<string, string> = {
  size_too_small: "trade size came out under $1 (the risk engine refuses smaller positions)",
  volatility: "volatility gate (MAX_VOLATILITY_RATIO) rejected the entry",
  cooldown: "the entry fell inside the cooldown after a recent loss",
  max_positions: "MAX_OPEN_POSITIONS was already reached",
  daily_loss: "the daily-loss halt was active",
  daily_cap: "the daily trade cap was reached",
  halted: "the permanent drawdown halt was active",
  other: "an unclassified risk-gate rejection",
};

/** Human-readable explanation for a result with no trades. */
export function explainNoTrades(summary: { signals: number; blocked: Record<string, number> }): string {
  if (summary.signals === 0) {
    return (
      "No breakout signals fired at all. Check that candles loaded for every window and that BREAKOUT_PERIOD " +
      "is shorter than the data available."
    );
  }
  const lines = Object.entries(summary.blocked)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `  - ${v} blocked because ${BLOCK_HELP[k] ?? k}`);
  return `${summary.signals} breakout signals fired but none became trades:\n${lines.join("\n")}`;
}
