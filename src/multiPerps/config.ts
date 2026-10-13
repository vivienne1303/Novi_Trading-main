import { createHash } from "node:crypto";

export const fixedRules = {
  version: 1, provider: "bybit-linear-USDT", symbols: ["SOLUSDT", "BTCUSDT", "ETHUSDT"],
  balance: 1000, leverage: 2, marginPct: 0.05, maxPositions: 3,
  maxGrossNotionalPct: 0.5, maxMarginPct: 0.25,
  maxDailyLossPct: 0.03, maxDrawdownPct: 0.10,
  fee: 0.0006, slippage: 0.0005, maintenance: 0.005,
  intervalMinutes: 5, fast: 5, slow: 20, stop: 0.01, target: 0.02,
  pollMs: 15000, staleMs: 30000, cooldownMs: 300000,
  holdouts: [
    { start: "2026-08-01T00:00:00Z", end: "2026-08-08T00:00:00Z" },
    { start: "2026-09-01T00:00:00Z", end: "2026-09-08T00:00:00Z" },
  ],
};
export type Rules = typeof fixedRules & { strategy?: {
  kind: "filtered-breakout"; lookback: number; hourFast: number; hourSlow: number;
  efficiency: number; volPeriod: number; stopVol: number; targetR: number;
  trailVol: number; maxHoldMs: number; riskPct: number; maxSameSide: number;
  minStop: number; maxStop: number; maxSpread: number;
} };
export const breakoutRules: Rules = { ...fixedRules, version: 2, intervalMinutes: 15, maxPositions: 2,
  cooldownMs: 3600000,
  strategy: { kind: "filtered-breakout", lookback: 20, hourFast: 20, hourSlow: 50,
    efficiency: 0.35, volPeriod: 20, stopVol: 2, targetR: 3, trailVol: 2,
    maxHoldMs: 86400000, riskPct: 0.001, maxSameSide: 1,
    minStop: 0.006, maxStop: 0.04, maxSpread: 0.001 },
  holdouts: [
    { start: "2024-02-01T00:00:00Z", end: "2024-02-08T00:00:00Z" },
    { start: "2025-02-01T00:00:00Z", end: "2025-02-08T00:00:00Z" },
    { start: "2025-10-01T00:00:00Z", end: "2025-10-08T00:00:00Z" },
    { start: "2026-06-01T00:00:00Z", end: "2026-06-08T00:00:00Z" },
  ],
};
export const historyRequired = (rules: Rules) => rules.strategy ? rules.strategy.hourSlow * 4 + 4 : rules.slow + 1;
export interface EntryPlan { side: "long" | "short"; stop: number; target: number; trail: number; maxHoldMs: number }
export const rulesHash = (rules: Rules) => createHash("sha256").update(JSON.stringify(rules)).digest("hex");
export interface Quote { symbol: string; time: number; mark: number; bid: number; ask: number; nextFundingTime?: number }
export interface Bar { time: number; open: number; close: number }
export interface Funding { symbol: string; time: number; rate: number; mark: number }

export function signal(closes: number[], rules: Rules): "long" | "short" | null {
  if (closes.length < rules.slow + 1) return null;
  const avg = (xs: number[], n: number) => xs.slice(-n).reduce((a, b) => a + b, 0) / n;
  const previous = closes.slice(0, -1);
  const a = avg(closes, rules.fast) - avg(closes, rules.slow);
  const b = avg(previous, rules.fast) - avg(previous, rules.slow);
  return b <= 0 && a > 0 ? "long" : b >= 0 && a < 0 ? "short" : null;
}

export function evaluateEntry(bars: Bar[], rules: Rules): EntryPlan | null {
  if (!rules.strategy) {
    const side = signal(bars.map(b => b.close), rules);
    return side ? { side, stop: rules.stop, target: rules.target, trail: 0, maxHoldMs: 0 } : null;
  }
  const s = rules.strategy;
  if (bars.length < historyRequired(rules)) return null;
  const hourly = bars.filter(b => (b.time + rules.intervalMinutes * 60000) % 3600000 === 0).map(b => b.close);
  if (hourly.length < s.hourSlow) return null;
  const ema = (xs: number[], n: number) => xs.reduce((a, x, i) => i ? a + 2 / (n + 1) * (x - a) : x, 0);
  const fast = ema(hourly, s.hourFast), slow = ema(hourly, s.hourSlow);
  const closes = bars.map(b => b.close), current = closes.at(-1)!;
  const prior = closes.slice(-(s.lookback + 1), -1);
  const recent = closes.slice(-(s.volPeriod + 1));
  const changes = recent.slice(1).map((p, i) => p / recent[i] - 1);
  const vol = Math.sqrt(changes.reduce((a, x) => a + x * x, 0) / changes.length);
  const path = recent.slice(1).reduce((a, p, i) => a + Math.abs(p - recent[i]), 0);
  const efficiency = path ? Math.abs(current - recent[0]) / path : 0;
  const stop = Math.max(s.minStop, s.stopVol * vol);
  if (!Number.isFinite(vol) || efficiency < s.efficiency || stop > s.maxStop ||
      stop * s.targetR < 5 * 2 * (rules.fee + rules.slippage)) return null;
  const side = current > Math.max(...prior) && fast > slow && current > fast ? "long" :
    current < Math.min(...prior) && fast < slow && current < fast ? "short" : null;
  return side ? { side, stop, target: stop * s.targetR, trail: Math.max(s.minStop, s.trailVol * vol), maxHoldMs: s.maxHoldMs } : null;
}
