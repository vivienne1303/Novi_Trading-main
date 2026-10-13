import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SharedPerps } from "../dist/multiPerps/account.js";
import { fixedRules, breakoutRules, signal, evaluateEntry, historyRequired } from "../dist/multiPerps/config.js";
import { HourlyReport, writeReport } from "../dist/multiPerps/report.js";
import { BybitPublic } from "../dist/multiPerps/provider.js";
import { freeze, lastRecord } from "../dist/multiPerps/storage.js";
import { runForward } from "../dist/multiPerps/forward.js";

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, `${a} != ${b}`);
const now = Date.parse("2026-10-13T00:00:00Z");
const q = (time = now, price = 100) => fixedRules.symbols.map(symbol => ({ symbol, time, mark: price, bid: price, ask: price }));
for (const side of ["long", "short"]) {
  const rules = { ...fixedRules, fee: 0, slippage: 0 };
  const a = new SharedPerps(rules); a.update(q(), [], now);
  assert.equal(a.open("SOLUSDT", side, now), true);
  near(a.state.cash, 950);
  a.update(q(now + 1000, side === "long" ? 101 : 99), [], now + 1000);
  near(a.equity(), 1001);
  const event = { symbol: "SOLUSDT", time: now + 500, rate: 0.001, mark: 100 };
  a.funding(event); a.funding(event);
  near(a.state.funding, side === "long" ? 0.1 : -0.1);
  near(Object.values(a.snapshot(now + 1000).markets).reduce((sum, m) => sum + m.pnl, 0), a.equity() - 1000);
  const restored = new SharedPerps(rules, structuredClone(a.state)); restored.funding(event);
  near(restored.state.funding, a.state.funding);
  assert.throws(() => a.update(q(now + 1000), [{ ...event, time: now + 2000 }], now + 1000), /Future funding/);
}
const costs = new SharedPerps(fixedRules); costs.update(q(), [], now);
costs.open("SOLUSDT", "long", now);
const net = costs.equity(); costs.close("SOLUSDT", now + 1000, "TEST");
near(costs.equity(), net); near(costs.state.fees, 0.1199400299850075);
near(Object.values(costs.snapshot(now + 1000).markets).reduce((sum, m) => sum + m.pnl, 0), net - 1000);
assert.ok(costs.state.slippage > 0);
assert.equal(costs.open("SOLUSDT", "short", now + 1000), false, "Cooldown survives close");
assert.throws(() => costs.update(q(now - 60000), [], now), /Stale/);
assert.throws(() => costs.update(q().slice(1), [], now), /Incomplete/);

const cap = new SharedPerps({ ...fixedRules, maxPositions: 1 }); cap.update(q(), [], now);
assert.equal(cap.open("SOLUSDT", "long", now), true);
assert.equal(cap.open("BTCUSDT", "long", now), false);
const gross = new SharedPerps({ ...fixedRules, maxGrossNotionalPct: 0.15 }); gross.update(q(), [], now);
assert.equal(gross.open("SOLUSDT", "long", now), true);
assert.equal(gross.open("BTCUSDT", "long", now), false);
const daily = new SharedPerps({ ...fixedRules, fee: 0, slippage: 0, stop: 0.9, maxDailyLossPct: 0.001 });
daily.update(q(), [], now); daily.open("SOLUSDT", "long", now);
daily.update(q(now + 1000, 98), [], now + 1000);
assert.equal(daily.state.dayHalted, true); assert.equal(Object.keys(daily.state.positions).length, 0);
assert.equal(daily.open("BTCUSDT", "long", now + 1000), false);
daily.update(q(now + 86400000), [], now + 86400000);
assert.equal(daily.state.dayHalted, false);
const dd = new SharedPerps({ ...fixedRules, fee: 0, slippage: 0, stop: 0.9, maxDrawdownPct: 0.001 });
dd.update(q(), [], now); dd.open("SOLUSDT", "long", now); dd.update(q(now + 1000, 98), [], now + 1000);
assert.equal(dd.state.halted, true);
dd.update(q(now + 86400000), [], now + 86400000); assert.equal(dd.state.halted, true);
const isolated = new SharedPerps({ ...fixedRules, fee: 0, slippage: 0 });
isolated.update(q(), [], now); isolated.open("SOLUSDT", "long", now);
isolated.update(q(now + 1000, 1), [], now + 1000); near(isolated.equity(), 950);

