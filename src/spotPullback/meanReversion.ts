import type { Book, Candle, Plan, Readings, Setup, SpotRules } from "./config.js";
import { adxWilder, aggregateCandles, atrWilder, bollinger, rsiWilder } from "./indicators.js";

export interface MeanSignal { setup?: Setup; reason: string; indicators: Readings; signalTime: number | null; regime: string }
export function meanSetup(symbol: string, raw: Candle[], rules: SpotRules): MeanSignal {
  const c = rules.meanReversion!;
  const signal = aggregateCandles(raw, c.signalMinutes), regime = aggregateCandles(raw, c.regimeMinutes);
  if (raw.some((b, i) => i > 0 && b.time !== raw[i - 1].time + 60000)) return { indicators: {}, signalTime: null, regime: "unknown", reason: "missing raw candles" };
  return meanFrames(symbol, signal, regime, rules);
}
export function meanFrames(symbol: string, signalInput: Candle[], regimeInput: Candle[], rules: SpotRules): MeanSignal {
  const c = rules.meanReversion!;
  const signal = signalInput.slice(-c.minimumCandles), regime = regimeInput.slice(-c.minimumCandles);
  const empty = { indicators: {}, signalTime: signal.length ? signal.at(-1)!.time + c.signalMinutes * 60000 : null, regime: "unknown" };
  if (signal.length < c.minimumCandles || regime.length < c.minimumCandles ||
    signal.some((b, i) => i > 0 && b.time !== signal[i - 1].time + c.signalMinutes * 60000) ||
    regime.some((b, i) => i > 0 && b.time !== regime[i - 1].time + c.regimeMinutes * 60000)) {
    return { ...empty, reason: "need 200 contiguous completed candles per timeframe" };
  }
  const closes = signal.map(b => b.close), bands = bollinger(closes, c.bbPeriod, c.bbDeviation), rsi = rsiWilder(closes, c.rsiPeriod);
  const atr = atrWilder(signal, c.atrPeriod), adx = adxWilder(regime, c.adxPeriod).at(-1)!;
  const a = signal.at(-2)!, b = signal.at(-1)!, ba = bands.at(-2)!, bb = bands.at(-1)!;
  const ra = rsi.at(-2)!, rb = rsi.at(-1)!, ab = atr.at(-1)!, aa = atr.at(-2)!;
  const readings: Readings = { bbMiddleA: ba?.middle, bbLowerA: ba?.lower, bbMiddle: bb?.middle, bbLower: bb?.lower,
    rsiA: ra ?? undefined, rsi: rb ?? undefined, atr: ab ?? undefined, atrBeforeB: aa ?? undefined,
    adx: adx ?? undefined, candleRange: b.high - b.low, bbUpper: bb?.upper,
    regimeTimestamp: new Date(regime.at(-1)!.time + c.regimeMinutes * 60000).toISOString() };
  const info = { indicators: readings, signalTime: empty.signalTime, regime: adx !== null && adx < c.adxMaximum ? "range-filter-pass" : "directional-filter-block" };
  if (!ba || !bb || ra === null || rb === null || ab === null || aa === null || adx === null) return { ...info, reason: "indicator warmup" };
  if (!(adx < c.adxMaximum)) return { ...info, reason: "15m ADX is not below 20" };
  if (!(aa > 0) || b.high - b.low > c.shockAtr * aa) return { ...info, reason: "signal candle range exceeds 2.5 pre-candle ATR" };
  if (!(a.close < ba.lower && ra < c.rsiLevel)) return { ...info, reason: "A is not below lower band with oversold RSI" };
  if (!(b.close > bb.lower && rb > c.rsiLevel && ra < c.rsiLevel && b.close > a.close)) return { ...info, reason: "B lacks band re-entry and RSI recovery" };
  const signalLow = Math.min(a.low, b.low);
  return { ...info, reason: "oversold A -> recovery B in low-ADX regime", setup: {
    symbol, time: empty.signalTime!, atr: ab, pullbackLow: signalLow, resistance: Number.MAX_VALUE,
    signalLow, frozenStop: signalLow - c.stopAtr * ab, frozenTarget: bb.middle, indicators: readings,
  } };
}

