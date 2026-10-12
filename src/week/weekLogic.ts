// Pure decision logic for the one-week SOL plan. No network, no clock reads,
// no randomness: every input is passed in, so scripts/weekSelfTest.ts can
// check each rule offline.
//
// Design rule: NO price in here is ever a constant. Every level is derived
// from (a) a live quote taken seconds before a Novi message, and (b) the actual
// on-chain fill. Anything that could have gone stale between commands is
// re-checked against the live price before it is acted on.

export interface DailyCandle {
  openTime: number; // ms
  close: number;
}

export interface WeekParams {
  fastSma: number; // exit when the daily close falls below this average
  slowSma: number; // only enter when the daily close is above this one too
  stopUsd: number; // stop is this many USD below the confirmed SOL entry price
  takeProfitUsd: number; // target is this many USD above the confirmed SOL entry price
  smaStopBufferPct: number; // stop sits this far below the fast SMA
  minTriggerGapPct: number; // a trigger must be at least this far from the live price when created
  ratchetMinStepPct: number; // only spend a chat turn moving the stop up if it rises this much
  priceTolerancePct: number; // Novi must abort if its own price differs from ours by more than this
  sourceDisagreePct: number; // our two price sources must agree within this
  noEntryLastHours: number; // don't open a new position this close to the end of the week
}

export const DEFAULT_WEEK_PARAMS: WeekParams = {
  fastSma: 20,
  slowSma: 50,
  stopUsd: 2,
  takeProfitUsd: 1,
  smaStopBufferPct: 0.01,
  minTriggerGapPct: 0.001,
  ratchetMinStepPct: 0.02,
  priceTolerancePct: 0.015,
  sourceDisagreePct: 0.01,
  noEntryLastHours: 48,
};

const DAY_MS = 86_400_000;

/**
 * Keeps only daily candles that have fully closed. Binance's last daily candle
 * is still forming; judging the trend on it would flip signals intraday.
 */
export function completedDailyCloses(candles: DailyCandle[], nowMs: number): number[] {
  return candles.filter((c) => c.openTime + DAY_MS <= nowMs).map((c) => c.close);
}

export function sma(values: number[], n: number): number | null {
  if (values.length < n) return null;
  let s = 0;
  for (let i = values.length - n; i < values.length; i++) s += values[i];
  return s / n;
}

export interface TrendState {
  close: number;
  fast: number;
  slow: number;
  entryAllowed: boolean; // close above BOTH averages
  exitSignal: boolean; // close below the fast average
}

export function trendState(closes: number[], p: WeekParams): TrendState | null {
  const fast = sma(closes, p.fastSma);
  const slow = sma(closes, p.slowSma);
  if (fast === null || slow === null) return null;
  const close = closes[closes.length - 1];
  return { close, fast, slow, entryAllowed: close > fast && close > slow, exitSignal: close < fast };
}

export type QuoteCheck = { ok: true; price: number } | { ok: false; reason: string };

/** Combines two independent quotes; refuses to act if they disagree. */
export function reconcileQuotes(
  primary: number | null,
  secondary: number | null,
  p: WeekParams
): QuoteCheck {
  const valid = (x: number | null): x is number => x !== null && Number.isFinite(x) && x > 0;
  if (!valid(primary) && !valid(secondary)) return { ok: false, reason: "no live price available" };
  if (valid(primary) && valid(secondary)) {
    const diff = Math.abs(primary - secondary) / primary;
    if (diff > p.sourceDisagreePct) {
      return {
        ok: false,
        reason: `price sources disagree by ${(diff * 100).toFixed(2)}% ($${primary.toFixed(2)} vs $${secondary.toFixed(2)})`,
      };
    }
    return { ok: true, price: secondary }; // prefer the on-chain (Jupiter) price: that's where Novi trades
  }
  return { ok: true, price: (valid(secondary) ? secondary : primary) as number };
}

export type ExitPlan =
  | { kind: "place"; stop: number; takeProfit: number }
  | { kind: "sell_now"; reason: string };

/**
 * Exit levels for a CONFIRMED position, from the actual fill price and the
 * live price right now. If the market has already moved through a level while
 * we were waiting for the fill, placing that trigger would be pointless or
 * wrong, so we sell at market instead.
 */
export function computeExitPlan(
  entryPrice: number,
  livePrice: number,
  fastSmaValue: number,
  p: WeekParams
): ExitPlan {
  const stop = entryPrice - p.stopUsd;
  const takeProfit = entryPrice + p.takeProfitUsd;
  if (livePrice <= stop * (1 + p.minTriggerGapPct)) {
    return { kind: "sell_now", reason: `live $${livePrice.toFixed(2)} is already at/near the stop $${stop.toFixed(2)}` };
  }
  if (livePrice >= takeProfit * (1 - p.minTriggerGapPct)) {
    return { kind: "sell_now", reason: `live $${livePrice.toFixed(2)} is already at/near the target $${takeProfit.toFixed(2)}` };
  }
  return { kind: "place", stop, takeProfit };
}

/** Did the buy actually land on-chain? Judged from the balance change, not from Novi's reply. */
export function detectFill(
  baselineSol: number,
  baselineUsdc: number,
  nowSol: number,
  nowUsdc: number,
  expectedQty: number
): { filled: boolean; qty: number; usdcSpent: number } {
  const qty = nowSol - baselineSol;
  const usdcSpent = baselineUsdc - nowUsdc;
  return { filled: qty >= expectedQty * 0.9 && usdcSpent > 0, qty: Math.max(0, qty), usdcSpent: Math.max(0, usdcSpent) };
}

/** Is the position still in the wallet, or did a stop / take-profit leg sell it? */
export function positionStillHeld(baselineSol: number, qty: number, nowSol: number): boolean {
  return nowSol - baselineSol >= qty * 0.5;
}

/**
 * The most SOL any sell may request: the measured position, and never so much
 * that the wallet drops below the SOL it held before we bought (funded SOL).
 */
export function safeSellQty(positionQty: number, baselineSol: number, nowSol: number): number {
  const headroom = nowSol - baselineSol;
  return Math.max(0, Math.min(positionQty, headroom));
}

export function tradeSizeUsdc(
  requested: number | null,
  usdcBalance: number,
  portfolioValue: number,
  maxPositionPct: number
): { usdc: number; note: string } {
  const cap = Math.min(usdcBalance - 0.5, portfolioValue * 0.5); // keep a little USDC; never over half the portfolio
  const want = requested ?? portfolioValue * maxPositionPct;
  const usdc = Math.floor(Math.min(want, cap) * 100) / 100;
  const note =
    requested === null
      ? `WEEK_TRADE_USDC not set: using MAX_POSITION_PCT (${(maxPositionPct * 100).toFixed(0)}% of portfolio)`
      : want > cap
        ? `WEEK_TRADE_USDC $${requested} capped to $${usdc.toFixed(2)} (keep $0.50 USDC, max 50% of portfolio)`
        : `WEEK_TRADE_USDC $${requested}`;
  return { usdc, note };
}

export function canEnterNow(nowMs: number, weekEndsAtMs: number, p: WeekParams): boolean {
  return weekEndsAtMs - nowMs > p.noEntryLastHours * 3_600_000;
}
