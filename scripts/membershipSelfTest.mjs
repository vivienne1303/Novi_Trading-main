import assert from 'node:assert/strict';
const handlers={}, listeners={}, status={textContent:''};
const section={outerHTML:''};
globalThis.document={addEventListener:(type,fn)=>handlers[type]=fn,
  querySelector:s=>s==='.membership'?section:s==='#wallet-status'?status:s==='#wallet-provider'?{value:'phantom'}:null};
const key='11111111111111111111111111111111';
let reject=false;
globalThis.window={phantom:{solana:{isPhantom:true,
  connect:async()=>{if(reject)throw Error('User rejected connection');return {publicKey:{toString:()=>key}};},
  disconnect:async()=>listeners.disconnect?.(),
  on:(name,fn)=>listeners[name]=fn,
  removeListener:name=>delete listeners[name],
  signTransaction:()=>assert.fail('Connection must never sign a transaction')}}};
const {membership}=await import('../web/membership.js');
const click=async dataset=>handlers.click({target:{closest:()=>({dataset,disabled:false})}});
assert.match(membership(),/Checkout unavailable/);
assert.match(membership(),/Trading unavailable/);
assert.match(membership(),/25 USDC/);
assert.match(membership(),/100 USDC; reused proceeds still count/);
await click({membership:'connect'});
assert.match(membership(),new RegExp(key));
await click({risk:'high'});
assert.match(membership(),/data-risk="high" aria-pressed="true"/);
assert.match(membership(),/100 USDC/);
assert.match(membership(),/500 USDC; reused proceeds still count/);
assert.match(membership(),/0.5% \(50 basis points\)/);
await click({risk:'medium'});
assert.match(membership(),/50 USDC/);
assert.match(membership(),/250 USDC; reused proceeds still count/);
listeners.accountChanged(null);
assert.match(membership(),/Not connected/);
reject=true;await click({membership:'connect'});
assert.equal(status.textContent,'User rejected connection');
reject=false;await click({membership:'connect'});await click({membership:'disconnect'});
assert.match(membership(),/Not connected/);
assert.equal(Object.keys(listeners).length,0);
console.log('PASS: wallet connection, rejection, account changes, disconnect, tier selection, and disabled payment/trading');
