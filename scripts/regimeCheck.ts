import "dotenv/config";
import { loadConfig } from "../src/config.js";
import { fetchBinanceCandlesRange } from "../src/backtest/fetchCandles.js";
import type { Candle } from "../src/backtest/fetchCandles.js";
import { runBreakoutSweep, aggregateAcrossWindows, buyAndHoldPct, summarizeBlocked, explainNoTrades, validationConfig } from "../src/backtest/breakoutSweep.js";
import type { SweepRow } from "../src/backtest/breakoutSweep.js";

// Usage: npx tsx scripts/regimeCheck.ts [symbols] [endDates]
//   npx tsx scripts/regimeCheck.ts
//   npx tsx scripts/regimeCheck.ts SOLUSDT,ETHUSDT,BTCUSDT 2022-06-30,2022-12-31,2023-06-30,2023-12-31,now
//
// Tests the breakout strategy across DIFFERENT market regimes (each window is
// ~83 days of 1h candles ending on the date given). The default windows cover
// a crash (Apr-Jun 2022), a second crash (Oct-Dec 2022), a sideways stretch
// (Apr-Jun 2023), a rally (Oct-Dec 2023), and the most recent stretch.
//
// Why: on a single rising market a strategy with NO edge still looks good by
// luck. What's hard to fake is making money across crashes AND ranges AND rallies.
const symbols = (process.argv[2] || "SOLUSDT,ETHUSDT,BTCUSDT").split(",").map((s) => s.trim()).filter(Boolean);
const ends = (process.argv[3] || "2022-06-30,2022-12-31,2023-06-30,2023-12-31,now").split(",").map((s) => s.trim());
const INTERVAL = "1h";
const CANDLES = 2000;
const pct = (n: number, d = 2) => `${n >= 0 ? "+" : ""}${n.toFixed(d)}%`;

async function main() {
  const config = loadConfig();
  const v = validationConfig(config, symbols.length);
  console.log(
    `Validation settings (fixed so unrelated risk gates in your .env can't distort the test): notional ` +
      `$${v.startingBalanceUsdc.toLocaleString()}, no volatility gate / daily-loss halt / drawdown halt, ` +
      `cooldown ${v.cooldownTicks} candles.\nFrom your .env: position size ${(config.maxPositionPct * 100).toFixed(1)}%, ` +
      `swap cost ${(config.dexSwapCostPct * 100).toFixed(2)}% round trip.\n`
  );
  const sweeps: SweepRow[][] = [];

  for (const end of ends) {
    const endMs = end === "now" ? undefined : Date.parse(end);
    if (end !== "now" && Number.isNaN(endMs)) {
      console.error(`Could not parse end date "${end}".`);
      process.exit(1);
    }
    const bySymbol = new Map<string, Candle[]>();
    for (const sym of symbols) {
      const c = await fetchBinanceCandlesRange(sym, INTERVAL, CANDLES, endMs);
      if (c.length < 500) {
        console.log(`  (skipping ${sym} for window ending ${end}: only ${c.length} candles available)`);
        continue;
      }
      bySymbol.set(sym, c);
    }
    if (bySymbol.size === 0) continue;
    const len = Math.min(...[...bySymbol.values()].map((c) => c.length));
    const first = [...bySymbol.values()][0];
    const bh = buyAndHoldPct(bySymbol, 0, len);
    console.log(
      `Window ending ${end.padEnd(11)} ${new Date(first[0].openTime).toISOString().slice(0, 10)} → ` +
        `${new Date(first[len - 1].openTime).toISOString().slice(0, 10)}   ` +
        `buy&hold ${pct(bh, 1).padStart(8)}   ${bh > 10 ? "(rally)" : bh < -10 ? "(fall)" : "(flat-ish)"}`
    );
    sweeps.push(runBreakoutSweep(bySymbol, config, 3_600_000));
  }

  if (sweeps.length < 3) {
    console.error("\nNeed at least 3 usable windows for a meaningful robustness check.");
    process.exit(1);
  }

  const summary = summarizeBlocked(sweeps);
  if (summary.trades === 0) {
    console.error(
      "\nNO TRADES WERE MADE in any window, so this test measured NOTHING. That is a configuration or data " +
        "problem, not evidence about the strategy — do not draw any conclusion from it.\n" +
        explainNoTrades(summary)
    );
    process.exit(1);
  }

  const rows = aggregateAcrossWindows(sweeps);
  console.log(
    `\n${"lookback".padEnd(9)}${"target".padEnd(8)}${"stop".padEnd(6)}${"profitable samples".padEnd(20)}` +
      `${"avg/trade".padEnd(12)}${"worst".padEnd(10)}${"trades".padEnd(8)}verdict`
  );
  console.log("-".repeat(88));
  for (const r of rows) {
    console.log(
      `${String(r.breakoutPeriod).padEnd(9)}${`${(r.takeProfitPct * 100).toFixed(0)}%`.padEnd(8)}` +
        `${`${(r.stopLossPct * 100).toFixed(0)}%`.padEnd(6)}` +
        `${`${r.positiveSamples} of ${r.validSamples}`.padEnd(20)}` +
        `${pct(r.avgExpectancyPct).padEnd(12)}${pct(r.worstExpectancyPct).padEnd(10)}` +
        `${String(r.totalTrades).padEnd(8)}${r.verdict}`
    );
  }

  const robust = rows.filter((r) => r.verdict === "ROBUST");
  console.log(`\n${robust.length} of ${rows.length} settings were ROBUST across ${sweeps.length} market windows.`);
  const insufficient = rows.filter((r) => r.verdict === "INSUFFICIENT DATA").length;
  if (insufficient > rows.length / 2) {
    console.log(
      `${insufficient} of ${rows.length} settings had too few trades to judge (need 6+ samples with 3+ trades). ` +
        `Treat this run as inconclusive rather than negative.`
    );
  }
  if (robust.length === 0 && insufficient <= rows.length / 2) {
    console.log(
      "None held up across regimes (and the trade counts above are large enough to trust that). This is a real " +
        "result: the breakout design's good numbers on the recent window were most likely just a rising market. " +
        "Do NOT put real money behind it."
    );
  } else {
    console.log(
      "Even ROBUST is not a guarantee — it means the setting was not obviously luck across these windows. " +
        "Prefer a setting whose NEIGHBOURS are also robust (a plateau) over an isolated pass, and keep position " +
        "sizes small. Set BREAKOUT_PERIOD / TAKE_PROFIT_PCT / STOP_LOSS_PCT in .env to your chosen values."
    );
  }
}

main().catch((err) => {
  console.error("Regime check failed:", (err as Error).message);
  process.exit(1);
});
