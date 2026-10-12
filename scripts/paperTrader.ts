import "dotenv/config";

// Apply after dotenv, before importing the agent (which loads its config at
// module initialization). This command must never inherit live execution.
process.env.LIVE_TRADING = "false";
process.env.WATCHLIST_MINTS = "So11111111111111111111111111111111111111112";
process.env.NOVI_MINT = "";
process.env.CLAWPUMP_API_KEY = "";

console.log("SOL paper trader: simulated funds only. Press Ctrl+C to stop.");
console.log("Strategy periods count price polls; hourly backtests count hourly closes.");
console.log("Those are different timeframes even with identical period settings.");
await import("../src/agent.js");
