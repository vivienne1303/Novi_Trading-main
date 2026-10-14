import { PublicKey } from '@solana/web3.js';

export const product = {
  subscription: {
    amountUsdc: 20,
    amountAtomic: '20000000',
    currency: 'USDC',
    network: 'solana-mainnet',
    mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    recipient: 'BjE9givgn76we7v5tFAWe8km5wyP7cnaWDZqGm3ZGz5N',
    billingPeriod: 'calendar-month',
    automaticRenewal: false,
    checkoutEnabled: false,
  },
  execution: {
    venue: 'Jupiter spot',
    authorization: 'unattended-with-revocable-limits',
    enabled: false,
    reason: 'No on-chain permission/vault adapter is configured.',
  },
};
new PublicKey(product.subscription.recipient);
new PublicKey(product.subscription.mint);

// Clamp to the last day of the next UTC month, retaining the time of day.
export function addSubscriptionMonth(time: number): number {
  if (!Number.isFinite(time)) throw Error('Invalid subscription time');
  const date = new Date(time);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + 1);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, last));
  return date.getTime();
}

export interface PaymentInvoice {
  wallet: string;
  reference: string;
  createdAt: number;
  expiresAt: number;
}
interface TokenBalance {
  accountIndex: number; mint: string; owner?: string;
  uiTokenAmount: { amount: string; decimals: number };
}
export interface PaymentObservation {
  finalized: boolean;
  blockTime: number | null;
  transaction: { message: { accountKeys: { pubkey: string; signer: boolean }[] } };
  meta: { err: unknown; preTokenBalances?: TokenBalance[]; postTokenBalances?: TokenBalance[] } | null;
}

// Input must come from a trusted mainnet RPC, never from browser JSON.
// This is a verification component, not an entitlement issuer or live checkout.
export function verifySubscriptionPayment(invoice: PaymentInvoice, tx: PaymentObservation): void {
  new PublicKey(invoice.wallet); new PublicKey(invoice.reference);
  if (invoice.wallet === product.subscription.recipient) throw Error('Self-payment is not a subscription');
  if (!Number.isFinite(invoice.createdAt) || !Number.isFinite(invoice.expiresAt) || invoice.expiresAt <= invoice.createdAt) throw Error('Invalid invoice window');
  if (!tx.finalized || !tx.meta || tx.meta.err !== null || tx.blockTime === null) throw Error('Payment is not successfully finalized');
  const time = tx.blockTime * 1000;
  if (time < invoice.createdAt || time > invoice.expiresAt) throw Error('Payment is outside the invoice window');
  const keys = tx.transaction.message.accountKeys;
  if (!keys.some(k => k.pubkey === invoice.wallet && k.signer)) throw Error('Invoice wallet did not sign payment');
  if (!keys.some(k => k.pubkey === invoice.reference && !k.signer)) throw Error('Invoice reference is missing');
  const pre = tx.meta.preTokenBalances, post = tx.meta.postTokenBalances;
  if (!pre || !post) throw Error('Token balances unavailable');
  const sum = (balances: TokenBalance[], owner: string): bigint => {
    let total = 0n;
    for (const b of balances.filter(b => b.owner === owner && b.mint === product.subscription.mint)) {
      if (b.uiTokenAmount.decimals !== 6 || !/^\d+$/.test(b.uiTokenAmount.amount)) throw Error('Invalid USDC balance');
      total += BigInt(b.uiTokenAmount.amount);
    }
    return total;
  };
  const amount = BigInt(product.subscription.amountAtomic);
  if (sum(post, product.subscription.recipient) - sum(pre, product.subscription.recipient) !== amount) throw Error('Recipient did not receive exactly 20 USDC');
  if (sum(pre, invoice.wallet) - sum(post, invoice.wallet) !== amount) throw Error('Invoice wallet did not pay exactly 20 USDC');
}
