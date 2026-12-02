import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { renameSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { startEmailDelivery } from './emailDelivery.js';

const topics = { sol: 'SOL price alerts', daily: 'Novi Daily' } as const;
type Topic = keyof typeof topics;
type StoredTopic = Topic | 'news';
const topicLabel = (topic: StoredTopic) => topic === 'news' ? 'Crypto news digest (legacy)' : topics[topic];
export type PriceRule = { target: number; direction: 'above' | 'below'; id: string };
export type Subscription = {
  email: string;
  active: StoredTopic[];
  unsubscribeToken: string;
  rule?: PriceRule;
  pending?: { hash: string; expires: number; topics: StoredTopic[]; rule?: PriceRule };
};
export type Sender = (message: { to: string; subject: string; text: string; html?: string }, key?: string) => Promise<void>;
const path = '/email-signup';
const adminPath = '/admin/novi-daily';
const adminEmail = 'vivienne@xcorp.sg';
const escapeHtml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const token = () => randomBytes(32).toString('hex');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const validToken = /^[a-f0-9]{64}$/;

export function createEmailSubscriptions(file: string, origin: string, send: Sender, adminPassword?: string) {
  const adminCredentials = adminPassword && adminPassword.trim().length >= 24
    ? Buffer.from(hash(`${adminEmail}:${adminPassword}`), 'hex')
    : null;
  let rows: Subscription[];
  try {
    rows = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(rows)) throw new Error('Invalid subscription store');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    rows = [];
  }

  function save(next: Subscription[]) {
    // A single web process owns this disk. Readers see either complete snapshot.
    writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600, flush: true });
    renameSync(file + '.tmp', file);
    rows = next;
  }

  // Bound anonymous outbound email volume, including failed delivery attempts.
  let recent: number[] = [];
  function page(res: ServerResponse, status: number, title: string, content: string) {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'strict-origin' });
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>${title} · Novi</title><link rel="stylesheet" href="/style.css"></head>
      <body><main class="main"><p><a href="/">Back to paper trading</a></p>
      <section class="card"><h1>${title}</h1>${content}</section></main></body></html>`);
  }

  function signupPage(res: ServerResponse, status = 200, message = '') {
    page(res, status, 'Novi email updates', `${message}
      <form method="post" action="${path}">
        <p><label>Email address <input type="email" name="email" required autocomplete="email" maxlength="254"></label></p>
        <fieldset><legend>Choose your updates</legend>
        <p><label><input type="checkbox" name="topic" value="sol"> SOL price alerts</label></p>
        <p><label>USD target for SOL alerts <input type="number" name="target" min="0.01" max="1000000" step="0.01"></label></p>
        <p><label>Alert when SOL crosses <select name="direction"><option value="above">Above target</option><option value="below">Below target</option></select></label></p>
        <p><label><input type="checkbox" name="topic" value="daily"> Novi Daily (crypto news, BTC and ETH market snapshot, and a beginner lesson)</label></p>
        </fieldset><p><button class="primary">Send confirmation email</button></p>
      </form><p>You can unsubscribe from any Novi email. Paper trading is available without signing up.</p>`);
  }

  const handle = async (req: IncomingMessage, res: ServerResponse, url: URL) => {
    if (url.pathname === adminPath) {
      if (!adminCredentials) return false;
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      const auth = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(req.headers.authorization ?? '')?.[1];
      if (!auth || !timingSafeEqual(Buffer.from(hash(Buffer.from(auth, 'base64').toString('utf8')), 'hex'), adminCredentials)) {
        res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Novi Daily admin", charset="UTF-8"' }).end();
        return true;
      }
      if (req.method !== 'GET') {
        res.writeHead(405, { Allow: 'GET' }).end();
        return true;
      }
      const addresses = [...new Set(rows.filter(row => row.active.includes('daily')).map(row => row.email))].sort();
      const list = addresses.map(email => `<li>${escapeHtml(email)}</li>`).join('');
      page(res, 200, 'Novi Daily subscribers',
        `<p>Confirmed subscribers: ${addresses.length}</p>${list ? `<ul>${list}</ul>` : '<p>No confirmed subscribers yet.</p>'}`);
      return true;
    }
    const action = url.pathname === path ? 'signup' :
      url.pathname === path + '/confirm' ? 'confirm' :
      url.pathname === path + '/unsubscribe' ? 'unsubscribe' : null;
    if (!action) return false;
    if (req.method !== 'POST' && req.method !== 'GET') {
      res.writeHead(405, { Allow: 'GET, POST' }).end();
      return true;
    }
    const form = new URLSearchParams();
    if (req.method === 'POST') {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 2048) {
          res.writeHead(413).end();
          return true;
        }
      }
      for (const [key, value] of new URLSearchParams(body)) form.append(key, value);
    }
    if (action !== 'signup') {
      const value = (req.method === 'GET' ? url.searchParams : form).get('token') || '';
      const key = validToken.test(value) ? hash(value) : '';
      const row = rows.find(row => action === 'confirm'
        ? row.pending?.hash === key && row.pending.expires > Date.now()
        : validToken.test(value) && row.unsubscribeToken === value);
      if (!row) {
        page(res, 400, 'This link is no longer valid', `<p><a href="${path}">Open email signup</a></p>`);
      } else if (req.method === 'GET') {
        const label = action === 'confirm' ? 'Confirm subscription' : 'Unsubscribe from all Novi emails';
        // Link previews and email scanners only fetch the form.
        page(res, 200, label, `<form method="post" action="${url.pathname}">
          <input type="hidden" name="token" value="${value}"><button class="primary">${label}</button></form>`);
      } else if (action === 'unsubscribe') {
        save(rows.filter(item => item !== row));
        page(res, 200, 'You’re unsubscribed', '<p>Your Novi email preferences have been removed.</p>');
      } else {
        const active = [...new Set([...row.active, ...row.pending!.topics])];
        const rule = row.pending!.rule || row.rule;
        save(rows.map(item => item === row ? { email: row.email, active, rule, unsubscribeToken: row.unsubscribeToken } : item));
        page(res, 200, 'Subscription confirmed', `<p>Signed up for ${active.map(topicLabel).join(' and ')}.</p>`);
      }
      return true;
    }
    if (req.method === 'GET') {
      signupPage(res);
      return true;
    }

    const email = (form.get('email') || '').trim().toLowerCase();
    const selected = form.getAll('topic');
    const choices = (Object.keys(topics) as Topic[]).filter(topic => selected.includes(topic));
    const local = email.split('@', 1)[0];
    const validEmail = email.length <= 254 && local.length <= 64 &&
      /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(email);
    if (!validEmail || !choices.length || selected.some(topic => !Object.hasOwn(topics, topic))) {
      signupPage(res, 400, '<p>Enter a valid email address and choose at least one update.</p>');
      return true;
    }
    const targetInput = form.get('target') || '';
    const target = Number(targetInput);
    const direction = form.get('direction');
    if (choices.includes('sol') && (!/^\d{1,7}(?:\.\d{1,2})?$/.test(targetInput) ||
        !(target >= 0.01 && target <= 1_000_000) || (direction !== 'above' && direction !== 'below'))) {
      signupPage(res, 400, '<p>Enter a SOL target between $0.01 and $1,000,000 and choose a direction.</p>');
      return true;
    }
    const now = Date.now();
    const prior = rows.find(row => row.email === email);
    const changedRule = choices.includes('sol') && (prior?.rule?.target !== target || prior?.rule?.direction !== direction);
    const requested = choices.filter(topic => !prior?.active.includes(topic) || (topic === 'sol' && changedRule));
    if (requested.length && (!prior?.pending || prior.pending.expires <= now)) {
      recent = recent.filter(time => time > now - 60 * 60_000);
      if (recent.length >= 30) {
        signupPage(res, 429, '<p>Signup is busy. Please try again later.</p>');
        return true;
      }
      recent.push(now);
      const confirm = token();
      const unsubscribe = prior?.unsubscribeToken || token();
      const rule = requested.includes('sol') ? { target, direction: direction as PriceRule['direction'], id: token() } : undefined;
      const row: Subscription = {
        email, active: prior?.active || [], unsubscribeToken: unsubscribe, rule: prior?.rule,
        pending: { hash: hash(confirm), expires: now + 60 * 60_000, topics: requested, rule },
      };
      save([...rows.filter(item => item !== prior && (item.active.length || (item.pending?.expires ?? 0) > now)), row]);
      try {
        await send({
          to: email,
          subject: 'Confirm your Novi email subscription',
          text: `Confirm your request for ${requested.map(topic => topics[topic]).join(' and ')} within one hour.\n\n` +
            (rule ? `Alert when SOL crosses ${rule.direction} USD ${rule.target.toFixed(2)}.\n\n` : '') +
            `${origin}${path}/confirm?token=${confirm}\n\n` +
            `Unsubscribe from all Novi emails: ${origin}${path}/unsubscribe?token=${unsubscribe}\n`,
        });
      } catch {
        if (rows.includes(row)) save([...rows.filter(item => item !== row), ...(prior ? [prior] : [])]);
        signupPage(res, 503, '<p>Confirmation email could not be sent. Please try again later.</p>');
        return true;
      }
    }
    page(res, 200, 'Check your inbox', '<p>If confirmation is needed, look for an email from Novi. A pending link is valid for one hour.</p>');
    return true;
  };
  return Object.assign(handle, { subscriptions: () => rows });
}

export function resendSender(apiKey: string, from: string): Sender {
  return async (message, key) => {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json',
        ...(key ? { 'Idempotency-Key': key } : {}) },
      body: JSON.stringify({ from, ...message }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Email provider returned HTTP ${response.status}`);
  };
}

export function configuredEmailSubscriptions(origin: string) {
  const file = process.env.NOVI_EMAIL_STORE;
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.NOVI_EMAIL_FROM;
  if (!file || !isAbsolute(file) || !apiKey || !from) return null;
  const send = resendSender(apiKey, from);
  const handle = createEmailSubscriptions(file, origin, send, process.env.NOVI_DAILY_ADMIN_PASSWORD);
  return { handle, start: () => {
    if (process.env.NOVI_EMAIL_DELIVERY_ENABLED === 'true') {
      startEmailDelivery(file + '.delivery', origin, handle.subscriptions, send);
    }
  } };
}
