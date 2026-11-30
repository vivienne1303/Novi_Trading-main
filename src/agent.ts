import "dotenv/config";
import { Connection } from "@solana/web3.js";
import { loadConfig, takeProfitPctFor, trailingStopPctFor } from "./config.js";
import { fetchPrices } from "./priceFeed.js";
import { evaluateStrategy } from "./strategy.js";
import { stddev } from "./indicators.js";
import {
  checkEntry,
  newRiskState,
  recordClosedTradePnl,
  rollDailyStateIfNeeded,
  startCooldown,
  updateDrawdownKillSwitch,
} from "./riskManager.js";
import { PaperPortfolio } from "./portfolio.js";
import { logger } from "./logger.js";
import { loadWallet } from "./wallet.js";
import { executeLiveBuy, executeLiveSell } from "./executionEngine.js";
import { getClawpumpPrice, executeSwap as clawpumpExecuteSwap } from "./clawpumpClient.js";
import { checkBalanceDrift } from "./balanceCheck.js";
import { getMintDecimals } from "./tokenDecimals.js";
import type { PaperDecision, PaperEvent } from "./paperEvents.js";

const config = loadConfig();
const logPaperDecisions = !config.liveTrading && process.env.PAPER_LOG_DECISIONS === "true";
function publishPaper(event: PaperEvent): void {
  if (logPaperDecisions && process.connected) process.send?.(event, () => {});
}

function publishDecision(action: PaperDecision["action"], reason: string, time: number): void {
  publishPaper({ type: "decision", decision: { action, reason, time } });
}
let paperBuyPending = !config.liveTrading && process.env.PAPER_BUY_NOW === "true";
const portfolio = new PaperPortfolio(config.startingBalanceUsdc);
const riskState = newRiskState(config.startingBalanceUsdc);
const priceHistory: Map<string, number[]> = new Map();

// Live trading is opt-in. Everything else in this file — the strategy,
// the risk gate, position sizing, stop-loss/take-profit — runs exactly
// the same either way. Only the actual fill differs.
const connection = config.liveTrading ? new Connection(config.rpcUrl, "confirmed") : null;
const wallet = config.liveTrading ? loadWallet() : null;

if (config.liveTrading) {
  logger.warn(
    `LIVE TRADING ENABLED on ${config.rpcUrl}. Real funds will be used. ` +
      `Ctrl+C now if this wasn't intentional.`
  );
}

const MAX_HISTORY = Math.max(config.smaSlowPeriod, config.rsiPeriod, config.smaTrendPeriod, config.breakoutPeriod) + 10;

/**
 * Routes a live sell through ClawPump for Novi, or raw Jupiter for anything else.
 *
 * NOTE: the Novi/ClawPump branch below requires signing with Novi's own
 * wallet private key, which we've established is not available (ClawPump
 * doesn't expose it for agent-generated wallets). This path is currently
 * NON-FUNCTIONAL for Novi and will throw if it's ever reached. The
 * validated, working mechanism for Novi is the separate automation system
 * in clawpumpAutomationSync.ts / scripts/recalibrateNoviAutomation.ts,
 * which lets ClawPump's own infrastructure sign and execute via chat-
 * created automations instead. Everything else (SOL/ETH/BTC via raw
 * Jupiter) still works fine through this function.
 */
async function routedLiveSell(mint: string, quantity: number): Promise<void> {
  const decimals = await getMintDecimals(connection!, mint);

  if (mint === config.noviMint) {
    if (!config.clawpumpApiKey) {
      throw new Error("CLAWPUMP_API_KEY is required to trade Novi live.");
    }
    const amountRaw = Math.floor(quantity * 10 ** decimals);
    await clawpumpExecuteSwap(
      config.clawpumpApiKey,
      mint,
      config.usdcMint,
      String(amountRaw),
      config.slippageBps
    );
  } else {
    await executeLiveSell(connection!, wallet!, mint, quantity, decimals, config.slippageBps);
  }
}

/**
 * Routes a live buy through ClawPump for Novi, or raw Jupiter for anything else.
 * See the NOTE on routedLiveSell above — the Novi branch here has the same
 * private-key limitation and is currently non-functional.
 */
async function routedLiveBuy(mint: string, sizeUsdc: number): Promise<void> {
  if (mint === config.noviMint) {
    if (!config.clawpumpApiKey) {
      throw new Error("CLAWPUMP_API_KEY is required to trade Novi live.");
    }
    const amountLamports = Math.floor(sizeUsdc * 1_000_000);
    await clawpumpExecuteSwap(
      config.clawpumpApiKey,
      config.usdcMint,
      mint,
      String(amountLamports),
      config.slippageBps
    );
  } else {
    await executeLiveBuy(connection!, wallet!, mint, sizeUsdc, config.slippageBps);
  }
}

