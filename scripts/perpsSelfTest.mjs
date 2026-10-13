import assert from "node:assert/strict";
import { PaperPerps } from "../dist/perps.js";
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
console.log("PASS: long/short P&L, leverage, fees, slippage, funding, isolated liquidation, exits and invalid entries");
