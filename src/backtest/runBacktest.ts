import "dotenv/config";
import { loadConfig, trailingStopPctFor } from "../config.js";
import { fetchBinanceCandlesRange } from "./fetchCandles.js";
import { runBacktest } from "./backtestEngine.js";
import { runMultiSymbolBacktest } from "./backtestEngineMulti.js";
import { computeStats } from "./stats.js";
import type { Candle } from "./fetchCandles.js";

// Usage: npx tsx src/backtest/runBacktest.ts [symbols] [interval] [numCandles]
// symbols: one, e.g. "SOLUSDT", or several comma-separated, e.g. "SOLUSDT,ETHUSDT,BTCUSDT"
// Examples:
//   npx tsx src/backtest/runBacktest.ts SOLUSDT 1h 2000                (single asset)
//   npx tsx src/backtest/runBacktest.ts SOLUSDT,ETHUSDT,BTCUSDT 1h 2000 (basket, shared portfolio)
const symbolsArg = process.argv[2] || "SOLUSDT";
const interval = process.argv[3] || "1h";
const numCandles = Number(process.argv[4]) || 2000;
// Optional 5th arg: end date (e.g. 2025-03-01) to test an OLDER market regime
// instead of the most recent stretch.
const endDateArg = process.argv[5];
const endTimeMs = endDateArg ? Date.parse(endDateArg) : undefined;
if (endDateArg && Number.isNaN(endTimeMs)) {
  console.error(`Could not parse end date "${endDateArg}". Use a format like 2025-03-01.`);
  process.exit(1);
}

const symbols = symbolsArg.split(",").map((s) => s.trim()).filter(Boolean);

const INTERVAL_MS: Record<string, number> = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
};

