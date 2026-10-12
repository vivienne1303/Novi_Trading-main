import { Connection, PublicKey } from "@solana/web3.js";

const decimalsCache = new Map<string, number>();

/**
 * Fetches a token mint's actual decimal count directly from the chain,
 * rather than hardcoding a guess per token. Solves the real problem: every
 * SPL token can have a different decimal count (USDC uses 6, most
 * Wormhole-wrapped tokens use 8, many others differ again), and hardcoding
 * one number for "whatever token we're trading this time" is exactly the
 * kind of guess that causes wrong trade sizes.
 */
export async function getMintDecimals(connection: Connection, mint: string): Promise<number> {
  const cached = decimalsCache.get(mint);
  if (cached !== undefined) return cached;

  const info = await connection.getParsedAccountInfo(new PublicKey(mint));
  const parsed = info.value?.data;

  if (!parsed || typeof parsed !== "object" || !("parsed" in parsed)) {
    throw new Error(`Could not read mint info for ${mint} — is this a valid SPL token mint?`);
  }

  const decimals = (parsed as { parsed: { info: { decimals: number } } }).parsed.info.decimals;
  if (typeof decimals !== "number") {
    throw new Error(`Mint ${mint} did not return a decimals field.`);
  }

  decimalsCache.set(mint, decimals);
  return decimals;
}
