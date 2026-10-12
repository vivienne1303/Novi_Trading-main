import type { ClosedTrade, Position } from "./types.js";

/**
 * Simulated wallet. Nothing here touches the real Solana network — it
 * models balances and fills against live market prices so the agent's
 * behavior is realistic without risking real funds.
 *
 * Every closed trade has an assumed round-trip DEX cost (LP fee + slippage
 * estimate) deducted from its proceeds, so paper/backtest P&L reflects
 * realistic net-of-cost results, not just gross price movement. Live
 * trades pay this cost for real via the actual swap; this makes the
 * simulated ledger match that reality instead of overstating performance.
 */
export class PaperPortfolio {
  public cashUsdc: number;
  public readonly openPositions: Map<string, Position> = new Map();
  public readonly closedTrades: ClosedTrade[] = [];

  constructor(startingBalanceUsdc: number) {
    this.cashUsdc = startingBalanceUsdc;
  }

  totalEquity(currentPrices: Map<string, number>): number {
    let equity = this.cashUsdc;
    for (const pos of this.openPositions.values()) {
      const price = currentPrices.get(pos.mint) ?? pos.entryPrice;
      equity += pos.quantity * price;
    }
    return equity;
  }

  openPosition(
    mint: string,
    price: number,
    sizeUsdc: number,
    stopLossPct: number,
    trailingStopPct: number,
    now: number,
    takeProfitPct = 0
  ): Position | null {
    if (sizeUsdc > this.cashUsdc || this.openPositions.has(mint)) return null;

    const quantity = sizeUsdc / price;
    const position: Position = {
      mint,
      entryPrice: price,
      size: sizeUsdc,
      quantity,
      openedAt: now,
      stopLossPrice: price * (1 - stopLossPct), // hard floor, never loosens
      takeProfitPrice: takeProfitPct > 0 ? price * (1 + takeProfitPct) : undefined,
      highWaterMark: price,
      trailingStopPct,
    };

    this.cashUsdc -= sizeUsdc;
    this.openPositions.set(mint, position);
    return position;
  }

  /**
   * `dexSwapCostPct` is the assumed ROUND-TRIP cost (covers both the entry
   * and exit swap combined) as a fraction of position size — e.g. 0.006
   * for an assumed 0.6% total. It's subtracted from proceeds here so it
   * only has to be modeled once, at close, rather than split awkwardly
   * across both legs.
   */
  closePosition(
    mint: string,
    exitPrice: number,
    reason: ClosedTrade["closeReason"],
    now: number,
    dexSwapCostPct: number
  ): ClosedTrade | null {
    const position = this.openPositions.get(mint);
    if (!position) return null;

    const grossProceeds = position.quantity * exitPrice;
    const costUsdc = position.size * dexSwapCostPct;
    const netProceeds = grossProceeds - costUsdc;

    const pnlUsdc = netProceeds - position.size;
    const pnlPct = pnlUsdc / position.size;

    this.cashUsdc += netProceeds;
    this.openPositions.delete(mint);

    const closed: ClosedTrade = {
      ...position,
      exitPrice,
      closedAt: now,
      pnlUsdc,
      pnlPct,
      closeReason: reason,
    };
    this.closedTrades.push(closed);
    return closed;
  }

  /**
   * Checks an open position against its exit rules:
   *  - the hard stop-loss, set at entry and never loosened — the absolute
   *    worst case for this trade.
   *  - an optional fixed take-profit target (takeProfitPrice), if one was set.
   *  - an optional trailing stop that rises with the position's high-water
   *    mark. Set trailingStopPct to 0 to disable it (static price automations
   *    can't trail, so breakout mode runs without one).
   * Whichever stop is currently higher (tighter) is the one that's active.
   * Updates the position's high-water mark in place as a side effect.
   */
  checkExitTriggers(
    mint: string,
    currentPrice: number
  ): "STOP_LOSS" | "TRAILING_STOP" | "TAKE_PROFIT" | null {
    const pos = this.openPositions.get(mint);
    if (!pos) return null;

    if (currentPrice > pos.highWaterMark) {
      pos.highWaterMark = currentPrice;
    }

    if (pos.takeProfitPrice !== undefined && currentPrice >= pos.takeProfitPrice) {
      return "TAKE_PROFIT";
    }

    const trailingActive = pos.trailingStopPct > 0;
    const trailingStopPrice = trailingActive ? pos.highWaterMark * (1 - pos.trailingStopPct) : 0;
    const effectiveStop = Math.max(pos.stopLossPrice, trailingStopPrice);

    if (currentPrice <= effectiveStop) {
      return trailingStopPrice > pos.stopLossPrice ? "TRAILING_STOP" : "STOP_LOSS";
    }
    return null;
  }
}
