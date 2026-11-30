export function configureSolPaperRunner(buyNow: boolean): void {
  // This must run before the agent reads its configuration.
  process.env.LIVE_TRADING = "false";
  process.env.WATCHLIST_MINTS = "So11111111111111111111111111111111111111112";
  process.env.NOVI_MINT = "";
  process.env.CLAWPUMP_API_KEY = "";
  process.env.PAPER_SOL_FALLBACK = "true";
  process.env.PAPER_LOG_DECISIONS = "true";
  process.env.PAPER_BUY_NOW = buyNow ? "true" : "false";
}
