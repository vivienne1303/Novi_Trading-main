import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spotHash, spotRules, meanRules, type SpotRules } from "./config.js";
export { append, lastRecord } from "../multiPerps/storage.js";

export function spotDirectory(name: string) {
  if (!/^[a-zA-Z0-9_-]{1,60}$/.test(name)) throw new Error("Invalid spot session name");
  const dir = resolve("paper-logs", "spot", name); mkdirSync(dir, { recursive: true }); return dir;
}
export function freezeSpot(dir: string, requested?: SpotRules): { rules: SpotRules; hash: string } {
  const file = join(dir, "rules.json");
  if (!existsSync(file)) {
    const rules = requested ?? spotRules;
    writeFileSync(file, JSON.stringify({ hash: spotHash(rules), frozenAt: new Date().toISOString(), rules }, null, 2), { flag: "wx" });
  }
  const saved = JSON.parse(readFileSync(file, "utf8"));
  if (saved.hash !== spotHash(saved.rules) || ![spotRules, meanRules].some(r => spotHash(r) === saved.hash) ||
    (requested && saved.hash !== spotHash(requested))) throw new Error("Spot rules changed; create a new experiment");
  return saved;
}