const history = [...Array(20).fill(100), 101];
assert.equal(signal(history, fixedRules), "long");
assert.equal(signal(history.slice(0, 20), fixedRules), null);
assert.equal(signal([...Array(20).fill(100), 99], fixedRules), "short");
const trendBars = Array.from({ length: historyRequired(breakoutRules) }, (_, i) => ({
  time: now + i * 900000, open: 100 + i * 0.1, close: 100 + i * 0.1,
}));
const longPlan = evaluateEntry(trendBars, breakoutRules);
assert.equal(longPlan.side, "long");
assert.equal(evaluateEntry(trendBars.slice(0, 100), breakoutRules), null);
const chopBars = trendBars.map((b, i) => ({ ...b, close: 100 + (i % 2 ? 0.1 : -0.1) }));
assert.equal(evaluateEntry(chopBars, breakoutRules), null, "Chop must not generate entries");
const falling = trendBars.map((b, i) => ({ ...b, close: 150 - i * 0.1 }));
assert.equal(evaluateEntry(falling, breakoutRules).side, "short");
const filtered = new SharedPerps(breakoutRules); filtered.update(q(), [], now);
assert.equal(filtered.open("SOLUSDT", "long", now), false, "Filtered strategy requires a validated exit plan");
assert.equal(filtered.open("SOLUSDT", "long", now, longPlan), true);
assert.equal(filtered.open("BTCUSDT", "long", now, longPlan), false, "Same-direction market stacking must be blocked");
const initialSize = filtered.grossNotional();
const highVol = new SharedPerps(breakoutRules); highVol.update(q(), [], now);
highVol.open("SOLUSDT", "long", now, { ...longPlan, stop: 0.03, target: 0.09 });
assert.ok(highVol.grossNotional() < initialSize, "Volatility must reduce exposure");
assert.ok(highVol.grossNotional() * (0.03 + 0.0022) <= 1.001);
const trailing = new SharedPerps({ ...breakoutRules, fee: 0, slippage: 0 });
trailing.update(q(), [], now); trailing.open("SOLUSDT", "long", now, { ...longPlan, stop: 0.01, target: 0.1, trail: 0.01 });
trailing.update(q(now + 1000, 103), [], now + 1000);
const trailState = structuredClone(trailing.state);
const trailResume = new SharedPerps(trailing.rules, trailState);
trailResume.update(q(now + 2000, 101), [], now + 2000);
assert.ok(trailResume.events.some(e => e.startsWith("TRAIL")));
const timed = new SharedPerps(breakoutRules); timed.update(q(), [], now);
timed.open("SOLUSDT", "long", now, { ...longPlan, maxHoldMs: 1000 });
timed.update(q(now + 1000), [], now + 1000);
assert.ok(timed.events.some(e => e.startsWith("TIME_EXIT")));

const report = new HourlyReport(60001);
const snapshot = (time, equity, fees = 0, stale = false) => ({ time, equity, fees, funding: 0, slippage: 0, maxDrawdownPct: 1, stale });
for (let i = 0; i <= 60; i++) report.add(snapshot(now + i * 60000, 1000 - i / 6, i / 60));
report.add(snapshot(now + 3 * 3600000, 990));
const r = report.result();
assert.equal(r.summary.losingHours, 1);
assert.equal(r.hours[0].complete, true);
assert.ok(r.hours[0].hourlyDrawdownPct > 0);
assert.ok(r.hours[0].pnl < 0);
assert.equal(r.hours[2].samples, 0); assert.equal(r.hours[2].pnl, null);
assert.deepEqual(report.result(), r, "Reports are idempotent");
const partial = new HourlyReport(45000);
partial.add(snapshot(now + 20 * 60000, 1000));
partial.add(snapshot(now + 59 * 60000, 999));
assert.equal(partial.result().hours[0].pnl, null, "Partial/outage hours must not pretend to be complete returns");

