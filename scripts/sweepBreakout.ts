import "dotenv/config";
import { loadConfig } from "../src/config.js";
import { fetchBinanceCandlesRange } from "../src/backtest/fetchCandles.js";
import type { Candle } from "../src/backtest/fetchCandles.js";
import { runBreakoutSweep, buyAndHoldPct, summarizeBlocked, explainNoTrades, validationConfig } from "../src/backtest/breakoutSweep.js";

// Usage: npx tsx scripts/sweepBreakout.ts [symbols] [interval] [numCandles] [endDate]
// Examples:
//   npx tsx scripts/sweepBreakout.ts                                  (SOL,ETH,BTC 1h, latest ~83 days)
//   npx tsx scripts/sweepBreakout.ts SOLUSDT,ETHUSDT,BTCUSDT 1h 2000 2025-03-01   (an OLDER regime)
//   npx tsx scripts/sweepBreakout.ts SOLUSDT,ETHUSDT,BTCUSDT 4h 2000  (~333 days)
const symbols = (process.argv[2] || "SOLUSDT,ETHUSDT,BTCUSDT").split(",").map((s) => s.trim()).filter(Boolean);
const interval = process.argv[3] || "1h";
const numCandles = Number(process.argv[4]) || 2000;
const endDateArg = process.argv[5];
const endTimeMs = endDateArg ? Date.parse(endDateArg) : undefined;

const INTERVAL_MS: Record<string, number> = {
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
};

const pct = (n: number, d = 2) => `${n >= 0 ? "+" : ""}${n.toFixed(d)}%`;

async function main() {
  const intervalMs = INTERVAL_MS[interval];
  if (!intervalMs) {
    console.error(`Unsupported interval "${interval}". Use one of: ${Object.keys(INTERVAL_MS).join(", ")}`);
    process.exit(1);
  }
  if (endDateArg && Number.isNaN(endTimeMs)) {
    console.error(`Could not parse end date "${endDateArg}". Use a format like 2025-03-01.`);
    process.exit(1);
  }

  const config = loadConfig();
  const candlesBySymbol = new Map<string, Candle[]>();
  for (const symbol of symbols) {
    console.log(`Fetching ${numCandles} x ${interval} candles for ${symbol}...`);
    const candles = await fetchBinanceCandlesRange(symbol, interval, numCandles, endTimeMs);
    if (candles.length < 200) {
      console.error(`Only got ${candles.length} candles for ${symbol} — not enough to test.`);
      process.exit(1);
    }
    candlesBySymbol.set(symbol, candles);
  }

  const len = Math.min(...[...candlesBySymbol.values()].map((c) => c.length));
  const mid = Math.floor(len / 2);
  const first = candlesBySymbol.get(symbols[0])!;
  console.log(
    `\nData: ${new Date(first[0].openTime).toISOString().slice(0, 10)} → ` +
      `${new Date(first[len - 1].openTime).toISOString().slice(0, 10)}  ` +
      `(split at ${new Date(first[mid].openTime).toISOString().slice(0, 10)})`
  );
  console.log(
    `Buy & hold benchmark (equal-weight ${symbols.join("/")}): ` +
      `first half ${pct(buyAndHoldPct(candlesBySymbol, 0, mid), 1)}, ` +
      `second half ${pct(buyAndHoldPct(candlesBySymbol, mid, len), 1)}`
  );
  const v = validationConfig(config, symbols.length);
  console.log(
    `Validation settings (fixed so unrelated risk gates in your .env can't distort the test): notional ` +
      `$${v.startingBalanceUsdc.toLocaleString()}, no volatility gate / daily-loss halt / drawdown halt, ` +
      `cooldown ${v.cooldownTicks} candles. From your .env: position size ${(config.maxPositionPct * 100).toFixed(1)}%, ` +
      `swap cost ${(config.dexSwapCostPct * 100).toFixed(2)}% round trip.`
  );

  const bhFirst = buyAndHoldPct(candlesBySymbol, 0, mid);
  const bhSecond = buyAndHoldPct(candlesBySymbol, mid, len);
  if (bhFirst > 10 || bhSecond > 10) {
    console.log(
      `\n⚠ THIS WINDOW WAS A STRONG RALLY (buy & hold ${pct(Math.max(bhFirst, bhSecond), 0)} in at least one half). ` +
        `Breakout strategies look good in rallies whether or not they have any real edge — on random data with ` +
        `an upward drift, many settings pass by pure luck. Don't trust a pass here; run \`npm run regime-check\` ` +
        `to test crashes and sideways markets too.`
    );
  }

  const rows = runBreakoutSweep(candlesBySymbol, config, intervalMs);
  const summary = summarizeBlocked([rows]);
  if (summary.trades === 0) {
    console.error(
      "\nNO TRADES WERE MADE, so this test measured NOTHING — a configuration or data problem, not evidence " +
        "about the strategy.\n" + explainNoTrades(summary)
    );
    process.exit(1);
  }

  console.log(
    `\n${"lookback".padEnd(9)}${"target".padEnd(8)}${"stop".padEnd(6)}` +
      `${"trades 1st/2nd".padEnd(16)}${"win% 1st/2nd".padEnd(15)}` +
      `${"expectancy/trade 1st | 2nd".padEnd(30)}${"return 1st | 2nd".padEnd(20)}verdict`
  );
  console.log("-".repeat(122));
  for (const r of rows) {
    console.log(
      `${String(r.breakoutPeriod).padEnd(9)}${`${(r.takeProfitPct * 100).toFixed(0)}%`.padEnd(8)}` +
        `${`${(r.stopLossPct * 100).toFixed(0)}%`.padEnd(6)}` +
        `${`${r.first.trades}/${r.second.trades}`.padEnd(16)}` +
        `${`${r.first.winRatePct.toFixed(0)}/${r.second.winRatePct.toFixed(0)}`.padEnd(15)}` +
        `${`${pct(r.first.expectancyPct)} | ${pct(r.second.expectancyPct)}`.padEnd(30)}` +
        `${`${pct(r.first.returnPct)} | ${pct(r.second.returnPct)}`.padEnd(20)}` +
        r.verdict
    );
  }

  const consistent = rows.filter((r) => r.verdict === "CONSISTENT");
  console.log(`\n${consistent.length} of ${rows.length} combinations were profitable in BOTH halves.`);
  console.log(
    "How to read this honestly:\n" +
      " • Look for a PLATEAU — several neighbouring settings all passing. One isolated pass among failures is luck.\n" +
      " • Compare returns to the buy & hold benchmark above. If the market simply rose, beating zero proves little.\n" +
      " • Per-half trade counts here are small; treat every number as a rough signal, not a measurement.\n" +
      " • Then re-run with an OLDER end date (last arg) — a strategy that only works in one regime isn't safe."
  );
}

main().catch((err) => {
  console.error("Sweep failed:", (err as Error).message);
  process.exit(1);
});
