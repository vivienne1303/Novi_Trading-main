import { createReadStream, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import type { Snapshot } from "./account.js";

export interface Hour {
  hourUtc: string; complete: boolean; startEquity: number; endEquity: number;
  pnl: number | null; returnPct: number | null; fees: number; funding: number;
  slippage: number; maxDrawdownPct: number; samples: number;
  hourlyDrawdownPct: number | null;
}
// Boundary observations must be close to both ends, and outages invalidate that hour.
export class HourlyReport {
  hours: Hour[] = [];
  private bucket = -1;
  private start?: Snapshot;
  private last?: Snapshot;
  private count = 0;
  private gap = false;
  private peak = 0;
  private drawdown = 0;
  constructor(readonly gapMs: number) {}
  add(s: Snapshot) {
    const bucket = Math.floor(s.time / 3600000);
    if (this.last && s.time < this.last.time) throw new Error("Report timestamps are not ordered");
    if (bucket !== this.bucket) {
      if (this.start && this.last) this.finish();
      if (this.last && bucket > this.bucket + 1) {
        for (let b = this.bucket + 1; b < bucket; b++) this.hours.push({
          hourUtc: new Date(b * 3600000).toISOString(), complete: false,
          startEquity: this.last.equity, endEquity: this.last.equity, pnl: null, returnPct: null,
          fees: 0, funding: 0, slippage: 0, maxDrawdownPct: this.last.maxDrawdownPct, samples: 0, hourlyDrawdownPct: null,
        });
      }
      this.bucket = bucket;
      this.start = this.last && s.time - this.last.time <= this.gapMs ? this.last : s;
      this.count = 0; this.gap = false;
      this.peak = this.start.equity; this.drawdown = 0;
    }
    if (s.stale || (this.last && s.time - this.last.time > this.gapMs)) this.gap = true;
    this.last = s; this.count++;
    this.peak = Math.max(this.peak, s.equity);
    if (this.peak > 0) this.drawdown = Math.max(this.drawdown, (this.peak - s.equity) / this.peak * 100);
  }
  private finish() {
    const a = this.start!, b = this.last!;
    const complete = !this.gap && a.time <= this.bucket * 3600000 + this.gapMs &&
      b.time >= (this.bucket + 1) * 3600000 - this.gapMs;
    this.hours.push({ hourUtc: new Date(this.bucket * 3600000).toISOString(), complete,
      startEquity: a.equity, endEquity: b.equity,
      pnl: complete ? b.equity - a.equity : null,
      returnPct: complete ? (b.equity / a.equity - 1) * 100 : null,
      fees: b.fees - a.fees, funding: b.funding - a.funding, slippage: b.slippage - a.slippage,
      maxDrawdownPct: b.maxDrawdownPct, samples: this.count,
      hourlyDrawdownPct: complete ? this.drawdown : null });
  }
  result() {
    // Make this idempotent; the active partial hour is included once.
    const count = this.hours.length;
    if (this.start && this.last) this.finish();
    const hours = this.hours.slice(); this.hours.length = count;
    const complete = hours.filter(h => h.complete);
    return { hours, summary: {
      completeHours: complete.length, incompleteHours: hours.length - complete.length,
      losingHours: complete.filter(h => h.pnl! < 0).length,
      hoursAtLeast50: complete.filter(h => h.pnl! >= 50).length,
      averageHourlyPnl: complete.length ? complete.reduce((s, h) => s + h.pnl!, 0) / complete.length : null,
      worstHour: complete.length ? Math.min(...complete.map(h => h.pnl!)) : null,
      final: this.last ?? null,
    } };
  }
}
export async function writeReport(journal: string, prefix: string, gapMs: number, coverageAsOf?: number) {
  const report = new HourlyReport(gapMs);
  const lines = createInterface({ input: createReadStream(journal), crlfDelay: Infinity });
  let invalidRecords = 0;
  let lastObserved: Snapshot | undefined;
  for await (const line of lines) {
    try {
      const record = JSON.parse(line);
      if (record.snapshot) { report.add(record.snapshot); lastObserved = record.snapshot; }
    } catch { invalidRecords++; }
  }
  if (lastObserved && coverageAsOf !== undefined && coverageAsOf - lastObserved.time > gapMs) {
    report.add({ ...lastObserved, time: coverageAsOf, stale: true });
  }
  const result = { ...report.result(), invalidRecords, lastObservedTime: lastObserved?.time ?? null };
  writeFileSync(`${prefix}.json`, JSON.stringify(result, null, 2));
  const keys: (keyof Hour)[] = ["hourUtc", "complete", "startEquity", "endEquity", "pnl", "returnPct", "fees", "funding", "slippage", "hourlyDrawdownPct", "maxDrawdownPct", "samples"];
  writeFileSync(`${prefix}.csv`, keys.join(",") + "\n" + result.hours.map(h => keys.map(k => h[k] ?? "").join(",")).join("\n") + "\n");
  return result.summary;
}
