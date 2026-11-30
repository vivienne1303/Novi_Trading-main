import "dotenv/config";
import { configureSolPaperRunner } from "../src/paperRunner.js";

// Apply after dotenv, before importing the agent (which loads its config at
// module initialization). This command must never inherit live execution.
configureSolPaperRunner(process.argv.includes("--buy-now"));

console.log("SOL paper trader: simulated funds only. Press Ctrl+C to stop.");
console.log("Strategy periods count price polls; hourly backtests count hourly closes.");
console.log("Those are different timeframes even with identical period settings.");
if (process.env.PAPER_BUY_NOW === "true") {
  console.log("DEMO: request one immediate paper BUY at the first valid SOL quote, subject to risk limits.");
  console.log("This manual entry does not validate the strategy. Restarting resets the simulated account.");
}
await import("../src/agent.js");
