import { Buffer } from 'buffer';
import { Transaction } from '@solana/web3.js';
const byId = id => document.getElementById(id);
let wallet, owner = '', pending, actionsEnabled = false, busy = false;
const say = text => { byId('status').textContent = text; };
function clear() { pending = undefined; byId('approve').disabled = true; byId('summary').textContent = ''; }
function changed(key) { owner = key?.toString() || ''; clear(); byId('address').textContent = owner || 'Not connected'; }
async function api(path, body) {
  const response = await fetch(path, { method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Local request failed');
  return result;
}
api('/api/vault/config').then(config => {
  actionsEnabled = config.ownerActionsEnabled;
  byId('mode').textContent = `Local vault tools · owner signing ${actionsEnabled ? 'enabled' : 'disabled'} · trading is controlled by a separate, disabled-by-default runner. Executor: ${config.executor || 'not configured'}. No automatic trading starts on this page.`;
}).catch(error => say(error.message));
byId('connect').onclick = async () => {
  try {
    if (busy) return;
    wallet = window.phantom?.solana;
    if (!wallet?.isPhantom) throw Error('Install Phantom or open this page in its browser.');
    const result = await wallet.connect();
    changed(result.publicKey);
    wallet.removeListener?.('accountChanged', changed);
    wallet.on?.('accountChanged', changed);
    wallet.on?.('disconnect', () => changed(null));
  } catch (error) { say(error.message); }
};
byId('disconnect').onclick = async () => { try { clear(); await wallet?.disconnect(); changed(null); } catch (error) { say(error.message); } };
byId('login').onsubmit = async event => {
  event.preventDefault();
  try { await api('/api/login', { password: new FormData(event.target).get('password') }); event.target.reset(); say('Signed in to local vault controls.'); }
  catch (error) { say(error.message); }
};
byId('prepare').oninput = clear;
byId('prepare').onsubmit = async event => {
  event.preventDefault(); clear();
  if (busy) return;
  busy = true;
  try {
    if (!owner) throw Error('Connect Phantom first.');
    const connectedOwner = owner, body = Object.fromEntries(new FormData(event.target));
    body.owner = owner;
    if (body.roleId !== '') body.roleId = Number(body.roleId); else delete body.roleId;
    const result = await api('/api/vault/prepare', body);
    if (owner !== connectedOwner) throw Error('Wallet changed while preparing action.');
    pending = result;
    byId('summary').textContent = `${result.summary} Config address: ${result.vault}. Network fees and rent require SOL. This preview expires with its blockhash.`;
    byId('approve').disabled = !actionsEnabled;
    say(actionsEnabled ? 'Review the action before requesting a Phantom approval.' : 'Preview only. Owner signing is disabled by server configuration. Nothing was signed or submitted.');
  } catch (error) { say(error.message); } finally { busy = false; }
};
byId('approve').onclick = async () => {
  if (busy || !actionsEnabled || !pending) return;
  busy = true;
  const action = pending;
  clear();
  try {
    if (!owner || wallet.publicKey?.toString() !== action.owner || owner !== action.owner) throw Error('Wallet changed. Prepare the action again.');
    const tx = Transaction.from(Buffer.from(action.transaction, 'base64'));
    if (tx.feePayer.toBase58() !== owner) throw Error('Unexpected transaction payer');
    say('Review this owner action in Phantom. This can change vault permissions or withdraw funds.');
    const result = await wallet.signAndSendTransaction(tx);
    say(`Owner action submitted: ${result.signature}. Confirm finality before the next action. Vault config: ${action.vault}`);
    document.querySelector('[name=vault]').value = action.vault;
  } catch (error) { say(error.message); } finally { busy = false; }
};
byId('inspect').onclick = async () => {
  try {
    if (!owner) throw Error('Connect Phantom first.');
    const result = await api('/api/vault/inspect', { owner, vault: document.querySelector('[name=vault]').value });
    byId('inspection').textContent = JSON.stringify(result, null, 2);
  } catch (error) { say(error.message); }
};
