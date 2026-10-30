import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { Keypair, PublicKey, Transaction, VersionedTransaction, SystemProgram } from '@solana/web3.js';
import { AccountLayout, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import swigSdk from '@swig-wallet/classic';
const { Actions, createEd25519AuthorityInfo, SWIG_PROGRAM_ADDRESS, Swig, getSwigWalletAddress } = swigSdk;
import { AuthorityType, getEd25519SessionEncoder, getSwigCodec } from '@swig-wallet/coder';
import bs58 from 'bs58';
import { spawnSync } from 'node:child_process';
import { delegateActions, findDelegate, JUPITER, MAINNET_GENESIS, MAX_SESSION_SLOTS, prepareOwnerAction, USDC, WSOL, vaultAta } from '../dist/web/swigVault.js';
import { PriceConditionUnmet, SwigTradingService, validateSwap } from '../dist/web/swigTrading.js';
import { validateAutomation } from '../dist/vaultRunner.js';

const directory = mkdtempSync(resolve('.swig-vault-test-'));
const owner = Keypair.generate().publicKey, executor = Keypair.generate(), address = Keypair.generate().publicKey;
const id = new Uint8Array(32).fill(7), actions = delegateActions('low');
let revoked = false, broadcasts = 0, failBroadcast = false, failedSimulation = false, badOutput = false;
let slot = 100, sessionActions = actions;
const rootInfo = createEd25519AuthorityInfo(owner);
const sessionData = getEd25519SessionEncoder().encode({ publicKey: owner.toBytes(), sessionKey: executor.publicKey.toBytes(), maxSessionLength: MAX_SESSION_SLOTS, currentSessionExpiration: 999999n });
function accountData() {
  let offset = 0;
  const roles = [[rootInfo.type, rootInfo.data, Actions.set().all().get()],
    ...(!revoked ? [[AuthorityType.Ed25519Session, sessionData, sessionActions]] : [])];
  const buffers = roles.map(([type, authority, permissions], index) => {
    const payload = Buffer.concat([Buffer.from(authority), Buffer.from(permissions.bytes())]);
    offset += 16 + payload.length;
    const header = Buffer.alloc(16);
    header.writeUInt16LE(type, 0); header.writeUInt16LE(authority.length, 2); header.writeUInt16LE(permissions.count, 4);
    header.writeUInt32LE(index, 8); header.writeUInt32LE(offset, 12);
    return Buffer.concat([header, payload]);
  });
  return Buffer.from(getSwigCodec().encode({ discriminator: 1, bump: 1, id, roles: roles.length,
    role_counter: 2, reserved_lamports_or_bump: 1n, roles_buffer: Buffer.concat(buffers) }));
}
const wallet = await getSwigWalletAddress(Swig.fromRawAccountData(address, accountData()));
const config = { owner: owner.toBase58(), vault: address.toBase58(), roleId: 1,
  executor: executor.publicKey.toBase58(), tier: 'low', enabled: false, expiresAt: Date.now() + 3600000 };
const request = { id: 'entry-1', side: 'buy', amount: '1000000', solUsdAtOrBelow: 101 };
const quote = { inputMint: USDC.toBase58(), outputMint: WSOL.toBase58(), inAmount: '1000000',
  outAmount: '10000000', otherAmountThreshold: '9950000', slippageBps: 50, swapMode: 'ExactIn',
  priceImpactPct: '0.001', transactionVersion: 0, setupInstructions: [], otherInstructions: [],
  swapInstruction: { programId: JUPITER.toBase58(), accounts: [
    { pubkey: wallet.toBase58(), isSigner: true, isWritable: false },
    ...[USDC, WSOL].map(mint => ({ pubkey: vaultAta(mint, wallet).toBase58(), isSigner: false, isWritable: true }))], data: Buffer.from([1, 2]).toString('base64') } };
function token(mint, amount) {
  const data = Buffer.alloc(AccountLayout.span);
  AccountLayout.encode({ mint, owner: wallet, amount, delegateOption: 0, delegate: PublicKey.default,
    state: 1, isNativeOption: mint.equals(WSOL) ? 1 : 0, isNative: 2039280n, delegatedAmount: 0n,
    closeAuthorityOption: 0, closeAuthority: PublicKey.default }, data);
  return data;
}
const connection = {
  getGenesisHash: async () => MAINNET_GENESIS,
  getSlot: async () => slot,
  getAccountInfo: async () => ({ owner: SWIG_PROGRAM_ADDRESS, data: accountData() }),
  getMultipleAccountsInfo: async () => [
    { owner: TOKEN_PROGRAM_ID, data: token(USDC, 100000000n) },
    { owner: TOKEN_PROGRAM_ID, data: token(WSOL, 1000000000n) }],
  getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1000 }),
  simulateTransaction: async () => ({ value: { err: failedSimulation ? { InstructionError: [0, 'mock'] } : null,
    accounts: [token(USDC, 99000000n), token(WSOL, badOutput ? 1000000000n : 1010000000n)]
      .map(data => ({ owner: TOKEN_PROGRAM_ID.toBase58(), data: [data.toString('base64'), 'base64'] })) } }),
  sendRawTransaction: async bytes => {
    broadcasts++;
    const tx = VersionedTransaction.deserialize(bytes);
    const state = JSON.parse(readFileSync(join(directory, 'swig-orders.json'), 'utf8'));
    assert.equal(Object.values(state.orders).at(-1).signature, bs58.encode(tx.signatures[0]), 'signature must be durable before broadcast');
    if (failBroadcast) throw Error('ambiguous RPC timeout');
    return bs58.encode(tx.signatures[0]);
  },
  getSignatureStatuses: async () => ({ value: [{ confirmationStatus: 'finalized', err: null }] }),
};
const originalFetch = globalThis.fetch;
globalThis.fetch = async url => {
  const params = new URL(url).searchParams;
  assert.equal(params.get('destinationTokenAccount'), vaultAta(WSOL, wallet).toBase58());
  assert.equal(params.get('wrapAndUnwrapSol'), 'false');
  return { ok: true, json: async () => structuredClone(quote) };
};
const make = (extra = {}) => new SwigTradingService({ connection, config, directory, ...extra });
try {
  assert.equal(actions.isRoot(), false); assert.equal(actions.canManageAuthority(), false);
  assert.equal(actions.canSpendSol(1n), false); assert.equal(actions.canUseProgram(SystemProgram.programId), false);
  assert.equal(actions.canUseProgram(TOKEN_PROGRAM_ID), false); assert.equal(actions.canUseProgram(JUPITER), true);
  assert.equal(actions.tokenSpendLimit(USDC), 100000000n); assert.equal(actions.tokenSpendLimit(WSOL), 1000000000n);
  const create = await prepareOwnerAction(connection, { action: 'create', owner: config.owner });
  assert.equal(Transaction.from(Buffer.from(create.transaction, 'base64')).signatures.every(s => s.signature === null), true);
  for (const action of ['authorize', 'activate', 'revoke', 'withdraw']) {
    const result = await prepareOwnerAction(connection, { action, owner: config.owner, vault: config.vault,
      tier: 'low', roleId: 1, mint: USDC.toBase58(), amount: '1' }, executor.publicKey);
    const tx = Transaction.from(Buffer.from(result.transaction, 'base64'));
    assert(tx.feePayer.equals(owner));
    assert(tx.signatures.every(s => s.signature === null), 'owner builders never sign');
  }
  assert.throws(() => findDelegate(Swig.fromRawAccountData(address, accountData()), 0, owner));
  validateSwap(config, request, quote);
  for (const patch of [{ inputMint: WSOL.toBase58() }, { inAmount: '2' }, { otherAmountThreshold: '1' },
    { priceImpactPct: '0.006' }, { priceImpactPct: 'NaN' }, { slippageBps: 51 }, { transactionVersion: 1 },
    { cleanupInstruction: {} }, { tipInstruction: {} }, { swapInstruction: { programId: TOKEN_PROGRAM_ID.toBase58() } }]) {
    assert.throws(() => validateSwap(config, request, { ...quote, ...patch }));
  }
  assert.throws(() => validateSwap(config, { ...request, solUsdAtOrBelow: 99 }, quote), PriceConditionUnmet);
  validateAutomation({ vault: config, pollSeconds: 15, rules: [request] });
  assert.throws(() => validateAutomation({ vault: config, pollSeconds: 15, rules: [{ ...request, afterOrderId: request.id }] }));
  const configPath = join(directory, 'automation.json');
  writeFileSync(configPath, JSON.stringify({ vault: config, pollSeconds: 15, rules: [request] }));
  const checked = spawnSync(process.execPath, ['dist/vaultRunner.js', configPath, '--check'], { encoding: 'utf8', env: { ...process.env, NOVI_VAULT_RPC_URL: 'invalid-rpc-deliberately' } });
  assert.equal(checked.status, 0, checked.stderr); assert.match(checked.stdout, /No RPC, signing or submission/);
  const blocked = spawnSync(process.execPath, ['dist/vaultRunner.js', configPath, '--live', '--once'], { encoding: 'utf8' });
  assert.equal(blocked.status, 1, 'disabled configuration must reject --live before loading any signer');
  await assert.rejects(() => make().execute(request), /disabled/);
  assert.equal((await make().preview(request)).broadcast, false); assert.equal(broadcasts, 0);
  revoked = true; await assert.rejects(() => make().preview(request), /session role/); revoked = false;
  slot = 999999; await assert.rejects(() => make().preview(request), /expired/); slot = 100;
  sessionActions = Actions.set().programLimit({ programId: JUPITER }).programLimit({ programId: SystemProgram.programId })
    .tokenLimit({ mint: USDC, amount: 100000000n }).tokenLimit({ mint: WSOL, amount: 1000000000n }).get();
  await assert.rejects(() => make().preview(request), /permissions do not match/); sessionActions = actions;
  badOutput = true; await assert.rejects(() => make().preview(request), /balance changes/); badOutput = false;
  failedSimulation = true; await assert.rejects(() => make().preview(request), /simulation failed/); failedSimulation = false;
  const liveOptions = { config: { ...config, enabled: true }, liveEnabled: true, signer: executor };
  const service = make(liveOptions);
  assert.equal((await service.execute(request)).state, 'submitted'); assert.equal(broadcasts, 1);
  const restart = make(liveOptions);
  assert.equal((await restart.execute(request)).state, 'submitted'); assert.equal(broadcasts, 1);
  await assert.rejects(() => restart.execute({ ...request, id: 'entry-2' }), /Reconcile/);
  await restart.reconcile();
  failBroadcast = true;
  assert.equal((await restart.execute({ ...request, id: 'entry-2' })).state, 'unknown'); assert.equal(broadcasts, 2);
  await assert.rejects(() => restart.execute({ ...request, id: 'entry-3' }), /paused/);
  await restart.reconcile();
  writeFileSync(join(directory, 'swig-orders.json'), '{broken');
  assert.throws(() => make().history());
  console.log('PASS: real SDK unsigned owner builders; scoped allowances; quote checks; price rules; mocked simulation, revocation, disabled execution, durable signature, restart deduplication, finality and ambiguous sends. No real RPC or wallet calls.');
} finally { globalThis.fetch = originalFetch; rmSync(directory, { recursive: true, force: true }); }
