import "dotenv/config";
import { findAgentByName, listAutomations, deleteAutomation } from "../src/clawpumpRest.js";

// Usage:
//   npx tsx scripts/cancelAutomations.ts           (cancels ALL of Novi's automations)
//   npx tsx scripts/cancelAutomations.ts <id>       (cancels just that one)
//
// This calls ClawPump's delete endpoint directly — no chat message, no LLM
// interpreting a request. This is the reliable way to stop automations
// immediately, any time, from the command line.
const apiKey = process.env.CLAWPUMP_API_KEY;
const targetId = process.argv[2];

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
    console.log("Novi has no active automations to cancel.");
    return;
  }

  const toDelete = targetId ? automations.filter((a) => a.id === targetId) : automations;

  if (targetId && toDelete.length === 0) {
    console.error(`No automation found with id "${targetId}". Current automations:`);
    for (const a of automations) console.error(`  ${a.id} — ${a.name}`);
    process.exit(1);
  }

  for (const a of toDelete) {
    await deleteAutomation(apiKey!, a.id);
    console.log(`Cancelled: ${a.id} — ${a.name} (${a.triggerType} / ${a.actionType})`);
  }

  console.log(`\n${toDelete.length} automation(s) cancelled.`);
}

main().catch((err) => {
  console.error("Cancel failed:", err.message);
  process.exit(1);
});
