import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SpotAccount } from "./account.js";
import { findSetup, planTrade, selectBest } from "./strategy.js";
import { SpotPublic } from "./provider.js";
import { append, freezeSpot } from "./storage.js";
import { spotHash, decisionInterval, type Book, type Candle, type Instrument, type SpotRules } from "./config.js";
import { evaluation, meanCache, type MeanSignal } from "./meanReversion.js";
import { HourlyReport, writeReport } from "../multiPerps/report.js";

export function simulateSpot(rules: SpotRules, data: Record<string, Candle[]>, instruments: Record<string, Instrument>,
  start: number, end: number, record?: (row: object) => void,
  prepared?: Record<string, Map<number, MeanSignal>>) {
  const account = new SpotAccount(rules), counters: Record<string, number> = {}, report = new HourlyReport(60001);
  const maps = Object.fromEntries(Object.entries(data).map(([s, rows]) => [s, new Map(rows.map(b => [b.time, b]))]));
  const histories = Object.fromEntries(Object.keys(data).map(s => [s, [] as Candle[]]));
  const signals = rules.meanReversion ? prepared ?? meanCache(data, rules, start, end) : undefined;
  for (let time = start - rules.historyMinutes * 60000; time < end; time += 60000) {
    const books: Book[] = rules.symbols.map(symbol => {
      const b = maps[symbol].get(time);
      if (!b) throw new Error(`Missing spot minute ${symbol} ${time}`);
      return { symbol, time, bid: b.open * (1 - rules.historicalSpread / 2), ask: b.open * (1 + rules.historicalSpread / 2),
        bidQty: b.volume, askQty: b.volume };
    });
    if (time >= start) {
      account.observe(books, time);
      if (time === start) { const snapshot = account.snapshot(time); report.add(snapshot); record?.({ snapshot, events: [{ type: "START" }] }); }
      const p = account.state.position;
      if (p) {
        account.manage(time, time % decisionInterval(rules) === 0 ? histories[p.symbol] : undefined);
        if (account.state.exitPending) account.fillExit(account.state.books[p.symbol], instruments[p.symbol], time + rules.latencyMs,
          maps[p.symbol].get(time)!.volume * rules.historicalVolumeParticipation);
      }
      if (account.canEnter(time) && time % decisionInterval(rules) === 0) {
        const plans = [];
        for (const symbol of rules.symbols) {
          const found = signals?.[symbol].get(time) ?? findSetup(symbol, histories[symbol], histories.BTCUSDT, rules);
          let reason = found.reason;
          let diagnostic;
          if (found.setup) {
            const planned = planTrade(found.setup, account.state.books[symbol], rules);
            reason = planned.reason; diagnostic = planned.plan ?? planned.candidate;
            if (planned.plan) {
              const sized = rules.meanReversion ? account.proposal(planned.plan, instruments[symbol]) : undefined;
              if (!sized || sized.plan) plans.push(sized?.plan ?? planned.plan);
              else reason = sized.reason;
            }
          }
          counters[`${symbol}: ${reason}`] = (counters[`${symbol}: ${reason}`] ?? 0) + 1;
          if (found.setup) account.event("SIGNAL", { symbol, setup: found.setup });
          account.event(found.setup && plans.some(p => p.symbol === symbol) ? "QUALIFY" : "REJECT", { symbol, reason });
          if (rules.meanReversion) account.event("EVALUATION", evaluation("WAIT", symbol, found as MeanSignal,
            diagnostic, null, reason));
        }
        const chosen = selectBest(plans);
        for (const plan of plans) if (plan !== chosen) account.event("REJECT", { symbol: plan.symbol, reason: "lower score than strongest qualifying setup" });
        if (chosen && account.submit(chosen, instruments[chosen.symbol], time)) {
          // First post-signal minute open approximates latency; finite volume can produce a partial fill or no fill.
          account.fillEntry(account.state.books[chosen.symbol], instruments[chosen.symbol], time + rules.latencyMs,
            maps[chosen.symbol].get(time)!.volume * rules.historicalVolumeParticipation);
          if (account.state.pending) account.fillEntry(undefined, instruments[chosen.symbol], time + rules.entryTimeoutMs);
        }
      }
      const open = account.state.position;
      if (open && !account.state.exitPending) {
        const b = maps[open.symbol].get(time)!;
        // OHLC has no within-minute ordering. Stop wins if both stop and target are touched.
        const stop = b.low * (1 - rules.historicalSpread / 2) <= open.plan.stop;
        const target = b.high * (1 - rules.historicalSpread / 2) >= open.plan.target;
        if (stop || target) {
          account.requestExit(stop ? "STOP" : "TARGET", time + 30000);
          const raw = stop ? Math.min(b.open * (1 - rules.historicalSpread / 2), open.plan.stop) : open.plan.target;
          const simulatedQuote = { ...account.state.books[open.symbol], time: time + 30000 + rules.latencyMs, bid: raw, ask: raw * (1 + rules.historicalSpread) };
          account.fillExit(simulatedQuote, instruments[open.symbol], time + 30000 + rules.latencyMs,
            b.volume * rules.historicalVolumeParticipation, raw);
        }
      }
      const closeTime = time + 59999;
      const events = account.events;
      account.observe(books.map(q => ({ ...q, time: closeTime,
        bid: maps[q.symbol].get(time)!.close * (1 - rules.historicalSpread / 2),
        ask: maps[q.symbol].get(time)!.close * (1 + rules.historicalSpread / 2) })), closeTime);
      const snapshot = account.snapshot(closeTime); report.add(snapshot); record?.({ snapshot, events: [...events, ...account.events] });
    }
    for (const symbol of Object.keys(data)) {
      const bar = maps[symbol].get(time);
      if (!bar) throw new Error(`Missing trend history ${symbol} ${time}`);
      histories[symbol].push(bar); if (histories[symbol].length > rules.historyMinutes) histories[symbol].shift();
    }
  }
  if (account.state.pending) account.cancelEntry("historical period ended");
  if (account.state.position) {
    const symbol = account.state.position.symbol, q = account.state.books[symbol];
    account.requestExit("BACKTEST_END", end - 1 - rules.latencyMs);
    // Terminal market close, explicitly assuming enough liquidity; no unfilled inventory hidden from results.
    account.fillExit(q, instruments[symbol], end - 1, account.state.position.quantity);
  }
  const snapshot = account.snapshot(end - 1); report.add(snapshot); record?.({ snapshot, events: account.events });
  const benchmarks = Object.fromEntries(rules.symbols.map(symbol => {
    const first = maps[symbol].get(start)!.open * (1 + rules.historicalSpread / 2) * (1 + rules.slippage);
    const last = maps[symbol].get(end - 60000)!.close * (1 - rules.historicalSpread / 2) * (1 - rules.slippage);
    const legFee = rules.fee + rules.extraRoundTripCost / 2;
    const value = (allocation: number) => {
      const quantity = (allocation - (rules.meanReversion?.fixedEntryCost ?? 0)) / (first * (1 + legFee));
      return rules.balance - allocation + quantity * last * (1 - legFee) - (rules.meanReversion?.fixedExitCost ?? 0);
    };
    return [symbol, { buyAndHoldNetPnl: value(rules.balance) - rules.balance,
      buyAndHold20PctNetPnl: value(rules.balance * rules.capitalPct) - rules.balance }];
  }));
  return { summary: report.result().summary, evidence: account.evidence(), rejections: counters,
    benchmarks: { cashNetPnl: 0, markets: benchmarks } };
}

