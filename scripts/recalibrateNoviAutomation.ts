import "dotenv/config";
import { loadConfig } from "../src/config.js";
import { recalibrateNoviAutomation } from "../src/clawpumpAutomationSync.js";
import { logger } from "../src/logger.js";

// Usage: npx tsx scripts/recalibrateNoviAutomation.ts
// Runs recalibrateNoviAutomation() immediately, then on a loop.
//
// IMPORTANT: each cycle sends one chat message to Novi, which costs a
// real chat turn. On the free tier, ClawPump allows only 3 free turns/day
// — the default interval (8 hours) respects that. If you're on a paid
// tier with funded credits, you can safely shorten AUTOMATION_SYNC_INTERVAL_MS
// in .env, but shorter intervals mean more real cost per day.

async function runCycle() {
  try {
    await recalibrateNoviAutomation();
  } catch (err) {
    logger.error(`Recalibration cycle failed: ${(err as Error).message}`);
  }
}

async function main() {
  const config = loadConfig();
  const hours = (config.automationSyncIntervalMs / (60 * 60 * 1000)).toFixed(1);
  logger.info(
    `Starting Novi automation recalibration loop. Interval: ${hours}h. ` +
      `Strategy mode: ${config.strategyMode}.`
  );
  logger.warn(
    "Each cycle costs one ClawPump chat turn. Free tier allows 3/day — " +
      "make sure AUTOMATION_SYNC_INTERVAL_MS leaves enough room, or fund credits " +
      "on a paid model if you want to run this more often."
  );

  await runCycle();
  setInterval(runCycle, config.automationSyncIntervalMs);
}

main().catch((err) => {
  logger.error(`Fatal error: ${(err as Error).message}`);
  process.exit(1);
});
