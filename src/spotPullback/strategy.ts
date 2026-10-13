import type { Book, Candle, Plan, Setup, SpotRules } from "./config.js";
import { meanSetup, meanPlan, type MeanSignal } from "./meanReversion.js";

export function emaSeries(values: number[], period: number): number[] {
  const alpha = 2 / (period + 1), result: number[] = [];
  for (const x of values) result.push(result.length ? result.at(-1)! + alpha * (x - result.at(-1)!) : x);
  return result;
}
export function fiveMinute(bars: Candle[]): Candle[] {
  const result: Candle[] = [];
  for (let i = 0; i + 4 < bars.length; i++) {
    if (bars[i].time % 300000 !== 0) continue;
    const group = bars.slice(i, i + 5);
    if (group.some((b, j) => b.time !== group[0].time + j * 60000)) continue;
    result.push({ time: group[0].time, open: group[0].open, close: group[4].close,
      high: Math.max(...group.map(b => b.high)), low: Math.min(...group.map(b => b.low)), volume: group.reduce((a, b) => a + b.volume, 0) });
    i += 4;
  }
  return result;
}
export function upwardTrend(bars: Candle[], requireSlope = true): boolean {
  const grouped = fiveMinute(bars);
  if (grouped.length < 53) return false;
  const closes = grouped.map(b => b.close), fast = emaSeries(closes, 20), slow = emaSeries(closes, 50);
  return fast.at(-1)! > slow.at(-1)! && (!requireSlope ||
    (fast.at(-1)! > fast.at(-4)! && closes.at(-1)! > fast.at(-1)!));
}
export function atr14(bars: Candle[]): number {
  const ranges = bars.slice(1).map((b, i) => Math.max(b.high - b.low, Math.abs(b.high - bars[i].close), Math.abs(b.low - bars[i].close)));
  if (ranges.length < 14) return NaN;
  // Wilder smoothing, initialized with the first 14 true ranges.
  return ranges.slice(14).reduce((a, r) => (13 * a + r) / 14, ranges.slice(0, 14).reduce((a, r) => a + r, 0) / 14);
}
export function findSetup(symbol: string, bars: Candle[], btc: Candle[], rules: SpotRules): { setup?: Setup; reason: string } | MeanSignal {
  if (rules.meanReversion) return meanSetup(symbol, bars, rules);
  if (bars.length < rules.historyMinutes || bars.some((b, i) => i > 0 && b.time !== bars[i - 1].time + 60000)) return { reason: "incomplete history" };
  if (!upwardTrend(bars)) return { reason: "5m trend, slope or price strength" };
  if (symbol !== "BTCUSDT" && !upwardTrend(btc, false)) return { reason: "BTC market protection" };
  const closes = bars.map(b => b.close), ema = emaSeries(closes, 20), current = bars.at(-1)!, previous = bars.at(-2)!;
  const dips = bars.slice(-3).filter((b, i) => b.low <= ema[ema.length - 3 + i]);
  if (!dips.length) return { reason: "no pullback in last 3 candles" };
  if (!(current.close > ema.at(-1)! && current.close > previous.high)) return { reason: "no recovery confirmation" };
  const volumes = bars.slice(-21, -1).map(b => b.volume).sort((a, b) => a - b);
  const median = (volumes[9] + volumes[10]) / 2;
  if (current.volume <= median) return { reason: "recovery volume below median" };
  const atr = atr14(bars);
  if (!(atr > 0) || current.close - ema.at(-1)! > 0.5 * atr) return { reason: "recovery stretched beyond 0.5 ATR" };
  // Conservative resistance: any prior high in the configured window above the recovery.
  const above = bars.slice(-(rules.resistanceMinutes + 1), -1).map(b => b.high).filter(p => p > current.close);
  return { setup: { symbol, time: current.time + 60000, atr, pullbackLow: Math.min(...bars.slice(-3).map(b => b.low)),
    resistance: above.length ? Math.min(...above) : Number.MAX_VALUE }, reason: "trend -> dip -> recovery" };
}
export function roundTripCost(book: Book, rules: SpotRules): number {
  if (!Number.isFinite(rules.fee) || rules.fee < 0 || !Number.isFinite(rules.slippage) ||
    !Number.isFinite(rules.extraRoundTripCost) || rules.extraRoundTripCost < 0 || book.ask < book.bid || book.bid <= 0) return NaN;
  // Executable bid/ask already includes spread. Cost is used for planning, not deducted twice from P&L.
  return 2 * rules.fee + 2 * rules.slippage + (book.ask - book.bid) / book.ask + rules.extraRoundTripCost;
}
export function planTrade(setup: Setup, book: Book, rules: SpotRules, fillPrice?: number, value?: number): { plan?: Plan; candidate?: Plan; reason: string } {
  if (rules.meanReversion) return meanPlan(setup, book, rules, fillPrice, value);
  const cost = roundTripCost(book, rules), entry = fillPrice ?? book.ask * (1 + rules.slippage);
  if (!(cost > 0) || !Number.isFinite(entry) || !(setup.atr > 0)) return { reason: "unknown or invalid cost/price" };
  const stop = Math.min(entry - setup.atr, setup.pullbackLow - 0.1 * setup.atr);
  const stopPct = (entry - stop) / entry;
  if (!(stop > 0 && stopPct > 0)) return { reason: "invalid protective stop" };
  const reward = Math.max(3 * cost, cost + 1.5 * (stopPct + cost));
  const target = entry * (1 + reward);
  if (target - entry > 3 * setup.atr) return { reason: "target exceeds 3 ATR after costs" };
  if (setup.resistance < target) return { reason: "resistance before target" };
  return { plan: { ...setup, entry, stop, stopPct, cost, reward, target, score: (reward - cost) / cost }, reason: "cost-aware target approved" };
}
export function selectBest(plans: Plan[]): Plan | undefined {
  return [...plans].sort((a, b) => b.score - a.score || (a.costWin ?? a.cost) - (b.costWin ?? b.cost) || a.symbol.localeCompare(b.symbol))[0];
}
export function twoClosesBelow(bars: Candle[]): boolean {
  if (bars.length < 21) return false;
  const ema = emaSeries(bars.map(b => b.close), 20);
  return bars.at(-1)!.close < ema.at(-1)! && bars.at(-2)!.close < ema.at(-2)!;
}
