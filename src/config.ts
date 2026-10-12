import type { AgentConfig } from "./types.js";

function num(name: string, fallback: number): number {
  const v = process.env[name];
  return v ? Number(v) : fallback;
}

function parseStrategyMode(raw: string | undefined): "trend" | "meanreversion" | "breakout" {
  const v = (raw || "trend").trim().toLowerCase();
  if (v === "meanreversion" || v === "breakout") return v;
  return "trend";
}

export function loadConfig(): AgentConfig {
  const mints = (
    process.env.WATCHLIST_MINTS ||
    "So11111111111111111111111111111111111111112"
  )
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);

  return {
    watchlistMints: mints,
    startingBalanceUsdc: num("STARTING_BALANCE_USDC", 10000),
    pollIntervalMs: num("POLL_INTERVAL_MS", 15000),
    smaFastPeriod: num("SMA_FAST_PERIOD", 5),
    smaSlowPeriod: num("SMA_SLOW_PERIOD", 20),
    smaTrendPeriod: num("SMA_TREND_PERIOD", 50),
    rsiPeriod: num("RSI_PERIOD", 14),
    rsiOverbought: num("RSI_OVERBOUGHT", 70),
    rsiOversold: num("RSI_OVERSOLD", 30),
    maxPositionPct: num("MAX_POSITION_PCT", 0.1),
    stopLossPct: num("STOP_LOSS_PCT", 0.05),
    trailingStopPct: num("TRAILING_STOP_PCT", 0.08),
    maxVolatilityRatio: num("MAX_VOLATILITY_RATIO", 0.03),
    cooldownTicks: num("COOLDOWN_TICKS", 20),
    strategyMode: parseStrategyMode(process.env.STRATEGY_MODE),
    breakoutPeriod: num("BREAKOUT_PERIOD", 72),
    takeProfitPct: num("TAKE_PROFIT_PCT", 0.10),
    meanReversionPeriod: num("MEAN_REVERSION_PERIOD", 20),
    meanReversionBandMult: num("MEAN_REVERSION_BAND_MULT", 2.0),
    meanReversionRsiOversold: num("MEAN_REVERSION_RSI_OVERSOLD", 30),
    meanReversionRsiOverbought: num("MEAN_REVERSION_RSI_OVERBOUGHT", 70),
    meanReversionRsiExit: num("MEAN_REVERSION_RSI_EXIT", 50),
    dexSwapCostPct: num("DEX_SWAP_COST_PCT", 0.006),
    minEdgeMultiple: num("MIN_EDGE_MULTIPLE", 2.0),
    automationSyncIntervalMs: num("AUTOMATION_SYNC_INTERVAL_MS", 8 * 60 * 60 * 1000),
    hardStopPctOfLastCheckpoint: num("HARD_STOP_PCT_OF_LAST_CHECKPOINT", 0.25),
    requirePositiveBacktest: (process.env.REQUIRE_POSITIVE_BACKTEST ?? "true").toLowerCase() !== "false",
    minBacktestTrades: num("MIN_BACKTEST_TRADES", 5), // 8h = 3x/day, matches free-tier chat quota
    maxOpenPositions: num("MAX_OPEN_POSITIONS", 3),
    maxDailyLossPct: num("MAX_DAILY_LOSS_PCT", 0.05),
    maxTradesPerDay: num("MAX_TRADES_PER_DAY", 150),
    maxTotalDrawdownPct: num("MAX_TOTAL_DRAWDOWN_PCT", 0.20),
    exitOnSignal: (process.env.EXIT_ON_SIGNAL ?? "true").toLowerCase() === "true",
    liveTrading: (process.env.LIVE_TRADING || "false").toLowerCase() === "true",
    rpcUrl: process.env.RPC_URL || "https://api.devnet.solana.com",
    slippageBps: num("SLIPPAGE_BPS", 75),
    noviMint: process.env.NOVI_MINT || null,
    clawpumpApiKey: process.env.CLAWPUMP_API_KEY || null,
    usdcMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  };
}

/**
 * Exit parameters that depend on the strategy mode. Breakout mode uses a
 * FIXED stop and a FIXED target only — no trailing stop — because that is
 * exactly what static ClawPump price automations can hold. Other modes keep
 * their existing behavior (trailing stop, no fixed target) untouched.
 */
export function takeProfitPctFor(config: AgentConfig): number {
  return config.strategyMode === "breakout" ? config.takeProfitPct : 0;
}

export function trailingStopPctFor(config: AgentConfig): number {
  return config.strategyMode === "breakout" ? 0 : config.trailingStopPct;
}
