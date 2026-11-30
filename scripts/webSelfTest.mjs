import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, cpSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';
const temp=mkdtempSync(resolve('.novi-web-test-'));
const dir=join(temp,'paper-logs/spot/novi-spot-mean-v2');mkdirSync(dir,{recursive:true});
mkdirSync(join(temp,'web'));
for (const file of ['index.html','app.js','style.css','vault.html','paper.html','paper.js']) writeFileSync(join(temp,'web',file),readFileSync(resolve('web',file)));
const account={cash:1000,position:null,pending:null,exitPending:null,books:{},stage:'SCAN'};
writeFileSync(join(dir,'forward.jsonl'),JSON.stringify({state:{account},snapshot:{time:Date.now(),equity:1000,pnl:0,fees:0},events:[]})+'\n');
writeFileSync(join(dir,'rules.json'),JSON.stringify({rules:{fee:.001,slippage:.0002}}));
const port=31000+Math.floor(Math.random()*10000),base=`http://127.0.0.1:${port}`;
const child=spawn(process.execPath,[resolve('dist/web/server.js')],{cwd:temp,env:{...process.env,NOVI_WEB_PASSWORD:'test-only-password',NOVI_WEB_PORT:String(port),NOVI_WEB_SESSION:'novi-spot-mean-v2',NOVI_VAULT_OWNER_ACTIONS:'false',NOVI_VAULT_RPC_URL:''},stdio:['ignore','pipe','pipe']});
try{
  await new Promise((ok,bad)=>{const timeout=setTimeout(()=>bad(Error('Startup timed out')),10000);child.stdout.once('data',()=>{clearTimeout(timeout);ok();});child.once('exit',code=>{clearTimeout(timeout);bad(Error('Server exited '+code));});});
  assert.equal((await fetch(base)).status,200);
  assert.match(await (await fetch(base+'/paper')).text(), /Live prices · Simulated trades/);
  assert.equal((await fetch(base+'/paper.js')).status,200);
  const paper = (operation, cookie = '') => fetch(base+'/api/paper/'+operation, {
    method: operation === 'state' ? 'GET' : 'POST', headers: { Origin: base, Cookie: cookie },
  });
  assert.deepEqual(await (await paper('state')).json(), {status:'idle'});
  assert.equal((await fetch(base+'/api/paper/start',{method:'POST'})).status,403);
  const first = await paper('start');
  const firstCookie = first.headers.get('set-cookie').split(';')[0];
  assert.equal((await first.json()).cash,1000);
  const second = await paper('start');
  const secondCookie = second.headers.get('set-cookie').split(';')[0];
  assert.notEqual(firstCookie,secondCookie);
  assert.equal((await second.json()).cash,1000);
  assert.equal((await paper('start',firstCookie)).headers.get('set-cookie'),null);
  for (const cookie of [firstCookie, secondCookie]) {
    await paper('stop',cookie);
    let status;
    for (let attempt=0;attempt<50;attempt++) {
      status = (await (await paper('state',cookie)).json()).status;
      if (status === 'stopped') break;
      await new Promise(resolve => setTimeout(resolve,50));
    }
    assert.equal(status,'stopped');
    if (cookie === firstCookie) assert.equal((await (await paper('state',secondCookie)).json()).status,'running');
  }
  assert.equal((await fetch(base+'/vault')).status,200);
  assert.equal((await fetch(base+'/vault-client.js')).status,200);
  const vaultConfig=await (await fetch(base+'/api/vault/config')).json();
  assert.equal(vaultConfig.ownerActionsEnabled,false);
  assert.equal(vaultConfig.runnerStartedByWebsite,false);
  assert.equal((await fetch(base+'/api/vault/prepare',{method:'POST',headers:{Origin:base},body:'{}'})).status,401);
  const product=await (await fetch(base+'/api/product')).json();
  assert.equal(product.subscription.amountUsdc,20);
  assert.equal(product.execution.authorization,'unattended-with-revocable-limits');
  assert.equal((await fetch(base+'/api/subscription/checkout',{method:'POST',headers:{Origin:base}})).status,409);
  assert.equal((await fetch(base+'/api/trading/authorize',{method:'POST',headers:{Origin:base}})).status,409);
  assert.equal((await fetch(base+'/api/dashboard')).status,401);
  assert.equal((await fetch(base+'/api/pause',{method:'POST',headers:{Origin:base}})).status,401);
  assert.equal(existsSync(join(dir,'web-pause.request')),false);
  assert.equal((await fetch(base+'/api/login',{method:'POST',headers:{Origin:'http://attacker.invalid'},body:'{}'})).status,403);
  const login=await fetch(base+'/api/login',{method:'POST',headers:{Origin:base},body:JSON.stringify({password:'test-only-password'})});assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];assert.match(login.headers.get('set-cookie'),/HttpOnly; SameSite=Strict/);
  const headers={Cookie:cookie,Origin:base};
  assert.equal((await fetch(base+'/api/vault/prepare',{method:'POST',headers,body:'{}'})).status,409);
  const d=await (await fetch(base+'/api/dashboard',{headers})).json();assert.equal(d.mode,'paper');assert.equal(d.realized,0);assert.equal(d.unrealized,0);
  assert.equal((await fetch(base+'/api/markets?symbol=BAD&frame=5',{headers})).status,400);
  assert.equal((await fetch(base+'/api/trade',{method:'POST',headers})).status,404);
  assert.equal((await fetch(base+'/api/pause',{method:'POST',headers:{Cookie:cookie,Origin:'http://attacker.invalid'}})).status,403);
  for(let i=0;i<2;i++)assert.equal((await fetch(base+'/api/pause',{method:'POST',headers})).status,200);
  assert.equal(existsSync(join(dir,'web-pause.request')),true);
  assert.equal(readFileSync(join(dir,'forward.jsonl'),'utf8').trim().split('\n').length,1,'Pause never edits balances or journal');
  assert.equal((await fetch(base+'/api/logout',{method:'POST',headers})).status,200);
  assert.equal((await fetch(base+'/api/dashboard',{headers})).status,401);
  const client=readFileSync('web/app.js','utf8');assert.match(client,/mode==='demo'\?demo\(\):await api/);assert.match(client,/if\(mode==='demo'\)\{data.paused=true/);
  console.log('Web checks passed: authentication, logout, origin validation, market validation, disabled trading, idempotent pause, untouched journal, and demo separation.');
}finally{child.kill();await new Promise(ok=>child.once('close',ok));rmSync(temp,{recursive:true,force:true});}
