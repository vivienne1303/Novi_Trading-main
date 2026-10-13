import type { Candle } from "./config.js";

export function aggregateCandles(bars: Candle[], minutes: number): Candle[] {
  const result: Candle[] = [], interval = minutes * 60000;
  for (let i = 0; i + minutes <= bars.length; i++) {
    if (bars[i].time % interval !== 0) continue;
    const group = bars.slice(i, i + minutes);
    if (group.some((b, j) => b.time !== group[0].time + j * 60000)) continue;
    result.push({ time: group[0].time, open: group[0].open, close: group.at(-1)!.close,
      high: Math.max(...group.map(b => b.high)), low: Math.min(...group.map(b => b.low)),
      volume: group.reduce((a, b) => a + b.volume, 0) });
    i += minutes - 1;
  }
  return result;
}
export function wilder(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = Array(values.length).fill(null);
  if (values.length < period) return out;
  let value = values.slice(0, period).reduce((a, x) => a + x, 0) / period;
  out[period - 1] = value;
  for (let i = period; i < values.length; i++) { value = (value * (period - 1) + values[i]) / period; out[i] = value; }
  return out;
}
export function rsiWilder(closes: number[], period = 14): (number | null)[] {
  const changes = closes.slice(1).map((x, i) => x - closes[i]);
  const gains = wilder(changes.map(x => Math.max(0, x)), period);
  const losses = wilder(changes.map(x => Math.max(0, -x)), period);
  return [null, ...gains.map((g, i) => g === null || losses[i] === null ? null :
    g === 0 && losses[i] === 0 ? 50 : losses[i] === 0 ? 100 : 100 - 100 / (1 + g / losses[i]!))];
}
export function trueRanges(bars: Candle[]): number[] {
  return bars.map((b, i) => i ? Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close)) : b.high - b.low);
}
export function atrWilder(bars: Candle[], period = 14) { return wilder(trueRanges(bars), period); }
export function adxWilder(bars: Candle[], period = 14): (number | null)[] {
  const tr = trueRanges(bars).slice(1);
  const plus: number[] = [], minus: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const up = bars[i].high - bars[i - 1].high, down = bars[i - 1].low - bars[i].low;
    plus.push(up > down && up > 0 ? up : 0); minus.push(down > up && down > 0 ? down : 0);
  }
  const atr = wilder(tr, period), p = wilder(plus, period), m = wilder(minus, period);
  const dx: number[] = [];
  for (let i = period - 1; i < tr.length; i++) {
    const denominator = p[i]! + m[i]!;
    dx.push(atr[i] === 0 || denominator === 0 ? 0 : 100 * Math.abs(p[i]! - m[i]!) / denominator);
  }
  const adx = wilder(dx, period), out: (number | null)[] = Array(bars.length).fill(null);
  for (let i = 0; i < adx.length; i++) out[period + i] = adx[i];
  return out;
}
export function bollinger(closes: number[], period = 20, deviation = 2): ({ middle: number; lower: number; upper: number } | null)[] {
  return closes.map((_, i) => {
    if (i < period - 1) return null;
    const window = closes.slice(i - period + 1, i + 1), middle = window.reduce((a, x) => a + x, 0) / period;
    const sd = Math.sqrt(window.reduce((a, x) => a + (x - middle) ** 2, 0) / period);
    return { middle, lower: middle - deviation * sd, upper: middle + deviation * sd };
  });
}
