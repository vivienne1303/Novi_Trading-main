import "dotenv/config";
import { Connection, PublicKey } from "@solana/web3.js";
import { loadConfig } from "../src/config.js";
import { getOnChainSolBalance, getOnChainUsdcBalance } from "../src/balanceCheck.js";
import { findAgentByName, chatWithAgent, listAutomations, deleteAutomation } from "../src/clawpumpRest.js";
import { loadCheckpoint } from "../src/checkpointState.js";
import { binanceSolPrice, jupiterSolPrice, dailyCandles } from "../src/week/marketData.js";
import {
  DEFAULT_WEEK_PARAMS as P,
  completedDailyCloses,
  trendState,
  reconcileQuotes,
  computeExitPlan,
  detectFill,
  positionStillHeld,
  safeSellQty,
  tradeSizeUsdc,
  canEnterNow,
} from "../src/week/weekLogic.js";
import type { TrendState } from "../src/week/weekLogic.js";
import { loadWeek, saveWeek, newWeek, note, chatTurnsUsedToday, recordChatTurn } from "../src/week/weekState.js";
import type { WeekState } from "../src/week/weekState.js";

// One-week SOL plan for Novi. Usage (PowerShell):
//   npm run week -- status              read-only: trend, wallet, position, next step
//   npm run week -- start [days]        begin a new week (default 7 days)
//   npm run week -- run                 DRY RUN of the next step (prints the Novi message)
//   npm run week -- run --send          do the next step for real
//   npm run week -- watch --send        free safety loop (no chat turns): removes the leftover
//                                       exit automation as soon as the other one has fired
//   npm run week -- exit --send         close the position now and end the week
//
// Prices move between Novi commands, so nothing here is a fixed price:
//   * every level comes from a live quote taken seconds before the message;
//   * the BUY is a price-guarded market swap (Novi must abort if its own price is >1.5% off);
//   * exits are only created after the buy is SEEN ON-CHAIN, sized to the SOL actually received;
//   * if price already passed a level while we waited, we sell at market instead of setting it;
//   * after each message we verify on-chain / via the automation list, never Novi's reply alone.

const args = process.argv.slice(2);
const cmd = args[0] || "status";
const SEND = args.includes("--send");
const CHAT_LIMIT = Number(process.env.CHAT_TURNS_PER_DAY || 3);
const FILL_WAIT_MS = 120_000;
const PENDING_TIMEOUT_MS = 20 * 60_000;

const fmt = (n: number, d = 2) => n.toFixed(d);
const usd = (n: number) => `$${n.toFixed(2)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const say = (m: string) => console.log(m);
const warn = (m: string) => console.log(`⚠  ${m}`);

interface Ctx {
  cpkKey: string;
  agentId: string;
  conn: Connection;
  owner: PublicKey;
  slippagePct: number;
  maxPositionPct: number;
}

interface Obs {
  sol: number;
  usdc: number;
  price: number;
  trend: TrendState;
}

async function setup(): Promise<Ctx> {
  const config = loadConfig();
  if (!config.clawpumpApiKey) throw new Error("CLAWPUMP_API_KEY is not set in .env.");
  if (/devnet|testnet/i.test(config.rpcUrl)) {
    throw new Error(`RPC_URL points at ${config.rpcUrl}. Novi's wallet is on mainnet: set a mainnet RPC_URL in .env.`);
  }
  const agent = await findAgentByName(config.clawpumpApiKey, "Novi");
  if (!agent) throw new Error('No agent named "Novi" on this ClawPump account.');
  return {
    cpkKey: config.clawpumpApiKey,
    agentId: agent.id,
    conn: new Connection(config.rpcUrl, "confirmed"),
    owner: new PublicKey(agent.walletAddress),
    slippagePct: config.slippageBps / 100,
    maxPositionPct: config.maxPositionPct,
  };
}

async function balances(ctx: Ctx) {
  const [sol, usdc] = await Promise.all([
    getOnChainSolBalance(ctx.conn, ctx.owner),
    getOnChainUsdcBalance(ctx.conn, ctx.owner),
  ]);
  return { sol, usdc };
}

