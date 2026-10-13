import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { spotDirectory, lastRecord, freezeSpot } from "../src/spotPullback/storage.js";
import { SpotAccount } from "../src/spotPullback/account.js";
import { runSpotBacktest } from "../src/spotPullback/backtest.js";
import { runSpotForward } from "../src/spotPullback/forward.js";
import { writeReport } from "../src/multiPerps/report.js";
import { meanRules } from "../src/spotPullback/config.js";

const [command, ...args] = process.argv.slice(2), options: Record<string, string> = {};
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--once") options.once = "true";
  else if (["--session", "--days", "--strategy"].includes(args[i]) && args[i + 1] && !args[i + 1].startsWith("--")) options[args[i].slice(2)] = args[++i];
  else throw new Error(`Invalid spot argument ${args[i]}`);
}
const dir = spotDirectory(options.session ?? "novi-spot-mean-v2");
if (!options.session && !options.strategy) options.strategy = "mean-reversion";
if (options.strategy) {
  if (options.strategy !== "mean-reversion") throw new Error("Strategy must be mean-reversion; omit to preserve a named existing session");
  freezeSpot(dir, meanRules);
}
if (command === "backtest") await runSpotBacktest(dir);
else if (command === "forward") await runSpotForward(dir, Number(options.days ?? 21), options.once === "true");
else if (command === "report") {
  const journal = join(dir, "forward.jsonl"), saved = lastRecord(journal), end = saved?.state.end ?? Date.now();
  const { rules } = freezeSpot(dir);
  const evidence = { historical: JSON.parse(readFileSync(join(dir, "backtest-results.json"), "utf8")).gate,
    forward: new SpotAccount(rules, saved?.state.account).evidence() };
  writeFileSync(join(dir, "forward-screening.json"), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify({ stage: saved?.state.account.stage,
    hourly: await writeReport(journal, join(dir, "forward-hourly"), 20000, Math.min(end, Date.now())), evidence }, null, 2));
} else if (command === "stop") {
  writeFileSync(join(dir, "stop.request"), "Stop requested\n"); console.log("Paper stop requested; saved positions and state are preserved.");
} else throw new Error("Spot command must be backtest, forward, report or stop");
