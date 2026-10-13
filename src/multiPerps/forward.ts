import { appendFileSync, closeSync, existsSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SharedPerps, type AccountState } from "./account.js";
import { evaluateEntry, historyRequired, type EntryPlan } from "./config.js";
import { BybitPublic } from "./provider.js";
import { append, freeze, lastRecord } from "./storage.js";
import { writeReport } from "./report.js";

interface ForwardState {
  account: AccountState; lastBar: Record<string, number>; start: number; end: number;
}
export async function runForward(dir: string, days = 21, once = false, provider = new BybitPublic()) {
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new Error("Days must be an integer from 1 to 90");
  const { rules, hash } = freeze(dir);
  const resultsPath = join(dir, "holdout-results.json");
  if (!existsSync(resultsPath) || JSON.parse(readFileSync(resultsPath, "utf8")).hash !== hash) {
    throw new Error("Run perps-holdout for this frozen session before forward testing");
  }
  const lock = join(dir, "forward.lock");
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, "utf8"));
    try { process.kill(pid, 0); throw new Error(`Forward test already running as PID ${pid}`); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e; }
    unlinkSync(lock);
  }
  const fd = openSync(lock, "wx"); writeFileSync(fd, String(process.pid)); closeSync(fd);
  const journal = join(dir, "forward.jsonl");
  let stopping = false;
  const stop = () => { stopping = true; };
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
  try {
    const saved = lastRecord(journal);
    if (saved && saved.hash !== hash) throw new Error("Forward journal rules mismatch");
    // Separate any incomplete final record before appending new committed rows.
    if (existsSync(journal)) appendFileSync(journal, "\n");
    const start = saved?.state?.start ?? Date.now();
    let state: ForwardState = saved?.state ?? {
      account: new SharedPerps(rules).state, lastBar: {}, start, end: start + days * 86400000,
    };
    if (!saved) append(journal, { hash, state,
      snapshot: { ...new SharedPerps(rules, state.account).snapshot(start), stale: false }, events: ["START: cash only"] });
    console.log(`PAPER ONLY: ${rules.symbols.join(", ")}; one $${rules.balance} USDT account; ${rules.leverage}x.`);
    console.log(`Shared caps: ${rules.maxGrossNotionalPct * 100}% gross notional, ${rules.maxMarginPct * 100}% margin, ${rules.maxDailyLossPct * 100}% daily loss, ${rules.maxDrawdownPct * 100}% peak drawdown.`);
    console.log(`Frozen rules ${hash}; session ends ${new Date(state.end).toISOString()}. Resume uses the saved deadline.`);
    console.log("Fees/slippage and maintenance are estimates; funding rates and perpetual prices are exchange data.");
    console.log(`Strategy: ${rules.strategy?.kind ?? "SMA crossover"}; completed ${rules.intervalMinutes}-minute candles.`);
    let lastReportHour = -1;
    while (!stopping) {
      try {
        // All fetches and mutations must succeed before committing the next state.
        const account = new SharedPerps(rules, structuredClone(state.account));
        const quotes = await provider.quotes(rules.symbols);
        const now = Date.now();
        if (quotes.some(q => Math.abs(now - q.time) > rules.staleMs)) throw new Error("Exchange clock/quotes stale");
        const funding = [];
        for (const p of Object.values(account.state.positions)) {
          const events = await provider.funding(p.symbol, Math.max(p.openedAt, p.fundingThrough) + 1, quotes[0].time);
          if (p.nextFundingTime !== undefined && p.nextFundingTime <= quotes[0].time &&
            !events.some(e => e.time >= p.nextFundingTime!)) throw new Error(`Awaiting settled funding history ${p.symbol}; no exit or entry committed`);
          funding.push(...events);
        }
        const barEnd = Math.floor(quotes[0].time / (rules.intervalMinutes * 60000)) * rules.intervalMinutes * 60000;
        const decisions: Record<string, EntryPlan | null> = {};
        const nextBars = { ...state.lastBar };
        if (now < state.end) for (const symbol of rules.symbols) {
          if ((state.lastBar[symbol] ?? 0) >= barEnd) continue;
          const required = historyRequired(rules);
          const bars = await provider.bars(symbol, barEnd - required * rules.intervalMinutes * 60000,
            barEnd, rules.intervalMinutes);
          if (bars.length !== required || bars.some((b, i) => i > 0 && b.time - bars[i - 1].time !== rules.intervalMinutes * 60000)) {
            throw new Error(`Incomplete completed candles ${symbol}`);
          }
          // Only act shortly after a completed bar, never replay signals from an outage.
          decisions[symbol] = quotes[0].time - barEnd <= rules.staleMs ? evaluateEntry(bars, rules) : null;
          nextBars[symbol] = barEnd;
        }
        const commitTime = Date.now();
        account.update(quotes, funding, commitTime);
        if (commitTime >= state.end) {
          for (const symbol of rules.symbols) account.close(symbol, commitTime, "FORWARD_END");
        } else for (const symbol of rules.symbols) if (decisions[symbol]) account.open(symbol, decisions[symbol]!.side, commitTime, decisions[symbol]!);
        const snapshot = account.snapshot(commitTime);
        state = { ...state, account: account.state, lastBar: nextBars };
        append(journal, { hash, state, snapshot, events: account.events });
        console.log(`${new Date(commitTime).toISOString()} net equity $${snapshot.equity.toFixed(2)} | P&L $${snapshot.pnl.toFixed(2)} (${snapshot.returnPct.toFixed(3)}%) | fees $${snapshot.fees.toFixed(2)} | funding paid $${snapshot.funding.toFixed(4)} | DD ${snapshot.maxDrawdownPct.toFixed(2)}% | ${snapshot.positions} positions ${account.events.join("; ")}`);
        const hour = Math.floor(commitTime / 3600000);
        if (hour !== lastReportHour || once || commitTime >= state.end) {
          await writeReport(journal, join(dir, "forward-hourly"), rules.pollMs * 3, Math.min(Date.now(), state.end));
          lastReportHour = hour;
        }
        if (once || commitTime >= state.end) break;
      } catch (e) {
        console.error(`SKIP: ${(e as Error).message}; no market/account state committed; outage hours are incomplete.`);
        if (once) throw e;
      }
      // Short sleeps allow Ctrl+C to stop promptly.
      for (let elapsed = 0; elapsed < rules.pollMs && !stopping; elapsed += 250) await new Promise(r => setTimeout(r, 250));
    }
    if (existsSync(journal)) await writeReport(journal, join(dir, "forward-hourly"), rules.pollMs * 3, Math.min(Date.now(), state.end));
  } finally {
    process.off("SIGINT", stop); process.off("SIGTERM", stop); unlinkSync(lock);
  }
}
