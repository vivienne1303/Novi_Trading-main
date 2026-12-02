import 'dotenv/config';
import { createServer } from 'node:http';
import { readFileSync, existsSync, writeFileSync, appendFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { SpotPublic } from '../spotPullback/provider.js';
import type { SpotState } from '../spotPullback/account.js';
import type { Snapshot } from '../multiPerps/account.js';
import { product } from './product.js';
import { paperSession } from './paperSessions.js';
import { configuredEmailSubscriptions } from './emailSubscriptions.js';
import { Connection, PublicKey } from '@solana/web3.js';
import { assertMainnet, loadOwnedVault, prepareOwnerAction, USDC, WSOL, vaultAta, type VaultActionRequest } from './swigVault.js';

const root = resolve('web'), dir = resolve('paper-logs/spot', process.env.NOVI_WEB_SESSION || 'novi-spot-mean-v2');
if (!/^[\w-]{1,60}$/.test(process.env.NOVI_WEB_SESSION || 'novi-spot-mean-v2')) throw Error('Invalid session');
const sessions = new Map<string, number>();
const attempts = new Map<string, number[]>();
const digest = (s: string) => createHash('sha256').update(s).digest();
const renderPreview = process.env.RENDER === 'true';
const publicPaper = renderPreview && process.env.NOVI_WEB_PUBLIC_PAPER === 'true';
const previewHost = process.env.RENDER_EXTERNAL_HOSTNAME;
const previewPassword = process.env.NOVI_WEB_PASSWORD;
if (renderPreview && (!previewHost || !/^[a-z0-9-]+\.onrender\.com$/.test(previewHost))) {
  throw Error('Render paper service requires RENDER_EXTERNAL_HOSTNAME.');
}
if (renderPreview && !publicPaper && !previewPassword?.trim()) {
  throw Error('Render preview requires NOVI_WEB_PASSWORD.');
}
const previewCredentials = renderPreview && !publicPaper ? digest(`novi:${previewPassword}`) : null;
const emailSubscriptions = (() => {
  if (!publicPaper) return null;
  try {
    return configuredEmailSubscriptions(`https://${previewHost}`);
  } catch {
    console.error('Novi email signup could not open its subscription store.');
    return null;
  }
})();
const read = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
export function dashboard() {
  if (!existsSync(join(dir, 'forward.jsonl'))) throw Error('No spot journal. Run the paper experiment first.');
  const lines = readFileSync(join(dir, 'forward.jsonl'), 'utf8').trim().split('\n');
  const records: { state: { account: SpotState }; snapshot: Snapshot; events: Record<string, unknown>[] }[] = [];
  let damaged = 0;
  for (const line of lines) { if (!line.trim()) continue; try { records.push(JSON.parse(line)); } catch { damaged++; } }
  const last = records.at(-1); if (!last?.snapshot || !last.state?.account) throw Error('No valid spot state');
  const a = last.state.account, s = last.snapshot;
  const rules = read('rules.json').rules;
  const position = a.position;
  const liquidation = position && a.books[position.symbol] ? position.quantity * a.books[position.symbol].bid * (1-rules.slippage)*(1-rules.fee-rules.extraRoundTripCost/2) - (position.exitFixedPaid ? 0 : rules.meanReversion?.fixedExitCost ?? 0) : null;
  const unrealized = position ? liquidation === null ? null : liquidation - position.cost - position.entryFee : 0;
  let running = false;
  if (existsSync(join(dir,'forward.lock'))) { try { process.kill(Number(readFileSync(join(dir,'forward.lock'),'utf8')),0); running=true; } catch {} }
  return { mode: 'paper', source: 'Local spot journal · Bybit spot · USDT', updatedAt: s.time, stale: Date.now()-s.time>30000 || s.stale, running, damaged,
    account: a, snapshot: s, unrealized, realized: unrealized === null ? null : s.pnl-unrealized, rules,
    paused: existsSync(join(dir,'web-pause.request')),
    history: existsSync(join(dir,'forward-hourly.json')) ? read('forward-hourly.json').hours : [],
    events: records.flatMap(r => r.events.map(e => ({ ...e, time:r.snapshot.time }))).slice(-100).reverse() };
}
const port = Number(renderPreview ? process.env.PORT : process.env.NOVI_WEB_PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid web service port.');
const bindAddress = renderPreview ? '0.0.0.0' : '127.0.0.1';
const previewFiles: ReadonlyMap<string, string> = new Map([
  ['/', 'paper.html'], ['/paper', 'paper.html'], ['/paper.js', 'paper.js'],
  ['/style.css', 'style.css'], ['/assets/novi-logo.png', 'assets/novi-logo.png'],
]);
const server = createServer(async (req,res) => {
  res.setHeader('Cache-Control','no-store'); res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://novi-paper-public.onrender.com/email-signup");
  const send = (status:number, data:unknown) => { res.writeHead(status,{'Content-Type':'application/json'}); res.end(JSON.stringify(data)); };
  const url = new URL(req.url || '/', 'http://localhost');
  try {
    const host = req.headers.host || '';
    if (renderPreview ? host !== previewHost : !['localhost', '127.0.0.1'].includes(host.split(':')[0])) {
      return send(403,{error:'Invalid host'});
    }
    if (previewCredentials) {
      const encoded = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(req.headers.authorization || '')?.[1];
      if (!encoded || !timingSafeEqual(digest(Buffer.from(encoded, 'base64').toString('utf8')), previewCredentials)) {
        res.setHeader('WWW-Authenticate', 'Basic realm="Novi paper preview", charset="UTF-8"');
        return send(401, {error:'Preview password required'});
      }
    }
    const origin = renderPreview ? `https://${previewHost}` : `http://${host}`;
    if (req.method !== 'GET' && req.headers.origin !== origin) return send(403,{error:'Invalid origin'});
    if (emailSubscriptions && await emailSubscriptions.handle(req, res, url)) return;
    if (url.pathname.startsWith('/api/paper/')) {
      const result = paperSession(req.method, req.headers.cookie || '', url.pathname.slice('/api/paper/'.length), publicPaper ? 3 : 8);
      if (result.setCookie) res.setHeader('Set-Cookie', renderPreview ? `${result.setCookie}; Secure` : result.setCookie);
      return send(result.status, result.data);
    }
    if (renderPreview) {
      const file = previewFiles.get(url.pathname);
      if (!file || req.method !== 'GET') return send(404, {error:'Not available in the paper preview'});
      const body = file === 'paper.html' && emailSubscriptions
        ? readFileSync(join(root, file), 'utf8').replace('<!-- email-signup -->', '<p><a href="/email-signup">Sign up for Novi email updates</a></p>')
        : readFileSync(join(root, file));
      const contentType = file.endsWith('.js') ? 'text/javascript' :
        file.endsWith('.css') ? 'text/css' : file.endsWith('.png') ? 'image/png' : 'text/html; charset=utf-8';
      res.writeHead(200, { 'Content-Type': contentType });
      return res.end(body);
    }
    if (url.pathname === '/api/product' && req.method === 'GET') return send(200, product);
    if (url.pathname === '/api/vault/config' && req.method === 'GET') return send(200, {
      provider: 'swig', ownerActionsEnabled: process.env.NOVI_VAULT_OWNER_ACTIONS === 'true',
      executor: process.env.NOVI_VAULT_EXECUTOR_PUBLIC_KEY || null,
      runnerStartedByWebsite: false,
    });
    if (['/api/subscription/checkout', '/api/trading/authorize'].includes(url.pathname) && req.method === 'POST') {
      return send(409, { error: 'Unattended wallet execution is not configured. Checkout and trading authorization are unavailable.' });
    }
    if (url.pathname === '/api/login' && req.method === 'POST') {
      const key = req.socket.remoteAddress || ''; const recent = (attempts.get(key)||[]).filter(t=>Date.now()-t<60000);
      if (recent.length >= 5) return send(429,{error:'Try again in a minute'}); attempts.set(key,[...recent,Date.now()]);
      let body=''; for await (const chunk of req) { body+=chunk; if (body.length>2048) return send(413,{error:'Too large'}); }
      const pass=JSON.parse(body).password;
      if (!process.env.NOVI_WEB_PASSWORD || typeof pass!=='string' || !timingSafeEqual(digest(pass),digest(process.env.NOVI_WEB_PASSWORD))) return send(401,{error:'Invalid password or server password not configured'});
      const token=randomBytes(32).toString('hex'); sessions.set(token,Date.now()+8*3600000);
      res.setHeader('Set-Cookie',`novi_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`); return send(200,{ok:true});
    }
    if (url.pathname.startsWith('/api/')) {
      const token = /(?:^|; )novi_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1] || '';
      if ((sessions.get(token)||0)<Date.now()) { sessions.delete(token); return send(401,{error:'Sign in to view your local journal'}); }
      if (url.pathname==='/api/logout' && req.method==='POST') { sessions.delete(token);res.setHeader('Set-Cookie','novi_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');return send(200,{ok:true}); }
      if (url.pathname==='/api/dashboard' && req.method==='GET') return send(200,dashboard());
      if (['/api/vault/prepare', '/api/vault/inspect'].includes(url.pathname) && req.method === 'POST') {
        if (!process.env.NOVI_VAULT_RPC_URL) return send(409, { error: 'Configure NOVI_VAULT_RPC_URL before preparing vault actions. No wallet action was performed.' });
        let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 4096) return send(413, { error: 'Too large' }); }
        const request = JSON.parse(body) as VaultActionRequest;
        const connection = new Connection(process.env.NOVI_VAULT_RPC_URL, 'confirmed');
        if (url.pathname === '/api/vault/prepare') {
          const executor = process.env.NOVI_VAULT_EXECUTOR_PUBLIC_KEY;
          return send(200, await prepareOwnerAction(connection, request, executor ? new PublicKey(executor) : undefined));
        }
        await assertMainnet(connection);
        const { swig, wallet } = await loadOwnedVault(connection, new PublicKey(request.vault!), new PublicKey(request.owner));
        const balance = async (mint: PublicKey) => {
          const address = vaultAta(mint, wallet);
          if (!await connection.getAccountInfo(address, 'confirmed')) return { address: address.toBase58(), amount: '0', initialized: false };
          const result = await connection.getTokenAccountBalance(address, 'confirmed');
          return { address: address.toBase58(), amount: result.value.amount, initialized: true };
        };
        const [usdc, wsol] = await Promise.all([balance(USDC), balance(WSOL)]);
        return send(200, { vault: request.vault, wallet: wallet.toBase58(), usdc, wsol,
          roles: swig.roles.map(role => ({ id: role.id, root: role.actions.isRoot(), session: role.isSessionBased(),
            ...(role.isSessionBased() ? { executor: role.authority.sessionKey.toBase58(), expiresAtSlot: role.authority.expirySlot.toString() } : {}),
            usdcAllowance: role.actions.tokenSpendLimit(USDC)?.toString() ?? 'unlimited',
            wsolAllowance: role.actions.tokenSpendLimit(WSOL)?.toString() ?? 'unlimited' })) });
      }
      if (url.pathname==='/api/pause' && req.method==='POST') {
        if (!existsSync(dir)) return send(409,{error:'Paper session unavailable'});
        writeFileSync(join(dir,'web-pause.request'),'Paused from authenticated dashboard');
        appendFileSync(join(dir,'web-audit.jsonl'),JSON.stringify({time:Date.now(),event:'PAUSE_NEW_PAPER_ENTRIES'})+'\n');
        return send(200,{ok:true,message:'Pause requested. Updated runner cancels pending entries on its next loop; existing positions still managed. External automations are unaffected.'});
      }
      if (url.pathname==='/api/markets' && req.method==='GET') {
        const symbol=url.searchParams.get('symbol')||'SOLUSDT', frame=Number(url.searchParams.get('frame')||5);
        if (!['SOLUSDT','ETHUSDT','BTCUSDT'].includes(symbol)||![5,15].includes(frame)) return send(400,{error:'Unsupported market or timeframe'});
        const end=Math.floor(Date.now()/(frame*60000))*frame*60000;
        const candles=await new SpotPublic().frameCandles(symbol,end-200*frame*60000,end,frame,1);
        return send(200,{symbol,frame,candles,source:'Bybit public spot completed candles',updatedAt:Date.now()});
      }
      return send(404,{error:'Operation not connected; live execution disabled'});
    }
    if (req.method !== 'GET') return send(405,{error:'Method not allowed'});
    if (url.pathname === '/vault-client.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(readFileSync(new URL('../../dist/web/vault-client.js', import.meta.url))); }
    const files:Record<string,string>={'/':'index.html','/vault':'vault.html','/paper':'paper.html','/paper.js':'paper.js','/app.js':'app.js','/membership.js':'membership.js','/trading-plan.js':'trading-plan.js','/style.css':'style.css',
      '/assets/novi-logo.png':'assets/novi-logo.png','/assets/novi-wave.png':'assets/novi-wave.png','/assets/novi-guard.png':'assets/novi-guard.png'};
    const file=files[url.pathname]; if (!file) return send(404,{error:'Not found'});
    res.writeHead(200,{'Content-Type':file.endsWith('.png')?'image/png':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});res.end(readFileSync(join(root,file)));
  } catch { send(503,{error:'Data unavailable. Check local session files or public market connectivity.'}); }
});
server.listen(port, bindAddress, () => {
  console.log(`Novi ${publicPaper ? 'public paper service' : renderPreview ? 'paper preview' : 'local dashboard'} listening on ${bindAddress}:${port}`);
  try {
    emailSubscriptions?.start();
  } catch {
    console.error('Novi email delivery could not start. Check delivery settings and its persistent state.');
  }
});