/** A fresh, cross-checked live price. Called immediately before every message. */
async function liveQuote(): Promise<number> {
  const [b, j] = await Promise.all([binanceSolPrice(), jupiterSolPrice()]);
  const q = reconcileQuotes(b, j, P);
  if (!q.ok) throw new Error(`Refusing to act: ${q.reason}.`);
  if (b === null || j === null) warn(`Only one price source answered (${b === null ? "Jupiter" : "Binance"}); continuing with it.`);
  return q.price;
}

async function observe(ctx: Ctx): Promise<Obs> {
  const now = Date.now();
  const closes = completedDailyCloses(await dailyCandles("SOLUSDT", 120), now);
  const trend = trendState(closes, P);
  if (!trend) throw new Error("Not enough daily candles to compute the averages.");
  const [{ sol, usdc }, price] = await Promise.all([balances(ctx), liveQuote()]);
  return { sol, usdc, price, trend };
}

/** Sends one chat turn, or prints it in dry-run mode. Counts the turn BEFORE sending (a timeout still costs one). */
async function toNovi(ctx: Ctx, s: WeekState, msg: string, minTurnsLeft = 1): Promise<string | null> {
  const left = CHAT_LIMIT - chatTurnsUsedToday(s, Date.now());
  if (left < minTurnsLeft) {
    warn(`Not sending: ${left} chat turn(s) left today, this step needs ${minTurnsLeft}. Try again after 00:00 UTC.`);
    return null;
  }
  say(`\n--- message to Novi ---\n${msg}\n-----------------------`);
  if (!SEND) {
    say("(dry run — nothing sent. Add --send to do it for real.)");
    return null;
  }
  recordChatTurn(s, Date.now());
  saveWeek(s);
  const reply = await chatWithAgent(ctx.cpkKey, ctx.agentId, msg);
  say(`\n--- Novi replied ---\n${reply}\n--------------------`);
  return reply;
}

async function tradingAutomationIds(ctx: Ctx): Promise<Set<string>> {
  const all = await listAutomations(ctx.cpkKey, ctx.agentId);
  return new Set(all.filter((a) => a.actionType === "tool_call").map((a) => a.id)); // never touch agent_prompt ones
}

async function deleteIds(ctx: Ctx, ids: string[], why: string) {
  for (const id of ids) {
    if (!SEND) {
      say(`(dry run) would delete automation ${id} — ${why}`);
      continue;
    }
    try {
      await deleteAutomation(ctx.cpkKey, id);
      say(`Deleted automation ${id} — ${why}.`);
    } catch (e) {
      warn(`Could not delete ${id}: ${(e as Error).message}`);
    }
  }
}

async function waitFor(ctx: Ctx, done: (b: { sol: number; usdc: number }) => boolean) {
  const until = Date.now() + FILL_WAIT_MS;
  let b = await balances(ctx);
  while (!done(b) && Date.now() < until) {
    await sleep(10_000);
    b = await balances(ctx);
  }
  return b;
}

function closeTrade(s: WeekState, nowUsdc: number, how: string) {
  const pos = s.position!;
  const usdcBack = nowUsdc - (s.baselineUsdc! - pos.usdcSpent);
  s.trades.push({ openedAt: pos.openedAt, closedAt: new Date().toISOString(), entryPrice: pos.entryPrice, qtySol: pos.qtySol, usdcSpent: pos.usdcSpent, usdcBack, how });
  note(s, `closed (${how}): spent ${usd(pos.usdcSpent)}, got back ~${usd(usdcBack)} (${usd(usdcBack - pos.usdcSpent)})`);
  say(`Trade closed (${how}): spent ${usd(pos.usdcSpent)}, got back ~${usd(usdcBack)} → ${usd(usdcBack - pos.usdcSpent)}.`);
  s.position = undefined;
  s.exits = undefined;
  s.pending = undefined;
  s.phase = "flat";
}

