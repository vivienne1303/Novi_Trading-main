import "dotenv/config";
import { Connection, PublicKey } from "@solana/web3.js";
import { loadConfig } from "../src/config.js";
import { findAgentByName, chatWithAgent } from "../src/clawpumpRest.js";
import { getOnChainSolBalance, getOnChainUsdcBalance } from "../src/balanceCheck.js";
import { fetchBinanceCandlesRange } from "../src/backtest/fetchCandles.js";

// Usage: npx tsx scripts/setupNoviAutomation.ts
// Sends ONE chat message asking Novi to create a simple price automation
// for itself, using its own correctly-loaded tool schema — so we don't
// have to guess the automation's JSON shape. Run scripts/listAutomations.ts
// afterward to see exactly what got created.
//
// The trade size is computed as MAX_POSITION_PCT of Novi's ACTUAL current
// balance, not a hardcoded guess — this matters on a small portfolio,
// where a fixed dollar amount can accidentally be a huge fraction of it.
const apiKey = process.env.CLAWPUMP_API_KEY;

if (!apiKey) {
  console.error("CLAWPUMP_API_KEY is not set in .env.");
  process.exit(1);
}

async function main() {
  const config = loadConfig();
  const agent = await findAgentByName(apiKey!, "Novi");
  if (!agent) {
    console.error('Could not find an agent named "Novi" on this account. Check the name/case.');
    process.exit(1);
  }

  console.log(`Found Novi: id=${agent.id}, wallet=${agent.walletAddress}, status=${agent.status}`);

  const connection = new Connection(config.rpcUrl, "confirmed");
  const ownerPubkey = new PublicKey(agent.walletAddress);
  const [usdcBalance, solBalance] = await Promise.all([
    getOnChainUsdcBalance(connection, ownerPubkey),
    getOnChainSolBalance(connection, ownerPubkey),
  ]);

  const recentCandles = await fetchBinanceCandlesRange("SOLUSDT", "1m", 2);
  const currentSolPrice = recentCandles[recentCandles.length - 1].close;
  const portfolioValue = usdcBalance + solBalance * currentSolPrice;
  const tradeSizeUsdc = Math.max(1, portfolioValue * config.maxPositionPct);

  console.log(
    `Wallet: ${usdcBalance.toFixed(2)} USDC + ${solBalance.toFixed(4)} SOL ` +
      `(≈$${portfolioValue.toFixed(2)} total).`
  );
  console.log(
    `Trade size for this test: $${tradeSizeUsdc.toFixed(2)} ` +
      `(${(config.maxPositionPct * 100).toFixed(0)}% of current portfolio value).\n`
  );

  if (tradeSizeUsdc > usdcBalance) {
    console.error(
      `Computed trade size ($${tradeSizeUsdc.toFixed(2)}) exceeds your USDC balance ` +
        `($${usdcBalance.toFixed(2)}). Fund more USDC, or this automation won't be able to fire.`
    );
  }

  console.log("Sending setup instruction via chat (this can take up to a minute)...\n");

  const message =
    `Create a price automation on your own wallet for SOL: if SOL's price drops 2% from ` +
    `its current price, buy $${tradeSizeUsdc.toFixed(2)} of SOL. Set it up now and tell me ` +
    `the automation's ID and its exact configuration once created.`;

  const reply = await chatWithAgent(apiKey!, agent.id, message);
  console.log("Novi's reply:\n");
  console.log(reply);
  console.log("\nNow run: npx tsx scripts/listAutomations.ts");
  console.log("to see the exact stored schema of whatever it created.");
}

main().catch((err) => {
  console.error("Setup failed:", err.message);
  process.exit(1);
});
