import "dotenv/config";
import { listAllTools } from "../src/clawpumpClient.js";

// Usage: npx tsx scripts/listClawpumpTools.ts
// Prints every tool ClawPump's backend actually exposes right now, with
// its real name, description, and parameter schema. Use this to find the
// exact tool for attaching a custom strategy/skill to an agent, rather
// than guessing its name from marketing copy.
const apiKey = process.env.CLAWPUMP_API_KEY;

if (!apiKey) {
  console.error("CLAWPUMP_API_KEY is not set in .env — required for this.");
  process.exit(1);
}

listAllTools(apiKey)
  .then((tools) => {
    console.log(`Found ${tools.length} tools:\n`);

    // Surface anything that sounds skill/strategy-related first, since
    // that's almost certainly what we're looking for.
    const relevant = tools.filter((t) =>
      /skill|strategy|code|custom|prompt/i.test(t.name + " " + (t.description ?? ""))
    );

    if (relevant.length > 0) {
      console.log("=== Likely skill/strategy-related tools ===\n");
      for (const t of relevant) {
        console.log(`${t.name}`);
        console.log(`  ${t.description ?? "(no description)"}`);
        console.log(`  Schema: ${JSON.stringify(t.inputSchema)}\n`);
      }
      console.log("=== All other tools (names only) ===\n");
      for (const t of tools.filter((t) => !relevant.includes(t))) {
        console.log(`  ${t.name}`);
      }
    } else {
      console.log("No obviously skill/strategy-related tool names found. Full list:\n");
      for (const t of tools) {
        console.log(`${t.name}`);
        console.log(`  ${t.description ?? "(no description)"}`);
        console.log(`  Schema: ${JSON.stringify(t.inputSchema)}\n`);
      }
    }
  })
  .catch((err) => {
    console.error("Tool discovery failed:", err.message);
    console.error(
      "\nIf this is an auth or connection error, it likely means the token-exchange " +
        "flow or the MCP transport's auth header format needs adjusting — paste the " +
        "full error output back and we'll debug it from the actual response, not a guess."
    );
    process.exit(1);
  });
