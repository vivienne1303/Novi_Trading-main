import { appendFileSync, existsSync, mkdirSync, readFileSync, openSync, readSync, closeSync, statSync } from "node:fs";
import { resolve, join } from "node:path";
import { fixedRules, breakoutRules, rulesHash, type Rules } from "./config.js";

export function sessionDirectory(name: string): string {
  if (!/^[a-zA-Z0-9_-]{1,60}$/.test(name)) throw new Error("Session must contain only letters, digits, underscores and hyphens");
  const dir = resolve("paper-logs", "multi", name);
  mkdirSync(dir, { recursive: true });
  return dir;
}
export function freeze(dir: string, requestedRules?: Rules): { rules: Rules; hash: string } {
  const path = join(dir, "rules.json");
  if (!existsSync(path)) {
    const rules = requestedRules ?? fixedRules;
    appendFileSync(path, JSON.stringify({ frozenAt: new Date().toISOString(), hash: rulesHash(rules), rules }, null, 2), { flag: "wx" });
  }
  const saved = JSON.parse(readFileSync(path, "utf8"));
  if (saved.hash !== rulesHash(saved.rules) || ![fixedRules, breakoutRules].some(r => rulesHash(r) === saved.hash) ||
      (requestedRules && saved.hash !== rulesHash(requestedRules))) {
    throw new Error("Frozen rules changed. Create a new session; do not overwrite the original experiment.");
  }
  return saved;
}
export function append(path: string, record: unknown) { appendFileSync(path, JSON.stringify(record) + "\n"); }
export function lastRecord(path: string): any | null {
  if (!existsSync(path) || statSync(path).size === 0) return null;
  const size = statSync(path).size, length = Math.min(size, 2 * 1024 * 1024);
  const fd = openSync(path, "r"), buffer = Buffer.alloc(length);
  try { readSync(fd, buffer, 0, length, size - length); } finally { closeSync(fd); }
  const lines = buffer.toString("utf8").split("\n");
  // A record is committed only after its newline. Ignore a crash-truncated tail.
  lines.pop();
  for (let i = lines.length - 1; i >= (size > length ? 1 : 0); i--) {
    try { return JSON.parse(lines[i]); } catch { /* truncated/invalid record */ }
  }
  throw new Error("No recoverable journal record");
}
