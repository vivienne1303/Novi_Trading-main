import fetch from "node-fetch";
import type { DailyCandle } from "./weekLogic.js";

// BINANCE_API_BASE lets you point at a mirror if api.binance.com is blocked
// where you are (it returns HTTP 451 from some regions).
const BINANCE = (process.env.BINANCE_API_BASE || "https://api.binance.com").replace(/\/$/, "");
// Jupiter's price is what an on-chain SOL/USDC swap actually trades near,
// so it's the price Novi's automations see. Override with JUPITER_PRICE_URL.
const JUPITER = process.env.JUPITER_PRICE_URL || "https://lite-api.jup.ag/price/v3";
const SOL_MINT = "So11111111111111111111111111111111111111112";

async function getJson(url: string, timeoutMs = 10_000): Promise<unknown> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText} — ${(await res.text()).slice(0, 200)}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

export async function binanceSolPrice(): Promise<number | null> {
  try {
    const d = (await getJson(`${BINANCE}/api/v3/ticker/price?symbol=SOLUSDT`)) as { price?: string };
    const p = Number(d.price);
    return Number.isFinite(p) && p > 0 ? p : null;
  } catch {
    return null;
  }
}

export async function jupiterSolPrice(): Promise<number | null> {
  try {
    const d = (await getJson(`${JUPITER}?ids=${SOL_MINT}`)) as Record<string, any>;
    // v3 shape: { [mint]: { usdPrice } }; older shape: { data: { [mint]: { price } } }
    const e = d?.[SOL_MINT] ?? d?.data?.[SOL_MINT];
    const p = Number(e?.usdPrice ?? e?.price);
    return Number.isFinite(p) && p > 0 ? p : null;
  } catch {
    return null;
  }
}

export async function dailyCandles(symbol = "SOLUSDT", limit = 120): Promise<DailyCandle[]> {
  const raw = (await getJson(`${BINANCE}/api/v3/klines?symbol=${symbol}&interval=1d&limit=${limit}`)) as unknown[][];
  return raw.map((k) => ({ openTime: Number(k[0]), close: Number(k[4]) }));
}
