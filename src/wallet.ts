import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { logger } from "./logger.js";

/**
 * Loads the trading wallet's keypair from WALLET_SECRET_KEY (base58-encoded,
 * the same format the Solana CLI / Phantom "export private key" produces).
 *
 * SECURITY: never commit this key. Keep it only in your local .env
 * (already gitignored) or, for anything beyond a hackathon demo, in a
 * proper secrets manager (e.g. AWS Secrets Manager, Doppler, Vault) that
 * injects it as an env var at runtime.
 */
export function loadWallet(): Keypair {
  const secret = process.env.WALLET_SECRET_KEY;
  if (!secret) {
    throw new Error(
      "WALLET_SECRET_KEY is not set. Generate a dedicated trading wallet " +
        "(e.g. `solana-keygen new`) and put its base58 secret key in .env. " +
        "Never reuse a personal wallet for the bot."
    );
  }

  try {
    const keypair = Keypair.fromSecretKey(bs58.decode(secret));
    logger.info(`Loaded trading wallet: ${keypair.publicKey.toBase58()}`);
    return keypair;
  } catch (err) {
    throw new Error(
      `WALLET_SECRET_KEY could not be decoded as a base58 Solana secret key: ${
        (err as Error).message
      }`
    );
  }
}
