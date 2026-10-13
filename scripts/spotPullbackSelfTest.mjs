import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SpotAccount } from "../dist/spotPullback/account.js";
import { spotRules } from "../dist/spotPullback/config.js";
import { atr14, fiveMinute, findSetup, planTrade, roundTripCost, selectBest, twoClosesBelow } from "../dist/spotPullback/strategy.js";
import { SpotPublic } from "../dist/spotPullback/provider.js";
import { freezeSpot, lastRecord } from "../dist/spotPullback/storage.js";
import { simulateSpot } from "../dist/spotPullback/backtest.js";
import { runSpotForward } from "../dist/spotPullback/forward.js";

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, `${a} != ${b}`);
const now = Date.parse("2026-10-13T00:00:00Z");
const book = (symbol = "SOLUSDT", time = now, bid = 100, ask = 100.01, qty = 1000) => ({ symbol, time, bid, ask, bidQty: qty, askQty: qty });
const books = (time = now) => spotRules.symbols.map(s => book(s, time));
const instrument = { symbol: "SOLUSDT", qtyStep: 0.001, minAmount: 5, maxQty: 1000 };
const setup = { symbol: "SOLUSDT", time: now, atr: 1, pullbackLow: 99.5, resistance: Number.MAX_VALUE };
const planned = planTrade(setup, book(), spotRules).plan;
assert.ok(planned); near(planned.stop, planned.entry - 1);
assert.ok(planned.reward >= 3 * planned.cost);
near(planned.reward - planned.cost, 1.5 * (planned.stopPct + planned.cost));
assert.equal(planTrade({ ...setup, atr: 0.01 }, book(), spotRules).plan, undefined);
assert.equal(planTrade({ ...setup, resistance: 100.5 }, book(), spotRules).plan, undefined);
assert.ok(Number.isNaN(roundTripCost(book(), { ...spotRules, fee: NaN })));
assert.equal(selectBest([planned, { ...planned, symbol: "BTCUSDT", score: planned.score + 1 }]).symbol, "BTCUSDT");

const bars = Array.from({ length: 300 }, (_, i) => {
  const close = 100 + 0.02 * i;
  return { time: now + i * 60000, open: close, high: close + 0.4, low: close - 0.4, close, volume: 1 };
});
bars[298] = { ...bars[298], high: bars[298].close + 0.01, low: bars[298].close - 0.4 };
bars[299] = { ...bars[299], volume: 10 };
assert.equal(fiveMinute(bars).length, 60);
assert.equal(fiveMinute(bars.slice(0, -1)).length, 59, "Forming 5m candle must not be included");
assert.ok(atr14(bars) > 0);
assert.ok(findSetup("BTCUSDT", bars, bars, spotRules).setup);
assert.equal(findSetup("BTCUSDT", bars.slice(0, -1), bars, spotRules).setup, undefined);
const downBTC = bars.map((b, i) => ({ ...b, close: 150 - i * 0.02, high: 150 - i * 0.02 + 0.4, low: 150 - i * 0.02 - 0.4 }));
assert.equal(findSetup("SOLUSDT", bars, downBTC, spotRules).setup, undefined);
assert.equal(findSetup("BTCUSDT", bars.map(b => ({ ...b, volume: 1 })), bars, spotRules).setup, undefined);
const sinking = bars.map((b, i) => ({ ...b, close: 100 - i }));
assert.equal(twoClosesBelow(sinking), true);