async function main() {
  const intervalMs = INTERVAL_MS[interval];
  if (!intervalMs) {
    console.error(
      `Unsupported interval "${interval}". Use one of: ${Object.keys(INTERVAL_MS).join(", ")}`
    );
    process.exit(1);
  }

  const config = loadConfig();
  const candlesBySymbol = new Map<string, Candle[]>();

  for (const symbol of symbols) {
    console.log(`Fetching ${numCandles} x ${interval} candles for ${symbol} from Binance...`);
    const candles = await fetchBinanceCandlesRange(symbol, interval, numCandles, endTimeMs);
    if (candles.length === 0) {
      console.error(`No candles returned for ${symbol}. Check it's a valid Binance pair.`);
      process.exit(1);
    }
    candlesBySymbol.set(symbol, candles);
    const start = new Date(candles[0].openTime).toISOString();
    const end = new Date(candles[candles.length - 1].openTime).toISOString();
    console.log(`  Got ${candles.length} candles, spanning ${start} to ${end}.`);
  }
  console.log("");

  const result =
    symbols.length === 1
      ? runBacktest(candlesBySymbol.get(symbols[0])!, config, intervalMs, symbols[0])
      : runMultiSymbolBacktest(candlesBySymbol, config, intervalMs);

  const stats = computeStats(result.trades, result.equityCurve, config.startingBalanceUsdc);

  console.log(`=== Symbols: ${symbols.join(", ")} ===`);
  console.log("=== Strategy & Risk Parameters Used ===");
  console.log(`Strategy mode: ${config.strategyMode}`);
  if (config.strategyMode === "meanreversion") {
    console.log(
      `Mean-reversion period: ${config.meanReversionPeriod}  |  ` +
        `Band multiplier: ${config.meanReversionBandMult}  |  ` +
        `RSI oversold/overbought/exit: ${config.meanReversionRsiOversold}/` +
        `${config.meanReversionRsiOverbought}/${config.meanReversionRsiExit}`
    );
    console.log(
      `Min edge multiple: ${config.minEdgeMultiple}x  →  requires potential reversion ≥ ` +
        `${(config.minEdgeMultiple * config.dexSwapCostPct * 100).toFixed(2)}% to enter ` +
        `(${config.minEdgeMultiple} × ${(config.dexSwapCostPct * 100).toFixed(2)}% assumed cost)`
    );
  } else if (config.strategyMode === "breakout") {
    const rr = config.takeProfitPct / config.stopLossPct;
    const L = config.stopLossPct * 100 + config.dexSwapCostPct * 100;
    const W = config.takeProfitPct * 100 - config.dexSwapCostPct * 100;
    console.log(
      `Breakout lookback: ${config.breakoutPeriod} candles  |  Stop-loss: ${(config.stopLossPct * 100).toFixed(1)}%  |  ` +
        `Take-profit: ${(config.takeProfitPct * 100).toFixed(1)}%  |  Reward:risk ${rr.toFixed(1)}:1  |  No trailing stop`
    );
    console.log(
      `Break-even win rate for this stop/target after the ${(config.dexSwapCostPct * 100).toFixed(2)}% cost: ` +
        `${((L / (L + W)) * 100).toFixed(0)}%  — the win rate below must clear this to make money.`
    );
  } else {
    console.log(
      `SMA fast/slow/trend: ${config.smaFastPeriod}/${config.smaSlowPeriod}/${config.smaTrendPeriod}  |  ` +
        `RSI period ${config.rsiPeriod} (oversold ${config.rsiOversold} / overbought ${config.rsiOverbought})`
    );
  }
  console.log(
    `Stop-loss: ${(config.stopLossPct * 100).toFixed(1)}%  |  ` +
      `Trailing stop: ${trailingStopPctFor(config) > 0 ? `${(trailingStopPctFor(config) * 100).toFixed(1)}%` : "off"}  |  ` +
      `Max position: ${(config.maxPositionPct * 100).toFixed(1)}%  |  ` +
      `Max volatility: ${(config.maxVolatilityRatio * 100).toFixed(1)}%  |  ` +
      `Cooldown: ${config.cooldownTicks} ticks  |  ` +
      `Exit on signal: ${config.strategyMode === "breakout" ? "n/a (breakout exits only via stop/target)" : config.exitOnSignal}`
  );

  console.log(
    `Assumed DEX round-trip cost: ${(config.dexSwapCostPct * 100).toFixed(2)}% ` +
      `(deducted from every closed trade's P&L below — these are NET results, not gross price movement)`
  );

  console.log("\n=== Results (net of assumed DEX swap costs) ===");
  console.log(`Starting balance: $${stats.startingEquity.toFixed(2)}`);
  console.log(`Final balance:    $${stats.finalEquity.toFixed(2)}`);
  console.log(
    `Total return:     ${stats.totalReturnPct >= 0 ? "+" : ""}${stats.totalReturnPct.toFixed(2)}%`
  );
  console.log(`Max drawdown:     -${stats.maxDrawdownPct.toFixed(2)}%`);

  console.log("\n=== Trade Breakdown ===");
  console.log(`Total trades (closed):    ${stats.totalTrades}`);
  console.log(`Wins / Losses:            ${stats.wins} / ${stats.losses}`);
  console.log(`Win rate:                 ${stats.winRatePct.toFixed(1)}%`);
  console.log(`Avg gain (wins):          +${stats.avgGainPct.toFixed(2)}%`);
  console.log(`Avg loss (losses):        ${stats.avgLossPct.toFixed(2)}%`);

  if (result.openPositionsAtEnd.length > 0) {
    console.log(
      `\n${result.openPositionsAtEnd.length} position(s) still OPEN at the end of this backtest ` +
        `(not counted as "closed trades" above, but included in final balance):`
    );
    for (const pos of result.openPositionsAtEnd) {
      console.log(
        `  ${pos.mint}: entered @ ${pos.entryPrice.toFixed(4)}, now @ ${pos.currentPrice.toFixed(4)} ` +
          `(${pos.unrealizedPnlPct >= 0 ? "+" : ""}${pos.unrealizedPnlPct.toFixed(2)}% unrealized)`
      );
    }
  }

  if (stats.totalTrades === 0 && Object.keys(result.rejections).length > 0) {
    const detail = Object.entries(result.rejections)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `  - ${v} blocked by: ${k}`)
      .join("\n");
    console.log(
      `\n${result.buySignals} entry signal(s) fired, but the risk gate blocked every one of them, so nothing was ` +
        `traded and these results say NOTHING about the strategy:\n${detail}\n` +
        `(size_too_small = trade under $1: raise STARTING_BALANCE_USDC or MAX_POSITION_PCT; ` +
        `volatility = MAX_VOLATILITY_RATIO too low.)`
    );
  } else if (stats.totalTrades === 0) {
    if (result.costBlockedCount > 0) {
      console.log(
        `\n${result.costBlockedCount} oversold setup(s) were found but REJECTED specifically by ` +
          "the cost-aware edge filter (a real reversion setup existed, but the potential profit " +
          "was too small to clear MIN_EDGE_MULTIPLE × DEX_SWAP_COST_PCT). To get more trades, " +
          "lower MIN_EDGE_MULTIPLE, lower DEX_SWAP_COST_PCT if it's more conservative than your " +
          "actual pools, or tighten MEAN_REVERSION_BAND_MULT/PERIOD to catch deeper extremes — " +
          "understand this is a real trade-off (more trades vs. more margin per trade), not a bug."
      );
    } else {
      console.log(
        "\nNo trades fired, and no setups were found to reject on cost grounds either — price " +
          "never even touched the entry bands in this window. This can mean the thresholds are " +
          "conservative for this market/timeframe, or the tested window was genuinely quiet. " +
          "Try a longer period, more symbols, or loosen the strategy's own thresholds " +
          "(MEAN_REVERSION_BAND_MULT, RSI oversold level) rather than the cost filter."
      );
    }
  }

  if (stats.totalTrades < 30) {
    console.log(
      `\n⚠ Only ${stats.totalTrades} CLOSED trade(s) in this run. Win rate and average gain/loss ` +
        "from fewer than ~30 trades are not statistically reliable — treat these numbers as a " +
        "rough signal, not a real measurement, until you've tested a longer period or more assets."
    );
  }

  console.log(
    "\nNote: this backtests against Binance's centralized-exchange price history as a " +
    "proxy for market price — not the exact DEX-quoted price your live agent trades " +
    "against — and treats each candle's close as one strategy tick, same as one live poll. " +
    `A ${(config.dexSwapCostPct * 100).toFixed(2)}% round-trip cost is deducted from every ` +
    "trade above as a DEX fee/slippage estimate, but REAL slippage varies by pool depth, " +
    "trade size, and market conditions — it can be meaningfully worse than this flat estimate, " +
    "especially for large orders or thin-liquidity tokens. On lower-frequency candles (e.g. " +
    "daily), stop-loss/trailing-stop checks only happen once per candle at the close, so a " +
    "real intra-candle move could exceed the configured stop before this backtest 'sees' it. " +
    "Past performance on historical data does not guarantee future results."
  );
}

main().catch((err) => {
  console.error("Backtest failed:", (err as Error).message);
  process.exit(1);
});