// ---------- free (no chat) reconciliation: runs first in every command ----------
async function reconcile(ctx: Ctx, s: WeekState, o: Obs): Promise<void> {
  const now = Date.now();
  if (s.phase === "entering" && s.pending) {
    const f = detectFill(s.baselineSol!, s.baselineUsdc!, o.sol, o.usdc, s.pending.expectedQty);
    if (f.filled) {
      s.position = { qtySol: f.qty, entryPrice: f.usdcSpent / f.qty, usdcSpent: f.usdcSpent, openedAt: new Date().toISOString() };
      s.phase = "open";
      s.pending = undefined;
      note(s, `buy confirmed on-chain: ${fmt(f.qty, 5)} SOL for ${usd(f.usdcSpent)}`);
      say(`Buy confirmed on-chain: ${fmt(f.qty, 5)} SOL at ~${usd(s.position.entryPrice)}.`);
    } else if (now - Date.parse(s.pending.sentAt) > PENDING_TIMEOUT_MS) {
      warn("The buy never showed up on-chain after 20 minutes. Treating it as not executed (back to flat).");
      warn("If SOL does arrive later, it will be treated as funding SOL and left alone — check with `status`.");
      note(s, "buy not seen on-chain after 20 min; back to flat");
      s.phase = "flat";
      s.pending = undefined;
    } else {
      say("Buy sent earlier, not visible on-chain yet — waiting (will NOT send another buy).");
    }
  }

  if ((s.phase === "protected" || s.phase === "exiting" || s.phase === "open") && s.position) {
    if (!positionStillHeld(s.baselineSol!, s.position.qtySol, o.sol)) {
      // A stop / take-profit leg (or our market sell) has sold the position.
      // Delete whatever is left so a leftover leg can't later sell funded SOL.
      const live = await tradingAutomationIds(ctx);
      const leftovers = (s.exits?.automationIds ?? []).filter((id) => live.has(id));
      await deleteIds(ctx, leftovers, "position already sold; leftover exit leg");
      const how = s.phase === "exiting" ? "market sell" : o.price < s.position.entryPrice ? "stop-loss fired" : "take-profit fired";
      closeTrade(s, o.usdc, how);
      return;
    }
    if (s.phase === "protected" && s.exits) {
      const live = await tradingAutomationIds(ctx);
      const missing = s.exits.automationIds.filter((id) => !live.has(id));
      if (missing.length) {
        warn(`Exit automation(s) ${missing.join(", ")} disappeared while the position is still held ` +
          `(did adapt-novi or someone delete them?). Deleting the rest and re-placing exits on the next run.`);
        await deleteIds(ctx, s.exits.automationIds.filter((id) => live.has(id)), "re-placing a complete set");
        s.exits = undefined;
        s.phase = "open";
      }
    }
    if (s.phase === "exiting" && s.pending && now - Date.parse(s.pending.sentAt) > PENDING_TIMEOUT_MS) {
      warn("Market sell not seen on-chain after 20 minutes; position still held and UNPROTECTED. Next run will retry.");
      s.phase = "open";
      s.pending = undefined;
    }
  }
}

