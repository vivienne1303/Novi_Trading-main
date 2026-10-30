import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import bs58 from 'bs58';
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, TransactionInstruction,
  TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { AccountLayout, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { swigSdk } from './swigSdk.js';
const { Actions, getSignInstructions } = swigSdk;
import { assertMainnet, findDelegate, JUPITER, loadOwnedVault, tierLimits, USDC, WSOL, vaultAta } from './swigVault.js';

export interface VaultConfig {
  owner: string; vault: string; roleId: number; executor: string; tier: string;
  expiresAt: number; enabled: boolean;
}
export interface SwapRequest {
  id: string; side: 'buy' | 'sell'; amount: string;
  solUsdAtOrBelow?: number; solUsdAtOrAbove?: number;
}
export class PriceConditionUnmet extends Error {}
export interface SwapBuild {
  inputMint: string; outputMint: string; inAmount: string; outAmount: string;
  otherAmountThreshold: string; slippageBps: number; swapMode: string; priceImpactPct: string;
  swapInstruction: { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string };
  setupInstructions?: unknown[]; cleanupInstruction?: unknown; otherInstructions?: unknown[]; tipInstruction?: unknown;
  addressesByLookupTableAddress?: Record<string, string[]>; transactionVersion?: number;
}
type OrderState = 'submitted' | 'unknown' | 'finalized' | 'failed';
interface StoredOrder { fingerprint: string; signature: string; state: OrderState; side: 'buy' | 'sell'; amount: string; time: number }
interface State { orders: Record<string, StoredOrder> }
export function validateVaultConfig(c: VaultConfig) {
  for (const key of [c.owner, c.vault, c.executor]) new PublicKey(key);
  if (c.owner === c.executor) throw Error('Executor must be separate from owner');
  tierLimits(c.tier);
  if (!Number.isSafeInteger(c.roleId) || c.roleId < 0 || !Number.isSafeInteger(c.expiresAt) || c.expiresAt <= 0 || typeof c.enabled !== 'boolean') throw Error('Invalid vault configuration');
}
export function validateSwap(c: VaultConfig, r: SwapRequest, quote: SwapBuild) {
  if (!/^[\w-]{1,100}$/.test(r.id) || !['buy', 'sell'].includes(r.side) || !/^[1-9]\d{0,18}$/.test(r.amount)) throw Error('Invalid swap request');
  const limits = tierLimits(c.tier);
  if (BigInt(r.amount) > (r.side === 'buy' ? limits.buy : limits.sell)) throw Error('Per-order cap exceeded');
  const [input, output] = r.side === 'buy' ? [USDC, WSOL] : [WSOL, USDC];
  if (quote.inputMint !== input.toBase58() || quote.outputMint !== output.toBase58() || quote.inAmount !== r.amount || quote.swapMode !== 'ExactIn') throw Error('Quote does not match order');
  if (!/^[1-9]\d*$/.test(quote.outAmount) || !/^[1-9]\d*$/.test(quote.otherAmountThreshold) ||
      !Number.isInteger(quote.slippageBps) || quote.slippageBps < 0 || quote.slippageBps > 50 ||
      BigInt(quote.otherAmountThreshold) * 10000n < BigInt(quote.outAmount) * 9950n ||
      BigInt(quote.otherAmountThreshold) > BigInt(quote.outAmount)) throw Error('Invalid output or slippage');
  // Jupiter V2 expresses price impact as a ratio, not percentage points.
  if (typeof quote.priceImpactPct !== 'string' || !quote.priceImpactPct.trim() || !Number.isFinite(Number(quote.priceImpactPct)) || Math.abs(Number(quote.priceImpactPct)) > .005) throw Error('Price impact limit exceeded');
  if (quote.transactionVersion !== undefined && quote.transactionVersion !== 0) throw Error('Only v0 swaps supported');
  for (const price of [r.solUsdAtOrBelow, r.solUsdAtOrAbove]) {
    if (price !== undefined && (!Number.isFinite(price) || price <= 0)) throw Error('Invalid price condition');
  }
  // These are effective swap prices in USDC, including route spread. They are
  // thresholds for explicit automation rules, not an oracle or valuation feed.
  const effectivePrice = r.side === 'buy' ? Number(quote.inAmount) * 1000 / Number(quote.outAmount)
    : Number(quote.outAmount) * 1000 / Number(quote.inAmount);
  if (!Number.isFinite(effectivePrice) || effectivePrice <= 0) throw Error('Invalid effective price');
  if ((r.solUsdAtOrBelow !== undefined && effectivePrice > r.solUsdAtOrBelow) ||
      (r.solUsdAtOrAbove !== undefined && effectivePrice < r.solUsdAtOrAbove)) throw new PriceConditionUnmet('Waiting for configured SOL/USDC price condition');
  if (quote.swapInstruction?.programId !== JUPITER.toBase58()) throw Error('Unapproved swap program');
  if (quote.cleanupInstruction || quote.tipInstruction || quote.otherInstructions?.length) throw Error('Unexpected additional swap instructions');
}
export async function fetchVaultSwap(c: VaultConfig, r: SwapRequest, wallet: PublicKey, apiKey?: string): Promise<SwapBuild> {
  const input = r.side === 'buy' ? USDC : WSOL, output = r.side === 'buy' ? WSOL : USDC;
  const params = new URLSearchParams({ inputMint: input.toBase58(), outputMint: output.toBase58(),
    amount: r.amount, taker: wallet.toBase58(), payer: c.executor, destinationTokenAccount: vaultAta(output, wallet).toBase58(),
    slippageBps: '50', wrapAndUnwrapSol: 'false', maxAccounts: '32', transactionVersion: '0' });
  const response = await fetch(`https://api.jup.ag/swap/v2/build?${params}`, {
    headers: apiKey ? { 'x-api-key': apiKey } : {}, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw Error(`Jupiter build failed (${response.status})`);
  const quote = await response.json() as SwapBuild;
  validateSwap(c, r, quote);
  return quote;
}
/** A real Swig/Jupiter execution path. No constructor, preview, or owner action
 * calls a signer or broadcasts. Live calls require three separate opt-ins.
 * Swig enforces aggregate allowances, Jupiter program scope and session expiry.
 * Per-order, recipient, price and calendar expiry checks are software controls.
 */
export class SwigTradingService {
  private readonly config: VaultConfig;
  constructor(private readonly options: { connection: Connection; config: VaultConfig;
    directory: string; liveEnabled?: boolean; signer?: Keypair; apiKey?: string }) {
    validateVaultConfig(options.config);
    this.config = structuredClone(options.config);
  }
  private get connection() { return this.options.connection; }
  private async permission() {
    const c = this.config;
    if (Date.now() >= c.expiresAt) throw Error('Calendar authorization has expired');
    await assertMainnet(this.connection);
    const loaded = await loadOwnedVault(this.connection, new PublicKey(c.vault), new PublicKey(c.owner));
    const role = findDelegate(loaded.swig, c.roleId, new PublicKey(c.owner));
    if (role.authority.sessionKey.toBase58() !== c.executor || BigInt(await this.connection.getSlot('confirmed')) >= role.authority.expirySlot) throw Error('Session expired or executor changed');
    const usdc = role.actions.tokenSpendLimit(USDC), sol = role.actions.tokenSpendLimit(WSOL), limits = tierLimits(c.tier);
    if (usdc === null || sol === null || usdc < 0n || sol < 0n || usdc > limits.buys || sol > limits.sells) throw Error('Unexpected on-chain spending allowance');
    const expected = Actions.set().programLimit({ programId: JUPITER }).tokenLimit({ mint: USDC, amount: usdc })
      .tokenLimit({ mint: WSOL, amount: sol }).get();
    if (!Buffer.from(expected.bytes()).equals(Buffer.from(role.actions.bytes()))) throw Error('Vault role permissions do not match Novi policy');
    return { ...loaded, role, usdc, sol };
  }
  private readState(): State {
    try {
      const state: State = JSON.parse(readFileSync(join(this.options.directory, 'swig-orders.json'), 'utf8'));
      if (!state || !state.orders || Array.isArray(state.orders)) throw Error('Invalid execution journal');
      for (const [id, receipt] of Object.entries(state.orders)) {
        if (!/^[a-f0-9]{64}$/.test(id) || !receipt || !/^[a-f0-9]{64}$/.test(receipt.fingerprint) ||
            !['submitted', 'unknown', 'finalized', 'failed'].includes(receipt.state) || !['buy', 'sell'].includes(receipt.side) ||
            !/^[1-9]\d{0,18}$/.test(receipt.amount) || !Number.isSafeInteger(receipt.time) ||
            typeof receipt.signature !== 'string' || bs58.decode(receipt.signature).length !== 64) throw Error('Corrupted execution receipt');
      }
      return state;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { orders: {} };
      throw error;
    }
  }
  history() { return structuredClone(this.readState()); }
  private save(state: State) {
    const path = join(this.options.directory, 'swig-orders.json');
    writeFileSync(path + '.tmp', JSON.stringify(state), { mode: 0o600, flush: true });
    renameSync(path + '.tmp', path);
  }
  private async lock<T>(work: () => Promise<T>) {
    mkdirSync(this.options.directory, { recursive: true });
    const path = join(this.options.directory, 'swig-execution.lock'), fd = openSync(path, 'wx', 0o600);
    try { return await work(); } finally { closeSync(fd); unlinkSync(path); }
  }
  private paused() { return existsSync(join(this.options.directory, 'PAUSED')); }
  pause() { mkdirSync(this.options.directory, { recursive: true }); writeFileSync(join(this.options.directory, 'PAUSED'), 'Paused by operator'); }
  private used(state: State, side: 'buy' | 'sell') {
    // Failed/unknown attempts conservatively retain their full reserved budgets.
    return Object.values(state.orders).filter(r => r.side === side).reduce((n, r) => n + BigInt(r.amount), 0n);
  }
  private async prepare(request: SwapRequest) {
    const c = this.config;
    // Validate input even before any quote or RPC call.
    if (!/^[\w-]{1,100}$/.test(request.id) || !['buy', 'sell'].includes(request.side) || !/^[1-9]\d{0,18}$/.test(request.amount)) throw Error('Invalid swap request');
    const limits = tierLimits(c.tier);
    if (BigInt(request.amount) > (request.side === 'buy' ? limits.buy : limits.sell)) throw Error('Per-order cap exceeded');
    const grant = await this.permission();
    if (BigInt(request.amount) > (request.side === 'buy' ? grant.usdc : grant.sol)) throw Error('On-chain allowance exhausted');
    const created = Date.now(), quote = await fetchVaultSwap(c, request, grant.wallet, this.options.apiKey);
    const input = request.side === 'buy' ? USDC : WSOL, output = request.side === 'buy' ? WSOL : USDC;
    const accounts = [vaultAta(input, grant.wallet), vaultAta(output, grant.wallet)];
    const before = await this.connection.getMultipleAccountsInfo(accounts, 'confirmed');
    const amounts = before.map((info, index) => {
      if (!info || !info.owner.equals(TOKEN_PROGRAM_ID)) throw Error('Initialize both vault token accounts before trading');
      const token = AccountLayout.decode(info.data);
      if (!token.owner.equals(grant.wallet) || !token.mint.equals(index === 0 ? input : output) || token.delegateOption || token.closeAuthorityOption || token.state !== 1) throw Error('Unexpected vault token account');
      return token.amount;
    });
    if (amounts[0] < BigInt(request.amount)) throw Error('Insufficient vault balance');
    // Setup is performed by the owner ahead of time. Ignore Jupiter's redundant
    // ATA setup only after confirming both accounts exist; never forward it.
    const raw = quote.swapInstruction;
    const inner = new TransactionInstruction({ programId: JUPITER,
      keys: raw.accounts.map(k => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable })),
      data: Buffer.from(raw.data, 'base64') });
    if (inner.keys.some(k => k.isSigner && !k.pubkey.equals(grant.wallet))) throw Error('Unexpected inner signer');
    if (!accounts.every(a => inner.keys.some(k => k.isWritable && k.pubkey.equals(a)))) throw Error('Swap omits vault token accounts');
    const wrapped = await getSignInstructions(grant.swig, c.roleId, [inner], false, { payer: new PublicKey(c.executor) });
    const tables = await Promise.all(Object.keys(quote.addressesByLookupTableAddress || {}).map(async address => {
      const table = (await this.connection.getAddressLookupTable(new PublicKey(address))).value;
      if (!table) throw Error('Lookup table unavailable');
      return table;
    }));
    const lifetime = await this.connection.getLatestBlockhash('confirmed');
    const transaction = new VersionedTransaction(new TransactionMessage({ payerKey: new PublicKey(c.executor),
      recentBlockhash: lifetime.blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1000 }), ...wrapped] }).compileToV0Message(tables));
    const simulation = await this.connection.simulateTransaction(transaction, { sigVerify: false, commitment: 'confirmed',
      accounts: { encoding: 'base64', addresses: accounts.map(a => a.toBase58()) } });
    if (simulation.value.err || !simulation.value.accounts?.every(Boolean)) throw Error('Vault swap simulation failed');
    const after = simulation.value.accounts.map((info, index) => {
      if (!info || info.owner !== TOKEN_PROGRAM_ID.toBase58()) throw Error('Invalid simulated token account');
      const data = AccountLayout.decode(Buffer.from(info.data[0], 'base64'));
      if (!data.owner.equals(grant.wallet) || !data.mint.equals(index === 0 ? input : output) || data.delegateOption || data.closeAuthorityOption || data.state !== 1) throw Error('Simulated token authority changed');
      return data.amount;
    });
    if (amounts[0] - after[0] !== BigInt(request.amount) || after[1] - amounts[1] < BigInt(quote.otherAmountThreshold)) throw Error('Simulated vault balance changes do not match swap');
    await this.permission();
    if (Date.now() - created > 20000) throw Error('Swap quote is stale');
    return { transaction, quote, expiresAt: created + 20000 };
  }
  async preview(request: SwapRequest) {
    const prepared = await this.prepare(structuredClone(request));
    return { mode: 'preview', inputAmount: prepared.quote.inAmount, outputAmount: prepared.quote.outAmount,
      minimumOutput: prepared.quote.otherAmountThreshold, expiresAt: prepared.expiresAt, broadcast: false };
  }
  async execute(request: SwapRequest) {
    const c = this.config, signer = this.options.signer;
    if (this.options.liveEnabled !== true || !c.enabled || !signer || signer.publicKey.toBase58() !== c.executor) throw Error('Live vault trading disabled or executor not configured');
    const intent = structuredClone(request);
    return this.lock(async () => {
      if (this.paused()) throw Error('Vault trading paused');
      const state = this.readState();
      const id = createHash('sha256').update(intent.id).digest('hex');
      const fingerprint = createHash('sha256').update(JSON.stringify([c, intent])).digest('hex');
      const previous = state.orders[id];
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw Error('Order ID reused with different contents');
        return { ...previous };
      }
      if (Object.values(state.orders).some(r => ['unknown', 'submitted'].includes(r.state))) throw Error('Reconcile unsettled swaps first');
      if (!/^[1-9]\d{0,18}$/.test(intent.amount) || !['buy', 'sell'].includes(intent.side)) throw Error('Invalid swap request');
      const limits = tierLimits(c.tier);
      if (this.used(state, intent.side) + BigInt(intent.amount) > (intent.side === 'buy' ? limits.buys : limits.sells)) throw Error('Cumulative gross spending cap exceeded');
      const prepared = await this.prepare(intent);
      if (this.paused() || Date.now() >= prepared.expiresAt || Date.now() >= c.expiresAt) throw Error('Swap paused or expired');
      prepared.transaction.sign([signer]);
      const signature = bs58.encode(prepared.transaction.signatures[0]);
      const receipt: StoredOrder = { fingerprint, signature, state: 'unknown', side: intent.side, amount: intent.amount, time: Date.now() };
      state.orders[id] = receipt;
      this.save(state); // Signature is known and durable BEFORE any network send.
      try {
        const returned = await this.connection.sendRawTransaction(prepared.transaction.serialize(), { skipPreflight: false, maxRetries: 0, preflightCommitment: 'confirmed' });
        if (returned !== signature) throw Error('RPC signature mismatch');
        receipt.state = 'submitted';
      } catch { this.pause(); }
      this.save(state);
      return { ...receipt };
    });
  }
  async reconcile() {
    return this.lock(async () => {
      await assertMainnet(this.connection);
      const state = this.readState();
      for (const receipt of Object.values(state.orders).filter(r => ['unknown', 'submitted'].includes(r.state))) {
        const observation = (await this.connection.getSignatureStatuses([receipt.signature], { searchTransactionHistory: true })).value[0];
        if (observation?.confirmationStatus === 'finalized') receipt.state = observation.err ? 'failed' : 'finalized';
      }
      this.save(state);
      return state;
    });
  }
}
