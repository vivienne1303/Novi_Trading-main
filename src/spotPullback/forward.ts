import { appendFileSync, closeSync, existsSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SpotAccount, type SpotState } from "./account.js";
import { SpotPublic } from "./provider.js";
import { findSetup, planTrade, selectBest } from "./strategy.js";
import { append, freezeSpot, lastRecord } from "./storage.js";
import { decisionInterval, type Candle, type Instrument, type Plan } from "./config.js";
import { evaluation, formatEvaluation, meanFrames, type Evaluation, type MeanSignal } from "./meanReversion.js";
import { writeReport } from "../multiPerps/report.js";

interface SavedSpot { account: SpotState; lastMinute: number; start: number; end: number }
export async function runSpotForward(dir: string, days = 21, once = false, provider = new SpotPublic()) {
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new Error("Days must be 1–90");
  const { rules, hash } = freezeSpot(dir);
  const testFile = join(dir, "backtest-results.json");
  if (!existsSync(testFile) || JSON.parse(readFileSync(testFile, "utf8")).hash !== hash) throw new Error("Run spot-backtest for this frozen session first");
  const screening = JSON.parse(readFileSync(testFile, "utf8")).gate;
  const lock = join(dir, "forward.lock"), stopFile = join(dir, "stop.request");
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, "utf8"));
    try { process.kill(pid, 0); throw new Error(`Spot paper session already running: PID ${pid}`); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e; }
    unlinkSync(lock);
  }
  const fd = openSync(lock, "wx"); writeFileSync(fd, String(process.pid)); closeSync(fd);
  const journal = join(dir, "forward.jsonl");
  let stopping = false; const stop = () => { stopping = true; };
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
  try {
    if (existsSync(stopFile)) unlinkSync(stopFile);
    const saved = lastRecord(journal);
    if (saved && saved.hash !== hash) throw new Error("Spot journal hash mismatch");
    if (existsSync(journal)) appendFileSync(journal, "\n");
    const start = saved?.state.start ?? Date.now();
    let state: SavedSpot = saved?.state ?? { account: new SpotAccount(rules).state, lastMinute: 0, start, end: start + days * 86400000 };
    if (!saved) append(journal, { hash, state, snapshot: { ...new SpotAccount(rules).snapshot(start), stale: false }, events: [{ type: "START" }] });
    const specifications = await Promise.all(rules.symbols.map(s => provider.instrument(s)));
    const instruments: Record<string, Instrument> = Object.fromEntries(specifications.map(i => [i.symbol, i]));
    writeFileSync(join(dir, "forward-instruments.json"), JSON.stringify(instruments, null, 2));
    console.log(`PAPER SPOT ONLY: ${rules.symbols.join(", ")}, no leverage, one position; $${rules.balance} simulated USDT.`);
    console.log(`Fee ${rules.fee * 100}%/side (${rules.feeSource}); extra slippage ${rules.slippage * 100}%/side.`);
    console.log(`Screening gate ${screening.passed ? "PASS" : "FAIL"}; forward paper research only. No live-order implementation.`);
    console.log(`Frozen ${hash}; ends ${new Date(state.end).toISOString()}. Resume retains the deadline and order IDs.`);
    if (rules.meanReversion) {
      const audit = { mode: "paper spot, no leverage or shorts", supportedMarkets: specifications,
        source: provider.base ?? "injected test provider", actualAccountFees: "unavailable; explicit paper assumption",
        realBalancesOrdersFills: "not connected; simulated ledger only", venueNativeProtection: false,
        localPaperProtection: true, continuousMonitoring: "initializing; first observation not yet committed",
        rules, hash, verifiedAt: new Date().toISOString() };
      writeFileSync(join(dir, "capabilities.json"), JSON.stringify(audit, null, 2));
      console.log("Mean reversion: completed 5m BB20±2σ / Wilder RSI14, completed 15m ADX14<20; paper fees assumed, local protection only.");
      console.log("Capability audit: public spot instruments verified; authenticated fees/balances/orders and native protective orders unavailable. See capabilities.json.");
    }
    let histories: Record<string, Candle[]> = {}, lastReportHour = -1, lastCommit = 0;
    let nativeFrames: Record<string, { signal: Candle[]; regime: Candle[] }> = {};
    while (!stopping) {
      if (existsSync(stopFile)) break;
      try {
        const account = new SpotAccount(rules, structuredClone(state.account));
        const fetched = await Promise.allSettled(rules.symbols.map(symbol => provider.book(symbol)));
        const now = Date.now(), books = fetched.flatMap(r => r.status === "fulfilled" ? [r.value] : []);
        account.observe(books, now);
        let errors = fetched.filter(r => r.status === "rejected");
        if (errors.length) account.event("DATA_REJECTION", { failures: errors.map(e => (e as PromiseRejectedResult).reason.message) });
        // Existing stops/timeouts take priority over slower historical-candle loading.
        if (account.state.position) {
          const symbol = account.state.position.symbol;
          account.manage(now); account.fillExit(account.state.books[symbol], instruments[symbol], now);
        }
        const minute = Math.floor(now / decisionInterval(rules)) * decisionInterval(rules);
        const isNewMinute = minute > state.lastMinute;
        let lastMinute = state.lastMinute;
        if (isNewMinute) {
          nativeFrames = {};
          if (rules.meanReversion && typeof provider.frameCandles === "function") {
            const c = rules.meanReversion, slowEnd = Math.floor(minute / (c.regimeMinutes * 60000)) * c.regimeMinutes * 60000;
            const fetchedFrames = await Promise.allSettled(rules.symbols.map(async symbol => {
              const [signal, regime] = await Promise.all([
                provider.frameCandles(symbol, minute - c.minimumCandles * c.signalMinutes * 60000, minute, c.signalMinutes, 1),
                provider.frameCandles(symbol, slowEnd - c.minimumCandles * c.regimeMinutes * 60000, slowEnd, c.regimeMinutes, 1),
              ]);
              const contiguous = (bars: Candle[], end: number, minutes: number) => bars.length === c.minimumCandles &&
                bars.every((b, i) => b.time === end - (c.minimumCandles - i) * minutes * 60000);
              if (!contiguous(signal, minute, c.signalMinutes) || !contiguous(regime, slowEnd, c.regimeMinutes)) throw new Error("need 200 contiguous completed candles in both native timeframes");
              return { signal, regime };
            }));
            histories = {};
            fetchedFrames.forEach((r, i) => {
              const symbol = rules.symbols[i];
              if (r.status === "fulfilled") nativeFrames[symbol] = r.value;
              else account.event("DATA_REJECTION", { symbol, reason: r.reason.message });
            });
          } else {
            const fetchedBars = await Promise.allSettled(rules.symbols.map(symbol => provider.candles(symbol,
              minute - rules.historyMinutes * 60000, minute, 1)));
            histories = {};
            fetchedBars.forEach((r, i) => {
              const symbol = rules.symbols[i];
              if (r.status === "fulfilled" && r.value.length === rules.historyMinutes &&
                r.value.every((b, j) => b.time === minute - (rules.historyMinutes - j) * 60000)) histories[symbol] = r.value;
              else account.event("DATA_REJECTION", { symbol, reason: "incomplete completed-candle history" });
            });
          }
          lastMinute = minute;
          if (rules.meanReversion) {
            const refreshed = await Promise.allSettled(rules.symbols.map(s => provider.book(s)));
            errors = refreshed.filter(r => r.status === "rejected");
            for (const r of refreshed) if (r.status === "fulfilled" && account.fresh(r.value, Date.now())) account.state.books[r.value.symbol] = r.value;
          }
        }
        const commitTime = Date.now();
        account.risk(commitTime);
        const webPaused = existsSync(join(dir, "web-pause.request"));
        if (webPaused && account.state.pending) account.cancelEntry("dashboard pause: no new paper entries");
        // Manage existing exposure even if another market or its candles are unavailable.
        const held = account.state.position;
        if (held) {
          if (commitTime >= state.end) account.requestExit("SESSION_END", commitTime);
          else account.manage(commitTime, isNewMinute ? histories[held.symbol] : undefined,
            isNewMinute ? nativeFrames[held.symbol]?.signal : undefined);
          account.fillExit(account.state.books[held.symbol], instruments[held.symbol], commitTime);
        }
        if (account.state.pending) {
          if (commitTime >= state.end || errors.length) account.cancelEntry("session end or unavailable market data");
          else {
            const symbol = account.state.pending.plan.symbol;
            account.fillEntry(account.state.books[symbol], instruments[symbol], commitTime);
          }
        }
        if (isNewMinute && commitTime < state.end && !webPaused) {
          if (rules.meanReversion) {
            const plans: Plan[] = [], evaluations: Record<string, Evaluation> = {};
            for (const symbol of rules.symbols) {
              const frames = nativeFrames[symbol];
              const found = frames ? meanFrames(symbol, frames.signal, frames.regime, rules) : findSetup(symbol, histories[symbol] ?? [], [], rules) as MeanSignal;
              const book = account.state.books[symbol];
              const checked = found.setup && account.fresh(book, commitTime) ? planTrade(found.setup, book, rules) : undefined;
              let plan = checked?.plan ?? checked?.candidate, size: number | null = null;
              let reason = checked?.reason ?? found.reason;
              if (checked?.plan && account.canEnter(commitTime) && !errors.length && commitTime - minute < decisionInterval(rules)) {
                const sized = account.proposal(checked.plan, instruments[symbol]); reason = sized.reason;
                if (sized.plan) { plans.push(sized.plan); plan = sized.plan; size = sized.value!; }
              }
              const heldPosition = account.state.position;
              const paused = account.snapshot(commitTime).halted || account.state.stage === "COOLDOWN";
              const action = heldPosition?.symbol === symbol ? account.state.exitPending ? "PAPER_EXIT" : "HOLD" : paused ? "PAUSED" : "WAIT";
              if (heldPosition && heldPosition.symbol !== symbol) reason = "one-position limit; another asset is held";
              else if (!account.canEnter(commitTime) && !heldPosition) reason = "account pause, cooldown or existing pending order";
              else if (errors.length || !account.fresh(book, commitTime) || commitTime - minute >= decisionInterval(rules)) reason = "missing/stale executable data or a newer completed candle is now available";
              const activePlan = heldPosition?.symbol === symbol ? heldPosition.plan : plan;
              evaluations[symbol] = evaluation(action, symbol, found, activePlan,
                heldPosition?.symbol === symbol ? heldPosition.quantity * heldPosition.entry : size, reason);
              if (found.setup) account.event("SIGNAL", { symbol, setup: found.setup });
            }
            const chosen = selectBest(plans);
            if (chosen && account.submit(chosen, instruments[chosen.symbol], commitTime)) {
              evaluations[chosen.symbol].action = "PAPER_BUY";
              evaluations[chosen.symbol].reason = "paper entry queued at a fixed ceiling; not filled yet";
            }
            for (const symbol of rules.symbols) {
              if (chosen && symbol !== chosen.symbol && plans.some(p => p.symbol === symbol)) evaluations[symbol].reason = "lower net reward-to-risk / higher cost than selected setup";
              (account.state.consumedSignals ??= {})[symbol] = minute;
              account.event("EVALUATION", evaluations[symbol]); console.log(formatEvaluation(evaluations[symbol]));
            }
          } else if (!errors.length && rules.symbols.every(s => histories[s]) && account.canEnter(commitTime) && commitTime - minute <= rules.entryTimeoutMs) {
            const plans = [];
            for (const symbol of rules.symbols) {
              const found = findSetup(symbol, histories[symbol], histories.BTCUSDT, rules);
              if (found.setup) account.event("SIGNAL", { symbol, setup: found.setup });
              const checked = found.setup ? planTrade(found.setup, account.state.books[symbol], rules) : undefined;
              if (checked?.plan) { plans.push(checked.plan); account.event("QUALIFY", { symbol, plan: checked.plan }); }
              else account.event("REJECT", { symbol, reason: checked?.reason ?? found.reason });
            }
            const chosen = selectBest(plans);
            for (const plan of plans) if (plan !== chosen) account.event("REJECT", { symbol: plan.symbol, reason: "lower score than strongest qualifying setup" });
            if (chosen) account.submit(chosen, instruments[chosen.symbol], commitTime);
          } else account.event("SCAN_SKIP", { reason: "account limit, stale setup, missing history or unavailable book" });
        }
        const snapshot = account.snapshot(commitTime);
        if (rules.meanReversion && !isNewMinute) {
          for (const event of [...account.events] as { type: string; symbol?: string; plan?: Plan; quantity?: number; reason?: string }[]) {
            if (["ENTRY_FILL", "EXIT_FILL"].includes(event.type) && event.symbol) {
              const plan = event.plan ?? held?.plan;
              const output = evaluation(event.type === "ENTRY_FILL" ? "PAPER_BUY" : "PAPER_EXIT", event.symbol,
                undefined, plan, plan && event.quantity ? plan.entry * event.quantity : null,
                `confirmed simulated ${event.type.toLowerCase()}; ${event.reason ?? "local protection installed"}`);
              account.event("EVALUATION", output); console.log(formatEvaluation(output));
            }
          }
        }
        state = { ...state, account: account.state, lastMinute };
        if (account.events.length || commitTime - lastCommit >= 5000 || once) {
          append(journal, { hash, state, snapshot, events: account.events }); lastCommit = commitTime;
          if (rules.meanReversion) {
            const path = join(dir, "capabilities.json"), audit = JSON.parse(readFileSync(path, "utf8"));
            audit.continuousMonitoring = "paper process committed an observation; check lock/PID and latest timestamp for current liveness";
            audit.lastObservedAt = new Date(commitTime).toISOString();
            audit.publicBooksAvailable = rules.symbols.filter(s => account.fresh(account.state.books[s], commitTime));
            audit.completedHistoryAvailable = Object.keys(nativeFrames).length ? Object.keys(nativeFrames) : Object.keys(histories); audit.pid = process.pid;
            writeFileSync(path, JSON.stringify(audit, null, 2));
          }
          console.log(`${new Date(commitTime).toISOString()} ${account.state.stage} | Net equity ${snapshot.equity.toFixed(2)} USDT | P&L ${snapshot.pnl.toFixed(2)} (${snapshot.returnPct.toFixed(3)}%) | fees ${snapshot.fees.toFixed(4)} | ${account.events.map(e => (e as { type: string }).type).join(", ")}`);
        }
        const hour = Math.floor(commitTime / 3600000);
        if (hour !== lastReportHour || once) {
          await writeReport(journal, join(dir, "forward-hourly"), 20000, Math.min(Date.now(), state.end)); lastReportHour = hour;
          writeFileSync(join(dir, "forward-screening.json"), JSON.stringify({ historical: screening, forward: account.evidence() }, null, 2));
        }
        if (once || (commitTime >= state.end && !account.state.position && !account.state.pending)) break;
      } catch (e) {
        console.error(`PAPER SKIP: ${(e as Error).message}; no uncommitted fill persisted; incomplete hours are flagged.`);
        if (once) throw e;
      }
      for (let elapsed = 0; elapsed < rules.pollMs && !stopping; elapsed += 250) await new Promise(r => setTimeout(r, 250));
    }
    if (existsSync(journal)) await writeReport(journal, join(dir, "forward-hourly"), 20000, Math.min(Date.now(), state.end));
  } finally { process.off("SIGINT", stop); process.off("SIGTERM", stop); unlinkSync(lock); }
}
