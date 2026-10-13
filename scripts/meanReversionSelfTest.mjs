import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { meanRules, spotRules } from "../dist/spotPullback/config.js";
import { adxWilder, aggregateCandles, atrWilder, bollinger, rsiWilder } from "../dist/spotPullback/indicators.js";
import { meanSetup, meanPlan, meanCache, evaluation, formatEvaluation } from "../dist/spotPullback/meanReversion.js";
import { SpotAccount } from "../dist/spotPullback/account.js";
import { freezeSpot, lastRecord } from "../dist/spotPullback/storage.js";
import { runSpotForward } from "../dist/spotPullback/forward.js";
import { simulateSpot } from "../dist/spotPullback/backtest.js";
import { selectBest } from "../dist/spotPullback/strategy.js";

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, `${a} != ${b}`);
const now = Date.parse("2026-10-13T00:00:00Z");
const flatBar = (time, close = 100) => ({ time, open: close, high: close + 0.2, low: close - 0.2, close, volume: 1 });
const flat = Array.from({ length: 200 }, (_, i) => flatBar(now + i * 900000));
near(atrWilder(flat).at(-1), 0.4); near(adxWilder(flat).at(-1), 0); near(rsiWilder(flat.map(b => b.close)).at(-1), 50);
assert.equal(rsiWilder(Array.from({ length: 15 }, (_, i) => 100 + i)).at(-1), 100);
assert.equal(rsiWilder(Array.from({ length: 15 }, (_, i) => 100 - i)).at(-1), 0);
const mixed = Array.from({ length: 15 }, (_, i) => 100 + i % 2); mixed.push(102);
near(rsiWilder(mixed).at(-1), 56.66666666666667);
const ascending = flat.map((b, i) => ({ ...b, open: 100 + i, close: 100 + i, high: 101 + i, low: 99 + i }));
near(adxWilder(ascending).at(-1), 100);
const bb = bollinger(Array.from({ length: 20 }, (_, i) => i + 1)).at(-1);
near(bb.middle, 10.5); near(bb.lower, 10.5 - 2 * Math.sqrt(33.25));
assert.equal(adxWilder(flat.slice(0, 27)).at(-1), null, "ADX needs its double smoothing warmup");

const raw = Array.from({ length: meanRules.historyMinutes }, (_, i) => flatBar(now + i * 60000));
for (let i = raw.length - 10; i < raw.length - 5; i++) raw[i] = flatBar(raw[i].time, 99);
for (let i = raw.length - 5; i < raw.length; i++) raw[i] = flatBar(raw[i].time, 99.5);
const signal = meanSetup("SOLUSDT", raw, meanRules);
assert.ok(signal.setup, JSON.stringify(signal)); assert.ok(signal.indicators.rsiA < 30 && signal.indicators.rsi > 30);
assert.equal(signal.setup.frozenTarget, signal.indicators.bbMiddle);
near(signal.setup.frozenStop, signal.setup.signalLow - 0.25 * signal.indicators.atr);
assert.equal(meanSetup("SOLUSDT", raw.slice(-999), meanRules).setup, undefined);
assert.equal(meanSetup("SOLUSDT", raw.filter((_, i) => i !== 50), meanRules).setup, undefined);
const shocked = structuredClone(raw); for (let i = shocked.length - 5; i < shocked.length; i++) shocked[i].high += 10;
assert.match(meanSetup("SOLUSDT", shocked, meanRules).reason, /pre-candle ATR/);
assert.equal(aggregateCandles(raw.slice(0, -1), 15).at(-1).time + 900000 <= raw.at(-1).time, true);
const end = raw.at(-1).time + 60000;
const cached = meanCache({ SOLUSDT: raw }, meanRules, end, end + 300000).SOLUSDT.get(end);
assert.deepEqual(cached, signal, "Live and historical completed-frame indicators agree");
const withFuture = [...raw, ...Array.from({ length: 15 }, (_, i) => flatBar(end + i * 60000, 1))];
assert.deepEqual(meanCache({ SOLUSDT: withFuture }, meanRules, end, end + 300000).SOLUSDT.get(end), signal,
  "Future candles must not change an earlier signal");

const book = (time = now, bid = 100, ask = 100.01, qty = 10000) => ({ symbol: "SOLUSDT", time, bid, ask, bidQty: qty, askQty: qty });
const books = time => meanRules.symbols.map(symbol => ({ ...book(time), symbol }));
const instrument = { symbol: "SOLUSDT", qtyStep: 0.001, minAmount: 5, maxQty: 1000 };
const setup = { symbol: "SOLUSDT", time: now, atr: 1, pullbackLow: 98.25, resistance: Number.MAX_VALUE,
  signalLow: 98.25, frozenStop: 98, frozenTarget: 104, indicators: { adx: 12, rsiA: 25, rsi: 35 } };
