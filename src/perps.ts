export type Side = "long" | "short";
export interface PerpPosition {
  side: Side;
  entry: number;
  quantity: number;
  margin: number;
  funding: number; // positive means paid, negative means received
  updatedAt: number;
}

/** Isolated-margin educational simulator. No wallet or execution imports. */
export class PaperPerps {
  position: PerpPosition | null = null;
  cash: number;
  constructor(balance = 1000, readonly fee = 0.0006, readonly maintenance = 0.005,
    readonly fundingPer8h = 0.0001, readonly slippage = 0.0005) {
    if (![balance, fee, maintenance, fundingPer8h, slippage].every(Number.isFinite) ||
      balance <= 0 || fee < 0 || fee >= 0.1 || maintenance <= 0 || maintenance >= 0.1 ||
      slippage < 0 || slippage >= 0.1) throw new Error("Invalid simulator settings");
    this.cash = balance;
  }
  private validPrice(price: number) {
    if (!Number.isFinite(price) || price <= 0) throw new Error("Invalid mark price");
  }
  open(side: Side, price: number, margin: number, leverage: number, now: number) {
    this.validPrice(price);
    if (this.position || !["long", "short"].includes(side) || !Number.isFinite(now) ||
      !Number.isFinite(margin) || margin <= 0 || !Number.isFinite(leverage) || leverage < 1 || leverage > 5) {
      throw new Error("Invalid entry (one position, leverage 1–5x)");
    }
    const notional = margin * leverage;
    const entryFee = notional * this.fee;
    if (margin + entryFee > this.cash) throw new Error("Insufficient paper cash");
    const entry = price * (1 + (side === "long" ? this.slippage : -this.slippage));
    this.cash -= margin + entryFee;
    this.position = { side, entry, quantity: notional / entry, margin, funding: 0, updatedAt: now };
  }
  pnl(price: number) {
    this.validPrice(price);
    const p = this.position;
    return p ? (price - p.entry) * p.quantity * (p.side === "long" ? 1 : -1) : 0;
  }
  equity(price: number) {
    this.validPrice(price);
    const p = this.position;
    return this.cash + (p ? Math.max(0, p.margin + this.pnl(price) - p.funding) : 0);
  }
  // Net equity if closed at this quote, including exit slippage and fees.
  liquidationEquity(price: number) {
    this.validPrice(price);
    const p = this.position;
    if (!p) return this.cash;
    const exit = price * (1 + (p.side === "long" ? -this.slippage : this.slippage));
    return this.cash + Math.max(0, p.margin + this.pnl(exit) - p.funding - p.quantity * exit * this.fee);
  }
  update(price: number, now: number, stop = 0.02, target = 0.04, netProfitTarget?: number): string | null {
    this.validPrice(price);
    if (netProfitTarget !== undefined && (!Number.isFinite(netProfitTarget) || netProfitTarget <= 0)) {
      throw new Error("Invalid net profit target");
    }
    const p = this.position;
    if (!p) return null;
    if (!Number.isFinite(now) || now < p.updatedAt) throw new Error("Invalid clock");
    // Continuous accrual approximation, not exchange settlement timestamps.
    p.funding += p.quantity * price * this.fundingPer8h *
      ((now - p.updatedAt) / 28_800_000) * (p.side === "long" ? 1 : -1);
    p.updatedAt = now;
    const collateral = p.margin + this.pnl(price) - p.funding;
    if (collateral <= p.quantity * price * (this.maintenance + this.fee)) {
      this.position = null; // simplified liquidation: entire isolated margin forfeited
      return "LIQUIDATED";
    }
    const move = (price / p.entry - 1) * (p.side === "long" ? 1 : -1);
    // Cash before opening includes the margin and entry fee already deducted.
    const tradeNet = this.liquidationEquity(price) -
      (this.cash + p.margin + p.quantity * p.entry * this.fee);
    const takeProfit = netProfitTarget === undefined ? move >= target : tradeNet >= netProfitTarget;
    if (move <= -stop || takeProfit) {
      const reason = move <= -stop ? "STOP" : "TARGET";
      this.close(price);
      return reason;
    }
    return null;
  }
  close(price: number) {
    this.validPrice(price);
    const p = this.position;
    if (!p) return;
    const exit = price * (1 + (p.side === "long" ? -this.slippage : this.slippage));
    this.cash += Math.max(0, p.margin + this.pnl(exit) - p.funding - p.quantity * exit * this.fee);
    this.position = null;
  }
}
