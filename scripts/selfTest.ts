import { loadConfig } from "../src/config.js";
import { PaperPortfolio } from "../src/portfolio.js";
import { evaluateBreakoutStrategy } from "../src/strategy.js";
import { runBacktest } from "../src/backtest/backtestEngine.js";
import { runMultiSymbolBacktest } from "../src/backtest/backtestEngineMulti.js";
import { runBreakoutSweep, buyAndHoldPct, aggregateAcrossWindows, summarizeBlocked, explainNoTrades } from "../src/backtest/breakoutSweep.js";
import type { SweepRow, HalfResult } from "../src/backtest/breakoutSweep.js";
import { computeTradeLevels } from "../src/tradeLevels.js";
import type { Candle } from "../src/backtest/fetchCandles.js";
import type { AgentConfig } from "../src/types.js";

// Usage: npm run selftest
// Runs entirely offline on synthetic prices. It checks that the trading logic
// behaves as designed — it says NOTHING about whether any strategy is
// profitable in real markets. Use `npm run backtest` / `npm run sweep-breakout`
// for that.

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;

// ---------- synthetic market: trending / ranging / falling regimes ----------
function makeCandles(seed: number, n = 2000, intervalMs = 3_600_000): Candle[] {
  let x = seed;
  const rand = () => {
    x = (x * 1664525 + 1013904223) % 4294967296;
    return x / 4294967296;
  };
  const gauss = () => {
    let u = 0;
    for (let i = 0; i < 6; i++) u += rand();
    return (u - 3) / 0.7071;
  };
  const regimes = [
    { drift: 0.0009, vol: 0.006 }, // uptrend
    { drift: 0.0, vol: 0.005 }, // range
    { drift: -0.0007, vol: 0.006 }, // downtrend
    { drift: 0.0004, vol: 0.007 }, // choppy up
  ];
  const out: Candle[] = [];
  let price = 100;
  for (let i = 0; i < n; i++) {
    const rg = regimes[Math.floor(i / 250) % regimes.length];
    const ret = rg.drift + rg.vol * gauss();
    const open = price;
    price = Math.max(1, price * (1 + ret));
    out.push({ openTime: 1_700_000_000_000 + i * intervalMs, open, high: Math.max(open, price), low: Math.min(open, price), close: price, volume: 1000 });
  }
  return out;
}

const base = loadConfig();
const gateFree: AgentConfig = { ...base, maxVolatilityRatio: 1, cooldownTicks: 3, startingBalanceUsdc: 1000 };

// ---------- 1. portfolio exit logic ----------
{
  const pf = new PaperPortfolio(1000);
  const pos = pf.openPosition("X", 100, 100, 0.05, 0, 0, 0.1)!;
  check("stop is 5% below entry", near(pos.stopLossPrice, 95));
  check("target is 10% above entry", near(pos.takeProfitPrice!, 110));
  check("no exit between stop and target", pf.checkExitTriggers("X", 105) === null);
  check("TAKE_PROFIT fires at/above target", pf.checkExitTriggers("X", 111) === "TAKE_PROFIT");
  const c = pf.closePosition("X", 111, "TAKE_PROFIT", 1, 0.006)!;
  check("close is net of round-trip cost", near(c.pnlUsdc, 111 - 100 - 100 * 0.006, 1e-6), `pnl ${c.pnlUsdc.toFixed(3)}`);

  const pf2 = new PaperPortfolio(1000);
  pf2.openPosition("X", 100, 100, 0.05, 0, 0, 0.1);
  check("STOP_LOSS fires at/below stop", pf2.checkExitTriggers("X", 94) === "STOP_LOSS");

  const pf3 = new PaperPortfolio(1000);
  pf3.openPosition("X", 100, 100, 0.05, 0, 0, 0); // no target, trailing disabled
  pf3.checkExitTriggers("X", 130);
  check("trailing stop disabled: pullback from a peak does NOT exit", pf3.checkExitTriggers("X", 110) === null);

  const pf4 = new PaperPortfolio(1000);
  pf4.openPosition("X", 100, 100, 0.05, 0.08, 0); // legacy behaviour: trailing on, no target
  pf4.checkExitTriggers("X", 120);
  check("REGRESSION: trailing stop still works when enabled", pf4.checkExitTriggers("X", 110) === "TRAILING_STOP");
  check("REGRESSION: no target => never TAKE_PROFIT", (() => { const p = new PaperPortfolio(1000); p.openPosition("X", 100, 100, 0.05, 0.08, 0); return p.checkExitTriggers("X", 500) !== "TAKE_PROFIT"; })());
}

