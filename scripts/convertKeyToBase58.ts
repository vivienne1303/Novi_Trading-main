import { readFileSync } from "fs";
import bs58 from "bs58";

// Usage: npx tsx scripts/convertKeyToBase58.ts path/to/novi-wallet.json
const filePath = process.argv[2];

if (!filePath) {
  console.error("Usage: npx tsx scripts/convertKeyToBase58.ts <path-to-keypair.json>");
  process.exit(1);
}

try {
  const raw = readFileSync(filePath, "utf-8");
  const secretKeyArray = JSON.parse(raw) as number[];
  const base58Key = bs58.encode(Uint8Array.from(secretKeyArray));
  console.log("\nYour base58 secret key (paste this into WALLET_SECRET_KEY in .env):\n");
  console.log(base58Key);
  console.log(
    "\n⚠ Treat this like a password. Never paste it anywhere except your own .env file."
  );
} catch (err) {
  console.error(`Could not read/convert ${filePath}:`, (err as Error).message);
  process.exit(1);
}
