import { readFileSync, writeFileSync, existsSync } from "fs";

const STATE_FILE = "./.novi-checkpoint.json";

export interface CheckpointState {
  lastCheckpointValueUsdc: number;
  lastCheckpointAt: string; // ISO timestamp
  haltedPermanently: boolean;
  haltedReason: string | null;
  // Self-tuned parameter, persisted across cycles so it genuinely evolves
  // instead of resetting to the static .env default every run. Only used
  // in meanreversion mode. Starts at the .env default on the first cycle.
  adaptedBandMult?: number;
}

export function loadCheckpoint(): CheckpointState | null {
  if (!existsSync(STATE_FILE)) return null;
  try {
    return JSON.parse(readFileSync(STATE_FILE, "utf-8")) as CheckpointState;
  } catch {
    return null;
  }
}

export function saveCheckpoint(state: CheckpointState): void {
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), "utf-8");
}
