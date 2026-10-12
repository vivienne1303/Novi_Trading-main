import { Connection, PublicKey } from "@solana/web3.js";
import { logger } from "./logger.js";

const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/**
 * Reads the wallet's actual on-chain USDC balance. The risk manager sizes
 * trades against the internal ledger (STARTING_BALANCE_USDC in .env), not
 * this figure — so this exists purely as a visible safety check: if the
 * two numbers drift apart, something is wrong (a bad fill, a manual
 * withdrawal, an error you missed) and you should stop and investigate.
 */
export async function getOnChainSolBalance(
  connection: Connection,
  owner: PublicKey
): Promise<number> {
  const lamports = await connection.getBalance(owner);
  return lamports / 1_000_000_000;
}

export async function getOnChainUsdcBalance(
  connection: Connection,
  owner: PublicKey
): Promise<number> {
  const accounts = await connection.getParsedTokenAccountsByOwner(owner, {
    mint: new PublicKey(USDC_MINT),
  });

  let total = 0;
  for (const { account } of accounts.value) {
    const amount = account.data.parsed?.info?.tokenAmount?.uiAmount;
    if (typeof amount === "number") total += amount;
  }
  return total;
}

/**
 * Logs the internal ledger balance next to the real on-chain balance and
 * warns loudly if they've drifted apart by more than `toleranceUsdc`.
 * Call this periodically in live mode, not necessarily every tick.
 */
export async function checkBalanceDrift(
  connection: Connection,
  owner: PublicKey,
  ledgerBalanceUsdc: number,
  toleranceUsdc = 1
): Promise<void> {
  try {
    const onChain = await getOnChainUsdcBalance(connection, owner);
    const drift = Math.abs(onChain - ledgerBalanceUsdc);
    if (drift > toleranceUsdc) {
      logger.warn(
        `Balance drift detected: internal ledger says ${ledgerBalanceUsdc.toFixed(2)} USDC, ` +
          `wallet actually holds ${onChain.toFixed(2)} USDC (diff ${drift.toFixed(2)}). ` +
          `Position sizing is based on the ledger figure, not this real balance — ` +
          `consider stopping and reconciling if this gap keeps growing.`
      );
    } else {
      logger.info(
        `Balance check OK: ledger ${ledgerBalanceUsdc.toFixed(2)} USDC ≈ ` +
          `on-chain ${onChain.toFixed(2)} USDC.`
      );
    }
  } catch (err) {
    logger.warn(`Balance drift check failed: ${(err as Error).message}`);
  }
}
