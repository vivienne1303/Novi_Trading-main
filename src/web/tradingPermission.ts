// Reference policy prototype only. It does not grant a wallet delegation,
// replace an on-chain program, or authorize the existing server-key signer.
export interface TradingPermission {
  owner: string; executor: string; revoked: boolean; expiresAt: number;
  nonce: number; allowedMints: string[]; allowedProgram: string;
  caps: Record<string, { perTrade: bigint; total: bigint; spent: bigint }>;
  maxSlippageBps: number;
}
export interface TradeIntent {
  executor: string; nonce: number; inputMint: string; outputMint: string;
  inputAmount: bigint; minimumOutput: bigint; quotedOutput: bigint;
  program: string; destinationOwner: string; quoteExpiresAt: number;
}
export function reserveTrade(p: TradingPermission, intent: TradeIntent, now: number): TradingPermission {
  if(!Number.isSafeInteger(now)||p.revoked||now>=p.expiresAt)throw Error('Permission revoked or expired');
  if(intent.executor!==p.executor||intent.nonce!==p.nonce)throw Error('Unauthorized executor or replay');
  if(intent.destinationOwner!==p.owner||intent.program!==p.allowedProgram)throw Error('Unapproved recipient or program');
  if(!p.allowedMints.includes(intent.inputMint)||!p.allowedMints.includes(intent.outputMint)||intent.inputMint===intent.outputMint)throw Error('Unapproved assets');
  if(now>=intent.quoteExpiresAt||intent.inputAmount<=0n||intent.minimumOutput<=0n||intent.quotedOutput<=0n)throw Error('Invalid or expired quote');
  if(!Number.isInteger(p.maxSlippageBps)||p.maxSlippageBps<0||p.maxSlippageBps>1000)throw Error('Invalid slippage limit');
  if(intent.minimumOutput*10000n<intent.quotedOutput*BigInt(10000-p.maxSlippageBps))throw Error('Slippage limit exceeded');
  const cap=p.caps[intent.inputMint];if(!cap||cap.perTrade<=0n||cap.total<=0n||cap.spent<0n||intent.inputAmount>cap.perTrade||cap.spent+intent.inputAmount>cap.total)throw Error('Spending cap exceeded');
  if(!Number.isSafeInteger(p.nonce)||p.nonce<0||p.nonce>=Number.MAX_SAFE_INTEGER)throw Error('Invalid nonce');
  return {...p,nonce:p.nonce+1,caps:{...p.caps,[intent.inputMint]:{...cap,spent:cap.spent+intent.inputAmount}}};
}
export function revokePermission(p: TradingPermission, owner: string): TradingPermission {
  if(owner!==p.owner)throw Error('Only the owner can revoke');return {...p,revoked:true};
}
// Fail closed until an actual chain-enforced adapter is implemented and tested.
export function executeCustomerTrade(): never {
  throw Error('No deployed revocable permission adapter: customer wallet execution is disabled');
}
