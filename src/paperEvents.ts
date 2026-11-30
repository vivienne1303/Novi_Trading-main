import type { PricePoint } from "./types.js";

export interface PaperDecision {
  action: "WARMUP" | "HOLD" | "SKIP" | "BUY" | "SELL";
  reason: string;
  time: number;
}

export interface PaperFill {
  side: "BUY" | "SELL";
  price: number;
  quantity: number;
  time: number;
}

export type PaperEvent =
  | { type: "quote"; quote: PricePoint }
  | { type: "decision"; decision: PaperDecision }
  | { type: "fill"; fill: PaperFill }
  | { type: "balance"; cash: number; equity: number };
