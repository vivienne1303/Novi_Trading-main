import type { Snapshot } from "../multiPerps/account.js";
import type { Book, Candle, Instrument, Plan, SpotRules, Stage } from "./config.js";
import { planTrade, twoClosesBelow } from "./strategy.js";
import { aggregateCandles } from "./indicators.js";

export interface SpotPosition {
  symbol: string; quantity: number; entry: number; cost: number; entryFee: number;
  openedAt: number; plan: Plan; originalCost: number; originalFee: number;
  exitProceeds: number; orderId: string;
  exitFixedPaid?: boolean;
}
export interface SpotState {
  cash: number; stage: Stage; position: SpotPosition | null;
  pending: { id: string; plan: Plan; quantity: number; createdAt: number; limit: number } | null;
  exitPending: { id: string; reason: string; createdAt: number } | null;
  books: Record<string, Book>; nextId: number; cooldownUntil: number; pauseUntil: number;
  day: string; dayEquity: number; dayHalted: boolean; entriesToday: number;
  consecutiveLosses: number; fees: number; slippage: number; closed: number; wins: number;
  grossProfit: number; grossLoss: number; peak: number; maxDrawdown: number;
  markets: Record<string, { pnl: number; fees: number; closed: number; wins: number }>;
  consumedSignals?: Record<string, number>; safetyHalted?: boolean;
  netFlows?: number; dayFlows?: number; losses?: number; breakevens?: number;
  regimes?: Record<string, { pnl: number; trades: number; wins: number }>;
}
const roundQty = (q: number, step: number) => Math.floor(q / step + 1e-9) * step;
export class SpotAccount {
  state: SpotState;
  events: object[] = [];
  constructor(readonly rules: SpotRules, state?: SpotState) {
    this.state = state ?? { cash: rules.balance, stage: "SCAN", position: null, pending: null,
      exitPending: null, books: {}, nextId: 1, cooldownUntil: 0, pauseUntil: 0,
      day: "", dayEquity: rules.balance, dayHalted: false, entriesToday: 0,
      consecutiveLosses: 0, fees: 0, slippage: 0, closed: 0, wins: 0, grossProfit: 0,
      grossLoss: 0, peak: rules.balance, maxDrawdown: 0,
      markets: Object.fromEntries(rules.symbols.map(s => [s, { pnl: 0, fees: 0, closed: 0, wins: 0 }])) };
  }
  event(type: string, details: object = {}) { this.events.push({ type, ...details }); }
  equity() {
    const p = this.state.position, q = p && this.state.books[p.symbol];
    return this.state.cash + (p && q ? p.quantity * q.bid * (1 - this.rules.slippage) *
      (1 - this.rules.fee - this.rules.extraRoundTripCost / 2) - (p.exitFixedPaid ? 0 : this.rules.meanReversion?.fixedExitCost ?? 0) : 0);
  }
  reconcile(now = Date.now()) {
    const s = this.state, p = s.position;
    if (!Number.isFinite(s.cash) || s.cash < -1e-8 || (p && (!(p.quantity > 0) ||
      ![p.cost, p.entryFee, p.entry, p.quantity].every(Number.isFinite) || !s.books[p.symbol]))) {
      throw new Error("Simulated balance/inventory mismatch; reconcile before any new order");
    }
    if (p && (![p.plan.stop, p.plan.target].every(Number.isFinite) || p.plan.stop <= 0 || p.plan.target <= p.plan.stop ||
      (this.rules.meanReversion && (p.plan.stop !== p.plan.frozenStop || p.plan.target !== p.plan.frozenTarget)))) {
      s.safetyHalted = true; this.requestExit("PROTECTION_INVALID", now);
      this.event("PROTECTION_FAILURE", { symbol: p.symbol, reason: "local paper barriers invalid; new entries halted and controlled exit queued" });
    }
  }
  fresh(q: Book | undefined, now: number) {
    return !!q && [q.time, q.bid, q.ask, q.bidQty, q.askQty].every(Number.isFinite) && q.bid > 0 &&
      q.ask >= q.bid && q.bidQty >= 0 && q.askQty >= 0 && Math.abs(now - q.time) <= this.rules.staleMs;
  }
  observe(books: Book[], now: number) {
    this.events = [];
    const before = this.equity();
    // Singapore has a stable UTC+8 offset; legacy pullback sessions retain UTC days.
    const day = new Date(now + (this.rules.meanReversion ? 8 * 3600000 : 0)).toISOString().slice(0, 10);
    if (day !== this.state.day) {
      this.state.day = day; this.state.dayEquity = before; this.state.dayFlows = 0; this.state.dayHalted = false; this.state.entriesToday = 0;
    }
    for (const q of books) if (this.fresh(q, now)) this.state.books[q.symbol] = q;
    this.risk(now);
    this.reconcile(now);
  }
  risk(now: number) {
    const s = this.state, equity = this.equity() - (s.netFlows ?? 0);
    s.peak = Math.max(s.peak, equity);
    s.maxDrawdown = Math.max(s.maxDrawdown, (s.peak - equity) / s.peak);
    if (this.equity() - (s.dayFlows ?? 0) <= s.dayEquity * (1 - this.rules.dailyLossPct)) s.dayHalted = true;
    if (s.stage === "COOLDOWN" && now >= Math.max(s.cooldownUntil, s.pauseUntil)) s.stage = "SCAN";
    if ((s.dayHalted || s.safetyHalted) && s.pending) this.cancelEntry("daily loss or protection limit");
  }
  // Simulated cash-flow adjustment only. No deposit/withdrawal API is called.
  cashFlow(amount: number, now: number) {
    if (!Number.isFinite(amount) || this.state.cash + amount < 0) throw new Error("Invalid simulated cash flow");
    this.observe([], now);
    this.state.cash += amount; this.state.netFlows = (this.state.netFlows ?? 0) + amount;
    this.state.dayFlows = (this.state.dayFlows ?? 0) + amount;
    this.event("SIMULATED_CASH_FLOW", { amount, time: now }); this.risk(now);
  }
  canEnter(now: number) {
    const s = this.state;
    return s.stage === "SCAN" && !s.position && !s.pending && !s.exitPending && !s.dayHalted && !s.safetyHalted &&
      s.entriesToday < this.rules.dailyEntries && now >= Math.max(s.pauseUntil, s.cooldownUntil) &&
      this.rules.symbols.every(symbol => this.fresh(s.books[symbol], now)) && Number.isFinite(this.rules.fee);
  }
  proposal(setup: Plan, instrument: Instrument, price?: number, availableQty = Infinity):
    { plan?: Plan; quantity?: number; value?: number; reason: string } {
    const r = this.rules, q = this.state.books[setup.symbol], equity = this.equity();
    if (!q) return { reason: "missing executable book" };
    const fixedEntry = r.meanReversion?.fixedEntryCost ?? 0, fixedExit = r.meanReversion?.fixedExitCost ?? 0;
    let value = Math.min(equity * r.capitalPct,
      (this.state.cash - (r.meanReversion?.reserveQuote ?? 0) - fixedEntry) / (1 + r.fee + r.extraRoundTripCost / 2));
    if (!(value > 0) || equity * r.riskPct <= fixedEntry + fixedExit) return { reason: "fixed costs/reserves exceed available risk budget" };
    const initial = planTrade(setup, q, r, price, value);
    if (!initial.plan) return { reason: initial.reason };
    const variableLoss = (initial.plan.costLoss ?? initial.plan.cost) - (fixedEntry + fixedExit) / value;
    value = Math.min(value, (equity * r.riskPct - fixedEntry - fixedExit) / (initial.plan.stopPct + variableLoss));
    const quantity = roundQty(Math.min(value / initial.plan.entry, instrument.maxQty, availableQty), instrument.qtyStep);
    value = quantity * initial.plan.entry;
    if (!(quantity > 0) || value < instrument.minAmount || quantity * initial.plan.stop < instrument.minAmount) return { reason: "minimum order amount prevents compliant size" };
    const final = planTrade(setup, q, r, price, value);
    if (!final.plan) return { reason: final.reason };
    if (value * (final.plan.stopPct + (final.plan.costLoss ?? final.plan.cost)) > equity * r.riskPct + 1e-8) return { reason: "rounded size exceeds stop-cost risk budget" };
    return { plan: final.plan, quantity, value, reason: final.reason };
  }
  submit(plan: Plan, instrument: Instrument, now: number): boolean {
    if (instrument.symbol !== plan.symbol || !this.rules.symbols.includes(plan.symbol)) {
      this.event("REJECT", { symbol: plan.symbol, reason: "instrument/market mismatch" }); return false;
    }
    if (this.rules.meanReversion) {
      const consumed = this.state.consumedSignals ??= {};
      if ((consumed[plan.symbol] ?? 0) >= plan.time) { this.event("REJECT", { symbol: plan.symbol, reason: "signal already consumed" }); return false; }
      consumed[plan.symbol] = plan.time;
    }
    if (!this.canEnter(now)) { this.event("REJECT", { symbol: plan.symbol, reason: "account risk, position, cooldown or stale data" }); return false; }
    const q = this.state.books[plan.symbol];
    if (this.rules.meanReversion) {
      const sized = this.proposal(plan, instrument);
      if (!sized.plan) { this.event("REJECT", { symbol: plan.symbol, reason: sized.reason }); return false; }
      const id = `paper-entry-${this.state.nextId++}`;
      this.state.pending = { id, plan: sized.plan, quantity: sized.quantity!, createdAt: now, limit: sized.plan.entry };
      this.state.stage = "ENTRY_PENDING";
      this.event("ENTRY_ORDER", { id, plan: sized.plan, quantity: sized.quantity, time: now }); return true;
    }
    const check = planTrade(plan, q, this.rules);
    if (!check.plan) { this.event("REJECT", { symbol: plan.symbol, reason: check.reason }); return false; }
    plan = check.plan;
    const equity = this.equity(), value = Math.min(equity * this.rules.riskPct / (plan.stopPct + plan.cost), equity * this.rules.capitalPct,
      this.state.cash / (1 + this.rules.fee));
    const quantity = roundQty(Math.min(value / plan.entry, instrument.maxQty), instrument.qtyStep);
    if (!(quantity > 0) || quantity * plan.entry < instrument.minAmount || quantity * plan.stop < instrument.minAmount) {
      this.event("REJECT", { symbol: plan.symbol, reason: "minimum order amount prevents compliant size" }); return false;
    }
    const id = `paper-entry-${this.state.nextId++}`;
    this.state.pending = { id, plan, quantity, createdAt: now, limit: plan.entry };
    this.state.stage = "ENTRY_PENDING";
    this.event("ENTRY_ORDER", { id, plan, quantity }); return true;
  }
  cancelEntry(reason: string) {
    if (this.state.pending) this.event("ENTRY_CANCEL", { id: this.state.pending.id, reason });
    this.state.pending = null;
    this.state.stage = this.state.position ? "POSITION_OPEN" : "SCAN";
  }
  fillEntry(q: Book | undefined, instrument: Instrument, now: number, availableQty?: number) {
    const s = this.state, order = s.pending;
    if (!order) return;
    if (this.rules.meanReversion && (order.plan.stop !== order.plan.frozenStop || order.plan.target !== order.plan.frozenTarget)) {
      s.safetyHalted = true; this.cancelEntry("immutable signal stop/target mismatch"); return;
    }
    if (now - order.createdAt >= this.rules.entryTimeoutMs) { this.cancelEntry(`${this.rules.entryTimeoutMs / 1000}-second deadline; no chasing`); return; }
    if (now - order.createdAt < this.rules.latencyMs || !this.fresh(q, now) ||
      q!.symbol !== order.plan.symbol || instrument.symbol !== order.plan.symbol) return;
    if (s.dayHalted || s.safetyHalted || now < s.pauseUntil || s.entriesToday >= this.rules.dailyEntries) { this.cancelEntry("account risk changed"); return; }
    const price = q!.ask * (1 + this.rules.slippage);
    if (price > order.limit) { this.event("ENTRY_WAIT", { id: order.id, reason: "price above fixed limit" }); return; }
    const meanSize = this.rules.meanReversion ? this.proposal(order.plan, instrument, price,
      Math.min(order.quantity, availableQty ?? q!.askQty * this.rules.bookParticipation)) : undefined;
    const checked = meanSize ?? planTrade(order.plan, q!, this.rules, price);
    if (!checked.plan) { this.cancelEntry(`cost recheck: ${checked.reason}`); return; }
    // Recheck sizing at fill; never increase the originally requested quantity.
    const equity = this.equity();
    const maxValue = Math.min(equity * this.rules.riskPct / (checked.plan.stopPct + checked.plan.cost), equity * this.rules.capitalPct,
      s.cash / (1 + this.rules.fee));
    const quantity = meanSize?.quantity ?? roundQty(Math.min(order.quantity, maxValue / price, availableQty ?? q!.askQty * this.rules.bookParticipation), instrument.qtyStep);
    if (!(quantity > 0) || quantity * price < instrument.minAmount || quantity * checked.plan.stop < instrument.minAmount) return;
    const cost = quantity * price, fee = cost * (this.rules.fee + this.rules.extraRoundTripCost / 2) + (this.rules.meanReversion?.fixedEntryCost ?? 0);
    s.cash -= cost + fee; s.fees += fee; s.slippage += quantity * (price - q!.ask);
    s.markets[order.plan.symbol].fees += fee;
    s.position = { symbol: order.plan.symbol, quantity, entry: price, cost, entryFee: fee,
      originalCost: cost, originalFee: fee, exitProceeds: 0, openedAt: now, plan: checked.plan, orderId: order.id };
    s.entriesToday++; s.pending = null; s.stage = "POSITION_OPEN";
    this.event("ENTRY_FILL", { id: order.id, symbol: order.plan.symbol, quantity, price, fee, plan: checked.plan, partial: quantity < order.quantity });
    if (quantity < order.quantity) this.event("ENTRY_CANCEL", { id: order.id, reason: "partial fill protected; remainder cancelled without averaging down" });
    if (this.rules.meanReversion) {
      const post = planTrade(order.plan, q!, this.rules, price, cost);
      const risk = cost * (checked.plan.stopPct + (post.plan?.costLoss ?? checked.plan.cost));
      if (!post.plan || risk > equity * this.rules.riskPct + 1e-8 ||
        checked.plan.stop !== order.plan.stop || checked.plan.target !== order.plan.target) {
        s.safetyHalted = true; this.requestExit("FILLED_ECONOMICS_INVALID", now);
      }
    }
    this.risk(now); this.reconcile(now);
  }
  requestExit(reason: string, now: number) {
    const s = this.state;
    if (!s.position || s.exitPending) return;
    if (s.pending) this.cancelEntry("exit takes priority");
    s.exitPending = { id: `paper-exit-${s.nextId++}`, reason, createdAt: now }; s.stage = "EXIT_PENDING";
    this.event("EXIT_ORDER", { ...s.exitPending, symbol: s.position.symbol });
  }
  manage(now: number, bars?: Candle[], completedSignalFrames?: Candle[]) {
    const s = this.state, p = s.position;
    if (!p || s.exitPending) return;
    const q = s.books[p.symbol];
    if (this.fresh(q, now)) {
      if (q.bid <= p.plan.stop) this.requestExit("STOP", now);
      else if (q.bid >= p.plan.target) this.requestExit("TARGET", now);
      else if (now - p.openedAt >= this.rules.maxHoldMs) this.requestExit("TIME_EXIT", now);
      else if ((bars || completedSignalFrames) && this.rules.meanReversion) {
        const completed = completedSignalFrames ?? aggregateCandles(bars!, this.rules.meanReversion.signalMinutes);
        if (completed.length && completed.at(-1)!.close < p.plan.signalLow!) this.requestExit("SIGNAL_LOW_EXIT", now);
      } else if (bars && twoClosesBelow(bars)) this.requestExit("EMA_EXIT", now);
    } else this.event("PROTECTION_WAIT", { symbol: p.symbol, reason: "stale book; cannot fabricate executable exit" });
  }
  fillExit(q: Book | undefined, instrument: Instrument, now: number, availableQty?: number, priceOverride?: number) {
    const s = this.state, p = s.position, order = s.exitPending;
    if (!p || !order || !this.fresh(q, now) || q!.symbol !== p.symbol || instrument.symbol !== p.symbol ||
      now - order.createdAt < this.rules.latencyMs) return;
    const raw = priceOverride ?? q!.bid, price = raw * (1 - this.rules.slippage);
    let quantity = roundQty(Math.min(p.quantity, availableQty ?? q!.bidQty * this.rules.bookParticipation), instrument.qtyStep);
    const remainder = Math.max(0, p.quantity - quantity);
    if (remainder > instrument.qtyStep * 0.5 && remainder * price < instrument.minAmount) {
      quantity = roundQty(Math.max(0, p.quantity - instrument.minAmount / price), instrument.qtyStep);
    }
    if (!(quantity > 0) || quantity * price < instrument.minAmount) {
      this.event("EXIT_WAIT", { id: order.id, reason: "minimum amount or executable liquidity; existing inventory remains protected locally" }); return;
    }
    const fee = quantity * price * (this.rules.fee + this.rules.extraRoundTripCost / 2) +
      (p.exitFixedPaid ? 0 : this.rules.meanReversion?.fixedExitCost ?? 0);
    p.exitFixedPaid = true;
    const proceeds = quantity * price - fee;
    s.cash += proceeds; s.fees += fee; s.slippage += quantity * (raw - price); s.markets[p.symbol].fees += fee;
    const fraction = Math.min(1, quantity / p.quantity);
    s.markets[p.symbol].pnl += proceeds - fraction * (p.cost + p.entryFee);
    p.cost *= 1 - fraction; p.entryFee *= 1 - fraction;
    p.quantity = Math.max(0, p.quantity - quantity); p.exitProceeds += proceeds;
    this.event("EXIT_FILL", { id: order.id, symbol: p.symbol, quantity, price, fee, reason: order.reason, partial: p.quantity > instrument.qtyStep * 0.5 });
    if (p.quantity <= instrument.qtyStep * 0.5) {
      const pnl = p.exitProceeds - p.originalCost - p.originalFee;
      s.closed++; s.markets[p.symbol].closed++;
      if (pnl > 0) { s.wins++; s.markets[p.symbol].wins++; s.grossProfit += pnl; s.consecutiveLosses = 0; }
      else if (pnl < 0) { s.grossLoss -= pnl; s.losses = (s.losses ?? 0) + 1; s.consecutiveLosses++; }
      else { s.consecutiveLosses = 0; s.breakevens = (s.breakevens ?? 0) + 1; }
      if (this.rules.meanReversion) {
        const adx = p.plan.indicators?.adx;
        const key = adx === undefined ? "unknown" : adx < 10 ? "ADX<10" : adx < 15 ? "ADX10-15" : "ADX15-20";
        const regime = (s.regimes ??= {})[key] ??= { pnl: 0, trades: 0, wins: 0 };
        regime.pnl += pnl; regime.trades++; if (pnl > 0) regime.wins++;
      }
      this.event("TRADE_CLOSED", { symbol: p.symbol, pnl, reason: order.reason, heldMs: now - p.openedAt });
      if (s.consecutiveLosses >= this.rules.lossStreak) { s.pauseUntil = now + this.rules.lossPauseMs; s.consecutiveLosses = 0; this.event("LOSS_STREAK_PAUSE", { until: s.pauseUntil }); }
      s.position = null; s.exitPending = null; s.stage = "COOLDOWN"; s.cooldownUntil = now + this.rules.cooldownMs;
    }
    this.risk(now); this.reconcile(now);
  }
  snapshot(now: number): Snapshot {
    const s = this.state, equity = this.equity(), p = s.position;
    return { time: now, equity, pnl: equity - this.rules.balance - (s.netFlows ?? 0),
      returnPct: ((equity - (s.netFlows ?? 0)) / this.rules.balance - 1) * 100,
      fees: s.fees, funding: 0, slippage: s.slippage, maxDrawdownPct: s.maxDrawdown * 100,
      positions: p ? 1 : 0, grossNotional: p ? p.quantity * s.books[p.symbol].bid : 0, closedTrades: s.closed,
      wins: s.wins, halted: s.dayHalted || !!s.safetyHalted || now < s.pauseUntil || s.entriesToday >= this.rules.dailyEntries,
      stale: this.rules.symbols.some(symbol => !this.fresh(s.books[symbol], now)),
      markets: Object.fromEntries(this.rules.symbols.map(symbol => {
        const m = s.markets[symbol];
        const unrealized = p?.symbol === symbol ? p.quantity * s.books[symbol].bid * (1 - this.rules.slippage) *
          (1 - this.rules.fee - this.rules.extraRoundTripCost / 2) - (p.exitFixedPaid ? 0 : this.rules.meanReversion?.fixedExitCost ?? 0) - p.cost - p.entryFee : 0;
        return [symbol, { pnl: m.pnl + unrealized, fees: m.fees, funding: 0, closedTrades: m.closed, wins: m.wins }];
      })) };
  }
  evidence() {
    const s = this.state, factor = s.grossLoss > 0 ? s.grossProfit / s.grossLoss : null;
    return { closedTrades: s.closed, profitFactor: factor, profitFactorUnbounded: s.grossLoss === 0 && s.grossProfit > 0,
      winRatePct: s.closed ? s.wins / s.closed * 100 : null, averageNetWin: s.wins ? s.grossProfit / s.wins : null,
      averageNetLoss: (s.losses ?? s.closed - s.wins) ? -s.grossLoss / (s.losses ?? s.closed - s.wins) : null,
      resultsByRegime: s.regimes ?? {},
      grossNetWinners: s.grossProfit, grossNetLosers: s.grossLoss, maxDrawdownPct: s.maxDrawdown * 100,
      minimumTradesPassed: s.closed >= 200, profitFactorPassed: s.grossLoss > 0 ? factor! > 1.2 : s.grossProfit > 0,
      drawdownPassed: s.maxDrawdown < 0.05, liveExecutionImplemented: false };
  }
}
