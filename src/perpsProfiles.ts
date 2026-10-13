import { sma } from "./indicators.js";
import type { Side } from "./perps.js";

export interface PerpsProfile {
  name: string;
  sampleMs: number;
  fast: number;
  slow: number;
  stop: number;
  target: number;
}

// Experimental paper settings, not calibrated or profitability claims.
export const perpsProfiles: Record<string, PerpsProfile> = {
  frequent: { name: "frequent", sampleMs: 15_000, fast: 3, slow: 10, stop: 0.003, target: 0.006 },
  classic: { name: "classic", sampleMs: 15_000, fast: 5, slow: 20, stop: 0.02, target: 0.04 },
  micro: { name: "micro", sampleMs: 15_000, fast: 5, slow: 20, stop: 0.003, target: 0.006 },
  macro: { name: "macro", sampleMs: 300_000, fast: 5, slow: 20, stop: 0.02, target: 0.04 },
};

export function perpsSignal(history: number[], profile: PerpsProfile, entry: "cross" | "trend"): Side | null {
  const fast = sma(history, profile.fast), slow = sma(history, profile.slow);
  if (fast === null || slow === null) return null;
  if (entry === "trend") return fast > slow ? "long" : fast < slow ? "short" : null;
  const prev = history.slice(0, -1);
  const prevFast = sma(prev, profile.fast), prevSlow = sma(prev, profile.slow);
  if (prevFast === null || prevSlow === null) return null;
  if (prevFast <= prevSlow && fast > slow) return "long";
  if (prevFast >= prevSlow && fast < slow) return "short";
  return null;
}
