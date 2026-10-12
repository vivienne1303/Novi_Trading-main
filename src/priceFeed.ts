import fetch from "node-fetch";
import type { PricePoint } from "./types.js";

// Jupiter's Price API v2 was deprecated (returns 404 as of late 2026).
// Current version is Price API v3. The lite-api host is the free/keyless
// tier (rate-limited); set JUPITER_API_KEY to use api.jup.ag with higher
// limits instead. Docs: https://dev.jup.ag/docs/price/v3
const LITE_PRICE_URL = "https://lite-api.jup.ag/price/v3";
const PRO_PRICE_URL = "https://api.jup.ag/price/v3";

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
export async function fetchPrices(mints: string[]): Promise<PricePoint[]> {
  const apiKey = process.env.JUPITER_API_KEY;
  const baseUrl = apiKey ? PRO_PRICE_URL : LITE_PRICE_URL;
  const url = `${baseUrl}?ids=${mints.join(",")}`;

  const res = await fetch(url, {
    method: "GET",
    headers: apiKey ? { "x-api-key": apiKey } : {},
  });

  if (!res.ok) {
    throw new Error(`Jupiter price fetch failed: ${res.status} ${res.statusText}`);
  }

  const body = (await res.json()) as JupiterV3PriceResponse;
  const now = Date.now();
  const points: PricePoint[] = [];

  for (const mint of mints) {
    const entry = body[mint];
    if (entry && typeof entry.usdPrice === "number") {
      points.push({ mint, price: entry.usdPrice, timestamp: now });
    }
  }

  return points;
}