const plan = meanPlan(setup, book(), meanRules).plan; assert.ok(plan);
const targetRatio = plan.target / plan.entry;
const expected = meanRules.fee + targetRatio * (1 - (1 - meanRules.slippage) * (1 - meanRules.fee));
near(plan.costWin, expected, "No double charge for ask/spread or entry slippage");
assert.equal(meanPlan({ ...setup, frozenTarget: 100.4 }, book(), meanRules).plan, undefined);
assert.equal(meanPlan(setup, book(), { ...meanRules, fee: NaN }).plan, undefined);
assert.equal(selectBest([plan, { ...plan, symbol: "BTCUSDT", costWin: plan.costWin / 2 }]).symbol, "BTCUSDT");

const a = new SpotAccount(meanRules); a.observe(books(now), now); assert.equal(a.submit(plan, instrument, now), true);
a.fillEntry(book(now + 1000), instrument, now + 1000);
assert.equal(a.state.position.plan.stop, 98); assert.equal(a.state.position.plan.target, 104);
const quantity = a.state.position.quantity, originalValue = a.state.position.originalCost;
assert.ok(originalValue * (plan.stopPct + plan.costLoss) <= 2.5 + 1e-8);
const targetBook = book(now + 2000, 104, 104.01);
a.observe([targetBook], now + 2000); a.manage(now + 2000); a.fillExit({ ...targetBook, time: now + 3000 }, instrument, now + 3000);
near(a.state.cash - 1000, originalValue * (plan.reward - plan.costWin));
assert.equal(a.state.stage, "COOLDOWN"); assert.equal(a.state.cooldownUntil, now + 3000 + 900000);
const restarted = new SpotAccount(meanRules, structuredClone(a.state)); restarted.observe(books(now + 1000000), now + 1000000);
assert.equal(restarted.submit(plan, instrument, now + 1000000), false, "An exited signal cannot be reused on restart");
const stop = new SpotAccount(meanRules); stop.observe(books(now), now); stop.submit(plan, instrument, now);
stop.fillEntry(book(now + 1000, 99.8, 99.81), instrument, now + 1000);
assert.equal(stop.state.position.plan.stop, 98); assert.equal(stop.state.position.plan.target, 104, "Better fill must not move either barrier");

const fixedRules = { ...meanRules, meanReversion: { ...meanRules.meanReversion, fixedEntryCost: 0.05, fixedExitCost: 0.05, reserveQuote: 900 } };
const fixed = new SpotAccount(fixedRules); fixed.observe(books(now), now); assert.equal(fixed.submit(plan, instrument, now), true);
fixed.fillEntry(book(now + 1000), instrument, now + 1000); assert.ok(fixed.state.cash >= 900 - 1e-8);
assert.ok(fixed.state.position.originalCost * (fixed.state.position.plan.stopPct + fixed.state.position.plan.costLoss) <= 2.5 + 1e-8);
const tooCostly = new SpotAccount({ ...meanRules, meanReversion: { ...meanRules.meanReversion, fixedEntryCost: 3, fixedExitCost: 0 } });
tooCostly.observe(books(now), now); assert.equal(tooCostly.submit(plan, instrument, now), false);
const partial = new SpotAccount(meanRules); partial.observe(books(now), now); partial.submit(plan, instrument, now);
partial.fillEntry(book(now + 1000, 100, 100.01, 1), instrument, now + 1000);
assert.equal(partial.state.position.plan.stop, 98); assert.equal(partial.state.pending, null);
assert.ok(partial.events.some(e => e.type === "ENTRY_CANCEL"));
const lowExit = new SpotAccount(meanRules); lowExit.observe(books(now), now); lowExit.submit(plan, instrument, now);
lowExit.fillEntry(book(now + 1000), instrument, now + 1000);
const belowLow = Array.from({ length: 5 }, (_, i) => flatBar(now + i * 60000, 98.2));
lowExit.observe([book(now + 301000, 99, 99.01)], now + 301000); lowExit.manage(now + 301000, belowLow);
assert.equal(lowExit.state.exitPending.reason, "SIGNAL_LOW_EXIT");

