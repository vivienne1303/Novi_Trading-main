// Product proposal only. No execution, wallet authority, or strategy is activated.
export const tradingPlan = {
  version: 'sol-usdc-pilot-v1',
  authorizationDays: 7,
  maxSlippageBps: 50,
  tokens: {
    SOL: 'So11111111111111111111111111111111111111112',
    USDC: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  },
  tiers: [
    {id:'low',name:'Low Risk / Low Reward',description:'Smallest exposure and entry budget.',perBuy:25,totalBuy:100,perSellSol:0.25,totalSellSol:1,allocationPct:5,riskPct:0.25,stopPct:2,targetPct:4,dailyLossPct:1,entries:2},
    {id:'medium',name:'Medium Risk / Medium Reward',description:'Moderate exposure and entry budget.',perBuy:50,totalBuy:250,perSellSol:0.5,totalSellSol:2.5,allocationPct:10,riskPct:0.5,stopPct:3,targetPct:6,dailyLossPct:2,entries:3},
    {id:'high',name:'High Risk / High Reward',description:'Largest exposure; greater potential losses.',perBuy:100,totalBuy:500,perSellSol:1,totalSellSol:5,allocationPct:15,riskPct:0.75,stopPct:4,targetPct:8,dailyLossPct:3,entries:4},
  ],
};
export function planDetails(id) {
  const t=tradingPlan.tiers.find(t=>t.id===id)||tradingPlan.tiers[0];
  const rows=[
    ['Allowed market','SOL / native USDC on Solana; SOL is wrapped for swaps'],
    ['Maximum per buy',`${t.perBuy} USDC`],
    ['Total buy spending / 7 days',`${t.totalBuy} USDC; reused proceeds still count`],
    ['Maximum per sell',`${t.perSellSol} SOL`],
    ['Total sell spending / 7 days',`${t.totalSellSol} SOL`],
    ['Maximum position allocation',`${t.allocationPct}% of starting authorized portfolio value`],
    ['Planned loss risk per entry',`${t.riskPct}% of starting authorized portfolio value, before costs`],
    ['Exit thresholds',`Stop at −${t.stopPct}%; take profit at +${t.targetPct}% from filled entry`],
    ['Daily loss pause',`${t.dailyLossPct}% of start-of-day portfolio value; UTC day`],
    ['Maximum new entries',`${t.entries} per UTC day; one open position`],
    ['Maximum slippage','0.5% (50 basis points), buys and sells'],
    ['Authorization expiry','7 × 24 hours from approval; renewal requires owner approval'],
  ];
  return `<section class="setting spaced" aria-label="Selected trading plan"><h3>${t.name}: proposed settings</h3>${rows.map(([label,value])=>`<div class="row"><span>${label}</span><strong>${value}</strong></div>`).join('')}<p><small>Order size is the smallest of the USDC cap, allocation limit, loss-risk sizing, available funds and remaining authorization. SOL-denominated sell caps also apply. Fees reduce usable capital. Customer-approved limits may be lower.</small></p></section>
  <details class="spaced"><summary>Proposed buy and sell rules</summary><p><strong>Buy:</strong> use completed 5-minute SOL/USDC candles. The prior close is below its lower Bollinger band and RSI is below 30; the next close recovers above its lower band and prior close, and RSI rises above 30. Use 20-period bands with 2 standard deviations and 14-period RSI. Completed 15-minute ADX(14) must be below 20. Require at least 200 contiguous candles on each timeframe.</p><p>Skip an entry if its candle range exceeds 2.5 × the preceding ATR(14), price data is older than 30 seconds, price impact exceeds 0.5%, or estimated gross reward is less than 3 × total round-trip costs. Wait at least 30 minutes after a close before re-entry.</p><p><strong>Sell:</strong> propose a full exit when the stop or profit threshold is reached, or after 4 hours, whichever comes first. Check exit prices every 15 seconds while the service is healthy. Stops are software triggers, not guaranteed fills or guaranteed maximum losses.</p><p>Pause new buys when realized plus unrealized net daily loss reaches the tier limit, or a spending cap is exhausted. Keep managing exits only while permission remains valid. At expiry or revocation, automated swaps stop; the owner must manage remaining holdings. Slippage restrictions, exhausted sell caps, outages or insufficient liquidity can prevent exits.</p></details>
  <details class="spaced"><summary>Approved token addresses</summary><p>SOL / WSOL: <span class="payment-address">${tradingPlan.tokens.SOL}</span></p><p>Native USDC: <span class="payment-address">${tradingPlan.tokens.USDC}</span></p><p><a href="https://solana.com/docs/tokens/basics/sync-native" target="_blank" rel="noopener noreferrer">Solana WSOL documentation</a> · <a href="https://www.circle.com/multi-chain-usdc/solana" target="_blank" rel="noopener noreferrer">Circle USDC documentation</a></p></details>`;
}
