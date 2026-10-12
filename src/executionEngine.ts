import fetch from "node-fetch";
import {
  Connection,
  Keypair,
  VersionedTransaction,
} from "@solana/web3.js";
import { logger } from "./logger.js";

// Jupiter's old quote-api.jup.ag/v6 and swap/v1 endpoints are gone.
// The current Swap API is unified at https://api.jup.ag/swap/v2 and
// ALL its endpoints require an API key (get one free at portal.jup.ag).
// Flow: GET /order (quote + unsigned transaction) -> sign it yourself ->
// POST /execute (submits the signed transaction, handles landing/retries).
// Docs: https://dev.jup.ag/docs/swap/order-and-execute
const JUPITER_SWAP_BASE = "https://api.jup.ag/swap/v2";

// USDC mint — used as the quote currency for sizing trades in USD terms.
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export interface LiveTradeResult {
  signature: string;
  inputAmount: number;
  outputAmount: number;
}

interface OrderResponse {
  transaction: string; // base64-encoded, unsigned
  requestId: string;
  outAmount: string;
  inAmount?: string;
}

interface ExecuteResponse {
  status: "Success" | "Failed";
  signature: string;
  code: number;
  inputAmountResult: string;
  outputAmountResult: string;
  error?: string;
}

function requireApiKey(): string {
  const key = process.env.JUPITER_API_KEY;
  if (!key) {
    throw new Error(
      "JUPITER_API_KEY is required for live swaps (Jupiter's Swap API v2 " +
        "no longer has a keyless tier). Get a free key at https://portal.jup.ag."
    );
  }
  return key;
}

async function getOrder(
  inputMint: string,
  outputMint: string,
  amount: number,
  taker: string,
  slippageBps: number
): Promise<OrderResponse> {
  const apiKey = requireApiKey();
  const url =
    `${JUPITER_SWAP_BASE}/order?inputMint=${inputMint}&outputMint=${outputMint}` +
    `&amount=${amount}&taker=${taker}&slippageBps=${slippageBps}`;

  const res = await fetch(url, { headers: { "x-api-key": apiKey } });
  if (!res.ok) {
    throw new Error(`Jupiter /order failed: ${res.status} ${res.statusText}`);
  }
  return (await res.json()) as OrderResponse;
}

async function executeOrder(
  signedTransactionB64: string,
  requestId: string
): Promise<ExecuteResponse> {
  const apiKey = requireApiKey();
  const res = await fetch(`${JUPITER_SWAP_BASE}/execute`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": apiKey },
    body: JSON.stringify({ signedTransaction: signedTransactionB64, requestId }),
  });
  if (!res.ok) {
    throw new Error(`Jupiter /execute failed: ${res.status} ${res.statusText}`);
  }
  const body = (await res.json()) as ExecuteResponse;
  if (body.status !== "Success") {
    throw new Error(`Swap execution failed: ${body.error ?? `code ${body.code}`}`);
  }
  return body;
}

async function orderAndExecute(
  connection: Connection,
  wallet: Keypair,
  inputMint: string,
  outputMint: string,
  amount: number,
  slippageBps: number
): Promise<LiveTradeResult> {
  const order = await getOrder(
    inputMint,
    outputMint,
    amount,
    wallet.publicKey.toBase58(),
    slippageBps
  );

  const transaction = VersionedTransaction.deserialize(
    Buffer.from(order.transaction, "base64")
  );
  transaction.sign([wallet]);
  const signedB64 = Buffer.from(transaction.serialize()).toString("base64");

  const result = await executeOrder(signedB64, order.requestId);

  logger.trade(`Live swap executed: https://solscan.io/tx/${result.signature}`);
  return {
    signature: result.signature,
    inputAmount: Number(result.inputAmountResult),
    outputAmount: Number(result.outputAmountResult),
  };
}

/**
 * Executes a real BUY: swaps USDC -> target token.
 * `sizeUsdc` is whatever the risk manager approved for this trade.
 */
export async function executeLiveBuy(
  connection: Connection,
  wallet: Keypair,
  targetMint: string,
  sizeUsdc: number,
  slippageBps: number
): Promise<LiveTradeResult> {
  const amountLamports = Math.floor(sizeUsdc * 1_000_000); // USDC has 6 decimals
  return orderAndExecute(connection, wallet, USDC_MINT, targetMint, amountLamports, slippageBps);
}

/**
 * Executes a real SELL: swaps the target token back to USDC.
 * `quantity` is the raw token amount held (in the position), and
 * `tokenDecimals` must match that token's mint decimals.
 */
export async function executeLiveSell(
  connection: Connection,
  wallet: Keypair,
  targetMint: string,
  quantity: number,
  tokenDecimals: number,
  slippageBps: number
): Promise<LiveTradeResult> {
  const amountRaw = Math.floor(quantity * 10 ** tokenDecimals);
  return orderAndExecute(connection, wallet, targetMint, USDC_MINT, amountRaw, slippageBps);
}