// ---------- actions that cost a chat turn ----------
async function enter(ctx: Ctx, s: WeekState, o: Obs) {
  const cp = loadCheckpoint();
  if (cp?.haltedPermanently) return warn(`Hard stop is active (${cp.haltedReason}). Not entering.`);
  const size = tradeSizeUsdc(process.env.WEEK_TRADE_USDC ? Number(process.env.WEEK_TRADE_USDC) : null, o.usdc, o.usdc + o.sol * o.price, ctx.maxPositionPct);
  say(`Trade size: ${usd(size.usdc)} (${size.note}).`);
  if (size.usdc < 1) return warn("Trade size is under $1 — not worth the swap cost. Not entering.");

  // Stale trading automations from earlier tools could fire on this position. Remove them first.
  const stale = [...(await tradingAutomationIds(ctx))];
  if (stale.length) await deleteIds(ctx, stale, "stale trading automation from before this week");

  const ref = await liveQuote(); // taken right before the message
  const lo = ref * (1 - P.priceTolerancePct), hi = ref * (1 + P.priceTolerancePct);
  const msg =
    `Price-guarded instruction. Reference SOL price: ${usd(ref)} at ${new Date().toISOString().slice(11, 19)} UTC.\n` +
    `1. Check the current SOL price with your price tool.\n` +
    `2. If it is below ${usd(lo)} or above ${usd(hi)}, do NOTHING and reply exactly "ABORT: price moved".\n` +
    `3. Otherwise swap exactly ${fmt(size.usdc)} USDC for SOL right now, as one market swap, max slippage ${fmt(ctx.slippagePct, 2)}%.\n` +
    `Do not create any automations. Do not swap any other amount. Reply with the SOL received and the transaction signature.`;

  const before = await balances(ctx);
  const reply = await toNovi(ctx, s, msg, 2); // keep a turn in reserve to place the exits today
  if (reply === null) return;
  if (/ABORT/i.test(reply)) {
    note(s, "entry aborted by Novi: price moved");
    return say("Novi aborted because the price moved. Nothing bought. Run again to re-quote.");
  }
  s.baselineSol = before.sol;
  s.baselineUsdc = before.usdc;
  s.pending = { sentAt: new Date().toISOString(), expectedQty: size.usdc / ref, usdc: size.usdc, refPrice: ref };
  s.phase = "entering";
  note(s, `buy sent: ${usd(size.usdc)} at ref ${usd(ref)}`);
  saveWeek(s);
  say("Waiting for the buy to appear on-chain (up to 2 min)...");
  const b = await waitFor(ctx, (x) => detectFill(before.sol, before.usdc, x.sol, x.usdc, s.pending!.expectedQty).filled);
  await reconcile(ctx, s, { ...o, sol: b.sol, usdc: b.usdc });
  if ((s.phase as string) === "open") say("Next: `npm run week -- run --send` to place the stop-loss and take-profit (do it now).");
}

async function placeExits(ctx: Ctx, s: WeekState, o: Obs, stopOverride?: number) {
  const pos = s.position!;
  const price = await liveQuote(); // fresh: the fill may be minutes old
  let stop: number, takeProfit: number;
  if (stopOverride !== undefined && s.exits) {
    stop = stopOverride;
    takeProfit = s.exits.takeProfit;
  } else {
    const plan = computeExitPlan(pos.entryPrice, price, o.trend.fast, P);
    if (plan.kind === "sell_now") {
      say(`Not placing exits: ${plan.reason}. Selling at market instead.`);
      return sellNow(ctx, s, o, plan.reason);
    }
    ({ stop, takeProfit } = plan);
  }
  const b = await balances(ctx);
  const qty = Math.floor(safeSellQty(pos.qtySol, s.baselineSol!, b.sol) * 1e5) / 1e5;
  if (qty <= 0) return warn("Nothing safe to sell (position not in the wallet). Run `status`.");

  // Wording matters: Novi routes anything labelled "stop-loss"/"take-profit" to Phoenix perps, where
  // generic automations are blocked. This is a SPOT holding, so say so and use neutral names.
  const msg =
    `This is a SPOT holding, not a perp: the wallet holds ${fmt(qty, 5)} SOL bought with a normal spot swap ` +
    `(USDC to SOL) at ~${usd(pos.entryPrice)}. SOL is ${usd(price)} now. Do not use any Phoenix or perps tools.\n` +
    `Create exactly TWO price-threshold automations whose action is a plain spot swap of SOL to USDC ` +
    `(the same kind of swap used for the buy), and nothing else:\n` +
    `1. Name "SOL spot exit low": when the SOL price is at or below ${usd(stop)}, swap exactly ${fmt(qty, 5)} SOL to USDC.\n` +
    `2. Name "SOL spot exit high": when the SOL price is at or above ${usd(takeProfit)}, swap exactly ${fmt(qty, 5)} SOL to USDC.\n` +
    `The wallet also holds ${fmt(s.baselineSol!, 4)} SOL of funding that is NOT part of this holding: never swap ` +
    `more than ${fmt(qty, 5)} SOL in any automation. Do not create any buy automations. ` +
    `Reply with both automation IDs and their trigger prices.`;

  const beforeIds = await tradingAutomationIds(ctx);
  const reply = await toNovi(ctx, s, msg);
  if (reply === null) return;
  const created = [...(await tradingAutomationIds(ctx))].filter((id) => !beforeIds.has(id));
  if (created.length !== 2) {
    warn(`Expected exactly 2 new trading automations, found ${created.length}. Removing them to avoid a ` +
      `half-protected or over-selling setup. Position is UNPROTECTED — run again (or \`exit --send\`).`);
    await deleteIds(ctx, created, "unexpected automation count");
    if (SEND) {
      s.exits = undefined;
      s.phase = "open";
    }
    note(s, `exit placement failed: ${created.length} automations created`);
    return;
  }
  s.exits = { stop, takeProfit, automationIds: created, placedAt: new Date().toISOString() };
  s.phase = "protected";
  note(s, `exits live: stop ${usd(stop)}, target ${usd(takeProfit)}, qty ${fmt(qty, 5)}`);
  say(`Protected: stop ${usd(stop)}, target ${usd(takeProfit)} (automations ${created.join(", ")}).`);
  say("Keep `npm run week -- watch --send` running so a leftover leg is removed as soon as the other fires.");
}

