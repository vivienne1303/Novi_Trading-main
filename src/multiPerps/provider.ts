import type { Bar, Funding, Quote } from "./config.js";

type ApiResult = { retCode: number; retMsg: string; time: number; result: { list: any[] } };
const positive = (x: unknown): number => {
  const n = Number(x);
  if (!Number.isFinite(n) || n <= 0) throw new Error("Invalid provider price/time");
  return n;
};
export class BybitPublic {
  constructor(readonly base = "https://api.bybit.com") {}
  async request(path: string, params: Record<string, string | number>): Promise<ApiResult> {
    const url = new URL(path, this.base);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    let error: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
        if (!response.ok) throw new Error(`Bybit HTTP ${response.status}`);
        const body = await response.json() as ApiResult;
        if (body.retCode !== 0 || !Array.isArray(body.result?.list)) throw new Error(`Bybit ${body.retCode}: ${body.retMsg}`);
        positive(body.time);
        return body;
      } catch (e) { error = e; if (attempt < 2) await new Promise(r => setTimeout(r, 500 * (attempt + 1))); }
    }
    throw error;
  }
  async quotes(symbols: string[]): Promise<Quote[]> {
    const body = await this.request("/v5/market/tickers", { category: "linear" });
    return symbols.map(symbol => {
      const row = body.result.list.find(r => r.symbol === symbol);
      if (!row || !Number.isFinite(Number(row.fundingRate)) || !Number.isFinite(Number(row.nextFundingTime))) {
        throw new Error(`Missing perpetual ticker ${symbol}`);
      }
      const q = { symbol, time: body.time, mark: positive(row.markPrice), bid: positive(row.bid1Price), ask: positive(row.ask1Price), nextFundingTime: positive(row.nextFundingTime) };
      if (q.bid > q.ask) throw new Error(`Crossed quote ${symbol}`);
      return q;
    });
  }
  async bars(symbol: string, start: number, end: number, interval = 5, mark = false): Promise<Bar[]> {
    const rows = new Map<number, Bar>();
    let cursor = end - 1;
    while (cursor >= start) {
      const body = await this.request(mark ? "/v5/market/mark-price-kline" : "/v5/market/kline",
        { category: "linear", symbol, interval, start, end: cursor, limit: 1000 });
      if (!body.result.list.length) break;
      let earliest = cursor + 1;
      for (const r of body.result.list) {
        const bar = { time: positive(r[0]), open: positive(r[1]), close: positive(r[4]) };
        earliest = Math.min(earliest, bar.time);
        if (bar.time >= start && bar.time < end) rows.set(bar.time, bar);
      }
      if (earliest > cursor) throw new Error("Kline pagination made no progress");
      cursor = earliest - 1;
    }
    return [...rows.values()].sort((a, b) => a.time - b.time);
  }
  async funding(symbol: string, start: number, end: number, marks?: Map<number, number>): Promise<Funding[]> {
    const rows = new Map<number, { time: number; rate: number }>();
    let cursor = end;
    while (cursor >= start) {
      const body = await this.request("/v5/market/funding/history",
        { category: "linear", symbol, startTime: start, endTime: cursor, limit: 200 });
      if (!body.result.list.length) break;
      let earliest = cursor + 1;
      for (const row of body.result.list) {
        const time = positive(row.fundingRateTimestamp), rate = Number(row.fundingRate);
        if (!Number.isFinite(rate) || Math.abs(rate) > 1) throw new Error("Invalid funding rate");
        earliest = Math.min(earliest, time);
        if (time >= start && time <= end) rows.set(time, { time, rate });
      }
      if (earliest > cursor) throw new Error("Funding pagination made no progress");
      cursor = earliest - 1;
    }
    const events: Funding[] = [];
    for (const row of [...rows.values()].sort((a, b) => a.time - b.time)) {
      let mark = marks?.get(row.time);
      if (mark === undefined) {
        const bars = await this.bars(symbol, row.time, row.time + 60000, 1, true);
        mark = bars.find(b => b.time === row.time)?.open;
      }
      if (mark === undefined) throw new Error(`Missing funding settlement mark ${symbol} ${row.time}`);
      events.push({ symbol, ...row, mark: positive(mark) });
    }
    return events;
  }
}
