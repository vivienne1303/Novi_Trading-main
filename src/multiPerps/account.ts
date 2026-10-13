import type { EntryPlan, Funding, Quote, Rules } from "./config.js";

export interface Position {
  symbol: string; side: "long" | "short"; entry: number; quantity: number;
  margin: number; openedAt: number; funding: number; fundingThrough: number;
  nextFundingTime?: number;
  exit?: EntryPlan; favourableMark?: number;
}
export interface AccountState {
  cash: number; positions: Record<string, Position>; quotes: Record<string, Quote>;
  fees: number; funding: number; slippage: number; peak: number; maxDrawdown: number;
  day: string; dayEquity: number; dayHalted: boolean; halted: boolean;
  cooldowns: Record<string, number>; closed: number; wins: number;
  markets: Record<string, { realizedPnl: number; fees: number; funding: number; closed: number; wins: number }>;
}
export interface Snapshot {
  time: number; equity: number; pnl: number; returnPct: number; fees: number; funding: number;
  slippage: number; maxDrawdownPct: number; positions: number; grossNotional: number;
  closedTrades: number; wins: number; halted: boolean; stale: boolean;
  markets: Record<string, { pnl: number; fees: number; funding: number; closedTrades: number; wins: number }>;
}
export class SharedPerps {
  readonly state: AccountState;
  events: string[] = [];
  constructor(readonly rules: Rules, state?: AccountState) {
    this.state = state ?? { cash: rules.balance, positions: {}, quotes: {}, fees: 0, funding: 0,
      slippage: 0, peak: rules.balance, maxDrawdown: 0, day: "", dayEquity: rules.balance,
      dayHalted: false, halted: false, cooldowns: {}, closed: 0, wins: 0,
      markets: Object.fromEntries(rules.symbols.map(s => [s, { realizedPnl: 0, fees: 0, funding: 0, closed: 0, wins: 0 }])) };
  }
  pnl(p: Position, price: number) { return p.quantity * (price - p.entry) * (p.side === "long" ? 1 : -1); }
  equity() {
    return this.state.cash + Object.values(this.state.positions).reduce((sum, p) => {
      const q = this.state.quotes[p.symbol];
      if (!q) throw new Error(`Missing mark for ${p.symbol}`);
      const exit = (p.side === "long" ? q.bid : q.ask) * (1 + (p.side === "long" ? -1 : 1) * this.rules.slippage);
      return sum + Math.max(0, p.margin + this.pnl(p, exit) - p.funding - p.quantity * exit * this.rules.fee);
    }, 0);
  }
  grossNotional() {
    return Object.values(this.state.positions).reduce((sum, p) => sum + p.quantity * this.state.quotes[p.symbol].mark, 0);
  }
  funding(event: Funding) {
    if (![event.time, event.mark, event.rate].every(Number.isFinite) || event.mark <= 0) throw new Error("Invalid funding event");
    const p = this.state.positions[event.symbol];
    if (!p || event.time <= p.openedAt || event.time <= p.fundingThrough) return;
    const cost = p.quantity * event.mark * event.rate * (p.side === "long" ? 1 : -1);
    p.funding += cost;
    p.fundingThrough = event.time;
    this.state.funding += cost;
    this.state.markets[event.symbol].funding += cost;
    this.events.push(`FUNDING ${event.symbol} ${cost.toFixed(4)}`);
  }
  close(symbol: string, now: number, reason: string) {
    const p = this.state.positions[symbol], q = this.state.quotes[symbol];
    if (!p || !q) return;
    const raw = p.side === "long" ? q.bid : q.ask;
    const price = raw * (1 + (p.side === "long" ? -1 : 1) * this.rules.slippage);
    const fee = p.quantity * price * this.rules.fee;
    this.state.fees += fee;
    this.state.markets[symbol].fees += fee;
    this.state.slippage += p.quantity * Math.abs(raw - price);
    const proceeds = Math.max(0, p.margin + this.pnl(p, price) - p.funding - fee);
    this.state.cash += proceeds;
    this.state.closed++;
    const netPnl = proceeds - p.margin - p.quantity * p.entry * this.rules.fee;
    this.state.markets[symbol].realizedPnl += netPnl;
    this.state.markets[symbol].closed++;
    if (netPnl > 0) { this.state.wins++; this.state.markets[symbol].wins++; }
    delete this.state.positions[symbol];
    this.state.cooldowns[symbol] = now + this.rules.cooldownMs;
    this.events.push(`${reason} ${symbol} ${p.side}`);
  }
  update(quotes: Quote[], funding: Funding[], now: number) {
    this.events = [];
    if (new Set(quotes.map(q => q.symbol)).size !== this.rules.symbols.length ||
      this.rules.symbols.some(s => !quotes.some(q => q.symbol === s))) throw new Error("Incomplete market snapshot");
    for (const q of quotes) {
      if (![q.time, q.mark, q.bid, q.ask].every(Number.isFinite) || q.mark <= 0 || q.bid <= 0 || q.ask < q.bid ||
          Math.abs(now - q.time) > this.rules.staleMs) throw new Error(`Stale or invalid quote ${q.symbol}`);
    }
    const previousEquity = this.equity();
    for (const q of quotes) this.state.quotes[q.symbol] = q;
    // Previous observed net equity is the day-boundary approximation.
    const day = new Date(now).toISOString().slice(0, 10);
    if (day !== this.state.day) {
      this.state.day = day; this.state.dayEquity = previousEquity; this.state.dayHalted = false;
    }
    for (const event of [...funding].sort((a, b) => a.time - b.time)) {
      if (event.time > now) throw new Error("Future funding event");
      this.funding(event);
    }
    for (const p of Object.values(this.state.positions)) {
      const q = this.state.quotes[p.symbol];
      if (q.nextFundingTime !== undefined) p.nextFundingTime = q.nextFundingTime;
      const collateral = p.margin + this.pnl(p, q.mark) - p.funding;
      if (collateral <= p.quantity * q.mark * (this.rules.maintenance + this.rules.fee)) {
        // Simplified isolated liquidation forfeits the remaining position margin.
        delete this.state.positions[p.symbol]; this.state.closed++;
        this.state.markets[p.symbol].closed++;
        this.state.markets[p.symbol].realizedPnl -= p.margin + p.quantity * p.entry * this.rules.fee;
        this.state.cooldowns[p.symbol] = now + this.rules.cooldownMs;
        this.events.push(`LIQUIDATED ${p.symbol}`);
        continue;
      }
      const move = (q.mark / p.entry - 1) * (p.side === "long" ? 1 : -1);
      const stop = p.exit?.stop ?? this.rules.stop, target = p.exit?.target ?? this.rules.target;
      p.favourableMark = p.side === "long" ? Math.max(p.favourableMark ?? p.entry, q.mark) : Math.min(p.favourableMark ?? p.entry, q.mark);
      const peakMove = (p.favourableMark / p.entry - 1) * (p.side === "long" ? 1 : -1);
      if (move <= -stop || move >= target) this.close(p.symbol, now, move < 0 ? "STOP" : "TARGET");
      else if (p.exit?.trail && peakMove >= stop && peakMove - move >= p.exit.trail) this.close(p.symbol, now, "TRAIL");
      else if (p.exit?.maxHoldMs && now - p.openedAt >= p.exit.maxHoldMs) this.close(p.symbol, now, "TIME_EXIT");
    }
    this.risk(now);
  }
  risk(now: number) {
    const equity = this.equity();
    this.state.peak = Math.max(this.state.peak, equity);
    const dd = (this.state.peak - equity) / this.state.peak;
    this.state.maxDrawdown = Math.max(this.state.maxDrawdown, dd);
    if (dd >= this.rules.maxDrawdownPct) this.state.halted = true;
    if (equity <= this.state.dayEquity * (1 - this.rules.maxDailyLossPct)) this.state.dayHalted = true;
    if (this.state.halted || this.state.dayHalted) {
      for (const symbol of Object.keys(this.state.positions)) this.close(symbol, now, "ACCOUNT_RISK_EXIT");
    } else {
      const usedMargin = Object.values(this.state.positions).reduce((sum, p) => sum + p.margin, 0);
      if (this.grossNotional() > equity * this.rules.maxGrossNotionalPct || usedMargin > equity * this.rules.maxMarginPct) {
        for (const symbol of Object.keys(this.state.positions)) this.close(symbol, now, "EXPOSURE_EXIT");
      }
    }
  }
  open(symbol: string, side: "long" | "short", now: number, plan?: EntryPlan): boolean {
    const s = this.state, r = this.rules, q = s.quotes[symbol];
    if (!r.symbols.includes(symbol) || !q || now - q.time > r.staleMs || s.halted || s.dayHalted ||
        s.positions[symbol] || now < (s.cooldowns[symbol] ?? 0) || Object.keys(s.positions).length >= r.maxPositions) return false;
    if (r.strategy && (!plan || plan.side !== side || ![plan.stop, plan.target, plan.trail, plan.maxHoldMs].every(Number.isFinite) ||
      plan.stop <= 0 || plan.target <= 0 || plan.trail < 0 || plan.maxHoldMs <= 0 ||
      Object.values(s.positions).filter(p => p.side === side).length >= r.strategy.maxSameSide ||
      (q.ask - q.bid) / q.mark > r.strategy.maxSpread)) return false;
    const equity = this.equity();
    const notional = r.strategy ? Math.min(equity * r.marginPct * r.leverage,
      equity * r.strategy.riskPct / (plan!.stop + 2 * (r.fee + r.slippage) + (q.ask - q.bid) / q.mark)) : equity * r.marginPct * r.leverage;
    const margin = notional / r.leverage;
    const raw = side === "long" ? q.ask : q.bid;
    const entry = raw * (1 + (side === "long" ? 1 : -1) * r.slippage);
    const quantity = notional / entry, fee = notional * r.fee;
    const usedMargin = Object.values(s.positions).reduce((sum, p) => sum + p.margin, 0);
    // Evaluate exposure against post-entry estimated net equity, including both sides' costs.
    const exit = (side === "long" ? q.bid : q.ask) * (1 + (side === "long" ? -1 : 1) * r.slippage);
    const postEquity = equity - fee + quantity * (exit - entry) * (side === "long" ? 1 : -1) - quantity * exit * r.fee;
    if (margin + fee > s.cash || usedMargin + margin > postEquity * r.maxMarginPct ||
        this.grossNotional() + quantity * q.mark > postEquity * r.maxGrossNotionalPct) return false;
    s.cash -= margin + fee; s.fees += fee; s.slippage += quantity * Math.abs(entry - raw);
    s.markets[symbol].fees += fee;
    s.positions[symbol] = { symbol, side, entry, quantity, margin, openedAt: now, funding: 0,
      fundingThrough: now, nextFundingTime: q.nextFundingTime, ...(r.strategy ? { exit: plan, favourableMark: entry } : {}) };
    this.events.push(`OPEN ${symbol} ${side} notional=${notional.toFixed(2)}`);
    this.risk(now);
    return true;
  }
  snapshot(now: number): Snapshot {
    const equity = this.equity();
    return { time: now, equity, pnl: equity - this.rules.balance, returnPct: (equity / this.rules.balance - 1) * 100,
      fees: this.state.fees, funding: this.state.funding, slippage: this.state.slippage,
      maxDrawdownPct: this.state.maxDrawdown * 100, positions: Object.keys(this.state.positions).length,
      grossNotional: this.grossNotional(), closedTrades: this.state.closed, wins: this.state.wins,
      halted: this.state.halted || this.state.dayHalted,
      stale: this.rules.symbols.some(s => !this.state.quotes[s] || now - this.state.quotes[s].time > this.rules.staleMs),
      markets: Object.fromEntries(this.rules.symbols.map(symbol => {
        const market = this.state.markets[symbol], p = this.state.positions[symbol], q = this.state.quotes[symbol];
        let pnl = market.realizedPnl;
        if (p) {
          const exit = (p.side === "long" ? q.bid : q.ask) * (1 + (p.side === "long" ? -1 : 1) * this.rules.slippage);
          pnl += Math.max(0, p.margin + this.pnl(p, exit) - p.funding - p.quantity * exit * this.rules.fee) - p.margin - p.quantity * p.entry * this.rules.fee;
        }
        return [symbol, { pnl, fees: market.fees, funding: market.funding, closedTrades: market.closed, wins: market.wins }];
      })) };
  }
}
