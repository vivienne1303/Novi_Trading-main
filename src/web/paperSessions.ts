import { fork, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { PaperDecision, PaperEvent, PaperFill } from "../paperEvents.js";
import type { PricePoint } from "../types.js";

const startingCash = 1000;
const idleTimeoutMs = 5 * 60_000;
const sessions = new Map<string, PaperSession>();

interface PaperSession {
  worker?: ChildProcess;
  status: "running" | "stopping" | "stopped" | "failed";
  lastSeen: number;
  quote: PricePoint | null;
  decisions: PaperDecision[];
  fills: PaperFill[];
  cash: number;
  equity: number;
}

setInterval(() => {
  for (const [token, session] of sessions) {
    if (Date.now() - session.lastSeen < idleTimeoutMs) continue;
    if (session.worker) stop(session);
    else sessions.delete(token);
  }
}, 30_000).unref();

function stop(session: PaperSession): void {
  if (session.status !== "running" || !session.worker) return;
  session.status = "stopping";
  session.worker.kill();
}

export function paperSession(method: string | undefined, cookie: string, operation: string, maxWorkers: number) {
  let token = /(?:^|;\s*)novi_paper=([a-f0-9]{64})(?:;|$)/.exec(cookie)?.[1];
  let session = token ? sessions.get(token) : undefined;
  let setCookie: string | undefined;
  if (method === "POST" && operation === "start") {
    if (!session?.worker) {
      if ((!session && sessions.size >= 32) ||
          [...sessions.values()].filter((item) => item.worker).length >= maxWorkers) {
        return { status: 429, data: { error: "Paper session capacity reached. Try again later." } };
      }
      if (!session) {
        token = randomBytes(32).toString("hex");
        setCookie = `novi_paper=${token}; HttpOnly; SameSite=Strict; Path=/api/paper`;
      }
      const account: PaperSession = {
        status: "running", lastSeen: Date.now(), quote: null, decisions: [], fills: [],
        cash: startingCash, equity: startingCash,
      };
      // Give the isolated worker only public feed configuration and simulated cash.
      // Point dotenv at a directory so the child cannot read the server's .env.
      const worker = fork(new URL("./paperWorker.js", import.meta.url), [], {
        env: {
          SystemRoot: process.env.SystemRoot,
          DOTENV_CONFIG_PATH: fileURLToPath(new URL(".", import.meta.url)),
          LIVE_TRADING: "false",
          PAPER_BUY_NOW: "false",
          WALLET_SECRET_KEY: "",
          JUPITER_API_KEY: "",
          CLAWPUMP_API_KEY: "",
          STARTING_BALANCE_USDC: String(startingCash),
        },
        execArgv: [],
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      account.worker = worker;
      worker.on("message", (event: PaperEvent) => {
        if (account.status !== "running") return;
        switch (event.type) {
          case "quote": account.quote = event.quote; break;
          case "balance": account.cash = event.cash; account.equity = event.equity; break;
          case "decision": account.decisions = [event.decision, ...account.decisions].slice(0, 20); break;
          case "fill": account.fills = [event.fill, ...account.fills].slice(0, 50); break;
        }
      });
      worker.on("error", () => {
        if (!worker.pid) account.status = "failed";
      });
      worker.once("close", () => {
        account.status = account.status === "stopping" ? "stopped" : "failed";
        account.worker = undefined;
      });
      sessions.set(token!, account);
      session = account;
    }
  } else if (method === "POST" && operation === "stop") {
    if (session) stop(session);
  } else if (method !== "GET" || operation !== "state") {
    return { status: 405, data: { error: "Unsupported paper session operation." } };
  }
  if (!session) return { status: 200, data: { status: "idle" } };
  session.lastSeen = Date.now();
  const { status, quote, decisions, fills, cash, equity } = session;
  return { status: 200, setCookie, data: { status, quote, decisions, fills, cash, equity } };
}