// ---------- 2. breakout signal ----------
{
  const cfg = { ...base, breakoutPeriod: 3 };
  check("needs a full lookback before signalling", evaluateBreakoutStrategy("X", [10, 11, 12], cfg) === null);
  const buy = evaluateBreakoutStrategy("X", [10, 11, 12, 11, 13], cfg)!;
  check("BUY when close exceeds prior N-period high", buy.signal === "BUY" && buy.breakoutLevel === 12);
  const hold = evaluateBreakoutStrategy("X", [10, 11, 12, 11, 12], cfg)!;
  check("HOLD when close only equals the prior high", hold.signal === "HOLD");
}

// ---------- 3. breakout backtest end to end ----------
const data = new Map<string, Candle[]>([
  ["AAA", makeCandles(11)],
  ["BBB", makeCandles(22)],
  ["CCC", makeCandles(33)],
]);
{
  const cfg: AgentConfig = { ...gateFree, strategyMode: "breakout", breakoutPeriod: 48, takeProfitPct: 0.1, stopLossPct: 0.05 };
  const res = runMultiSymbolBacktest(data, cfg, 3_600_000);
  const reasons = new Set(res.trades.map((t) => t.closeReason));
  check("breakout produces trades", res.trades.length > 0, `${res.trades.length} trades`);
  check("breakout exits ONLY via stop or target", [...reasons].every((r) => r === "STOP_LOSS" || r === "TAKE_PROFIT"), [...reasons].join(","));
  const tp = res.trades.filter((t) => t.closeReason === "TAKE_PROFIT");
  const sl = res.trades.filter((t) => t.closeReason === "STOP_LOSS");
  check("target trades net at least target minus cost", tp.every((t) => t.pnlPct >= 0.1 - cfg.dexSwapCostPct - 1e-9), `${tp.length} target exits`);
  check("stop trades lose at least stop plus cost", sl.every((t) => t.pnlPct <= -(0.05 + cfg.dexSwapCostPct) + 1e-9), `${sl.length} stop exits`);

  // Regression guard for the history-buffer bug: a long lookback must still trade.
  const long = runMultiSymbolBacktest(data, { ...cfg, breakoutPeriod: 168 }, 3_600_000);
  check("long lookback (168) still trades (history buffer is long enough)", long.trades.length > 0, `${long.trades.length} trades`);

  const single = runBacktest(data.get("AAA")!, cfg, 3_600_000, "AAA");
  check("single-symbol engine runs breakout too", single.trades.length >= 0 && single.equityCurve.length === 2000);
}

// ---------- 4. regression: the other modes behave as before ----------
{
  for (const mode of ["trend", "meanreversion"] as const) {
    const cfg: AgentConfig = { ...gateFree, strategyMode: mode };
    const res = runMultiSymbolBacktest(data, cfg, 900_000);
    check(`REGRESSION: ${mode} mode still runs`, res.equityCurve.length === 2000, `${res.trades.length} trades`);
    check(`REGRESSION: ${mode} never uses a fixed take-profit`, res.trades.every((t) => t.closeReason !== "TAKE_PROFIT"));
  }
}

