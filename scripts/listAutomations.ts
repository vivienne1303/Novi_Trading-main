import "dotenv/config";
import { findAgentByName, listAutomations } from "../src/clawpumpRest.js";

// Usage: npx tsx scripts/listAutomations.ts
// Prints the raw, exact JSON of every automation on Novi's agent — this
// is how we discover the real schema instead of guessing it.
const apiKey = process.env.CLAWPUMP_API_KEY;

if (!apiKey) {
  console.error("CLAWPUMP_API_KEY is not set in .env.");
  process.exit(1);
}

async function main() {
  const agent = await findAgentByName(apiKey!, "Novi");
  if (!agent) {
    console.error('Could not find an agent named "Novi" on this account.');
    process.exit(1);
  }

  const automations = await listAutomations(apiKey!, agent.id);

  if (automations.length === 0) {
    console.log("No automations found for Novi yet. Run scripts/setupNoviAutomation.ts first.");
    return;
  }

  console.log(`Found ${automations.length} automation(s) on Novi:\n`);
  for (const a of automations) {
    console.log(JSON.stringify(a, null, 2));
    console.log("---");
  }
}

main().catch((err) => {
  console.error("Failed to list automations:", err.message);
  process.exit(1);
});
