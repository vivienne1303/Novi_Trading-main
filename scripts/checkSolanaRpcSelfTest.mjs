import assert from 'node:assert/strict';
import { checkRpc } from './checkSolanaRpc.mjs';
// Full network genesis hashes from Solana's ClusterType constants.
const mainnet='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const mock=genesis=>async(_url,options)=>{
  const request=JSON.parse(options.body);
  if(request.method==='getSignaturesForAddress'){
    assert.equal(request.params.length,2);
    assert.deepEqual(request.params[1],{limit:1,commitment:'finalized'});
  }
  return {ok:true,json:async()=>({result:{getGenesisHash:genesis,getSlot:123,getSignaturesForAddress:[]}[request.method]})};
};
assert.equal((await checkRpc('https://rpc.example/',mock(mainnet))).network,'Solana mainnet');
for(const genesis of ['5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp','EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG','4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY']){
  await assert.rejects(checkRpc('https://rpc.example/',mock(genesis)),/not Solana mainnet/);
}
await assert.rejects(checkRpc('https://rpc.example/?api-key=hidden',async()=>{throw Error('hidden');}),error=>!error.message.includes('hidden')||error.message.includes('details are hidden'));
console.log('PASS: full mainnet genesis accepted; truncated, devnet and testnet hashes rejected');