// ---------- 5. sweep ----------
{
  const grid = { breakoutPeriods: [24, 72], takeProfitPcts: [0.06, 0.1], stopLossPcts: [0.03, 0.05] };
  const rows = runBreakoutSweep(data, gateFree, 3_600_000, grid, 2);
  check("sweep evaluates every combination", rows.length === 8, `${rows.length} rows`);
  check("sweep verdicts are valid", rows.every((r) => ["CONSISTENT", "TOO FEW TRADES", "NOT CONSISTENT"].includes(r.verdict)));
  check(
    "CONSISTENT rows really are positive in both halves",
    rows.filter((r) => r.verdict === "CONSISTENT").every((r) => r.first.expectancyPct > 0 && r.second.expectancyPct > 0)
  );
  const bh = buyAndHoldPct(data, 0, 2000);
  check("buy&hold benchmark computes", Number.isFinite(bh), `${bh.toFixed(1)}%`);
}

// ---------- 6. live trigger prices: the safety invariants ----------
// These guard the real-money path. An earlier version armed a take-profit BELOW
// the live price, so it would have sold instantly — this makes sure that can't recur.
{
  const closes = data.get("AAA")!.map((c) => c.close);
  const size = 2;
  const violations: string[] = [];
  let mrCount = 0;
  let boCount = 0;
  for (let end = 320; end <= closes.length; end += 5) {
    const hist = closes.slice(Math.max(0, end - 320), end);
    const cur = hist[hist.length - 1];

    const mr = computeTradeLevels(hist, cur, { ...base, strategyMode: "meanreversion" }, size);
    if (mr) {
      mrCount++;
      if (!(mr.buyCondition === "at_or_below" && mr.buyTriggerPrice < cur)) violations.push(`MR buy not below live @${end}`);
      if (!(mr.takeProfitPrice > cur)) violations.push(`MR take-profit not above live @${end}`);
      if (!(mr.takeProfitPrice > mr.buyTriggerPrice)) violations.push(`MR TP <= buy @${end}`);
      if (!(mr.stopLossPrice < mr.buyTriggerPrice)) violations.push(`MR stop >= buy @${end}`);
      if (!near(mr.qtySol, size / mr.buyTriggerPrice, 1e-9)) violations.push(`MR qty mismatch @${end}`);
    }

    const bo = computeTradeLevels(hist, cur, { ...base, strategyMode: "breakout", breakoutPeriod: 72, takeProfitPct: 0.1, stopLossPct: 0.05 }, size);
    if (bo) {
      boCount++;
      if (!(bo.buyCondition === "at_or_above" && bo.buyTriggerPrice > cur)) violations.push(`BO buy not above live @${end}`);
      if (!(bo.takeProfitPrice > bo.buyTriggerPrice && bo.takeProfitPrice > cur)) violations.push(`BO TP too low @${end}`);
      if (!(bo.stopLossPrice < bo.buyTriggerPrice)) violations.push(`BO stop >= buy @${end}`);
      if (!near(bo.takeProfitPrice / bo.buyTriggerPrice - 1, 0.1, 1e-9)) violations.push(`BO target != 10% @${end}`);
      if (!near(1 - bo.stopLossPrice / bo.buyTriggerPrice, 0.05, 1e-9)) violations.push(`BO stop != 5% @${end}`);
    }
  }
  check("levels computed across many market states (mean reversion)", mrCount > 20, `${mrCount} checked`);
  check("levels computed across many market states (breakout)", boCount > 20, `${boCount} checked`);
  check("no trigger can fire instantly / no inverted stop-target", violations.length === 0, violations.slice(0, 3).join("; "));
  check("trend mode is refused (not expressible as static triggers)", computeTradeLevels(closes.slice(-320), closes[closes.length - 1], { ...base, strategyMode: "trend" }, size) === null);
}