let calls = 0, invalid = false;
const server = createServer((req, res) => {
  calls++; res.setHeader("Content-Type", "application/json");
  if (calls === 1) { res.writeHead(503); return res.end("{}"); }
  const url = new URL(req.url, "http://localhost");
  const list = url.pathname.includes("tickers") ? fixedRules.symbols.map(symbol => ({ symbol, markPrice: invalid ? "NaN" : "100", bid1Price: "99", ask1Price: "101", fundingRate: "0.001", nextFundingTime: String(now + 1000) })) :
    url.pathname.includes("funding") ? [{ fundingRateTimestamp: String(now), fundingRate: "-0.001" }] :
    [[String(now), "100", "101", "99", "100.5"]];
  // Pagination's second page is empty.
  res.end(JSON.stringify({ retCode: 0, time: now, result: { list: Number(url.searchParams.get("endTime") ?? url.searchParams.get("end") ?? now) < now ? [] : list } }));
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  const provider = new BybitPublic(`http://127.0.0.1:${server.address().port}`);
  assert.equal((await provider.quotes(fixedRules.symbols)).length, 3);
  assert.equal(calls, 2);
  const funding = await provider.funding("SOLUSDT", now - 1, now + 1, new Map([[now, 100]]));
  near(funding[0].rate, -0.001); near(funding[0].mark, 100);
  const bars = await provider.bars("SOLUSDT", now - 1, now + 60000, 1);
  assert.equal(bars.length, 1); assert.equal(bars[0].open, 100);
  invalid = true; await assert.rejects(provider.quotes(fixedRules.symbols), /Invalid provider/);
} finally { await new Promise(resolve => server.close(resolve)); }

const dir = mkdtempSync(join(tmpdir(), "novi-multi-test-"));
const outageJournal = join(dir, "outage.jsonl");
writeFileSync(outageJournal, JSON.stringify({ snapshot: snapshot(now, 1000) }) + "\n");
await writeReport(outageJournal, join(dir, "outage"), 45000, now + 3 * 3600000);
const outage = JSON.parse(readFileSync(join(dir, "outage.json"), "utf8"));
assert.equal(outage.summary.completeHours, 0);
assert.equal(outage.hours[1].samples, 0);
assert.equal(outage.lastObservedTime, now);
assert.equal(outage.summary.final.stale, true);
const frozen = freeze(dir);
writeFileSync(join(dir, "holdout-results.json"), JSON.stringify({ hash: frozen.hash }));
const journal = join(dir, "forward.jsonl");
writeFileSync(journal, '{"state":1}\n{"partial":');
assert.equal(lastRecord(journal).state, 1);
writeFileSync(journal, "");
let tickTime = Date.now();
const fake = {
  quotes: async () => { tickTime = Date.now(); return q(tickTime); },
  bars: async (s, start, end, interval) => Array.from({ length: 21 }, (_, i) => ({ time: start + i * interval * 60000, open: 100, close: 100 })),
  funding: async () => [],
};
await runForward(dir, 21, true, fake);
const first = lastRecord(journal); assert.ok(first.state.end - first.state.start === 21 * 86400000);
appendFileSync(journal, '{"crash":');
await runForward(dir, 1, true, fake);
const resumed = lastRecord(journal);
assert.equal(resumed.state.start, first.state.start); assert.equal(resumed.state.end, first.state.end);
assert.equal(resumed.state.account.cash, 1000);
const path = join(dir, "rules.json"), modified = JSON.parse(readFileSync(path, "utf8"));
modified.rules.leverage = 5; writeFileSync(path, JSON.stringify(modified));
assert.throws(() => freeze(dir), /Frozen rules changed/);
const newDir = mkdtempSync(join(tmpdir(), "novi-breakout-test-"));
assert.equal(freeze(newDir, breakoutRules).rules.version, 2);
assert.equal(freeze(newDir).rules.version, 2);
assert.throws(() => freeze(newDir, fixedRules), /Frozen rules changed/);
console.log("PASS: shared long/short accounting, funding sign/dedup/resume, fees, liquidation, stale feeds, exposure and loss caps, causal signals, losing/gap hours, provider validation/retry, rule freezing and forward resume");
console.log("PASS: trend/chop filters, warmup, volatility risk sizing, correlated exposure, persisted trailing and time exits, versioned frozen sessions");
