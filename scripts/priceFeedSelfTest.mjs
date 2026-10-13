// Run after npm run build: node scripts/priceFeedSelfTest.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fetchPrices } from "../dist/priceFeed.js";

const mint = "So11111111111111111111111111111111111111112";
let mode = "retry";
let jupiterCalls = 0;
let backupCalls = 0;
const server = createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");
  if (req.url.startsWith("/jupiter")) {
    jupiterCalls++;
    if (mode === "retry" && jupiterCalls > 1) return res.end(JSON.stringify({ [mint]: { usdPrice: 123 } }));
    if (mode === "invalid") return res.end(JSON.stringify({ [mint]: { usdPrice: -1 } }));
    res.writeHead(503);
    return res.end("{}");
  }
  backupCalls++;
  res.end(JSON.stringify({ price: mode === "both-fail" ? "bad" : "124" }));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
process.env.JUPITER_PRICE_URL = `${base}/jupiter`;
process.env.BINANCE_API_BASE = base;
process.env.PAPER_SOL_FALLBACK = "true";
process.env.LIVE_TRADING = "false";
delete process.env.JUPITER_API_KEY;
try {
  assert.equal((await fetchPrices([mint]))[0].price, 123);
  assert.equal(jupiterCalls, 2);
  assert.equal(backupCalls, 0);
  mode = "down";
  assert.equal((await fetchPrices([mint]))[0].price, 124);
  mode = "invalid";
  assert.equal((await fetchPrices([mint]))[0].price, 124);
  mode = "both-fail";
  await assert.rejects(fetchPrices([mint]), /Invalid Binance SOL quote/);
  mode = "down";
  const before = backupCalls;
  process.env.LIVE_TRADING = "true";
  await assert.rejects(fetchPrices([mint]), /No valid fresh prices/);
  assert.equal(backupCalls, before, "Live trading must not use the paper fallback");
  console.log("PASS: retry, fallback, invalid quotes, both sources failing, live-mode isolation");
} finally {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
