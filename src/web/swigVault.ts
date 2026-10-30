import { Buffer } from 'buffer';
import { Connection, PublicKey, Transaction, type TransactionInstruction } from '@solana/web3.js';
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction,
  getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { swigSdk } from './swigSdk.js';
import type { Swig } from '@swig-wallet/classic';
const { Actions, createEd25519AuthorityInfo, createEd25519SessionAuthorityInfo,
  fetchSwig, findSwigPda, getAddAuthorityInstructions, getCreateSessionInstructions,
  getCreateSwigInstruction, getRemoveAuthorityInstructions, getSignInstructions,
  getSwigWalletAddress, SWIG_PROGRAM_ADDRESS } = swigSdk;

export const USDC = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
export const WSOL = new PublicKey('So11111111111111111111111111111111111111112');
export const JUPITER = new PublicKey('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4');
export const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
// A slot duration is variable; this is deliberately not described as seven days.
export const MAX_SESSION_SLOTS = 1_000_000n;
export const vaultTiers = {
  low: { buy: 25_000_000n, buys: 100_000_000n, sell: 250_000_000n, sells: 1_000_000_000n },
  medium: { buy: 50_000_000n, buys: 250_000_000n, sell: 500_000_000n, sells: 2_500_000_000n },
  high: { buy: 100_000_000n, buys: 500_000_000n, sell: 1_000_000_000n, sells: 5_000_000_000n },
};
export type VaultTier = keyof typeof vaultTiers;
export function tierLimits(tier: string) {
  if (!Object.hasOwn(vaultTiers, tier)) throw Error('Unknown vault tier');
  return vaultTiers[tier as VaultTier];
}
export function delegateActions(tier: string) {
  const limits = tierLimits(tier);
  // Only Jupiter may use the delegate's vault signature. No direct token,
  // system, authority-management, subaccount or unlimited spending permission.
  return Actions.set().programLimit({ programId: JUPITER })
    .tokenLimit({ mint: USDC, amount: limits.buys })
    .tokenLimit({ mint: WSOL, amount: limits.sells }).get();
}
export function vaultAta(mint: PublicKey, wallet: PublicKey) {
  return getAssociatedTokenAddressSync(mint, wallet, true);
}
export async function assertMainnet(connection: Connection) {
  if (await connection.getGenesisHash() !== MAINNET_GENESIS) throw Error('Mainnet RPC required');
}
export async function loadOwnedVault(connection: Connection, address: PublicKey, owner: PublicKey) {
  const info = await connection.getAccountInfo(address, 'confirmed');
  if (!info || !info.owner.equals(SWIG_PROGRAM_ADDRESS)) throw Error('Not a Swig vault account');
  const swig = await fetchSwig(connection, address, { commitment: 'confirmed' });
  // An ordinary, non-session root is retained exclusively by the owner.
  const root = swig.findRolesByEd25519SignerPk(owner).find(r => !r.isSessionBased() && r.actions.isRoot());
  if (!root) throw Error('Wallet is not the vault root owner');
  return { swig, root, wallet: await getSwigWalletAddress(swig) };
}
export function findDelegate(swig: Swig, roleId: number, owner: PublicKey) {
  const role = swig.roles.find(r => r.id === roleId);
  if (!role?.isSessionBased() || role.authority.addressString !== owner.toBase58()) throw Error('Not an owner-controlled session role');
  return role;
}
export type VaultAction = 'create' | 'authorize' | 'activate' | 'revoke' | 'withdraw';
export interface VaultActionRequest {
  action: VaultAction; owner: string; vault?: string; tier?: string;
  roleId?: number; mint?: string; amount?: string;
}
export interface OwnerTransaction {
  transaction: string; action: VaultAction; owner: string; vault: string;
  summary: string; lastValidBlockHeight: number;
}
/** Builds unsigned owner transactions. Never signs, funds, or broadcasts. */
export async function prepareOwnerAction(connection: Connection, request: VaultActionRequest,
  executor?: PublicKey): Promise<OwnerTransaction> {
  const owner = new PublicKey(request.owner);
  await assertMainnet(connection);
  let address: PublicKey, instructions: TransactionInstruction[], summary: string;
  if (request.action === 'create') {
    const id = crypto.getRandomValues(new Uint8Array(32));
    address = findSwigPda(id);
    instructions = [await getCreateSwigInstruction({ id, payer: owner,
      authorityInfo: createEd25519AuthorityInfo(owner), actions: Actions.set().all().get() })];
    summary = 'Create an empty owner-controlled Swig vault. No deposit or trading authority.';
  } else {
    address = new PublicKey(request.vault!);
    const { swig, root, wallet } = await loadOwnedVault(connection, address, owner);
    if (request.action === 'authorize') {
      if (!executor || executor.equals(owner)) throw Error('A separate executor public key is required');
      instructions = await getAddAuthorityInstructions(swig, root.id,
        createEd25519SessionAuthorityInfo(owner, MAX_SESSION_SLOTS), delegateActions(request.tier!));
      // Owner pays for ATA setup. No token or native SOL spend is delegated for setup.
      instructions.push(...[USDC, WSOL].map(mint => createAssociatedTokenAccountIdempotentInstruction(
        owner, vaultAta(mint, wallet), wallet, mint)));
      const limits = tierLimits(request.tier!);
      summary = `Add inactive Jupiter session role: ${limits.buys / 1_000_000n} USDC and ${Number(limits.sells) / 1e9} WSOL aggregate allowances. Activate separately. Per-order caps and price checks are Novi software controls.`;
    } else {
      if (request.action === 'withdraw') {
        const mint = new PublicKey(request.mint!);
        if (![USDC, WSOL].some(m => m.equals(mint))) throw Error('Only native USDC and WSOL withdrawals supported');
        if (!/^[1-9]\d{0,18}$/.test(request.amount || '') || BigInt(request.amount!) > 18446744073709551615n) throw Error('Invalid atomic withdrawal amount');
        const destination = getAssociatedTokenAddressSync(mint, owner);
        const transfer = createTransferCheckedInstruction(vaultAta(mint, wallet), mint,
          destination, wallet, BigInt(request.amount!), mint.equals(USDC) ? 6 : 9, [], TOKEN_PROGRAM_ID);
        instructions = [createAssociatedTokenAccountIdempotentInstruction(owner, destination, owner, mint),
          ...await getSignInstructions(swig, root.id, [transfer], false, { payer: owner })];
        summary = `Withdraw ${request.amount} atomic units of ${mint.equals(USDC) ? 'USDC' : 'WSOL'} to the owner wallet only.`;
      } else {
        if (!Number.isSafeInteger(request.roleId) || request.roleId! < 0) throw Error('Invalid role ID');
        findDelegate(swig, request.roleId!, owner);
        if (request.action === 'revoke') {
          instructions = await getRemoveAuthorityInstructions(swig, root.id, request.roleId!, { payer: owner });
          summary = `Remove session role ${request.roleId}. Owner withdrawal remains available.`;
        } else if (request.action === 'activate') {
          if (!executor || executor.equals(owner)) throw Error('A separate executor public key is required');
          instructions = await getCreateSessionInstructions(swig, request.roleId!, executor,
            MAX_SESSION_SLOTS, { payer: owner });
          summary = `Authorize executor ${executor.toBase58()} for up to ${MAX_SESSION_SLOTS} slots. Slot-based expiry is not a fixed calendar duration. This does not start Novi.`;
        } else throw Error('Unsupported vault action');
      }
    }
  }
  const lifetime = await connection.getLatestBlockhash('confirmed');
  const transaction = new Transaction({ feePayer: owner, ...lifetime }).add(...instructions);
  return { transaction: transaction.serialize({ requireAllSignatures: false }).toString('base64'),
    action: request.action, owner: owner.toBase58(), vault: address.toBase58(), summary,
    lastValidBlockHeight: lifetime.lastValidBlockHeight };
}
