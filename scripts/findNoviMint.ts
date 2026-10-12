import "dotenv/config";
import { searchToken } from "../src/clawpumpClient.js";

// Usage: npx tsx scripts/findNoviMint.ts "Novi"
const query = process.argv[2] || "Novi";
const apiKey = process.env.CLAWPUMP_API_KEY;

if (!apiKey) {
  console.error("CLAWPUMP_API_KEY is not set in .env — required for this lookup.");
  process.exit(1);
}

searchToken(apiKey, query)
  .then((matches) => {
    if (matches.length === 0) {
      console.log(`No tokens found matching "${query}". Try the exact ticker.`);
      return;
    }
    console.log(`Matches for "${query}":\n`);
    for (const m of matches) {
      console.log(
        `${m.symbol.padEnd(10)} ${m.name.padEnd(20)} mint=${m.mint}` +
          (m.priceUsd ? `  price=$${m.priceUsd}` : "") +
          (m.marketCap ? `  mcap=$${m.marketCap.toLocaleString()}` : "")
      );
    }
    console.log("\nCopy the correct mint address into WATCHLIST_MINTS / NOVI_MINT in .env");
  })
  .catch((err) => {
    console.error("Lookup failed:", err.message);
    process.exit(1);
  });
