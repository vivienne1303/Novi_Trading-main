import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';
const elements = new Map();
const element = id => {
  if (!elements.has(id)) elements.set(id, { textContent: '', disabled: id === 'approve', value: '', reset() {} });
  return elements.get(id);
};
let signed = 0, connected = 0, requested = 0;
const fakeWallet = { isPhantom: true, publicKey: { toString: () => 'test-owner' },
  connect: async () => { connected++; return { publicKey: fakeWallet.publicKey }; },
  signAndSendTransaction: async () => { signed++; }, on() {}, removeListener() {} };
runInNewContext(readFileSync('dist/web/vault-client.js', 'utf8'), {
  console, TextEncoder, TextDecoder, setTimeout, clearTimeout, setInterval, clearInterval,
  crypto: webcrypto, window: { phantom: { solana: fakeWallet } },
  document: { getElementById: element, querySelector: () => element('vault') },
  FormData: class { constructor(form) { this.values = form.values; } [Symbol.iterator]() { return this.values[Symbol.iterator](); } },
  fetch: async (url, options) => {
    requested++;
    if (url === '/api/vault/config') return { ok: true, json: async () => ({ ownerActionsEnabled: false }) };
    assert.equal(url, '/api/vault/prepare');
    assert.equal(JSON.parse(options.body).owner, 'test-owner');
    return { ok: true, json: async () => ({ owner: 'test-owner', vault: 'preview-vault', summary: 'Unsigned preview' }) };
  },
});
await new Promise(ok => setTimeout(ok, 0));
assert.match(element('mode').textContent, /owner signing disabled/);
assert.equal(connected, 0, 'page load must not connect Phantom');
assert.equal(signed, 0);
await element('connect').onclick();
assert.equal(connected, 1);
await element('prepare').onsubmit({ preventDefault() {}, target: { values: [['action', 'create'], ['roleId', '']] } });
assert.equal(element('approve').disabled, true);
await element('approve').onclick();
assert.equal(signed, 0, 'even a direct handler call cannot sign when owner actions are disabled');
assert.equal(requested, 2);
assert.match(element('status').textContent, /Nothing was signed or submitted/);
console.log('PASS: bundled browser module initializes, never auto-connects, previews unsigned actions and blocks wallet signing by default. Mock DOM and Phantom only.');