export function meanPlan(setup: Setup, book: Book, rules: SpotRules, fill?: number, value = rules.balance * rules.capitalPct):
  { plan?: Plan; candidate?: Plan; reason: string } {
  const c = rules.meanReversion!, entry = fill ?? book.ask * (1 + rules.slippage);
  const stop = setup.frozenStop, target = setup.frozenTarget;
  if (![entry, stop, target, value, rules.fee, rules.slippage, rules.extraRoundTripCost, c.fixedEntryCost, c.fixedExitCost].every(x => typeof x === "number" && Number.isFinite(x)) ||
    !(value > 0) || rules.fee < 0 || rules.slippage < 0 || rules.extraRoundTripCost < 0 || c.fixedEntryCost < 0 || c.fixedExitCost < 0 || book.bid <= 0 || book.ask < book.bid) {
    return { reason: "unknown or invalid execution costs" };
  }
  if (!(stop! > 0 && stop! < entry && entry < target!)) return { reason: "original stop < executable entry < frozen middle band fails" };
  if (book.bid <= stop!) return { reason: "executable bid already breaches original stop" };
  // E already includes the executable ask and entry slippage. Stop/target trigger
  // on executable bids. Do not charge those spread/entry-slippage costs again.
  const entryRate = rules.fee + rules.extraRoundTripCost / 2;
  const exitLossRate = 1 - (1 - rules.slippage) * (1 - entryRate);
  const fixed = (c.fixedEntryCost + c.fixedExitCost) / value;
  const costWin = entryRate + target! / entry * exitLossRate + fixed;
  const costLoss = entryRate + stop! / entry * exitLossRate + fixed;
  const reward = (target! - entry) / entry, stopPct = (entry - stop!) / entry;
  const netRatio = (reward - costWin) / (stopPct + costLoss);
  const candidate: Plan = { ...setup, entry, stop: stop!, target: target!, stopPct, cost: costLoss,
    costWin, costLoss, reward, netRatio, score: netRatio };
  if (reward < c.minimumGrossCost * costWin) return { candidate, reason: "gross reward below 3 times target-exit costs" };
  if (netRatio < c.minimumNetRatio) return { candidate, reason: "net reward-to-risk below 1.5" };
  return { plan: candidate, candidate, reason: "frozen target and net reward-to-risk approved" };
}

export interface Evaluation {
  action: "WAIT" | "PAPER_BUY" | "HOLD" | "PAPER_EXIT" | "PAUSED";
  asset: string; candleTimestamp: string | null; indicators: Readings;
  entry: number | null; stop: number | null; target: number | null; positionValue: number | null;
  costWin: number | null; costLoss: number | null; netRewardToRisk: number | null; reason: string;
}
export function evaluation(action: Evaluation["action"], asset: string, signal: MeanSignal | undefined,
  plan: Plan | undefined, size: number | null, reason: string): Evaluation {
  return { action, asset, candleTimestamp: signal?.signalTime ? new Date(signal.signalTime).toISOString() :
    plan ? new Date(plan.time).toISOString() : null,
    indicators: signal?.indicators ?? plan?.indicators ?? {}, entry: plan?.entry ?? null,
    stop: plan?.stop ?? signal?.setup?.frozenStop ?? null, target: plan?.target ?? signal?.setup?.frozenTarget ?? null,
    positionValue: size, costWin: plan?.costWin ?? null, costLoss: plan?.costLoss ?? null,
    netRewardToRisk: plan?.netRatio ?? null, reason };
}
export function formatEvaluation(e: Evaluation): string {
  return `${e.action} ${e.asset} candle=${e.candleTimestamp ?? "unknown"} indicators=${JSON.stringify(e.indicators)}` +
    ` entry=${e.entry ?? "none"} stop=${e.stop ?? "none"} target=${e.target ?? "none"}` +
    ` sizeUSDT=${e.positionValue ?? "none"} Cwin=${e.costWin ?? "unknown"} Closs=${e.costLoss ?? "unknown"}` +
    ` netRewardRisk=${e.netRewardToRisk ?? "unknown"} reason=${e.reason}`;
}
export function meanCache(data: Record<string, Candle[]>, rules: SpotRules, start: number, end: number) {
  const c = rules.meanReversion!, cache: Record<string, Map<number, MeanSignal>> = {};
  for (const [symbol, bars] of Object.entries(data)) {
    const fast = aggregateCandles(bars, c.signalMinutes), slow = aggregateCandles(bars, c.regimeMinutes);
    const signals = new Map<number, MeanSignal>(); let f = 0, s = 0;
    for (let time = start; time < end; time += c.signalMinutes * 60000) {
      while (f < fast.length && fast[f].time + c.signalMinutes * 60000 <= time) f++;
      while (s < slow.length && slow[s].time + c.regimeMinutes * 60000 <= time) s++;
      signals.set(time, meanFrames(symbol, fast.slice(Math.max(0, f - c.minimumCandles), f), slow.slice(Math.max(0, s - c.minimumCandles), s), rules));
    }
    cache[symbol] = signals;
  }
  return cache;
}
