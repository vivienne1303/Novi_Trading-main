// A shared UTC-day rotation: restarts, retries and different subscribers get
// the same lesson for an edition. No AI service or paid API is required.
export type DailyLesson = { title: string; text: string };

export const dailyLessons = [
  {
    title: 'What does a 24-hour change measure?',
    text: 'It compares two prices 24 hours apart. A move from $100 to $102 is a 2% increase. The percentage describes the two endpoints; it does not show the highs and lows between them.',
  },
  {
    title: 'Dollar changes and percentage changes',
    text: 'A $2 rise from $20 is 10%, while a $2 rise from $200 is 1%. The same dollar movement can represent very different percentage changes. Always check the starting value.',
  },
  {
    title: 'Percentages and percentage points',
    text: 'If a rate changes from 2% to 3%, it has risen by one percentage point. Relative to its starting value, the rate increased by 50%. These are two different ways to describe the same change.',
  },
  {
    title: 'Why daily percentages do not simply add up',
    text: 'A value rising 10% from $100 becomes $110. A further 10% rise makes it $121, not $120. Each percentage applies to the new starting value, so changes compound.',
  },
  {
    title: 'Recovering from a percentage drop',
    text: 'A 20% drop takes $100 to $80. Returning from $80 to $100 requires a 25% rise. Equal percentage gains and losses do not cancel because they use different starting values.',
  },
  {
    title: 'Why a quote needs a timestamp',
    text: 'A quoted price is an observation made at a particular time. Markets can move after that observation. Check both the source and timestamp before comparing quotes; an old quote is not a current executable offer.',
  },
  {
    title: 'A daily change is not daily volatility',
    text: 'A price can start at $100, move to $120, and return to $100. Its endpoint change is zero even though it moved considerably. Two prices alone cannot tell you how volatile the whole period was.',
  },
  {
    title: 'What is paper trading?',
    text: 'Paper trading records simulated transactions without moving real trading funds. It can help test rules, but actual execution, liquidity, costs and behaviour may differ. Simulated results do not establish future performance.',
  },
  {
    title: 'Why fees matter in a price comparison',
    text: 'Buying an asset for $100 and selling it for $102 gives a $2 difference before costs. If total fees are $3, the net result is a $1 loss. A price increase alone does not establish a profit.',
  },
  {
    title: 'What is the bid-ask spread?',
    text: 'The bid is a quoted buying price; the ask is a quoted selling price. Their difference is the spread. A displayed reference price may differ from the price available for your particular transaction.',
  },
  {
    title: 'What is slippage?',
    text: 'Slippage is the difference between an expected execution price and the price actually obtained. Prices can move while a transaction is processed, and a trade can use liquidity at several price levels.',
  },
  {
    title: 'Trading volume and liquidity',
    text: 'Volume measures how much was traded during a stated period. Liquidity describes how readily an asset can be traded at available prices. A large historical volume does not guarantee that a new order can execute at the displayed price.',
  },
  {
    title: 'What does market capitalisation measure?',
    text: 'Circulating market capitalisation is commonly calculated as token price multiplied by circulating supply. It is not the amount of cash available for withdrawals, and it does not mean every token could be sold at that price.',
  },
  {
    title: 'A wallet address is not a recovery phrase',
    text: 'A public wallet address identifies an account for transfers or lookups. A recovery phrase can restore control over a compatible wallet. They serve very different purposes; a recovery phrase must not be shared to receive a payment.',
  },
  {
    title: 'What does a private key do?',
    text: 'A private key is used to authorise cryptographic signatures. Someone who controls a wallet key may be able to authorise transactions for it. A legitimate price alert or newsletter signup does not need your private key.',
  },
  {
    title: 'What is a wallet recovery phrase?',
    text: 'Many wallets use a sequence of words to recover their keys. It is a secret backup, not a login code to share with support. A website asking for it can gain control of the associated wallet.',
  },
  {
    title: 'Custodial and self-custodial wallets',
    text: 'With a custodial service, a provider controls the relevant keys. In self-custody, the user controls the keys or the wallet authorisation arrangement. Different models have different recovery processes and responsibilities.',
  },
  {
    title: 'Submitted is different from confirmed',
    text: 'Submitting a transaction does not prove it has been accepted into the blockchain. Confirmation and finality describe later stages, with definitions that depend on the network. Check the transaction status instead of relying only on a submission message.',
  },
  {
    title: 'What can a block explorer show?',
    text: 'A block explorer displays indexed blockchain records, such as transaction status and account activity. An explorer record can help check what happened on chain, but it does not by itself establish who owns an address.',
  },
  {
    title: 'Test networks and mainnet',
    text: 'A test network is a separate environment for trying blockchain software. Its balances and transactions are separate from mainnet. A successful test transaction does not mean real assets were transferred on the production network.',
  },
  {
    title: 'What are network fees?',
    text: 'Blockchain networks charge fees for processing transactions or computation. Fee rules differ by network. A network fee is separate from an exchange fee, and a failed transaction may still incur a network charge.',
  },
  {
    title: 'Native coins and tokens',
    text: 'A network can have a native asset, such as SOL on Solana, as well as tokens represented through its token programs. A token name or symbol alone does not uniquely identify which asset you are viewing.',
  },
  {
    title: 'What is a stablecoin?',
    text: 'A stablecoin aims to track a reference value, often a currency. The mechanisms and redemption arrangements vary. The word stable describes the goal; it does not guarantee that its market price always equals that reference value.',
  },
  {
    title: 'What is a smart contract?',
    text: 'A smart contract is a program run according to a blockchain platform\'s rules. Its name does not guarantee that its code is correct or that it has been audited. An app interface and the program it calls are separate things.',
  },
  {
    title: 'Connection and transaction approval',
    text: 'Connecting a wallet commonly lets an app see its public address. Signing a message or approving a transaction is a separate action. Check the wallet request itself to understand what authority you are granting.',
  },
  {
    title: 'Unexpected tokens and airdrop links',
    text: 'Anyone may be able to send an unsolicited token to a public address. Its appearance in a wallet does not establish that a linked website is trustworthy. Receiving a token is different from approving an interaction with it.',
  },
  {
    title: 'What is staking?',
    text: 'In proof-of-stake systems, stake helps support the network\'s consensus process. Native staking and third-party staking products can have different rules, withdrawal conditions and risks. A quoted reward rate does not guarantee a fixed future return.',
  },
  {
    title: 'Token decimals and display units',
    text: 'Token amounts are often stored as integers in small base units. With six decimals, 1,000,000 base units represent one token. Displayed token amounts and raw transaction amounts must be converted using the correct asset\'s decimals.',
  },
  {
    title: 'Why two price sources can disagree',
    text: 'Different exchanges and price feeds can observe different trades, liquidity and timestamps. A SOL/USDT quote is also a different pair from SOL/USD. Compare the source, pair and time before treating two displayed prices as equivalent.',
  },
  {
    title: 'An observation is different from a prediction',
    text: 'A measured 24-hour rise describes past data. It does not show what the next day will bring or prove why the change happened. Keep sourced observations separate from opinions, forecasts and unsupported explanations.',
  },
] as const satisfies readonly DailyLesson[];

const day = 24 * 60 * 60 * 1000;
const rotationStart = Date.UTC(2026, 11, 1);

export function dailyLesson(now: number): DailyLesson {
  if (!Number.isFinite(now) || !Number.isFinite(new Date(now).getTime())) {
    throw new Error('A valid edition time is required for the beginner lesson');
  }
  const offset = Math.floor(now / day) - Math.floor(rotationStart / day);
  return dailyLessons[((offset % dailyLessons.length) + dailyLessons.length) % dailyLessons.length];
}
