import { join } from "node:path";
import { freeze, sessionDirectory, lastRecord } from "../src/multiPerps/storage.js";
import { runHoldouts, olderHoldouts } from "../src/multiPerps/holdout.js";
import { BybitPublic } from "../src/multiPerps/provider.js";
import { breakoutRules } from "../src/multiPerps/config.js";
import { runForward } from "../src/multiPerps/forward.js";
import { writeReport } from "../src/multiPerps/report.js";

const [command, ...args] = process.argv.slice(2);
const options: Record<string, string> = {};
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--once") options.once = "true";
  else if (args[i] === "--older-holdouts") options.older = "true";
  else if (["--session", "--days", "--strategy"].includes(args[i]) && args[i + 1] && !args[i + 1].startsWith("--")) options[args[i].slice(2)] = args[++i];
  else throw new Error(`Unknown argument ${args[i]}`);
}
const dir = sessionDirectory(options.session ?? "novi-breakout-v2");
if (!options.session && !options.strategy) options.strategy = "breakout";
if (options.strategy) {
  if (options.strategy !== "breakout") throw new Error("Strategy must be breakout; omit it to retain the existing frozen strategy");
  freeze(dir, breakoutRules);
}
if (command === "holdout") await runHoldouts(dir, new BybitPublic(), options.older ? olderHoldouts : undefined);
else if (command === "forward") await runForward(dir, Number(options.days ?? 21), options.once === "true");
else if (command === "report") {
  const { rules } = freeze(dir);
  const journal = join(dir, "forward.jsonl");
  const end = lastRecord(journal)?.state?.end ?? Date.now();
  console.log(JSON.stringify(await writeReport(journal, join(dir, "forward-hourly"), rules.pollMs * 3, Math.min(Date.now(), end)), null, 2));
} else throw new Error("Command must be holdout, forward or report");