async function tick(): Promise<void> {
  const now = Date.now();

  let prices;
  try {
    prices = await fetchPrices(config.watchlistMints);
  } catch (err) {
    const reason = (err as Error).message;
    if (logPaperDecisions) {
      logger.warn(`SKIP SOL: No fresh quote received. ${reason}`);
      publishDecision("SKIP", "No fresh SOL quote received from the price providers.", Date.now());
    } else {
      logger.error(`Price fetch failed: ${reason}`);
    }
    return;
  }

  // Only fall back to ClawPump if Jupiter genuinely has no price for Novi
  // (e.g. it's still on pump.fun's bonding curve). If NOVI_MINT is also in
  // WATCHLIST_MINTS and Jupiter priced it fine, skip ClawPump entirely.
  const noviPricedByJupiter = prices.some((p) => p.mint === config.noviMint);
  if (config.noviMint && !noviPricedByJupiter && config.clawpumpApiKey) {
    try {
      const noviPrice = await getClawpumpPrice(config.clawpumpApiKey, config.noviMint);
      if (noviPrice !== null) {
        prices.push({ mint: config.noviMint, price: noviPrice, timestamp: now });
      }
    } catch (err) {
      logger.warn(`ClawPump price fetch for Novi failed: ${(err as Error).message}`);
    }
  }

  const priceMap = new Map(prices.map((p) => [p.mint, p.price]));
  rollDailyStateIfNeeded(riskState, portfolio.totalEquity(priceMap), now);
  updateDrawdownKillSwitch(riskState, config, portfolio.totalEquity(priceMap));

  for (const quote of prices) {
    const { mint, price, timestamp } = quote;
    if (!Number.isFinite(price) || price <= 0) continue;
    publishPaper({ type: "quote", quote });
    const history = priceHistory.get(mint) ?? [];
    history.push(price);
    if (history.length > MAX_HISTORY) history.shift();
    priceHistory.set(mint, history);

    // 1. Manage any open position first: stop-loss / take-profit are
    //    hard risk limits and always take priority over new signals.
    const exitTrigger = portfolio.checkExitTriggers(mint, price);
    if (exitTrigger) {
      const position = portfolio.openPositions.get(mint);
      if (position && config.liveTrading && connection && wallet) {
        try {
          await routedLiveSell(mint, position.quantity);
        } catch (err) {
          logger.error(`Live sell failed for ${short(mint)}: ${(err as Error).message}`);
          continue; // don't mark the position closed if the real swap failed
        }
      }
      const closed = portfolio.closePosition(mint, price, exitTrigger, now, config.dexSwapCostPct);
      if (closed) {
        publishDecision("SELL", exitTrigger, timestamp);
        publishPaper({ type: "fill", fill: { side: "SELL", price, quantity: closed.quantity, time: timestamp } });
        recordClosedTradePnl(riskState, closed.pnlUsdc);
        if (closed.pnlUsdc < 0) {
          startCooldown(riskState, mint, config, now);
        }
        logger.risk(
          `${exitTrigger} hit on ${short(mint)} @ ${price.toFixed(4)} — ` +
            `P&L ${closed.pnlUsdc.toFixed(2)} USDC (${(closed.pnlPct * 100).toFixed(1)}%).`
        );
      }
      continue;
    }

    // 2. Evaluate the rule-based strategy.
    let decision = evaluateStrategy(mint, history, config);
    if (paperBuyPending && mint === "So11111111111111111111111111111111111111112") {
      paperBuyPending = false;
      decision = {
        mint, signal: "BUY", reason: "MANUAL PAPER DEMO: immediate entry requested; not a strategy signal.",
        smaFast: price, smaSlow: price, smaTrend: null, rsi: 50,
      };
    }
    if (!decision) {
      if (logPaperDecisions) {
        const reason = `Waiting for more price history for the ${config.strategyMode} strategy ` +
          `(quotes collected: ${history.length}).`;
        logger.info(`WARMUP SOL @ ${price.toFixed(4)}: ${reason}`);
        publishDecision("WARMUP", reason, timestamp);
      }
      continue;
    }

    if (logPaperDecisions && decision.signal === "HOLD") {
      logger.info(`HOLD SOL @ ${price.toFixed(4)}: ${decision.reason}`);
    }
    publishDecision(decision.signal, decision.reason, timestamp);

    if (config.exitOnSignal && decision.signal === "SELL" && portfolio.openPositions.has(mint)) {
      const position = portfolio.openPositions.get(mint)!;
      if (config.liveTrading && connection && wallet) {
        try {
          await routedLiveSell(mint, position.quantity);
        } catch (err) {
          logger.error(`Live sell failed for ${short(mint)}: ${(err as Error).message}`);
          continue;
        }
      }
      const closed = portfolio.closePosition(mint, price, "SIGNAL_EXIT", now, config.dexSwapCostPct);
      if (closed) {
        publishPaper({ type: "fill", fill: { side: "SELL", price, quantity: closed.quantity, time: timestamp } });
        recordClosedTradePnl(riskState, closed.pnlUsdc);
        if (closed.pnlUsdc < 0) {
          startCooldown(riskState, mint, config, now);
        }
        logger.trade(
          `SELL ${short(mint)} @ ${price.toFixed(4)} — ${decision.reason} ` +
            `P&L ${closed.pnlUsdc.toFixed(2)} USDC.`
        );
      }
    } else if (decision.signal === "BUY" && !portfolio.openPositions.has(mint)) {
      const vol = stddev(history, Math.min(10, history.length)) ?? 0;
      const volatilityRatio = price > 0 ? vol / price : 0;

      const risk = checkEntry(
        config,
        riskState,
        portfolio.totalEquity(priceMap),
        portfolio.openPositions.size,
        volatilityRatio,
        mint,
        now
      );

      if (!risk.approved || !risk.positionSizeUsdc) {
        logger.risk(`Skipped BUY on ${short(mint)}: ${risk.reason}`);
        publishDecision("HOLD", `BUY blocked by risk checks: ${risk.reason}`, timestamp);
        continue;
      }

      if (config.liveTrading && connection && wallet) {
        try {
          await routedLiveBuy(mint, risk.positionSizeUsdc);
        } catch (err) {
          logger.error(`Live buy failed for ${short(mint)}: ${(err as Error).message}`);
          continue; // don't open a paper position if the real swap failed
        }
      }

      const opened = portfolio.openPosition(
        mint,
        price,
        risk.positionSizeUsdc,
        config.stopLossPct,
        trailingStopPctFor(config),
        now,
        takeProfitPctFor(config)
      );
      if (opened) {
        publishPaper({ type: "fill", fill: { side: "BUY", price, quantity: opened.quantity, time: timestamp } });
        logger.trade(
          `BUY ${short(mint)} @ ${price.toFixed(4)} — ${decision.reason} ` +
            `Size: ${opened.size.toFixed(2)} USDC. ` +
            `Hard stop: ${opened.stopLossPrice.toFixed(4)} / ` +
            `trailing stop: ${(config.trailingStopPct * 100).toFixed(1)}% below peak.`
        );
      }
    }
  }

  const equity = portfolio.totalEquity(priceMap);
  publishPaper({ type: "balance", cash: portfolio.cashUsdc, equity });
  logger.info(
    `Equity: ${equity.toFixed(2)} USDC | Cash: ${portfolio.cashUsdc.toFixed(2)} | ` +
      `Open positions: ${portfolio.openPositions.size} | Today's P&L: ${riskState.dailyPnl.toFixed(2)}`
  );
}

