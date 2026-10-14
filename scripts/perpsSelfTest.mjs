import assert from "node:assert/strict";
import { PaperPerps } from "../dist/perps.js";
import { perpsProfiles, perpsSignal } from "../dist/perpsProfiles.js";
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, `${a} != ${b}`);
for (const side of ["long", "short"]) {
  const a = new PaperPerps(1000, 0, 0.005, 0, 0);
  a.open(side, 100, 100, 2, 0);
  near(a.cash, 900);
  near(a.equity(side === "long" ? 110 : 90), 1020);
  a.close(side === "long" ? 110 : 90);
  near(a.cash, 1020);
}
const cost = new PaperPerps(1000, 0.001, 0.005, 0, 0);
cost.open("long", 100, 100, 2, 0);
cost.close(100);
near(cost.cash, 999.6);
const slip = new PaperPerps(1000, 0, 0.005, 0, 0.001);
slip.open("short", 100, 100, 2, 0);
slip.close(100);
assert.ok(slip.cash < 1000);
for (const side of ["long", "short"]) {
  const funding = new PaperPerps(1000, 0, 0.005, 0.001, 0);
  funding.open(side, 100, 100, 2, 0);
  funding.update(100, 28_800_000);
  near(funding.position.funding, side === "long" ? 0.2 : -0.2);
  funding.update(100, 28_800_000);
  near(funding.position.funding, side === "long" ? 0.2 : -0.2);
  const liquidation = new PaperPerps(1000, 0, 0.005, 0, 0);
  liquidation.open(side, 100, 100, 5, 0);
  assert.equal(liquidation.update(side === "long" ? 1 : 1000, 1), "LIQUIDATED");
  near(liquidation.cash, 900);
  assert.equal(liquidation.position, null);
  const stop = new PaperPerps(1000, 0, 0.005, 0, 0);
  stop.open(side, 100, 100, 2, 0);
  assert.equal(stop.update(side === "long" ? 97 : 103, 1), "STOP");
  near(stop.cash, 994);
  const target = new PaperPerps(1000, 0, 0.005, 0, 0);
  target.open(side, 100, 100, 2, 0);
  assert.equal(target.update(side === "long" ? 105 : 95, 1), "TARGET");
  near(target.cash, 1010);
}
const bad = new PaperPerps();
assert.throws(() => bad.open("long", 100, 100, 10, 0));
assert.throws(() => bad.open("long", NaN, 100, 2, 0));
assert.throws(() => bad.open("long", 100, 1000, 2, 0));
bad.open("long", 100, 100, 2, 0);
assert.throws(() => bad.open("short", 100, 100, 2, 0));
assert.throws(() => bad.update(100, -1));
for (const side of ["long", "short"]) {
  const a = new PaperPerps(1000, 0, 0.005, 0, 0);
  a.open(side, 100, 100, 5, 0);
  near(a.equity(side === "long" ? 100.6 : 99.4), 1003);
  assert.equal(a.update(side === "long" ? 100.7 : 99.3, 1,
    perpsProfiles.micro.stop, perpsProfiles.micro.target), "TARGET");
  const net = new PaperPerps();
  net.open(side, 100, 100, 5, 0);
  const expected = net.liquidationEquity(101);
  net.close(101);
  near(net.cash, expected);
}
const rising = Array.from({ length: 21 }, (_, i) => 100 + i);
assert.equal(perpsSignal(rising, perpsProfiles.micro, "cross"), null,
  "An existing trend must not be mistaken for a fresh crossover");
assert.equal(perpsSignal(rising, perpsProfiles.micro, "trend"), "long");
assert.equal(perpsSignal([...rising].reverse(), perpsProfiles.macro, "trend"), "short");
assert.equal(perpsSignal(rising.slice(0, 19), perpsProfiles.micro, "trend"), null);
assert.equal(perpsSignal(Array(21).fill(100), perpsProfiles.micro, "trend"), null);
const higher = new PaperPerps(), lower = new PaperPerps();
higher.open("long", 100, 100, 5, 0);
lower.open("long", 100, 100, 2, 0);
near(1000 - higher.liquidationEquity(100), (1000 - lower.liquidationEquity(100)) * 2.5);
console.log("PASS: long/short P&L, leverage, fees, slippage, funding, isolated liquidation, exits and invalid entries");
console.log("PASS: micro exits, leveraged small moves, net close valuation, proportional costs and trend entry");
// Replay an unseen synthetic steady trend: compare actual completed paper trades,
// including modeled fees/slippage, rather than merely counting entry signals.
function replay(profile, entry) {
  const account = new PaperPerps();
  const history = [];
  let exits = 0, cooldownUntil = 0;
  for (let i = 0; i < 120; i++) {
    const price = 100 * 1.001 ** i, now = i * 15_000;
    history.push(price);
    if (history.length > profile.slow + 1) history.shift();
    if (account.position) {
      if (account.update(price, now, profile.stop, profile.target)) {
        exits++; cooldownUntil = now + profile.sampleMs;
      }
      continue;
    }
    if (now < cooldownUntil) continue;
    const side = perpsSignal(history, profile, entry);
    if (side) account.open(side, price, 100, 2, now);
  }
  return exits;
}
assert.equal(perpsSignal(rising.slice(0, 9), perpsProfiles.frequent, "trend"), null);
assert.equal(perpsSignal(rising.slice(0, 10), perpsProfiles.frequent, "trend"), "long");
assert.equal(perpsSignal(rising.slice(0, 10).reverse(), perpsProfiles.frequent, "trend"), "short");
assert.equal(perpsSignal(Array(10).fill(100), perpsProfiles.frequent, "trend"), null);
const frequentExits = replay(perpsProfiles.frequent, "trend");
const classicExits = replay(perpsProfiles.classic, "cross");
assert.ok(frequentExits >= 5 && frequentExits > classicExits);
console.log(`PASS: synthetic trend completed trades: frequent=${frequentExits}, classic=${classicExits}; not a profitability backtest`);
for (const side of ["long", "short"]) {
  const account = new PaperPerps();
  account.open(side, 100, 100, 2, 0);
  // A 0.6% gross move passes the former percentage target, but nets under $1.
  assert.equal(account.update(side === "long" ? 100.6 : 99.4, 15_000, 0.003, 0.006, 1), null);
  assert.equal(account.update(side === "long" ? 100.8 : 99.2, 30_000, 0.003, 0.006, 1), "TARGET");
  assert.ok(account.cash >= 1001);
  const funded = new PaperPerps(1000, 0.0006, 0.005, 0.02);
  funded.open(side, 100, 100, 2, 0);
  funded.update(side === "long" ? 100.8 : 99.2, 28_800_000, 0.003, 0.006, 1);
  assert.equal(funded.position === null, side === "short", "Funding must affect net take-profit");
  const stopped = new PaperPerps();
  stopped.open(side, 100, 100, 2, 0);
  assert.equal(stopped.update(side === "long" ? 99 : 101, 15_000, 0.003, 0.006, 1), "STOP");
}
console.log("PASS: $1 net target includes both fees, slippage and accrued funding; stop retained");
