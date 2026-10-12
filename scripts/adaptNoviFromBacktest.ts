import "dotenv/config";
import { loadConfig } from "../src/config.js";
import { adaptNoviFromBacktest } from "../src/clawpumpAdaptiveSync.js";
import { logger } from "../src/logger.js";

// Usage: npx tsx scripts/adaptNoviFromBacktest.ts
//
// Each cycle: checks the hard-stop first, then (if not halted) runs a real
// backtest and sends the results to Novi via chat, asking it to analyze
// patterns and adjust its own automations within hard safety bounds.
//
// IMPORTANT: this replaces scripts/recalibrateNoviAutomation.ts — don't
// run both at once, they'll fight over the same automations.
//
// Each cycle costs one ClawPump chat turn. Free tier allows 3/day — the
// default interval (8 hours) respects that.

async function runCycle() {
  try {
    await adaptNoviFromBacktest();
  } catch (err) {
    logger.error(`Adaptive cycle failed: ${(err as Error).message}`);
  }
}

async function main() {
  const config = loadConfig();
  const hours = (config.automationSyncIntervalMs / (60 * 60 * 1000)).toFixed(1);
  logger.info(
    `Starting Novi backtest-adaptive loop. Interval: ${hours}h. ` +
      `Hard stop: ${(config.hardStopPctOfLastCheckpoint * 100).toFixed(0)}% of last checkpoint value.`
  );
  logger.warn(
    "Each cycle costs one ClawPump chat turn. Free tier allows 3/day. " +
      "The hard-stop check only runs once per cycle — it cannot react in real time between cycles."
  );

  await runCycle();
  setInterval(runCycle, config.automationSyncIntervalMs);
}

main().catch((err) => {
  logger.error(`Fatal error: ${(err as Error).message}`);
  process.exit(1);
});