async function sellNow(ctx: Ctx, s: WeekState, o: Obs, why: string) {
  const pos = s.position!;
  // Remove our exits FIRST so they can't also sell after the market sell (double sell).
  if (s.exits) await deleteIds(ctx, s.exits.automationIds, "closing at market");
  const b = await balances(ctx);
  const qty = Math.floor(safeSellQty(pos.qtySol, s.baselineSol!, b.sol) * 1e5) / 1e5;
  if (qty <= 0) return warn("Nothing safe to sell. Run `status`.");
  const msg =
    `Sell exactly ${fmt(qty, 5)} SOL for USDC right now, as one market swap, max slippage ${fmt(ctx.slippagePct, 2)}%. ` +
    `Reason: ${why}. Do not sell more than ${fmt(qty, 5)} SOL — the rest of the wallet's SOL is funding. ` +
    `Do not create any automations. Reply with the USDC received and the transaction signature.`;
  const reply = await toNovi(ctx, s, msg);
  if (reply === null) {
    if (s.exits && SEND) {
      warn("Exits were deleted but the sell was not sent — position is UNPROTECTED until the next run.");
      s.exits = undefined;
      s.phase = "open";
    }
    return;
  }
  s.exits = undefined;
  s.phase = "exiting";
  s.pending = { sentAt: new Date().toISOString(), expectedQty: qty, usdc: 0, refPrice: o.price };
  note(s, `market sell sent: ${fmt(qty, 5)} SOL (${why})`);
  saveWeek(s);
  const after = await waitFor(ctx, (x) => !positionStillHeld(s.baselineSol!, pos.qtySol, x.sol));
  await reconcile(ctx, s, { ...o, sol: after.sol, usdc: after.usdc });
}

// ---------- commands ----------
function printStatus(s: WeekState, o: Obs) {
  const now = Date.now();
  const t = o.trend;
  say(`Week: ${s.startedAt.slice(0, 16)} → ${s.endsAt.slice(0, 16)} UTC   phase: ${s.phase}   chat turns used today: ${chatTurnsUsedToday(s, now)}/${CHAT_LIMIT}`);
  say(`SOL live ${usd(o.price)} | last daily close ${usd(t.close)} | SMA${P.fastSma} ${usd(t.fast)} | SMA${P.slowSma} ${usd(t.slow)} → ` +
    (t.entryAllowed ? "UPTREND (entry allowed)" : t.exitSignal ? "below SMA20 (no entry; exit signal)" : "mixed (no entry)"));
  say(`Wallet: ${fmt(o.usdc)} USDC + ${fmt(o.sol, 4)} SOL ≈ ${usd(o.usdc + o.sol * o.price)}`);
  if (s.position) {
    const val = s.position.qtySol * o.price;
    say(`Position: ${fmt(s.position.qtySol, 5)} SOL @ ~${usd(s.position.entryPrice)} → now ${usd(val)} (${usd(val - s.position.usdcSpent)} before exit fees)`);
  }
  if (s.exits) say(`Exits: stop ${usd(s.exits.stop)} / target ${usd(s.exits.takeProfit)}  ids ${s.exits.automationIds.join(", ")}`);
  const pnl = s.trades.reduce((a, x) => a + x.usdcBack - x.usdcSpent, 0);
  if (s.trades.length) say(`Closed trades this week: ${s.trades.length}, realised ${usd(pnl)}`);
}

