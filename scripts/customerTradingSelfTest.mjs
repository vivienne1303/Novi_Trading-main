import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { CustomerTradingController } from '../dist/web/customerTrading.js';

const directory = mkdtempSync(resolve('.customer-trading-test-'));
let calls = 0, revoked = false, ambiguous = false;
const permission = { owner: 'owner', executor: 'executor', revoked: false, expiresAt: 1000,
  nonce: 0, allowedMints: ['USDC', 'SOL'], allowedProgram: 'swap',
  caps: { USDC: { perTrade: 20n, total: 30n, spent: 0n } }, maxSlippageBps: 50 };
const order = { owner: 'owner', permissionAddress: 'vault', idempotencyKey: 'signal-1', intent: {
  executor: 'executor', nonce: 0, inputMint: 'USDC', outputMint: 'SOL', inputAmount: 20n,
  minimumOutput: 995n, quotedOutput: 1000n, program: 'swap', destinationOwner: 'owner', quoteExpiresAt: 500 } };
const adapter = { network: 'solana-mainnet', programId: 'vault-program',
  readPermission: async () => ({ ...permission, revoked }),
  simulate: async () => {},
  execute: async () => { calls++; if (ambiguous) throw Error('timeout after broadcast'); return 'mock-signature'; },
  reconcile: async () => 'finalized', buildOwnerRevocation: async () => new Uint8Array() };
const make = (extra = {}) => new CustomerTradingController({ directory, adapter, liveEnabled: true, now: () => 100, ...extra });
try {
  const disabled = make({ liveEnabled: false });
  assert.throws(() => disabled.resume(), /disabled/);
  await assert.rejects(() => disabled.execute(order), /disabled/);
  assert.throws(() => make({ adapter: undefined }).resume(), /adapter/);
  const controller = make();
  await assert.rejects(() => controller.execute(order), /paused/);
  controller.resume();
  revoked = true;
  await assert.rejects(() => controller.execute(order), /revoked/);
  revoked = false;
  adapter.simulate = async () => { revoked = true; };
  await assert.rejects(() => controller.execute(order), /revoked/);
  revoked = false; adapter.simulate = async () => {};
  assert.equal(calls, 0);
  const results = await Promise.allSettled([controller.execute(order), controller.execute(order)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(calls, 1);
  const restarted = make(); restarted.resume();
  assert.equal((await restarted.execute(order)).state, 'submitted');
  assert.equal(calls, 1, 'restart must not resubmit');
  await assert.rejects(() => restarted.execute({ ...order, owner: 'other' }), /reused/);
  await assert.rejects(() => restarted.execute({ ...order, idempotencyKey: 'signal-2' }), /Reconcile/);
  assert.equal((await restarted.reconcile('signal-1')).state, 'finalized');
  ambiguous = true;
  assert.equal((await restarted.execute({ ...order, idempotencyKey: 'signal-2' })).state, 'unknown');
  assert.equal(restarted.status().paused, true);
  restarted.resume();
  assert.equal((await restarted.execute({ ...order, idempotencyKey: 'signal-2' })).state, 'unknown');
  assert.equal(calls, 2);
  await assert.rejects(() => restarted.reconcile('signal-2'), /No signature/);
  await assert.rejects(() => restarted.execute({ ...order, idempotencyKey: 'signal-3' }), /Reconcile/);
  console.log('PASS: disabled defaults, pause, revocation race, concurrent exclusion, durable replay protection, finality and ambiguous submission recovery. Mock adapter only; no network or wallet calls.');
} finally { rmSync(directory, { recursive: true, force: true }); }