const account = new SpotAccount(spotRules); account.observe(books(), now);
assert.equal(account.submit(planned, instrument, now), true);
assert.equal(account.submit({ ...planned, symbol: "BTCUSDT" }, instrument, now), false);
account.fillEntry(book(), instrument, now + 500); assert.equal(account.state.position, null);
account.fillEntry(book("BTCUSDT", now + 1000), instrument, now + 1000); assert.equal(account.state.position, null);
const id = account.state.pending.id;
const resumed = new SpotAccount(spotRules, structuredClone(account.state));
resumed.fillEntry(book("SOLUSDT", now + 1000), instrument, now + 1000);
assert.equal(resumed.state.position.orderId, id);
assert.ok(resumed.state.position.cost <= 200);
assert.ok(resumed.state.position.cost * (resumed.state.position.plan.stopPct + resumed.state.position.plan.cost) <= 2.5);
const balanceAfter = resumed.state.cash;
resumed.fillEntry(book("SOLUSDT", now + 2000), instrument, now + 2000); near(resumed.state.cash, balanceAfter);
const partialExitBook = book("SOLUSDT", now + 3000, 103, 103.01, 1);
resumed.observe([partialExitBook], now + 3000); resumed.requestExit("TEST", now + 3000);
resumed.fillExit(partialExitBook, instrument, now + 4000);
assert.equal(resumed.state.stage, "EXIT_PENDING");
assert.ok(resumed.state.position.quantity > 0);
resumed.fillExit(book("SOLUSDT", now + 5000, 103, 103.01), instrument, now + 5000);
assert.equal(resumed.state.stage, "COOLDOWN"); assert.equal(resumed.state.closed, 1);
near(resumed.state.markets.SOLUSDT.pnl, resumed.state.cash - 1000);
assert.equal(resumed.canEnter(now + 5001), false);
resumed.observe(books(now + 305000), now + 305000); assert.equal(resumed.canEnter(now + 305000), true);

const partial = new SpotAccount(spotRules); partial.observe(books(), now); partial.submit(planned, instrument, now);
partial.fillEntry(book("SOLUSDT", now + 1000, 100, 100.01, 10), instrument, now + 1000);
assert.equal(partial.state.pending, null); assert.equal(partial.state.stage, "POSITION_OPEN");
assert.ok(partial.events.some(e => e.type === "ENTRY_CANCEL"));
assert.equal(partial.submit(planned, instrument, now + 2000), false, "No averaging down");

const missed = new SpotAccount(spotRules); missed.observe(books(), now); missed.submit(planned, instrument, now);
missed.fillEntry(book("SOLUSDT", now + 1000, 102, 102.01), instrument, now + 1000);
assert.equal(missed.state.position, null); missed.fillEntry(undefined, instrument, now + 15000);
assert.equal(missed.state.pending, null); near(missed.state.cash, 1000);
const deteriorated = new SpotAccount(spotRules); deteriorated.observe(books(), now); deteriorated.submit(planned, instrument, now);
deteriorated.fillEntry(book("SOLUSDT", now + 1000, 99, 100.01), instrument, now + 1000);
assert.equal(deteriorated.state.pending, null); assert.equal(deteriorated.state.position, null);
const timed = new SpotAccount(spotRules); timed.observe(books(), now); timed.submit(planned, instrument, now);
timed.fillEntry(book("SOLUSDT", now + 1000), instrument, now + 1000);
timed.observe([book("SOLUSDT", now + 1201000)], now + 1201000);
timed.manage(now + 1201000); assert.equal(timed.state.exitPending.reason, "TIME_EXIT");
const emaExit = new SpotAccount(spotRules); emaExit.observe(books(), now); emaExit.submit(planned, instrument, now);
emaExit.fillEntry(book("SOLUSDT", now + 1000), instrument, now + 1000);
emaExit.observe([book("SOLUSDT", now + 2000)], now + 2000);
emaExit.manage(now + 2000, sinking); assert.equal(emaExit.state.exitPending.reason, "EMA_EXIT");
const min = new SpotAccount(spotRules); min.observe(books(), now);
assert.equal(min.submit(planned, { ...instrument, minAmount: 1000 }, now), false);
const caps = new SpotAccount(spotRules); caps.observe(books(), now); caps.state.entriesToday = 10;
assert.equal(caps.submit(planned, instrument, now), false);
caps.state.entriesToday = 0; caps.state.cash = 989; caps.risk(now);
assert.equal(caps.state.dayHalted, true);
caps.observe(books(now + 86400000), now + 86400000); assert.equal(caps.state.dayHalted, false);
const streak = new SpotAccount({ ...spotRules, dailyLossPct: 0.5 });
for (let i = 0; i < 3; i++) {
  const time = now + i * 360000;
  streak.observe(books(time), time); assert.equal(streak.submit(planned, instrument, time), true);
  streak.fillEntry(book("SOLUSDT", time + 1000), instrument, time + 1000);
  streak.observe([book("SOLUSDT", time + 2000, 98, 98.01)], time + 2000);
  streak.manage(time + 2000); streak.fillExit(book("SOLUSDT", time + 3000, 98, 98.01), instrument, time + 3000);
}
assert.ok(streak.state.pauseUntil > now + 720000 + 3000);
assert.equal(streak.state.position, null);
const stale = new SpotAccount(spotRules); stale.observe(books(), now); stale.submit(planned, instrument, now);
stale.fillEntry(book("SOLUSDT", now + 1000), instrument, now + 1000);
stale.manage(now + 100000); assert.equal(stale.state.exitPending, null, "Stale quotes cannot fabricate fills");
stale.observe([book("SOLUSDT", now + 100001, 98, 98.01)], now + 100001);
stale.manage(now + 100001); assert.equal(stale.state.exitPending.reason, "STOP", "Other markets missing must not disable protection");

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://localhost"), symbol = url.searchParams.get("symbol");
  let result;
  if (url.pathname.includes("orderbook")) result = { s: symbol, ts: now, b: [["100", "10"]], a: [["100.01", "20"]] };
  else if (url.pathname.includes("instruments")) result = { list: [{ symbol, status: "Trading", lotSizeFilter: { basePrecision: "0.001", minOrderAmt: "5", maxMarketOrderQty: "100" } }] };
  else result = { list: Number(url.searchParams.get("end")) < now ? [] : [[String(now), "100", "101", "99", "100", "12"]] };
  res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ retCode: 0, time: now, result }));
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
try {
  const provider = new SpotPublic(`http://127.0.0.1:${server.address().port}`);
  assert.equal((await provider.book("SOLUSDT")).askQty, 20);
  assert.equal((await provider.instrument("SOLUSDT")).minAmount, 5);
  assert.equal((await provider.candles("SOLUSDT", now - 1, now + 60000)).length, 1);
} finally { await new Promise(r => server.close(r)); }

