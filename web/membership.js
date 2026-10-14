// Wallet connection shares an address only. No transaction or signing methods are used.
let provider=null, address='', selected='low', connecting=false;
const tiers=[
  {id:'low',name:'Low Risk / Low Reward',description:'Prioritize smaller exposure and conservative loss limits.'},
  {id:'medium',name:'Medium Risk / Medium Reward',description:'Balance position exposure with tighter account controls.'},
  {id:'high',name:'High Risk / High Reward',description:'Accept larger potential losses for higher potential returns.'}
];
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function membership(){return `<section class="membership card spaced" aria-labelledby="membership-title"><span class="feature-index">YOUR WALLET / YOUR LIMITS</span><img class="welcome-mascot" src="/assets/novi-wave.png" alt="Novi waving hello" width="140" height="160" loading="lazy"><h2 id="membership-title">Choose how Novi works for you</h2><p class="muted">Three proposed trading modes. Risk and Reward describe relative exposure, not guaranteed returns. All modes can lose funds.</p><div class="risk-options">${tiers.map(t=>`<button data-risk="${t.id}" aria-pressed="${selected===t.id}" class="risk-card ${selected===t.id?'selected':''}"><strong>${t.name}</strong><span>${t.description}</span></button>`).join('')}</div><p><small>Mode selection is a preview. Numerical limits and live execution are not configured; it does not alter the running paper strategy.</small></p><div class="settings"><section class="setting"><h3>1. Connect your Solana wallet</h3><label>Wallet<select id="wallet-provider"><option value="phantom">Phantom</option><option value="solflare">Solflare</option></select></label><div class="actions"><button data-membership="connect" ${connecting?'disabled':''}>${connecting?'Connecting…':address?'Change wallet':'Connect wallet'}</button>${address?'<button data-membership="disconnect">Disconnect</button>':''}</div><p id="wallet-status" role="status">${address?'Connected address: '+escape(address):'Not connected'}</p><small>Connection shares your public address. It grants no trading authority and does not sign in to your local paper account.</small></section><section class="setting"><h3>2. Activate your subscription</h3><strong>Subscription required for wallet trading</strong><p>20 USDC per calendar month on Solana. Renewal requires a new payment.</p><button disabled>Checkout unavailable</button><p><small>Receiving wallet: <span class="payment-address">BjE9givgn76we7v5tFAWe8km5wyP7cnaWDZqGm3ZGz5N</span></small></p><p><small>Checkout opens when unattended trading is available. Do not send payments manually; they cannot currently activate a subscription.</small></p></section></div><div class="row"><span>3. Enable Novi trading</span><button disabled>Trading unavailable</button></div><small>Unattended Jupiter spot trading is planned with revocable limits. The permission adapter is not connected. A paid subscription does not itself grant spending authority.</small></section>`;}
function refresh(){const section=document.querySelector('.membership');if(section)section.outerHTML=membership();}
function status(text){const el=document.querySelector('#wallet-status');if(el)el.textContent=text;}
function reset(){address='';refresh();}
function detach(){if(provider?.removeListener){provider.removeListener('disconnect',reset);provider.removeListener('accountChanged',changed);}provider=null;}
function changed(key){address=key?.toString()||'';refresh();}
document.addEventListener('click',async event=>{
  const button=event.target.closest('button');if(!button)return;
  if(button.dataset.risk){selected=button.dataset.risk;refresh();return;}
  const action=button.dataset.membership;if(!action||connecting)return;
  try{
    if(action==='disconnect'){await provider?.disconnect();detach();reset();return;}
    if(action!=='connect')return;
    const name=document.querySelector('#wallet-provider').value;
    const next=name==='phantom'?window.phantom?.solana:window.solflare;
    if(!next||(name==='phantom'&&!next.isPhantom)||(name==='solflare'&&!next.isSolflare))throw Error(`Open this site with the ${name==='phantom'?'Phantom':'Solflare'} browser extension installed.`);
    connecting=true;button.disabled=true;status('Approve the connection in your wallet.');
    const result=await next.connect();const key=(result?.publicKey||next.publicKey)?.toString();
    if(!key||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(key))throw Error('Wallet returned an invalid Solana address.');
    detach();provider=next;address=key;provider.on?.('disconnect',reset);provider.on?.('accountChanged',changed);
    connecting=false;refresh();
  }catch(error){connecting=false;button.disabled=false;status(error.message||'Wallet connection failed.');}
});
