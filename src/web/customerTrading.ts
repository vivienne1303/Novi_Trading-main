import { mkdirSync, openSync, closeSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { reserveTrade, type CustomerVaultAdapter, type TradeIntent } from './tradingPermission.js';

type Outcome = 'reserved' | 'submitted' | 'finalized' | 'failed' | 'unknown';
interface Receipt { fingerprint: string; state: Outcome; signature?: string; updatedAt: number }
interface Journal { orders: Record<string, Receipt> }
export interface CustomerOrder {
  owner: string;
  permissionAddress: string;
  idempotencyKey: string;
  intent: TradeIntent;
}

/** Operator-side controller. The adapter MUST enforce policy on chain.
 * No private keys, wallet connection events, or browser-supplied permissions
 * constitute authorization. Construction alone never starts a trading loop.
 */
export class CustomerTradingController {
  private paused = true;
  constructor(private readonly options: {
    directory: string;
    adapter?: CustomerVaultAdapter;
    liveEnabled?: boolean;
    now?: () => number;
  }) {}

  status() {
    return { enabled: this.options.liveEnabled === true && !!this.options.adapter,
      paused: this.paused, mode: 'revocable-vault' as const };
  }
  pause() { this.paused = true; }
  resume() {
    this.requireAdapter();
    this.paused = false;
  }
  private now() { return (this.options.now ?? Date.now)(); }
  private requireAdapter() {
    if (this.options.liveEnabled !== true) throw Error('Customer live trading is disabled');
    const adapter = this.options.adapter;
    if (!adapter || adapter.network !== 'solana-mainnet' || !adapter.programId) {
      throw Error('A chain-enforced mainnet vault adapter is required');
    }
    return adapter;
  }
  private readJournal(): Journal {
    try { return JSON.parse(readFileSync(join(this.options.directory, 'orders.json'), 'utf8')); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { orders: {} };
      throw error; // Corruption must never reset replay protection.
    }
  }
  private save(journal: Journal) {
    const file = join(this.options.directory, 'orders.json');
    writeFileSync(file + '.tmp', JSON.stringify(journal), { mode: 0o600, flush: true });
    renameSync(file + '.tmp', file);
  }
  private async locked<T>(work: () => Promise<T>): Promise<T> {
    mkdirSync(this.options.directory, { recursive: true });
    const file = join(this.options.directory, 'execution.lock');
    // A crashed process leaves the lock intact. Operator reconciliation is
    // required before removing it; never guess that a submitted swap failed.
    const fd = openSync(file, 'wx', 0o600);
    try { return await work(); }
    finally { closeSync(fd); unlinkSync(file); }
  }
  async execute(order: CustomerOrder): Promise<Receipt> {
    const adapter = this.requireAdapter();
    if (this.paused) throw Error('Customer trading is paused');
    if (!order.owner || !order.permissionAddress || !/^[\w-]{1,128}$/.test(order.idempotencyKey)) throw Error('Invalid customer order');
    // Detach caller-owned data before the first await.
    const request = structuredClone(order);
    const fingerprint = createHash('sha256').update(JSON.stringify([
      request.owner, request.permissionAddress, request.intent,
    ], (_, value) => typeof value === 'bigint' ? value.toString() : value)).digest('hex');
    return this.locked(async () => {
      const journal = this.readJournal();
      const key = createHash('sha256').update(request.idempotencyKey).digest('hex');
      const existing = journal.orders[key];
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw Error('Order ID reused with different contents');
        return { ...existing }; // Never retry an ambiguous submission.
      }
      // Block all subsequent orders for a permission with unsettled execution.
      // The global journal conservatively blocks all wallets until reconciled.
      if (Object.values(journal.orders).some(r => ['reserved', 'unknown', 'submitted'].includes(r.state))) {
        throw Error('Reconcile outstanding execution before another order');
      }
      const check = async () => {
        if (this.paused) throw Error('Customer trading is paused');
        const permission = await adapter.readPermission(request.owner, request.permissionAddress);
        if (permission.owner !== request.owner) throw Error('Permission owner mismatch');
        reserveTrade(permission, request.intent, this.now());
      };
      await check();
      await adapter.simulate(request.intent, request.permissionAddress);
      await check(); // Re-read expiry, nonce, caps and revocation after simulation.
      const receipt: Receipt = { fingerprint, state: 'reserved', updatedAt: this.now() };
      journal.orders[key] = receipt;
      this.save(journal); // Durable before any possible broadcast.
      try {
        if (this.paused) throw Error('Customer trading is paused');
        const signature = await adapter.execute(request.intent, request.permissionAddress, request.idempotencyKey);
        if (!signature) throw Error('Execution returned no signature');
        receipt.signature = signature;
        receipt.state = 'submitted';
      } catch {
        receipt.state = 'unknown';
        this.pause();
      }
      receipt.updatedAt = this.now();
      this.save(journal);
      return { ...receipt };
    });
  }
  async reconcile(idempotencyKey: string): Promise<Receipt> {
    const adapter = this.requireAdapter();
    return this.locked(async () => {
      const journal = this.readJournal();
      const key = createHash('sha256').update(idempotencyKey).digest('hex');
      const receipt = journal.orders[key];
      if (!receipt) throw Error('Unknown order');
      if (!receipt.signature) throw Error('No signature recorded: inspect vault nonce and chain history before operator recovery');
      if (['finalized', 'failed'].includes(receipt.state)) return { ...receipt };
      const state = await adapter.reconcile(receipt.signature);
      if (!['pending', 'finalized', 'failed'].includes(state)) throw Error('Invalid finality response');
      receipt.state = state === 'pending' ? 'submitted' : state;
      receipt.updatedAt = this.now();
      this.save(journal);
      return { ...receipt };
    });
  }
}
