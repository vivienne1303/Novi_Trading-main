import { readFileSync, writeFileSync, existsSync, renameSync } from "fs";

const FILE = process.env.WEEK_STATE_FILE || "./.novi-week.json";

export type Phase =
  | "flat" // no position; may enter if the trend allows
  | "entering" // buy sent, fill not yet seen on-chain — NEVER send another buy in this phase
  | "open" // fill confirmed, exits not yet placed
  | "protected" // stop + take-profit automations are live
  | "exiting" // market sell sent, not yet seen on-chain
  | "done"; // week over

export interface WeekState {
  version: 1;
  startedAt: string;
  endsAt: string;
  phase: Phase;
  baselineSol?: number; // wallet SOL right before our buy (funded SOL we must never sell)
  baselineUsdc?: number;
  pending?: { sentAt: string; expectedQty: number; usdc: number; refPrice: number };
  position?: { qtySol: number; entryPrice: number; usdcSpent: number; openedAt: string };
  exits?: { stop: number; takeProfit: number; automationIds: string[]; placedAt: string };
  chat: { day: string; count: number };
  trades: { openedAt: string; closedAt: string; entryPrice: number; qtySol: number; usdcSpent: number; usdcBack: number; how: string }[];
  log: string[];
}

export function newWeek(nowMs: number, days: number): WeekState {
  return {
    version: 1,
    startedAt: new Date(nowMs).toISOString(),
    endsAt: new Date(nowMs + days * 86_400_000).toISOString(),
    phase: "flat",
    chat: { day: "", count: 0 },
    trades: [],
    log: [],
  };
}

export function loadWeek(): WeekState | null {
  if (!existsSync(FILE)) return null;
  return JSON.parse(readFileSync(FILE, "utf-8")) as WeekState;
}

export function saveWeek(s: WeekState): void {
  // write-then-rename so a crash mid-write can't leave a half-written file
  writeFileSync(`${FILE}.tmp`, JSON.stringify(s, null, 2), "utf-8");
  renameSync(`${FILE}.tmp`, FILE);
}

export function note(s: WeekState, msg: string): void {
  s.log.push(`${new Date().toISOString()} ${msg}`);
  if (s.log.length > 200) s.log.splice(0, s.log.length - 200);
}

export function chatTurnsUsedToday(s: WeekState, nowMs: number): number {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  return s.chat.day === day ? s.chat.count : 0;
}

export function recordChatTurn(s: WeekState, nowMs: number): void {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  if (s.chat.day !== day) s.chat = { day, count: 0 };
  s.chat.count++;
}