async function main() {
  logger.info(
    `Novi agent starting. Watching ${config.watchlistMints.length} token(s), ` +
      `paper balance ${config.startingBalanceUsdc} USDC.`
  );

  if (config.liveTrading && connection && wallet) {
    // Check right away, then every 5 ticks — frequent enough to catch
    // drift quickly, without spamming a balance check every 3 seconds.
    await checkBalanceDrift(connection, wallet.publicKey, portfolio.cashUsdc);
    let tickCount = 0;
    setInterval(() => {
      tickCount++;
      if (tickCount % 5 === 0) {
        checkBalanceDrift(connection, wallet.publicKey, portfolio.cashUsdc);
      }
    }, config.pollIntervalMs);
  }

  // Do not overlap network requests: retries may outlast a polling interval.
  const poll = async () => {
    try {
      await tick();
    } catch (err) {
      logger.error(`Tick failed: ${(err as Error).message}`);
    } finally {
      setTimeout(poll, config.pollIntervalMs);
    }
  };
  await poll();
}

main().catch((err) => {
  logger.error(`Fatal error: ${(err as Error).message}`);
  process.exit(1);
});

function short(mint: string): string {
  return mint.length > 8 ? `${mint.slice(0, 4)}…${mint.slice(-4)}` : mint;
}
