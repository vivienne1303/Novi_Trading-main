import "dotenv/config";
import { appendFileSync, mkdirSync } from "node:fs";
import { PaperPerps, type Side } from "../src/perps.js";
import { fetchPrices } from "../src/priceFeed.js";
import { sma } from "../src/indicators.js";

// No execution engine, wallet or chatbot integration is imported.
process.env.LIVE_TRADING = "false";
process.env.PAPER_SOL_FALLBACK = "true";
const args = process.argv.slice(2);
if (args.some((a) => !["--long-now", "--short-now"].includes(a)) ||
  (args.includes("--long-now") && args.includes("--short-now"))) {
  throw new Error("Usage: npm run paper-perps -- [--long-now | --short-now]");
}
let immediate: Side | null = args.includes("--long-now") ? "long" : args.includes("--short-now") ? "short" : null;
const account = new PaperPerps();
const history: number[] = [];
const mint = "So11111111111111111111111111111111111111112";
mkdirSync("paper-logs", { recursive: true });
const file = `paper-logs/perps-${Date.now()}.jsonl`;
function log(event: string, price?: number) {
  const record = { time: new Date().toISOString(), event, price, cash: account.cash,
    equity: price ? account.equity(price) : account.cash, position: account.position };
  appendFileSync(file, JSON.stringify(record) + "\n");
  console.log(`${record.time} ${event} | Cash $${record.cash.toFixed(2)}` +
    ` | Equity $${record.equity.toFixed(2)} | ${account.position?.side ?? "flat"}` +
    (price ? ` | SOL proxy $${price.toFixed(4)}` : ""));
}
console.log("PAPER PERPS ONLY: $1,000 simulated, 2x leverage, $100 isolated margin per trade.");
console.log("Stop 2%, target 4% price move; fee 0.06%/side, slippage 0.05%/side.");
console.log("Assumed funding +0.01%/8h (long pays short); approximate liquidation, spot price proxy.");
console.log(`Logs: ${file}. Restart resets account. Ctrl+C stops monitoring without a simulated close.`);
if (immediate) console.log("Manual demo entry requested; this is not a strategy signal.");
log("START");
async function tick() {
  try {
    const quote = (await fetchPrices([mint])).find((p) => p.mint === mint);
    if (!quote) throw new Error("No SOL quote");
    const price = quote.price;
    const now = Date.now();
    history.push(price);
    if (history.length > 51) history.shift();
    if (account.position) {
      const exit = account.update(price, now);
      log(exit ?? "HOLD", price);
    } else {
      let side = immediate;
      immediate = null;
      const prev = history.slice(0, -1);
      const fast = sma(history, 5), slow = sma(history, 20);
      const prevFast = sma(prev, 5), prevSlow = sma(prev, 20);
      if (!side && fast !== null && slow !== null && prevFast !== null && prevSlow !== null) {
        if (prevFast <= prevSlow && fast > slow) side = "long";
        if (prevFast >= prevSlow && fast < slow) side = "short";
      }
      if (side && account.cash >= 100.12) {
        account.open(side, price, 100, 2, now);
        log(`OPEN ${side.toUpperCase()}`, price);
      } else {
        log(account.cash < 100.12 ? "HALTED: insufficient margin" : `WAIT: ${history.length}/21 minimum samples; needs crossover`, price);
      }
    }
  } catch (err) {
    log(`SKIP: ${(err as Error).message}`);
  } finally {
    setTimeout(tick, 15_000);
  }
}
await tick();
