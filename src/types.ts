export interface PricePoint {
  mint: string;
  price: number;
  timestamp: number;
  source?: "Jupiter" | "Binance SOL/USDT";
}

export type Signal = "BUY" | "SELL" | "HOLD";

export interface StrategyDecision {
  mint: string;
  signal: Signal;
  reason: string;
  smaFast: number;
  smaSlow: number;
  smaTrend: number | null;
  rsi: number;
  lowerBand?: number;
  upperBand?: number;
  costBlocked?: boolean; // true when an entry setup existed but failed only the cost-edge filter
  breakoutLevel?: number; // breakout mode: highest close of the prior N periods (the level to break)
}

export interface Position {
  mint: string;
  entryPrice: number;
  size: number; // in USDC
  quantity: number; // in token units
  openedAt: number;
  stopLossPrice: number; // hard floor, never loosens
  takeProfitPrice?: number; // optional fixed target; undefined = no fixed target
  highWaterMark: number; // highest price seen since entry, drives the trailing stop
  trailingStopPct: number; // locked in at entry so later config changes don't retroactively affect open trades
}

export interface ClosedTrade extends Position {
  exitPrice: number;
  closedAt: number;
  pnlUsdc: number;
  pnlPct: number;
  closeReason: "STOP_LOSS" | "TRAILING_STOP" | "TAKE_PROFIT" | "SIGNAL_EXIT";
}

export interface AgentConfig {
  watchlistMints: string[];
  startingBalanceUsdc: number;
  pollIntervalMs: number;
  smaFastPeriod: number;
  smaSlowPeriod: number;
  smaTrendPeriod: number;
  rsiPeriod: number;
  rsiOverbought: number;
  rsiOversold: number;
  maxPositionPct: number;
  stopLossPct: number;
  trailingStopPct: number;
  maxVolatilityRatio: number;
  cooldownTicks: number;
  strategyMode: "trend" | "meanreversion" | "breakout";
  breakoutPeriod: number;
  takeProfitPct: number;
  meanReversionPeriod: number;
  meanReversionBandMult: number;
  meanReversionRsiOversold: number;
  meanReversionRsiOverbought: number;
  meanReversionRsiExit: number;
  dexSwapCostPct: number;
  minEdgeMultiple: number;
  automationSyncIntervalMs: number;
  hardStopPctOfLastCheckpoint: number;
  requirePositiveBacktest: boolean;
  minBacktestTrades: number;
  maxOpenPositions: number;
  maxDailyLossPct: number;
  maxTradesPerDay: number;
  maxTotalDrawdownPct: number;
  exitOnSignal: boolean;
  liveTrading: boolean;
  rpcUrl: string;
  slippageBps: number;
  noviMint: string | null;
  clawpumpApiKey: string | null;
  usdcMint: string;
}
