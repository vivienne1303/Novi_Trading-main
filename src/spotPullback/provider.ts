import type { Book, Candle, Instrument } from "./config.js";

const number = (value: unknown, allowZero = false): number => {
  const n = Number(value);
  if (value === "" || value === undefined || !Number.isFinite(n) || (allowZero ? n < 0 : n <= 0)) throw new Error("Invalid spot provider number");
  return n;
};
export class SpotPublic {
  constructor(readonly base = "https://api.bybit.com") {}
  async request(path: string, params: Record<string, number | string>, attempts = 3) {
    const url = new URL(path, this.base);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    let lastError: unknown;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(attempts === 1 ? 3000 : 8000) });
        if (!response.ok) throw new Error(`Spot provider HTTP ${response.status}`);
        const body = await response.json() as { retCode: number; retMsg: string; time: number; result: any };
        if (body.retCode !== 0 || !body.result || !Number.isFinite(body.time)) throw new Error(`Spot provider ${body.retCode}: ${body.retMsg}`);
        return body;
      } catch (e) { lastError = e; if (attempt + 1 < attempts) await new Promise(r => setTimeout(r, (attempt + 1) * 1000)); }
    }
    throw lastError;
  }
  async book(symbol: string): Promise<Book> {
    const body = await this.request("/v5/market/orderbook", { category: "spot", symbol, limit: 1 }, 1);
    const q = { symbol, time: number(body.result.ts),
      bid: number(body.result.b?.[0]?.[0]), bidQty: number(body.result.b?.[0]?.[1], true),
      ask: number(body.result.a?.[0]?.[0]), askQty: number(body.result.a?.[0]?.[1], true) };
    if (q.ask < q.bid || body.result.s !== symbol) throw new Error("Crossed or mismatched spot book");
    return q;
  }
  async instrument(symbol: string): Promise<Instrument> {
    const body = await this.request("/v5/market/instruments-info", { category: "spot", symbol });
    const row = body.result.list?.find((r: any) => r.symbol === symbol && r.status === "Trading");
    if (!row) throw new Error(`Spot instrument unavailable ${symbol}`);
    if (row.baseCoin && row.baseCoin !== symbol.replace(/USDT$/, "")) throw new Error("Unexpected wrapped/alternate spot base asset");
    if (row.quoteCoin && row.quoteCoin !== "USDT") throw new Error("Unapproved spot quote asset");
    return { symbol, qtyStep: number(row.lotSizeFilter.basePrecision), minAmount: number(row.lotSizeFilter.minOrderAmt),
      maxQty: number(row.lotSizeFilter.maxMarketOrderQty ?? row.lotSizeFilter.maxOrderQty),
      ...(row.baseCoin ? { baseCoin: row.baseCoin, quoteCoin: row.quoteCoin } : {}) };
  }
  async candles(symbol: string, start: number, end: number, attempts = 3): Promise<Candle[]> {
    return this.frameCandles(symbol, start, end, 1, attempts);
  }
  async frameCandles(symbol: string, start: number, end: number, minutes = 1, attempts = 3): Promise<Candle[]> {
    const bars = new Map<number, Candle>();
    let cursor = end - 1;
    while (cursor >= start) {
      const interval = minutes * 60000;
      const body = await this.request("/v5/market/kline", { category: "spot", symbol, interval: minutes,
        start: Math.max(start, cursor - 1000 * interval + 1), end: cursor, limit: 1000 }, attempts);
      if (!Array.isArray(body.result.list)) throw new Error("Invalid spot candle list");
      if (!body.result.list.length) break;
      let earliest = cursor + 1;
      for (const r of body.result.list) {
        const b = { time: number(r[0]), open: number(r[1]), high: number(r[2]), low: number(r[3]), close: number(r[4]), volume: number(r[5], true) };
        if (b.low > Math.min(b.open, b.close) || b.high < Math.max(b.open, b.close) || b.high < b.low) throw new Error("Invalid spot OHLC");
        earliest = Math.min(earliest, b.time);
        if (b.time >= start && b.time < end) bars.set(b.time, b);
      }
      if (earliest > cursor) throw new Error("Spot candle pagination made no progress");
      cursor = earliest - 1;
    }
    return [...bars.values()].sort((a, b) => a.time - b.time);
  }
}
