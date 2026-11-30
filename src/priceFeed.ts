import fetch from "node-fetch";
import type { PricePoint } from "./types.js";
import { logger } from "./logger.js";

// Jupiter's Price API v2 was deprecated (returns 404 as of late 2026).
// Current version is Price API v3. The lite-api host is the free/keyless
// tier (rate-limited); set JUPITER_API_KEY to use api.jup.ag with higher
// limits instead. Docs: https://dev.jup.ag/docs/price/v3
const LITE_PRICE_URL = "https://lite-api.jup.ag/price/v3";
const PRO_PRICE_URL = "https://api.jup.ag/price/v3";
const SOL_MINT = "So11111111111111111111111111111111111111112";

async function getJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    if (!res.ok) throw new Error(`Price provider returned HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timeout);
  }
}

// v3 response shape: flat object keyed by mint, no more "data" wrapper,
// and the field is "usdPrice" (a number) instead of "price" (a string).
type JupiterV3PriceResponse = Record<
  string,
  { usdPrice: number; decimals: number; blockId: number; priceChange24h?: number } | undefined
>;

/**
 * Fetches current USD prices for a list of Solana token mints.
 * Falls back gracefully (skips) any mint the API doesn't recognize,
 * e.g. a brand-new token without a live market yet.
 */
type FeedPoint = PricePoint & { slot?: number; change24h?: number };

export async function fetchPrices(mints: string[], options: { jupiterOnly?: boolean } = {}): Promise<FeedPoint[]> {
  const apiKey = process.env.JUPITER_API_KEY;
  const baseUrl = process.env.JUPITER_PRICE_URL || (apiKey || options.jupiterOnly ? PRO_PRICE_URL : LITE_PRICE_URL);
  const url = `${baseUrl}?ids=${mints.join(",")}`;

  let body: JupiterV3PriceResponse = {};
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      body = (await getJson(url, apiKey ? { "x-api-key": apiKey } : {})) as JupiterV3PriceResponse;
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid Jupiter response");
      break;
    } catch (err) {
      lastError = err;
      if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  const now = Date.now();
  const points: FeedPoint[] = [];

  for (const mint of mints) {
    const entry = body[mint];
    if (entry && typeof entry.usdPrice === "number" && Number.isFinite(entry.usdPrice) && entry.usdPrice > 0) {
      points.push({ mint, price: entry.usdPrice, timestamp: now, source: "Jupiter",
        ...(options.jupiterOnly ? { slot: entry.blockId, change24h: entry.priceChange24h } : {}) });
    }
  }

  // SOLUSDT is an exchange-price proxy, allowed only for the paper runner.
  // Never silently change the price source for real execution.
  if (!options.jupiterOnly && process.env.PAPER_SOL_FALLBACK === "true" &&
      (process.env.LIVE_TRADING || "false").toLowerCase() !== "true" &&
      mints.includes(SOL_MINT) && !points.some((p) => p.mint === SOL_MINT)) {
    const binance = (process.env.BINANCE_API_BASE || "https://api.binance.com").replace(/\/$/, "");
    const quote = await getJson(`${binance}/api/v3/ticker/price?symbol=SOLUSDT`) as { price?: string };
    const price = Number(quote?.price);
    if (!Number.isFinite(price) || price <= 0) throw new Error("Invalid Binance SOL quote; skipping tick");
    logger.warn("Jupiter unavailable for SOL; using Binance SOLUSDT paper-price proxy (USDT approximated as USD).");
    points.push({ mint: SOL_MINT, price, timestamp: Date.now(), source: "Binance SOL/USDT" });
  }
  if (points.length === 0) {
    throw new Error(`No valid fresh prices; skipping tick. ${lastError instanceof Error ? lastError.message : "Provider returned no usable quotes."}`);
  }

  return points;
}