const daily = new SpotAccount(meanRules); const beforeMidnight = Date.parse("2026-10-13T15:59:00Z");
daily.observe(books(beforeMidnight), beforeMidnight); daily.state.entriesToday = 10;
daily.observe(books(beforeMidnight + 60000), beforeMidnight + 60000);
assert.equal(daily.state.entriesToday, 0); assert.equal(daily.state.day, "2026-10-14");
daily.cashFlow(500, beforeMidnight + 61000); near(daily.snapshot(beforeMidnight + 61000).pnl, 0);
daily.cashFlow(-500, beforeMidnight + 62000); assert.equal(daily.state.dayHalted, false); near(daily.state.maxDrawdown, 0);
const timeout = new SpotAccount(meanRules); timeout.observe(books(now), now); timeout.submit(plan, instrument, now);
timeout.fillEntry(book(now + 20000, 101, 101.01), instrument, now + 20000); assert.ok(timeout.state.pending);
timeout.fillEntry(undefined, instrument, now + 30000); assert.equal(timeout.state.pending, null);
assert.ok(formatEvaluation(evaluation("WAIT", "SOLUSDT", signal, plan, 100, "cost test")).startsWith("WAIT SOLUSDT candle="));
const unprotected = new SpotAccount(meanRules); unprotected.observe(books(now), now); unprotected.submit(plan, instrument, now);
unprotected.fillEntry(book(now + 1000), instrument, now + 1000);
unprotected.state.position.plan.stop = 97;
unprotected.observe([book(now + 2000)], now + 2000);
assert.equal(unprotected.state.safetyHalted, true);
assert.equal(unprotected.state.exitPending.reason, "PROTECTION_INVALID");
unprotected.fillExit(book(now + 3000), instrument, now + 3000); assert.equal(unprotected.state.position, null);
const heldTooLong = new SpotAccount(meanRules); heldTooLong.observe(books(now), now); heldTooLong.submit(plan, instrument, now);
heldTooLong.fillEntry(book(now + 1000), instrument, now + 1000);
heldTooLong.observe([book(now + 3601000)], now + 3601000); heldTooLong.manage(now + 3601000);
assert.equal(heldTooLong.state.exitPending.reason, "TIME_EXIT");

// Deliberately injected synthetic signal isolates historical execution ordering from indicator tests.
const historyStart = now + meanRules.historyMinutes * 60000, historyEnd = historyStart + 120000;
const synthetic = Array.from({ length: meanRules.historyMinutes + 2 }, (_, i) => ({ ...flatBar(now + i * 60000), volume: 10000 }));
synthetic[meanRules.historyMinutes] = { ...synthetic[meanRules.historyMinutes], low: 97, high: 105 };
const injected = { ...signal, setup: { ...setup, time: historyStart }, signalTime: historyStart };
const prepared = Object.fromEntries(meanRules.symbols.map(s => [s, new Map(s === "SOLUSDT" ? [[historyStart, injected]] : [])]));
const data = Object.fromEntries(meanRules.symbols.map(s => [s, synthetic]));
const instruments = Object.fromEntries(meanRules.symbols.map(s => [s, { ...instrument, symbol: s }]));
const rows = [];
const bothTouched = simulateSpot(meanRules, data, instruments, historyStart, historyEnd, row => rows.push(row), prepared);
assert.equal(bothTouched.evidence.closedTrades, 1);
assert.ok(bothTouched.summary.final.pnl < 0);
assert.ok(rows.some(row => row.events?.some(e => e.type === "TRADE_CLOSED" && e.reason === "STOP")),
  "Minute stop must beat an ambiguous target and execute without stale-quote rejection");
assert.equal(bothTouched.evidence.resultsByRegime["ADX10-15"].trades, 1);

const dir = mkdtempSync(join(tmpdir(), "novi-mean-test-")); const frozen = freezeSpot(dir, meanRules);
assert.equal(freezeSpot(dir).rules.version, 2); assert.throws(() => freezeSpot(dir, spotRules), /rules changed/);
writeFileSync(join(dir, "backtest-results.json"), JSON.stringify({ hash: frozen.hash, gate: { passed: false } }));
const fake = { instrument: async symbol => ({ ...instrument, symbol }), book: async symbol => ({ ...book(Date.now()), symbol }),
  candles: async (symbol, start, finish) => Array.from({ length: meanRules.historyMinutes }, (_, i) => flatBar(start + i * 60000)) };
await runSpotForward(dir, 21, true, fake);
const saved = lastRecord(join(dir, "forward.jsonl")); assert.equal(saved.state.account.position, null);
assert.ok(saved.events.some(e => e.type === "EVALUATION"));
console.log("PASS: Wilder RSI/ATR/ADX and BB reference values, completed frames, shock/200-bar filters, no lookahead, frozen economics/costs, fixed-cost sizing/reserves, partial fills, consumed-signal restart, Singapore limits/flows, original-low exits and evaluation output");
