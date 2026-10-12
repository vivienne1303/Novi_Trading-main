import fetch from "node-fetch";

export interface Candle {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

// Binance's public market-data endpoints need no API key and have deep
// multi-year history — a solid, free source for backtesting against a
// major asset like SOL. Docs: https://developers.binance.com/docs/binance-spot-api-docs/rest-api
const BINANCE_KLINES_URL = "https://api.binance.com/api/v3/klines";

interface BinanceKline extends Array<string | number> {
  0: number; // open time
  1: string; // open
  2: string; // high
  3: string; // low
  4: string; // close
  5: string; // volume
}

function parseKlines(raw: BinanceKline[]): Candle[] {
  return raw.map((k) => ({
    openTime: k[0],
    open: Number(k[1]),
    high: Number(k[2]),
    low: Number(k[3]),
    close: Number(k[4]),
    volume: Number(k[5]),
  }));
}

/** Fetches up to 1000 candles in a single request (Binance's per-call limit). */
export async function fetchBinanceCandles(
  symbol: string,
  interval: string,
  limit = 1000,
  endTime?: number
): Promise<Candle[]> {
  let url = `${BINANCE_KLINES_URL}?symbol=${symbol}&interval=${interval}&limit=${limit}`;
  if (endTime) url += `&endTime=${endTime}`;

  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Binance klines fetch failed: ${res.status} ${res.statusText} — ${body}`);
  }
  return parseKlines((await res.json()) as BinanceKline[]);
}

/**
 * Fetches more candles than Binance's 1000-per-request limit by paging
 * backwards in time. Returns candles in ascending chronological order.
 */
export async function fetchBinanceCandlesRange(
  symbol: string,
  interval: string,
  totalCandles: number,
  endTimeMs?: number // optional: fetch history ending at this timestamp instead of "now"
): Promise<Candle[]> {
  const allCandles: Candle[] = [];
  let endTime: number | undefined = endTimeMs;

  while (allCandles.length < totalCandles) {
    const remaining = totalCandles - allCandles.length;
    const limit = Math.min(1000, remaining);
    const batch = await fetchBinanceCandles(symbol, interval, limit, endTime);
    if (batch.length === 0) break;

    allCandles.unshift(...batch);
    endTime = batch[0].openTime - 1;
    if (batch.length < limit) break; // hit the start of available history
  }

  return allCandles.slice(-totalCandles);
}
