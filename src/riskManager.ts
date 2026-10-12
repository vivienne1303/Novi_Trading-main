import type { AgentConfig } from "./types.js";

export interface RiskCheckResult {
  approved: boolean;
  reason: string;
  /** Short machine-readable category, used to explain why entries were blocked. */
  code?: "ok" | "halted" | "daily_loss" | "daily_cap" | "max_positions" | "cooldown" | "volatility" | "size_too_small";
  positionSizeUsdc?: number;
}

export interface RiskState {
  dailyStartBalance: number;
  dailyPnl: number;
  dailyTradeCount: number;
  dayKey: string; // YYYY-MM-DD, so daily counters reset automatically
  cooldownUntil: Map<string, number>; // mint -> timestamp when re-entry is allowed again
  peakEquity: number; // all-time high, for the permanent drawdown kill switch
  haltedPermanently: boolean; // true once the total-drawdown kill switch trips
}

export function newRiskState(startingBalance: number): RiskState {
  return {
    dailyStartBalance: startingBalance,
    dailyPnl: 0,
    dailyTradeCount: 0,
    dayKey: dayKeyFor(Date.now()),
    cooldownUntil: new Map(),
    peakEquity: startingBalance,
    haltedPermanently: false,
  };
}

function dayKeyFor(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

/** Resets daily counters (P&L, trade count) if we've rolled into a new day. */
export function rollDailyStateIfNeeded(
  state: RiskState,
  currentBalance: number,
  now: number
): void {
  const key = dayKeyFor(now);
  if (key !== state.dayKey) {
    state.dayKey = key;
    state.dailyStartBalance = currentBalance;
    state.dailyPnl = 0;
    state.dailyTradeCount = 0;
  }
}

/**
 * Permanent kill switch, separate from the daily loss limit: tracks the
 * all-time peak equity and halts ALL future trading (not just for today,
 * forever, until manually restarted) if the drawdown from that peak ever
 * exceeds config.maxTotalDrawdownPct. A daily limit resets every day and
 * can't stop a slow bleed across many days; this is the actual backstop
 * against "lose the whole portfolio" — it requires a human to look at
 * what happened and decide to restart, not an automatic next-day resume.
 */
export function updateDrawdownKillSwitch(
  state: RiskState,
  config: AgentConfig,
  currentEquity: number
): void {
  if (state.haltedPermanently) return;

  if (currentEquity > state.peakEquity) {
    state.peakEquity = currentEquity;
  }

  const drawdown = (state.peakEquity - currentEquity) / state.peakEquity;
  if (drawdown >= config.maxTotalDrawdownPct) {
    state.haltedPermanently = true;
  }
}

/**
 * Puts a mint on a cooldown after a losing trade, so the strategy doesn't
 * immediately re-buy into a continuing downtrend right after being stopped
 * out.
 */
export function startCooldown(
  state: RiskState,
  mint: string,
  config: AgentConfig,
  now: number
): void {
  const cooldownMs = config.cooldownTicks * config.pollIntervalMs;
  state.cooldownUntil.set(mint, now + cooldownMs);
}

function isOnCooldown(state: RiskState, mint: string, now: number): boolean {
  const until = state.cooldownUntil.get(mint);
  return until !== undefined && now < until;
}

/**
 * Central gate for every proposed entry. Encodes the "smart rules and
 * risk" the agent must obey before it's allowed to open a new position:
 *  - a PERMANENT halt if total drawdown from the all-time peak has ever
 *    exceeded the configured limit — the real "stop losing the whole
 *    portfolio" backstop, requires manual restart
 *  - circuit-breaker if today's losses already exceed the daily limit
 *  - a hard cap on trades per day, independent of P&L — bounds worst-case
 *    fee/slippage drag and catches runaway overtrading before the loss
 *    limit would even react
 *  - cap on number of simultaneously open positions
 *  - a cooldown after a recent loss on this specific mint
 *  - a volatility gate that skips entries entirely in choppy conditions
 *  - position sized as a fixed % of the portfolio
 */
export function checkEntry(
  config: AgentConfig,
  state: RiskState,
  currentBalance: number,
  openPositionsCount: number,
  volatilityRatio: number, // recent stddev / price, higher = riskier
  mint: string,
  now: number
): RiskCheckResult {
  if (state.haltedPermanently) {
    return {
      approved: false,
      code: "halted",
      reason: `PERMANENTLY HALTED: total drawdown from peak equity ($${state.peakEquity.toFixed(
        2
      )}) exceeded ${(config.maxTotalDrawdownPct * 100).toFixed(
        1
      )}%. Manual restart required — this does not auto-resume.`,
    };
  }

  const dailyLossLimit = state.dailyStartBalance * config.maxDailyLossPct;
  if (state.dailyPnl <= -dailyLossLimit) {
    return {
      approved: false,
      code: "daily_loss",
      reason: `Daily loss limit hit (${state.dailyPnl.toFixed(
        2
      )} USDC <= -${dailyLossLimit.toFixed(2)}). Trading halted until tomorrow.`,
    };
  }

  if (state.dailyTradeCount >= config.maxTradesPerDay) {
    return {
      approved: false,
      code: "daily_cap",
      reason: `Daily trade cap reached (${state.dailyTradeCount}/${config.maxTradesPerDay}). ` +
        `Halted until tomorrow regardless of P&L.`,
    };
  }

  if (openPositionsCount >= config.maxOpenPositions) {
    return {
      approved: false,
      code: "max_positions",
      reason: `Max open positions reached (${openPositionsCount}/${config.maxOpenPositions}).`,
    };
  }

  if (isOnCooldown(state, mint, now)) {
    const remainingMs = (state.cooldownUntil.get(mint) ?? now) - now;
    return {
      approved: false,
      code: "cooldown",
      reason: `${mint} is on cooldown after a recent loss (${Math.ceil(
        remainingMs / 1000
      )}s remaining).`,
    };
  }

  if (volatilityRatio > config.maxVolatilityRatio) {
    return {
      approved: false,
      code: "volatility",
      reason: `Volatility too high (${(volatilityRatio * 100).toFixed(2)}% > ` +
        `${(config.maxVolatilityRatio * 100).toFixed(2)}% threshold) — skipping entry rather than sizing down.`,
    };
  }

  const positionSizeUsdc = currentBalance * config.maxPositionPct;

  if (positionSizeUsdc < 1) {
    return { approved: false, code: "size_too_small", reason: "Computed position size is negligible (under $1)." };
  }

  return {
    approved: true,
    code: "ok",
    reason: `Approved: ${positionSizeUsdc.toFixed(2)} USDC ` +
      `(volatility ${(volatilityRatio * 100).toFixed(2)}%, within threshold). ` +
      `Trade ${state.dailyTradeCount + 1}/${config.maxTradesPerDay} today.`,
    positionSizeUsdc,
  };
}

export function recordClosedTradePnl(state: RiskState, pnlUsdc: number): void {
  state.dailyPnl += pnlUsdc;
  state.dailyTradeCount += 1;
}
