import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import { createHash } from 'node:crypto';
import { PriceConditionUnmet, SwigTradingService, validateVaultConfig, type SwapRequest, type VaultConfig } from './web/swigTrading.js';
import { tierLimits } from './web/swigVault.js';

interface Rule extends SwapRequest { afterOrderId?: string }
interface Automation { vault: VaultConfig; pollSeconds: number; rules: Rule[] }
export function validateAutomation(config: Automation) {
  validateVaultConfig(config.vault);
  if (!Number.isInteger(config.pollSeconds) || config.pollSeconds < 15 || config.pollSeconds > 3600 ||
      !Array.isArray(config.rules) || config.rules.length < 1 || config.rules.length > 10) throw Error('Use 1–10 rules and a 15–3600 second polling interval');
  const ids = new Set<string>();
  const limits = tierLimits(config.vault.tier);
  for (const rule of config.rules) {
    if (!/^[\w-]{1,100}$/.test(rule.id) || ids.has(rule.id) || !['buy', 'sell'].includes(rule.side) ||
        !/^[1-9]\d{0,18}$/.test(rule.amount)) throw Error('Invalid or duplicate automation rule');
    ids.add(rule.id);
    if (BigInt(rule.amount) > (rule.side === 'buy' ? limits.buy : limits.sell)) throw Error('Rule exceeds per-order cap');
    const prices = [rule.solUsdAtOrAbove, rule.solUsdAtOrBelow].filter(p => p !== undefined);
    if (prices.length !== 1 || prices.some(p => !Number.isFinite(p) || p! <= 0)) throw Error('Each rule needs exactly one positive price threshold');
    if (rule.afterOrderId !== undefined && !ids.has(rule.afterOrderId)) throw Error('Dependency must refer to an earlier rule');
    if (rule.afterOrderId === rule.id) throw Error('Rule cannot depend on itself');
  }
}
async function main() {
  const args = process.argv.slice(2), file = args.find(arg => !arg.startsWith('--'));
  if (!file || args.some(arg => arg.startsWith('--') && !['--live', '--check', '--once', '--pause', '--reconcile'].includes(arg))) {
    console.log('Usage: npm run vault-runner -- <config.json> [--check | --once | --pause | --reconcile] [--live]\nDefault: preview only. --live also requires config.vault.enabled=true and NOVI_VAULT_LIVE_ENABLED=true.');
    return;
  }
  const config = JSON.parse(readFileSync(resolve(file), 'utf8')) as Automation;
  validateAutomation(config);
  if (args.includes('--check')) {
    console.log(`Valid configuration: ${config.rules.length} one-shot price rules. No RPC, signing or submission performed.`);
    return;
  }
  const live = args.includes('--live');
  if (live && (process.env.NOVI_VAULT_LIVE_ENABLED !== 'true' || config.vault.enabled !== true)) throw Error('Live trading is disabled; all live opt-ins are required');
  let signer: Keypair | undefined;
  if (live) {
    const secret = process.env.NOVI_VAULT_EXECUTOR_SECRET_KEY;
    if (!secret) throw Error('Dedicated vault executor secret is not configured');
    try { signer = Keypair.fromSecretKey(bs58.decode(secret)); }
    catch { throw Error('Invalid dedicated vault executor secret'); }
    if (signer.publicKey.toBase58() !== config.vault.executor) throw Error('Executor key does not match configuration');
  }
  const rpc = process.env.NOVI_VAULT_RPC_URL;
  if (!rpc) throw Error('NOVI_VAULT_RPC_URL is required');
  // One immutable directory per vault, shared across configuration versions.
  const directory = resolve('paper-logs/customer-vaults', new PublicKey(config.vault.vault).toBase58());
  const service = new SwigTradingService({ connection: new Connection(rpc, 'confirmed'), config: config.vault,
    directory, liveEnabled: live, signer, apiKey: process.env.JUPITER_API_KEY });
  if (args.includes('--pause')) { service.pause(); console.log('Persistent pause set. Owner revocation remains a separate on-chain action.'); return; }
  if (args.includes('--reconcile')) { console.log(JSON.stringify(await service.reconcile(), null, 2)); return; }
  let stopping = false;
  const stop = () => { stopping = true; service.pause(); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  console.log(live ? 'LIVE vault runner enabled with explicit configuration.' : 'PREVIEW ONLY: no signer loaded and no transactions can be broadcast.');
  try {
    do {
      if (Date.now() >= config.vault.expiresAt) throw Error('Authorization expired');
      if (live) await service.reconcile();
      for (const rule of config.rules) {
        if (stopping) break;
        const history = service.history().orders;
        const key = createHash('sha256').update(rule.id).digest('hex');
        if (history[key]) continue;
        if (rule.afterOrderId) {
          const parent = createHash('sha256').update(rule.afterOrderId).digest('hex');
          if (history[parent]?.state !== 'finalized') continue;
        }
        try {
          const result = live ? await service.execute(rule) : await service.preview(rule);
          console.log(JSON.stringify({ rule: rule.id, ...result }));
          if (live) break; // Wait for finality before considering another rule.
        } catch (error) {
          if (error instanceof PriceConditionUnmet) console.log(`${rule.id}: waiting for price threshold`);
          else throw error;
        }
      }
      if (args.includes('--once') || stopping) break;
      // Shutdown can interrupt the polling interval without another order.
      const until = Date.now() + config.pollSeconds * 1000;
      while (!stopping && Date.now() < until) await new Promise(ok => setTimeout(ok, 250));
    } while (!stopping);
  } finally { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); }
}
if (process.argv[1] && /(?:vaultRunner\.(?:ts|js))$/.test(process.argv[1])) {
  main().catch(() => {
    // Never dump RPC URLs or secret material from third-party exceptions.
    console.error('Vault runner stopped. Check configuration, RPC health, vault permissions and local journal. No automatic retry was attempted.');
    process.exitCode = 1;
  });
}