export async function runSpotBacktest(dir: string, provider = new SpotPublic()) {
  const { rules, hash } = freezeSpot(dir);
  const instrumentFile = join(dir, "instruments.json");
  let instruments: Record<string, Instrument>;
  if (existsSync(instrumentFile)) instruments = JSON.parse(readFileSync(instrumentFile, "utf8"));
  else {
    const all = await Promise.all(rules.symbols.map(s => provider.instrument(s)));
    instruments = Object.fromEntries(all.map(i => [i.symbol, i]));
    writeFileSync(instrumentFile, JSON.stringify(instruments, null, 2));
  }
  const results = [];
  for (let index = 0; index < rules.periods.length; index++) {
    const period = rules.periods[index], start = Date.parse(period.start), end = Date.parse(period.end);
    if (end >= Date.now()) throw new Error("Historical spot test must end in the past");
    const data: Record<string, Candle[]> = {};
    for (const symbol of rules.symbols) {
      const cache = join(dir, `data-${index}-${symbol}.json`);
      if (existsSync(cache)) {
        const saved = JSON.parse(readFileSync(cache, "utf8")); if (saved.hash !== hash) throw new Error("Spot cache rules mismatch"); data[symbol] = saved.bars;
      } else {
        console.log(`Downloading SPOT ${symbol}: ${period.start} to ${period.end}`);
        data[symbol] = await provider.candles(symbol, start - rules.historyMinutes * 60000, end);
        writeFileSync(cache, JSON.stringify({ hash, period, retrievedAt: new Date().toISOString(), bars: data[symbol] }));
      }
    }
    const journal = join(dir, `historical-${index}.jsonl`); writeFileSync(journal, "");
    const prepared = rules.meanReversion ? meanCache(data, rules, start, end) : undefined;
    const combined = simulateSpot(rules, data, instruments, start, end, row => append(journal, { hash, ...row }), prepared);
    await writeReport(journal, join(dir, `historical-${index}-hourly`), 60001);
    const individual = Object.fromEntries(rules.symbols.map(symbol => [symbol,
      simulateSpot({ ...rules, symbols: [symbol] }, data, instruments, start, end, undefined, prepared)]));
    const sensitivity = [];
    if (rules.meanReversion) {
      for (const [parameter, value] of [["bbDeviation", 1.8], ["bbDeviation", 2.2], ["adxMaximum", 18], ["adxMaximum", 22], ["rsiLevel", 28], ["rsiLevel", 32]] as const) {
        const alternate: SpotRules = { ...rules, meanReversion: { ...rules.meanReversion, [parameter]: value } };
        const simulated = simulateSpot(alternate, data, instruments, start, end);
        sensitivity.push({ parameter, value, hash: spotHash(alternate), netPnl: simulated.summary.final!.pnl,
          closedTrades: simulated.evidence.closedTrades, profitFactor: simulated.evidence.profitFactor,
          maxDrawdownPct: simulated.evidence.maxDrawdownPct });
      }
    }
    results.push({ ...period, combined, individual, sensitivity });
    console.log(JSON.stringify({ period, combined: combined.summary, evidence: combined.evidence }, null, 2));
  }
  const totalTrades = results.reduce((a, r) => a + r.combined.evidence.closedTrades, 0);
  const profits = results.reduce((a, r) => a + r.combined.evidence.grossNetWinners, 0);
  const losses = results.reduce((a, r) => a + r.combined.evidence.grossNetLosers, 0);
  const positiveUnseen = results.every(r => r.combined.summary.final!.pnl > 0);
  const factorPassed = losses ? profits / losses > 1.2 : profits > 0;
  const gate = { totalTrades, requiredTrades: 200, profitFactor: losses ? profits / losses : null,
    positiveEachPeriod: positiveUnseen, drawdownBelow5Pct: results.every(r => r.combined.evidence.drawdownPassed),
    passed: totalTrades >= 200 && positiveUnseen && factorPassed && results.every(r => r.combined.evidence.drawdownPassed),
    liveExecutionImplemented: false };
  const result = { hash, completedAt: new Date().toISOString(), feeSource: rules.feeSource, gate, results,
    limitations: "Historical spreads/slippage, liquidity, fees and latency are assumptions, not your account execution. One-minute OHLC: stop-first when both barriers touch; minute-open latency proxy, no maker-fill guarantees. Current instrument minimums proxy historical limits. Temporal validation dates were frozen before download; prior noninspection cannot be proven. Sensitivity is descriptive, never used to select or retune the baseline. Buy-and-hold assumes terminal liquidity. No live-order implementation." };
  writeFileSync(join(dir, "backtest-results.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ screeningGate: gate }, null, 2)); return result;
}