// ---------- 7. multi-regime robustness verdicts ----------
{
  const half = (trades: number, exp: number): HalfResult => ({ trades, buySignals: trades, blocked: {}, winRatePct: 50, expectancyPct: exp, returnPct: exp, maxDrawdownPct: 1 });
  const row = (p: number, a: HalfResult, b: HalfResult): SweepRow => ({ breakoutPeriod: p, takeProfitPct: 0.1, stopLossPct: 0.05, first: a, second: b, verdict: "CONSISTENT" });
  // 5 windows x 2 halves = 10 samples per setting
  const win = (mk: (i: number) => SweepRow[]) => [0, 1, 2, 3, 4].map(mk);
  const windows: SweepRow[][] = win((i) => [
    row(24, half(8, 1.0), half(8, 0.8)),                                  // profitable in all 10 samples
    row(48, half(8, i % 2 === 0 ? 1.0 : -1.0), half(8, i % 2 === 0 ? 1.0 : -1.0)), // profitable in only 6 of 10
    row(72, half(1, 5.0), half(1, 5.0)),                                  // huge but built on 1 trade per sample
    row(96, half(8, 3.0), half(8, -0.5)),                                 // 3 wins... see below
  ]);
  const agg = aggregateAcrossWindows(windows);
  const by = (p: number) => agg.find((r) => r.breakoutPeriod === p)!;
  check("profitable everywhere => ROBUST", by(24).verdict === "ROBUST");
  check("profitable in only a bit over half the samples => NOT ROBUST", by(48).verdict === "NOT ROBUST", `${by(48).positiveSamples}/${by(48).validSamples}`);
  check("big numbers built on 1 trade per sample => INSUFFICIENT DATA, not ROBUST", by(72).verdict === "INSUFFICIENT DATA");
  check("worst sample is reported honestly", near(by(96).worstExpectancyPct, -0.5) && by(96).positiveSamples === 5, `${by(96).positiveSamples}/${by(96).validSamples}, worst ${by(96).worstExpectancyPct}`);
}

// ---------- 8. a hostile .env must not be able to zero out a validation run ----------
// Regression for a real failure: a small STARTING_BALANCE_USDC with a small
// MAX_POSITION_PCT made every trade < $1, so every entry was rejected and the
// whole regime check reported 0 trades everywhere.
{
  const hostile: AgentConfig = {
    ...base,
    startingBalanceUsdc: 35,
    maxPositionPct: 0.02, // 2% of $35 = $0.70, under the $1 minimum
    maxVolatilityRatio: 0.0001, // would reject nearly everything
    cooldownTicks: 100000,
    maxOpenPositions: 1,
  };
  const grid = { breakoutPeriods: [48], takeProfitPcts: [0.1], stopLossPcts: [0.05] };
  const rows = runBreakoutSweep(data, hostile, 3_600_000, grid, 1);
  const s = summarizeBlocked([rows]);
  check("validation sweep still trades despite a hostile .env", s.trades > 0, `${s.trades} trades`);

  // The plain engine DOES honour the hostile settings — so it must EXPLAIN why it did nothing.
  const rawCfg: AgentConfig = { ...hostile, maxVolatilityRatio: 1, strategyMode: "breakout", breakoutPeriod: 48, takeProfitPct: 0.1, stopLossPct: 0.05 };
  const raw = runMultiSymbolBacktest(data, rawCfg, 3_600_000);
  check("plain engine with a <$1 trade size makes no trades", raw.trades.length === 0);
  check("...but reports the entries as blocked for size", raw.buySignals > 0 && (raw.rejections.size_too_small ?? 0) > 0, JSON.stringify(raw.rejections));

  const empty: SweepRow = { breakoutPeriod: 48, takeProfitPct: 0.1, stopLossPct: 0.05, verdict: "TOO FEW TRADES",
    first: { trades: 0, buySignals: raw.buySignals, blocked: raw.rejections, winRatePct: 0, expectancyPct: 0, returnPct: 0, maxDrawdownPct: 0 },
    second: { trades: 0, buySignals: 0, blocked: {}, winRatePct: 0, expectancyPct: 0, returnPct: 0, maxDrawdownPct: 0 } };
  const sum = summarizeBlocked([[empty]]);
  check("zero-trade summary is detected and explained", sum.trades === 0 && explainNoTrades(sum).includes("under $1"));

  // The volatility gate is reported too when IT is the blocker.
  const volOnly = runMultiSymbolBacktest(data, { ...rawCfg, maxPositionPct: 0.05, startingBalanceUsdc: 10000, maxVolatilityRatio: 0.0001 }, 3_600_000);
  check("a too-tight volatility gate is reported as the blocker", volOnly.trades.length === 0 && (volOnly.rejections.volatility ?? 0) > 0, JSON.stringify(volOnly.rejections));
}

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
