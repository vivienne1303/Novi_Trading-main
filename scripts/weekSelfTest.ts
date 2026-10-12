import {
  DEFAULT_WEEK_PARAMS as P,
  completedDailyCloses,
  trendState,
  reconcileQuotes,
  computeExitPlan,
  detectFill,
  positionStillHeld,
  safeSellQty,
  tradeSizeUsdc,
  canEnterNow,
} from "../src/week/weekLogic.js";

// Offline checks of the week-plan rules. Like selfTest, this proves the logic
// does what it says — not that the plan will make money.
let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  week: ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}
const DAY = 86_400_000;

// completed candles only
const now = 100 * DAY + 5 * 3_600_000; // 05:00 on day 100
const candles = Array.from({ length: 101 }, (_, i) => ({ openTime: i * DAY, close: i === 100 ? 999 : 100 + i }));
const closes = completedDailyCloses(candles, now);
check("the still-forming daily candle is ignored", closes.length === 100 && closes[closes.length - 1] === 199);

// trend state
const up = trendState(Array.from({ length: 60 }, (_, i) => 100 + i), P)!;
check("rising series: entry allowed, no exit signal", up.entryAllowed && !up.exitSignal);
const dip = trendState([...Array.from({ length: 59 }, (_, i) => 100 + i), 140], P)!;
check("close below SMA20 but above SMA50: exit signal, no entry", dip.exitSignal && !dip.entryAllowed, `sma20 ${dip.fast.toFixed(1)} sma50 ${dip.slow.toFixed(1)}`);
check("too little history => no decision", trendState([1, 2, 3], P) === null);

// quotes
check("sources agreeing => ok, prefers on-chain price", (() => { const q = reconcileQuotes(100, 100.4, P); return q.ok && q.price === 100.4; })());
check("sources disagreeing >1% => refuse", !reconcileQuotes(100, 102, P).ok);
check("one source down => still usable", reconcileQuotes(null, 100, P).ok);
check("no source => refuse", !reconcileQuotes(null, null, P).ok);
check("garbage price => refuse", !reconcileQuotes(NaN, 0, P).ok);

// exits relative to the ACTUAL fill and the LIVE price
const e1 = computeExitPlan(120, 120, 108, P);
check("normal case places stop below and target above", e1.kind === "place" && e1.stop === 118 && e1.takeProfit === 121,
  e1.kind === "place" ? `stop ${e1.stop.toFixed(2)} target ${e1.takeProfit.toFixed(2)}` : "");
check("fixed $2 stop and $1 target use confirmed entry", e1.kind === "place" && e1.stop === 118 && e1.takeProfit === 121);
const e2 = computeExitPlan(120, 117.9, 108, P);
check("price fell through the stop while waiting => sell now, not a trigger", e2.kind === "sell_now");
const e3 = computeExitPlan(120, 121.1, 108, P);
check("price already at the target while waiting => sell now", e3.kind === "sell_now");
let violations = 0, placed = 0;
for (let live = 90; live <= 160; live += 0.25) {
  const e = computeExitPlan(120, live, 108, P);
  if (e.kind !== "place") continue;
  placed++;
  if (!(e.stop <= live * (1 - P.minTriggerGapPct) && e.takeProfit >= live * (1 + P.minTriggerGapPct))) violations++;
}
check("no placed trigger is ever within the minimum gap of the live price (swept 90–160)", violations === 0 && placed > 0, `${placed} placements, ${violations} violations`);

// fills and position detection from balances, not Novi's word
check("fill detected from balance change", detectFill(0.156, 16, 0.2215, 8, 0.066).filled);
check("no balance change => not filled, even if Novi says it was", !detectFill(0.156, 16, 0.1559, 16, 0.066).filled);
check("partial/odd change below 90% => not filled", !detectFill(0.156, 16, 0.19, 12, 0.066).filled);
check("position held", positionStillHeld(0.156, 0.066, 0.222));
check("position sold by a leg", !positionStillHeld(0.156, 0.066, 0.1565));

// never sell funded SOL
check("sell qty capped at the measured position", safeSellQty(0.066, 0.156, 0.5) === 0.066);
check("sell qty never dips into funded SOL", Math.abs(safeSellQty(0.066, 0.156, 0.2) - 0.044) < 1e-12);
check("nothing to sell if wallet is at/below baseline", safeSellQty(0.066, 0.156, 0.15) === 0);

// sizing
check("requested size respected when affordable", tradeSizeUsdc(8, 16, 35, 0.05).usdc === 8);
check("size capped by USDC on hand (keeps $0.50)", tradeSizeUsdc(50, 16, 35, 0.05).usdc === 15.5);
check("size capped at half the portfolio", tradeSizeUsdc(30, 40, 50, 0.05).usdc === 25);
check("unset size falls back to MAX_POSITION_PCT", tradeSizeUsdc(null, 16, 35, 0.05).usdc === 1.75);

// timing
check("no new entry in the last 48h of the week", !canEnterNow(0, 47 * 3_600_000, P) && canEnterNow(0, 49 * 3_600_000, P));

if (failures) {
  console.log(`\n${failures} week-plan check(s) FAILED.`);
  process.exit(1);
}
console.log("\nAll week-plan checks passed.");
