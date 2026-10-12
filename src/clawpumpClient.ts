import fetch from "node-fetch";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { logger } from "./logger.js";

// ClawPump's stable, documented Partner API. The "direct backend" surface
// (custom skills, perps, staking, etc.) is reached by exchanging a cpk_ key
// for a short-lived access token here, then connecting to the returned
// api_url with that token as the Bearer auth. This is the fix for the
// earlier "invalid_token" error — we were connecting to an MCP endpoint
// with no auth at all, when it actually needed this exchanged token.
// Docs: https://clawpump.tech/developers (see "Advanced: direct backend access")
const TOKEN_EXCHANGE_URL = "https://clawpump.tech/api/mcp/token";

interface TokenExchangeResponse {
  access_token: string;
  api_url: string;
  user_id: string;
  expires_in: number; // seconds, per docs this is ~3600 (1 hour)
  tier: string;
}

let cachedToken: { accessToken: string; apiUrl: string; expiresAt: number } | null = null;
let client: Client | null = null;

async function getAccessToken(cpkKey: string): Promise<{ accessToken: string; apiUrl: string }> {
  const now = Date.now();
  // Refresh a minute early so we don't race the actual expiry.
  if (cachedToken && cachedToken.expiresAt - 60_000 > now) {
    return { accessToken: cachedToken.accessToken, apiUrl: cachedToken.apiUrl };
  }

  const res = await fetch(TOKEN_EXCHANGE_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${cpkKey}` },
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`ClawPump token exchange failed: ${res.status} ${res.statusText} — ${body}`);
  }

  const data = (await res.json()) as TokenExchangeResponse;
  cachedToken = {
    accessToken: data.access_token,
    apiUrl: data.api_url,
    expiresAt: now + data.expires_in * 1000,
  };
  logger.info(`ClawPump access token acquired (tier: ${data.tier}, expires in ${data.expires_in}s).`);
  return { accessToken: cachedToken.accessToken, apiUrl: cachedToken.apiUrl };
}

async function getClient(cpkKey: string): Promise<Client> {
  if (client) return client;

  const { accessToken, apiUrl } = await getAccessToken(cpkKey);

  // NOTE: passing the Bearer token via requestInit headers is the standard
  // pattern for this SDK version, but if ClawPump's server expects auth
  // differently (a query param, a different header), this may need
  // adjusting based on what error (if any) comes back.
  const transport = new StreamableHTTPClientTransport(new URL(apiUrl), {
    requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
  const c = new Client({ name: "novi-trading-agent", version: "0.1.0" });
  await c.connect(transport);
  client = c;
  logger.info(`Connected to ClawPump backend at ${apiUrl}.`);
  return c;
}

async function callTool<T>(
  cpkKey: string,
  name: string,
  args: Record<string, unknown>
): Promise<T> {
  const c = await getClient(cpkKey);
  const result = await c.callTool({ name, arguments: args });
  const content = (result.content as Array<{ type: string; text?: string }>) || [];
  const textBlock = content.find((b) => b.type === "text" && b.text);
  if (!textBlock?.text) {
    throw new Error(`ClawPump tool ${name} returned no text content.`);
  }
  return JSON.parse(textBlock.text) as T;
}

/**
 * Lists every tool ClawPump's backend actually exposes right now, with
 * its real name, description, and parameter schema — for discovering the
 * exact custom-skill/strategy-attachment tool instead of guessing it from
 * marketing copy. Run this via scripts/listClawpumpTools.ts before trying
 * to attach anything.
 */
export async function listAllTools(
  cpkKey: string
): Promise<Array<{ name: string; description?: string; inputSchema?: unknown }>> {
  const c = await getClient(cpkKey);
  const result = await c.listTools();
  return result.tools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
}

export interface ClawpumpTokenMatch {
  mint: string;
  symbol: string;
  name: string;
  priceUsd?: number;
  marketCap?: number;
  liquidity?: number;
}

/** Looks up a token by name/symbol — use this to find Novi's mint address. */
export async function searchToken(cpkKey: string, query: string): Promise<ClawpumpTokenMatch[]> {
  return callTool<ClawpumpTokenMatch[]>(cpkKey, "token_search", { query });
}

/** Spot price via ClawPump's own stack (covers pump.fun bonding-curve tokens too). */
export async function getClawpumpPrice(cpkKey: string, mint: string): Promise<number | null> {
  const result = await callTool<{ price?: number }>(cpkKey, "get_price", { mints: [mint] });
  return result.price ?? null;
}

export interface ClawpumpQuote {
  outAmount: string;
  priceImpactPct: number;
  routePlan: unknown;
}

/** Best-price quote across Jupiter + OKX (and pump.fun routing for un-migrated tokens). */
export async function getSwapQuote(
  cpkKey: string,
  inputMint: string,
  outputMint: string,
  amount: string
): Promise<ClawpumpQuote> {
  return callTool<ClawpumpQuote>(cpkKey, "swap_quote", { inputMint, outputMint, amount });
}

/** Executes a real swap through the agent's own wallet. Requires a ClawPump API key. */
export async function executeSwap(
  apiKey: string,
  inputMint: string,
  outputMint: string,
  amount: string,
  slippageBps: number
): Promise<{ signature: string }> {
  return callTool<{ signature: string }>(apiKey, "swap_execute", {
    inputMint,
    outputMint,
    amount,
    slippageBps,
  });
}
