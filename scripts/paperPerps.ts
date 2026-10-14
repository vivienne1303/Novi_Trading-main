import "dotenv/config";
import { appendFileSync, mkdirSync } from "node:fs";
import { PaperPerps, type Side } from "../src/perps.js";
import { fetchPrices } from "../src/priceFeed.js";
import { perpsProfiles, perpsSignal } from "../src/perpsProfiles.js";

process.env.LIVE_TRADING = "false";
process.env.PAPER_SOL_FALLBACK = "true";
const args = process.argv.slice(2);
const flags = new Set(["--long-now", "--short-now"]);
const values = new Set(["--mode", "--leverage", "--margin", "--entry"]);
const options: Record<string, string> = {};
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (flags.has(arg)) options[arg] = "true";
  else if (values.has(arg) && args[i + 1] && !args[i + 1].startsWith("--")) options[arg] = args[++i];
  else throw new Error(`Unknown or incomplete argument: ${arg}`);
}
const mode = options["--mode"] ?? "frequent";
const entry = options["--entry"] ?? (mode === "frequent" ? "trend" : "cross");
const leverage = Number(options["--leverage"] ?? 2);
const margin = Number(options["--margin"] ?? 100);
if (!["frequent", "classic", "micro", "macro", "dual"].includes(mode) || !["cross", "trend"].includes(entry) ||
    !Number.isFinite(leverage) || leverage < 1 || leverage > 5 ||
    !Number.isFinite(margin) || margin <= 0 ||
    (options["--long-now"] && options["--short-now"])) {
  throw new Error("Usage: npm run paper-perps -- [--mode frequent|classic|micro|macro|dual] [--leverage 1..5] [--margin USD] [--entry cross|trend] [--long-now | --short-now]");
}
const startingBalance = 1000;
const names = mode === "dual" ? ["micro", "macro"] : [mode];
const sleeves = names.map(name => ({
  profile: perpsProfiles[name], account: new PaperPerps(startingBalance / names.length),
  history: [] as number[], lastSample: 0, cooldownUntil: 0,
  immediate: (options["--long-now"] ? "long" : options["--short-now"] ? "short" : null) as Side | null,
}));
if (margin * (1 + leverage * sleeves[0].account.fee) > startingBalance / names.length) {
  throw new Error("Margin plus entry fee exceeds the paper balance per account.");
}
const mint = "So11111111111111111111111111111111111111112";
mkdirSync("paper-logs", { recursive: true });
const file = `paper-logs/perps-${Date.now()}.jsonl`;
let lastPrice: number | undefined;
function log(event: string) {
  const accounts = sleeves.map(s => ({ name: s.profile.name, cash: s.account.cash,
    equity: lastPrice === undefined ? s.account.cash : s.account.equity(lastPrice),
    netEquity: lastPrice === undefined ? s.account.cash : s.account.liquidationEquity(lastPrice),
    position: s.account.position }));
  const equity = accounts.reduce((sum, a) => sum + a.equity, 0);
  const netEquity = accounts.reduce((sum, a) => sum + a.netEquity, 0);
  const pnl = netEquity - startingBalance;
  const returnPct = pnl / startingBalance * 100;
  const record = { time: new Date().toISOString(), event, price: lastPrice, mode, leverage, margin,
    entry, netProfitTarget: 1, equity, netEquity, pnl, returnPct, accounts };
  appendFileSync(file, JSON.stringify(record) + "\n");
  console.log(`${record.time} ${event} | Equity $${equity.toFixed(2)} | Net if closed $${netEquity.toFixed(2)}` +
    ` | P&L $${pnl.toFixed(2)} (${returnPct.toFixed(3)}%) | ` +
    accounts.map(a => `${a.name}: ${a.position?.side ?? "flat"}`).join(" / ") +
    (lastPrice === undefined ? "" : ` | SOL $${lastPrice.toFixed(4)}`));
}
console.log(`PAPER PERPS ONLY: $1,000 total simulated, ${leverage}x leverage, $${margin} margin per account/trade.`);
console.log("Dual splits the balance equally between independent micro and macro accounts; each may hold one position.");
for (const s of sleeves) console.log(`${s.profile.name}: ${s.profile.fast}/${s.profile.slow} averages, ${s.profile.sampleMs / 1000}s samples, stop ${s.profile.stop * 100}%, target $1 net profit per trade, entry ${entry}.`);
console.log("Fee 0.06%/side, slippage 0.05%/side: approximately 0.22% round-trip price cost before funding.");
console.log("Leverage multiplies gains, losses and costs on margin; it does not remove the cost of small moves.");
console.log("Spot price proxy; assumed +0.01%/8h funding, approximate liquidation. Sampled quotes are not candles.");
console.log(`Logs: ${file}. Restart resets account; Ctrl+C stops without closing positions.`);
if (sleeves.some(s => s.immediate)) console.log("Manual demo entry requested in each account; not a strategy signal.");
log("START");
async function tick() {
  try {
    const quote = (await fetchPrices([mint])).find(p => p.mint === mint);
    if (!quote) throw new Error("No SOL quote");
    lastPrice = quote.price;
    const now = Date.now();
    for (const s of sleeves) {
      const { profile, account, history } = s;
      const sampled = now - s.lastSample >= profile.sampleMs;
      if (sampled) {
        history.push(lastPrice);
        if (history.length > profile.slow + 1) history.shift();
        s.lastSample = now;
      }
      if (account.position) {
        const exit = account.update(lastPrice, now, profile.stop, profile.target, 1);
        if (exit) s.cooldownUntil = now + profile.sampleMs;
        log(`${profile.name}: ${exit ?? "HOLD"}`);
        continue;
      }
      if (now < s.cooldownUntil) { log(`${profile.name}: COOLDOWN`); continue; }
      let side = s.immediate;
      s.immediate = null;
      if (!side && sampled) side = perpsSignal(history, profile, entry as "cross" | "trend");
      const neededCash = margin * (1 + leverage * account.fee);
      if (side && account.cash >= neededCash) {
        account.open(side, lastPrice, margin, leverage, now);
        log(`${profile.name}: OPEN ${side.toUpperCase()} ($${(margin * leverage).toFixed(2)} notional)`);
      } else {
        const required = profile.slow + (entry === "cross" ? 1 : 0);
        log(`${profile.name}: ${account.cash < neededCash ? "HALTED: insufficient margin" :
          history.length < required ? `WARMUP ${history.length}/${required}` : `WAIT: ${entry} signal`}`);
      }
    }
  } catch (err) {
    log(`SKIP: ${(err as Error).message}; last valuation may be stale`);
  } finally {
    setTimeout(tick, 15_000);
  }
}
await tick();
