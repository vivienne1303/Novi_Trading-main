import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import { product, addSubscriptionMonth, verifySubscriptionPayment } from '../dist/web/product.js';
const wallet=Keypair.generate().publicKey.toBase58(),reference=Keypair.generate().publicKey.toBase58();
const createdAt=Date.UTC(2026,9,14), invoice={wallet,reference,createdAt,expiresAt:createdAt+86400000};
const balance=(owner,amount,index)=>({owner,accountIndex:index,mint:product.subscription.mint,uiTokenAmount:{amount:String(amount),decimals:6}});
const tx={finalized:true,blockTime:createdAt/1000+10,transaction:{message:{accountKeys:[{pubkey:wallet,signer:true},{pubkey:reference,signer:false}]}},meta:{err:null,
  preTokenBalances:[balance(wallet,50000000,0),balance(product.subscription.recipient,1000000,1)],
  postTokenBalances:[balance(wallet,30000000,0),balance(product.subscription.recipient,21000000,1)]}};
verifySubscriptionPayment(invoice,tx);
for(const mutate of [
  t=>t.finalized=false, t=>t.meta.err={InstructionError:[0,'failure']},
  t=>t.blockTime=createdAt/1000-1,
  t=>t.blockTime=invoice.expiresAt/1000+1,
  t=>t.transaction.message.accountKeys[0].signer=false,
  t=>t.transaction.message.accountKeys.pop(),
  t=>t.meta.postTokenBalances[1].uiTokenAmount.amount='20999999',
  t=>t.meta.postTokenBalances[1].mint=Keypair.generate().publicKey.toBase58(),
  t=>t.meta.postTokenBalances[1].owner=wallet,
  t=>t.meta.postTokenBalances[0].uiTokenAmount.amount='50000000',
  t=>delete t.meta.preTokenBalances,
]){const bad=structuredClone(tx);mutate(bad);assert.throws(()=>verifySubscriptionPayment(invoice,bad));}
assert.equal(addSubscriptionMonth(Date.UTC(2026,0,31,12)),Date.UTC(2026,1,28,12));
assert.equal(addSubscriptionMonth(Date.UTC(2028,0,31)),Date.UTC(2028,1,29));
assert.equal(product.subscription.checkoutEnabled,false);
assert.equal(product.execution.enabled,false);
console.log('PASS: subscription terms, calendar renewal, USDC mint/amount/recipient/payer/reference/finality checks; execution and checkout fail closed');