const start = now + 300 * 60000, end = start + 60 * 60000;
const flat = Array.from({ length: 360 }, (_, i) => ({ time: now + i * 60000, open: 100, high: 100.1, low: 99.9, close: 100, volume: 1 }));
const data = Object.fromEntries(spotRules.symbols.map(s => [s, flat]));
const instruments = Object.fromEntries(spotRules.symbols.map(s => [s, { ...instrument, symbol: s }]));
const simulation = simulateSpot(spotRules, data, instruments, start, end);
assert.equal(simulation.evidence.closedTrades, 0); near(simulation.summary.final.equity, 1000);
assert.throws(() => simulateSpot(spotRules, { ...data, SOLUSDT: flat.slice(1) }, instruments, start, end), /Missing spot minute/);

const dir = mkdtempSync(join(tmpdir(), "novi-spot-test-")); const frozen = freezeSpot(dir);
writeFileSync(join(dir, "backtest-results.json"), JSON.stringify({ hash: frozen.hash, gate: { passed: false } }));
const fake = { instrument: async s => instruments[s], book: async s => book(s, Date.now()),
  candles: async (s, begin, finish) => Array.from({ length: 300 }, (_, i) => ({ time: begin + i * 60000, open: 100, high: 100.1, low: 99.9, close: 100, volume: 1 })) };
await runSpotForward(dir, 21, true, fake);
const first = lastRecord(join(dir, "forward.jsonl"));
await runSpotForward(dir, 1, true, fake);
const second = lastRecord(join(dir, "forward.jsonl"));
assert.equal(first.state.end, second.state.end); assert.equal(second.state.account.cash, 1000);
console.log("PASS: completed trend/pullback/volume/ATR filters, cost targets/resistance/ranking, sizing/minimums, one-position guard, latency/missed/partial orders, order-ID resume, reconciliation, cooldown/loss caps, stale-data protection, spot provider and historical/forward lifecycle");
