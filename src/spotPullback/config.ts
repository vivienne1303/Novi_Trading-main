import { createHash } from "node:crypto";

// User-selected paper assumptions; never asserted to be an authenticated account fee tier.
export const spotRules = {
  version: 1, provider: "bybit-spot-USDT", symbols: ["SOLUSDT", "ETHUSDT", "BTCUSDT"],
  balance: 1000, fee: 0.001, feeSource: "user-approved paper assumption: 0.10% per side",
  slippage: 0.0002, historicalSpread: 0.0002, extraRoundTripCost: 0,
  riskPct: 0.0025, capitalPct: 0.20, dailyLossPct: 0.01, dailyEntries: 10,
  lossStreak: 3, lossPauseMs: 3600000, cooldownMs: 300000, maxHoldMs: 1200000,
  entryTimeoutMs: 15000, latencyMs: 1000, staleMs: 10000, pollMs: 1000,
  // Retained 1m history contains enough completed 5m candles for EMA50 + slope.
  historyMinutes: 300, resistanceMinutes: 60, bookParticipation: 0.10,
  historicalVolumeParticipation: 0.001,
  periods: [
    { start: "2025-11-01T00:00:00Z", end: "2025-11-15T00:00:00Z" },
    { start: "2026-05-01T00:00:00Z", end: "2026-05-15T00:00:00Z" },
  ],
};
export type SpotRules = typeof spotRules & { meanReversion?: {
  signalMinutes: number; regimeMinutes: number; minimumCandles: number;
  bbPeriod: number; bbDeviation: number; rsiPeriod: number; rsiLevel: number; atrPeriod: number;
  adxPeriod: number; adxMaximum: number; shockAtr: number; stopAtr: number;
  minimumGrossCost: number; minimumNetRatio: number; dailyTimeZone: string;
  fixedEntryCost: number; fixedExitCost: number; reserveQuote: number;
} };
export const meanRules: SpotRules = { ...spotRules, version: 2, entryTimeoutMs: 30000,
  maxHoldMs: 3600000, cooldownMs: 900000, historyMinutes: 3030,
  meanReversion: { signalMinutes: 5, regimeMinutes: 15, minimumCandles: 200,
    bbPeriod: 20, bbDeviation: 2, rsiPeriod: 14, rsiLevel: 30, atrPeriod: 14, adxPeriod: 14,
    adxMaximum: 20, shockAtr: 2.5, stopAtr: 0.25, minimumGrossCost: 3,
    minimumNetRatio: 1.5, dailyTimeZone: "Asia/Singapore",
    fixedEntryCost: 0, fixedExitCost: 0, reserveQuote: 0 },
  periods: [
    { start: "2025-12-01T00:00:00Z", end: "2025-12-15T00:00:00Z" },
    { start: "2026-04-01T00:00:00Z", end: "2026-04-15T00:00:00Z" },
  ],
};
export const decisionInterval = (rules: SpotRules) => (rules.meanReversion?.signalMinutes ?? 1) * 60000;
export const spotHash = (rules: SpotRules) => createHash("sha256").update(JSON.stringify(rules)).digest("hex");
export interface Candle { time: number; open: number; high: number; low: number; close: number; volume: number }
export interface Book { symbol: string; time: number; bid: number; ask: number; bidQty: number; askQty: number }
export interface Instrument { symbol: string; qtyStep: number; minAmount: number; maxQty: number; baseCoin?: string; quoteCoin?: string }
export type Stage = "SCAN" | "ENTRY_PENDING" | "POSITION_OPEN" | "EXIT_PENDING" | "COOLDOWN";
export interface Readings { bbMiddleA?: number; bbLowerA?: number; bbMiddle?: number; bbLower?: number;
  rsiA?: number; rsi?: number; atr?: number; atrBeforeB?: number; adx?: number; candleRange?: number;
  bbUpper?: number; regimeTimestamp?: string }
export interface Setup { symbol: string; time: number; atr: number; pullbackLow: number; resistance: number;
  frozenStop?: number; frozenTarget?: number; signalLow?: number; indicators?: Readings }
export interface Plan extends Setup { entry: number; stop: number; target: number; stopPct: number; cost: number; reward: number; score: number;
  costWin?: number; costLoss?: number; netRatio?: number }
