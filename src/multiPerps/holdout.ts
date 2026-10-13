import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SharedPerps } from "./account.js";
import { evaluateEntry, historyRequired, type EntryPlan, type Bar, type Funding, type Quote } from "./config.js";
import { BybitPublic } from "./provider.js";
import { append, freeze } from "./storage.js";
import { writeReport } from "./report.js";

export const olderHoldouts = [
  { start: "2024-02-01T00:00:00Z", end: "2024-02-08T00:00:00Z" },
  { start: "2025-02-01T00:00:00Z", end: "2025-02-08T00:00:00Z" },
];

export async function runHoldouts(dir: string, provider = new BybitPublic(), requestedPeriods?: typeof olderHoldouts) {
  const { rules, hash } = freeze(dir);
  const manifest = join(dir, "periods.json");
  const periods = requestedPeriods ?? (existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8")).periods : rules.holdouts);
  if (!existsSync(manifest)) writeFileSync(manifest, JSON.stringify({ declaredAt: new Date().toISOString(), hash, periods }, null, 2), { flag: "wx" });
  const declared = JSON.parse(readFileSync(manifest, "utf8"));
  if (declared.hash !== hash || JSON.stringify(declared.periods) !== JSON.stringify(periods)) throw new Error("Historical periods changed: create a new session");
  const results: unknown[] = [];
  for (let index = 0; index < periods.length; index++) {
    const period = periods[index], start = Date.parse(period.start), end = Date.parse(period.end);
    if (end >= Date.now()) throw new Error("Holdout must end in the past");
    const required = historyRequired(rules);
    const warmStart = start - (required + 1) * rules.intervalMinutes * 60000;
    const data: Record<string, { trade: Bar[]; mark: Bar[]; funding: Funding[] }> = {};
    for (const symbol of rules.symbols) {
      const cache = join(dir, `data-${index}-${symbol}.json`);
      if (existsSync(cache)) {
        const saved = JSON.parse(readFileSync(cache, "utf8"));
        if (saved.hash !== hash || (saved.period && JSON.stringify(saved.period) !== JSON.stringify(period))) throw new Error("Historical cache rules/period mismatch");
        data[symbol] = saved.data;
      } else {
        console.log(`Downloading ${symbol} perpetual candles and settled funding: ${period.start} to ${period.end}`);
        const [trade, mark] = await Promise.all([
          provider.bars(symbol, warmStart, end, 1), provider.bars(symbol, warmStart, end, 1, true),
        ]);
        const funding = await provider.funding(symbol, start, end - 1, new Map(mark.map(b => [b.time, b.open])));
        data[symbol] = { trade, mark, funding };
        writeFileSync(cache, JSON.stringify({ hash, period, source: provider.base, retrievedAt: new Date().toISOString(), data: data[symbol] }));
      }
    }
    const tradeMaps = Object.fromEntries(rules.symbols.map(s => [s, new Map(data[s].trade.map(b => [b.time, b]))]));
    const markMaps = Object.fromEntries(rules.symbols.map(s => [s, new Map(data[s].mark.map(b => [b.time, b]))]));
    // Refuse to turn missing candles into invented observations or quiet returns.
    for (let time = warmStart; time < end; time += 60000) for (const s of rules.symbols) {
      if (!tradeMaps[s].has(time) || !markMaps[s].has(time)) throw new Error(`Missing historical minute ${s} ${new Date(time).toISOString()}`);
    }
    const histories: Record<string, number[]> = Object.fromEntries(rules.symbols.map(s => [s, []]));
    const fundingAt = new Map<number, Funding[]>();
    for (const symbol of rules.symbols) for (const event of data[symbol].funding) {
      const events = fundingAt.get(event.time) ?? []; events.push(event); fundingAt.set(event.time, events);
    }
    const account = new SharedPerps(rules), journal = join(dir, `holdout-${index}.jsonl`);
    writeFileSync(journal, "");
    append(journal, { hash, snapshot: { ...account.snapshot(start), stale: false }, events: ["START: cash only"] });
    for (let time = warmStart + 60000; time < end; time += 60000) {
      const signals: Record<string, EntryPlan | null> = {};
      if (time % (rules.intervalMinutes * 60000) === 0) for (const symbol of rules.symbols) {
        const history = histories[symbol];
        history.push(tradeMaps[symbol].get(time - 60000)!.close);
        if (history.length > required) history.shift();
        signals[symbol] = evaluateEntry(history.map((close, i) => ({ close, open: close,
          time: time - (history.length - i) * rules.intervalMinutes * 60000 })), rules);
      }
      if (time < start) continue;
      const quotes: Quote[] = rules.symbols.map(symbol => ({ symbol, time,
        mark: markMaps[symbol].get(time)!.open,
        bid: tradeMaps[symbol].get(time)!.open, ask: tradeMaps[symbol].get(time)!.open }));
      account.update(quotes, fundingAt.get(time) ?? [], time);
      for (const symbol of rules.symbols) if (signals[symbol]) account.open(symbol, signals[symbol]!.side, time, signals[symbol]!);
      append(journal, { hash, snapshot: account.snapshot(time), events: account.events });
    }
    const finalTime = end - 1;
    account.update(rules.symbols.map(symbol => ({ symbol, time: finalTime,
      mark: markMaps[symbol].get(end - 60000)!.close,
      bid: tradeMaps[symbol].get(end - 60000)!.close, ask: tradeMaps[symbol].get(end - 60000)!.close })), [], finalTime);
    for (const symbol of rules.symbols) account.close(symbol, finalTime, "HOLDOUT_END");
    append(journal, { hash, snapshot: account.snapshot(finalTime), events: account.events });
    const summary = await writeReport(journal, join(dir, `holdout-${index}-hourly`), 60001);
    results.push({ ...period, summary });
    console.log(JSON.stringify({ period, summary }, null, 2));
  }
  const result = { hash, completedAt: new Date().toISOString(), results,
    limitations: "Predeclared temporal holdouts, not proof these dates were never inspected. Minute-open checks omit intraminute stops. No historical order book; trade prices plus fixed slippage proxy fills. Funding uses published rates and minute-open settlement marks. Liquidation/maintenance is simplified, not exchange exact. No parameter fitting or selection between these windows." };
  writeFileSync(join(dir, "holdout-results.json"), JSON.stringify(result, null, 2));
  return result;
}