async function main() {
  const now = Date.now();
  let s = loadWeek();

  if (cmd === "start") {
    if (s && s.phase !== "done" && s.phase !== "flat") throw new Error(`A week is in progress (phase ${s.phase}). Finish it with \`exit --send\` first.`);
    const days = Number(args[1]) > 0 ? Number(args[1]) : 7;
    s = newWeek(now, days);
    saveWeek(s);
    say(`New ${days}-day week started, ending ${s.endsAt} UTC. Next: \`npm run week -- run\` (dry run) then \`run --send\`.`);
    say("Do NOT run `adapt-novi` during the week: it deletes all trading automations, including these exits.");
    return;
  }
  if (!s) throw new Error("No week in progress. Start one with `npm run week -- start`.");

  const ctx = await setup();
  const o = await observe(ctx);
  const working: WeekState = SEND || cmd === "watch" ? s : JSON.parse(JSON.stringify(s)); // dry runs never save

  if (cmd === "status") {
    printStatus(working, o);
    return;
  }

  if (cmd === "watch") {
    const everyMin = Number(args[args.indexOf("--every") + 1]) || 5;
    say(`Watching every ${everyMin} min (no chat turns used). ${SEND ? "" : "Dry run: will only WARN, not delete. Add --send."} Ctrl+C to stop.`);
    for (;;) {
      try {
        const obs = await observe(ctx);
        await reconcile(ctx, working, obs);
        if (SEND) saveWeek(working);
        say(`${new Date().toISOString().slice(0, 19)}  SOL ${usd(obs.price)}  phase ${working.phase}` +
          (working.exits ? `  stop ${usd(working.exits.stop)} / target ${usd(working.exits.takeProfit)}` : ""));
        if (working.phase === "open") warn("Position is UNPROTECTED — run `npm run week -- run --send`.");
      } catch (e) {
        warn(`watch cycle failed: ${(e as Error).message}`);
      }
      await sleep(everyMin * 60_000);
    }
  }

  await reconcile(ctx, working, o);
  const weekOver = now >= Date.parse(working.endsAt);

  if ((cmd === "exit" || weekOver) && (working.phase === "entering" || working.phase === "exiting")) {
    say("An order is still settling on-chain; not closing the week yet. Run again in a few minutes.");
  } else if (cmd === "exit" || weekOver) {
    if (working.position) await sellNow(ctx, working, o, weekOver ? "end of the trading week" : "manual exit");
    if (!working.position) {
      working.phase = "done";
      note(working, "week finished");
      say("Week finished. Remaining trading automations from this plan have been removed.");
    }
  } else if (cmd === "run") {
    switch (working.phase) {
      case "flat":
        if (!o.trend.entryAllowed) say("No entry: SOL's last daily close is not above both its 20- and 50-day averages. Staying in cash.");
        else if (!canEnterNow(now, Date.parse(working.endsAt), P)) say(`No entry: fewer than ${P.noEntryLastHours}h left in the week.`);
        else await enter(ctx, working, o);
        break;
      case "open":
        await placeExits(ctx, working, o);
        break;
      case "protected": {
        if (o.trend.exitSignal) {
          await sellNow(ctx, working, o, `daily close ${usd(o.trend.close)} fell below the ${P.fastSma}-day average ${usd(o.trend.fast)}`);
          break;
        }
        say(`Holding. Stop ${usd(working.exits!.stop)}, target ${usd(working.exits!.takeProfit)}; fixed exits remain at $2 below and $1 above the confirmed entry.`);
        break;
      }
      case "entering":
      case "exiting":
        say("Waiting for the previous order to show up on-chain. Run again in a few minutes.");
        break;
      case "done":
        say("This week is finished. `npm run week -- start` begins a new one.");
        break;
    }
  } else {
    throw new Error(`Unknown command "${cmd}". Use status | start | run | watch | exit.`);
  }

  if (SEND) saveWeek(working);
  say("");
  printStatus(working, await observe(ctx).catch(() => o));
}

main().catch((e) => {
  console.error(`week-plan: ${(e as Error).message}`);
  process.exit(1);
});
